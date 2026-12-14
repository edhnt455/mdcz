import { isUnrecoverableNetworkError } from "@mdcz/runtime/network";
import { isAbortError } from "@mdcz/runtime/scrape/utils/abort";
import {
  CachedAsyncResolver,
  hasActorProfileFieldValue,
  noopRuntimeLogger,
  type RuntimeLogger,
  toErrorMessage,
} from "@mdcz/runtime/shared";
import { normalizeActorName, resolveActorAliasCandidates, toUniqueActorNames } from "@mdcz/shared/actorAliases";
import type { Configuration } from "@mdcz/shared/config";
import { ActorProfileAggregator } from "./ActorProfileAggregator";
import type { ActorSourceRegistry } from "./registry";
import { mergeActorSourceHints } from "./sourceHints";
import type { ActorLookupQuery, ActorLookupResult, ActorSourceName, ActorSourceResult } from "./types";

const LOOKUP_CACHE_TTL_MS = 5 * 60 * 1000;

export interface ActorSourceProviderDependencies {
  registry: ActorSourceRegistry;
  aggregator?: ActorProfileAggregator;
  /** Receives per-source failures. Hosts inject their own; without one the failures are only returned, not logged. */
  logger?: RuntimeLogger;
}

const uniqueSourceNames = (configuration: Configuration): ActorSourceName[] => {
  const selected = new Set<ActorSourceName>();

  for (const source of configuration.personSync.personOverviewSources) {
    selected.add(source);
  }
  for (const source of configuration.personSync.personImageSources) {
    selected.add(source);
  }

  return Array.from(selected);
};

const mergeAliases = (name: string, aliases: string[]): string[] => {
  return toUniqueActorNames(aliases).filter((alias) => normalizeActorName(alias) !== normalizeActorName(name));
};

const buildExecutionOrder = (
  configuration: Configuration,
  selected: ActorSourceName[],
  requiredField?: string,
): ActorSourceName[] => {
  if (requiredField === "photo_url") {
    return Array.from(new Set(configuration.personSync.personImageSources));
  }

  const ordered: ActorSourceName[] = [];

  if (selected.includes("local")) {
    ordered.push("local");
  }

  for (const sourceName of selected) {
    if (sourceName === "local" || sourceName === "official") {
      continue;
    }
    ordered.push(sourceName);
  }

  if (selected.includes("official")) {
    ordered.push("official");
  }

  return ordered;
};

const mergeLookupQuery = (query: ActorLookupQuery, result: ActorSourceResult): ActorLookupQuery => {
  return {
    ...query,
    aliases: mergeAliases(query.name, [
      result.profile?.name ?? "",
      ...(query.aliases ?? []),
      ...(result.profile?.aliases ?? []),
    ]),
    sourceHints: mergeActorSourceHints(query.sourceHints, result.sourceHints),
  };
};

const normalizeHintsForCache = (hints: ActorLookupQuery["sourceHints"]): string[] => {
  return mergeActorSourceHints(hints).map((hint) => JSON.stringify(hint));
};

const applyConfiguredAliases = (configuration: Configuration, query: ActorLookupQuery): ActorLookupQuery => {
  const resolved = resolveActorAliasCandidates(configuration.personSync.actorAliases, [
    query.name,
    ...(query.aliases ?? []),
  ]);
  const name = resolved.canonicalName || query.name;

  return {
    ...query,
    name,
    aliases: mergeAliases(name, resolved.aliases),
  };
};

export class ActorSourceProvider {
  private readonly logger: RuntimeLogger;

  private readonly aggregator: ActorProfileAggregator;

  private lookupResolver = new CachedAsyncResolver<string, ActorLookupResult>();

  private lookupBucket = "";

  constructor(private readonly deps: ActorSourceProviderDependencies) {
    this.aggregator = deps.aggregator ?? new ActorProfileAggregator();
    this.logger = deps.logger ?? noopRuntimeLogger;
  }

  clearCache(): void {
    this.lookupResolver = new CachedAsyncResolver<string, ActorLookupResult>();
    this.deps.registry.get("official")?.clearCache?.();
  }

  async lookup(configuration: Configuration, query: string | ActorLookupQuery): Promise<ActorLookupResult> {
    const baseQuery: ActorLookupQuery =
      typeof query === "string"
        ? {
            name: query,
            requiredField: undefined,
          }
        : {
            ...query,
            aliases: mergeAliases(query.name, query.aliases ?? []),
            sourceHints: mergeActorSourceHints(query.sourceHints),
          };
    const configuredQuery = applyConfiguredAliases(configuration, baseQuery);
    const normalized = normalizeActorName(configuredQuery.name);
    const bucket = String(Math.floor(Date.now() / LOOKUP_CACHE_TTL_MS));

    if (bucket !== this.lookupBucket) {
      this.lookupResolver = new CachedAsyncResolver<string, ActorLookupResult>();
      this.lookupBucket = bucket;
    }

    if (!normalized) {
      return this.aggregator.aggregate(configuration, configuredQuery, []);
    }

    return this.lookupResolver.resolve(this.buildCacheKey(configuration, normalized, configuredQuery), async () => {
      const selected = uniqueSourceNames(configuration);
      const executionOrder = buildExecutionOrder(configuration, selected, configuredQuery.requiredField);
      const results: ActorSourceResult[] = [];
      let enrichedQuery = configuredQuery;
      if (configuredQuery.requiredField === "photo_url" && !selected.includes("local")) {
        const localContext = await this.lookupSource("local", configuration, configuredQuery);
        enrichedQuery = {
          ...configuredQuery,
          sourceHints: mergeActorSourceHints(configuredQuery.sourceHints, localContext.sourceHints),
        };
      }

      for (const sourceName of executionOrder) {
        const result = await this.lookupSource(sourceName, configuration, enrichedQuery);
        results.push(result);
        if (
          configuredQuery.requiredField &&
          result.success &&
          hasActorProfileFieldValue(result.profile?.[configuredQuery.requiredField])
        ) {
          break;
        }
        enrichedQuery = mergeLookupQuery(enrichedQuery, result);
      }

      return this.aggregator.aggregate(configuration, enrichedQuery, results);
    });
  }

  async lookupStageNames(configuration: Configuration, name: string): Promise<string[]> {
    const key = normalizeActorName(name);
    const warnings: string[] = [];
    for (const source of ["avbase", "minnano"] as const) {
      const result = await this.lookupSource(source, configuration, { name });
      if (!result.success) {
        warnings.push(...result.warnings);
        continue;
      }
      const talent = result.profile ? [result.profile.name, ...(result.profile.aliases ?? [])] : [];
      // A search can return another performer; only one who used the asked name is a match.
      if (talent.some((each) => normalizeActorName(each) === key)) return toUniqueActorNames([name, ...talent]);
    }
    if (warnings.length > 0) throw new Error(warnings.join("\n"));
    return [name];
  }

  private async lookupSource(
    sourceName: ActorSourceName,
    configuration: Configuration,
    query: ActorLookupQuery,
  ): Promise<ActorSourceResult> {
    const source = this.deps.registry.get(sourceName);
    if (!source) {
      return {
        source: sourceName,
        success: false,
        warnings: [`演员来源“${sourceName}”未注册。`],
      };
    }

    try {
      return await source.lookup(configuration, query);
    } catch (error) {
      if (isAbortError(error) || isUnrecoverableNetworkError(error)) throw error;
      const message = `演员来源“${sourceName}”查询 ${query.name} 失败：${toErrorMessage(error)}`;
      this.logger.warn(message);
      return {
        source: sourceName,
        success: false,
        warnings: [message],
      };
    }
  }

  private buildCacheKey(configuration: Configuration, normalizedName: string, query: ActorLookupQuery): string {
    return JSON.stringify({
      name: normalizedName,
      aliases: query.aliases ?? [],
      sourceHints: normalizeHintsForCache(query.sourceHints),
      requiredField: query.requiredField,
      actorPhotoFolder: (configuration.paths.actorPhotoFolder ?? "").trim(),
      personOverviewSources: configuration.personSync.personOverviewSources,
      network: configuration.network,
      personImageSources: configuration.personSync.personImageSources,
      actorAliases: configuration.personSync.actorAliases,
    });
  }
}
