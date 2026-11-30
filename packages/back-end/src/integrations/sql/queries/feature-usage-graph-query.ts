import { format } from "shared/sql";
import {
  featureUsageQueryReturnsColumn,
  getActiveFeatureUsageQuery,
  getFeatureUsageColumnType,
  getFeatureUsageEnvironmentColumn,
  getFeatureUsageFeatureKeyColumn,
  getFeatureUsageTimestampColumn,
  getFeatureUsageValueColumn,
} from "shared/util";
import type { DataSourceInterface } from "shared/types/datasource";
import type { SqlDialect } from "shared/types/sql";
import { compileSqlTemplate } from "back-end/src/util/sql";
import { getEnvironmentFilterSql } from "./feature-eval-diagnostics-query";

/** The value shown for every evaluation when the query has no value column. */
export const FEATURE_USAGE_ALL_VALUES = "All evaluations";

// A backstop for flags with many distinct values; the service keeps only the
// most common values anyway. Newest buckets first, so a cut drops the oldest.
const FEATURE_USAGE_ROW_LIMIT = 20000;
const FEATURE_USAGE_ROW_ORDER = "ORDER BY t DESC, evaluations DESC";

export type FeatureUsageGraphQueryParams = {
  feature: string;
  environments: string[];
  start: Date;
  bucket: "hour" | "day";
};

/** Evaluations of one Feature Flag, counted by value per hour or day. */
export function getFeatureUsageGraphQuery(
  dialect: SqlDialect,
  datasource: DataSourceInterface,
  params: FeatureUsageGraphQueryParams,
): string {
  const featureUsageQuery = getActiveFeatureUsageQuery(
    datasource.settings?.queries?.featureUsage,
  );
  if (!featureUsageQuery) {
    throw new Error("This Data Source has no feature usage query.");
  }
  // Mapped names are checked on save to need no quoting
  const timestampColumn = getFeatureUsageTimestampColumn(featureUsageQuery);
  const featureKeyColumn = getFeatureUsageFeatureKeyColumn(featureUsageQuery);
  // Without a value column, every evaluation counts as one series
  const hasValue = featureUsageQueryReturnsColumn(featureUsageQuery, "value");
  const rawValueColumn = getFeatureUsageValueColumn(featureUsageQuery);
  // Most warehouses can't group by a JSON column, so it's grouped as text
  const valueColumn = !hasValue
    ? `'${FEATURE_USAGE_ALL_VALUES}'`
    : getFeatureUsageColumnType(featureUsageQuery, rawValueColumn) === "json"
      ? dialect.jsonToString
        ? dialect.jsonToString(rawValueColumn)
        : dialect.castToString(rawValueColumn)
      : rawValueColumn;
  const environmentColumn = getFeatureUsageEnvironmentColumn(featureUsageQuery);
  const environments = featureUsageQueryReturnsColumn(
    featureUsageQuery,
    "environment",
  )
    ? params.environments
    : [];

  const compiled = compileSqlTemplate(
    featureUsageQuery.query,
    { startDate: params.start },
    dialect,
  );
  const bucket = dialect.dateTrunc(timestampColumn, params.bucket);

  return format(
    `-- Feature Usage Graph Query
      WITH __featureUsage AS (
        ${compiled}
      ),
      __counts AS (
        SELECT
          ${bucket} AS t,
          ${valueColumn} AS value,
          COUNT(*) AS evaluations
        FROM __featureUsage
        WHERE ${featureKeyColumn} = '${dialect.escapeStringLiteral(params.feature)}'
          AND ${timestampColumn} >= ${dialect.toTimestamp(params.start)}${getEnvironmentFilterSql(dialect, environmentColumn, environments)}
        GROUP BY ${hasValue ? `${bucket}, ${valueColumn}` : bucket}
      )
      ${dialect.selectStarLimit("__counts", FEATURE_USAGE_ROW_LIMIT, FEATURE_USAGE_ROW_ORDER)}`,
    dialect.formatDialect,
  );
}

/** The same counts from the Managed Warehouse's own feature_usage table. */
export function getManagedWarehouseFeatureUsageGraphQuery(
  dialect: SqlDialect,
  params: FeatureUsageGraphQueryParams,
): string {
  const bucket = dialect.dateTrunc("timestamp", params.bucket);
  return `WITH __counts AS (
      SELECT
        ${bucket} AS t,
        value,
        COUNT(*) AS evaluations
      FROM feature_usage
      WHERE feature = '${dialect.escapeStringLiteral(params.feature)}'
        AND timestamp >= ${dialect.toTimestamp(params.start)}${getEnvironmentFilterSql(dialect, "environment", params.environments)}
      GROUP BY t, value
    )
    ${dialect.selectStarLimit("__counts", FEATURE_USAGE_ROW_LIMIT, FEATURE_USAGE_ROW_ORDER)}`;
}
