import {
  BAIDU_SERVICE_OPTIONS,
  type Configuration,
  type DeepPartial,
  downloadSchema,
  mirrorUrlSchema,
  type notificationsSchema,
} from "./config";
import { directorySourceSchema, directoryTaskScopeSchema } from "./directoryTasks";
import { TRANSLATION_TARGET_OPTIONS, TranslateEngine, Website } from "./enums";
import { libraryEditJobSchema } from "./libraryEdit";
import { LIBRARY_PAGE_SIZES, LIBRARY_SORT_FIELDS, LIBRARY_SORT_ORDERS } from "./libraryPagination";
import {
  LLM_API_FORMAT_OPTIONS,
  LLM_OUTPUT_FORMAT_OPTIONS,
  LLM_REASONING_OPTIONS,
  LLM_SERVICE_TYPE_OPTIONS,
} from "./llm";
import { assetRefSchema, type RootFileRef, rootFileRefSchema } from "./mediaRef";
import { normalizedCropRegionSchema } from "./posterCrop";
import { scrapeTargetConflictSchema } from "./scrapeConflict";
import { FAILURE_REASONS, siteHealthSchema } from "./siteResults";
import type { MediaCandidate } from "./types";
import { z } from "./zod";

export const maintenancePresetIdSchema = z.enum([
  "import_local",
  "refresh_metadata",
  "remerge",
  "local_organize",
  "rebuild_all",
]);
export type MaintenancePresetIdDto = z.infer<typeof maintenancePresetIdSchema>;

export const mediaRootAvailabilitySchema = z.object({
  available: z.boolean(),
  checkedAt: z.string(),
  error: z.string().nullable(),
});

export type MediaRootAvailabilityDto = z.infer<typeof mediaRootAvailabilitySchema>;

export const mediaRootSchema = z.object({
  id: z.string(),
  displayName: z.string(),
  hostPath: z.string(),
  availability: mediaRootAvailabilitySchema.optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export type MediaRootDto = z.infer<typeof mediaRootSchema>;

export const mediaRootListResponseSchema = z.object({
  roots: z.array(mediaRootSchema),
});

export type MediaRootListResponse = z.infer<typeof mediaRootListResponseSchema>;

export const mediaRootCreateInputSchema = z.object({
  displayName: z.string().trim().min(1),
  hostPath: z.string().trim().min(1),
});

export type MediaRootCreateInput = z.infer<typeof mediaRootCreateInputSchema>;

export const mediaRootEnsurePathInputSchema = z.object({
  displayName: z.string().trim().min(1).optional(),
  hostPath: z.string().trim().min(1),
});

export type MediaRootEnsurePathInput = z.infer<typeof mediaRootEnsurePathInputSchema>;

export const mediaRootEnsurePathResponseSchema = mediaRootSchema.extend({
  relativeDirectory: z.string(),
});

export type MediaRootEnsurePathResponse = z.infer<typeof mediaRootEnsurePathResponseSchema>;

export const rootBrowserInputSchema = z.object({
  rootId: z.string().trim().min(1),
  relativePath: z.string().optional().default(""),
});

export type RootBrowserInput = z.input<typeof rootBrowserInputSchema>;

export type { RootFileRef } from "./mediaRef";

export const rootBrowserEntrySchema = z.object({
  type: z.enum(["directory", "file"]),
  name: z.string(),
  relativePath: z.string(),
  size: z.number().optional(),
  lastModified: z.string().nullable(),
  classification: z.enum(["video", "non-video"]).optional(),
});

export type RootBrowserEntryDto = z.infer<typeof rootBrowserEntrySchema>;

export const rootBrowserResponseSchema = z.object({
  root: mediaRootSchema,
  relativePath: z.string(),
  entries: z.array(rootBrowserEntrySchema),
});

export type RootBrowserResponse = z.infer<typeof rootBrowserResponseSchema>;

export const serverPathIntentSchema = z.enum(["settings", "workbench-scan", "workbench-output", "media-root"]);

export type ServerPathIntentDto = z.infer<typeof serverPathIntentSchema>;

export const serverPathSuggestInputSchema = z.object({
  path: z.string().optional().default(""),
  kind: z.literal("directory").optional().default("directory"),
  intent: serverPathIntentSchema.optional(),
});

export type ServerPathSuggestInput = z.input<typeof serverPathSuggestInputSchema>;

export const serverPathSuggestionEntrySchema = z.object({
  type: z.literal("directory"),
  name: z.string(),
  label: z.string(),
  path: z.string(),
});

export type ServerPathSuggestionEntryDto = z.infer<typeof serverPathSuggestionEntrySchema>;

export const serverPathSuggestResponseSchema = z.object({
  path: z.string(),
  parentPath: z.string(),
  exists: z.boolean(),
  accessible: z.boolean(),
  entries: z.array(serverPathSuggestionEntrySchema),
  error: z.string().optional(),
});

export type ServerPathSuggestResponse = z.infer<typeof serverPathSuggestResponseSchema>;

export const taskKindSchema = z.enum(["scan", "scrape", "maintenance"]);
export type TaskKind = z.infer<typeof taskKindSchema>;

export const scanStatusSchema = z.enum(["queued", "running", "completed", "failed", "paused", "stopping"]);
export type ScanStatus = z.infer<typeof scanStatusSchema>;

export const taskStatusSchema = z.enum([
  "queued",
  "discovering",
  "running",
  "paused",
  "stopping",
  "completed",
  "failed",
  "stopped",
  "interrupted",
]);
export type TaskStatus = z.infer<typeof taskStatusSchema>;

export const crawlerDataSchema = z.object({
  translation_failures: z
    .object({ title: z.string().optional(), plot: z.string().optional(), genres: z.string().optional() })
    .optional(),
  translation_ignored: z
    .object({ title: z.string().optional(), plot: z.string().optional(), genres: z.string().optional() })
    .optional(),
  title: z.string(),
  original_title: z.string().optional(),
  title_zh: z.string().optional(),
  number: z.string(),
  actors: z.array(z.string()),
  actor_profiles: z
    .array(
      z.object({
        name: z.string(),
        aliases: z.array(z.string()).optional(),
        gender: z.string().optional(),
        birth_date: z.string().optional(),
        birth_place: z.string().optional(),
        blood_type: z.string().optional(),
        description: z.string().optional(),
        photo_url: z.string().optional(),
        height_cm: z.number().optional(),
        bust_cm: z.number().optional(),
        waist_cm: z.number().optional(),
        hip_cm: z.number().optional(),
        cup_size: z.string().optional(),
      }),
    )
    .optional(),
  genres: z.array(z.string()),
  content_type: z.string().optional(),
  studio: z.string().optional(),
  director: z.string().optional(),
  publisher: z.string().optional(),
  series: z.string().optional(),
  plot: z.string().optional(),
  plot_zh: z.string().optional(),
  release_date: z.string().optional(),
  durationSeconds: z.number().optional(),
  rating: z.number().optional(),
  thumb_url: z.string().optional(),
  poster_url: z.string().optional(),
  fanart_url: z.string().optional(),
  thumb_source_url: z.string().optional(),
  poster_source_url: z.string().optional(),
  fanart_source_url: z.string().optional(),
  trailer_source_url: z.string().optional(),
  scene_images: z.array(z.string()),
  trailer_url: z.string().optional(),
  website: z.nativeEnum(Website).optional(),
});

export type CrawlerDataDto = z.infer<typeof crawlerDataSchema>;

export const scanTaskSchema = z.object({
  id: z.string(),
  kind: taskKindSchema,
  rootId: z.string(),
  rootDisplayName: z.string(),
  status: scanStatusSchema,
  createdAt: z.string(),
  updatedAt: z.string(),
  startedAt: z.string().nullable(),
  completedAt: z.string().nullable(),
  videoCount: z.number(),
  directoryCount: z.number(),
  error: z.string().nullable(),
  videos: z.array(z.string()).optional(),
  continuity: z.enum(["live", "final", "interrupted"]).optional(),
});

export type ScanTaskDto = z.infer<typeof scanTaskSchema>;

export const scrapeRunTaskSchema = z.object({
  id: z.string(),
  kind: z.literal("scrape"),
  rootId: z.string(),
  rootDisplayName: z.string(),
  status: taskStatusSchema,
  createdAt: z.string(),
  updatedAt: z.string(),
  startedAt: z.string().nullable(),
  completedAt: z.string().nullable(),
  totalItems: z.number().int().nonnegative().nullable(),
  successCount: z.number().int().nonnegative(),
  failedCount: z.number().int().nonnegative(),
  skippedCount: z.number().int().nonnegative(),
  error: z.string().nullable(),
  revision: z.number().int().nonnegative(),
  continuity: z.enum(["live", "final", "interrupted"]),
  previousTaskId: z.string().nullable(),
  /** The library the run publishes into; re-scrapes of its items go there too. */
  libraryId: z.string().nullable(),
});

export type ScrapeRunTaskDto = z.infer<typeof scrapeRunTaskSchema>;

export const scanTaskListResponseSchema = z.object({
  tasks: z.array(scanTaskSchema),
});

export type ScanTaskListResponse = z.infer<typeof scanTaskListResponseSchema>;

export const scanTaskIdInputSchema = z.object({
  taskId: z.string().trim().min(1),
});

export type ScanTaskIdInput = z.infer<typeof scanTaskIdInputSchema>;

export const scanStartInputSchema = z.object({
  rootId: z.string().trim().min(1),
});

export type ScanStartInput = z.infer<typeof scanStartInputSchema>;

export const cancelCandidatesInputSchema = z.object({ scanId: z.string().min(1) });

export const scanCandidatesInputSchema = z.object({
  scanId: z.string().min(1).optional(),
  recursive: z.boolean(),
  excludeDirPaths: z.array(z.string().trim().min(1)).optional(),
  scanDir: z.string().trim().min(1),
  supportedExtensions: z.array(z.string().trim().min(1)).optional(),
});

export type ScanCandidatesInput = z.infer<typeof scanCandidatesInputSchema>;

export interface ScanCandidatesResponse {
  warnings: { count: number; paths: string[] };
  candidates: MediaCandidate[];
}

export const scrapeFileRefSchema = rootFileRefSchema;

export type ScrapeFileRefDto = RootFileRef;

export const scrapeStartInputSchema = z.union([
  z.object({
    refreshMovieIds: z.array(z.string().trim().min(1)).min(1),
    libraryId: z.string().trim().min(1).optional(),
  }),
  z.object({ executionMode: z.literal("batch"), libraryId: z.string().trim().min(1), source: directorySourceSchema }),
  z.object({
    executionMode: z.enum(["batch", "single"]),
    libraryId: z.string().trim().min(1),
    refs: z.array(scrapeFileRefSchema).min(1),
    manualUrl: z.string().trim().min(1).optional(),
    /** Replaces the number parsed from the file name. */
    number: z.string().trim().min(1).optional(),
    /** Search by number even where an NFO pins a detail page, and drop that pin. */
    unpin: z.boolean().optional(),
  }),
]);

export type ScrapeStartInput = z.output<typeof scrapeStartInputSchema>;

export const scrapeTaskControlInputSchema = z.object({
  taskId: z.string().trim().min(1),
  itemIds: z.array(z.string().trim().min(1)).min(1).optional(),
});

export type ScrapeTaskControlInput = z.infer<typeof scrapeTaskControlInputSchema>;

export const scrapeRerunDirectoryInputSchema = z.object({ taskId: z.string().trim().min(1) });
export type ScrapeRerunDirectoryInput = z.infer<typeof scrapeRerunDirectoryInputSchema>;

export const scrapeResultIdInputSchema = z.object({
  id: z.string().trim().min(1),
});

export type ScrapeResultIdInput = z.infer<typeof scrapeResultIdInputSchema>;

export const posterCropSaveInputSchema = scrapeResultIdInputSchema.extend({
  crop: normalizedCropRegionSchema,
});

export type PosterCropSaveInput = z.infer<typeof posterCropSaveInputSchema>;

export const posterCropSessionResponseSchema = z.object({
  rootId: z.string().trim().min(1),
  sourceRelativePath: z.string().trim().min(1),
  targetRelativePath: z.string().trim().min(1),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  initialCrop: normalizedCropRegionSchema,
  revision: z.string().optional(),
});

export type PosterCropSessionResponse = z.infer<typeof posterCropSessionResponseSchema>;

export const nfoReadInputSchema = z.object({
  rootId: z.string().trim().min(1),
  relativePath: z.string().trim().min(1),
  videoRelativePath: z.string().trim().min(1).optional(),
});

export type NfoReadInput = z.infer<typeof nfoReadInputSchema>;

export const nfoWriteInputSchema = nfoReadInputSchema.extend({
  data: crawlerDataSchema,
  changedFields: z.array(
    crawlerDataSchema.keyof().exclude(["original_title", "translation_failures", "translation_ignored"]),
  ),
});

export type NfoWriteInput = z.infer<typeof nfoWriteInputSchema>;

export const taskEventSchema = z.object({
  id: z.string(),
  taskId: z.string(),
  type: z.string(),
  message: z.string(),
  createdAt: z.string(),
});

export type TaskEventDto = z.infer<typeof taskEventSchema>;

export const scanTaskDetailResponseSchema = z.object({
  task: scanTaskSchema,
  events: z.array(taskEventSchema),
});

export type ScanTaskDetailResponse = z.infer<typeof scanTaskDetailResponseSchema>;

export const taskEventListResponseSchema = z.object({
  events: z.array(taskEventSchema),
});

export type TaskEventListResponse = z.infer<typeof taskEventListResponseSchema>;

export const scrapeResultSchema = z.object({
  conflict: scrapeTargetConflictSchema.optional(),
  id: z.string(),
  taskId: z.string(),
  rootId: z.string(),
  rootDisplayName: z.string(),
  outputRootId: z.string().nullable().optional(),
  relativePath: z.string(),
  fileName: z.string(),
  status: z.enum(["pending", "processing", "success", "failed", "skipped"]),
  error: z.string().nullable(),
  crawlerData: crawlerDataSchema.nullable(),
  nfoRootId: z.string().nullable(),
  nfoRelativePath: z.string().nullable(),
  outputRelativePath: z.string().nullable(),
  assets: z.array(assetRefSchema),
  manualUrl: z.string().nullable(),
  persistenceState: z.enum(["terminal", "interrupted"]).optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export type ScrapeResultDto = z.infer<typeof scrapeResultSchema>;

/**
 * A live item belongs to an in-process scrape run.  Unlike ScrapeResultDto it
 * is not persisted history: its `id` is the stable manifest item id and it
 * can therefore describe pending and processing work as well as a committed
 * terminal outcome.
 */
export const scrapeRunStageSchema = z.enum([
  "discovering",
  "prepare",
  "check-output",
  "execute",
  "search",
  "download",
  "completed",
]);

export type ScrapeRunStage = z.infer<typeof scrapeRunStageSchema>;

export const scrapeLiveItemSchema = z.object({
  conflict: scrapeTargetConflictSchema.optional(),
  id: z.string(),
  resultId: z.string().nullable(),
  rootId: z.string(),
  relativePath: z.string(),
  fileName: z.string(),
  status: z.enum(["pending", "processing", "success", "failed", "skipped"]),
  error: z.string().nullable(),
  crawlerData: crawlerDataSchema.nullable(),
  nfoRootId: z.string().nullable(),
  nfoRelativePath: z.string().nullable(),
  outputRootId: z.string().nullable(),
  outputRelativePath: z.string().nullable(),
  assets: z.array(assetRefSchema),
  manualUrl: z.string().nullable(),
});

export type ScrapeLiveItemDto = z.infer<typeof scrapeLiveItemSchema>;

export const scrapeResultListResponseSchema = z.object({
  results: z.array(scrapeResultSchema),
});

export type ScrapeResultListResponse = z.infer<typeof scrapeResultListResponseSchema>;

export const scrapeResultDetailResponseSchema = z.object({
  result: scrapeResultSchema,
});

export type ScrapeResultDetailResponse = z.infer<typeof scrapeResultDetailResponseSchema>;

export const scrapeHistoryRunSchema = z.object({
  id: z.string(),
  rootId: z.string(),
  rootDisplayName: z.string(),
  libraryId: z.string().nullable(),
  requestedOutputRootId: z.string().nullable(),
  outputRootId: z.string().nullable(),
  executionMode: z.enum(["single", "batch"]),
  disposition: z.enum(["completed", "failed", "stopped", "interrupted"]),
  createdAt: z.string(),
  startedAt: z.string().nullable(),
  completedAt: z.string().nullable(),
  successCount: z.number().int().nonnegative(),
  failedCount: z.number().int().nonnegative(),
  skippedCount: z.number().int().nonnegative(),
  totalBytes: z.number().nonnegative(),
  error: z.string().nullable(),
});

export type ScrapeHistoryRunDto = z.infer<typeof scrapeHistoryRunSchema>;

export const scrapeHistoryResponseSchema = z.object({
  runs: z.array(scrapeHistoryRunSchema),
  results: z.array(scrapeResultSchema),
});

export type ScrapeHistoryResponse = z.infer<typeof scrapeHistoryResponseSchema>;

export const nfoReadResponseSchema = z.object({
  rootId: z.string(),
  relativePath: z.string(),
  effectiveRelativePath: z.string(),
  exists: z.boolean(),
  data: crawlerDataSchema.nullable(),
});

export type NfoReadResponse = z.infer<typeof nfoReadResponseSchema>;

export const nfoWriteResponseSchema = z.object({
  rootId: z.string(),
  relativePath: z.string(),
  effectiveRelativePath: z.string(),
  data: crawlerDataSchema,
});

export type NfoWriteResponse = z.infer<typeof nfoWriteResponseSchema>;

export const fileActionInputSchema = z.object({
  rootId: z.string().trim().min(1),
  relativePath: z.string().trim().min(1),
});

export type FileActionInput = z.infer<typeof fileActionInputSchema>;

export const fileActionResponseSchema = z.object({
  ok: z.boolean(),
  rootId: z.string(),
  relativePath: z.string(),
});

export type FileActionResponse = z.infer<typeof fileActionResponseSchema>;

/** Presets that move files organize them into `libraryId`'s output with its templates. */
export const maintenanceStartInputSchema = z.union([
  z.object({ rerunSessionId: z.string().min(1) }),
  z.object({
    source: directorySourceSchema,
    libraryId: z.string().trim().min(1).optional(),
    presetId: maintenancePresetIdSchema,
  }),
  z.object({
    rootId: z.string().trim().min(1),
    presetId: maintenancePresetIdSchema,
    refs: z.array(scrapeFileRefSchema).min(1),
    libraryId: z.string().trim().min(1).optional(),
  }),
]);

export type MaintenanceStartInput = z.infer<typeof maintenanceStartInputSchema>;

export const maintenanceSessionInputSchema = z.object({
  sessionId: z.string().trim().min(1),
});

export type MaintenanceSessionInput = z.infer<typeof maintenanceSessionInputSchema>;

export const maintenanceUpdateDraftInputSchema = maintenanceSessionInputSchema.extend({
  previewId: z.string().min(1),
  fieldSelections: z.record(z.string(), z.enum(["old", "new"])).optional(),
});
export type MaintenanceUpdateDraftInput = z.infer<typeof maintenanceUpdateDraftInputSchema>;

export const maintenanceDiscardSessionInputSchema = z.object({ sessionId: z.string().min(1).optional() }).optional();
export type MaintenanceDiscardSessionInput = z.infer<typeof maintenanceDiscardSessionInputSchema>;

export const maintenanceMutationAckSchema = z.object({ sessionId: z.string() });
export type MaintenanceMutationAckDto = z.infer<typeof maintenanceMutationAckSchema>;

export const maintenanceApplyInputSchema = maintenanceSessionInputSchema.extend({
  confirmationToken: z.string().trim().min(1).optional(),
  previewIds: z.array(z.string().trim().min(1)).optional(),
  selections: z
    .array(
      z.object({
        previewId: z.string().trim().min(1),
        fieldSelections: z.record(z.string(), z.enum(["old", "new"])).optional(),
      }),
    )
    .optional(),
});

export type MaintenanceApplyInput = z.infer<typeof maintenanceApplyInputSchema>;

export const logEntrySchema = taskEventSchema.extend({
  source: z.enum(["task", "runtime"]),
  level: z.enum(["OK", "WARN", "ERR", "REQ", "INFO"]).optional(),
});

export type LogEntryDto = z.infer<typeof logEntrySchema>;

export const logListInputSchema = z
  .object({
    kind: z.enum(["all", "task", "runtime"]).optional(),
    taskIds: z.array(z.string().trim().min(1)).optional(),
  })
  .nullish();

export type LogListInput = z.infer<typeof logListInputSchema>;

export const logListResponseSchema = z.object({
  logs: z.array(logEntrySchema),
});

export type LogListResponse = z.infer<typeof logListResponseSchema>;

export const scrapeRunSnapshotSchema = z.object({
  task: scrapeRunTaskSchema,
  progress: z.object({
    percent: z.number().min(0).max(100).nullable(),
    completedItems: z.number().int().nonnegative(),
    totalItems: z.number().int().nonnegative().nullable(),
  }),
  directorySource: directoryTaskScopeSchema.nullable(),
  discovery: z
    .object({
      directories: z.number(),
      candidates: z.number(),
      skipped: z.number(),
      inLibrary: z.number().optional(),
      elapsedMs: z.number(),
      currentPath: z.string().nullable(),
      warnings: z.array(z.string()),
    })
    .nullable(),
  items: z.array(scrapeLiveItemSchema),
  latestStage: z
    .object({
      stage: scrapeRunStageSchema,
      relativePath: z.string().nullable(),
    })
    .nullable(),
  logs: z.array(logEntrySchema),
});

export type ScrapeRunSnapshotDto = z.infer<typeof scrapeRunSnapshotSchema>;

export const scrapeLiveRunsResponseSchema = z.object({
  runs: z.array(scrapeRunSnapshotSchema),
});

export type ScrapeLiveRunsResponse = z.infer<typeof scrapeLiveRunsResponseSchema>;

export const scrapeMutationAckSchema = z.object({
  runId: z.string(),
});

export type ScrapeMutationAckDto = z.infer<typeof scrapeMutationAckSchema>;

export const personSyncStartInputSchema = z.object({
  server: z.enum(["emby", "jellyfin"]),
  kind: z.enum(["info", "photo"]),
  mode: z.enum(["all", "missing"]),
});

export type PersonSyncStartInput = z.infer<typeof personSyncStartInputSchema>;

export const personSyncJobSchema = personSyncStartInputSchema.extend({
  id: z.string(),
  status: z.enum(["running", "completed", "failed"]),
  current: z.number().int(),
  total: z.number().int(),
  startedAt: z.string(),
  trigger: z.enum(["automatic", "manual"]).default("manual"),
  finishedAt: z.string().nullable(),
  result: z
    .object({
      processedCount: z.number(),
      failedCount: z.number(),
      skippedCount: z.number(),
      failures: z
        .array(z.object({ personId: z.string(), name: z.string(), stage: z.string(), message: z.string() }))
        .optional(),
    })
    .nullable(),
  error: z.string().nullable(),
});

export type PersonSyncJobDto = z.infer<typeof personSyncJobSchema>;

export const actorPhotoAutoSyncStatusSchema = z.object({
  status: z.enum(["disabled", "unconfigured", "idle", "scheduled", "waiting", "running", "blocked"]),
  nextRunAt: z.string().nullable(),
  lastRunAt: z.string().nullable(),
  waitingActors: z.number().int(),
  error: z.string().nullable(),
});
export type ActorPhotoAutoSyncStatus = z.infer<typeof actorPhotoAutoSyncStatusSchema>;
export const personSyncStateSchema = z.object({
  job: personSyncJobSchema.nullable(),
  automatic: actorPhotoAutoSyncStatusSchema,
});
export type PersonSyncStateDto = z.infer<typeof personSyncStateSchema>;

export const taskNotificationSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("invalidate"),
    resources: z.array(
      z.enum([
        "ready",
        "scan",
        "scrape-live",
        "scrape-history",
        "pending-actions",
        "subtitle-jobs",
        "maintenance",
        "pending",
        "library",
        "config",
        "activity",
      ]),
    ),
  }),
  z.object({ kind: z.literal("library-edit"), job: libraryEditJobSchema }),
  z.object({ kind: z.literal("log"), log: logEntrySchema }),
  z.object({ kind: z.literal("person-sync"), job: personSyncJobSchema }),
]);

export type TaskNotificationDto = z.infer<typeof taskNotificationSchema>;

export const libraryEntrySchema = z.object({
  id: z.string(),
  mediaIdentity: z.string().nullable(),
  displayFileId: z.string(),
  size: z.number(),
  title: z.string().nullable(),
  number: z.string().nullable(),
  actors: z.array(z.string()),
  crawlerData: crawlerDataSchema.nullable(),
  thumbnailPath: z.string().nullable(),
  thumbnailRootId: z.string().nullable().optional(),
  createdAt: z.string(),
  lastRefreshedAt: z.string().nullable(),
  hiddenFromRecentAt: z.string().nullable(),
  available: z.enum(["available", "partial", "unavailable", "unchecked"]),
  fileRefs: z.array(
    z.object({
      id: z.string(),
      rootId: z.string(),
      rootDisplayName: z.string(),
      relativePath: z.string(),
      fileName: z.string(),
      directory: z.string(),
      size: z.number(),
      modifiedAt: z.string().nullable(),
      lastKnownPath: z.string().nullable(),
      partNumber: z.number().int().positive().nullable(),
      partSuffix: z.string().nullable(),
      resolution: z.string().nullable(),
      available: z.boolean().nullable(),
      availabilityError: z.string().nullable(),
    }),
  ),
  assets: z.array(
    z.object({
      id: z.string(),
      fileId: z.string().nullable(),
      kind: z.string(),
      uri: z.string(),
      rootId: z.string().nullable(),
      relativePath: z.string().nullable(),
    }),
  ),
});

export type LibraryEntryDto = z.infer<typeof libraryEntrySchema>;

export const LIBRARY_HEALTH_ISSUES = [
  "missingPoster",
  "missingBackdrop",
  "missingSynopsis",
  "noNfo",
  "duplicate",
] as const;
export const libraryHealthIssueSchema = z.enum(LIBRARY_HEALTH_ISSUES);
export type LibraryHealthIssue = z.infer<typeof libraryHealthIssueSchema>;

export const libraryFacetKindSchema = z.enum(["actors", "studios", "tags"]);
export type LibraryFacetKind = z.infer<typeof libraryFacetKindSchema>;
const libraryFacetValues = z.array(z.string().trim().min(1)).min(1).optional();

const libraryIdSchema = z.string().trim().min(1).optional();

export const libraryMatchesInputSchema = z.object({
  query: z.string().optional(),
  rootId: z.string().optional(),
  libraryId: libraryIdSchema,
  issues: z.partialRecord(libraryHealthIssueSchema, z.boolean()).optional(),
  actors: libraryFacetValues,
  studios: libraryFacetValues,
  tags: libraryFacetValues,
  missingActors: z.boolean().optional(),
  missingSubtitles: z.boolean().optional(),
  hasTranslation: z.boolean().optional(),
});
export type LibraryMatchesInput = z.infer<typeof libraryMatchesInputSchema>;

export const libraryListInputSchema = libraryMatchesInputSchema
  .extend({
    page: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER).default(1),
    pageSize: z.literal(LIBRARY_PAGE_SIZES).default(10),
    sortBy: z.enum(LIBRARY_SORT_FIELDS).optional(),
    sortOrder: z.enum(LIBRARY_SORT_ORDERS).optional(),
  })
  .optional();

export type LibraryListInput = z.input<typeof libraryListInputSchema>;

export const fileCheckInputSchema = z.object({
  libraryId: z.string().trim().min(1),
  action: z.enum(["status", "start", "cancel", "rebuild"]),
  assetId: z.string().min(1).optional(),
});
export type FileCheckInput = z.infer<typeof fileCheckInputSchema>;
export interface FileReport {
  completedAt: string;
  checked: number;
  issues: { path: string; kind: "missing" | "broken" | "unavailable" | "missingLink"; assetId?: string }[];
}
export interface FileCheckState {
  running: boolean;
  checked: number;
  total: number;
  report?: FileReport;
  error?: string;
}
export const librarySummaryInputSchema = z.object({ libraryId: libraryIdSchema }).optional();
export type LibrarySummaryInput = z.infer<typeof librarySummaryInputSchema>;

const libraryFacetSchema = z.array(z.object({ name: z.string(), count: z.number().int() }));
export const libraryFacetInputSchema = z.object({
  libraryId: libraryIdSchema,
  kind: libraryFacetKindSchema,
  query: z.string().trim().optional(),
});
export type LibraryFacetInput = z.infer<typeof libraryFacetInputSchema>;
export type LibraryFacetOption = z.infer<typeof libraryFacetSchema>[number];

export const librarySummaryResponseSchema = z.object({
  resourceTotal: z.number().int().optional(),
  includeBackdrop: z.boolean().optional(),
  total: z.number().int(),
  issues: z.record(libraryHealthIssueSchema, z.number().int()),
  facets: z.object({ actors: libraryFacetSchema, studios: libraryFacetSchema, tags: libraryFacetSchema }),
});
export type LibrarySummaryResponse = z.infer<typeof librarySummaryResponseSchema>;

export const libraryDetailInputSchema = z.object({
  id: z.string().trim().min(1),
});

export type LibraryDetailInput = z.infer<typeof libraryDetailInputSchema>;

export const libraryDeleteInputSchema = z.object({ ids: z.array(z.string().trim().min(1)).min(1) });

export type LibraryDeleteInput = z.infer<typeof libraryDeleteInputSchema>;

export const libraryRelinkInputSchema = z.object({
  fileId: z.string().trim().min(1),
  rootId: z.string().trim().min(1),
  relativePath: z.string().trim().min(1),
});

export type LibraryRelinkInput = z.infer<typeof libraryRelinkInputSchema>;

export const libraryFileRemoveInputSchema = z.object({
  fileId: z.string().trim().min(1),
});
export type LibraryFileRemoveInput = z.infer<typeof libraryFileRemoveInputSchema>;

export const libraryListResponseSchema = z.object({
  fileCount: z.number(),
  totalBytes: z.number(),
  entries: z.array(libraryEntrySchema),
  page: z.number().int().min(1),
  pageSize: z.literal(LIBRARY_PAGE_SIZES),
  total: z.number(),
});

export type LibraryListResponse = z.infer<typeof libraryListResponseSchema>;

export const libraryMatchesResponseSchema = z.object({ entries: z.array(libraryEntrySchema) });
export type LibraryMatchesResponse = z.infer<typeof libraryMatchesResponseSchema>;

export const libraryAvailabilityInputSchema = z.object({
  ids: z.array(z.string().trim().min(1)).min(1).max(200),
});

export type LibraryAvailabilityInput = z.infer<typeof libraryAvailabilityInputSchema>;

export const libraryAvailabilityResponseSchema = z.object({
  entries: z.array(
    z.object({
      id: z.string(),
      available: z.enum(["available", "partial", "unavailable", "unchecked"]),
      fileRefs: z.array(
        z.object({
          id: z.string(),
          available: z.boolean().nullable(),
          availabilityError: z.string().nullable(),
        }),
      ),
    }),
  ),
});

export type LibraryAvailabilityResponse = z.infer<typeof libraryAvailabilityResponseSchema>;

export const libraryDetailResponseSchema = z.object({
  entry: libraryEntrySchema,
});

export type LibraryDetailResponse = z.infer<typeof libraryDetailResponseSchema>;

export const overviewRecentAcquisitionSchema = z.object({
  id: z.string(),
  rootId: z.string(),
  number: z.string(),
  title: z.string().nullable(),
  actors: z.array(z.string()),
  thumbnailPath: z.string().nullable(),
  thumbnailRootId: z.string().nullable().optional(),
  lastKnownPath: z.string().nullable(),
  completedAt: z.string(),
  available: z.boolean().nullable(),
});

export type OverviewRecentAcquisitionDto = z.infer<typeof overviewRecentAcquisitionSchema>;

export const overviewOutputSummarySchema = z.object({
  fileCount: z.number(),
  totalBytes: z.number(),
});

export type OverviewOutputSummaryDto = z.infer<typeof overviewOutputSummarySchema>;

export const overviewSummaryResponseSchema = z.object({
  output: overviewOutputSummarySchema,
  recentAcquisitions: z.array(overviewRecentAcquisitionSchema),
});

export type OverviewSummaryResponse = z.infer<typeof overviewSummaryResponseSchema>;

export const healthResponseSchema = z.object({
  service: z.string(),
  status: z.string(),
  slice: z.string(),
});

export type HealthResponse = z.infer<typeof healthResponseSchema>;

export const systemAboutResponseSchema = z.object({
  productName: z.string(),
  version: z.string().nullable(),
  homepage: z.string().nullable(),
  repository: z.string().nullable(),
  build: z.object({
    mode: z.string(),
    server: z.string().nullable(),
    web: z.string().nullable(),
    node: z.string(),
    platform: z.string(),
    arch: z.string(),
  }),
});

export type SystemAboutResponse = z.infer<typeof systemAboutResponseSchema>;

export const automationWebhookEventSchema = z.object({
  taskId: z.string(),
  kind: taskKindSchema,
  status: taskStatusSchema,
  startedAt: z.string().nullable(),
  completedAt: z.string().nullable(),
  summary: z.string(),
  errors: z.array(z.string()),
});

export type AutomationWebhookEventDto = z.infer<typeof automationWebhookEventSchema>;

export const activityEntrySchema = z.object({
  id: z.string(),
  kind: z.enum(["scan", "scrape", "maintenance"]),
  status: taskStatusSchema,
  target: z.string(),
  updatedAt: z.string(),
  startedAt: z.string().nullable(),
  completedAt: z.string().nullable(),
  /** Time the server spent working; a maintenance session sums its phases and leaves out the time spent reviewing. */
  durationMs: z.number().nullable(),
  /** Item outcomes of a scrape run; other kinds report none. */
  counts: z.object({ success: z.number(), failed: z.number(), skipped: z.number() }).nullable(),
  error: z.string().nullable(),
});
export type ActivityEntryDto = z.infer<typeof activityEntrySchema>;

export const activityListInputSchema = z.object({ limit: z.number().int().min(1).max(100).optional() }).optional();
export type ActivityListInput = z.infer<typeof activityListInputSchema>;

export const activityListResponseSchema = z.object({ entries: z.array(activityEntrySchema) });
export type ActivityListResponse = z.infer<typeof activityListResponseSchema>;

export const automationRecentInputSchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(100).optional(),
  })
  .optional();

export type AutomationRecentInput = z.infer<typeof automationRecentInputSchema>;

export const automationRecentResponseSchema = z.object({
  tasks: z.array(automationWebhookEventSchema),
});

export type AutomationRecentResponse = z.infer<typeof automationRecentResponseSchema>;

export const automationWebhookDeliveryStatusSchema = z.object({
  configured: z.boolean(),
  delivered: z.number(),
  failed: z.number(),
  lastAttemptAt: z.string().nullable(),
  lastSuccessAt: z.string().nullable(),
  lastError: z.string().nullable(),
});

export type AutomationWebhookDeliveryStatusDto = z.infer<typeof automationWebhookDeliveryStatusSchema>;

export const automationWebhookDeliveryStatusResponseSchema = z.object({
  webhook: automationWebhookDeliveryStatusSchema,
});

export type AutomationWebhookDeliveryStatusResponse = z.infer<typeof automationWebhookDeliveryStatusResponseSchema>;

export const apiKeyCreateInputSchema = z.object({ name: z.string().trim().min(1).max(80) });
export type ApiKeyCreateInput = z.infer<typeof apiKeyCreateInputSchema>;

export const apiKeySchema = z.object({
  id: z.string(),
  name: z.string(),
  prefix: z.string(),
  createdAt: z.string(),
  lastUsedAt: z.string().nullable(),
});
export type ApiKeyDto = z.infer<typeof apiKeySchema>;

export const apiKeyListResponseSchema = z.object({ keys: z.array(apiKeySchema) });
export type ApiKeyListResponse = z.infer<typeof apiKeyListResponseSchema>;

/** The key itself is shown only here; the server keeps a hash. */
export const apiKeyCreateResponseSchema = z.object({ key: apiKeySchema, secret: z.string() });
export type ApiKeyCreateResponse = z.infer<typeof apiKeyCreateResponseSchema>;

/** Liveness of the downloader and cloud drive integrations, so a misconfigured one is visible instead of silent. */
export const integrationStatusResponseSchema = z.object({
  /** Times are kept in memory: null means no webhook arrived since the server started. */
  cloudDrive: z.object({
    lastEventAt: z.string().nullable(),
    /** Per library id, the last webhook that touched its cloud path. */
    libraries: z.record(z.string(), z.string()),
  }),
  qbittorrent: z.object({
    configured: z.boolean(),
    lastPollAt: z.string().nullable(),
    error: z.string().nullable(),
    /** The library whose source holds the category's save path. */
    library: z.object({ id: z.string(), name: z.string() }).nullable(),
    failures: z.array(z.object({ name: z.string(), error: z.string() })),
  }),
});

export type IntegrationStatusResponse = z.infer<typeof integrationStatusResponseSchema>;

/** CloudDrive2's file_system_watcher payload; unknown fields are ignored and booleans may arrive as strings. */
export const cloudDriveNotifySchema = z.object({
  data: z
    .array(
      z
        .object({
          action: z
            .string()
            .transform((value) => value.trim().toLowerCase())
            .pipe(z.enum(["create", "delete", "rename"])),
          is_dir: z
            .union([z.boolean(), z.string()])
            .transform((value) =>
              typeof value === "boolean" ? value : ["true", "1", "yes"].includes(value.trim().toLowerCase()),
            ),
          source_file: z.string().default(""),
          destination_file: z.string().nullish(),
        })
        .transform((change) => ({
          action: change.action,
          isDir: change.is_dir,
          sourceFile: change.source_file,
          destinationFile: change.destination_file ?? "",
        })),
    )
    .default([]),
});

/** A downloader callback: an absolute path as the downloader sees it, a file or a directory. */
export const automationScrapeStartInputSchema = z.object({
  path: z.string().trim().min(1),
  /** Scrape into this library instead of the one whose source directory holds the path. */
  libraryId: z.string().trim().min(1).optional(),
});

export type AutomationScrapeStartInput = z.infer<typeof automationScrapeStartInputSchema>;

export const automationScrapeStartResponseSchema = z.object({
  task: z.union([scanTaskSchema, scrapeRunTaskSchema]).nullable(),
  webhook: automationWebhookEventSchema.nullable(),
  /** True when the callback named a file the watcher or library already accepted; nothing was queued. */
  duplicate: z.boolean(),
});

export type AutomationScrapeStartResponse = z.infer<typeof automationScrapeStartResponseSchema>;

export const appEnsureWatermarkDirectoryResponseSchema = z.object({
  path: z.string(),
});

export type AppEnsureWatermarkDirectoryResponse = z.infer<typeof appEnsureWatermarkDirectoryResponseSchema>;

export const appPreviewPosterBadgesInputSchema = downloadSchema.pick({
  tagBadgeLook: true,
  tagBadgeItems: true,
  tagBadgeSizePercent: true,
  tagBadgeOpacity: true,
  tagBadgeInsetPercent: true,
});

export type AppPreviewPosterBadgesInput = z.input<typeof appPreviewPosterBadgesInputSchema>;

export const appPreviewPosterBadgesResponseSchema = z.object({
  imageDataUrl: z.string(),
});

export type AppPreviewPosterBadgesResponse = z.infer<typeof appPreviewPosterBadgesResponseSchema>;

export const crawlerSiteInfoSchema = z.object({
  site: z.nativeEnum(Website),
  name: z.string(),
  enabled: z.boolean(),
  native: z.boolean(),
  health: siteHealthSchema.optional(),
});

export type CrawlerSiteInfoDto = z.infer<typeof crawlerSiteInfoSchema>;

export const crawlerListSitesResponseSchema = z.object({
  sites: z.array(crawlerSiteInfoSchema),
});

export type CrawlerListSitesResponse = z.infer<typeof crawlerListSitesResponseSchema>;

export const crawlerProbeSiteConnectivityInputSchema = z.object({
  site: z.nativeEnum(Website),
});

export type CrawlerProbeSiteConnectivityInput = z.infer<typeof crawlerProbeSiteConnectivityInputSchema>;

export const siteConnectivityProbeResponseSchema = z.object({
  ok: z.boolean(),
  latencyMs: z.number(),
  status: z.number().optional(),
  resolvedUrl: z.string().optional(),
  /** Host a configured mirror redirected to instead of serving the site itself. */
  redirectedHost: z.string().optional(),
  /** Raw request error when the probe could not get an HTTP response. */
  error: z.string().optional(),
  reason: z.enum(FAILURE_REASONS).optional(),
});

export type SiteConnectivityProbeResponse = z.infer<typeof siteConnectivityProbeResponseSchema>;

export const networkCookieCheckStatusSchema = z.enum([
  "not_configured",
  "ready_without_cookie",
  "ready_with_cookie",
  "invalid_or_expired",
  "verification_required",
  "login_wall",
  "unexpected_page",
  "request_failed",
]);

export type NetworkCookieCheckStatus = z.infer<typeof networkCookieCheckStatusSchema>;

export const networkCheckCookiesInputSchema = z
  .object({
    javdbUrl: mirrorUrlSchema.removeDefault(),
    javbusUrl: mirrorUrlSchema.removeDefault(),
    javdbCookie: z.string(),
    javbusCookie: z.string(),
    fantiaCookie: z.string(),
  })
  .or(z.strictObject({}))
  .optional();
export type NetworkCheckCookiesInput = z.infer<typeof networkCheckCookiesInputSchema>;

export const mediaServerTestInputSchema = z.object({
  server: z.enum(["emby", "jellyfin"]),
  url: z.url({ protocol: /^https?$/u }),
  apiKey: z.string().trim().min(1),
  userId: z.string().trim(),
  useProxy: z.boolean(),
});
export type MediaServerTestInputDto = z.infer<typeof mediaServerTestInputSchema>;
export type MediaServerTestResponse = import("./toolTypes").MediaServerConnectionCheckResult;

export const networkCheckCookiesResponseSchema = z.object({
  results: z.array(
    z.object({
      site: z.string(),
      valid: z.boolean(),
      status: networkCookieCheckStatusSchema,
      error: z.string().optional(),
    }),
  ),
});

export type NetworkCheckCookiesResponse = z.infer<typeof networkCheckCookiesResponseSchema>;

export const translateTestInputSchema = z.object({
  engine: z.enum(TranslateEngine).optional(),
  targetLanguage: z.enum(TRANSLATION_TARGET_OPTIONS).optional(),
  deeplApiKey: z.string().optional(),
  baiduService: z.enum(BAIDU_SERVICE_OPTIONS).optional(),
  baiduAppId: z.string().optional(),
  baiduSecretKey: z.string().optional(),
  baiduApiKey: z.string().optional(),
  llmModelName: z.string().optional(),
  llmApiKey: z.string().optional(),
  llmBaseUrl: z.string().optional(),
  llmApiFormat: z.enum(LLM_API_FORMAT_OPTIONS).optional(),
  llmServiceType: z.enum(LLM_SERVICE_TYPE_OPTIONS).optional(),
  llmSystemPrompt: z.string().optional(),
  llmPrompt: z.string().optional(),
  llmTemperature: z.number().min(0).max(2).nullable().optional(),
  llmReasoning: z.enum(LLM_REASONING_OPTIONS).optional(),
  llmOutputFormat: z.enum(LLM_OUTPUT_FORMAT_OPTIONS).optional(),
  llmTimeout: z.number().optional(),
  llmMaxRetries: z.number().int().min(1).max(20).optional(),
  llmMaxRequestsPerSecond: z.number().int().min(1).max(100).optional(),
});

export type TranslateTestInputDto = z.infer<typeof translateTestInputSchema>;

export type NotificationTestInputDto = z.input<typeof notificationsSchema>;

export const translateTestResponseSchema = z.object({
  status: z.enum(["ok", "missing_model", "missing_credentials", "failed"]),
  sample: z.string().optional(),
  error: z.string().optional(),
});

export type TranslateTestResponse = z.infer<typeof translateTestResponseSchema>;

export const authLoginInputSchema = z.object({
  password: z.string(),
});

export type AuthLoginInput = z.infer<typeof authLoginInputSchema>;

export const setupCompleteInputSchema = z.object({
  password: z.string(),
});

export type SetupCompleteInput = z.infer<typeof setupCompleteInputSchema>;

export const authSessionSchema = z.object({
  authenticated: z.boolean(),
  token: z.string().optional(),
  setupRequired: z.boolean().optional(),
  environmentPasswordConfigured: z.boolean().optional(),
});

export type AuthSessionDto = z.infer<typeof authSessionSchema>;

export const persistenceStatusSchema = z.object({
  ok: z.boolean(),
  path: z.string(),
});

export type PersistenceStatusDto = z.infer<typeof persistenceStatusSchema>;

export const configPathInputSchema = z
  .object({
    path: z.string().trim().min(1).optional(),
  })
  .optional();

export type ConfigPathInput = z.infer<typeof configPathInputSchema>;

export const configUpdateInputSchema = z.record(z.string(), z.any());

export type ConfigUpdateInput = DeepPartial<Configuration>;

export const configImportInputSchema = z.object({
  content: z.string().min(1),
});

export type ConfigImportInput = z.infer<typeof configImportInputSchema>;

const profileNameSchema = z
  .string()
  .trim()
  .min(1)
  .regex(/^[\p{L}\p{N}_-]+$/u, "档案名称仅支持字母、数字、“_”和“-”");

export const configProfileNameInputSchema = z.object({
  name: profileNameSchema,
});

export type ConfigProfileNameInput = z.infer<typeof configProfileNameInputSchema>;

export const configProfileCreateInputSchema = configProfileNameInputSchema.extend({
  copyFromActive: z.boolean().optional(),
});

export type ConfigProfileCreateInput = z.infer<typeof configProfileCreateInputSchema>;

export const configProfileImportInputSchema = z.object({
  name: profileNameSchema,
  content: z.string().min(1),
  fileName: z.string().trim().min(1).optional(),
  overwrite: z.boolean().optional(),
});

export type ConfigProfileImportInput = z.infer<typeof configProfileImportInputSchema>;

export const configProfileListResponseSchema = z.object({
  profiles: z.array(z.string()),
  active: z.string(),
});

export type ConfigProfileListResponse = z.infer<typeof configProfileListResponseSchema>;

export const configProfileExportResponseSchema = z.object({
  profileName: z.string(),
  fileName: z.string(),
  content: z.string(),
});

export type ConfigProfileExportResponse = z.infer<typeof configProfileExportResponseSchema>;

export const configProfileImportResponseSchema = z.object({
  profileName: z.string(),
  overwritten: z.boolean(),
  active: z.boolean(),
});

export type ConfigProfileImportResponse = z.infer<typeof configProfileImportResponseSchema>;

export const configProfileNameResponseSchema = z.object({
  profileName: z.string(),
});

export type ConfigProfileNameResponse = z.infer<typeof configProfileNameResponseSchema>;

export const toolCatalogResponseSchema = z.object({
  tools: z.array(
    z.object({
      id: z.string(),
    }),
  ),
});

export type ToolCatalogResponse = z.infer<typeof toolCatalogResponseSchema>;

export const toolExecuteInputSchema = z.discriminatedUnion("toolId", [
  z.object({
    toolId: z.literal("single-file-scraper"),
    libraryId: z.string().trim().min(1),
    rootId: z.string().trim().min(1),
    relativePath: z.string().trim().min(1),
    manualUrl: z.string().trim().min(1).optional(),
    unpin: z.boolean().optional(),
  }),
  z.object({
    toolId: z.literal("crawler-tester"),
    number: z.string().trim().min(1),
    site: z.nativeEnum(Website).optional(),
    manualUrl: z.string().trim().min(1).optional(),
  }),
  z.object({
    toolId: z.literal("media-library-tools"),
    server: z.enum(["emby", "jellyfin"]).default("jellyfin"),
  }),
  z.object({
    toolId: z.literal("symlink-manager"),
    sourceDir: z.string().trim().min(1),
    destDir: z.string().trim().min(1),
    copyFiles: z.boolean().optional(),
    dryRun: z.boolean().optional(),
  }),
  z.object({
    toolId: z.literal("name-mappings"),
    stage: z.enum(["check", "cancel", "status"]).optional(),
    actor: z.string().trim().min(1).max(200).optional(),
  }),
  z.object({
    toolId: z.literal("subtitle-matcher"),
    directory: z.string().trim().min(1),
    dryRun: z.boolean(),
  }),
  z.object({
    toolId: z.literal("batch-nfo-translator"),
    action: z.enum(["translate-text", "scan", "apply"]).optional().default("translate-text"),
    mode: z.enum(["untranslated", "all", "restore", "ignore"]).optional(),
    text: z.string().trim().min(1).optional(),
    directory: z.string().trim().min(1).optional(),
    batchSize: z.number().int().min(1).max(20).optional(),
    items: z
      .array(
        z.object({
          filePath: z.string().trim().min(1),
          nfoPath: z.string().trim().min(1),
          directory: z.string().trim().min(1),
          number: z.string(),
          title: z.string(),
          plot: z.string(),
          pendingFields: z.array(z.enum(["title", "plot", "genres"])),
          reason: z.enum(["task_failed", "content"]),
        }),
      )
      .optional(),
  }),
  z.object({
    toolId: z.literal("amazon-poster"),
    action: z.enum(["scan", "lookup", "apply"]).optional().default("scan"),
    rootDir: z.string().trim().min(1).optional(),
    nfoPath: z.string().trim().min(1).optional(),
    title: z.string().trim().min(1).optional(),
    items: z
      .array(
        z.object({
          nfoPath: z.string().trim().min(1),
          amazonPosterUrl: z.string().trim().min(1),
        }),
      )
      .optional(),
  }),
]);

export type ToolExecuteInput = z.input<typeof toolExecuteInputSchema>;

export const toolExecuteResponseSchema = z.object({
  toolId: z.string(),
  ok: z.boolean(),
  data: z.any().optional(),
});

export type ToolExecuteResponse = z.infer<typeof toolExecuteResponseSchema>;

export const setupStatusSchema = z.object({
  configured: z.boolean(),
  setupRequired: z.boolean(),
  mediaRootCount: z.number(),
  environmentPasswordConfigured: z.boolean(),
});

export type SetupStatusDto = z.infer<typeof setupStatusSchema>;
