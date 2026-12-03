import { z } from "zod";
import { baseSchema } from "./base-model";

export const featureUsageRanges = ["1d", "7d", "30d"] as const;
export const featureUsageRangeValidator = z.enum(featureUsageRanges);

/** Stands for every value past the most common ones in saved results. */
export const FEATURE_USAGE_OTHER_VALUE = "\u0000other";

export const featureUsageResultRowValidator = z.object({
  /** Start of the hour or day, as an ISO date */
  t: z.string(),
  value: z.string(),
  evaluations: z.number(),
});

/** The latest evaluations-by-value counts for a Feature Flag, saved per query. */
export const featureUsageResultValidator = baseSchema.extend({
  feature: z.string(),
  datasource: z.string(),
  /** Sorted; empty means all environments */
  environments: z.array(z.string()),
  /**
   * The sorted environments as one JSON string, for the unique index.
   * Mongo would apply a unique index on the array to each item instead.
   */
  environmentsKey: z.string(),
  range: featureUsageRangeValidator,
  bucket: z.enum(["hour", "day"]),
  start: z.date(),
  rows: z.array(featureUsageResultRowValidator),
  /** When the query last ran; set on every run, even when the rows match */
  ranAt: z.date().optional(),
  /** Set when the last run failed; the rows are then from the last success */
  error: z.string().optional(),
});

export type FeatureUsageRange = z.infer<typeof featureUsageRangeValidator>;
export type FeatureUsageResultRow = z.infer<
  typeof featureUsageResultRowValidator
>;
export type FeatureUsageResultInterface = z.infer<
  typeof featureUsageResultValidator
>;
