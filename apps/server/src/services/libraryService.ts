import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { atomicWriteFile } from "@mdcz/media-store";
import type { LibraryEntryRecord } from "@mdcz/persistence";
import {
  createRecentAcquisitionsFromEntries,
  LibraryAvailabilityChecker,
  type MediaLibraryService,
  parseLibraryCrawlerData,
  RECENT_ACQUISITION_LIMIT,
  relinkLibraryFile,
  toLibraryEntryDto,
  toLibraryEntryFilter,
} from "@mdcz/runtime/library";
import { createVideoProbe } from "@mdcz/runtime/scrape/utils/video";
import type { Configuration } from "@mdcz/shared/config";
import { toErrorMessage } from "@mdcz/shared/error";
import { libraryAvailability } from "@mdcz/shared/libraryAvailability";
import type { LibraryDeletionResponse } from "@mdcz/shared/pending";
import type {
  FileCheckInput,
  FileCheckState,
  FileReport,
  LibraryAvailabilityInput,
  LibraryAvailabilityResponse,
  LibraryDetailResponse,
  LibraryEntryDto,
  LibraryFacetInput,
  LibraryFacetOption,
  LibraryListInput,
  LibraryListResponse,
  LibraryMatchesInput,
  LibraryMatchesResponse,
  LibrarySummaryInput,
  LibrarySummaryResponse,
  MediaRootDto,
  OverviewSummaryResponse,
} from "@mdcz/shared/serverDtos";
import type { ActorProfile } from "@mdcz/shared/types";
import { inspectLibraryFiles } from "./inspectLibraryFiles";
import type { LibraryDeletionService } from "./libraryDeletionService";
import type { MediaRootService } from "./mediaRootService";
import type { ServerPersistenceService } from "./persistenceService";

export class LibraryService {
  private readonly availabilityChecker = new LibraryAvailabilityChecker();

  invalidateAvailability(): void {
    this.availabilityChecker.clear();
  }

  constructor(
    private readonly persistence: ServerPersistenceService,
    private readonly mediaRoots: MediaRootService,
    private readonly libraries: MediaLibraryService,
    private readonly getConfiguration: () => Promise<Configuration>,
    private readonly deletion: LibraryDeletionService,
  ) {}

  async matches(input: LibraryMatchesInput): Promise<LibraryMatchesResponse> {
    const state = await this.persistence.getState();
    const [rootMap, filter] = await Promise.all([
      this.loadRootMap(),
      toLibraryEntryFilter(input, this.libraries, await this.getConfiguration()),
    ]);
    const entries = await state.repositories.library.listEntries(filter);
    return { entries: await Promise.all(entries.map((entry) => this.toDto(entry, rootMap, false))) };
  }

  private readonly checks = new Map<string, { state: FileCheckState; controller: AbortController; key: string }>();
  async checkFiles({ libraryId, action, assetId }: FileCheckInput): Promise<FileCheckState> {
    const library = await this.libraries.get(libraryId);
    const key = createHash("sha256")
      .update(JSON.stringify([libraryId, library.createdAt, library.sourcePath, library.outputPath, library.placement]))
      .digest("hex");
    const path = `${this.persistence.databasePath}.check-${key}.json`;
    let job = this.checks.get(libraryId);
    if (job?.key !== key) {
      job?.controller.abort();
      const report = await readFile(path, "utf8")
        .then((text) => JSON.parse(text) as FileReport)
        .catch((error) => {
          if (error.code !== "ENOENT") throw error;
          return undefined;
        });
      job = this.checks.get(libraryId);
      if (job?.key !== key) {
        job = { key, controller: new AbortController(), state: { running: false, checked: 0, total: 0, report } };
        this.checks.set(libraryId, job);
      }
    }
    const { state } = job;
    if (action === "cancel") job.controller.abort();
    if (action === "status" || action === "cancel" || state.running) return state;
    if (action === "rebuild" && (!assetId || !state.report?.issues.some((issue) => issue.assetId === assetId)))
      throw new Error("请重新检查链接");
    job.controller = new AbortController();
    const { signal } = job.controller;
    Object.assign(state, { running: true, checked: 0, total: 0, error: undefined });
    const run = async () => {
      try {
        const { repositories } = await this.persistence.getState();
        const entries = await repositories.library.listEntries({
          pathPrefixes: [library.sourcePath, library.outputPath].filter(Boolean),
        });
        const report = await inspectLibraryFiles(
          entries,
          await this.loadRootMap(),
          library,
          state,
          signal,
          action === "rebuild" ? assetId : undefined,
        );
        signal.throwIfAborted();
        await atomicWriteFile(path, JSON.stringify(report));
        state.report = report;
        this.invalidateAvailability();
      } catch (error) {
        if (!signal.aborted) state.error = toErrorMessage(error);
      } finally {
        state.running = false;
      }
    };
    void run();
    return state;
  }

  async summary(input: LibrarySummaryInput): Promise<LibrarySummaryResponse> {
    const state = await this.persistence.getState();
    const configuration = await this.getConfiguration();
    const { pathPrefixes } = await toLibraryEntryFilter(input, this.libraries, configuration);
    return state.repositories.library.summary({ pathPrefixes, includeBackdrop: configuration.download.downloadFanart });
  }

  async facet({ libraryId, kind, query }: LibraryFacetInput): Promise<LibraryFacetOption[]> {
    const filter = await toLibraryEntryFilter({ libraryId }, this.libraries, await this.getConfiguration());
    return (await this.persistence.getState()).repositories.library.listFacet(filter, kind, query);
  }

  async removeFile(input: { fileId: string }): Promise<LibraryDeletionResponse> {
    return this.deletion.submit(input);
  }

  /**
   * Every distinct actor profile in the library, keyed by case-insensitive name — first occurrence wins.
   * Reads only the crawler payload column: the file/asset joins a full listing does are pure overhead here.
   * Parsing lives in this layer because `@mdcz/persistence` cannot depend on the shared domain types.
   */
  async listActorProfiles(): Promise<ActorProfile[]> {
    const state = await this.persistence.getState();
    const payloads = await state.repositories.library.listCrawlerDataJson();
    const profiles = new Map<string, ActorProfile>();
    for (const payload of payloads) {
      for (const profile of parseLibraryCrawlerData(payload)?.actor_profiles ?? []) {
        const key = profile.name?.trim().toLowerCase();
        if (key && !profiles.has(key)) {
          profiles.set(key, profile);
        }
      }
    }
    return [...profiles.values()];
  }

  async detail(id: string): Promise<LibraryDetailResponse> {
    const state = await this.persistence.getState();
    const [entry, rootMap] = await Promise.all([state.repositories.library.getEntryById(id), this.loadRootMap()]);
    return { entry: await this.toDto(entry, rootMap, true) };
  }

  async refresh(id: string): Promise<LibraryDetailResponse> {
    const state = await this.persistence.getState();
    const [entry, rootMap] = await Promise.all([state.repositories.library.touchEntry(id), this.loadRootMap()]);
    return { entry: await this.toDto(entry, rootMap, true) };
  }

  async relink(input: { fileId: string; rootId: string; relativePath: string }): Promise<LibraryDetailResponse> {
    const roots = await this.loadRootMap();
    const entry = await relinkLibraryFile({
      ...input,
      library: (await this.persistence.getState()).repositories.library,
      roots,
      configuration: await this.getConfiguration(),
      probeVideo: this.probeVideo,
    });
    this.invalidateAvailability();
    return { entry: await this.toDto(entry, roots, true) };
  }
  private readonly probeVideo = createVideoProbe();

  async availability(input: LibraryAvailabilityInput): Promise<LibraryAvailabilityResponse> {
    const state = await this.persistence.getState();
    const [records, rootMap] = await Promise.all([
      state.repositories.library.getAvailabilityEntriesByIds(input.ids),
      this.loadRootMap(),
    ]);
    return await this.availabilityChecker.entries(records, rootMap);
  }

  async removeRecentAcquisition(id: string): Promise<{ success: true }> {
    const normalizedId = id.trim();
    if (!normalizedId) {
      throw new Error("必须提供媒体库条目 ID");
    }
    const state = await this.persistence.getState();
    await state.repositories.library.hideFromRecent(normalizedId);
    return { success: true };
  }

  async deleteEntries(ids: readonly string[]): Promise<LibraryDeletionResponse> {
    return this.deletion.submit({ ids });
  }

  async overview(): Promise<OverviewSummaryResponse> {
    const state = await this.persistence.getState();
    const [roots, summary] = await Promise.all([
      this.mediaRoots.list(),
      state.repositories.library.getOverviewSummary(RECENT_ACQUISITION_LIMIT),
    ]);
    const rootMap = new Map(roots.roots.map((root) => [root.id, root]));
    const entries = summary.recentEntries.filter((entry) => rootMap.has(entry.rootId));
    const recent = createRecentAcquisitionsFromEntries(entries);
    const recentAcquisitions = await Promise.all(
      recent.map(async (entry) => {
        const record = entries.find((candidate) => candidate.id === entry.id);
        const root = record ? rootMap.get(record.rootId) : undefined;
        return {
          id: entry.id ?? "",
          rootId: record?.rootId ?? "",
          number: entry.number,
          title: entry.title,
          actors: entry.actors,
          thumbnailPath: entry.thumbnailPath ?? null,
          thumbnailRootId: record?.thumbnailRootId ?? null,
          lastKnownPath: entry.lastKnownPath,
          completedAt: new Date(entry.completedAt).toISOString(),
          available: record && root ? await this.availabilityChecker.check(root, record.rootRelativePath) : null,
        };
      }),
    );

    return {
      output: { fileCount: summary.fileCount, totalBytes: summary.totalBytes },
      recentAcquisitions,
    };
  }

  async list(input: LibraryListInput = {}): Promise<LibraryListResponse> {
    const state = await this.persistence.getState();
    const [rootMap, filter] = await Promise.all([
      this.loadRootMap(),
      toLibraryEntryFilter(input, this.libraries, await this.getConfiguration()),
    ]);
    const page = await state.repositories.library.listEntriesPage({
      ...filter,
      page: input?.page ?? 1,
      limit: input?.pageSize ?? 10,
      sortBy: input?.sortBy,
      sortOrder: input?.sortOrder,
    });

    return {
      entries: await Promise.all(
        page.entries
          .filter((entry) => entry.files.some((file) => file.id === entry.displayFileId && rootMap.has(file.rootId)))
          .map((entry) => this.toDto(entry, rootMap, false)),
      ),
      page: page.page,
      pageSize: input?.pageSize ?? 10,
      total: page.total,
      fileCount: page.fileCount,
      totalBytes: page.totalBytes,
    };
  }

  private async toDto(
    entry: LibraryEntryRecord,
    rootMap: ReadonlyMap<string, MediaRootDto>,
    includeAvailability: boolean,
  ): Promise<LibraryEntryDto> {
    const displayFile = entry.files.find((file) => file.id === entry.displayFileId);
    const root = displayFile && rootMap.get(displayFile.rootId);
    if (!root) {
      throw new Error(`未找到媒体库条目的媒体根目录：${entry.id}`);
    }
    const dto = toLibraryEntryDto(entry, rootMap);
    if (!includeAvailability) return dto;
    await Promise.all(
      dto.fileRefs.map(async (file) => {
        const fileRoot = rootMap.get(file.rootId);
        if (!fileRoot) return;
        file.available = await this.availabilityChecker.check(fileRoot, file.relativePath);
        file.availabilityError = this.availabilityChecker.error(fileRoot, file.relativePath);
      }),
    );
    dto.available = libraryAvailability(dto.fileRefs);
    return dto;
  }

  private async loadRootMap(): Promise<Map<string, MediaRootDto>> {
    const roots = await this.mediaRoots.list();
    return new Map(roots.roots.map((root) => [root.id, root]));
  }
}
