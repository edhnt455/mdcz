import type { Configuration } from "./config";
import type {
  DeletionBatchInput,
  DeletionBatchResult,
  DeletionJob,
  DeletionJobInput,
  DeletionJobList,
  DeletionRetryResponse,
} from "./deletions";
import type { EmbyDeletionSettings, EmbyDeletionStatus, UnboundTarget } from "./embyDeletion";
import type { LibraryEditJobDto, LibraryEditStartInput } from "./libraryEdit";
import type { MaintenanceActiveSessionSnapshot } from "./maintenanceTasks";
import type {
  MediaLibraryDto,
  MediaLibraryIdInput,
  MediaLibraryListResponse,
  MediaLibrarySettingsInput,
  MediaLibrarySourceInput,
  MediaLibraryStubProbeResponse,
  MediaLibraryUpdateInput,
} from "./mediaLibrary";
import type { MoviePilotSettings } from "./moviePilot";
import type {
  LibraryDeletionResponse,
  PendingActionJob,
  PendingActionResponse,
  PendingBatchInput,
  PendingBatchResponse,
  PendingConfirmUncensoredInput,
  PendingDetailResponse,
  PendingIdInput,
  PendingListResponse,
  PendingRetryInput,
  PendingRetryResponse,
} from "./pending";
import type {
  ActivityListInput,
  ActivityListResponse,
  ApiKeyCreateInput,
  ApiKeyCreateResponse,
  ApiKeyListResponse,
  AppEnsureWatermarkDirectoryResponse,
  AppPreviewPosterBadgesInput,
  AppPreviewPosterBadgesResponse,
  AuthLoginInput,
  AuthSessionDto,
  ConfigImportInput,
  ConfigPathInput,
  ConfigProfileCreateInput,
  ConfigProfileExportResponse,
  ConfigProfileImportInput,
  ConfigProfileImportResponse,
  ConfigProfileListResponse,
  ConfigProfileNameInput,
  ConfigProfileNameResponse,
  ConfigUpdateInput,
  CrawlerListSitesResponse,
  CrawlerProbeSiteConnectivityInput,
  FileActionInput,
  FileActionResponse,
  FileCheckInput,
  FileCheckState,
  HealthResponse,
  IntegrationStatusResponse,
  LibraryAvailabilityInput,
  LibraryAvailabilityResponse,
  LibraryDeleteInput,
  LibraryDetailInput,
  LibraryDetailResponse,
  LibraryFacetInput,
  LibraryFacetOption,
  LibraryListInput,
  LibraryListResponse,
  LibraryMatchesInput,
  LibraryMatchesResponse,
  LibraryRelinkInput,
  LibrarySummaryInput,
  LibrarySummaryResponse,
  LogListInput,
  LogListResponse,
  MaintenanceApplyInput,
  MaintenanceDiscardSessionInput,
  MaintenanceMutationAckDto,
  MaintenanceSessionInput,
  MaintenanceStartInput,
  MaintenanceUpdateDraftInput,
  MediaRootEnsurePathInput,
  MediaRootEnsurePathResponse,
  MediaRootListResponse,
  MediaServerTestInputDto,
  MediaServerTestResponse,
  NetworkCheckCookiesInput,
  NetworkCheckCookiesResponse,
  NfoReadInput,
  NfoReadResponse,
  NfoWriteInput,
  NfoWriteResponse,
  NotificationTestInputDto,
  OverviewSummaryResponse,
  PersistenceStatusDto,
  PersonSyncJobDto,
  PersonSyncStartInput,
  PersonSyncStateDto,
  PosterCropSaveInput,
  PosterCropSessionResponse,
  RootBrowserInput,
  RootBrowserResponse,
  ScanCandidatesInput,
  ScanCandidatesResponse,
  ScanStartInput,
  ScanTaskDetailResponse,
  ScanTaskDto,
  ScanTaskIdInput,
  ScanTaskListResponse,
  ScrapeHistoryResponse,
  ScrapeLiveRunsResponse,
  ScrapeMutationAckDto,
  ScrapeRerunDirectoryInput,
  ScrapeResultDetailResponse,
  ScrapeResultIdInput,
  ScrapeRunSnapshotDto,
  ScrapeStartInput,
  ScrapeTaskControlInput,
  ServerPathSuggestInput,
  ServerPathSuggestResponse,
  SetupCompleteInput,
  SetupStatusDto,
  SiteConnectivityProbeResponse,
  SystemAboutResponse,
  TaskEventListResponse,
  ToolCatalogResponse,
  ToolExecuteInput,
  ToolExecuteResponse,
  TranslateTestInputDto,
  TranslateTestResponse,
} from "./serverDtos";
import type {
  FailedSubtitleJob,
  SubtitleJob,
  SubtitleJobBatchInput,
  SubtitleJobList,
  SubtitleJobListInput,
} from "./subtitleJobs";
import type { NamingPreviewItem } from "./types";

export interface ServerApiContract {
  deletions: {
    list(): Promise<DeletionJobList>;
    resolveManually(input: DeletionJobInput): Promise<{ success: true }>;
    clearCompleted(): Promise<{ cleared: number }>;
    detail(input: DeletionJobInput): Promise<DeletionJob>;
    retry(input: DeletionJobInput): Promise<DeletionRetryResponse>;
    retryBatch(input: DeletionBatchInput): Promise<DeletionBatchResult>;
    deleteBatch(input: DeletionBatchInput): Promise<DeletionBatchResult>;
  };
  auth: {
    setup(): Promise<AuthSessionDto>;
    login(input: AuthLoginInput): Promise<AuthSessionDto>;
    logout(): Promise<AuthSessionDto>;
    status(): Promise<AuthSessionDto>;
  };
  app: {
    ensureWatermarkDirectory(): Promise<AppEnsureWatermarkDirectoryResponse>;
    previewPosterBadges(input: AppPreviewPosterBadgesInput): Promise<AppPreviewPosterBadgesResponse>;
  };
  browser: {
    list(input: RootBrowserInput): Promise<RootBrowserResponse>;
  };
  crawler: {
    listSites(): Promise<CrawlerListSitesResponse>;
    probeSiteConnectivity(input: CrawlerProbeSiteConnectivityInput): Promise<SiteConnectivityProbeResponse>;
  };
  mediaServer: { test(input: MediaServerTestInputDto): Promise<MediaServerTestResponse> };
  network: {
    checkCookies(input?: NetworkCheckCookiesInput): Promise<NetworkCheckCookiesResponse>;
  };
  translate: {
    test(input: TranslateTestInputDto): Promise<TranslateTestResponse>;
  };
  serverPaths: {
    suggest(input: ServerPathSuggestInput): Promise<ServerPathSuggestResponse>;
  };
  config: {
    defaults(): Promise<Configuration>;
    export(): Promise<string>;
    import(input: ConfigImportInput): Promise<Configuration>;
    read(): Promise<Configuration>;
    reset(input?: Exclude<ConfigPathInput, undefined>): Promise<Configuration>;
    update(input: ConfigUpdateInput): Promise<Configuration>;
    profiles: {
      list(): Promise<ConfigProfileListResponse>;
      create(input: ConfigProfileCreateInput): Promise<ConfigProfileNameResponse>;
      switch(input: ConfigProfileNameInput): Promise<Configuration>;
      delete(input: ConfigProfileNameInput): Promise<ConfigProfileNameResponse>;
      export(input: ConfigProfileNameInput): Promise<ConfigProfileExportResponse>;
      import(input: ConfigProfileImportInput): Promise<ConfigProfileImportResponse>;
    };
  };
  health: {
    read(): Promise<HealthResponse>;
  };
  system: {
    about(): Promise<SystemAboutResponse>;
  };
  logs: {
    list(input?: LogListInput): Promise<LogListResponse>;
    clearRuntime(): Promise<{ ok: true; cleared: number }>;
  };
  maintenance: {
    execute(input: MaintenanceApplyInput): Promise<MaintenanceMutationAckDto>;
    pause(input: MaintenanceSessionInput): Promise<MaintenanceMutationAckDto>;
    getActiveSession(): Promise<MaintenanceActiveSessionSnapshot | null>;
    updateDraft(input: MaintenanceUpdateDraftInput): Promise<MaintenanceMutationAckDto>;
    discardSession(input?: MaintenanceDiscardSessionInput): Promise<MaintenanceMutationAckDto>;
    resume(input: MaintenanceSessionInput): Promise<MaintenanceMutationAckDto>;
    start(input: MaintenanceStartInput): Promise<MaintenanceMutationAckDto>;
    stop(input: MaintenanceSessionInput): Promise<MaintenanceMutationAckDto>;
  };
  activity: {
    list(input?: ActivityListInput): Promise<ActivityListResponse>;
    clearCompleted(): Promise<{ cleared: number }>;
  };
  library: {
    edit: {
      start(input: LibraryEditStartInput): Promise<LibraryEditJobDto>;
      status(): Promise<LibraryEditJobDto | null>;
    };
    removeFile(input: import("./serverDtos").LibraryFileRemoveInput): Promise<LibraryDeletionResponse>;
    availability(input: LibraryAvailabilityInput): Promise<LibraryAvailabilityResponse>;
    list(input?: LibraryListInput): Promise<LibraryListResponse>;
    matches(input: LibraryMatchesInput): Promise<LibraryMatchesResponse>;
    checkFiles(input: FileCheckInput): Promise<FileCheckState>;
    summary(input?: LibrarySummaryInput): Promise<LibrarySummaryResponse>;
    facet(input: LibraryFacetInput): Promise<LibraryFacetOption[]>;
    detail(input: LibraryDetailInput): Promise<LibraryDetailResponse>;
    refresh(input: LibraryDetailInput): Promise<LibraryDetailResponse>;
    rescan(input: LibraryDetailInput): Promise<ScanTaskDto>;
    relink(input: LibraryRelinkInput): Promise<LibraryDetailResponse>;
    delete(input: LibraryDeleteInput): Promise<LibraryDeletionResponse>;
  };
  overview: {
    summary(): Promise<OverviewSummaryResponse>;
    removeRecentAcquisition(input: LibraryDetailInput): Promise<{ success: true }>;
  };
  libraries: {
    list(): Promise<MediaLibraryListResponse>;
    create(input: MediaLibrarySettingsInput): Promise<MediaLibraryDto>;
    update(input: MediaLibraryUpdateInput): Promise<MediaLibraryDto>;
    delete(input: MediaLibraryIdInput): Promise<{ success: true }>;
    previewNaming(input: MediaLibrarySettingsInput): Promise<{ items: NamingPreviewItem[] }>;
    probeStubs(input: MediaLibrarySourceInput): Promise<MediaLibraryStubProbeResponse>;
  };
  pending: {
    newFiles(): Promise<PendingListResponse>;
    jobs(): Promise<{ jobs: PendingActionJob[] }>;
    retryJob(input: PendingIdInput): Promise<PendingActionResponse>;
    batch(input: PendingBatchInput): Promise<PendingBatchResponse>;
    list(): Promise<PendingListResponse>;
    detail(input: PendingIdInput): Promise<PendingDetailResponse>;
    retry(input: PendingRetryInput): Promise<PendingRetryResponse>;
    retryNumberRecognition(input: PendingIdInput): Promise<PendingDetailResponse>;
    confirmUncensored(input: PendingConfirmUncensoredInput): Promise<PendingActionResponse>;
    copyAsIs(input: PendingIdInput): Promise<{ success: true }>;
    ignore(input: PendingIdInput): Promise<{ success: true }>;
    delete(input: PendingIdInput): Promise<PendingActionResponse>;
  };
  subtitleUpdates: {
    list(input: SubtitleJobListInput): Promise<SubtitleJobList>;
    get(input: { id: string }): Promise<SubtitleJob | null>;
    clearCompleted(): Promise<{ cleared: number }>;
    retry(input: { id: string }): Promise<{ taskId: string }>;
    listFailed(): Promise<FailedSubtitleJob[]>;
    retryBatch(input: SubtitleJobBatchInput): Promise<{ queued: number }>;
    ignoreBatch(input: SubtitleJobBatchInput): Promise<{ ignored: number }>;
  };
  apiKeys: {
    list(): Promise<ApiKeyListResponse>;
    create(input: ApiKeyCreateInput): Promise<ApiKeyCreateResponse>;
    delete(input: { id: string }): Promise<{ success: true }>;
  };
  notifications: {
    test(input: NotificationTestInputDto): Promise<{ success: true }>;
  };
  integrations: {
    status(): Promise<IntegrationStatusResponse>;
  };
  embyDeletion: {
    status(): Promise<EmbyDeletionStatus>;
    configure(input: EmbyDeletionSettings): Promise<EmbyDeletionStatus>;
    rotateSecret(): Promise<{ token: string }>;
    reconcile(): Promise<{ queued: number }>;
    configureMoviePilot(input: MoviePilotSettings): Promise<EmbyDeletionStatus>;
    testMoviePilot(): Promise<{ storage: string }>;
    recheckSource(input: UnboundTarget): Promise<{ verified: number; unverified: number }>;
    deleteLocalSource(input: UnboundTarget): Promise<{ success: true }>;
    bindSources(): Promise<{ verified: number; unverified: number }>;
  };
  mediaRoots: {
    ensurePath(input: MediaRootEnsurePathInput): Promise<MediaRootEnsurePathResponse>;
    list(): Promise<MediaRootListResponse>;
  };
  persistence: {
    status(): Promise<PersistenceStatusDto>;
  };
  tools: {
    catalog(): Promise<ToolCatalogResponse>;
    execute(input: ToolExecuteInput): Promise<ToolExecuteResponse>;
    startPersonSync(input: PersonSyncStartInput): Promise<PersonSyncJobDto>;
    personSyncStatus(): Promise<PersonSyncStateDto>;
  };
  scans: {
    cancelCandidates(input: { scanId: string }): Promise<{ ok: true }>;
    candidates(input: ScanCandidatesInput): Promise<ScanCandidatesResponse>;
    detail(input: ScanTaskIdInput): Promise<ScanTaskDetailResponse>;
    events(input: ScanTaskIdInput): Promise<TaskEventListResponse>;
    list(): Promise<ScanTaskListResponse>;
    retry(input: ScanTaskIdInput): Promise<ScanTaskDto>;
    start(input: ScanStartInput): Promise<ScanTaskDto>;
  };
  scrape: {
    conflictPreview(
      input: import("./scrapeConflict").ScrapeConflictInput,
    ): Promise<import("./scrapeConflict").ScrapeConflictPreview>;
    conflictResolve(
      input: import("./scrapeConflict").ScrapeConflictResolveInput,
    ): Promise<import("./scrapeConflict").ScrapeConflictResolution>;
    liveRuns(): Promise<ScrapeLiveRunsResponse>;
    snapshot(input: ScrapeTaskControlInput): Promise<ScrapeRunSnapshotDto>;
    removeRecord(input: FileActionInput): Promise<FileActionResponse>;
    history(input?: ScrapeTaskControlInput): Promise<ScrapeHistoryResponse>;
    nfoRead(input: NfoReadInput): Promise<NfoReadResponse>;
    nfoWrite(input: NfoWriteInput): Promise<NfoWriteResponse>;
    posterCropSession(input: ScrapeResultIdInput): Promise<PosterCropSessionResponse>;
    posterCropSave(input: PosterCropSaveInput): Promise<PosterCropSessionResponse>;
    pause(input: ScrapeTaskControlInput): Promise<ScrapeMutationAckDto>;
    result(input: ScrapeResultIdInput): Promise<ScrapeResultDetailResponse>;
    resume(input: ScrapeTaskControlInput): Promise<ScrapeMutationAckDto>;
    retry(input: ScrapeTaskControlInput): Promise<ScrapeMutationAckDto>;
    rerunDirectory(input: ScrapeRerunDirectoryInput): Promise<ScrapeMutationAckDto>;
    start(input: ScrapeStartInput): Promise<ScrapeMutationAckDto>;
    stop(input: ScrapeTaskControlInput): Promise<ScrapeMutationAckDto>;
  };
  setup: {
    complete(input: SetupCompleteInput): Promise<AuthSessionDto>;
    status(): Promise<SetupStatusDto>;
  };
}
