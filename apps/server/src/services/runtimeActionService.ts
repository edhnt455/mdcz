import { type CrawlerProvider, probeSiteConnectivity } from "@mdcz/runtime/crawler";
import { checkEmbyConnection, checkJellyfinConnection } from "@mdcz/runtime/mediaserver";
import { checkConfiguredSiteCookies, type NetworkClient } from "@mdcz/runtime/network";
import { ensureWatermarkDirectory, PosterWatermarkService } from "@mdcz/runtime/scrape";
import { testTranslation } from "@mdcz/runtime/translate";
import type {
  AppEnsureWatermarkDirectoryResponse,
  CrawlerListSitesResponse,
  CrawlerProbeSiteConnectivityInput,
  MediaServerTestInputDto,
  MediaServerTestResponse,
  NetworkCheckCookiesInput,
  NetworkCheckCookiesResponse,
  SiteConnectivityProbeResponse,
  TranslateTestInputDto,
  TranslateTestResponse,
} from "@mdcz/shared/serverDtos";
import {
  type AppPreviewPosterBadgesInput,
  type AppPreviewPosterBadgesResponse,
  appPreviewPosterBadgesInputSchema,
} from "@mdcz/shared/serverDtos";
import type { ServerConfigService } from "./configService";

export class RuntimeActionService {
  async previewPosterBadges(input: AppPreviewPosterBadgesInput): Promise<AppPreviewPosterBadgesResponse> {
    const service = new PosterWatermarkService({ dataDir: this.config.runtimePaths.dataDir });
    const image = await service.renderPreview(appPreviewPosterBadgesInputSchema.parse(input));
    return { imageDataUrl: `data:image/png;base64,${image.toString("base64")}` };
  }
  constructor(
    private readonly config: ServerConfigService,
    private readonly networkClient: NetworkClient,
    private readonly crawlerProvider: CrawlerProvider,
  ) {}

  async ensureWatermarkDirectory(): Promise<AppEnsureWatermarkDirectoryResponse> {
    return {
      path: await ensureWatermarkDirectory(this.config.runtimePaths.dataDir),
    };
  }

  async listCrawlerSites(): Promise<CrawlerListSitesResponse> {
    return { sites: this.crawlerProvider.listSites((await this.config.get()).scrape.sites) };
  }

  async probeSiteConnectivity(input: CrawlerProbeSiteConnectivityInput): Promise<SiteConnectivityProbeResponse> {
    const result = await probeSiteConnectivity(input.site, await this.config.get(), this.networkClient);
    if (result.ok) this.crawlerProvider.resetSite(input.site);
    return result;
  }

  async testMediaServer({ server, ...connection }: MediaServerTestInputDto): Promise<MediaServerTestResponse> {
    const saved = await this.config.get();
    const config = { ...saved, [server]: { ...saved[server], ...connection } };
    return server === "emby"
      ? checkEmbyConnection(this.networkClient, config)
      : checkJellyfinConnection(this.networkClient, config);
  }

  async checkCookies(input?: NetworkCheckCookiesInput): Promise<NetworkCheckCookiesResponse> {
    const saved = await this.config.get();
    return checkConfiguredSiteCookies({ ...saved, network: { ...saved.network, ...input } }, this.networkClient);
  }

  async testTranslation(input: TranslateTestInputDto): Promise<TranslateTestResponse> {
    return await testTranslation(input, await this.config.get(), this.networkClient);
  }
}
