import { registeredMediaLocations } from "@mdcz/runtime";
import type { ActorSourceProvider } from "@mdcz/runtime/actorSource";
import type { CrawlerProvider } from "@mdcz/runtime/crawler";
import { parseLibraryCrawlerData, resolveInputRootPath } from "@mdcz/runtime/library";
import { LocalScanService } from "@mdcz/runtime/maintenance";
import { checkEmbyConnection, checkJellyfinConnection } from "@mdcz/runtime/mediaserver";
import type { NetworkClient } from "@mdcz/runtime/network";
import { AggregationService, LlmApiClient, NfoGenerator, TranslateService, toTarget } from "@mdcz/runtime/scrape";
import { normalizeTypedNumber } from "@mdcz/runtime/scrape/utils/number";
import { runtimeLoggerService } from "@mdcz/runtime/shared";
import {
  applyAmazonPosters,
  applyBatchNfoTranslations,
  createSymlinks,
  lookupAmazonPoster,
  matchSubtitles,
  scanAmazonPosters,
  scanBatchNfoTranslations,
} from "@mdcz/runtime/tools";
import { mappingFields } from "@mdcz/shared/config";
import { resolveManualScrapeRoute } from "@mdcz/shared/manualScrapeUrl";
import type { ToolCatalogResponse, ToolExecuteInput, ToolExecuteResponse } from "@mdcz/shared/serverDtos";
import { TOOL_DEFINITIONS } from "@mdcz/shared/toolCatalog";
import type { ServerConfigService } from "./configService";
import type { MediaRootService } from "./mediaRootService";
import type { ServerPersistenceService } from "./persistenceService";
import type { ScrapeService } from "./scrapeService";
export interface ToolsServiceDependencies {
  actorSourceProvider: ActorSourceProvider;
  stageNames: import("./stageNameChecker").StageNameChecker;
  networkClient: NetworkClient;
  crawlerProvider: CrawlerProvider;
}

export class ToolsService {
  private readonly networkClient: NetworkClient;
  private readonly crawlerProvider: CrawlerProvider;
  private readonly translate: TranslateService;
  private readonly localScanService = new LocalScanService(async (paths) => {
    const state = await this.persistence.getState();
    return registeredMediaLocations(state.repositories.library, (id) => state.repositories.mediaRoots.get(id), paths);
  });
  private readonly llmApiClient: LlmApiClient;
  private readonly nfoGenerator = new NfoGenerator();

  constructor(
    private readonly config: ServerConfigService,
    private readonly mediaRoots: MediaRootService,
    private readonly scrape: ScrapeService,
    private readonly persistence: ServerPersistenceService,
    private readonly deps: ToolsServiceDependencies,
  ) {
    this.networkClient = deps.networkClient;
    this.crawlerProvider = deps.crawlerProvider;
    this.translate = new TranslateService(deps.networkClient);
    this.llmApiClient = new LlmApiClient(deps.networkClient);
  }

  catalog(): ToolCatalogResponse {
    return {
      tools: TOOL_DEFINITIONS.map((tool) => ({
        id: tool.id,
      })),
    };
  }

  async execute(input: ToolExecuteInput): Promise<ToolExecuteResponse> {
    switch (input.toolId) {
      case "single-file-scraper": {
        const task = await this.scrape.start({
          refs: [{ rootId: input.rootId, relativePath: input.relativePath }],
          executionMode: "single",
          libraryId: input.libraryId,
          manualUrl: input.manualUrl,
          unpin: input.unpin,
        });
        return { toolId: input.toolId, ok: true, data: task };
      }
      case "crawler-tester": {
        const config = await this.config.get();
        const result = await new AggregationService(this.crawlerProvider, { config }).aggregate(
          normalizeTypedNumber(input.number),
          {
            manualScrape:
              resolveManualScrapeRoute(input.manualUrl, config.network) ??
              (input.site ? { site: input.site } : undefined),
          },
        );
        return { toolId: input.toolId, ok: true, data: result };
      }
      case "media-library-tools": {
        const config = await this.config.get();
        const check =
          input.server === "emby"
            ? await checkEmbyConnection(this.networkClient, config)
            : await checkJellyfinConnection(this.networkClient, config);
        return { toolId: input.toolId, ok: check.success, data: check };
      }
      case "symlink-manager": {
        const result = await createSymlinks(input);
        return { toolId: input.toolId, ok: result.failed === 0, data: result };
      }
      case "name-mappings": {
        if (input.stage) {
          const { repositories } = await this.persistence.getState();
          const actors = repositories.library.listFacet({}, "actors", "", 2147483647);
          const checker = this.deps.stageNames;
          if (input.stage === "check") await checker.checkLibrary(actors.map((a) => a.name));
          if (input.stage === "cancel") checker.cancel();
          return { toolId: input.toolId, ok: true, data: await checker.summary(actors) };
        }
        if (input.actor) {
          const result = await this.deps.actorSourceProvider.lookupStageNames(await this.config.get(), input.actor);
          return { toolId: input.toolId, ok: true, data: result.slice(1) };
        }
        const names = new Map<string, Set<string>>(
          ["actors", ...mappingFields].map((field) => [field, new Set<string>()]),
        );
        const state = await this.persistence.getState();
        for (const json of await state.repositories.library.listCrawlerDataJson()) {
          const data = parseLibraryCrawlerData(json);
          if (!data) continue;
          for (const field of ["actors", ...mappingFields] as const) {
            const value = data[field];
            for (const text of Array.isArray(value) ? value : [value])
              if (text?.trim()) names.get(field)?.add(text.trim());
          }
        }
        return {
          toolId: input.toolId,
          ok: true,
          data: Object.fromEntries([...names].map(([key, values]) => [key, [...values].sort()])),
        };
      }
      case "subtitle-matcher": {
        const [config, state, roots] = await Promise.all([
          this.config.get(),
          this.persistence.getState(),
          this.mediaRoots.listRoots(),
        ]);
        const result = await matchSubtitles(input, {
          videos: state.repositories.library.listPlayedFiles(),
          roots,
          filenameRules: config.scrape,
        });
        return { toolId: input.toolId, ok: result.failed === 0, data: result };
      }
      case "batch-nfo-translator": {
        const config = await this.config.get();
        if (input.action === "scan") {
          if (!input.directory) throw new Error("批量 NFO 翻译扫描需要指定目录");
          if (!input.mode) throw new Error("批量 NFO 翻译扫描需要指定模式");
          if (input.mode === "ignore") throw new Error("忽略翻译需要先选择条目");
          const items = await scanBatchNfoTranslations(input.directory, input.mode, config, {
            localScanService: this.localScanService,
          });
          return { toolId: input.toolId, ok: true, data: { items } };
        }
        if (input.action === "apply") {
          if (!input.mode) throw new Error("应用批量 NFO 翻译需要指定模式");
          const items = input.items ?? [];
          if (items.length > 0) {
            await this.mediaRoots.ensurePathRecord({
              hostPath: resolveInputRootPath(items.map((item) => item.nfoPath)),
            });
          }
          const state = await this.persistence.getState();
          const results = await applyBatchNfoTranslations(
            items,
            config,
            {
              llmApiClient: this.llmApiClient,
              localScanService: this.localScanService,
              logger: runtimeLoggerService.getLogger("BatchNfoTranslator"),
              nfoGenerator: this.nfoGenerator,
              publication: {
                outputs: state.repositories.library,
                library: state.repositories.library,
                roots: await this.mediaRoots.listRoots(),
              },
            },
            { mode: input.mode, maxBatchItems: input.batchSize },
          );
          return { toolId: input.toolId, ok: results.every((item) => item.success), data: { results } };
        }
        if (!input.text) throw new Error("请输入要翻译的文本");
        const translated = await this.translate.translateText(
          input.text,
          toTarget(config.translate.targetLanguage),
          config,
        );
        return { toolId: input.toolId, ok: true, data: { translated } };
      }
      case "amazon-poster": {
        if (input.action === "lookup") {
          if (!input.nfoPath || !input.title) throw new Error("查找 Amazon 海报需要 NFO 路径和标题");
          const result = await lookupAmazonPoster(this.networkClient, input.nfoPath, input.title, {
            logger: runtimeLoggerService.getLogger("AmazonJpImageService"),
          });
          return { toolId: input.toolId, ok: Boolean(result.amazonPosterUrl), data: result };
        }
        if (input.action === "apply") {
          const items = input.items ?? [];
          if (items.length > 0) {
            await this.mediaRoots.ensurePathRecord({
              hostPath: resolveInputRootPath(items.map((item) => item.nfoPath)),
            });
          }
          const state = await this.persistence.getState();
          const results = await applyAmazonPosters(this.networkClient, items, {
            config: await this.config.get(),
            dataDir: this.config.runtimePaths.dataDir,
            outputs: state.repositories.library,
            library: state.repositories.library,
            roots: await this.mediaRoots.listRoots(),
          });
          return { toolId: input.toolId, ok: results.every((item) => item.success), data: { results } };
        }
        if (!input.rootDir) throw new Error("扫描 Amazon 海报需要指定根目录");
        const items = await scanAmazonPosters(input.rootDir);
        return { toolId: input.toolId, ok: true, data: { items } };
      }
    }
  }
}
