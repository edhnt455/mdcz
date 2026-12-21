import { lstat, mkdir } from "node:fs/promises";
import { basename, dirname, extname, join } from "node:path";
import type { MediaRoot } from "@mdcz/media-store";
import { filesystemPathKey, resolveRootRelativePath, toRootRelativePath } from "@mdcz/media-store";
import type { LibraryEntryRecord } from "@mdcz/persistence";
import { isMovieNfoBaseName } from "@mdcz/shared/assetNaming";
import type { Configuration, DeepPartial } from "@mdcz/shared/config";
import type { Website } from "@mdcz/shared/enums";
import { toErrorMessage } from "@mdcz/shared/error";
import type { MaintenanceMovieGroup } from "@mdcz/shared/maintenanceTasks";
import type { PublicationTarget } from "@mdcz/shared/mediaLibrary";
import type {
  CrawlerData,
  DiscoveredAssets,
  DownloadedAssets,
  FieldDiff,
  FileInfo,
  LocalScanEntry,
  MaintenanceImageAlternatives,
  MaintenancePresetId,
  MaintenancePreviewStatus,
  NfoLocalState,
  PathDiff,
  PosterRedraw,
} from "@mdcz/shared/types";
import { registeredMediaLocations } from "../library/registeredMedia";
import { runWithScrapeItem } from "../network";
import { resolvePublicationAssetLayout } from "../publication/assetLayout";
import type { CommittedMovie } from "../publication/committedMovie";
import { toCommittedMovie } from "../publication/committedMovie";
import { assertMovieDirectoryOwnership, PublicationConflictError } from "../publication/conflicts";
import { MoveOutput } from "../publication/MoveOutput";
import { mediaSnapshot } from "../publication/mediaSnapshot";
import { withMovieTask } from "../publication/mediaTasks";
import {
  MANAGED_MOVIE_ASSET_KINDS,
  type MovieArtifacts,
  prepareMovieArtifacts,
  retainedRegisteredFeatures,
} from "../publication/movieArtifacts";
import { acquireOutputDirectories } from "../publication/outputMutex";
import { toRootFileRef } from "../publication/outputRefs";
import { createStagingDirectory, removeStagingDirectory } from "../publication/publicationJournal";
import type { PublicationOutputPort } from "../publication/types";
import { WriteOutput } from "../publication/WriteOutput";
import { AggregationService, type CrawlerPort, mergeSiteData, type SiteResultSink } from "../scrape/aggregation";
import { canonicalizeCrawlerDataActorAliases } from "../scrape/canonicalizeActorAliases";
import { DirectoryInventory } from "../scrape/DirectoryInventory";
import type { DownloadManager } from "../scrape/download";
import type { FileOrganizer, ResolvedPublicationLayout } from "../scrape/FileOrganizer";
import { findSubtitleSidecars } from "../scrape/media/subtitleSidecars";
import type { NfoGenerator } from "../scrape/nfo";
import { editedKeys } from "../scrape/nfoEdits";
import { assignVersionLabels } from "../scrape/organize/versionLabels";
import { downloadCrawlerAssets, prepareOutputCrawlerData, writePreparedNfo } from "../scrape/output/executeOutputSteps";
import { decidePosterRebuild, resolvePosterBadgeStamp } from "../scrape/posterBadges";
import { prepareOnlineMetadata } from "../scrape/prepareOnlineMetadata";
import { publishMetadata } from "../scrape/publishMetadata";
import type { PrepareScrapeItem } from "../scrape/ScrapeRunner";
import type { TranslateService } from "../scrape/TranslateService";
import { isAbortError, throwIfAborted } from "../scrape/utils/abort";
import { type RuntimeLogger, runtimeLoggerService } from "../shared";
import { buildMaintenanceApplyData } from "./applyData";
import { partitionCrawlerDataWithOptions } from "./diffCrawlerData";
import { diffPaths } from "./diffPaths";
import { LocalScanService } from "./LocalScanService";
import { buildMovieTags } from "./movieTags";
import { getMaintenancePreset, type MaintenancePreset } from "./presets";

export interface MaintenanceSignalService {
  setProgress(value: number, current: number, total: number): void;
  showLogText(message: string): void;
}

export interface MaintenanceRuntimeConfigProvider {
  get(): Promise<Configuration>;
}

export interface MaintenanceRuntimeDependencies {
  onPublished?: (directories: readonly string[], configuration: Configuration, data: CrawlerData) => void;
  aggregationService?: Pick<AggregationService, "aggregate">;
  crawlerProvider?: CrawlerPort;
  recordSiteResults?: SiteResultSink;
  /** The stored per-site rows for a number; `data` is the site's answer in its source language. */
  loadSiteResults?: (number: string) => Promise<ReadonlyArray<{ site: string; data?: unknown; sourceUrl?: string }>>;
  logger?: RuntimeLogger;
  /** Development record/replay names the recording an online refresh belongs to. */
  prepareScrapeItem?: PrepareScrapeItem;
  config: MaintenanceRuntimeConfigProvider;
  downloadManager?: DownloadManager;
  fileOrganizer: Pick<FileOrganizer, "plan" | "resolveOutputPlan">;
  nfoGenerator: Pick<NfoGenerator, "writeNfo">;
  signalService: MaintenanceSignalService;
  translateService?: TranslateService;
  postProcessAssets?: (input: {
    assets: DownloadedAssets;
    configuration: Configuration;
    crawlerData: CrawlerData;
    fileInfo: FileInfo;
    localState?: NfoLocalState;
    signal?: AbortSignal;
    signalService: Pick<MaintenanceSignalService, "showLogText" | "setProgress">;
  }) => Promise<DownloadedAssets>;
}

export interface MaintenanceRuntimePreviewMovieInput {
  root: MediaRoot;
  presetId: MaintenancePresetId;
  entry: LocalScanEntry;
  files: LocalScanEntry[];
  signal?: AbortSignal;
}

export interface MaintenanceRuntimePreviewPathsInput {
  presetId: MaintenancePresetId;
  entry: LocalScanEntry;
  files: LocalScanEntry[];
  crawlerData: CrawlerData | undefined;
  signal?: AbortSignal;
}

export interface MaintenanceRuntimePreviewItem {
  files?: LocalScanEntry[];
  affectedFiles?: Array<{ fileId: string; currentPath: string; targetPath: string }>;
  entry: LocalScanEntry;
  rootId: string;
  relativePath: string;
  status: MaintenancePreviewStatus;
  error: string | null;
  fieldDiffs: FieldDiff[];
  unchangedFieldDiffs: FieldDiff[];
  pathDiff: PathDiff | null;
  proposedCrawlerData: CrawlerData | null;
  imageAlternatives?: MaintenanceImageAlternatives;
  posterRedraw?: PosterRedraw;
}

export interface MaintenanceRuntimeApplyEntryInput {
  expectedState?: { paths: string[]; mediaPaths: string[]; fingerprint: string; publication: string };
  presetId: MaintenancePresetId;
  entry: LocalScanEntry;
  files?: LocalScanEntry[];
  committed?: {
    crawlerData?: CrawlerData;
    imageAlternatives?: MaintenanceImageAlternatives;
    assetDecisions?: import("@mdcz/shared/types").MaintenanceAssetDecisions;
  };
  publication: {
    commit(movie: CommittedMovie): void;
    validate?(movie: CommittedMovie): void;
    library: Pick<PublicationOutputPort, "publicationSnapshot">;
    roots: readonly Pick<MediaRoot, "id" | "hostPath">[];
    identity: Pick<MaintenanceMovieGroup, "movieId" | "assets">;
  };
  refreshOnline?: boolean;
  onDownload?: () => void;
  signal?: AbortSignal;
}

export interface MaintenanceRuntimeApplyLibraryEntryInput
  extends Omit<MaintenanceRuntimeApplyEntryInput, "entry" | "files"> {
  root: MediaRoot;
  entry: LibraryEntryRecord;
  localState?: NfoLocalState;
  /** Where moving presets organize the movie. */
  target?: PublicationTarget;
}

/** Writing presets keep files and metadata where they are; only the default NFO name comes from this. */
const IN_PLACE_TARGET: PublicationTarget = {
  placement: "inPlace",
  outputPath: "",
  folderTemplate: "",
  fileTemplate: "",
};

export interface MaintenanceRuntimeApplySuccess {
  status: "success";
  crawlerData?: CrawlerData;
  output?: MovieArtifacts & { assets: DiscoveredAssets; nfoPath?: string };
  error?: string | null;
}

export interface MaintenanceRuntimeApplyFailure {
  status: "failed";
  error: string;
}

export type MaintenanceRuntimeApplyResult = MaintenanceRuntimeApplySuccess | MaintenanceRuntimeApplyFailure;

const mergeDeep = <T>(base: T, override: DeepPartial<T>): T => {
  if (
    override === undefined ||
    Array.isArray(base) ||
    Array.isArray(override) ||
    typeof base !== "object" ||
    base === null ||
    typeof override !== "object" ||
    override === null
  ) {
    return (override === undefined ? base : override) as T;
  }

  const merged: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [key, value] of Object.entries(override as Record<string, unknown>)) {
    merged[key] = key in merged ? mergeDeep(merged[key], value as never) : value;
  }
  return merged as T;
};

const mergeRefreshedMetadata = (
  fresh: CrawlerData,
  previous: CrawlerData | undefined,
  assets: DownloadedAssets,
  existing: DiscoveredAssets,
  download: Configuration["download"],
): CrawlerData => {
  if (!previous) return fresh;
  const data = { ...previous };
  for (const [key, value] of Object.entries(fresh)) {
    const missing =
      value == null || (typeof value === "string" && !value.trim()) || (Array.isArray(value) && value.length === 0);
    if (!missing) Object.assign(data, { [key]: value });
  }
  if (fresh.title?.trim()) {
    data.original_title = fresh.original_title;
    data.title_zh = fresh.title_zh;
  }
  if (fresh.plot?.trim()) data.plot_zh = fresh.plot_zh;
  if (fresh.actors.length) data.actor_profiles = fresh.actor_profiles;
  data.translation_failures = fresh.translation_failures;
  data.translation_ignored = fresh.translation_ignored;

  for (const [kind, enabled] of [
    ["thumb", download.downloadThumb],
    ["poster", download.downloadPoster],
    ["fanart", download.downloadFanart],
    ["trailer", download.downloadTrailer],
  ] as const) {
    if (enabled && (!existing[kind] || assets[kind])) continue;
    data[`${kind}_url`] = previous[`${kind}_url`];
    data[`${kind}_source_url`] = previous[`${kind}_source_url`];
  }
  if (!download.downloadSceneImages || !assets.sceneImages.length) data.scene_images = previous.scene_images;
  return data;
};

export class MaintenanceRuntime {
  private readonly localScanService = new LocalScanService();

  constructor(
    private readonly deps: MaintenanceRuntimeDependencies,
    private readonly target?: PublicationTarget,
    readonly inventory = new DirectoryInventory(),
  ) {}

  async getConfiguration(): Promise<Configuration> {
    return structuredClone(await this.deps.config.get());
  }

  async createSession(input: {
    inventory: DirectoryInventory;
    configuration?: Configuration;
    root: MediaRoot;
    target?: PublicationTarget;
    signal?: AbortSignal;
  }): Promise<MaintenanceRuntime> {
    const config = structuredClone(input.configuration ?? (await this.getConfiguration()));
    return new MaintenanceRuntime(
      {
        ...this.deps,
        aggregationService:
          this.deps.aggregationService ??
          (this.deps.crawlerProvider
            ? new AggregationService(this.deps.crawlerProvider, {
                config,
                logger: this.deps.logger,
                signal: input.signal,
                recordSiteResults: this.deps.recordSiteResults,
              })
            : undefined),
        config: { get: async () => config },
      },
      input.target,
      input.inventory,
    );
  }

  async scanRefs(input: {
    root: MediaRoot;
    refs: Array<{ relativePath: string }>;
    signal?: AbortSignal;
    registeredOutputs?: Map<string, { nfoPaths: string[] }>;
  }): Promise<LocalScanEntry[]> {
    const config = await this.getPresetConfig("import_local");
    const filePaths = input.refs.map((ref) => resolveRootRelativePath(input.root, ref.relativePath));
    return await this.localScanService.scanFiles(input.root, filePaths, config.paths.sceneImagesFolder, input.signal, {
      registeredOutputs: input.registeredOutputs,
      inventory: this.inventory,
      filenameRules: config.scrape,
    });
  }

  async previewMovie(input: MaintenanceRuntimePreviewMovieInput): Promise<MaintenanceRuntimePreviewItem> {
    const preset = getMaintenancePreset(input.presetId);
    const config = await this.getPresetConfig(input.presetId);
    const { entry, files, signal } = input;
    try {
      throwIfAborted(signal);

      if (preset.dataSource === "local" && entry.scanError) {
        throw new Error(entry.scanError);
      }

      let crawlerData: CrawlerData | undefined;
      let imageAlternatives: MaintenanceImageAlternatives = {};
      const published = { crawlerData: entry.crawlerData, localState: entry.nfoLocalState };
      const { translateService } = this.deps;
      if (preset.dataSource === "online") {
        if (!this.deps.aggregationService || !translateService) {
          throw new Error("在线预设缺少必要的聚合或翻译服务");
        }
        // A manual-URL fix pinned its detail page; refreshing by number would undo it.
        const pin = entry.nfoLocalState?.sourcePin;
        const caseId = this.deps.prepareScrapeItem?.({
          fileInfo: entry.fileInfo,
          caseId: undefined as string | undefined,
        }).caseId;
        const { aggregationService } = this.deps;
        const prepared = await runWithScrapeItem(
          { caseId, execution: {} },
          async () =>
            await prepareOnlineMetadata({
              number: entry.fileInfo.number,
              configuration: config,
              aggregationService,
              translateService,
              published,
              keepEdits: false,
              manualScrape: pin ? { site: pin.site, detailUrl: pin.url } : undefined,
              signal,
            }),
        );
        crawlerData = prepared.crawlerData;
        imageAlternatives = prepared.aggregation.imageAlternatives;
      } else if (preset.dataSource === "stored") {
        if (!this.deps.loadSiteResults || !translateService) {
          throw new Error("存储预设缺少站点结果存储或翻译服务");
        }
        // A pinned movie re-merges only what its pinned page returned; a number search may describe another work.
        const pin = entry.nfoLocalState?.sourcePin;
        const siteData = new Map(
          (await this.deps.loadSiteResults(entry.fileInfo.number)).flatMap(({ site, data, sourceUrl }) =>
            data && (!pin || (site === pin.site && sourceUrl === pin.url))
              ? [[site as Website, data as CrawlerData] as const]
              : [],
          ),
        );
        if (siteData.size === 0) {
          throw new Error(
            pin ? `指定页面 ${pin.url} 没有已存储的结果，请在线刷新` : `${entry.fileInfo.number} 没有已存储的站点结果`,
          );
        }
        const merged = mergeSiteData(siteData, config);
        imageAlternatives = merged.imageAlternatives;
        const publication = await publishMetadata({
          // Actor photos are output, not site data; re-merging must not fetch them again.
          data: { ...merged.data, actor_profiles: entry.crawlerData?.actor_profiles },
          published,
          keepEdits: false,
          keepPublishedGenres: true,
          configuration: config,
          translateService,
          signal,
        });
        crawlerData = publication.data;
      } else {
        crawlerData = entry.crawlerData && canonicalizeCrawlerDataActorAliases(entry.crawlerData, config);
        if (!crawlerData && preset.output === "none") {
          crawlerData = {
            title: entry.fileInfo.fileName,
            number: entry.fileInfo.number,
            actors: [],
            genres: [],
            scene_images: [],
          };
        }
      }

      const { fieldDiffs, unchangedFieldDiffs } = this.partitionDiffs(entry, preset, crawlerData, imageAlternatives);
      const applied = buildMaintenanceApplyData(
        entry,
        { fieldDiffs, proposedCrawlerData: crawlerData, imageAlternatives },
        undefined,
      );
      const posterRedraw =
        applied.assetDecisions?.poster === "replace" || preset.assetPolicy === "replace"
          ? undefined
          : await this.planPosterRedraw(preset, config, entry, files, applied.crawlerData, signal);

      const { pathDiff, affectedFiles } = await this.previewPaths({
        presetId: input.presetId,
        entry,
        files,
        crawlerData,
        signal,
      });

      return {
        entry,
        rootId: input.root.id,
        relativePath: this.toRelativePath(input.root, entry.fileInfo.filePath),
        status: "ready",
        error: null,
        fieldDiffs: fieldDiffs ?? [],
        unchangedFieldDiffs: unchangedFieldDiffs ?? [],
        pathDiff: pathDiff ?? null,
        proposedCrawlerData: crawlerData ?? null,
        imageAlternatives,
        posterRedraw,
        affectedFiles,
        files,
      };
    } catch (error) {
      if (isAbortError(error) || signal?.aborted) throw error;
      return {
        entry,
        rootId: input.root.id,
        relativePath: this.toRelativePath(input.root, entry.fileInfo.filePath),
        status: "blocked",
        error: toErrorMessage(error),
        fieldDiffs: [],
        unchangedFieldDiffs: [],
        pathDiff: null,
        proposedCrawlerData: null,
        files,
      };
    }
  }

  async previewPaths(input: MaintenanceRuntimePreviewPathsInput): Promise<{
    pathDiff?: PathDiff;
    affectedFiles: Array<{ fileId: string; currentPath: string; targetPath: string }>;
  }> {
    const preset = getMaintenancePreset(input.presetId);
    const config = await this.getPresetConfig(input.presetId);
    const failed = preset.dataSource === "local" ? input.files.find((file) => file.scanError) : undefined;
    if (failed?.scanError) throw new Error(failed.scanError);
    const plans = await this.buildPlans(input.files, config, preset, input.crawlerData, input.signal);
    return {
      pathDiff: plans[this.memberIndex(input.files, input.entry)].pathDiff,
      affectedFiles: input.files.map((file, index) => ({
        fileId: file.fileId,
        currentPath: file.fileInfo.filePath,
        targetPath:
          preset.output === "move" && plans[index].plan ? plans[index].plan.targetVideoPath : file.fileInfo.filePath,
      })),
    };
  }

  async applyLibraryEntry(input: MaintenanceRuntimeApplyLibraryEntryInput): Promise<MaintenanceRuntimeApplyResult> {
    const libraryEntry = input.entry;
    const roots = new Map(input.publication.roots.map((root) => [root.id, root]));
    const resolveRoot = async (id: string) => {
      const root = roots.get(id);
      if (!root) throw new Error(`未找到发布根目录：${id}`);
      return root;
    };
    const locations = await registeredMediaLocations(libraryEntry, resolveRoot);
    // Each confirmation rewrites the files it touches, so no later action may reuse this one's observations.
    const runtime = await this.createSession({
      inventory: new DirectoryInventory(),
      root: input.root,
      target: input.target,
      signal: input.signal,
    });
    const files: LocalScanEntry[] = [];
    const registeredOutputs = input.refreshOnline
      ? new Map(
          [...locations].filter(
            ([, location]) =>
              location.nfoPaths.length ||
              Object.values(location.assets).some((value) => (Array.isArray(value) ? value.length : Boolean(value))),
          ),
        )
      : locations;
    const storedData = libraryEntry.crawlerDataJson
      ? (JSON.parse(libraryEntry.crawlerDataJson) as CrawlerData)
      : undefined;
    for (const rootId of new Set(libraryEntry.files.map((file) => file.rootId))) {
      const root = await resolveRoot(rootId);
      const records = libraryEntry.files.filter((file) => file.rootId === rootId);
      const scanned = await runtime.scanRefs({
        root: { ...input.root, ...root },
        refs: records.map((file) => ({ relativePath: file.rootRelativePath })),
        registeredOutputs,
        signal: input.signal,
      });
      for (const record of records) {
        const file = scanned.find((candidate) => candidate.ref.relativePath === record.rootRelativePath);
        if (!file) throw new Error(`维护扫描遗漏了媒体库文件：${record.id}`);
        const registered = locations.get(file.fileInfo.filePath);
        if (input.refreshOnline) {
          const existing = async (path: string): Promise<boolean> => {
            try {
              return (await runtime.inventory.stats(path)).isFile();
            } catch (error) {
              if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
              throw error;
            }
          };
          for (const kind of ["thumb", "poster", "fanart", "trailer"] as const) {
            const path = file.assets[kind];
            if (path && !(await existing(path))) delete file.assets[kind];
          }
          for (const kind of ["sceneImages", "actorPhotos"] as const) {
            const paths = await Promise.all(
              file.assets[kind].map(async (path) => ((await existing(path)) ? [path] : [])),
            );
            file.assets[kind] = paths.flat();
          }
          const artwork =
            registered?.assets.poster ??
            registered?.assets.thumb ??
            registered?.assets.fanart ??
            registered?.assets.trailer;
          file.nfoPath ??=
            registered?.nfoPaths[0] ?? (artwork ? join(dirname(artwork), `${file.fileInfo.fileName}.nfo`) : undefined);
        }
        files.push({
          ...file,
          fileId: record.id,
          crawlerData: file.crawlerData ?? storedData,
          nfoLocalState: { ...file.nfoLocalState, ...input.localState },
        });
      }
    }
    if (!files.length) throw new Error("媒体库影片没有媒体文件");
    const entry = files.find((file) => file.fileId === libraryEntry.displayFileId) ?? files[0];
    if (!input.refreshOnline) return runtime.applyEntry({ ...input, entry: files[0], files });
    const { aggregationService, translateService } = runtime.deps;
    if (!aggregationService || !translateService) {
      throw new Error("重新刮削缺少必要的聚合或翻译服务");
    }
    const configuration = await runtime.getConfiguration();
    const mediaPaths = files.map((file) => file.fileInfo.filePath);
    const paths = [
      ...mediaPaths,
      ...files.flatMap((file) => [
        ...file.nfoPaths,
        ...(file.nfoPath ? [file.nfoPath] : []),
        ...Object.values(file.assets).flatMap((value) => value ?? []),
      ]),
      ...(
        await Promise.all(mediaPaths.map((path) => findSubtitleSidecars(path, undefined, configuration.scrape)))
      ).flatMap((sidecars) => sidecars.map((sidecar) => sidecar.path)),
    ];
    const expectedState = {
      paths,
      mediaPaths,
      fingerprint: await mediaSnapshot(paths),
      publication: JSON.stringify(input.publication.library.publicationSnapshot({ paths, includeOwners: true })),
    };
    const sourcePin = entry.nfoLocalState?.sourcePin;
    const number = entry.fileInfo.number || libraryEntry.number || entry.crawlerData?.number;
    if (!number && !sourcePin) throw new Error("无法识别影片番号");
    const caseId = runtime.deps.prepareScrapeItem?.({
      fileInfo: { number: number ?? "" },
      caseId: undefined as string | undefined,
    }).caseId;
    return await runWithScrapeItem({ caseId, execution: {} }, async () => {
      const { crawlerData, aggregation } = await prepareOnlineMetadata({
        number: number ?? "",
        configuration,
        aggregationService,
        translateService,
        manualScrape: sourcePin ? { site: sourcePin.site, detailUrl: sourcePin.url } : undefined,
        keepEdits: false,
        signal: input.signal,
      });
      input.onDownload?.();
      return await runtime.applyEntry({
        ...input,
        entry,
        files,
        expectedState,
        committed: { crawlerData, imageAlternatives: aggregation.imageAlternatives },
      });
    });
  }

  async applyEntry(input: MaintenanceRuntimeApplyEntryInput): Promise<MaintenanceRuntimeApplyResult> {
    return await withMovieTask(
      input.publication.identity.movieId,
      "维护当前影片",
      async () => {
        const config = await this.getPresetConfig(input.presetId);
        const expected = input.expectedState;
        const subtitles = expected
          ? await Promise.all(
              expected.mediaPaths.map((mediaPath) => findSubtitleSidecars(mediaPath, undefined, config.scrape)),
            )
          : [];
        if (
          expected &&
          ((await mediaSnapshot([
            ...expected.paths,
            ...subtitles.flatMap((sidecars) => sidecars.map((sidecar) => sidecar.path)),
          ])) !== expected.fingerprint ||
            JSON.stringify(
              input.publication.library.publicationSnapshot({ paths: expected.paths, includeOwners: true }),
            ) !== expected.publication)
        )
          throw new Error(
            input.refreshOnline
              ? "重新刮削期间影片文件或记录已变化，请重试"
              : "维护预览涉及的文件或记录已变化，请刷新维护预览后重试",
          );
        const preset = getMaintenancePreset(input.presetId);
        const { entry, files = [entry], committed, publication, signal } = input;
        throwIfAborted(signal);

        const crawlerData =
          committed?.crawlerData ??
          entry.crawlerData ??
          (preset.output === "none"
            ? {
                title: entry.fileInfo.fileName,
                number: entry.fileInfo.number,
                actors: [],
                genres: [],
                scene_images: [],
              }
            : undefined);
        if (!crawlerData) throw new Error("维护输出需要影片元数据");

        const plans = await this.buildPlans(files, config, preset, crawlerData, signal);
        const sharedPlan = plans[this.memberIndex(files, entry)];
        const members = await Promise.all(
          files.map(async (file, index) => {
            const layout = plans[index].plan;
            if (!layout) throw new Error(`维护文件缺少已解析的输出布局：${file.fileId}`);
            const { sourceVideoPath: _sourceVideoPath, ...outputLayout } = layout;
            return {
              source: file.ref,
              fileId: file.fileId,
              fileInfo: file.fileInfo,
              layout: outputLayout,
              assetLayout: await resolvePublicationAssetLayout({
                inventory: this.inventory,
                layout,
                config,
                crawlerData,
                existingAssets: file.assets,
                assetDecisions: committed?.assetDecisions,
                movieBaseName: sharedPlan.plan ? basename(sharedPlan.plan.nfoPath, ".nfo") : undefined,
              }),
              existingAssets: file.assets,
              existingNfoPath: file.nfoPath,
            };
          }),
        );

        let stagingDir: string | undefined;
        try {
          const stagingParent = members[0].layout.metadataDir;
          if (preset.dataSource === "online") {
            await mkdir(stagingParent, { recursive: true });
            stagingDir = await createStagingDirectory(stagingParent);
          }

          const preparedOutputData = stagingDir
            ? await prepareOutputCrawlerData({
                crawlerData,
                enabled: Boolean(sharedPlan.plan),
                signal,
              })
            : { data: crawlerData };
          throwIfAborted(signal);

          let preparedCrawlerData = preparedOutputData.data ?? crawlerData;

          let downloadedAssets: DownloadedAssets = {
            poster: undefined,
            fanart: undefined,
            thumb: undefined,
            trailer: undefined,
            sceneImages: [],
            downloaded: [],
          };

          if (stagingDir && preset.dataSource === "online") {
            if (!this.deps.downloadManager) {
              throw new Error("在线预设缺少下载服务");
            }
            const downloaded = await downloadCrawlerAssets({
              config,
              crawlerData: preparedCrawlerData,
              downloadManager: this.deps.downloadManager,
              fileInfo: entry.fileInfo,
              imageAlternatives: committed?.imageAlternatives,
              movieBaseName: sharedPlan.plan ? basename(sharedPlan.plan.nfoPath, ".nfo") : entry.fileInfo.fileName,
              outputDir: stagingDir,
              existingAssetDir: input.refreshOnline ? stagingDir : stagingParent,
              existingAssets: input.refreshOnline ? undefined : entry.assets,
              inventory: this.inventory,
              sources: undefined,
              callbacks: {
                signal,
                preserveExistingPosterOnFailure: input.refreshOnline && Boolean(entry.assets.poster),
                assetDecisions: committed?.assetDecisions,
                forceReplace: {
                  thumb: committed?.assetDecisions?.thumb === "replace",
                  poster: committed?.assetDecisions?.poster === "replace",
                  fanart: committed?.assetDecisions?.fanart === "replace",
                },
              },
            });
            downloadedAssets = downloaded.assets;
            preparedCrawlerData = downloaded.crawlerData;
          }
          throwIfAborted(signal);

          if (input.refreshOnline) {
            preparedCrawlerData = mergeRefreshedMetadata(
              preparedCrawlerData,
              entry.crawlerData,
              downloadedAssets,
              entry.assets,
              config.download,
            );
          }
          let redrawnPoster: string | undefined;
          const currentPoster = entry.assets.poster;
          if (
            currentPoster &&
            committed?.assetDecisions?.poster !== "replace" &&
            !(downloadedAssets.poster && downloadedAssets.downloaded.includes(downloadedAssets.poster))
          ) {
            const redraw = await this.planPosterRedraw(preset, config, entry, files, preparedCrawlerData, signal);
            if (redraw === "kept") {
              (this.deps.logger ?? runtimeLoggerService.getLogger("MaintenanceRuntime")).warn(
                `[${entry.fileInfo.number}] 无法核验海报，已保留原海报`,
              );
            } else if (redraw === "redraw") {
              if (!stagingDir) {
                await mkdir(stagingParent, { recursive: true });
                stagingDir = await createStagingDirectory(stagingParent);
              }
              const name = `.mdcz-poster-redraw${extname(currentPoster)}`;
              if (!this.deps.downloadManager) throw new Error("重建海报需要下载服务");
              const cover = downloadedAssets.thumb ?? entry.assets.thumb;
              redrawnPoster = await this.deps.downloadManager.downloadPlainPoster({
                data: preparedCrawlerData,
                coverAlternatives: committed?.imageAlternatives?.thumb_url,
                cut: entry.nfoLocalState?.posterRecord?.cut,
                targetPath: join(stagingDir, name),
                thumbPath: cover === currentPoster ? undefined : cover,
                signal,
              });
              if (!redrawnPoster) {
                (this.deps.logger ?? runtimeLoggerService.getLogger("MaintenanceRuntime")).warn(
                  "无法取得海报来源，已保留原海报",
                );
              } else {
                for (const member of members) {
                  const target = member.assetLayout.retained.get(currentPoster);
                  if (!target) throw new Error("角标重绘缺少已登记的海报目标");
                  member.assetLayout = {
                    ...member.assetLayout,
                    staged: new Map([...member.assetLayout.staged, [basename(redrawnPoster), target]]),
                  };
                }
                downloadedAssets = {
                  ...downloadedAssets,
                  poster: redrawnPoster,
                  downloaded: [...downloadedAssets.downloaded, redrawnPoster],
                };
              }
            }
          }
          if (this.deps.postProcessAssets && stagingDir) {
            downloadedAssets = await this.deps.postProcessAssets({
              assets: downloadedAssets,
              configuration: config,
              crawlerData: preparedCrawlerData,
              fileInfo: entry.fileInfo,
              localState: entry.nfoLocalState,
              signal,
              signalService: this.deps.signalService,
            });
            if (redrawnPoster && downloadedAssets.posterRecord && entry.nfoLocalState?.posterRecord?.cut) {
              downloadedAssets.posterRecord.cut = entry.nfoLocalState.posterRecord.cut;
            }
          }

          const published = await prepareMovieArtifacts({
            inventory: this.inventory,
            roots: publication.roots,
            members,
            retainedMovieAssets: retainedRegisteredFeatures(members, publication.identity.assets),
            stagingDir,
            downloadedAssets,
            assetDecisions: committed?.assetDecisions,
            refreshExisting: input.refreshOnline ? { nfoPaths: files.flatMap((file) => file.nfoPaths) } : undefined,
            remoteData: input.refreshOnline ? preparedCrawlerData : undefined,
            relocateExistingArtifacts: input.presetId === "local_organize",
            ownedAssetPaths: await Promise.all(
              publication.identity.assets
                .filter((asset) => asset.published && MANAGED_MOVIE_ASSET_KINDS.has(asset.kind))
                .map(async (asset) => {
                  const root = publication.roots.find((root) => root.id === asset.rootId);
                  if (!root) throw new Error(`未找到发布根目录：${asset.rootId}`);
                  return resolveRootRelativePath(root, asset.relativePath);
                }),
            ),
            nfoNaming: config.download.nfoNaming,
            writeNfo: async (assets, writeFile) =>
              preset.output === "none"
                ? (entry.nfoPath ?? files.find((file) => file.nfoPath)?.nfoPath)
                : await writePreparedNfo({
                    assets,
                    config,
                    crawlerData: preparedCrawlerData,
                    enabled: Boolean((preset.dataSource !== "local" || config.download.generateNfo) && sharedPlan.plan),
                    fileInfo: entry.fileInfo,
                    localState: entry.nfoLocalState,
                    buildTags: buildMovieTags,
                    nfoGenerator: this.deps.nfoGenerator,
                    nfoPath: sharedPlan.plan?.nfoPath,
                    sourceVideoPath: entry.fileInfo.filePath,
                    sources: undefined,
                    writeFile,
                  }),
          });
          throwIfAborted(signal);

          if (!published.files.some((candidate) => candidate.fileId === entry.fileId))
            throw new Error("维护发布需要选中的媒体成员");
          if (preset.output === "none" && (published.moves.length || published.artifacts.length))
            throw new Error("导入本地元数据不能修改文件");

          const movieAssets = [...published.movieAssets];
          if (preset.output === "none") {
            // The shared layout keeps one NFO and image set per directory; import must also own every other member's set.
            const registered = new Set(
              movieAssets.flatMap((asset) =>
                asset.type === "local" ? [`${asset.kind}\0${asset.file.rootId}\0${asset.file.relativePath}`] : [],
              ),
            );
            for (const file of files) {
              for (const [kind, paths] of [
                ["nfo", file.nfoPaths],
                ["thumb", [file.assets.thumb]],
                ["poster", [file.assets.poster]],
                ["fanart", [file.assets.fanart]],
                ["trailer", [file.assets.trailer]],
                ["scene", file.assets.sceneImages],
              ] as const) {
                for (const path of paths) {
                  if (!path) continue;
                  const ref = toRootFileRef(path, publication.roots);
                  const key = `${kind}\0${ref.rootId}\0${ref.relativePath}`;
                  if (registered.has(key)) continue;
                  registered.add(key);
                  movieAssets.push({ type: "local", kind, file: ref });
                }
              }
            }
          }
          const movie = toCommittedMovie(
            {
              ...published,
              movieId: publication.identity.movieId,
              movieAssets,
              // Imported NFOs and images become MDCz-owned so later refreshes may rewrite them.
              publishedTargets:
                preset.output === "none"
                  ? movieAssets.flatMap((asset) =>
                      asset.type === "local" && MANAGED_MOVIE_ASSET_KINDS.has(asset.kind) ? [asset.file] : [],
                    )
                  : published.publishedTargets,
            },
            { crawlerData: preparedCrawlerData, sources: undefined },
          );

          const cleanupPaths = [
            ...new Set(published.artifacts.flatMap((artifact) => artifact.removeSourcesAfterCommit ?? [])),
          ];
          const unlock = await acquireOutputDirectories(
            [
              ...published.moves.map((move) => move.targetPath),
              ...published.artifacts.map((artifact) => artifact.targetPath),
              ...cleanupPaths,
            ],
            (directory) => this.inventory.canonicalDirectory(directory),
            preset.output === "move" ? published.metadataDirectories : [],
          );
          try {
            throwIfAborted(signal);
            if (preset.output === "move" && this.target) {
              await assertMovieDirectoryOwnership({
                target: { ...this.target, placement: "move" },
                movieId: movie.id,
                sourcePaths: files.map((file) => file.fileInfo.filePath),
                directories: published.metadataDirectories,
                library: publication.library,
              });
            }
            const actorCopies = published.artifacts.flatMap((artifact) =>
              "sourcePath" in artifact && basename(dirname(artifact.targetPath)) === ".actors" ? [artifact] : [],
            );
            const redrawTargets = published.artifacts.flatMap((artifact) =>
              "sourcePath" in artifact && artifact.sourcePath === redrawnPoster ? [artifact.targetPath] : [],
            );
            const ownershipPaths = [
              ...new Set([
                ...cleanupPaths,
                ...actorCopies.map((artifact) => artifact.targetPath),
                ...redrawTargets,
                ...(input.refreshOnline ? published.artifacts.map((artifact) => artifact.targetPath) : []),
              ]),
            ];
            let preservedSourcePaths: string[] = [];
            if (ownershipPaths.length) {
              const entryPaths = new Map(
                await Promise.all(
                  ownershipPaths.map(async (path) => [path, await this.inventory.entryPath(path)] as const),
                ),
              );
              const snapshot = publication.library.publicationSnapshot({
                paths: [...ownershipPaths, ...entryPaths.values()],
              });
              const shared = new Set(
                await Promise.all(
                  [...snapshot.files, ...snapshot.assets]
                    .filter((row) => row.itemId !== movie.id)
                    .map(async (row) => {
                      const root = publication.roots.find((candidate) => candidate.id === row.rootId);
                      if (!root) throw new Error(`未找到发布根目录：${row.rootId}`);
                      return filesystemPathKey(
                        await this.inventory.entryPath(resolveRootRelativePath(root, row.relativePath)),
                      );
                    }),
                ),
              );
              const isShared = (path: string) => shared.has(filesystemPathKey(entryPaths.get(path) ?? path));
              if (input.refreshOnline || redrawnPoster) {
                const conflict = published.artifacts.find(
                  (artifact) =>
                    isShared(artifact.targetPath) &&
                    (input.refreshOnline || redrawTargets.includes(artifact.targetPath)),
                );
                if (conflict) {
                  throw new PublicationConflictError(
                    entry.fileInfo.filePath,
                    conflict.targetPath,
                    "其他影片仍在使用该资源",
                  );
                }
              }
              for (const copy of actorCopies) {
                if (!isShared(copy.targetPath)) continue;
                const exists = await lstat(copy.targetPath).then(
                  () => true,
                  (error: NodeJS.ErrnoException) => {
                    if (error.code === "ENOENT") return false;
                    throw error;
                  },
                );
                if (exists)
                  throw new PublicationConflictError(copy.sourcePath, copy.targetPath, "其他影片仍在使用此演员照片");
              }
              preservedSourcePaths = cleanupPaths.filter(isShared);
              const preserved = new Set(preservedSourcePaths);
              for (const artifact of published.artifacts) {
                artifact.removeSourcesAfterCommit = artifact.removeSourcesAfterCommit?.filter(
                  (path) => !preserved.has(path),
                );
              }
            }
            const validate = async () => {
              throwIfAborted(signal);
              publication.validate?.(movie);
              await this.inventory.assertUnchanged([
                ...files.flatMap((f) => f.nfoPaths),
                ...(redrawnPoster && currentPoster ? [currentPoster] : []),
              ]);
              throwIfAborted(signal);
            };
            const commit = () => publication.commit(movie);
            if (published.moves.length) {
              await new MoveOutput(undefined, this.deps.logger).install({
                reorganize: true,
                moves: published.moves,
                artifacts: published.artifacts,
                protectedMediaFiles: published.protectedMediaFiles,
                preservedSourcePaths,
                validate,
                commit,
              });
            } else {
              await new WriteOutput(undefined, this.deps.logger).install(published.artifacts, {
                protectedMediaFiles: published.protectedMediaFiles,
                validate,
                commit,
              });
            }
          } finally {
            unlock();
          }

          if (preset.output !== "none") {
            try {
              this.deps.onPublished?.(published.metadataDirectories, config, preparedCrawlerData);
            } catch (error) {
              (this.deps.logger ?? runtimeLoggerService.getLogger("MaintenanceRuntime")).warn(
                `维护已提交，但通知失败：${toErrorMessage(error)}`,
              );
            }
          }
          return {
            status: "success",
            crawlerData: preparedCrawlerData,
            output: published,
            error: null,
          };
        } catch (error) {
          if (isAbortError(error) || error instanceof PublicationConflictError || publication === undefined)
            throw error;
          (this.deps.logger ?? runtimeLoggerService.getLogger("MaintenanceRuntime")).warn(
            `应用维护条目 ${entry.fileInfo.filePath} 失败：${toErrorMessage(error)}`,
          );
          return { status: "failed", error: toErrorMessage(error) };
        } finally {
          if (stagingDir) {
            try {
              await removeStagingDirectory(stagingDir);
            } catch (error) {
              (this.deps.logger ?? runtimeLoggerService.getLogger("MaintenanceRuntime")).warn(
                `移除维护暂存目录 ${stagingDir} 失败：${toErrorMessage(error)}`,
              );
            }
          }
        }
      },
      input.signal,
    );
  }

  private async planPosterRedraw(
    preset: MaintenancePreset,
    config: Configuration,
    entry: LocalScanEntry,
    files: readonly LocalScanEntry[],
    data: CrawlerData | undefined,
    signal?: AbortSignal,
  ): Promise<PosterRedraw | undefined> {
    const path = entry.assets.poster;
    if (
      !this.deps.postProcessAssets ||
      !path ||
      !data ||
      !config.download.downloadPoster ||
      preset.output === "none" ||
      (preset.dataSource === "local" && !config.download.generateNfo)
    )
      return undefined;
    if (files.some((file) => file.assets.poster !== path)) return "kept";
    const { stamp } = resolvePosterBadgeStamp(data, entry.fileInfo, entry.nfoLocalState, config.download);
    return decidePosterRebuild(path, entry.nfoLocalState?.posterRecord, stamp, async () =>
      this.deps.downloadManager?.plainPosterSize({
        data,
        thumbPath: entry.assets.thumb === path ? undefined : entry.assets.thumb,
        signal,
      }),
    );
  }

  private memberIndex(files: readonly LocalScanEntry[], entry: LocalScanEntry): number {
    const index = files.findIndex((file) => file.fileInfo.filePath === entry.fileInfo.filePath);
    if (index < 0) throw new Error(`维护影片中不包含选中的文件：${entry.fileInfo.filePath}`);
    return index;
  }

  private async buildPlans(
    files: readonly LocalScanEntry[],
    config: Configuration,
    preset: MaintenancePreset,
    crawlerData: CrawlerData | undefined,
    signal?: AbortSignal,
  ): Promise<Array<{ plan?: ResolvedPublicationLayout; pathDiff?: PathDiff }>> {
    const labels =
      preset.output === "move" && crawlerData
        ? assignVersionLabels(
            await Promise.all(
              files.map(async (file) => ({
                sourcePath: file.fileInfo.filePath,
                targetVideoPath: this.planMove(file, config, crawlerData).targetVideoPath,
                multipart: Boolean(file.fileInfo.part),
                filenameResolution: file.fileInfo.resolution,
                size: (await this.inventory.stats(file.fileInfo.filePath)).size,
              })),
            ),
          )
        : [];
    return await Promise.all(
      files.map((file, index) => this.buildPlan(file, config, preset, crawlerData, signal, labels[index])),
    );
  }

  // Organizing moves files already in the library, whatever transfer first placed them there.
  private planMove(entry: LocalScanEntry, config: Configuration, crawlerData: CrawlerData, versionLabel?: string) {
    if (!this.target) throw new Error("整理需要指定目标媒体库");
    return this.deps.fileOrganizer.plan(
      entry.fileInfo,
      crawlerData,
      config,
      { ...this.target, placement: "move" },
      entry.nfoLocalState,
      { versionLabel },
    );
  }

  private async buildPlan(
    entry: LocalScanEntry,
    config: Configuration,
    preset: MaintenancePreset,
    crawlerData: CrawlerData | undefined,
    signal?: AbortSignal,
    versionLabel?: string,
  ): Promise<{
    plan?: ResolvedPublicationLayout;
    pathDiff?: PathDiff;
  }> {
    throwIfAborted(signal);

    if (!crawlerData) {
      throw new Error("本地 NFO 不存在或解析失败，无法继续后续步骤");
    }

    if (preset.output !== "move") {
      const layout = this.deps.fileOrganizer.plan(
        entry.fileInfo,
        crawlerData,
        config,
        IN_PLACE_TARGET,
        entry.nfoLocalState,
      );
      const metadataDir = entry.nfoPath ? dirname(entry.nfoPath) : layout.metadataDir;
      return {
        plan: await this.deps.fileOrganizer.resolveOutputPlan(
          {
            outputDir: entry.currentDir,
            metadataDir,
            mode: "preserve",
            targetVideoPath: entry.fileInfo.filePath,
            nfoPath:
              entry.nfoPath && !isMovieNfoBaseName(basename(entry.nfoPath, ".nfo"))
                ? entry.nfoPath
                : join(metadataDir, basename(layout.nfoPath)),
            renameSubtitles: false,
          },
          entry.fileInfo.filePath,
          {
            allowSharedDirectory: true,
            existingMetadataDir: entry.nfoPath ? dirname(entry.nfoPath) : entry.currentDir,
            inventory: this.inventory,
          },
        ),
        pathDiff: undefined,
      };
    }

    const plan = await this.deps.fileOrganizer.resolveOutputPlan(
      this.planMove(entry, config, crawlerData, versionLabel),
      entry.fileInfo.filePath,
      {
        allowSharedDirectory:
          config.naming.assetNamingMode === "followVideo" && config.download.nfoNaming === "filename",
        existingMetadataDir: entry.nfoPath ? dirname(entry.nfoPath) : entry.currentDir,
        inventory: this.inventory,
      },
    );

    return {
      plan,
      pathDiff: diffPaths(entry, plan),
    };
  }

  private partitionDiffs(
    entry: LocalScanEntry,
    preset: MaintenancePreset,
    crawlerData: CrawlerData | undefined,
    imageAlternatives: MaintenanceImageAlternatives,
  ): { fieldDiffs?: FieldDiff[]; unchangedFieldDiffs?: FieldDiff[] } {
    if (preset.dataSource === "local" || !crawlerData) {
      return { fieldDiffs: undefined, unchangedFieldDiffs: undefined };
    }

    const comparisonBase = this.buildDiffBaseline(entry, crawlerData);
    if (!comparisonBase) {
      return { fieldDiffs: undefined, unchangedFieldDiffs: undefined };
    }

    return partitionCrawlerDataWithOptions(comparisonBase, crawlerData, {
      entry,
      imageAlternatives,
      userEdited: editedKeys(entry.nfoLocalState),
    });
  }

  private buildDiffBaseline(entry: LocalScanEntry, crawlerData: CrawlerData | undefined): CrawlerData | undefined {
    if (entry.crawlerData) {
      return {
        ...entry.crawlerData,
        trailer_url:
          entry.crawlerData.trailer_url ||
          (entry.assets.trailer ? entry.assets.trailer.split(/[\\/]/u).pop() : undefined),
      };
    }

    if (!crawlerData) {
      return undefined;
    }

    return {
      title: "",
      number: crawlerData.number || entry.fileInfo.number,
      actors: [],
      genres: [],
      scene_images: [],
      trailer_url: entry.assets.trailer ? entry.assets.trailer.split(/[\\/]/u).pop() : undefined,
      website: crawlerData.website,
    };
  }

  private toRelativePath(root: MediaRoot, filePath: string): string {
    try {
      return toRootRelativePath(root, filePath);
    } catch {
      return filePath;
    }
  }

  private async getPresetConfig(presetId: MaintenancePresetId): Promise<Configuration> {
    const preset = getMaintenancePreset(presetId);
    const baseConfig = await this.getConfiguration();
    return mergeDeep(baseConfig, preset.configOverrides);
  }
}
