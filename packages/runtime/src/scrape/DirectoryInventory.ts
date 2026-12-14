import type { Dirent, Stats } from "node:fs";
import fs from "node:fs/promises";
import { basename, dirname, join, parse } from "node:path";
import { setImmediate } from "node:timers/promises";
import { canonicalPath, filesystemPathKey, type MediaRoot, resolveRootRelativePath } from "@mdcz/media-store";
import type { Configuration } from "@mdcz/shared/config";
import type { RootFileRef } from "@mdcz/shared/mediaRef";
import type { FileInfo } from "@mdcz/shared/types";
import { type ParsedNfoSnapshot, parseNfoSnapshot } from "../maintenance/nfoSnapshot";
import { isPrimaryVideoFile } from "./media/generatedSidecarVideos";
import { parseFileInfo, withPartFromRun } from "./utils/number";

export class DirectoryInventory {
  readonly registeredNfos = new Map<string, readonly string[]>();
  readonly resolvedFileInfos = new Map<string, FileInfo>();

  fileInfo(path: string, rules?: Configuration["scrape"]): FileInfo {
    return (
      this.resolvedFileInfos.get(filesystemPathKey(path)) ??
      parseFileInfo(path, rules?.filenameIgnoreTokens, rules?.numberMappings, rules)
    );
  }
  private readonly runs = new WeakMap<readonly Dirent[], Map<string, string[]>>();
  async resolvePart(path: string, rules?: Configuration["scrape"]): Promise<FileInfo> {
    const info = this.fileInfo(path, rules);
    if (!info.number || !/(?:[-_.\s])(?:[a-z]|\d{1,2})(?=$|[-_.\s])/iu.test(info.fileName)) return info;
    const directory = dirname(path);
    const entries = await this.mediaEntries(directory);
    let groups = this.runs.get(entries);
    if (!groups) {
      groups = new Map<string, string[]>();
      for (const entry of entries) {
        const member = this.fileInfo(join(directory, entry.name), rules);
        const key = member.number.toUpperCase();
        const names = groups.get(key) ?? [];
        names.push(member.fileName);
        groups.set(key, names);
      }
      this.runs.set(entries, groups);
    }
    return withPartFromRun(info, groups.get(info.number.toUpperCase()) ?? [], rules);
  }
  private readonly directoryPaths = new Map<string, Promise<string>>();
  private readonly directories = new Map<string, Promise<readonly Dirent[]>>();
  private readonly media = new Map<string, Promise<{ entries: readonly Dirent[]; names: ReadonlySet<string> }>>();
  private readonly fileObservations = new Map<string, Promise<{ entryPath: string; stats: Stats }>>();
  private readonly nfos = new Map<string, Promise<ParsedNfoSnapshot | undefined>>();
  private readonly nfoContents = new Map<string, Promise<string | undefined>>();

  async refreshMetadata(paths: readonly string[]): Promise<void> {
    const directories = new Set(
      await Promise.all(
        paths.map(async (filePath) => filesystemPathKey(await this.canonicalDirectory(dirname(filePath)))),
      ),
    );
    for (const directory of directories) {
      this.directories.delete(directory);
      this.media.delete(directory);
    }
    for (const cache of [this.fileObservations, this.nfos, this.nfoContents]) {
      for (const key of cache.keys()) if (directories.has(dirname(key))) cache.delete(key);
    }
  }

  observeDirectory(path: string, canonicalPath: string, entries: readonly Dirent[]): void {
    this.directoryPaths.set(filesystemPathKey(path), Promise.resolve(canonicalPath));
    const key = filesystemPathKey(canonicalPath);
    this.directoryPaths.set(key, Promise.resolve(canonicalPath));
    if (!this.directories.has(key)) this.directories.set(key, Promise.resolve(entries));
  }

  listedEntries(path: string): Promise<readonly Dirent[]> | undefined {
    return this.directories.get(filesystemPathKey(path));
  }

  canonicalDirectory(path: string): Promise<string> {
    const key = filesystemPathKey(path);
    let pending = this.directoryPaths.get(key);
    if (!pending) {
      pending = canonicalPath(path)
        .then((canonical) => {
          this.directoryPaths.set(filesystemPathKey(canonical), Promise.resolve(canonical));
          return canonical;
        })
        .catch(async (error: NodeJS.ErrnoException) => {
          if (error.code !== "ENOENT" || dirname(path) === path) throw error;
          return join(await this.canonicalDirectory(dirname(path)), basename(path));
        });
      this.directoryPaths.set(key, pending);
    }
    return pending;
  }

  async entries(path: string): Promise<readonly Dirent[]> {
    try {
      const canonical = await this.canonicalDirectory(path);
      const key = filesystemPathKey(canonical);
      let pending = this.directories.get(key);
      if (!pending) {
        pending = fs.readdir(canonical, { withFileTypes: true });
        this.directories.set(key, pending);
      }
      return await pending;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
  }

  observeFile(path: string, facts: Stats, canonicalEntryPath: string): void {
    const observation = Promise.resolve({ entryPath: canonicalEntryPath, stats: facts });
    for (const key of new Set([filesystemPathKey(path), filesystemPathKey(canonicalEntryPath)])) {
      if (!this.fileObservations.has(key)) this.fileObservations.set(key, observation);
    }
  }

  observeFileError(path: string, error: unknown): void {
    const observation = Promise.reject<{ entryPath: string; stats: Stats }>(error);
    void observation.catch(() => undefined);
    this.fileObservations.set(filesystemPathKey(path), observation);
  }

  private observeFileEntry(path: string): Promise<{ entryPath: string; stats: Stats }> {
    const requested = filesystemPathKey(path);
    const existing = this.fileObservations.get(requested);
    if (existing) return existing;
    let pending!: Promise<{ entryPath: string; stats: Stats }>;
    pending = (async () => {
      const entryPath = await this.entryPath(path);
      const identity = filesystemPathKey(entryPath);
      if (identity !== requested) {
        const cached = this.fileObservations.get(identity);
        if (cached && cached !== pending) return await cached;
        this.fileObservations.set(identity, pending);
      }
      return { entryPath, stats: await fs.stat(entryPath) };
    })();
    this.fileObservations.set(requested, pending);
    return pending;
  }

  async stats(path: string): Promise<Stats> {
    return (await this.observeFileEntry(path)).stats;
  }

  async entryPath(path: string): Promise<string> {
    return join(await this.canonicalDirectory(dirname(path)), basename(path));
  }

  async assertUnchanged(paths: readonly string[]): Promise<void> {
    for (const path of new Set(paths)) {
      const observed = await this.stats(path);
      const current = await fs.stat(path);
      if (
        observed.dev !== current.dev ||
        observed.ino !== current.ino ||
        observed.size !== current.size ||
        observed.mtimeMs !== current.mtimeMs
      ) {
        throw new Error(`本地元数据已变化，请重新预览：${path}`);
      }
    }
  }

  async loadNfo(path: string): Promise<ParsedNfoSnapshot | undefined> {
    const entryPath = await this.entryPath(path);
    const key = filesystemPathKey(entryPath);
    let pending = this.nfos.get(key);
    if (!pending) {
      pending = this.readNfo(entryPath).then((content) =>
        content === undefined ? undefined : parseNfoSnapshot(content),
      );
      this.nfos.set(key, pending);
    }
    return await pending;
  }

  async readNfo(path: string): Promise<string | undefined> {
    const entryPath = await this.entryPath(path);
    const key = filesystemPathKey(entryPath);
    let pending = this.nfoContents.get(key);
    if (!pending) {
      pending = fs.readFile(entryPath, "utf8").catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return undefined;
        throw error;
      });
      this.nfoContents.set(key, pending);
    }
    return await pending;
  }

  async admitRefs(
    refs: readonly RootFileRef[],
    resolveRoot: (id: string) => Promise<Pick<MediaRoot, "id" | "hostPath">>,
  ): Promise<RootFileRef[]> {
    const admitted = new Map<string, RootFileRef>();
    for (const ref of refs) {
      const filePath = resolveRootRelativePath(await resolveRoot(ref.rootId), ref.relativePath);
      let identity: string;
      try {
        const observed = await this.observeFileEntry(filePath);
        if (!observed.stats.isFile()) throw new Error(`媒体条目不是文件：${filePath}`);
        identity = filesystemPathKey(observed.entryPath);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        identity = filesystemPathKey(await this.entryPath(filePath));
      }
      if (!admitted.has(identity)) admitted.set(identity, ref);
    }
    return [...admitted.values()];
  }

  /**
   * Regular files and symlinks to files whose names pass `include`; dangling links are as invisible as missing
   * files. Names are filtered before any stat because each stat is a round trip on network mounts.
   */
  async files(directory: string, include: (name: string) => boolean = () => true): Promise<readonly Dirent[]> {
    const listing = await this.entries(directory);
    const entries: Dirent[] = [];
    let yieldedAt = performance.now();
    for (let offset = 0; offset < listing.length; offset += 16) {
      if (performance.now() - yieldedAt >= 8) {
        await setImmediate();
        yieldedAt = performance.now();
      }
      const batch = await Promise.all(
        listing.slice(offset, offset + 16).map(async (entry) => {
          if (!include(entry.name)) return undefined;
          if (entry.isFile()) return entry;
          if (!entry.isSymbolicLink()) return undefined;
          try {
            return (await this.stats(join(directory, entry.name))).isFile() ? entry : undefined;
          } catch (error) {
            if (["ENOENT", "ENOTDIR", "ELOOP"].includes((error as NodeJS.ErrnoException).code ?? "")) return undefined;
            throw error;
          }
        }),
      );
      entries.push(...batch.filter((entry) => entry !== undefined));
    }
    return entries;
  }

  async mediaEntries(directory: string): Promise<readonly Dirent[]> {
    return (await this.mediaIndex(directory)).entries;
  }

  async hasMediaEntry(path: string): Promise<boolean> {
    return (await this.mediaIndex(dirname(path))).names.has(basename(path));
  }

  private async mediaIndex(directory: string) {
    const canonical = await this.canonicalDirectory(directory);
    const key = filesystemPathKey(canonical);
    let pending = this.media.get(key);
    if (!pending) {
      pending = this.files(canonical, isPrimaryVideoFile).then((videos) => {
        const originals = new Set(
          videos
            .filter((entry) => parse(entry.name).ext.toLowerCase() !== ".strm")
            .map((entry) => filesystemPathKey(join(canonical, parse(entry.name).name))),
        );
        const entries = videos.filter(
          (entry) =>
            parse(entry.name).ext.toLowerCase() !== ".strm" ||
            !originals.has(filesystemPathKey(join(canonical, parse(entry.name).name))),
        );
        return { entries, names: new Set(entries.map((entry) => entry.name)) };
      });
      this.media.set(key, pending);
    }
    return pending;
  }
}
