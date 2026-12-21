import { basename, dirname, extname, join } from "node:path";
import { type AssetNamingMode, buildMovieAssetFileNames } from "@mdcz/shared/assetNaming";
import type { Configuration } from "@mdcz/shared/config";
import { type NormalizedCropRegion, resolveInitialPosterCrop } from "@mdcz/shared/posterCrop";
import type { PosterRecord } from "@mdcz/shared/types";
import sharp from "sharp";
import { type MovieLibrary, writePublishedMovie } from "../library/registeredMedia";
import { parseNfoSnapshot } from "../maintenance/nfoSnapshot";
import { withMovieTask } from "../publication/mediaTasks";
import { acquireOutputDirectories } from "../publication/outputMutex";
import { toRootFileRef } from "../publication/outputRefs";
import type { PublicationOutputPort } from "../publication/types";
import { WriteOutput } from "../publication/WriteOutput";
import { DirectoryInventory } from "./DirectoryInventory";
import { resolveExistingImageAsset } from "./download/assets/helpers";
import type { PosterWatermarkService } from "./PosterWatermarkService";
import { preparePosterCut } from "./posterOutput";
import { newestNfosFirst } from "./selectLocalNfo";

const supportedExtensions = new Set([".avif", ".jpeg", ".jpg", ".png", ".webp"]);

export interface PosterCropSession {
  sourcePath: string;
  targetPath: string;
  width: number;
  height: number;
  initialCrop: NormalizedCropRegion;
  fromCover: boolean;
}

export const readPosterNfos = async (paths: readonly string[], inventory = new DirectoryInventory()) => {
  const nfos = await newestNfosFirst(paths, (path) => inventory.stats(path));
  return (await Promise.all(nfos.map(async (path) => ({ path, xml: await inventory.readNfo(path) })))).flatMap(
    ({ path, xml }) => (xml === undefined ? [] : [{ path, xml }]),
  );
};

export class PosterCropService {
  constructor(private readonly watermark?: Pick<PosterWatermarkService, "applyTagBadges">) {}

  async prepare(
    videoPath: string,
    assetNamingMode: AssetNamingMode,
    assets?: { thumb?: string; poster?: string },
    record?: PosterRecord,
  ): Promise<PosterCropSession> {
    const outputDir = dirname(videoPath);
    const videoBaseName = basename(videoPath, extname(videoPath));
    const names = buildMovieAssetFileNames(videoBaseName, assetNamingMode);
    const thumbTargetPath = join(outputDir, names.thumb);
    const posterTargetPath =
      assets?.poster ??
      (assets?.thumb
        ? join(
            dirname(assets.thumb),
            /thumb(?=\.[^.]+$)/u.test(basename(assets.thumb))
              ? basename(assets.thumb).replace(/thumb(?=\.[^.]+$)/u, "poster")
              : names.poster,
          )
        : join(outputDir, names.poster));
    const inventory = new DirectoryInventory();
    const cover = assets ? assets.thumb : await resolveExistingImageAsset(thumbTargetPath, inventory);
    const posterPath = assets ? assets.poster : await resolveExistingImageAsset(posterTargetPath, inventory);
    const thumbPath = cover === posterPath ? undefined : cover;
    const sourcePath = thumbPath ?? posterPath;
    if (!sourcePath) throw new Error("没有可编辑的本地封面或海报");
    const metadata = await sharp(sourcePath, { animated: false }).rotate().metadata();
    const width = metadata.width ?? 0;
    const height = metadata.height ?? 0;
    if (width <= 0 || height <= 0) throw new Error("无法读取海报来源图片的尺寸");
    return {
      sourcePath,
      targetPath: posterPath ?? posterTargetPath,
      width,
      height,
      initialCrop: resolveInitialPosterCrop(record?.cut, thumbPath ? "cover" : undefined, width, height),
      fromCover: Boolean(thumbPath),
    };
  }

  async save(
    videoPath: string,
    assetNamingMode: AssetNamingMode,
    crop: NormalizedCropRegion,
    assets?: { thumb?: string; poster?: string },
    movie?: {
      library: MovieLibrary & Pick<PublicationOutputPort, "publicationSnapshot">;
      movieId: string;
      roots: readonly { id: string; hostPath: string }[];
      nfoPaths?: readonly string[];
      configuration?: Configuration;
    },
  ): Promise<PosterCropSession & { revision: string }> {
    return await withMovieTask(movie?.movieId ?? videoPath, "保存当前影片海报", async () => {
      if (movie) {
        const current = movie.library.publicationSnapshot({ paths: [videoPath] });
        if (!current.files.some((file) => file.itemId === movie.movieId))
          throw new Error("影片资源位置已变化，请刷新后重试");
      }
      const inventory = new DirectoryInventory();
      const nfos = await readPosterNfos(movie?.nfoPaths ?? [], inventory);
      const snapshot = nfos[0] ? parseNfoSnapshot(nfos[0].xml) : undefined;
      const session = await this.prepare(videoPath, assetNamingMode, assets, snapshot?.localState?.posterRecord);
      const extension = extname(session.targetPath).toLowerCase() || ".jpg";
      if (!supportedExtensions.has(extension)) throw new Error(`不支持的海报格式：${extension}`);
      await inventory.stats(session.sourcePath);
      const artifacts = await preparePosterCut(
        session.sourcePath,
        session.targetPath,
        { source: "cover", crop },
        inventory,
        movie?.configuration && this.watermark && session.fromCover
          ? { config: movie.configuration, videoPath, nfos, watermark: this.watermark }
          : undefined,
      );
      const release = await acquireOutputDirectories(
        artifacts.map(({ targetPath }) => targetPath),
        (directory) => inventory.canonicalDirectory(directory),
      );
      try {
        if (movie) {
          const snapshot = movie.library.publicationSnapshot({ paths: artifacts.map(({ targetPath }) => targetPath) });
          if ([...snapshot.assets, ...snapshot.files].some((entry) => entry.itemId !== movie.movieId)) {
            throw new Error("其他影片仍在使用此海报或 NFO");
          }
        }
        await new WriteOutput().install(artifacts, {
          protectedMediaFiles: [videoPath],
          validate: () => inventory.assertUnchanged([session.sourcePath, ...nfos.map(({ path }) => path)]),
          commit: async () => {
            if (!movie) return;
            const ref = toRootFileRef(session.targetPath, movie.roots);
            await writePublishedMovie(movie.library, movie.movieId, [
              { kind: "poster", uri: ref.relativePath, ...ref, published: true },
            ]);
          },
        });
      } finally {
        release();
      }
      return { ...session, revision: String(Date.now()) };
    });
  }
}
