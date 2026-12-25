import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { copyFile, lstat, readFile, realpath, rename, unlink } from "node:fs/promises";
import path from "node:path";
import { filesystemPathKey, isPathInside } from "@mdcz/media-store";
import type { EmbyDeletionEventRow, EmbyDeletionLibraryBinding, EmbyDeletionRepository } from "@mdcz/persistence";
import { parseStrmTarget } from "@mdcz/runtime/scrape/utils/strm";
import type { EmbyDeletionConfig, UnboundSource, UnboundTarget } from "@mdcz/shared/embyDeletion";
import {
  type MoviePilotConnection,
  type MoviePilotSettings,
  moviePilotResourceIdentity,
  moviePilotSettingsSchema,
  type StrmCloudBinding,
  type StrmSourceSnapshot,
} from "@mdcz/shared/moviePilot";
import { MoviePilotClient, MoviePilotRateLimitError } from "./moviePilotClient";

export const statIfPresent = (name: string) =>
  lstat(name).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });

const hash = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex");

type StoredMoviePilot = NonNullable<EmbyDeletionConfig["moviePilot"]>;

export const moviePilotConnectionOf = (moviePilot: EmbyDeletionConfig["moviePilot"]): MoviePilotConnection | null =>
  moviePilot
    ? {
        id: moviePilot.id,
        baseUrl: moviePilot.baseUrl,
        storage: moviePilot.storage,
        rootPath: moviePilot.rootPath,
        root: moviePilot.root,
      }
    : null;

export const readStrmBinding = (repository: EmbyDeletionRepository, fileId: string): StrmCloudBinding | undefined => {
  const row = repository.binding(fileId);
  return row ? (JSON.parse(row.snapshotJson) as StrmCloudBinding) : undefined;
};

type SourceIndex = Awaited<ReturnType<MoviePilotClient["index"]>>;
type UnmatchedSource = { version: string; retryAt: number; reason: UnboundSource["reason"] };
const sourceVersion = (
  file: { updatedAt: Date; strmSourceJson: string | null; retainedSourceIdentity: string | null; itemId: string },
  link: string,
  library: EmbyDeletionLibraryBinding,
  connectionId?: string,
) =>
  hash(
    JSON.stringify([
      file.itemId,
      file.updatedAt.getTime(),
      file.strmSourceJson,
      file.retainedSourceIdentity,
      link,
      library,
      connectionId,
    ]),
  );
type BindOptions = { automatic?: boolean; deletedFileId?: string; target?: UnboundTarget };

export class StrmDeletionService {
  private binding = false;
  private lastAttemptAt: number | null = null;
  private error: string | null = null;

  private connectionId?: string;
  private cached?: { index: SourceIndex; expiresAt: number };
  private unmatched = new Map<string, UnmatchedSource>();
  private failures = 0;
  private retryAt = 0;

  constructor(
    private readonly readSettings: () => EmbyDeletionConfig,
    private readonly fetcher?: typeof fetch,
    private readonly now: () => number = Date.now,
  ) {}

  associations(repository: EmbyDeletionRepository) {
    const settings = this.readSettings();
    const connectionId = settings.moviePilot?.id;
    const libraries = settings.libraries.filter((entry) => entry.source);
    const unbound = repository
      .knownFiles(libraries, { connectionId })
      .map(({ file, path: linkPath, libraryId, number }): UnboundSource => {
        const library = libraries.find((entry) => entry.id === libraryId);
        if (!library) throw new Error("媒体库配置已变化");
        const version = sourceVersion(file, linkPath, library, connectionId);
        const previous = this.unmatched.get(file.id);
        const sourcePath = file.strmSourceJson
          ? (JSON.parse(file.strmSourceJson) as StrmSourceSnapshot).sourcePath
          : file.retainedSourceIdentity;
        return {
          fileId: file.id,
          version,
          linkPath,
          sourcePath,
          number,
          reason: !sourcePath ? "noSource" : previous?.version === version ? previous.reason : "unchecked",
        };
      });
    const current = connectionId === this.connectionId;
    return {
      ...repository.associationCounts(connectionId),
      unbound,
      running: current && this.binding,
      paused: current && this.retryAt === Infinity,
      retryAt: current && Number.isFinite(this.retryAt) && this.retryAt > this.now() ? this.retryAt : null,
      lastAttemptAt: current ? this.lastAttemptAt : null,
      error: current ? this.error : null,
    };
  }

  localTarget(repository: EmbyDeletionRepository, target: UnboundTarget) {
    const settings = this.readSettings();
    const libraries = settings.libraries.filter((entry) => entry.source);
    const connectionId = settings.moviePilot?.id;
    const [entry] = repository.knownFiles(libraries, { connectionId, fileId: target.fileId });
    const library = libraries.find((binding) => binding.id === entry?.libraryId);
    if (!entry || !library?.source || target.version !== sourceVersion(entry.file, entry.path, library, connectionId))
      throw new Error("文件已关联或记录已变化，请刷新后重试");
    return { ...entry, library };
  }

  private client(connection: StoredMoviePilot): MoviePilotClient {
    return new MoviePilotClient(connection, connection.token, this.fetcher);
  }

  async configure(current: EmbyDeletionConfig["moviePilot"], input: MoviePilotSettings): Promise<StoredMoviePilot> {
    const settings = moviePilotSettingsSchema.parse(input);
    const token = settings.token ?? current?.token;
    if (!token) throw new Error("请输入 MoviePilot API 令牌");
    const client = new MoviePilotClient(settings, token, this.fetcher);
    await client.test();
    const { root } = await client.resolveRoot();
    return {
      id: randomUUID(),
      baseUrl: settings.baseUrl.replace(/\/+$/u, ""),
      storage: settings.storage,
      rootPath: path.posix.normalize(settings.rootPath).replace(/\/$/u, ""),
      root,
      token,
    };
  }

  async test(): Promise<{ storage: string }> {
    const connection = this.readSettings().moviePilot;
    if (!connection) throw new Error("请先配置 MoviePilot");
    const client = this.client(connection);
    const result = await client.test(connection.root.storage);
    if ((await client.resolveRoot(connection.root.storage)).root.fileid !== connection.root.fileid)
      throw new Error("MoviePilot 根目录身份已变化，请重新连接并绑定");
    return result;
  }

  async bind(
    repository: EmbyDeletionRepository,
    options: BindOptions = {},
  ): Promise<{ verified: number; unverified: number }> {
    const settings = this.readSettings();
    const connection = settings.moviePilot;
    if (!connection) throw new Error("请先配置 MoviePilot");
    if (repository.hasLiveScrapes()) throw new Error("请等待媒体任务结束后再绑定 STRM 来源");
    if (this.binding) {
      if (options.automatic) return { verified: 0, unverified: 0 };
      throw new Error("STRM 来源核验正在进行中");
    }
    if (this.connectionId !== connection.id) {
      this.connectionId = connection.id;
      this.cached = undefined;
      this.unmatched.clear();
      this.error = null;
      this.lastAttemptAt = null;
      this.failures = 0;
      this.retryAt = 0;
    }
    if (options.automatic && this.now() < this.retryAt) return { verified: 0, unverified: 0 };
    const selected = options.target ? this.localTarget(repository, options.target) : undefined;
    this.binding = true;
    try {
      const result = await this.bindFiles(repository, settings, connection, options, selected);
      if (!options.deletedFileId && !options.target) {
        this.error = null;
        this.failures = 0;
        this.retryAt = 0;
      }
      return result;
    } catch (error) {
      this.cached = undefined;
      this.failures++;
      const paused = error instanceof MoviePilotRateLimitError || this.failures >= 3 || this.retryAt === Infinity;
      const minutes = 5 * 2 ** (this.failures - 1);
      this.retryAt = paused ? Infinity : this.now() + minutes * 60_000;
      const hint = paused ? "已暂停自动核验，请排查后手动执行“核验 STRM 来源关联”" : `将在 ${minutes} 分钟后自动重试`;
      this.error = error instanceof Error ? error.message : String(error);
      throw new Error(`${this.error}（${hint}）`, { cause: error });
    } finally {
      this.binding = false;
    }
  }

  private async bindFiles(
    repository: EmbyDeletionRepository,
    settings: EmbyDeletionConfig,
    connection: StoredMoviePilot,
    { automatic, deletedFileId, target }: BindOptions,
    selected?: ReturnType<StrmDeletionService["localTarget"]>,
  ) {
    const libraries = settings.libraries.filter((binding) => binding.source);
    const unmatched = target ? new Map(this.unmatched) : new Map<string, UnmatchedSource>();
    if (this.cached && this.cached.expiresAt <= this.now()) this.cached = undefined;
    let index = automatic ? this.cached?.index : undefined;
    const cachedUntil = automatic ? this.cached?.expiresAt : undefined;
    let verified = 0;
    let unverified = 0;
    if (!libraries.length) return { verified, unverified };
    const entries = selected
      ? [selected]
      : repository.knownFiles(libraries, automatic ? { connectionId: connection.id } : undefined);
    for (const entry of entries) {
      if (deletedFileId && entry.file.id !== deletedFileId) continue;
      const library = settings.libraries.find((binding) => binding.id === entry.libraryId);
      if (!library?.source || path.extname(entry.path).toLowerCase() !== ".strm") continue;
      const existing = automatic || target ? undefined : readStrmBinding(repository, entry.file.id);
      if (existing?.connectionId === connection.id && existing.fileUpdatedAt === entry.file.updatedAt.getTime()) {
        verified++;
        continue;
      }
      const version = sourceVersion(entry.file, entry.path, library, connection.id);
      const previous = this.unmatched.get(entry.file.id);
      if (automatic && previous?.version === version && this.now() < previous.retryAt) {
        unmatched.set(entry.file.id, previous);
        unverified++;
        continue;
      }
      this.lastAttemptAt = this.now();
      const attempt: UnmatchedSource = { version, retryAt: Infinity, reason: "noSource" };
      unmatched.set(entry.file.id, attempt);
      const source = entry.file.strmSourceJson
        ? (JSON.parse(entry.file.strmSourceJson) as StrmSourceSnapshot)
        : entry.file.retainedSourceIdentity
          ? { sourcePath: entry.file.retainedSourceIdentity, sha256: "" }
          : undefined;
      if (
        !source ||
        ![library.source.path, library.source.realPath].some((root) => isPathInside(root, source.sourcePath))
      ) {
        unverified++;
        continue;
      }
      await this.assertMounts(library);
      const [sourceStat, linkStat] = await Promise.all([statIfPresent(source.sourcePath), statIfPresent(entry.path)]);
      if (!sourceStat || (!linkStat && !(deletedFileId && source.sha256))) {
        attempt.reason = sourceStat ? "missingLink" : linkStat ? "missingNormal" : "missingBoth";
        unverified++;
        continue;
      }
      attempt.reason = "changed";
      try {
        if (
          !sourceStat.isFile() ||
          (linkStat && !linkStat.isFile()) ||
          sourceStat.size > 64 * 1024 ||
          (linkStat && linkStat.size > 64 * 1024) ||
          !isPathInside(library.source.realPath, filesystemPathKey(await realpath(source.sourcePath))) ||
          (linkStat && !isPathInside(library.realPath, filesystemPathKey(await realpath(entry.path))))
        ) {
          unverified++;
          continue;
        }
        const sourceContent = await readFile(source.sourcePath);
        const sourceHash = hash(sourceContent);
        if (
          (source.sha256 && source.sha256 !== sourceHash) ||
          (linkStat && hash(await readFile(entry.path)) !== sourceHash)
        ) {
          unverified++;
          continue;
        }
        attempt.reason = "invalid";
        const playback = parseStrmTarget(sourceContent.toString("utf8"));
        const url = playback && URL.canParse(playback) ? new URL(playback) : undefined;
        const expected = new URL("api/v1/plugin/P115StrmHelper/redirect_url", `${connection.baseUrl}/`);
        const pickcodes = url?.searchParams.getAll("pickcode");
        if (
          !url ||
          url.origin !== expected.origin ||
          url.pathname !== expected.pathname ||
          url.username ||
          url.password ||
          pickcodes?.length !== 1 ||
          !pickcodes[0]
        ) {
          unverified++;
          continue;
        }
        if (!index) {
          attempt.reason = "failed";
          this.unmatched.set(entry.file.id, { ...attempt, retryAt: 0 });
          index = await this.client(connection).index(connection);
          this.cached = { index, expiresAt: this.now() + 15 * 60_000 };
        }
        const candidates = index.get(pickcodes[0]) ?? [];
        // A new file may have arrived after the cached scan. Check once against a fresh index after expiry.
        if (cachedUntil && !candidates.length) attempt.retryAt = cachedUntil;
        attempt.reason = candidates.length ? "ambiguous" : "notFound";
        if (candidates.length !== 1 || candidates[0].target.size == null) {
          unverified++;
          continue;
        }
        if (target) this.localTarget(repository, target);
        const current = repository.findFile(entry.path);
        if (
          !current ||
          current.id !== entry.file.id ||
          current.updatedAt.getTime() !== entry.file.updatedAt.getTime() ||
          this.readSettings().moviePilot?.id !== connection.id
        )
          throw new Error("绑定期间 STRM 配置或文件记录已变化");
        const binding: StrmCloudBinding = {
          connectionId: connection.id,
          fileUpdatedAt: current.updatedAt.getTime(),
          source: {
            sourcePath: source.sourcePath,
            sha256: sourceHash,
            resourceIdentity: moviePilotResourceIdentity(playback ?? ""),
          },
          ...candidates[0],
        };
        repository.bind({
          fileId: current.id,
          libraryId: library.id,
          linkPath: entry.path,
          sourcePath: source.sourcePath,
          snapshotJson: JSON.stringify(binding),
          blocked: false,
        });
        unmatched.delete(entry.file.id);
        verified++;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
          unverified++;
          continue;
        }
        throw error;
      }
    }
    if (!deletedFileId) this.unmatched = unmatched;
    return { verified, unverified };
  }

  async assertMounts(binding: EmbyDeletionLibraryBinding): Promise<void> {
    for (const root of [
      { path: binding.outputPath, realPath: binding.realPath, marker: binding.marker },
      ...(binding.source ? [binding.source] : []),
    ]) {
      if (
        filesystemPathKey(await realpath(root.path)) !== root.realPath ||
        (await readFile(path.join(root.path, ".mdcz-library-id"), "utf8")) !== root.marker
      )
        throw new Error("无法核验 STRM 挂载身份");
    }
  }

  async process(input: {
    repository: EmbyDeletionRepository;
    event: EmbyDeletionEventRow;
    library: EmbyDeletionLibraryBinding;
    now: () => number;
    active: () => boolean;
  }): Promise<boolean> {
    const { repository, event, library, now, active } = input;
    const snapshot = event.snapshotJson ? (JSON.parse(event.snapshotJson) as StrmCloudBinding) : undefined;
    const connection = this.readSettings().moviePilot;
    if (
      !snapshot ||
      !connection ||
      snapshot.connectionId !== connection.id ||
      !library.source ||
      !event.fileId ||
      ![library.source.path, library.source.realPath].some((root) => isPathInside(root, snapshot.source.sourcePath))
    )
      throw new Error("STRM 来源绑定不可用或已变化");
    await this.assertMounts(library);
    if (!active()) return false;
    if (event.step !== "validating" && this.readSettings().mode !== "delete") return false;
    if (
      repository.otherReference(
        event.fileId,
        snapshot.connectionId,
        snapshot.target.fileid,
        snapshot.source.resourceIdentity,
      )
    ) {
      if (event.cloudDeletedAt !== null || event.step !== "validating")
        throw new Error("云端删除期间出现新引用，需要检查");
      if (this.readSettings().mode === "observe") {
        repository.finish(event.id, "ignored", "would_keep_shared_resource", now());
        return false;
      }
      return true;
    }
    const sources = new Map<string, { library: EmbyDeletionLibraryBinding; snapshot: StrmCloudBinding }>();
    const relatedBindings = repository.relatedBindings(snapshot.connectionId, snapshot.target.fileid);
    for (const row of relatedBindings) {
      const related = { libraryId: row.libraryId, snapshot: JSON.parse(row.snapshotJson) as StrmCloudBinding };
      const allowed = this.readSettings().libraries.find(
        (entry) =>
          entry.id === related.libraryId &&
          entry.source &&
          [entry.source.path, entry.source.realPath].some((root) =>
            isPathInside(root, related.snapshot.source.sourcePath),
          ),
      );
      if (!allowed) throw new Error("要保留的 STRM 来源不在当前允许的媒体库内");
      const previous = sources.get(related.snapshot.source.sourcePath);
      if (previous && previous.snapshot.source.sha256 !== related.snapshot.source.sha256)
        throw new Error("STRM 来源身份冲突，需要检查");
      sources.set(related.snapshot.source.sourcePath, { library: allowed, snapshot: related.snapshot });
    }
    if (!sources.size) throw new Error("没有剩余的已记录 STRM 来源");
    const writable = () => active() && this.readSettings().mode === "delete";
    const client = this.client(connection);
    let step = event.step;
    if (step === "validating" || step === "deleting_cloud") {
      const target = await client.verify(connection, snapshot);
      if (!target) throw new Error("云端文件已不存在，但没有已保存的删除确认记录，需要检查");
      for (const source of sources.values()) await this.assertSource(source.library, source.snapshot, false);
      try {
        await lstat(event.path ?? "");
        throw new Error("Link STRM 再次出现，删除操作需要检查");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
      if (!active()) return false;
      if (this.readSettings().mode === "observe") {
        repository.finish(event.id, "ignored", "would_delete_strm_resource", now());
        return false;
      }
      repository.suppress(relatedBindings.map((row) => row.fileId));
      repository.update(event.id, { step: "deleting_cloud", result: "deleting_cloud" });
      if (!active()) return false;
      await client.deleteFile(target);
      repository.update(event.id, { step: "cleaning_source", cloudDeletedAt: now(), result: "cleaning_source" });
      step = "cleaning_source";
    }
    if (step === "cleaning_source") {
      if (!active() || this.readSettings().mode !== "delete") return false;
      for (const source of sources.values())
        await this.removeSource(event.id, source.library, source.snapshot, writable);
      if (!active() || this.readSettings().mode !== "delete") return false;
      repository.update(event.id, { step: "cleaning_records", result: "cleaning_records" });
      step = "cleaning_records";
    }
    if (step === "cleaning_records") {
      return writable();
    }
    throw new Error("不支持此 STRM 删除步骤");
  }

  async removeSource(
    eventId: string,
    library: EmbyDeletionLibraryBinding,
    snapshot: StrmCloudBinding,
    active: () => boolean,
  ): Promise<void> {
    await this.assertMounts(library);
    const sourcePath = snapshot.source.sourcePath;
    const parked = path.join(path.dirname(sourcePath), `.mdcz-delete-${hash(JSON.stringify([eventId, sourcePath]))}`);
    if (!library.source) throw new Error("STRM 来源目录身份已变化");
    const directory = await realpath(path.dirname(sourcePath)).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    if (!directory) {
      if (!(await this.assertSource(library, snapshot, true))) return;
      throw new Error("STRM 来源目录身份已变化");
    }
    if (!isPathInside(library.source.realPath, filesystemPathKey(directory)))
      throw new Error("STRM 来源目录身份已变化");
    let parkedExists = false;
    try {
      await lstat(parked);
      parkedExists = true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    if (!parkedExists) {
      if (!(await this.assertSource(library, snapshot, true))) return;
      if (!active()) return;
      await rename(sourcePath, parked);
    }
    const stat = await lstat(parked);
    if (!stat.isFile() || stat.size > 64 * 1024 || hash(await readFile(parked)) !== snapshot.source.sha256) {
      if (stat.isFile()) {
        try {
          await copyFile(parked, sourcePath, constants.COPYFILE_EXCL);
          await unlink(parked);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        }
      }
      throw new Error("清理期间 STRM 已变化，已保留替换文件供人工检查");
    }
    // Parking first makes a generator's same-path replacement independent of the file being removed.
    if (!active()) return;
    await unlink(parked);
  }

  async assertSource(
    library: EmbyDeletionLibraryBinding,
    snapshot: StrmCloudBinding,
    allowMissing: boolean,
  ): Promise<boolean> {
    if (!library.source) throw new Error("尚未配置 STRM 来源根目录");
    await this.assertMounts(library);
    try {
      const stat = await lstat(snapshot.source.sourcePath);
      if (
        !stat.isFile() ||
        stat.size > 64 * 1024 ||
        !isPathInside(library.source.realPath, filesystemPathKey(await realpath(snapshot.source.sourcePath))) ||
        hash(await readFile(snapshot.source.sourcePath)) !== snapshot.source.sha256
      )
        throw new Error("STRM 来源已被替换，需要人工检查");
      return true;
    } catch (error) {
      if (allowMissing && (error as NodeJS.ErrnoException).code === "ENOENT") {
        let directory = path.dirname(snapshot.source.sourcePath);
        while (true) {
          try {
            if (!isPathInside(library.source.realPath, filesystemPathKey(await realpath(directory))))
              throw new Error("STRM 来源目录身份已变化");
            return false;
          } catch (cause) {
            if ((cause as NodeJS.ErrnoException).code !== "ENOENT") throw cause;
            const parent = path.dirname(directory);
            if (parent === directory) throw cause;
            directory = parent;
          }
        }
      }
      throw error;
    }
  }
}
