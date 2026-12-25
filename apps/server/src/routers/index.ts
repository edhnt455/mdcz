import { MediaDirectoryUnavailableError, MediaLibrarySettingsError, toMediaLibraryDto } from "@mdcz/runtime/library";
import { ScrapeRunnerError } from "@mdcz/runtime/scrape";
import { containsStrmFiles } from "@mdcz/runtime/scrape/utils/strm";
import { notificationsSchema } from "@mdcz/shared/config";
import { deletionBatchInputSchema, deletionJobInputSchema } from "@mdcz/shared/deletions";
import { embyDeletionSettingsSchema, unboundTargetSchema } from "@mdcz/shared/embyDeletion";
import { libraryEditStartInputSchema } from "@mdcz/shared/libraryEdit";
import {
  mediaLibraryIdInputSchema,
  mediaLibrarySettingsSchema,
  mediaLibrarySourceInputSchema,
  mediaLibraryUpdateInputSchema,
} from "@mdcz/shared/mediaLibrary";
import { moviePilotSettingsSchema } from "@mdcz/shared/moviePilot";
import {
  pendingBatchInputSchema,
  pendingConfirmUncensoredInputSchema,
  pendingIdInputSchema,
  pendingRetryInputSchema,
} from "@mdcz/shared/pending";
import { scrapeConflictInputSchema, scrapeConflictResolveSchema } from "@mdcz/shared/scrapeConflict";
import type { HealthResponse } from "@mdcz/shared/serverDtos";
import {
  activityListInputSchema,
  apiKeyCreateInputSchema,
  appPreviewPosterBadgesInputSchema,
  authLoginInputSchema,
  cancelCandidatesInputSchema,
  configImportInputSchema,
  configPathInputSchema,
  configProfileCreateInputSchema,
  configProfileImportInputSchema,
  configProfileNameInputSchema,
  configUpdateInputSchema,
  crawlerProbeSiteConnectivityInputSchema,
  fileActionInputSchema,
  fileCheckInputSchema,
  libraryAvailabilityInputSchema,
  libraryDeleteInputSchema,
  libraryDetailInputSchema,
  libraryFacetInputSchema,
  libraryFileRemoveInputSchema,
  libraryListInputSchema,
  libraryMatchesInputSchema,
  libraryRelinkInputSchema,
  librarySummaryInputSchema,
  logListInputSchema,
  maintenanceApplyInputSchema,
  maintenanceDiscardSessionInputSchema,
  maintenanceSessionInputSchema,
  maintenanceStartInputSchema,
  maintenanceUpdateDraftInputSchema,
  mediaRootEnsurePathInputSchema,
  mediaServerTestInputSchema,
  networkCheckCookiesInputSchema,
  nfoReadInputSchema,
  nfoWriteInputSchema,
  personSyncStartInputSchema,
  posterCropSaveInputSchema,
  rootBrowserInputSchema,
  scanCandidatesInputSchema,
  scanStartInputSchema,
  scanTaskIdInputSchema,
  scrapeRerunDirectoryInputSchema,
  scrapeResultIdInputSchema,
  scrapeStartInputSchema,
  scrapeTaskControlInputSchema,
  serverPathSuggestInputSchema,
  setupCompleteInputSchema,
  toolExecuteInputSchema,
  translateTestInputSchema,
} from "@mdcz/shared/serverDtos";
import { subtitleJobBatchInputSchema, subtitleJobListInputSchema } from "@mdcz/shared/subtitleJobs";
import { TRPCError } from "@trpc/server";
import { createHealthPayload } from "../http/health";
import { decorateTaskLog } from "../services/runtimeLogService";
import { mapConfigError, protectedProcedure, setupProcedure, t } from "./context";

const rejectInvalidLibrary = (error: unknown): never => {
  if (error instanceof MediaLibrarySettingsError || error instanceof MediaDirectoryUnavailableError)
    throw new TRPCError({ code: "BAD_REQUEST", message: error.message, cause: error });
  throw error;
};

const scrapeLaunchProcedure = protectedProcedure;

export const appRouter = t.router({
  auth: t.router({
    setup: t.procedure.query(async ({ ctx }) => {
      return await ctx.services.auth.status();
    }),
    login: t.procedure
      .input(authLoginInputSchema)
      .mutation(async ({ ctx, input }) => await ctx.services.auth.login(input.password)),
    logout: t.procedure.mutation(async ({ ctx }) => await ctx.services.auth.logout(ctx.token)),
    status: t.procedure.query(async ({ ctx }) => {
      return await ctx.services.auth.status(ctx.token);
    }),
  }),
  app: t.router({
    previewPosterBadges: protectedProcedure
      .input(appPreviewPosterBadgesInputSchema)
      .mutation(async ({ ctx, input }) => await ctx.services.runtimeActions.previewPosterBadges(input)),
    ensureWatermarkDirectory: protectedProcedure.mutation(
      async ({ ctx }) => await ctx.services.runtimeActions.ensureWatermarkDirectory(),
    ),
  }),
  browser: t.router({
    list: protectedProcedure
      .input(rootBrowserInputSchema)
      .query(async ({ ctx, input }) => await ctx.services.browser.list(input)),
  }),
  serverPaths: t.router({
    suggest: protectedProcedure
      .input(serverPathSuggestInputSchema)
      .query(async ({ ctx, input }) => await ctx.services.serverPaths.suggest(input)),
  }),
  crawler: t.router({
    listSites: protectedProcedure.query(async ({ ctx }) => await ctx.services.runtimeActions.listCrawlerSites()),
    probeSiteConnectivity: protectedProcedure
      .input(crawlerProbeSiteConnectivityInputSchema)
      .mutation(async ({ ctx, input }) => await ctx.services.runtimeActions.probeSiteConnectivity(input)),
  }),
  mediaServer: t.router({
    test: protectedProcedure
      .input(mediaServerTestInputSchema)
      .mutation(({ ctx, input }) => ctx.services.runtimeActions.testMediaServer(input)),
  }),
  network: t.router({
    checkCookies: protectedProcedure
      .input(networkCheckCookiesInputSchema)
      .mutation(({ ctx, input }) => ctx.services.runtimeActions.checkCookies(input)),
  }),
  translate: t.router({
    test: protectedProcedure
      .input(translateTestInputSchema)
      .mutation(async ({ ctx, input }) => await ctx.services.runtimeActions.testTranslation(input)),
  }),
  config: t.router({
    defaults: protectedProcedure.query(({ ctx }) => ctx.services.config.defaults()),
    export: protectedProcedure.query(async ({ ctx }) => await ctx.services.config.export()),
    read: protectedProcedure.query(async ({ ctx }) => await ctx.services.config.get()),
    import: protectedProcedure.input(configImportInputSchema).mutation(async ({ ctx, input }) => {
      try {
        return await ctx.services.config.import(input.content);
      } catch (error) {
        return mapConfigError(error);
      }
    }),
    reset: protectedProcedure
      .input(configPathInputSchema)
      .mutation(async ({ ctx, input }) => await ctx.services.config.reset(input?.path)),
    update: protectedProcedure.input(configUpdateInputSchema).mutation(async ({ ctx, input }) => {
      try {
        return await ctx.services.config.update(input);
      } catch (error) {
        return mapConfigError(error);
      }
    }),
    profiles: t.router({
      list: protectedProcedure.query(async ({ ctx }) => await ctx.services.config.listProfiles()),
      create: protectedProcedure
        .input(configProfileCreateInputSchema)
        .mutation(
          async ({ ctx, input }) =>
            await ctx.services.config.createProfile(input.name, { copyFromActive: input.copyFromActive }),
        ),
      switch: protectedProcedure
        .input(configProfileNameInputSchema)
        .mutation(async ({ ctx, input }) => await ctx.services.config.switchProfile(input.name)),
      delete: protectedProcedure
        .input(configProfileNameInputSchema)
        .mutation(async ({ ctx, input }) => await ctx.services.config.deleteProfile(input.name)),
      export: protectedProcedure
        .input(configProfileNameInputSchema)
        .mutation(async ({ ctx, input }) => await ctx.services.config.exportProfile(input.name)),
      import: protectedProcedure.input(configProfileImportInputSchema).mutation(async ({ ctx, input }) => {
        try {
          return await ctx.services.config.importProfile(input);
        } catch (error) {
          return mapConfigError(error);
        }
      }),
    }),
  }),
  health: t.router({
    read: t.procedure.query((): HealthResponse => createHealthPayload()),
  }),
  system: t.router({
    about: protectedProcedure.query(async ({ ctx }) => await ctx.services.system.about()),
  }),
  logs: t.router({
    list: protectedProcedure.input(logListInputSchema).query(async ({ ctx, input }) => {
      const kind = input?.kind ?? "all";
      if (kind === "runtime") {
        return ctx.services.runtimeLogs.list(input);
      }
      const scanLogs = await ctx.services.scans.logs();
      const taskIdFilter = new Set(input?.taskIds ?? []);
      const taskLogsClearedAt = ctx.services.runtimeLogs.getTaskLogsClearedAt();
      const taskLogs = scanLogs.logs
        .map(decorateTaskLog)
        .filter((log) => taskIdFilter.size === 0 || taskIdFilter.has(log.taskId))
        .filter((log) => !taskLogsClearedAt || log.createdAt > taskLogsClearedAt);
      const runtimeLogs = kind === "task" ? [] : ctx.services.runtimeLogs.list(input).logs;
      return {
        logs: [...taskLogs, ...runtimeLogs].sort((left, right) => left.createdAt.localeCompare(right.createdAt)),
      };
    }),
    clearRuntime: protectedProcedure.mutation(({ ctx }) => {
      const cleared = ctx.services.runtimeLogs.clear();
      ctx.services.runtimeLogs.clearTaskLogs();
      return {
        ok: true as const,
        cleared,
      };
    }),
  }),
  activity: t.router({
    clearCompleted: protectedProcedure.mutation(({ ctx }) => ctx.services.activity.clearCompleted()),
    list: protectedProcedure
      .input(activityListInputSchema)
      .query(async ({ ctx, input }) => await ctx.services.activity.list(input?.limit)),
  }),
  deletions: t.router({
    clearCompleted: protectedProcedure.mutation(({ ctx }) => ctx.services.deletions.clearCompleted()),
    resolveManually: protectedProcedure
      .input(deletionJobInputSchema)
      .mutation(({ ctx, input }) => ctx.services.deletions.resolveManually(input.id)),
    list: protectedProcedure.query(({ ctx }) => ctx.services.deletions.list()),
    detail: protectedProcedure
      .input(deletionJobInputSchema)
      .query(({ ctx, input }) => ctx.services.deletions.detail(input.id)),
    retry: protectedProcedure
      .input(deletionJobInputSchema)
      .mutation(({ ctx, input }) => ctx.services.deletions.retry(input.id)),
    retryBatch: protectedProcedure
      .input(deletionBatchInputSchema)
      .mutation(({ ctx, input }) => ctx.services.deletions.retryBatch(input.ids)),
    deleteBatch: protectedProcedure
      .input(deletionBatchInputSchema)
      .mutation(({ ctx, input }) => ctx.services.deletions.deleteBatch(input.ids)),
  }),
  library: t.router({
    edit: t.router({
      start: protectedProcedure
        .input(libraryEditStartInputSchema)
        .mutation(({ ctx, input }) => ctx.services.libraryEdit.start(input)),
      status: protectedProcedure.query(({ ctx }) => ctx.services.libraryEdit.status()),
    }),
    removeFile: protectedProcedure
      .input(libraryFileRemoveInputSchema)
      .mutation(async ({ ctx, input }) => ctx.services.library.removeFile(input)),
    availability: protectedProcedure
      .input(libraryAvailabilityInputSchema)
      .query(async ({ ctx, input }) => await ctx.services.library.availability(input)),
    list: protectedProcedure
      .input(libraryListInputSchema)
      .query(async ({ ctx, input }) => await ctx.services.library.list(input)),
    matches: protectedProcedure
      .input(libraryMatchesInputSchema)
      .query(async ({ ctx, input }) => await ctx.services.library.matches(input)),
    checkFiles: protectedProcedure
      .input(fileCheckInputSchema)
      .mutation(({ ctx, input }) => ctx.services.library.checkFiles(input)),
    summary: protectedProcedure
      .input(librarySummaryInputSchema)
      .query(async ({ ctx, input }) => await ctx.services.library.summary(input)),
    facet: protectedProcedure
      .input(libraryFacetInputSchema)
      .query(async ({ ctx, input }) => await ctx.services.library.facet(input)),
    detail: protectedProcedure
      .input(libraryDetailInputSchema)
      .query(async ({ ctx, input }) => await ctx.services.library.detail(input.id)),
    refresh: protectedProcedure
      .input(libraryDetailInputSchema)
      .mutation(async ({ ctx, input }) => await ctx.services.library.refresh(input.id)),
    relink: protectedProcedure
      .input(libraryRelinkInputSchema)
      .mutation(async ({ ctx, input }) => await ctx.services.library.relink(input)),
    delete: protectedProcedure
      .input(libraryDeleteInputSchema)
      .mutation(async ({ ctx, input }) => await ctx.services.library.deleteEntries(input.ids)),
    rescan: protectedProcedure.input(libraryDetailInputSchema).mutation(async ({ ctx, input }) => {
      const detail = await ctx.services.library.detail(input.id);
      const file = detail.entry.fileRefs.find((file) => file.id === detail.entry.displayFileId);
      if (!file) throw new Error("影片没有可显示的文件");
      return await ctx.services.scans.start(file.rootId);
    }),
  }),
  overview: t.router({
    summary: protectedProcedure.query(async ({ ctx }) => await ctx.services.library.overview()),
    removeRecentAcquisition: protectedProcedure
      .input(libraryDetailInputSchema)
      .mutation(async ({ ctx, input }) => await ctx.services.library.removeRecentAcquisition(input.id)),
  }),
  tools: t.router({
    catalog: protectedProcedure.query(({ ctx }) => ctx.services.tools.catalog()),
    execute: protectedProcedure
      .input(toolExecuteInputSchema)
      .mutation(async ({ ctx, input }) => await ctx.services.tools.execute(input)),
    startPersonSync: protectedProcedure
      .input(personSyncStartInputSchema)
      .mutation(({ ctx, input }) => ctx.services.personSync.start(input)),
    personSyncStatus: protectedProcedure.query(({ ctx }) => ctx.services.personSync.snapshot()),
  }),
  libraries: t.router({
    list: protectedProcedure.query(async ({ ctx }) => ({
      libraries: (await ctx.services.libraries.list()).map(toMediaLibraryDto),
    })),
    create: protectedProcedure.input(mediaLibrarySettingsSchema).mutation(async ({ ctx, input }) => {
      const library = toMediaLibraryDto(await ctx.services.libraries.create(input).catch(rejectInvalidLibrary));
      await ctx.services.libraryWatch.refresh();
      ctx.services.qbittorrent.refresh();
      return library;
    }),
    update: protectedProcedure.input(mediaLibraryUpdateInputSchema).mutation(async ({ ctx, input }) => {
      const library = toMediaLibraryDto(
        await ctx.services.libraries.update(input.id, input.settings).catch(rejectInvalidLibrary),
      );
      await ctx.services.libraryWatch.refresh();
      ctx.services.qbittorrent.refresh();
      return library;
    }),
    delete: protectedProcedure.input(mediaLibraryIdInputSchema).mutation(async ({ ctx, input }) => {
      await ctx.services.libraries.delete(input.id);
      await ctx.services.libraryWatch.refresh();
      ctx.services.qbittorrent.refresh();
      return { success: true as const };
    }),
    previewNaming: protectedProcedure
      .input(mediaLibrarySettingsSchema)
      .mutation(async ({ ctx, input }) => ({ items: await ctx.services.libraries.previewNaming(input) })),
    probeStubs: protectedProcedure
      .input(mediaLibrarySourceInputSchema)
      .query(async ({ input }) => ({ hasStubs: await containsStrmFiles(input.sourcePath) })),
  }),
  pending: t.router({
    newFiles: protectedProcedure.query(async ({ ctx }) => await ctx.services.pending.list(true)),
    jobs: protectedProcedure.query(async ({ ctx }) => await ctx.services.pending.jobs()),
    retryJob: protectedProcedure
      .input(pendingIdInputSchema)
      .mutation(async ({ ctx, input }) => await ctx.services.pending.retryJob(input.id)),
    batch: protectedProcedure
      .input(pendingBatchInputSchema)
      .mutation(async ({ ctx, input }) => await ctx.services.pending.batch(input)),
    list: protectedProcedure.query(async ({ ctx }) => await ctx.services.pending.list()),
    detail: protectedProcedure
      .input(pendingIdInputSchema)
      .query(async ({ ctx, input }) => await ctx.services.pending.detail(input.id)),
    retry: protectedProcedure
      .input(pendingRetryInputSchema)
      .mutation(async ({ ctx, input }) => await ctx.services.pending.retry(input)),
    retryNumberRecognition: protectedProcedure
      .input(pendingIdInputSchema)
      .mutation(async ({ ctx, input }) => await ctx.services.pending.retryNumberRecognition(input.id)),
    confirmUncensored: protectedProcedure
      .input(pendingConfirmUncensoredInputSchema)
      .mutation(async ({ ctx, input }) => await ctx.services.pending.confirmUncensored(input)),
    copyAsIs: protectedProcedure.input(pendingIdInputSchema).mutation(async ({ ctx, input }) => {
      await ctx.services.pending.copyAsIs(input.id);
      return { success: true as const };
    }),
    ignore: protectedProcedure.input(pendingIdInputSchema).mutation(async ({ ctx, input }) => {
      await ctx.services.pending.ignore(input.id);
      return { success: true as const };
    }),
    delete: protectedProcedure
      .input(pendingIdInputSchema)
      .mutation(async ({ ctx, input }) => await ctx.services.pending.delete(input.id)),
  }),
  subtitleUpdates: t.router({
    list: protectedProcedure
      .input(subtitleJobListInputSchema)
      .query(({ ctx, input }) => ctx.services.subtitleUpdates.list(input)),
    get: protectedProcedure
      .input(pendingIdInputSchema)
      .query(({ ctx, input }) => ctx.services.subtitleUpdates.get(input.id, "workbench")),
    clearCompleted: protectedProcedure.mutation(({ ctx }) => ctx.services.subtitleUpdates.clearCompleted()),
    retry: protectedProcedure
      .input(pendingIdInputSchema)
      .mutation(({ ctx, input }) => ctx.services.subtitleUpdates.retry(input.id)),
    listFailed: protectedProcedure.query(({ ctx }) => ctx.services.subtitleUpdates.listFailed()),
    retryBatch: protectedProcedure
      .input(subtitleJobBatchInputSchema)
      .mutation(({ ctx, input }) => ctx.services.subtitleUpdates.retryBatch(input)),
    ignoreBatch: protectedProcedure
      .input(subtitleJobBatchInputSchema)
      .mutation(({ ctx, input }) => ctx.services.subtitleUpdates.ignoreBatch(input)),
  }),
  apiKeys: t.router({
    list: protectedProcedure.query(async ({ ctx }) => await ctx.services.auth.listApiKeys()),
    create: protectedProcedure
      .input(apiKeyCreateInputSchema)
      .mutation(async ({ ctx, input }) => await ctx.services.auth.createApiKey(input)),
    delete: protectedProcedure.input(pendingIdInputSchema).mutation(async ({ ctx, input }) => {
      await ctx.services.auth.deleteApiKey(input.id);
      return { success: true as const };
    }),
  }),
  notifications: t.router({
    test: protectedProcedure.input(notificationsSchema).mutation(async ({ ctx, input }) => {
      await ctx.services.automation.testNotification(input);
      return { success: true as const };
    }),
  }),
  integrations: t.router({
    status: protectedProcedure.query(({ ctx }) => ({
      cloudDrive: ctx.services.libraryWatch.cloudDriveActivity(),
      qbittorrent: ctx.services.qbittorrent.status(),
    })),
  }),
  embyDeletion: t.router({
    status: protectedProcedure.query(async ({ ctx }) => await ctx.services.embyDeletion.status()),
    configure: protectedProcedure
      .input(embyDeletionSettingsSchema)
      .mutation(async ({ ctx, input }) => await ctx.services.embyDeletion.configure(input)),
    rotateSecret: protectedProcedure.mutation(async ({ ctx }) => await ctx.services.embyDeletion.rotateSecret()),
    reconcile: protectedProcedure.mutation(async ({ ctx }) => await ctx.services.embyDeletion.reconcile()),
    configureMoviePilot: protectedProcedure
      .input(moviePilotSettingsSchema)
      .mutation(async ({ ctx, input }) => await ctx.services.embyDeletion.configureMoviePilot(input)),
    testMoviePilot: protectedProcedure.mutation(async ({ ctx }) => await ctx.services.embyDeletion.testMoviePilot()),
    recheckSource: protectedProcedure
      .input(unboundTargetSchema)
      .mutation(({ ctx, input }) => ctx.services.embyDeletion.recheckSource(input)),
    deleteLocalSource: protectedProcedure
      .input(unboundTargetSchema)
      .mutation(({ ctx, input }) => ctx.services.embyDeletion.deleteLocalSource(input)),
    bindSources: protectedProcedure.mutation(async ({ ctx }) => await ctx.services.embyDeletion.bindSources()),
  }),
  mediaRoots: t.router({
    ensurePath: protectedProcedure
      .input(mediaRootEnsurePathInputSchema)
      .mutation(async ({ ctx, input }) => await ctx.services.mediaRoots.ensurePath(input)),
    list: protectedProcedure.query(async ({ ctx }) => await ctx.services.mediaRoots.list()),
  }),
  maintenance: t.router({
    execute: protectedProcedure
      .input(maintenanceApplyInputSchema)
      .mutation(async ({ ctx, input }) => await ctx.services.maintenance.execute(input)),
    pause: protectedProcedure
      .input(maintenanceSessionInputSchema)
      .mutation(async ({ ctx, input }) => await ctx.services.maintenance.pause(input)),
    getActiveSession: protectedProcedure.query(async ({ ctx }) => await ctx.services.maintenance.getActiveSession()),
    updateDraft: protectedProcedure
      .input(maintenanceUpdateDraftInputSchema)
      .mutation(async ({ ctx, input }) => await ctx.services.maintenance.updateDraft(input)),
    discardSession: protectedProcedure
      .input(maintenanceDiscardSessionInputSchema)
      .mutation(async ({ ctx, input }) => await ctx.services.maintenance.discardSession(input)),
    resume: protectedProcedure
      .input(maintenanceSessionInputSchema)
      .mutation(async ({ ctx, input }) => await ctx.services.maintenance.resume(input)),
    start: protectedProcedure.input(maintenanceStartInputSchema).mutation(async ({ ctx, input }) => {
      try {
        return await ctx.services.maintenance.start(input);
      } catch (error) {
        if (error instanceof MediaDirectoryUnavailableError)
          throw new TRPCError({ code: "BAD_REQUEST", message: error.message, cause: error });
        throw error;
      }
    }),
    stop: protectedProcedure
      .input(maintenanceSessionInputSchema)
      .mutation(async ({ ctx, input }) => await ctx.services.maintenance.stop(input)),
  }),
  persistence: t.router({
    status: protectedProcedure.query(async ({ ctx }) => ({
      ok: ctx.services.persistence.initialized,
      path: ctx.services.persistence.databasePath,
    })),
  }),
  scans: t.router({
    cancelCandidates: protectedProcedure.input(cancelCandidatesInputSchema).mutation(async ({ ctx, input }) => {
      await ctx.services.scans.cancelCandidates(input.scanId);
      return { ok: true as const };
    }),
    candidates: protectedProcedure
      .input(scanCandidatesInputSchema)
      .query(async ({ ctx, input }) => await ctx.services.scans.candidates(input)),
    detail: protectedProcedure
      .input(scanTaskIdInputSchema)
      .query(async ({ ctx, input }) => await ctx.services.scans.detail(input.taskId)),
    events: protectedProcedure
      .input(scanTaskIdInputSchema)
      .query(async ({ ctx, input }) => await ctx.services.scans.events(input.taskId)),
    list: protectedProcedure.query(async ({ ctx }) => await ctx.services.scans.list()),
    retry: protectedProcedure
      .input(scanTaskIdInputSchema)
      .mutation(async ({ ctx, input }) => await ctx.services.scans.retry(input.taskId)),
    start: protectedProcedure
      .input(scanStartInputSchema)
      .mutation(async ({ ctx, input }) => await ctx.services.scans.start(input.rootId)),
  }),
  scrape: t.router({
    conflictPreview: protectedProcedure
      .input(scrapeConflictInputSchema)
      .query(async ({ ctx, input }) => ctx.services.scrape.conflicts.preview(input)),
    conflictResolve: protectedProcedure
      .input(scrapeConflictResolveSchema)
      .mutation(async ({ ctx, input }) => ctx.services.scrape.conflicts.resolve(input)),
    removeRecord: protectedProcedure
      .input(fileActionInputSchema)
      .mutation(async ({ ctx, input }) => await ctx.services.scrape.removeRecord(input)),
    history: protectedProcedure
      .input(scrapeTaskControlInputSchema.optional())
      .query(async ({ ctx, input }) => await ctx.services.scrape.history(input)),
    liveRuns: protectedProcedure.query(async ({ ctx }) => await ctx.services.scrape.liveRuns()),
    snapshot: protectedProcedure
      .input(scrapeTaskControlInputSchema)
      .query(async ({ ctx, input }) => await ctx.services.scrape.snapshot(input)),
    nfoRead: protectedProcedure
      .input(nfoReadInputSchema)
      .query(async ({ ctx, input }) => await ctx.services.scrape.nfoRead(input)),
    nfoWrite: protectedProcedure
      .input(nfoWriteInputSchema)
      .mutation(async ({ ctx, input }) => await ctx.services.scrape.nfoWrite(input)),
    posterCropSession: protectedProcedure
      .input(scrapeResultIdInputSchema)
      .query(async ({ ctx, input }) => await ctx.services.scrape.posterCropSession(input.id)),
    posterCropSave: protectedProcedure
      .input(posterCropSaveInputSchema)
      .mutation(async ({ ctx, input }) => await ctx.services.scrape.posterCropSave(input)),
    pause: protectedProcedure
      .input(scrapeTaskControlInputSchema)
      .mutation(async ({ ctx, input }) => ({ runId: await ctx.services.scrape.pause(input) })),
    result: protectedProcedure
      .input(scrapeResultIdInputSchema)
      .query(async ({ ctx, input }) => await ctx.services.scrape.result(input.id)),
    resume: protectedProcedure
      .input(scrapeTaskControlInputSchema)
      .mutation(async ({ ctx, input }) => ({ runId: await ctx.services.scrape.resume(input) })),
    retry: scrapeLaunchProcedure
      .input(scrapeTaskControlInputSchema)
      .mutation(async ({ ctx, input }) => ({ runId: (await ctx.services.scrape.retry(input)).task.id })),
    rerunDirectory: scrapeLaunchProcedure
      .input(scrapeRerunDirectoryInputSchema)
      .mutation(async ({ ctx, input }) => ({ runId: (await ctx.services.scrape.rerunDirectory(input)).task.id })),
    start: scrapeLaunchProcedure.input(scrapeStartInputSchema).mutation(async ({ ctx, input }) => {
      try {
        return { runId: (await ctx.services.scrape.start(input)).task.id };
      } catch (error) {
        if (
          error instanceof MediaDirectoryUnavailableError ||
          ("refreshMovieIds" in input && error instanceof ScrapeRunnerError)
        )
          throw new TRPCError({ code: "BAD_REQUEST", message: error.message, cause: error });
        throw error;
      }
    }),
    stop: protectedProcedure
      .input(scrapeTaskControlInputSchema)
      .mutation(async ({ ctx, input }) => ({ runId: await ctx.services.scrape.stop(input) })),
  }),
  setup: t.router({
    complete: setupProcedure.input(setupCompleteInputSchema).mutation(async ({ ctx, input }) => {
      return await ctx.services.auth.completeSetup(input);
    }),
    status: t.procedure.query(async ({ ctx }) => {
      const mediaRootStatus = await ctx.services.mediaRoots.setupStatus();
      const authStatus = await ctx.services.auth.status(ctx.token);
      return {
        configured: !authStatus.setupRequired,
        setupRequired: Boolean(authStatus.setupRequired),
        mediaRootCount: mediaRootStatus.mediaRootCount,
        environmentPasswordConfigured: Boolean(authStatus.environmentPasswordConfigured),
      };
    }),
  }),
});

export type AppRouter = typeof appRouter;
