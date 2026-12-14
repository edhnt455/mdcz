import { realpath, stat, symlink, writeFile } from "node:fs/promises";
import { dirname, extname } from "node:path";
import { filesystemPathKey, isPathInside, resolveRootRelativePath } from "@mdcz/media-store";
import type { LibraryEntryRecord } from "@mdcz/persistence";
import { mediaPathOwnership, readLibraryLink } from "@mdcz/runtime/library";
import type { MediaLibrarySettings } from "@mdcz/shared/mediaLibrary";
import type { FileCheckState, FileReport, MediaRootDto } from "@mdcz/shared/serverDtos";

export async function inspectLibraryFiles(
  entries: LibraryEntryRecord[],
  roots: Map<string, MediaRootDto>,
  library: Pick<MediaLibrarySettings, "sourcePath" | "outputPath" | "placement">,
  progress: FileCheckState,
  signal: AbortSignal,
  rebuildId?: string,
): Promise<FileReport> {
  const issues: FileReport["issues"] = [];
  const locate = (id: string, relative: string) => {
    const root = roots.get(id);
    if (!root) throw new Error(`找不到媒体目录 ${id}`);
    return resolveRootRelativePath(root, relative);
  };
  progress.total = entries.reduce((n, e) => n + e.files.length, 0);
  for (const entry of entries) {
    signal.throwIfAborted();
    const available: string[] = [];
    for (const file of entry.files) {
      signal.throwIfAborted();
      const path = locate(file.rootId, file.rootRelativePath);
      try {
        if ((await stat(path)).isFile()) available.push(path);
        else issues.push({ path, kind: "unavailable" });
      } catch (error) {
        issues.push({ path, kind: (error as NodeJS.ErrnoException).code === "ENOENT" ? "missing" : "unavailable" });
      }
      progress.checked++;
    }
    const links = entry.assets.filter((asset) => asset.kind === "link" && asset.published);
    for (const link of links) {
      signal.throwIfAborted();
      if (!link.rootId || !link.relativePath) continue;
      const path = locate(link.rootId, link.relativePath);
      const strm = library.placement === "strm" && extname(path).toLowerCase() === ".strm";
      const source = available[0];
      // Movie-level link records cannot establish which part owns a missing link.
      const repairable =
        entry.files.length === 1 &&
        links.length === 1 &&
        source &&
        extname(source).toLowerCase() !== ".strm" &&
        isPathInside(library.sourcePath, source) &&
        library.outputPath &&
        isPathInside(library.outputPath, path) &&
        (strm || library.placement === "symlink");
      try {
        const info = await readLibraryLink(path).catch((error) => {
          if (error.code === "ENOENT") return null;
          throw error;
        });
        if (info !== null) {
          if (!info?.resolvedPath || !available.includes(info.resolvedPath)) issues.push({ path, kind: "broken" });
          continue;
        }
        if (!repairable || link.id !== rebuildId) {
          issues.push({ path, kind: "missingLink", assetId: repairable ? link.id : undefined });
          continue;
        }
        const release = mediaPathOwnership.acquireAll([source, path].map(filesystemPathKey));
        try {
          const parent = await realpath(dirname(path));
          if (!isPathInside(await realpath(library.outputPath), parent)) throw new Error("链接目录超出媒体库范围");
          if (!(await stat(source)).isFile()) throw new Error("来源文件不可用");
          signal.throwIfAborted();
          if (strm) await writeFile(path, `${source}\n`, { flag: "wx" });
          else await symlink(source, path);
        } finally {
          release();
        }
      } catch (error) {
        if (link.id === rebuildId) throw error;
        issues.push({ path, kind: "unavailable" });
      }
    }
  }
  return { checked: progress.checked, completedAt: new Date().toISOString(), issues };
}
