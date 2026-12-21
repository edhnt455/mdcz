import { randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rm, stat } from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, join, resolve } from "node:path";
import { buildMovieAssetFileNames, isMovieNfoBaseName, MOVIE_NFO_BASE_NAME } from "@mdcz/shared/assetNaming";
import type { Configuration } from "@mdcz/shared/config";
import { resolvePosterEditorCropRegion } from "@mdcz/shared/posterCrop";
import type {
  AmazonPosterApplyResultItem,
  AmazonPosterLookupResult,
  AmazonPosterScanItem,
} from "@mdcz/shared/toolTypes";
import type { CrawlerData } from "@mdcz/shared/types";
import { type MovieLibrary, resolveRegisteredNfoPaths, writePublishedMovie } from "../library/registeredMedia";
import { parseNfoSnapshot } from "../maintenance/nfoSnapshot";
import type { RuntimeDownloadNetworkClient } from "../network";
import { acquireOutputDirectories } from "../publication/outputMutex";
import { toRootFileRef } from "../publication/outputRefs";
import { publicationJournal } from "../publication/publicationJournal";
import type { PublicationOutputPort } from "../publication/types";
import { WriteOutput } from "../publication/WriteOutput";
import { DirectoryInventory } from "../scrape/DirectoryInventory";
import { readPosterNfos } from "../scrape/PosterCropService";
import { PosterWatermarkService } from "../scrape/PosterWatermarkService";
import { preparePosterCut } from "../scrape/posterOutput";
import { type ImageValidation, validateImage } from "../scrape/utils/image";
import { type RuntimeLogger, runtimeLoggerService } from "../shared";
import {
  AmazonJpImageService,
  type AmazonJpNetworkClient,
  type AmazonJpPosterEnhanceResult,
} from "./AmazonJpImageService";

const POSTER_FILE_NAME = "poster.jpg";

const toErrorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

const uniqueDefinedPaths = (paths: Array<string | undefined>): string[] => {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const path of paths) {
    if (!path || seen.has(path)) continue;
    seen.add(path);
    result.push(path);
  }
  return result;
};

const resolveLocalAssetReference = (directory: string, value: string | undefined): string | undefined => {
  const normalized = value?.trim();
  if (!normalized || /^https?:\/\//iu.test(normalized)) return undefined;
  return isAbsolute(normalized) ? normalized : join(directory, normalized);
};

const buildPosterCandidatePaths = (
  directory: string,
  nfoPath: string,
  parsed: CrawlerData,
  allowFixedPosterFallback: boolean,
): string[] => {
  const nfoBaseName = basename(nfoPath, extname(nfoPath));
  return uniqueDefinedPaths([
    resolveLocalAssetReference(directory, parsed.poster_url),
    allowFixedPosterFallback ? join(directory, POSTER_FILE_NAME) : undefined,
    nfoBaseName && !isMovieNfoBaseName(nfoBaseName)
      ? join(directory, buildMovieAssetFileNames(nfoBaseName, "followVideo").poster)
      : undefined,
  ]);
};

const listNfoFiles = async (rootDirectory: string): Promise<string[]> => {
  const outputs: string[] = [];
  const stack = [rootDirectory];
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) continue;
    const entries = await readdir(current, { withFileTypes: true });
    entries.sort((left, right) => left.name.localeCompare(right.name, "zh-CN"));
    for (const entry of entries) {
      const entryPath = join(current, entry.name);
      if (entry.isDirectory()) stack.push(entryPath);
      else if (entry.isFile() && extname(entry.name).toLowerCase() === ".nfo") outputs.push(entryPath);
    }
  }
  return outputs;
};

const countNamedNfoFiles = async (directory: string): Promise<number> => {
  const entries = await readdir(directory, { withFileTypes: true });
  return entries.reduce((count, entry) => {
    if (!entry.isFile() || extname(entry.name).toLowerCase() !== ".nfo") return count;
    return basename(entry.name, extname(entry.name)).toLowerCase() === MOVIE_NFO_BASE_NAME ? count : count + 1;
  }, 0);
};

const pathExists = async (targetPath: string): Promise<boolean> => {
  try {
    await stat(targetPath);
    return true;
  } catch {
    return false;
  }
};

const findCurrentPosterPath = async (
  directory: string,
  nfoPath: string,
  parsed: CrawlerData,
  allowFixedPosterFallback: boolean,
): Promise<string | null> => {
  for (const candidatePath of buildPosterCandidatePaths(directory, nfoPath, parsed, allowFixedPosterFallback)) {
    try {
      if ((await stat(candidatePath)).isFile()) return candidatePath;
    } catch {}
  }
  return null;
};

export interface AmazonPosterDependencies {
  validateImage?: (filePath: string) => Promise<ImageValidation>;
  enhanceAmazonPoster?: (title: string) => Promise<AmazonJpPosterEnhanceResult>;
  logger?: Pick<RuntimeLogger, "warn">;
}

export type AmazonPosterApplyDependencies = AmazonPosterDependencies & {
  config: Configuration;
  dataDir: string;
  roots: readonly { id: string; hostPath: string }[];
  outputs?: PublicationOutputPort;
  library?: MovieLibrary;
};

const defaultAmazonPosterDependencies: Required<Pick<AmazonPosterDependencies, "validateImage">> = {
  validateImage,
};

export const scanAmazonPosters = async (
  rootDirectory: string,
  dependencies: AmazonPosterDependencies = {},
): Promise<AmazonPosterScanItem[]> => {
  const validateImageFn = dependencies.validateImage ?? defaultAmazonPosterDependencies.validateImage;
  const logger = dependencies.logger ?? runtimeLoggerService.getLogger("AmazonPoster");
  const normalizedRoot = resolve(rootDirectory.trim());
  if (!(await stat(normalizedRoot)).isDirectory()) throw new Error(`未找到目录：${normalizedRoot}`);
  const nfoPaths = await listNfoFiles(normalizedRoot);
  const directoryNamedNfoCounts = new Map<string, number>();
  for (const nfoPath of nfoPaths) {
    const directory = dirname(nfoPath);
    const nfoBaseName = basename(nfoPath, extname(nfoPath)).toLowerCase();
    if (nfoBaseName !== MOVIE_NFO_BASE_NAME) {
      directoryNamedNfoCounts.set(directory, (directoryNamedNfoCounts.get(directory) ?? 0) + 1);
    }
  }

  const items: AmazonPosterScanItem[] = [];
  for (const nfoPath of nfoPaths) {
    let parsed: CrawlerData;
    try {
      parsed = parseNfoSnapshot(await readFile(nfoPath, "utf8")).crawlerData;
    } catch (error) {
      // Scanned folders may hold NFOs written by other tools; one unreadable file must not abort the scan.
      logger.warn(`跳过无法读取的 NFO ${nfoPath}：${toErrorText(error)}`);
      continue;
    }
    const directory = dirname(nfoPath);
    const nfoBaseName = basename(nfoPath, extname(nfoPath)).toLowerCase();
    if (nfoBaseName === MOVIE_NFO_BASE_NAME && (directoryNamedNfoCounts.get(directory) ?? 0) > 0) {
      continue;
    }

    const currentPosterPath = await findCurrentPosterPath(
      directory,
      nfoPath,
      parsed,
      (directoryNamedNfoCounts.get(directory) ?? 0) <= 1,
    );
    let currentPosterWidth = 0;
    let currentPosterHeight = 0;
    let currentPosterSize = 0;
    if (currentPosterPath) {
      const posterStats = await stat(currentPosterPath).catch(() => null);
      if (posterStats?.isFile()) {
        currentPosterSize = posterStats.size;
        const validation = await validateImageFn(currentPosterPath).catch(() => null);
        if (validation?.valid) {
          currentPosterWidth = validation.width;
          currentPosterHeight = validation.height;
        }
      }
    }
    items.push({
      nfoPath,
      directory,
      title: parsed.title,
      searchTitle: parsed.title,
      number: parsed.number,
      currentPosterPath,
      currentPosterWidth,
      currentPosterHeight,
      currentPosterSize,
    });
  }
  return items.sort((left, right) => left.nfoPath.localeCompare(right.nfoPath, "zh-CN"));
};

export const lookupAmazonPoster = async (
  networkClient: AmazonJpNetworkClient,
  nfoPath: string,
  title: string,
  dependencies: AmazonPosterDependencies = {},
): Promise<AmazonPosterLookupResult> => {
  const normalizedNfoPath = resolve(nfoPath.trim());
  const startedAt = Date.now();
  try {
    const result = dependencies.enhanceAmazonPoster
      ? await dependencies.enhanceAmazonPoster(title)
      : await new AmazonJpImageService(networkClient, dependencies.logger).enhance(title);
    return {
      nfoPath: normalizedNfoPath,
      amazonPosterUrl: result.poster_url ?? null,
      reason: result.reason,
      elapsedMs: Date.now() - startedAt,
    };
  } catch (error) {
    return {
      nfoPath: normalizedNfoPath,
      amazonPosterUrl: null,
      reason: "query_failed",
      error: toErrorText(error),
      elapsedMs: Date.now() - startedAt,
    };
  }
};

export const applyAmazonPosters = async (
  networkClient: Pick<RuntimeDownloadNetworkClient, "download">,
  items: Array<{ nfoPath: string; amazonPosterUrl: string }>,
  dependencies: AmazonPosterApplyDependencies,
): Promise<AmazonPosterApplyResultItem[]> => {
  const validateImageFn = dependencies.validateImage ?? defaultAmazonPosterDependencies.validateImage;
  const logger = dependencies.logger ?? runtimeLoggerService.getLogger("AmazonPoster");
  const results: AmazonPosterApplyResultItem[] = [];
  for (const item of items) {
    const normalizedNfoPath = resolve(item.nfoPath.trim());
    const directory = dirname(normalizedNfoPath);
    let savedPosterPath = join(directory, POSTER_FILE_NAME);
    let replacedExisting = false;
    try {
      const parsedNfo = parseNfoSnapshot(await readFile(normalizedNfoPath, "utf8")).crawlerData;
      savedPosterPath =
        buildPosterCandidatePaths(
          directory,
          normalizedNfoPath,
          parsedNfo,
          (await countNamedNfoFiles(directory)) <= 1,
        )[0] ?? savedPosterPath;
      replacedExisting = await pathExists(savedPosterPath);
      await mkdir(dirname(savedPosterPath), { recursive: true });
      const tempPosterPath = join(dirname(savedPosterPath), `.mdcz-staging-${randomUUID()}.jpg`);
      publicationJournal.record(tempPosterPath);
      try {
        await networkClient.download(item.amazonPosterUrl.trim(), tempPosterPath);
        const validation = await validateImageFn(tempPosterPath);
        if (!validation.valid) throw new Error(`图片校验失败：${validation.reason ?? "parse_failed"}`);
        const registered = dependencies.outputs
          ? await resolveRegisteredNfoPaths(normalizedNfoPath, dependencies.outputs, async (id) => {
              const root = dependencies.roots.find((root) => root.id === id);
              if (!root) throw new Error(`未找到发布根目录：${id}`);
              return root;
            })
          : undefined;
        const inventory = new DirectoryInventory();
        const videoPath = registered?.mediaPaths[0];
        const nfos = await readPosterNfos(registered?.paths ?? [normalizedNfoPath], inventory);
        const artifacts = await preparePosterCut(
          tempPosterPath,
          savedPosterPath,
          {
            source: item.amazonPosterUrl.trim(),
            crop: resolvePosterEditorCropRegion(validation.width, validation.height),
          },
          inventory,
          {
            config: dependencies.config,
            videoPath: videoPath ?? normalizedNfoPath,
            nfos,
            watermark: new PosterWatermarkService({ dataDir: dependencies.dataDir }),
          },
        );
        const release = await acquireOutputDirectories(
          artifacts.map((a) => a.targetPath),
          (dir) => inventory.canonicalDirectory(dir),
        );
        try {
          await new WriteOutput(undefined, logger).install(artifacts, {
            protectedMediaFiles: registered?.mediaPaths,
            validate: () => inventory.assertUnchanged(nfos.map((nfo) => nfo.path)),
            commit: async () => {
              if (!registered) return;
              if (!dependencies.library) throw new Error("写入已登记的海报需要同步更新媒体库");
              const ref = toRootFileRef(savedPosterPath, dependencies.roots);
              await writePublishedMovie(dependencies.library, registered.movieId, [
                {
                  kind: "poster",
                  uri: ref.relativePath,
                  rootId: ref.rootId,
                  relativePath: ref.relativePath,
                  published: true,
                },
              ]);
            },
          });
        } finally {
          release();
        }
      } finally {
        try {
          await rm(tempPosterPath, { force: true });
          publicationJournal.forget(tempPosterPath);
        } catch (error) {
          logger.warn(`移除海报暂存文件 ${tempPosterPath} 失败：${toErrorText(error)}`);
        }
      }
      results.push({
        directory,
        success: true,
        savedPosterPath,
        replacedExisting,
        fileSize: (await stat(savedPosterPath)).size,
      });
    } catch (error) {
      results.push({
        directory,
        success: false,
        savedPosterPath,
        replacedExisting,
        fileSize: 0,
        error: toErrorText(error),
      });
    }
  }
  return results;
};
