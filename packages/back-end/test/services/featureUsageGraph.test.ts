import { bigQueryDialect, clickHouseDialect } from "shared/dialects";
import { DataSourceInterface } from "shared/types/datasource";
import { FEATURE_USAGE_OTHER_VALUE } from "shared/validators";
import {
  getFeatureUsageGraphQuery,
  getManagedWarehouseFeatureUsageGraphQuery,
} from "back-end/src/integrations/sql/queries/feature-usage-graph-query";
import {
  getFeatureUsageRangeStart,
  inRange,
  limitValues,
  toUtcBuckets,
} from "back-end/src/services/featureUsageGraph";

const now = new Date("2026-11-30T15:42:10Z");

function bigQueryDatasource(
  settings: DataSourceInterface["settings"],
): DataSourceInterface {
  return {
    id: "ds_1",
    name: "Warehouse",
    description: "",
    organization: "org_1",
    dateCreated: null,
    dateUpdated: null,
    params: "",
    type: "bigquery",
    settings,
  };
}

describe("getFeatureUsageRangeStart", () => {
  it("starts 1 day at the hour 24 hours ago, bucketed by hour", () => {
    expect(getFeatureUsageRangeStart("1d", now)).toEqual({
      start: new Date("2026-11-29T15:00:00Z"),
      bucket: "hour",
    });
  });

  it("starts 7 days at UTC midnight 6 days ago, bucketed by day", () => {
    expect(getFeatureUsageRangeStart("7d", now)).toEqual({
      start: new Date("2026-11-24T00:00:00Z"),
      bucket: "day",
    });
  });

  it("starts 30 days at UTC midnight 29 days ago", () => {
    expect(getFeatureUsageRangeStart("30d", now).start).toEqual(
      new Date("2026-11-01T00:00:00Z"),
    );
  });
});

describe("getFeatureUsageGraphQuery", () => {
  const datasource = bigQueryDatasource({
    queries: {
      featureUsage: [
        {
          id: "fuq",
          query: "SELECT * FROM evals WHERE ts > '{{startDate}}'",
          columnMapping: {
            timestampColumn: "ts",
            featureKeyColumn: "flag",
            valueColumn: "val",
            environmentColumn: "env",
          },
        },
      ],
    },
  });

  const sql = getFeatureUsageGraphQuery(bigQueryDialect, datasource, {
    feature: "my-flag",
    environments: ["production"],
    start: new Date("2026-11-01T00:00:00Z"),
    bucket: "day",
  });

  it("counts by the mapped value column per bucket", () => {
    expect(sql).toMatch(/COUNT\(\*\) AS evaluations/);
    expect(sql).toMatch(/val AS value/);
    expect(sql).toMatch(/GROUP BY[\s\S]*val/);
  });

  it("filters on the mapped feature key, timestamp and environment", () => {
    expect(sql).toMatch(/flag = 'my-flag'/);
    expect(sql).toMatch(/ts >= /);
    expect(sql).toMatch(/env IN \('production'\)/);
  });

  it("fills in the query's start date", () => {
    expect(sql).not.toMatch(/\{\{startDate\}\}/);
  });

  it("keeps the newest buckets when the row limit is hit", () => {
    expect(sql).toMatch(/ORDER BY\s+t DESC/);
  });

  it("groups a JSON value column as text", () => {
    const jsonSql = getFeatureUsageGraphQuery(
      bigQueryDialect,
      bigQueryDatasource({
        queries: {
          featureUsage: [
            {
              id: "fuq",
              query: "SELECT * FROM evals",
              columnMapping: {
                timestampColumn: "ts",
                featureKeyColumn: "flag",
                valueColumn: "val",
              },
              columns: [{ column: "val", datatype: "json" }],
            },
          ],
        },
      }),
      { feature: "f", environments: [], start: new Date(), bucket: "day" },
    );
    expect(jsonSql).toMatch(/TO_JSON_STRING\(val\) AS value/);
    expect(jsonSql).toMatch(/GROUP BY[\s\S]*TO_JSON_STRING\(val\)/);
  });

  it("fails without a feature usage query", () => {
    expect(() =>
      getFeatureUsageGraphQuery(bigQueryDialect, bigQueryDatasource({}), {
        feature: "f",
        environments: [],
        start: new Date(),
        bucket: "day",
      }),
    ).toThrow();
  });
});

describe("getManagedWarehouseFeatureUsageGraphQuery", () => {
  it("reads the managed feature_usage table", () => {
    const sql = getManagedWarehouseFeatureUsageGraphQuery(clickHouseDialect, {
      feature: "my-flag",
      environments: [],
      start: new Date("2026-11-29T15:00:00Z"),
      bucket: "hour",
    });
    expect(sql).toMatch(/FROM feature_usage/);
    expect(sql).toMatch(/feature = 'my-flag'/);
    expect(sql).not.toMatch(/environment IN/);
  });
});

describe("toUtcBuckets", () => {
  it("moves a warehouse's local midnight west of UTC to the same UTC day and merges", () => {
    expect(
      toUtcBuckets(
        [
          { t: "2026-11-02T08:00:00.000Z", value: "true", evaluations: 3 },
          { t: "2026-11-02T00:00:00.000Z", value: "true", evaluations: 2 },
          { t: "2026-11-02T08:00:00.000Z", value: "false", evaluations: 1 },
        ],
        "day",
      ),
    ).toEqual([
      { t: "2026-11-02T00:00:00.000Z", value: "true", evaluations: 5 },
      { t: "2026-11-02T00:00:00.000Z", value: "false", evaluations: 1 },
    ]);
  });

  it("moves a warehouse's local midnight east of UTC to the same UTC day", () => {
    expect(
      toUtcBuckets(
        // Midnight Nov 3 in UTC+2
        [{ t: "2026-11-02T22:00:00.000Z", value: "true", evaluations: 4 }],
        "day",
      ),
    ).toEqual([
      { t: "2026-11-03T00:00:00.000Z", value: "true", evaluations: 4 },
    ]);
  });

  it("moves Auckland's summer midnight (UTC+13) to the same UTC day", () => {
    expect(
      toUtcBuckets(
        [{ t: "2026-11-02T11:00:00.000Z", value: "true", evaluations: 1 }],
        "day",
      ),
    ).toEqual([
      { t: "2026-11-03T00:00:00.000Z", value: "true", evaluations: 1 },
    ]);
  });

  it("rounds to the UTC hour for hourly buckets", () => {
    expect(
      toUtcBuckets(
        [{ t: "2026-11-02T08:30:00.000Z", value: "a", evaluations: 1 }],
        "hour",
      ),
    ).toEqual([{ t: "2026-11-02T08:00:00.000Z", value: "a", evaluations: 1 }]);
  });
});

describe("getFeatureUsageGraphQuery without optional columns", () => {
  const sql = getFeatureUsageGraphQuery(
    bigQueryDialect,
    bigQueryDatasource({
      queries: {
        featureUsage: [
          {
            id: "fuq",
            query: "SELECT ts, flag FROM evals",
            columnMapping: { timestampColumn: "ts", featureKeyColumn: "flag" },
            columns: [
              { column: "ts", datatype: "date" },
              { column: "flag", datatype: "string" },
            ],
          },
        ],
      },
    }),
    {
      feature: "f",
      environments: ["production"],
      start: new Date("2026-11-01T00:00:00Z"),
      bucket: "day",
    },
  );

  it("counts every evaluation as one series", () => {
    expect(sql).toMatch(/'All evaluations' AS value/);
    expect(sql).not.toMatch(/GROUP BY[^\n]*,/);
  });

  it("ignores the environment filter", () => {
    expect(sql).not.toMatch(/\bIN\s*\(/);
  });

  it("reads no optional column when the query's columns weren't stored", () => {
    const legacySql = getFeatureUsageGraphQuery(
      bigQueryDialect,
      bigQueryDatasource({
        queries: {
          featureUsage: [{ id: "fuq", query: "SELECT * FROM evals" }],
        },
      }),
      {
        feature: "f",
        environments: ["production"],
        start: new Date(),
        bucket: "day",
      },
    );
    expect(legacySql).toMatch(/'All evaluations' AS value/);
    expect(legacySql).not.toMatch(/\bIN\s*\(/);
  });
});

describe("limitValues", () => {
  const t = "2026-11-02T00:00:00.000Z";
  it("keeps every value up to the limit", () => {
    const rows = [
      { t, value: "a", evaluations: 1 },
      { t, value: "b", evaluations: 2 },
    ];
    expect(limitValues(rows, 2)).toEqual(rows);
  });

  it("merges the least common values into one other value", () => {
    expect(
      limitValues(
        [
          { t, value: "a", evaluations: 10 },
          { t, value: "b", evaluations: 2 },
          { t, value: "c", evaluations: 1 },
        ],
        2,
      ),
    ).toEqual([
      { t, value: "a", evaluations: 10 },
      { t, value: FEATURE_USAGE_OTHER_VALUE, evaluations: 3 },
    ]);
  });
});

describe("inRange", () => {
  const start = new Date("2026-11-01T00:00:00Z");
  const row = (t: string) => ({ t, value: "true", evaluations: 1 });

  it("drops rows before the start and far in the future", () => {
    expect(
      inRange(
        [
          row("2026-10-31T00:00:00.000Z"),
          row("2026-11-01T00:00:00.000Z"),
          row("2099-01-01T00:00:00.000Z"),
        ],
        start,
        "day",
        now,
      ).map((r) => r.t),
    ).toEqual(["2026-11-01T00:00:00.000Z"]);
  });

  it("keeps the current day when it's just ahead of now", () => {
    expect(
      inRange([row("2026-12-01T00:00:00.000Z")], start, "day", now),
    ).toHaveLength(1);
  });
});
