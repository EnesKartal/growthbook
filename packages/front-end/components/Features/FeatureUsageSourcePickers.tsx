import { Box, Flex } from "@radix-ui/themes";
import { Select, SelectItem } from "@/ui/Select";
import MultiSelectField from "@/ui/MultiSelectField";
import Link from "@/ui/Link";
import Text from "@/ui/Text";
import useOrgSettings from "@/hooks/useOrgSettings";
import useFeatureUsageSource from "./useFeatureUsageSource";

/** Data Source first, then environments, for reading a flag's evaluations. */
export default function FeatureUsageSourcePickers({
  source,
}: {
  source: ReturnType<typeof useFeatureUsageSource>;
}) {
  const settings = useOrgSettings();
  const {
    candidates,
    datasource,
    setDatasourceId,
    environments,
    setEnvironments,
    canFilterEnvironments,
    datasourceEnvironments,
    environmentOptions,
    missingEnvironments,
  } = source;
  if (!datasource) return null;

  return (
    <Box mb="3">
      <Flex gap="4" align="start" wrap="wrap">
        {candidates.length > 1 && (
          <Box width="320px">
            <Select
              size="md"
              label="Data Source"
              value={datasource.id}
              setValue={setDatasourceId}
            >
              {candidates.map((d) => (
                <SelectItem key={d.id} value={d.id}>
                  {d.name}
                  {d.description ? ` — ${d.description}` : ""}
                  {d.id === settings.defaultDataSource ? " (default)" : ""}
                </SelectItem>
              ))}
            </Select>
          </Box>
        )}
        {canFilterEnvironments && (
          <Box width="320px">
            <MultiSelectField
              size="md"
              label="Environments"
              placeholder={
                datasourceEnvironments.length
                  ? `All (${datasourceEnvironments.join(", ")})`
                  : "All Environments"
              }
              value={environments}
              options={environmentOptions.map((e) => ({ label: e, value: e }))}
              onChange={setEnvironments}
            />
          </Box>
        )}
      </Flex>
      {missingEnvironments && (
        <Text as="p" size="sm" color="text-mid" mt="1">
          {datasource.name} has no environments set.{" "}
          <Link href={`/datasources/${datasource.id}`}>Set environments</Link>
        </Text>
      )}
    </Box>
  );
}
