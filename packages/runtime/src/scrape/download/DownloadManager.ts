import { dirname, join } from "node:path";
import { buildMovieAssetFileNames } from "@mdcz/shared/assetNaming";
import type { Configuration } from "@mdcz/shared/config";
import { resolveThumbToPosterCropRegion } from "@mdcz/shared/posterCrop";
import type { CrawlerData, DiscoveredAssets, DownloadedAssets, PosterCut } from "@mdcz/shared/types";
import sharp from "sharp";
import { type RuntimeDownloadNetworkClient, runWithNetworkChannel } from "../../network";
import { type RuntimeLogger, runtimeLoggerService } from "../../shared";
import type { ImageAlternatives } from "../aggregation";
import { DirectoryInventory } from "../DirectoryInventory";
import { prepareImageAlternativesForDownload } from "../output/prepareImageAlternativesForDownload";
import { cutPoster } from "../posterCut";
import { throwIfAborted } from "../utils/abort";
import type { ImageDimensions } from "../utils/image";
import { FanartAssetDownloader } from "./assets/FanartAssetDownloader";
import { buildImageCandidates } from "./assets/helpers";
import { PosterImageDerivationService } from "./assets/PosterImageDerivationService";
import { PrimaryImageAssetDownloader } from "./assets/PrimaryImageAssetDownloader";
import { SceneImageAssetDownloader } from "./assets/SceneImageAssetDownloader";
import { TrailerAssetDownloader } from "./assets/TrailerAssetDownloader";
import type {
  AssetDownloader,
  DownloadCallbacks,
  DownloadExecutionContext,
  DownloadExecutionPlan,
} from "./assets/types";
import { ImageDownloadService } from "./ImageDownloadService";
import { getUrlHost, type ImageHostCooldownStore, ImageHostCooldownTracker } from "./ImageHostCooldownTracker";
import { SceneImageDownloader } from "./SceneImageDownloader";

export type { DownloadCallbacks } from "./assets/types";

type PlainPosterSources = Pick<CrawlerData, "number" | "poster_source_url" | "thumb_source_url">;

// A poster cropped from the cover names the cover as its source; any other source is the site's own poster.
const scrapedSitePoster = (data: PlainPosterSources): string | undefined =>
  data.poster_source_url && data.poster_source_url !== data.thumb_source_url ? data.poster_source_url : undefined;

export interface DownloadManagerOptions {
  imageHostCooldownStore: ImageHostCooldownStore;
  logger?: Pick<RuntimeLogger, "info" | "warn">;
}

interface DownloadExecutionOptions {
  movieBaseName?: string;
  existingAssetDir?: string;
  existingAssets?: DiscoveredAssets;
  inventory?: DirectoryInventory;
}

export class DownloadManager {
  private readonly logger: Pick<RuntimeLogger, "info" | "warn">;

  private readonly imageDownloader: ImageDownloadService;

  private readonly sceneImageDownloader: SceneImageDownloader;

  private readonly downloaders: AssetDownloader[];

  constructor(networkClient: RuntimeDownloadNetworkClient, options: DownloadManagerOptions) {
    this.logger = options.logger ?? runtimeLoggerService.getLogger("DownloadManager");
    const hostCooldownTracker = new ImageHostCooldownTracker(options.imageHostCooldownStore, this.logger);

    this.imageDownloader = new ImageDownloadService(networkClient, hostCooldownTracker, this.logger);
    this.sceneImageDownloader = new SceneImageDownloader(this.imageDownloader, hostCooldownTracker, this.logger);
    this.downloaders = [
      new PrimaryImageAssetDownloader(),
      new SceneImageAssetDownloader(),
      new FanartAssetDownloader(),
      new TrailerAssetDownloader(),
    ];
  }

  async downloadAll(
    outputDir: string,
    data: CrawlerData,
    config: Configuration,
    imageAlternatives: Partial<ImageAlternatives> = {},
    callbacks?: DownloadCallbacks,
    options: DownloadExecutionOptions = {},
  ): Promise<DownloadedAssets> {
    const assets: DownloadedAssets = {
      sceneImages: [],
      downloaded: [],
    };

    const plan = this.createExecutionPlan(outputDir, data, config, imageAlternatives, callbacks, options);
    let cover: Promise<{ path: string; url: string } | undefined> | undefined;
    const context: DownloadExecutionContext = {
      plan,
      assets,
      imageDownloader: this.imageDownloader,
      sceneImageDownloader: this.sceneImageDownloader,
      imageSources: new Map(),
      // outputDir is the publication staging folder, so a cover fetched there only as a source is never published.
      resolveCover: async () => {
        if (assets.thumb || config.download.downloadThumb) return assets.thumb;
        cover ??= this.imageDownloader.downloadBestImage(
          buildImageCandidates(data.thumb_url, plan.imageAlternatives.thumb_url),
          join(outputDir, ".mdcz-cover.jpg"),
          plan.signal,
        );
        const downloaded = await cover;
        if (downloaded) {
          context.imageSources.set(downloaded.path, {
            source: plan.imageAlternatives.image_sources?.thumb_url?.[downloaded.url] ?? "unknown",
            url: downloaded.url === data.thumb_url ? (data.thumb_source_url ?? downloaded.url) : downloaded.url,
          });
        }
        return downloaded?.path;
      },
      logger: this.logger,
    };

    throwIfAborted(plan.signal);

    await runWithNetworkChannel("media", async () => {
      for (const downloader of this.downloaders) {
        if (!downloader.shouldDownload(plan)) continue;
        throwIfAborted(plan.signal);
        await downloader.download(context);
      }
    });

    const downloadedPaths = new Set(assets.downloaded);
    const existingKinds = [
      assets.thumb && !downloadedPaths.has(assets.thumb) ? "封面" : undefined,
      assets.poster && !downloadedPaths.has(assets.poster) ? "海报" : undefined,
      assets.fanart && !downloadedPaths.has(assets.fanart) ? "背景图" : undefined,
      assets.trailer && !downloadedPaths.has(assets.trailer) ? "预告片" : undefined,
      assets.sceneImages.length > 0 && assets.sceneImages.every((asset) => !downloadedPaths.has(asset))
        ? "剧照"
        : undefined,
    ].filter((kind): kind is string => Boolean(kind));
    if (existingKinds.length > 0) {
      this.logger.info(`[${data.number}] 使用已有本地资源：${existingKinds.join(", ")}`);
    }

    const imageFields = {
      thumb: { enabled: config.download.downloadThumb, paths: assets.thumb ? [assets.thumb] : [] },
      poster: { enabled: config.download.downloadPoster, paths: assets.poster ? [assets.poster] : [] },
      fanart: { enabled: config.download.downloadFanart, paths: assets.fanart ? [assets.fanart] : [] },
      scene_images: { enabled: config.download.downloadSceneImages, paths: assets.sceneImages },
    };
    this.logger.info(
      `[image-sources] ${JSON.stringify({
        number: data.number,
        fields: Object.fromEntries(
          Object.entries(imageFields).map(([field, { enabled, paths }]) => [
            field,
            paths.length === 0
              ? { status: enabled ? "missing" : "disabled" }
              : paths.map((path) => {
                  const origin = context.imageSources.get(path);
                  return {
                    status: downloadedPaths.has(path) ? (origin?.derivedFrom ? "derived" : "downloaded") : "local",
                    source: origin?.source ?? (downloadedPaths.has(path) ? "unknown" : "local"),
                    host: origin?.url ? (getUrlHost(origin.url) ?? "unknown") : undefined,
                    derivedFrom: origin?.derivedFrom,
                  };
                }),
          ]),
        ),
      })}`,
    );

    return assets;
  }

  async downloadPlainPoster(input: {
    data: PlainPosterSources;
    coverAlternatives?: string[];
    cut?: PosterCut;
    targetPath: string;
    thumbPath?: string;
    signal?: AbortSignal;
  }): Promise<string | undefined> {
    const { data, cut, targetPath, signal } = input;
    const resolveCover = async () => {
      if (input.thumbPath) return input.thumbPath;
      const cover = data.thumb_source_url;
      if (!cover) return undefined;
      // A manual crop belongs to the exact layout shown in the editor.
      const alternatives = cut
        ? undefined
        : prepareImageAlternativesForDownload(
            { number: data.number, thumb_url: cover },
            { thumb_url: input.coverAlternatives },
          ).thumb_url;
      const saved = await this.imageDownloader.downloadBestImage(
        buildImageCandidates(cover, alternatives),
        join(dirname(targetPath), ".mdcz-cover.jpg"),
        signal,
      );
      return saved?.path;
    };
    return await runWithNetworkChannel("media", async () => {
      if (cut) {
        const sourcePath =
          cut.source === "cover"
            ? await resolveCover()
            : (
                await this.imageDownloader.downloadBestImage(
                  [cut.source],
                  join(dirname(targetPath), ".mdcz-poster-source.jpg"),
                  signal,
                )
              )?.path;
        if (!sourcePath) return undefined;
        if (await cutPoster(sourcePath, cut.crop, targetPath)) return targetPath;
        this.logger.warn(`${cut.source} changed shape since the poster was cut from it`);
        return undefined;
      }
      const sitePoster = scrapedSitePoster(data);
      const posterPath = sitePoster
        ? (await this.imageDownloader.downloadBestImage([sitePoster], targetPath, signal))?.path
        : undefined;
      if (sitePoster && !posterPath) return undefined;
      const derived = await new PosterImageDerivationService(this.logger).deriveFromThumbIfNeeded({
        posterPath,
        targetPath,
        resolveThumbPath: resolveCover,
      });
      if (derived.status === "derived") return derived.path;
      return derived.reason === "large_poster" ? posterPath : undefined;
    });
  }

  /** Reads an image's size through the ranged probe, without downloading it. */
  async probeImageSize(url: string, signal?: AbortSignal): Promise<ImageDimensions | undefined> {
    return await runWithNetworkChannel("media", async () => await this.imageDownloader.probeImageSize(url, signal));
  }

  /** The size `downloadPlainPoster` gives a poster scraping made, read from the local cover or probed from the site. */
  async plainPosterSize(input: {
    data: PlainPosterSources;
    thumbPath?: string;
    signal?: AbortSignal;
  }): Promise<ImageDimensions | undefined> {
    const sitePoster = scrapedSitePoster(input.data);
    const size = sitePoster
      ? await this.probeImageSize(sitePoster, input.signal)
      : input.thumbPath
        ? await sharp(input.thumbPath).metadata()
        : undefined;
    if (!size?.width || !size.height) return undefined;
    const region = resolveThumbToPosterCropRegion(size.width, size.height);
    return region ? { width: region.width, height: region.height } : { width: size.width, height: size.height };
  }

  private createExecutionPlan(
    outputDir: string,
    data: CrawlerData,
    config: Configuration,
    imageAlternatives: Partial<ImageAlternatives>,
    callbacks?: DownloadCallbacks,
    options: DownloadExecutionOptions = {},
  ): DownloadExecutionPlan {
    const movieBaseName = options.movieBaseName?.trim() || data.number.trim();

    return {
      outputDir,
      existingAssetDir: options.existingAssetDir ?? outputDir,
      existingAssets: options.existingAssets,
      inventory: options.inventory ?? new DirectoryInventory(),
      movieBaseName,
      assetFileNames: buildMovieAssetFileNames(movieBaseName, config.naming.assetNamingMode),
      data,
      config,
      imageAlternatives,
      callbacks,
      forceReplace: callbacks?.forceReplace ?? {},
      assetDecisions: callbacks?.assetDecisions ?? {},
      signal: callbacks?.signal,
    };
  }
}
