import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { link, lstat, readFile, realpath, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { filesystemPathKey, isPathInside } from "@mdcz/media-store";
import { type EmbyDeletionEventRow, type EmbyDeletionLibraryBinding, EmbyDeletionRepository } from "@mdcz/persistence";
import { type MediaLibraryService, MediaPathBusyError, mediaPathOwnership } from "@mdcz/runtime/library";
import { movieTaskKey, tryAcquireMediaTask } from "@mdcz/runtime/publication/mediaTasks";
import type { Configuration, DeepPartial } from "@mdcz/shared/config";
import {
  type EmbyDeletionConfig,
  type EmbyDeletionNotification,
  type EmbyDeletionSettings,
  type EmbyDeletionStatus,
  embyDeletionConfigSchema,
  embyDeletionNotificationSchema,
  embyDeletionSettingsSchema,
  type UnboundTarget,
} from "@mdcz/shared/embyDeletion";
import {
  type MoviePilotSettings,
  moviePilotResourceIdentity,
  type StrmCloudBinding,
  type StrmSourceSnapshot,
} from "@mdcz/shared/moviePilot";
import type { TaskEventBus } from "../taskEvents";
import { AuthenticationError } from "./authService";
import type { MaintenanceService } from "./maintenanceService";
import type { ServerPersistenceService } from "./persistenceService";
import type { RuntimeLogService } from "./runtimeLogService";
import { moviePilotConnectionOf, readStrmBinding, StrmDeletionService, statIfPresent } from "./strmDeletionService";

const MARKER_NAME = ".mdcz-library-id";
const CONFIRMATION_MS = 5_000;
const LINK_WAIT_MS = 60_000;
const CONCURRENCY = 3;
const hash = (value: string) => createHash("sha256").update(value).digest("hex");

interface Dependencies {
  persistence: Pick<ServerPersistenceService, "getState">;
  libraries: Pick<MediaLibraryService, "list">;
  maintenance: Pick<MaintenanceService, "isBusy">;
  taskEvents: TaskEventBus;
  invalidateAvailability: () => void;
  logger: ReturnType<RuntimeLogService["getLogger"]>;
  now?: () => number;
  config: {
    get(): Promise<Configuration>;
    update(patch: DeepPartial<Configuration>): Promise<Configuration>;
  };
  moviePilotFetch?: typeof fetch;
}

export class EmbyDeletionService {
  private timer?: ReturnType<typeof setTimeout>;
  private readonly polls = new Set<Promise<void>>();
  private dispatching = false;
  private closed = false;
  readonly processing = new Map<string, Promise<void>>();
  private nextBindingCheckAt = 0;
  private stored: EmbyDeletionConfig = embyDeletionConfigSchema.parse({});
  private readonly now: () => number;
  private readonly strm: StrmDeletionService;

  constructor(private readonly deps: Dependencies) {
    this.now = deps.now ?? Date.now;
    this.strm = new StrmDeletionService(() => this.stored, deps.moviePilotFetch, this.now);
  }

  private async load(): Promise<EmbyDeletionConfig> {
    this.stored = (await this.deps.config.get()).embyDeletion;
    return this.stored;
  }

  private async commit(next: EmbyDeletionConfig): Promise<EmbyDeletionConfig> {
    this.stored = (await this.deps.config.update({ embyDeletion: next })).embyDeletion;
    return this.stored;
  }

  private async repository(): Promise<EmbyDeletionRepository> {
    return new EmbyDeletionRepository((await this.deps.persistence.getState()).database);
  }

  async status(): Promise<EmbyDeletionStatus> {
    const repository = await this.repository();
    const settings = await this.load();
    const activity = repository.status();
    return {
      moviePilot: moviePilotConnectionOf(settings.moviePilot),
      associations: this.strm.associations(repository),
      settings: {
        mode: settings.mode,
        serverId: settings.serverId,
        libraryIds: settings.libraries.map((library) => library.id),
      },
      configured: Boolean(settings.secretHash),
      libraries: (await this.deps.libraries.list())
        .filter((library) => library.placement === "move" || library.placement === "copy")
        .map(({ id, name, outputPath }) => ({ id, name, outputPath })),
      counts: activity.counts,
    };
  }

  async configure(input: EmbyDeletionSettings): Promise<EmbyDeletionStatus> {
    const parsed = embyDeletionSettingsSchema.parse(input);
    const repository = await this.repository();
    const previous = await this.load();
    if (parsed.mode === "off" && previous.mode !== "off") {
      await this.commit({ ...previous, mode: "off", serverId: parsed.serverId });
      repository.ignorePendingLibraryDeletions();
      const selected = new Set(parsed.libraryIds);
      if (
        selected.size === previous.libraries.length &&
        previous.libraries.every((binding) => selected.has(binding.id))
      )
        return await this.status();
    }
    if (parsed.mode !== "off" && !previous.secretHash) throw new Error("请先生成 Emby Webhook 地址，再开启删除同步");
    const libraries = await this.deps.libraries.list();
    const bindings: EmbyDeletionLibraryBinding[] = [];
    for (const id of new Set(parsed.libraryIds)) {
      const library = libraries.find(
        (library) => library.id === id && (library.placement === "move" || library.placement === "copy"),
      );
      if (!library) throw new Error(`未找到移动或复制类型的媒体库：${id}`);
      if (library.placement === "copy" && !previous.moviePilot)
        throw new Error("选择复制 STRM 媒体库前，请先配置 MoviePilot");
      const outputPath = filesystemPathKey(library.outputPath);
      const resolved = filesystemPathKey(await realpath(outputPath));
      const markerPath = path.join(outputPath, MARKER_NAME);
      let marker: string;
      try {
        marker = await readFile(markerPath, "utf8");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        if (previous.libraries.some((binding) => binding.id === id && binding.outputPath === outputPath))
          throw new Error(`缺少媒体库身份标记：${outputPath}`);
        marker = `mdcz:${randomUUID()}`;
        await writeFile(markerPath, marker, { encoding: "utf8", flag: "wx", mode: 0o600 });
      }
      if (!/^mdcz:[\da-f-]{36}$/u.test(marker)) throw new Error(`媒体库身份标记不匹配：${outputPath}`);
      const old = previous.libraries.find((binding) => binding.id === id && binding.outputPath === outputPath);
      if (old && (old.realPath !== resolved || old.marker !== marker))
        throw new Error(`媒体库挂载身份已变化：${outputPath}`);
      const binding: EmbyDeletionLibraryBinding = { id, outputPath, realPath: resolved, marker };
      if (library.placement === "copy") {
        const sourcePath = filesystemPathKey(library.sourcePath);
        const sourceRealPath = filesystemPathKey(await realpath(sourcePath));
        const sourceMarkerPath = path.join(sourcePath, MARKER_NAME);
        let sourceMarker: string;
        try {
          sourceMarker = await readFile(sourceMarkerPath, "utf8");
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
          if (old?.source) throw new Error("缺少 STRM 来源身份标记");
          sourceMarker = `mdcz:${randomUUID()}`;
          await writeFile(sourceMarkerPath, sourceMarker, { encoding: "utf8", flag: "wx", mode: 0o600 });
        }
        if (
          !/^mdcz:[\da-f-]{36}$/u.test(sourceMarker) ||
          (old?.source &&
            (old.source.path !== sourcePath ||
              old.source.realPath !== sourceRealPath ||
              old.source.marker !== sourceMarker))
        )
          throw new Error("STRM 来源挂载身份已变化");
        binding.source = { path: sourcePath, realPath: sourceRealPath, marker: sourceMarker };
      }
      bindings.push(binding);
    }
    await this.commit({ ...previous, mode: parsed.mode, serverId: parsed.serverId, libraries: bindings });
    repository.ignorePendingLibraryDeletions();
    return await this.status();
  }

  async configureMoviePilot(input: MoviePilotSettings): Promise<EmbyDeletionStatus> {
    const repository = await this.repository();
    const current = await this.load();
    if (repository.hasCloudWork()) throw new Error("请先处理未完成的 STRM 删除任务，再更改 MoviePilot");
    const moviePilot = await this.strm.configure(current.moviePilot, input);
    await this.commit({ ...this.stored, moviePilot });
    repository.clearUnblockedBindings();
    return await this.status();
  }

  async testMoviePilot(): Promise<{ storage: string }> {
    await this.load();
    return await this.strm.test();
  }

  async bindSources(): Promise<{ verified: number; unverified: number }> {
    if (this.deps.maintenance.isBusy) throw new Error("请等待维护任务结束后再绑定 STRM 来源");
    await this.load();
    return await this.strm.bind(await this.repository());
  }

  async recheckSource(target: UnboundTarget) {
    if (this.deps.maintenance.isBusy) throw new Error("请等待维护任务结束后再核验");
    await this.load();
    return this.strm.bind(await this.repository(), { target });
  }

  async deleteLocalSource(target: UnboundTarget) {
    const repository = await this.repository();
    await this.load();
    const { file, path: linkPath, library } = this.strm.localTarget(repository, target);
    const source = file.strmSourceJson ? (JSON.parse(file.strmSourceJson) as StrmSourceSnapshot) : undefined;
    if (
      !source?.sha256 ||
      !library.source ||
      !path.isAbsolute(source.sourcePath) ||
      path.extname(source.sourcePath).toLowerCase() !== ".strm" ||
      ![library.source.path, library.source.realPath].some((root) => isPathInside(root, source.sourcePath)) ||
      (file.retainedSourceIdentity && file.retainedSourceIdentity !== source.sourcePath) ||
      source.sourcePath === linkPath
    )
      throw new Error("无法核验 Normal 来源快照或路径，已停止删除");
    const check = () => {
      if (this.closed || this.deps.maintenance.isBusy || repository.hasLiveScrapes())
        throw new Error("请等待媒体或维护任务结束");
      this.strm.localTarget(repository, target);
      repository.assertLocalRemoval(file, source.sourcePath);
    };
    const releaseTask = tryAcquireMediaTask([movieTaskKey(file.itemId), `file:${file.id}`], "删除本地 STRM");
    if (!releaseTask) throw new Error("此影片正在处理中");
    let release: (() => void) | undefined;
    const parked: { original: string; temp: string }[] = [];
    try {
      release = mediaPathOwnership.acquireAll([linkPath, source.sourcePath]);
      check();
      const current = (await this.deps.libraries.list()).find((row) => row.id === library.id);
      if (
        current?.placement !== "copy" ||
        filesystemPathKey(current.sourcePath) !== library.source.path ||
        filesystemPathKey(current.outputPath) !== library.outputPath
      )
        throw new Error("复制媒体库配置已变化，请重新保存联动设置");
      await this.strm.assertMounts(library);
      const targets = [
        [linkPath, library.realPath],
        [source.sourcePath, library.source.realPath],
      ] as const;
      // Only a missing entry under a verified mount is safe to skip. A broken parent symlink is not.
      const inspect = async (name: string, root: string) => {
        let current = name;
        while (true) {
          const stat = await statIfPresent(current);
          if (stat) {
            if (current === name) return stat;
            if (!isPathInside(root, filesystemPathKey(await realpath(current))))
              throw new Error("STRM 目录已超出媒体库范围");
            return null;
          }
          const parent = path.dirname(current);
          if (parent === current) throw new Error("无法核验 STRM 目录");
          current = parent;
        }
      };
      const validate = async (name: string, root: string, stat: import("node:fs").Stats) => {
        if (
          !stat.isFile() ||
          stat.size > 64 * 1024 ||
          !isPathInside(root, filesystemPathKey(await realpath(name))) ||
          createHash("sha256")
            .update(await readFile(name))
            .digest("hex") !== source.sha256
        )
          throw new Error(`本地 STRM 已变化，已停止删除：${name}`);
      };
      const present = [];
      for (const [name, root] of targets) {
        const stat = await inspect(name, root);
        if (!stat) continue;
        await validate(name, root, stat);
        present.push([name, root] as const);
      }
      // Stage both files on their own mounts so a failed check or transaction can restore the originals.
      try {
        for (const [original, root] of present) {
          const temp = path.join(path.dirname(original), `.mdcz-delete-${randomUUID()}`);
          await rename(original, temp);
          parked.push({ original, temp });
          await validate(temp, root, await lstat(temp));
        }
        await this.strm.assertMounts(library);
        for (const [original, root] of targets) {
          if (await inspect(original, root)) throw new Error(`原路径出现新文件：${original}`);
        }
        check();
        repository.removeLocalRecords(file);
      } catch (cause) {
        const restored = await Promise.allSettled(
          parked.map(async ({ original, temp }) => {
            await link(temp, original);
            await unlink(temp);
          }),
        );
        const remaining = parked.filter((_, index) => restored[index].status === "rejected");
        if (remaining.length)
          throw new Error(`无法自动还原，请检查暂存文件：${remaining.map((item) => item.temp).join("、")}`, { cause });
        throw cause;
      }
      this.deps.invalidateAvailability();
      this.deps.taskEvents.invalidate("library", "pending");
      const cleaned = await Promise.allSettled(parked.map((item) => unlink(item.temp)));
      const left = parked.filter((_, index) => cleaned[index].status === "rejected");
      if (left.length) throw new Error(`记录已移除，暂存文件清理失败：${left.map((item) => item.temp).join("、")}`);
      return { success: true as const };
    } finally {
      release?.();
      releaseTask();
    }
  }

  async retry(id: string): Promise<{ success: true }> {
    if (this.processing.has(id)) throw new Error("删除任务正在运行");
    const repository = await this.repository();
    const event = repository.event(id);
    if (event?.eventType === "deep.delete" && (!event.snapshotJson || event.result === "cloud_binding_unverified")) {
      await this.load();
      if (!event.fileId || this.deps.maintenance.isBusy) throw new Error("请等待媒体任务结束后再核验此删除来源");
      const file = event.path ? repository.findFile(event.path) : undefined;
      if (!file || file.id !== event.fileId || file.updatedAt.getTime() !== event.fileUpdatedAt)
        throw new Error("此影片的文件记录已变化，请检查删除请求");
      if (
        event.eventAt === null ||
        event.eventAt > this.now() + 60_000 ||
        event.eventAt < file.updatedAt.getTime() - 60_000
      )
        throw new Error("无法核验此影片的删除通知日期");
      const result = await this.strm.bind(repository, { deletedFileId: file.id });
      const binding = readStrmBinding(repository, file.id);
      if (!result.verified || !binding) throw new Error("无法核验此影片的 Normal 来源");
      repository.update(id, { snapshotJson: JSON.stringify(binding) });
    }
    repository.retry(id);
    this.deps.taskEvents.invalidate("pending");
    return { success: true };
  }

  async rotateSecret(): Promise<{ token: string }> {
    const token = randomBytes(32).toString("base64url");
    const current = await this.load();
    await this.commit({ ...current, secretHash: hash(token) });
    return { token };
  }

  async assertToken(token: string): Promise<void> {
    const expected = (await this.load()).secretHash;
    const actual = hash(token);
    if (!expected || expected.length !== actual.length || !timingSafeEqual(Buffer.from(actual), Buffer.from(expected)))
      throw new AuthenticationError("Emby Webhook 凭证无效");
  }

  private logEvent(event: EmbyDeletionEventRow): void {
    this.deps.taskEvents.invalidate("pending");
    const snapshot = event.snapshotJson ? (JSON.parse(event.snapshotJson) as StrmCloudBinding) : null;
    const details = {
      id: event.id,
      event: event.eventType,
      serverId: event.serverId,
      path: event.path,
      status: event.status,
      step: event.step,
      result: event.result,
      ...(snapshot
        ? {
            sourcePath: snapshot.source.sourcePath,
            cloudPath: snapshot.target.path,
            cloudFileId: snapshot.target.fileid,
          }
        : {}),
    };
    const message = `Emby 删除：${JSON.stringify(details)}`;
    if (event.status === "needs_review") this.deps.logger.warn(message);
    else this.deps.logger.info(message);
  }

  async accept(payload: unknown, receipt?: { id: string; receivedAt: number }) {
    const notification = embyDeletionNotificationSchema.parse(payload);
    const repository = await this.repository();
    const previousReceipt = receipt && repository.receipt(receipt.id);
    if (previousReceipt) return { ...previousReceipt, duplicate: true };
    const settings = await this.load();
    const now = this.now();
    const rawPath = notification.Item?.Path;
    const normalized =
      rawPath && path.isAbsolute(rawPath) && !rawPath.includes("\0") && !rawPath.split(/[\\/]/u).includes("..")
        ? filesystemPathKey(rawPath)
        : null;
    const binding = normalized
      ? settings.libraries
          .filter((binding) => normalized !== binding.outputPath && isPathInside(binding.outputPath, normalized))
          .sort((a, b) => b.outputPath.length - a.outputPath.length)[0]
      : undefined;
    const file = normalized && binding ? repository.findFile(normalized) : undefined;
    const cloudBinding = file && binding?.source ? readStrmBinding(repository, file.id) : undefined;
    const supported = notification.Event === "deep.delete" || notification.Event === "library.deleted";
    const deep = Boolean(binding?.source) && supported;
    const mountPaths = notification.Description?.match(/(?:^|\r?\n)Mount Paths\s*:\s*([\s\S]*)/iu)?.[1]
      .split(/\r?\n/u)
      .map((line) => line.trim())
      .filter(Boolean);
    let reason: string | null = null;
    if (settings.mode === "off") reason = "sync_disabled";
    else if (notification.Server.Id !== settings.serverId) reason = "server_not_allowed";
    else if (!supported) reason = "event_not_supported";
    else if (notification.Item?.Type !== "Movie" || notification.Item.IsFolder) reason = "item_not_a_movie_file";
    else if (!notification.Date) reason = "event_date_missing";
    else if (!binding) reason = "path_not_allowed";
    else if (!file) reason = "file_not_registered";
    else if (notification.Event === "deep.delete" && !binding.source) reason = "deep_delete_requires_copy_strm";
    else if (
      deep &&
      (!cloudBinding?.source.resourceIdentity ||
        cloudBinding.fileUpdatedAt !== file.updatedAt.getTime() ||
        cloudBinding.connectionId !== settings.moviePilot?.id)
    )
      reason = "cloud_binding_unverified";
    else if (
      deep &&
      mountPaths &&
      (!mountPaths.length ||
        mountPaths.some(
          (entry) =>
            moviePilotResourceIdentity(entry) !== cloudBinding?.source.resourceIdentity &&
            entry !== cloudBinding?.source.sourcePath,
        ))
    )
      reason = "mount_paths_mismatch";
    else if (Date.parse(notification.Date) > now + 60_000) reason = "event_date_in_future";
    else if (Date.parse(notification.Date) < file.updatedAt.getTime() - 60_000) reason = "event_predates_file_record";
    if (deep && reason === "file_not_registered" && notification.Date && normalized) {
      const previous = repository.findDeepDeletion(notification.Server.Id, normalized);
      const eventAt = Date.parse(notification.Date);
      if (
        previous?.status === "completed" &&
        previous.completedAt !== null &&
        eventAt <= now + 60_000 &&
        eventAt <= previous.completedAt + 60_000 &&
        eventAt >= (previous.fileUpdatedAt ?? now) - 60_000
      ) {
        if (receipt)
          repository.rememberReceipt(receipt.id, { id: previous.id, status: previous.status }, receipt.receivedAt);
        return { id: previous.id, status: previous.status, duplicate: true };
      }
    }
    const dedupKey = hash(
      JSON.stringify([
        notification.Server.Id,
        deep ? "deep.delete" : notification.Event,
        deep && file ? file.id : notification.Item?.Id,
        deep && file ? file.updatedAt.getTime() : (notification.Date ?? null),
        normalized ?? rawPath ?? null,
        reason === "cloud_binding_unverified" ? null : reason,
      ]),
    );
    const { event, duplicate } = repository.enqueue(
      {
        dedupKey,
        serverId: notification.Server.Id,
        itemId: notification.Item?.Id ?? "",
        eventAt: notification.Date ? Date.parse(notification.Date) : null,
        receivedAt: receipt?.receivedAt ?? now,
        path: normalized,
        libraryId: binding?.id,
        outputPath: binding?.outputPath,
        fileId: file?.id,
        movieId: file?.itemId,
        fileUpdatedAt: file?.updatedAt.getTime(),
        status: reason === "cloud_binding_unverified" ? "needs_review" : reason ? "ignored" : "pending",
        nextAttemptAt: now + CONFIRMATION_MS,
        result: reason,
        completedAt: reason ? now : null,
        eventType: deep ? "deep.delete" : notification.Event,
        snapshotJson: deep && cloudBinding ? JSON.stringify(cloudBinding) : null,
      },
      receipt?.id,
    );
    if (!duplicate) this.logEvent(event);
    return { id: event.id, status: event.status, duplicate };
  }

  async reconcile(): Promise<{ queued: number }> {
    const repository = await this.repository();
    const settings = await this.load();
    if (settings.mode === "off") throw new Error("请先启用观察模式或删除同步");
    const eventDate = new Date(this.now()).toISOString();
    let queued = 0;
    for (const { file, path: filePath } of repository.knownFiles(
      settings.libraries.filter((binding) => !binding.source),
    )) {
      const result = await this.accept({
        Event: "library.deleted",
        Date: eventDate,
        Server: { Id: settings.serverId },
        Item: { Id: `reconcile:${file.id}`, Type: "Movie", Path: filePath },
      } satisfies EmbyDeletionNotification);
      if (!result.duplicate && result.status === "pending") queued++;
    }
    return { queued };
  }

  start(): void {
    const tick = () => {
      if (this.closed) return;
      const poll = this.runDue().catch((error: unknown) => this.deps.logger.error(`Emby 删除任务执行失败：${error}`));
      this.polls.add(poll);
      void poll.finally(() => this.polls.delete(poll));
      this.timer = setTimeout(tick, 2_000);
      this.timer.unref();
    };
    this.timer = setTimeout(tick, 2_000);
    this.timer.unref();
  }

  async close(): Promise<void> {
    this.closed = true;
    clearTimeout(this.timer);
    await Promise.all([...this.polls, ...this.processing.values()]);
  }

  async runDue(): Promise<void> {
    if (this.closed || this.dispatching) return;
    this.dispatching = true;
    const launched: Promise<void>[] = [];
    try {
      const repository = await this.repository();
      const settings = await this.load();
      if (settings.mode === "off" || this.closed) return;
      repository.pruneCompleted(this.now());
      if (
        !this.processing.size &&
        settings.moviePilot &&
        !repository.hasCloudWork() &&
        !repository.hasLiveScrapes() &&
        !this.deps.maintenance.isBusy &&
        this.now() >= this.nextBindingCheckAt
      ) {
        this.nextBindingCheckAt = this.now() + 30_000;
        try {
          await this.strm.bind(repository, { automatic: true });
        } catch (error) {
          this.deps.logger.warn(`STRM 关联核验失败：${error instanceof Error ? error.message : String(error)}`);
        }
      }
      for (const event of repository.due(this.now())) {
        if (this.closed || this.processing.size >= CONCURRENCY) break;
        if (this.processing.has(event.id)) continue;
        if (repository.hasLiveScrapes() || this.deps.maintenance.isBusy) {
          repository.update(event.id, {
            nextAttemptAt: this.now() + CONFIRMATION_MS,
            result: "waiting_for_media_tasks",
          });
          continue;
        }
        const snapshot = event.snapshotJson ? (JSON.parse(event.snapshotJson) as StrmCloudBinding) : undefined;
        const file = event.path ? repository.findFile(event.path) : undefined;
        const releaseTask = tryAcquireMediaTask(
          file ? [movieTaskKey(file.itemId), `file:${file.id}`] : [],
          "删除当前影片",
        );
        if (!releaseTask) {
          repository.update(event.id, { nextAttemptAt: this.now() + CONFIRMATION_MS, result: "waiting_for_resource" });
          continue;
        }
        let release: () => void;
        try {
          release = mediaPathOwnership.acquireAll([
            event.path ?? "",
            ...(snapshot
              ? [
                  snapshot.source.sourcePath,
                  `moviepilot:${snapshot.connectionId}:${snapshot.target.fileid}`,
                  `strm:${snapshot.source.resourceIdentity}`,
                  ...repository
                    .relatedBindings(snapshot.connectionId, snapshot.target.fileid)
                    .map((row) => row.sourcePath),
                ]
              : []),
          ]);
        } catch (error) {
          releaseTask();
          if (!(error instanceof MediaPathBusyError)) throw error;
          repository.update(event.id, { nextAttemptAt: this.now() + CONFIRMATION_MS, result: "waiting_for_resource" });
          continue;
        }
        const task = this.process(repository, event)
          .then(() => {
            const updated = repository.event(event.id);
            if (
              updated &&
              (updated.status !== event.status || updated.step !== event.step || updated.result !== event.result)
            )
              this.logEvent(updated);
          })
          .catch((error: unknown) => {
            const attempts = event.attempts + 1;
            const message = error instanceof Error ? error.message : String(error);
            if (attempts >= 8)
              repository.update(event.id, {
                status: "needs_review",
                attempts,
                result: message,
                completedAt: this.now(),
              });
            else
              repository.update(event.id, {
                attempts,
                nextAttemptAt: this.now() + Math.min(300_000, CONFIRMATION_MS * 2 ** attempts),
                result: message,
              });
            this.deps.logger.warn(`Emby 删除 ${event.id}：${message}`);
            this.deps.taskEvents.invalidate("pending");
          })
          .finally(() => {
            this.processing.delete(event.id);
            release();
            releaseTask();
          });
        this.processing.set(event.id, task);
        launched.push(task);
      }
    } finally {
      this.dispatching = false;
    }
    await Promise.all(launched);
  }

  private async process(repository: EmbyDeletionRepository, event: EmbyDeletionEventRow): Promise<void> {
    const settings = await this.load();
    const moviePilotConnectionId = settings.moviePilot?.id;
    const binding = settings.libraries.find(
      (binding) => binding.id === event.libraryId && binding.outputPath === event.outputPath,
    );
    const library = (await this.deps.libraries.list()).find((library) => library.id === event.libraryId);
    if (
      settings.serverId !== event.serverId ||
      !binding ||
      !library ||
      (library.placement !== "move" &&
        !(
          library.placement === "copy" &&
          binding.source &&
          event.eventType === "deep.delete" &&
          filesystemPathKey(library.sourcePath) === binding.source.path
        )) ||
      filesystemPathKey(library.outputPath) !== binding.outputPath ||
      !event.path ||
      !isPathInside(binding.outputPath, event.path)
    ) {
      repository.finish(
        event.id,
        event.cloudDeletedAt !== null || event.step !== "validating" ? "needs_review" : "ignored",
        "library_binding_changed",
        this.now(),
      );
      return;
    }
    if (
      filesystemPathKey(await realpath(binding.outputPath)) !== binding.realPath ||
      (await readFile(path.join(binding.outputPath, MARKER_NAME), "utf8")) !== binding.marker
    )
      throw new Error("无法核验媒体库挂载身份");
    const currentFile = repository.findFile(event.path);
    if (!currentFile || currentFile.id !== event.fileId || currentFile.updatedAt.getTime() !== event.fileUpdatedAt) {
      repository.finish(
        event.id,
        event.eventType === "deep.delete" ? "needs_review" : currentFile ? "ignored" : "completed",
        currentFile ? "file_record_changed" : "already_removed",
        this.now(),
      );
      return;
    }
    try {
      await lstat(event.path);
      if (event.step !== "validating" || this.now() - event.receivedAt >= LINK_WAIT_MS) {
        repository.finish(event.id, "needs_review", "link_wait_timeout", this.now());
      } else {
        repository.update(event.id, {
          missingSince: null,
          nextAttemptAt: this.now() + CONFIRMATION_MS,
          result: "waiting_for_link_removal",
        });
      }
      return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    if (event.missingSince === null) {
      repository.update(event.id, {
        missingSince: this.now(),
        nextAttemptAt: this.now() + CONFIRMATION_MS,
        result: "confirming_missing_file",
      });
      return;
    }
    if (this.now() - event.missingSince < CONFIRMATION_MS) return;
    if (
      (await readFile(path.join(binding.outputPath, MARKER_NAME), "utf8")) !== binding.marker ||
      filesystemPathKey(await realpath(binding.outputPath)) !== binding.realPath
    )
      throw new Error("无法核验媒体库挂载身份");
    // The final check and transaction run without an await, so a new publication cannot start between them.
    if (this.closed || this.stored.mode === "off") return;
    if (repository.hasLiveScrapes() || this.deps.maintenance.isBusy) {
      repository.update(event.id, { nextAttemptAt: this.now() + CONFIRMATION_MS, result: "waiting_for_media_tasks" });
      return;
    }
    if (event.eventType === "deep.delete") {
      const active = () => {
        const current = this.stored;
        const currentBinding = current.libraries.find((candidate) => candidate.id === binding.id);
        const file = repository.findFile(event.path ?? "");
        return (
          !this.closed &&
          current.mode !== "off" &&
          (event.cloudDeletedAt === null || current.mode === "delete") &&
          current.serverId === event.serverId &&
          current.moviePilot?.id === moviePilotConnectionId &&
          JSON.stringify(currentBinding) === JSON.stringify(binding) &&
          file?.id === event.fileId &&
          file.updatedAt.getTime() === event.fileUpdatedAt &&
          !repository.hasLiveScrapes() &&
          !this.deps.maintenance.isBusy
        );
      };
      if (!(await this.strm.process({ repository, event, library: binding, now: this.now, active }))) return;
      try {
        await lstat(event.path);
        throw new Error("Link STRM 再次出现，清理记录需要检查");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
      if (!active() || this.stored.mode !== "delete") return;
    } else if (this.stored.mode === "observe") {
      repository.finish(event.id, "ignored", "would_remove_records", this.now());
      return;
    }
    if (repository.clean(event, this.now())) {
      if (event.eventType === "deep.delete" && repository.event(event.id)?.cloudDeletedAt === null)
        repository.update(event.id, { result: "shared_resource_retained" });
      this.deps.invalidateAvailability();
      this.deps.taskEvents.invalidate("library", "pending");
    }
  }
}
