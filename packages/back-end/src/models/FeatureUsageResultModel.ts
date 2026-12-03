import {
  FeatureUsageRange,
  FeatureUsageResultInterface,
  featureUsageResultValidator,
} from "shared/validators";
import { MakeModelClass } from "./BaseModel";

const BaseClass = MakeModelClass({
  schema: featureUsageResultValidator,
  collectionName: "featureusageresults",
  idPrefix: "fur_",
  additionalIndexes: [
    {
      fields: {
        organization: 1,
        feature: 1,
        datasource: 1,
        range: 1,
        environmentsKey: 1,
      },
      unique: true,
    },
    // Results nobody has viewed for 30 days
    { fields: { dateUpdated: 1 }, expireAfterSeconds: 30 * 24 * 60 * 60 },
  ],
});

type ResultKey = {
  feature: string;
  datasource: string;
  environments: string[];
  range: FeatureUsageRange;
};

const getEnvironmentsKey = (environments: string[]) =>
  JSON.stringify([...environments].sort());

// Access is checked by the caller against the Feature Flag and Data Source
export class FeatureUsageResultModel extends BaseClass {
  protected canRead() {
    return true;
  }

  protected canCreate() {
    return true;
  }

  protected canUpdate() {
    return true;
  }

  protected canDelete() {
    return true;
  }

  public async getLatest(key: ResultKey) {
    return this._findOne({
      feature: key.feature,
      datasource: key.datasource,
      range: key.range,
      environmentsKey: getEnvironmentsKey(key.environments),
    });
  }

  /**
   * Saves a run. A failed run keeps the last good rows and records the error,
   * so it isn't retried until the cache time passes.
   */
  public async save(
    key: ResultKey,
    result:
      | Pick<FeatureUsageResultInterface, "bucket" | "start" | "rows">
      | {
          bucket: FeatureUsageResultInterface["bucket"];
          start: Date;
          error: string;
        },
  ): Promise<FeatureUsageResultInterface> {
    const environments = [...key.environments].sort();
    // A rerun with the same rows still counts as fresh
    const update =
      "error" in result
        ? { ranAt: new Date(), error: result.error }
        : { ...result, ranAt: new Date(), error: undefined };
    const existing = await this.getLatest(key);
    if (existing) {
      return this._updateOne(existing, update);
    }
    const created = {
      ...key,
      environments,
      environmentsKey: getEnvironmentsKey(environments),
      bucket: result.bucket,
      start: result.start,
      rows: [],
      ...update,
    };
    try {
      return await this._createOne(created);
    } catch (e) {
      // Another server saved the same key first
      const saved = await this.getLatest(key);
      if (!saved) throw e;
      return this._updateOne(saved, update);
    }
  }
}
