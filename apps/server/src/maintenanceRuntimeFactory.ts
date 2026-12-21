import type { PersistentCooldownStore } from "@mdcz/runtime/cooldown";
import type { CrawlerProvider } from "@mdcz/runtime/crawler";
import { MaintenanceRuntime, type MaintenanceRuntimeDependencies } from "@mdcz/runtime/maintenance";
import type { NetworkClient } from "@mdcz/runtime/network";
import {
  applyPosterTagBadgesIfNeeded,
  DownloadManager,
  FileOrganizer,
  NfoGenerator,
  PosterWatermarkService,
  type SiteResultSink,
  TranslateService,
} from "@mdcz/runtime/scrape";
import { runtimeLoggerService } from "@mdcz/runtime/shared";
import type { TranslationMappingStore } from "@mdcz/runtime/translate";
import type { ServerConfigService } from "./services/configService";

export interface ServerMaintenanceRuntimeDependencies {
  config: ServerConfigService;
  onPublished?: MaintenanceRuntimeDependencies["onPublished"];
  prepareScrapeItem?: MaintenanceRuntimeDependencies["prepareScrapeItem"];
  networkClient: NetworkClient;
  crawlerProvider: CrawlerProvider;
  imageHostCooldownStore: PersistentCooldownStore;
  mappingStore?: TranslationMappingStore;
  recordSiteResults: SiteResultSink;
  loadSiteResults: MaintenanceRuntimeDependencies["loadSiteResults"];
}

export const createServerMaintenanceRuntime = (deps: ServerMaintenanceRuntimeDependencies): MaintenanceRuntime => {
  const logger = runtimeLoggerService.getLogger("maintenance");
  const watermarkService = new PosterWatermarkService({
    dataDir: deps.config.runtimePaths.dataDir,
  });
  return new MaintenanceRuntime({
    onPublished: deps.onPublished,
    crawlerProvider: deps.crawlerProvider,
    recordSiteResults: deps.recordSiteResults,
    loadSiteResults: deps.loadSiteResults,
    logger,
    prepareScrapeItem: deps.prepareScrapeItem,
    config: deps.config,
    downloadManager: new DownloadManager(deps.networkClient, {
      imageHostCooldownStore: deps.imageHostCooldownStore,
      logger,
    }),
    fileOrganizer: new FileOrganizer(logger),
    nfoGenerator: new NfoGenerator(),
    postProcessAssets: async ({ configuration, ...input }) =>
      await applyPosterTagBadgesIfNeeded({
        ...input,
        config: configuration,
        dataDir: deps.config.runtimePaths.dataDir,
        logger,
        watermarkService,
      }),
    signalService: {
      setProgress: () => undefined,
      showLogText: () => undefined,
    },
    translateService: new TranslateService(deps.networkClient, { logger, mappingStore: deps.mappingStore }),
  });
};
