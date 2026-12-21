import { existsSync } from "node:fs";
import path from "node:path";
import type { ActorSourceProvider } from "@mdcz/runtime/actorSource";
import { resolveSiteProxyUrl, siteNetworkKey } from "@mdcz/runtime/config";
import { PersistentCooldownStore } from "@mdcz/runtime/cooldown";
import { CrawlerProvider, FetchGateway } from "@mdcz/runtime/crawler";
import { MediaLibraryService, PendingService } from "@mdcz/runtime/library";
import type { MaintenanceRuntime } from "@mdcz/runtime/maintenance";
import { notifyMediaServersOfPublish } from "@mdcz/runtime/mediaserver";
import { NetworkClient } from "@mdcz/runtime/network";
import { ActorImageService, createJavdbNetworkPolicy, type PrepareScrapeItem } from "@mdcz/runtime/scrape";
import { NumberRecognitionService } from "@mdcz/runtime/scrape/NumberRecognitionService";
import { LlmApiClient } from "@mdcz/runtime/scrape/translate/engines/LlmApiClient";
import { LlmRequestService } from "@mdcz/runtime/scrape/translate/engines/LlmRequestService";
import { runtimeLoggerService } from "@mdcz/runtime/shared";
import { LibraryTaskConflictError, LibraryTaskGate } from "@mdcz/runtime/tasks";
import type { FileTranslationMappingStore } from "@mdcz/runtime/translate";
import { embyDeletionNotificationSchema } from "@mdcz/shared/embyDeletion";
import {
  automationRecentInputSchema,
  automationScrapeStartInputSchema,
  cloudDriveNotifySchema,
} from "@mdcz/shared/serverDtos";
import { type CreateFastifyContextOptions, fastifyTRPCPlugin } from "@trpc/server/adapters/fastify";
import Fastify, { type FastifyInstance } from "fastify";
import sharp from "sharp";
import { createServerActorSourceProvider } from "./actorSourceFactory";
import { getBearerToken } from "./http/auth";
import { applyCorsHeaders } from "./http/cors";
import { createHealthPayload } from "./http/health";
import { registerLibraryAssets } from "./http/libraryAssets";
import { writeTaskEventsStream } from "./http/sse";
import { defaultWebStaticDir, registerStaticWeb } from "./http/staticWeb";
import { createServerMaintenanceRuntime } from "./maintenanceRuntimeFactory";
import { appRouter } from "./routers";
import type { RouterContext } from "./routers/context";
import type { ServerServices } from "./services";
import { ActivityService } from "./services/activityService";
import { AuthenticationError, AuthService } from "./services/authService";
import { AutomationService } from "./services/automationService";
import { BrowserService } from "./services/browserService";
import { ServerConfigService } from "./services/configService";
import { DeletionService } from "./services/deletionService";
import { EmbyDeletionService } from "./services/embyDeletionService";
import { LibraryDeletionService } from "./services/libraryDeletionService";
import { LibraryEditService } from "./services/libraryEditService";
import { LibraryService } from "./services/libraryService";
import { LibraryWatchService } from "./services/libraryWatchService";
import { MaintenanceService } from "./services/maintenanceService";
import { MediaRootService } from "./services/mediaRootService";
import { PendingDeletionService } from "./services/pendingDeletionService";
import { ServerPersistenceService } from "./services/persistenceService";
import { PersonSyncService } from "./services/personSyncService";
import { QbittorrentService } from "./services/qbittorrentService";
import { RuntimeActionService } from "./services/runtimeActionService";
import { RuntimeLogService } from "./services/runtimeLogService";
import { ScanQueueService } from "./services/scanQueueService";
import { ScrapeService, type ScrapeServiceResources } from "./services/scrapeService";
import { ServerPathService } from "./services/serverPathService";
import { StageNameChecker } from "./services/stageNameChecker";
import { SubtitleUpdateService, subtitleUpdateInputSchema } from "./services/subtitleUpdateService";
import { SystemService } from "./services/systemService";
import { ToolsService } from "./services/toolsService";
import { createTaskEventBus } from "./taskEvents";
import { createServerTranslationMappingStore } from "./translationMappingStore";

export interface ServerResourceOverrides {
  networkClient?: NetworkClient;
  fetchGateway?: FetchGateway;
  crawlerProvider?: CrawlerProvider;
  imageHostCooldownStore?: PersistentCooldownStore;
  actorImageService?: ActorImageService;
  actorSourceProvider?: ActorSourceProvider;
  mappingStore?: FileTranslationMappingStore;
  aggregationService?: ScrapeServiceResources["aggregationService"];
  prepareScrapeItem?: PrepareScrapeItem;
  maintenanceRuntime?: MaintenanceRuntime;
}

export interface BuildServerOptions {
  services?: Partial<ServerServices>;
  resources?: ServerResourceOverrides;
  webStaticDir?: string | false;
  readOnly?: boolean;
  dispatch?: RouterContext["dispatch"];
  isDeletionRunning?: (source: "emby" | "duplicate", id: string) => boolean;
}

export interface ServerApp {
  fastify: FastifyInstance;
  services: ServerServices;
}

export const buildServer = (options: BuildServerOptions = {}): ServerApp => {
  const config = options.services?.config ?? new ServerConfigService();
  const persistence =
    options.services?.persistence ?? new ServerPersistenceService(config.runtimePaths, options.readOnly);
  const taskEvents = options.services?.taskEvents ?? createTaskEventBus();
  const mediaRoots = options.services?.mediaRoots ?? new MediaRootService(persistence);
  const runtimeLogs =
    options.services?.runtimeLogs ??
    new RuntimeLogService(1000, taskEvents, options.readOnly ? undefined : config.runtimePaths.logDir);
  const libraries =
    options.services?.libraries ??
    new MediaLibraryService(
      async () => await config.get(),
      async (patch, expected) => await config.update(patch, expected),
      mediaRoots,
      async () => (await persistence.getState()).repositories.libraryState,
    );
  config.onDiagnostic((event) => {
    runtimeLogs.getLogger("config").warn(`配置档案 ${event.profileName} 的配置事件 ${event.kind}：${event.message}`);
  });
  runtimeLoggerService.setFactory((name) => runtimeLogs.getLogger(name));
  // libvips keeps cached WebP inputs open, and Windows refuses to rename or delete an open file, failing publication.
  sharp.cache({ files: 0 });
  const mappingStore = options.resources?.mappingStore ?? createServerTranslationMappingStore();
  const networkClient =
    options.resources?.networkClient ??
    new NetworkClient({
      getProxyUrl: (site) => resolveSiteProxyUrl(config.getComputed(), site),
      getTimeoutMs: () => config.getComputed().networkTimeoutMs,
      getRetryCount: () => config.getComputed().networkRetryCount,
    });
  const applyJavdbNetworkPolicy = createJavdbNetworkPolicy(networkClient);
  const unsubscribeJavdbConfig = config.onChange(({ configuration }) => applyJavdbNetworkPolicy(configuration));
  const fetchGateway = options.resources?.fetchGateway ?? new FetchGateway(networkClient);
  const crawlerProvider =
    options.resources?.crawlerProvider ??
    new CrawlerProvider({
      fetchGateway,
      siteRequestConfigRegistrar: networkClient,
      getSiteNetworkKey: (site) => siteNetworkKey(config.getComputed(), site),
    });
  const imageHostCooldownStore =
    options.resources?.imageHostCooldownStore ??
    new PersistentCooldownStore({
      filePath: path.join(config.runtimePaths.dataDir, "image-host-cooldowns.json"),
      logger: runtimeLoggerService.getLogger("ImageHostCooldownStore"),
    });
  const actorImageService = options.resources?.actorImageService ?? new ActorImageService();
  const actorSourceProvider =
    options.resources?.actorSourceProvider ??
    createServerActorSourceProvider(networkClient, actorImageService, async () =>
      (await libraries.list()).flatMap((library) => [library.sourcePath, library.outputPath].filter(Boolean)),
    );
  const stageLogger = runtimeLoggerService.getLogger("StageNames");
  const stageNames = new StageNameChecker({
    filePath: path.join(config.runtimePaths.dataDir, "actor-stage-names.json"),
    actorSources: actorSourceProvider,
    configuration: () => config.get(),
    logger: stageLogger,
  });
  const checkPublished = (actors: string[]) =>
    void stageNames.checkPublished(actors).catch((error) => stageLogger.warn(String(error)));
  const personSync =
    options.services?.personSync ?? new PersonSyncService(config, taskEvents, { networkClient, actorSourceProvider });
  const unsubscribePersonConfig = config.onChange((event) => personSync.configurationChanged(event.configuration));
  const taskGate = new LibraryTaskGate();
  const subtitleUpdates = new SubtitleUpdateService({
    config,
    persistence,
    roots: mediaRoots,
    network: networkClient,
    imageHostCooldownStore,
    events: taskEvents,
    logger: runtimeLogs.getLogger("SubtitleUpdate"),
  });
  const scrape =
    options.services?.scrape ??
    new ScrapeService(persistence, mediaRoots, config, taskEvents, {
      libraries,
      taskGate,
      networkClient,
      crawlerProvider,
      isMaintenanceBusy: () => maintenance.isBusy,
      imageHostCooldownStore,
      mappingStore,
      onActorPhotosPublished: (configuration, data) => {
        personSync.published(configuration, data);
        checkPublished(data.actors);
      },
      aggregationService: options.resources?.aggregationService,
      prepareScrapeItem: options.resources?.prepareScrapeItem,
    });
  const invalidateLibrary = () => {
    library.invalidateAvailability();
    taskEvents.invalidate("pending", "pending-actions", "library");
  };
  const pendingDeletion = new PendingDeletionService({
    persistence,
    config,
    libraries,
    logger: runtimeLogs.getLogger("PendingDeletion"),
    isBusy: () => maintenance.isBusy,
    invalidate: invalidateLibrary,
  });
  const libraryDeletion = new LibraryDeletionService(
    persistence,
    () => config.get(),
    pendingDeletion,
    () => pending.wake(),
    invalidateLibrary,
  );
  const library =
    options.services?.library ??
    new LibraryService(persistence, mediaRoots, libraries, () => config.get(), libraryDeletion);
  const maintenanceRuntime =
    options.resources?.maintenanceRuntime ??
    createServerMaintenanceRuntime({
      config,
      prepareScrapeItem: options.resources?.prepareScrapeItem,
      networkClient,
      crawlerProvider,
      imageHostCooldownStore,
      mappingStore,
      onPublished: (directories, configuration, data) => {
        personSync.published(configuration, data);
        checkPublished(data.actors);
        void notifyMediaServersOfPublish(
          networkClient,
          configuration,
          directories,
          runtimeLoggerService.getLogger("MediaServerNotify"),
        );
      },
      recordSiteResults: async (number, results) =>
        (await persistence.getState()).repositories.siteResults.record(number, results),
      loadSiteResults: async (number) => (await persistence.getState()).repositories.siteResults.list(number),
    });
  const maintenance =
    options.services?.maintenance ??
    new MaintenanceService(persistence, mediaRoots, taskEvents, maintenanceRuntime, libraries, taskGate);
  const scans = options.services?.scans ?? new ScanQueueService(persistence, mediaRoots, taskEvents, config);
  const system = options.services?.system ?? new SystemService();
  const libraryWatch =
    options.services?.libraryWatch ??
    new LibraryWatchService({
      config,
      libraries,
      mediaRoots,
      scrape,
      maintenance,
      persistence,
      logger: runtimeLogs.getLogger("LibraryWatch"),
      onPending: () => taskEvents.invalidate("pending"),
    });
  let librarySettings = JSON.stringify([]);
  const unsubscribeLibraryConfig = config.onChange(({ configuration }) => {
    if (options.readOnly) return;
    const next = JSON.stringify(configuration.libraries);
    if (next === librarySettings) return;
    librarySettings = next;
    taskEvents.invalidate("config", "library", "pending");
    void libraryWatch
      .refresh()
      .catch((error) =>
        runtimeLogs
          .getLogger("LibraryWatch")
          .error(`刷新媒体库失败：${error instanceof Error ? error.message : String(error)}`),
      );
  });
  const activity =
    options.services?.activity ??
    new ActivityService({ libraries, scans, scrape, maintenance, persistence, taskEvents });
  const automation: AutomationService =
    options.services?.automation ??
    new AutomationService({
      activity,
      scrape,
      config,
      libraries,
      libraryWatch,
      mediaRoots,
      persistence,
      taskEvents,
      logger: runtimeLogs.getLogger("Automation"),
    });
  scrape.onPending = (count) => automation.notePending(count);
  const pending =
    options.services?.pending ??
    new PendingService({
      libraries,
      repositories: async () => (await persistence.getState()).repositories,
      mediaRoots,
      deleteFile: async (id, progress) => await pendingDeletion.delete(id, progress),
      deleteLibraryFile: (id, target, progress) => libraryDeletion.execute(id, target, progress),
      captureDelete: async (id) => await pendingDeletion.capture(id),
      isMediaBusy: async () => {
        if (maintenance.isBusy || (await scrape.liveRuns()).runs.length > 0) return true;
        try {
          taskGate.assertAvailable("pending");
          return false;
        } catch (error) {
          if (error instanceof LibraryTaskConflictError) return true;
          throw error;
        }
      },
      startScrape: async (input) => ({ taskId: (await scrape.start(input)).task.id }),
      getConfiguration: async () => await config.get(),
      updateConfiguration: async (patch) => await config.update(patch),
      maintenanceRuntime,
      recognitionService: new NumberRecognitionService(
        new LlmRequestService(runtimeLogs.getLogger("NumberRecognition"), new LlmApiClient(networkClient)),
      ),
      onChanged: () => taskEvents.invalidate("pending", "pending-actions", "scrape-history", "library"),
      onProgress: () => taskEvents.invalidate("pending-actions"),
      onLibraryChanged: () => taskEvents.invalidate("library"),
    });
  taskGate.track("pending", () => pending.isExecuting);
  const embyDeletion =
    options.services?.embyDeletion ??
    new EmbyDeletionService({
      persistence,
      libraries,
      maintenance,
      taskEvents,
      invalidateAvailability: () => library.invalidateAvailability(),
      logger: runtimeLogs.getLogger("EmbyDeletion"),
      config,
    });
  const services: ServerServices = {
    deletions:
      options.services?.deletions ??
      new DeletionService({
        persistence,
        config,
        emby: embyDeletion,
        scrape,
        pending,
        invalidate: invalidateLibrary,
        isRunning: options.isDeletionRunning,
      }),
    activity,
    automation,
    auth: options.services?.auth ?? new AuthService(config.runtimePaths, persistence, undefined, options.readOnly),
    browser: options.services?.browser ?? new BrowserService(mediaRoots),
    embyDeletion,
    config,
    libraries,
    libraryWatch,
    library,
    libraryEdit:
      options.services?.libraryEdit ??
      new LibraryEditService(config, persistence, mediaRoots, taskEvents, taskGate, networkClient),
    maintenance,
    mediaRoots,
    persistence,
    personSync,
    runtimeLogs,
    runtimeActions:
      options.services?.runtimeActions ?? new RuntimeActionService(config, networkClient, crawlerProvider),
    pending,
    qbittorrent:
      options.services?.qbittorrent ??
      new QbittorrentService({
        config,
        automation,
        libraries,
        persistence,
        logger: runtimeLogs.getLogger("qBittorrent"),
      }),
    scans,
    scrape,
    serverPaths: options.services?.serverPaths ?? new ServerPathService(mediaRoots, config, libraries),
    system,
    subtitleUpdates,
    taskEvents,
    tools:
      options.services?.tools ??
      new ToolsService(config, mediaRoots, scrape, persistence, {
        actorSourceProvider,
        stageNames,
        networkClient,
        crawlerProvider,
      }),
  };
  const fastify = Fastify({
    logger: false,
  });
  // Plain HTTP routes (automation callbacks, asset and event streams) throw AuthenticationError; a rejected
  // credential is 401, not the 500 a bare Error would produce. tRPC formats its own errors.
  fastify.setErrorHandler((error, _request, reply) => {
    if (error instanceof AuthenticationError) {
      return reply.code(401).send({ statusCode: 401, error: "Unauthorized", message: error.message });
    }
    reply.send(error);
  });
  const shutdownController = new AbortController();

  fastify.addHook("onReady", async () => {
    await services.persistence.initialize();
    if (options.readOnly) return;
    await services.config.load();
    // Settings that moved into libraries become the first library before the configuration is saved without them.
    const legacy = services.config.takeLegacyConversion();
    if (legacy) {
      await services.libraries.adoptLegacyConfiguration(legacy);
      await services.config.save(await services.config.get());
    }
    await services.scans.recoverInterrupted();
    await subtitleUpdates.start();
    await services.auth.status();
    await services.pending.start();
    await services.libraryWatch.start();
    services.automation.start();
    services.qbittorrent.start();
    services.embyDeletion.start();
    services.personSync.activate();
  });

  fastify.addHook("preClose", async () => {
    shutdownController.abort();
  });

  let closed = false;
  fastify.addHook("onClose", async () => {
    if (closed) return;
    closed = true;
    if (options.readOnly) {
      unsubscribeJavdbConfig();
      unsubscribePersonConfig();
      unsubscribeLibraryConfig();
      await services.persistence.close();
      await runtimeLogs.close();
      return;
    }
    services.automation.close();
    await subtitleUpdates.close();
    await services.pending.close();
    unsubscribeJavdbConfig();
    unsubscribePersonConfig();
    unsubscribeLibraryConfig();
    await services.personSync.close();
    await stageNames.close();
    await services.embyDeletion.close();
    // An in-flight poll submits through library watch, so it ends first.
    const results = await Promise.allSettled([services.qbittorrent.close()]);
    results.push(...(await Promise.allSettled([services.libraryWatch.close()])));
    results.push(
      ...(await Promise.allSettled([
        services.scans.close(),
        services.scrape.close(),
        services.maintenance.close(),
        services.libraryEdit.close(),
      ])),
    );
    results.push(...(await Promise.allSettled([imageHostCooldownStore.flush()])));
    results.push(...(await Promise.allSettled([services.persistence.close()])));
    results.push(...(await Promise.allSettled([runtimeLogs.close()])));
    const errors = results.flatMap((result) => (result.status === "rejected" ? [result.reason] : []));
    if (errors.length) throw new AggregateError(errors, "服务关闭失败");
  });

  fastify.addHook("onRequest", async (request, reply) => {
    applyCorsHeaders(request, reply);
    if (request.method === "OPTIONS") {
      return reply.code(204).send();
    }
  });

  const webStaticDir =
    options.webStaticDir === false ? null : path.resolve(options.webStaticDir ?? defaultWebStaticDir());
  const hasStaticWeb = Boolean(webStaticDir && existsSync(path.join(webStaticDir, "index.html")));
  if (!hasStaticWeb) {
    fastify.get("/", async () => createHealthPayload());
  }
  fastify.get("/health", async () => createHealthPayload());
  fastify.get("/ready", async (_request, reply) => {
    if (shutdownController.signal.aborted || !services.persistence.initialized) {
      return reply.code(503).send({ status: "unavailable" });
    }
    try {
      const { database } = await services.persistence.getState();
      database.sqlite.prepare("SELECT count(*) FROM media_roots").get();
      return { status: "ready" };
    } catch (error) {
      runtimeLogs.getLogger("readiness").error(String(error));
      return reply.code(503).send({ status: "unavailable" });
    }
  });

  fastify.get("/api/automation/library/recent", async (request) => {
    await services.auth.assertAutomation(getBearerToken(request));
    const input = automationRecentInputSchema.parse(request.query);
    return await services.automation.recent(input);
  });

  fastify.get("/api/automation/webhooks/status", async (request) => {
    await services.auth.assertAutomation(getBearerToken(request));
    return await services.automation.deliveryStatus();
  });

  fastify.post("/api/automation/scrape/start", async (request) => {
    await services.auth.assertAutomation(getBearerToken(request));
    // Downloaders pass the path as a query parameter (see the qBittorrent command); scripts may send JSON.
    const input = automationScrapeStartInputSchema.parse({
      ...(request.query as object),
      ...(request.body && typeof request.body === "object" ? request.body : {}),
    });
    return await services.automation.scrapeStart(input);
  });

  fastify.post("/api/automation/subtitles/updated", async (request, reply) => {
    await services.auth.assertAutomation(getBearerToken(request));
    const input = subtitleUpdateInputSchema.safeParse(request.body);
    if (!input.success) return reply.code(400).send({ error: "字幕更新通知无效", details: input.error.issues });
    const job = await subtitleUpdates.enqueue(input.data);
    return reply.code(202).send(job);
  });

  fastify.get<{ Params: { taskId: string } }>("/api/automation/subtitles/jobs/:taskId", async (request, reply) => {
    await services.auth.assertAutomation(getBearerToken(request));
    const job = await subtitleUpdates.get(request.params.taskId);
    return job ?? reply.code(404).send({ error: "未找到字幕更新任务" });
  });

  // CloudDrive2's file system watcher. Answered at once, so scanning a FUSE subtree never stalls CloudDrive.
  fastify.post("/api/webhooks/clouddrive", async (request, reply) => {
    await services.auth.assertAutomation(getBearerToken(request));
    services.libraryWatch.submitCloudDriveChanges(cloudDriveNotifySchema.parse(request.body).data);
    return reply.code(204).send();
  });

  fastify.post<{ Params: { token: string } }>(
    "/api/webhooks/emby/:token",
    { bodyLimit: 256 * 1024 },
    async (request, reply) => {
      await services.embyDeletion.assertToken(request.params.token);
      const input = embyDeletionNotificationSchema.safeParse(request.body);
      if (!input.success) {
        runtimeLogs
          .getLogger("EmbyDeletion")
          .warn(`通知字段无效：${input.error.issues.map((issue) => issue.path.join(".")).join(", ")}`);
        return reply.code(400).send({ error: "Emby 通知无效" });
      }
      const result = await services.embyDeletion.accept(input.data);
      return reply.code(result.duplicate ? 200 : 202).send(result);
    },
  );

  fastify.register(fastifyTRPCPlugin, {
    prefix: "/trpc",
    trpcOptions: {
      router: appRouter,
      allowMethodOverride: true,
      createContext: ({ req }: CreateFastifyContextOptions) => ({
        services,
        token: getBearerToken(req),
        dispatch: options.dispatch,
      }),
    },
  });

  fastify.get("/events/tasks", async (request, reply) => {
    await services.auth.assertAuthenticated(getBearerToken(request));
    reply.hijack();
    await writeTaskEventsStream(
      services,
      reply.raw,
      request.headers.origin,
      request.headers.host,
      shutdownController.signal,
    );
  });

  registerLibraryAssets(fastify, services);

  if (hasStaticWeb && webStaticDir) {
    registerStaticWeb(fastify, webStaticDir);
  }

  return {
    fastify,
    services,
  };
};
