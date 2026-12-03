import { FeatureInterface } from "shared/types/feature";
import { DataSourceInterface } from "shared/types/datasource";
import {
  FeatureUsageRange,
  FeatureUsageResultInterface,
  FeatureUsageResultRow,
  FEATURE_USAGE_OTHER_VALUE,
} from "shared/validators";
import { formatQueryExecutionErrorForApi } from "shared/util";
import { getSourceIntegrationObject } from "back-end/src/services/datasource";
import { FEATURE_USAGE_CACHE_MINUTES } from "back-end/src/util/secrets";
import { ReqContext } from "back-end/types/request";

// Any viewer runs the query when the saved result is older than the cache
// time. It returns only counts by value, and the cache keeps warehouse load to
// one query per cache period for each Feature Flag and set of options.
const FEATURE_USAGE_CACHE_MS = FEATURE_USAGE_CACHE_MINUTES * 60 * 1000;

const RANGES: Record<
  FeatureUsageRange,
  { days: number; bucket: "hour" | "day" }
> = {
  "1d": { days: 1, bucket: "hour" },
  "7d": { days: 7, bucket: "day" },
  "30d": { days: 30, bucket: "day" },
};

/** Where a range starts: the hour 24 hours ago, or UTC midnight N-1 days ago. */
export function getFeatureUsageRangeStart(
  range: FeatureUsageRange,
  now: Date = new Date(),
): { start: Date; bucket: "hour" | "day" } {
  const { days, bucket } = RANGES[range];
  const start = new Date(now);
  if (bucket === "hour") {
    start.setUTCHours(start.getUTCHours() - 24, 0, 0, 0);
  } else {
    start.setUTCDate(start.getUTCDate() - (days - 1));
    start.setUTCHours(0, 0, 0, 0);
  }
  return { start, bucket };
}

const DAY_MS = 86_400_000;
const DAY_SHIFT_MS = 13 * 3_600_000;

/**
 * Moves each row to its UTC hour or day and merges rows that land in the same
 * bucket. A warehouse in another timezone truncates to its own midnight, which
 * wouldn't match the chart's UTC buckets.
 */
export function toUtcBuckets(
  rows: FeatureUsageResultRow[],
  bucket: "hour" | "day",
): FeatureUsageResultRow[] {
  return mergeRows(
    rows.map((row) => {
      const d = new Date(row.t);
      if (bucket === "day") {
        // Local midnight is before the same date's UTC midnight east of UTC
        // and after it west of UTC. Shifting by 13 hours before rounding down
        // covers UTC-10 through UTC+13.
        d.setTime(Math.floor((d.getTime() + DAY_SHIFT_MS) / DAY_MS) * DAY_MS);
      } else {
        d.setUTCMinutes(0, 0, 0);
      }
      return { ...row, t: d.toISOString() };
    }),
  );
}

/**
 * Drops rows outside the chart: before the range, like a west-of-UTC
 * warehouse's previous local day, or in the future, like events from a client
 * with a wrong clock. The current bucket can be slightly ahead of now east of
 * UTC, so one bucket past now is kept.
 */
export function inRange(
  rows: FeatureUsageResultRow[],
  start: Date,
  bucket: "hour" | "day",
  now = new Date(),
): FeatureUsageResultRow[] {
  const step = bucket === "hour" ? 3_600_000 : DAY_MS;
  const min = start.getTime();
  const max = now.getTime() + step;
  return rows.filter((r) => {
    const t = new Date(r.t).getTime();
    return t >= min && t <= max;
  });
}

/** Adds up rows with the same time and value. */
function mergeRows(rows: FeatureUsageResultRow[]): FeatureUsageResultRow[] {
  const merged = new Map<string, FeatureUsageResultRow>();
  rows.forEach((row) => {
    const key = `${row.t}\u0000${row.value}`;
    const existing = merged.get(key);
    if (existing) existing.evaluations += row.evaluations;
    else merged.set(key, { ...row });
  });
  return [...merged.values()];
}

// Values past the most common ones are saved as one "other" series
const MAX_VALUES = 20;

/** Keeps the most common values and merges the rest into one "other" value. */
export function limitValues(
  rows: FeatureUsageResultRow[],
  max: number = MAX_VALUES,
): FeatureUsageResultRow[] {
  const totals = new Map<string, number>();
  rows.forEach((r) =>
    totals.set(r.value, (totals.get(r.value) ?? 0) + r.evaluations),
  );
  if (totals.size <= max) return rows;
  const kept = new Set(
    [...totals.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, max - 1)
      .map(([v]) => v),
  );
  return mergeRows(
    rows.map((r) =>
      kept.has(r.value) ? r : { ...r, value: FEATURE_USAGE_OTHER_VALUE },
    ),
  );
}

// Viewers who load the same stale graph at once share one query. Per server:
// another server could still run its own.
const inFlight = new Map<string, Promise<FeatureUsageResultInterface>>();

export type FeatureUsageGraphResponse = {
  result: Pick<
    FeatureUsageResultInterface,
    "bucket" | "start" | "rows" | "dateUpdated" | "ranAt"
  > | null;
  error?: string;
};

/**
 * The saved evaluation counts for a Feature Flag, run again first when there
 * are none or they're older than the cache time.
 */
export async function getFeatureUsageGraph(
  context: ReqContext,
  feature: Pick<FeatureInterface, "id" | "project">,
  datasource: DataSourceInterface,
  options: {
    environments: string[];
    range: FeatureUsageRange;
  },
): Promise<FeatureUsageGraphResponse> {
  const key = {
    feature: feature.id,
    datasource: datasource.id,
    environments: options.environments,
    range: options.range,
  };
  const saved = await context.models.featureUsageResults.getLatest(key);
  const ranAt = saved ? (saved.ranAt ?? saved.dateUpdated) : null;
  if (saved && ranAt && Date.now() - ranAt.getTime() < FEATURE_USAGE_CACHE_MS) {
    return { result: saved, error: saved.error };
  }

  const integration = getSourceIntegrationObject(context, datasource);
  if (
    !integration.getFeatureUsageGraphQuery ||
    !integration.runFeatureUsageGraphQuery
  ) {
    return {
      result: saved,
      error: "This Data Source can't chart feature evaluations.",
    };
  }

  const getQuery = integration.getFeatureUsageGraphQuery.bind(integration);
  const runQuery = integration.runFeatureUsageGraphQuery.bind(integration);
  const inFlightKey = JSON.stringify([
    context.org.id,
    key.feature,
    key.datasource,
    [...key.environments].sort(),
    key.range,
  ]);
  let run = inFlight.get(inFlightKey);
  if (!run) {
    run = (async () => {
      const { start, bucket } = getFeatureUsageRangeStart(options.range);
      try {
        const sql = getQuery({
          feature: feature.id,
          environments: options.environments,
          start,
          bucket,
        });
        const rows = limitValues(
          inRange(toUtcBuckets(await runQuery(sql), bucket), start, bucket),
        );
        return await context.models.featureUsageResults.save(key, {
          bucket,
          start,
          rows,
        });
      } catch (e) {
        // Saved too, so a failing query isn't rerun on every view
        return context.models.featureUsageResults.save(key, {
          bucket,
          start,
          error: formatQueryExecutionErrorForApi(e),
        });
      }
    })().finally(() => inFlight.delete(inFlightKey));
    inFlight.set(inFlightKey, run);
  }
  const result = await run;
  return { result, error: result.error };
}
