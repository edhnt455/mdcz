import { useEffect, useMemo, useState } from "react";
import { DurationFieldWrapper, NumberField, TextField } from "../../config-form/FieldRenderer";
import { AggregationPriorityEditorField } from "../AggregationPriorityEditorField";
import { useSettingsServices } from "../SettingsServices";
import { SettingValues } from "../SettingTopic";
import { AGGREGATION_PRIORITY_KEYS, isRecord } from "../settingsRegistry";

function toStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter((item): item is string => typeof item === "string");
}

function toSiteOptions(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }

  const outputs: string[] = [];
  for (const item of value) {
    if (typeof item === "string") {
      outputs.push(item);
      continue;
    }
    if (isRecord(item) && typeof item.site === "string") {
      outputs.push(item.site);
    }
  }
  return outputs;
}

export function useCrawlerSiteOptions(flatDefaults: Record<string, unknown>): string[] {
  const services = useSettingsServices();
  const [sites, setSites] = useState<string[]>([]);

  useEffect(() => {
    let cancelled = false;

    services
      .listCrawlerSites()
      .then((result) => {
        if (!cancelled) {
          setSites(toSiteOptions(result.sites));
        }
      })
      .catch(() => {
        if (!cancelled) {
          setSites([]);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [services]);

  return useMemo(() => {
    const fromConfig = toStringArray(flatDefaults["scrape.sites"]);
    return Array.from(new Set([...sites, ...fromConfig]));
  }, [sites, flatDefaults]);
}
export function AggregationScrapeSection() {
  return (
    <>
      <NumberField name="aggregation.maxParallelCrawlers" min={1} max={10} />
      <NumberField name="aggregation.perCrawlerTimeoutMs" min={5} max={120} seconds />
      <NumberField name="aggregation.globalTimeoutMs" min={10} max={300} seconds />
    </>
  );
}

export function AggregationBehaviorSection() {
  return (
    <>
      <NumberField name="aggregation.behavior.maxSceneImages" min={0} max={100} />
      <NumberField name="aggregation.behavior.maxActors" min={1} max={100} />
      <NumberField name="aggregation.behavior.maxGenres" min={1} max={100} />
    </>
  );
}

export function AggregationPrioritySection({ siteOptions }: { siteOptions: string[] }) {
  return (
    <>
      {AGGREGATION_PRIORITY_KEYS.map((key) => (
        <AggregationPriorityEditorField key={key} name={key} options={siteOptions} />
      ))}
    </>
  );
}

export function PacingDetails() {
  return (
    <SettingValues>
      <NumberField name="scrape.javdbDelaySeconds" min={0} max={120} />
      <NumberField name="scrape.restAfterCount" min={1} max={500} />
      <DurationFieldWrapper name="scrape.restDuration" />
    </SettingValues>
  );
}
export function NamingDetails() {
  return (
    <SettingValues>
      <TextField name="naming.releaseRule" />
      <TextField name="naming.censoredStyle" />
    </SettingValues>
  );
}
