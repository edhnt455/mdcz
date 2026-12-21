import { readFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { Configuration } from "@mdcz/shared/config";
import type { PosterCut } from "@mdcz/shared/types";
import { parseNfoSnapshot } from "../maintenance/nfoSnapshot";
import { createStagingDirectory, removeStagingDirectory } from "../publication/publicationJournal";
import { runtimeLoggerService } from "../shared";
import type { DirectoryInventory } from "./DirectoryInventory";
import { resolveFileInfoWithSubtitles } from "./media/fileInfoWithSubtitles";
import { NfoGenerator } from "./nfo";
import { applyPosterTagBadgesIfNeeded } from "./output/applyPosterTagBadges";
import type { PosterWatermarkService } from "./PosterWatermarkService";
import { cutPoster } from "./posterCut";

export async function preparePosterCut(
  sourcePath: string,
  targetPath: string,
  cut: PosterCut,
  inventory: DirectoryInventory,
  context?: {
    config: Configuration;
    videoPath: string;
    nfos: readonly { path: string; xml: string }[];
    watermark: Pick<PosterWatermarkService, "applyTagBadges">;
  },
) {
  const artifacts: Array<{ targetPath: string; data: Buffer | string }> = [];
  const stagingDir = await createStagingDirectory(dirname(targetPath));
  try {
    const staged = join(stagingDir, basename(targetPath));
    if (!(await cutPoster(sourcePath, cut.crop, staged))) throw new Error("海报裁剪比例应为 2:3");
    if (context?.nfos.length) {
      const { config, videoPath, nfos, watermark } = context;
      const snapshot = parseNfoSnapshot(nfos[0].xml);
      const { fileInfo } = await resolveFileInfoWithSubtitles(videoPath, { inventory, filenameRules: config.scrape });
      const { posterRecord } = await applyPosterTagBadgesIfNeeded({
        assets: { poster: staged, sceneImages: [], downloaded: [staged] },
        config,
        crawlerData: snapshot.crawlerData,
        localState: snapshot.localState,
        fileInfo,
        watermarkService: watermark,
        dataDir: stagingDir,
        logger: runtimeLoggerService.getLogger("PosterOutput"),
      });
      if (!posterRecord) throw new Error("海报记录生成失败");
      const generator = new NfoGenerator();
      for (const nfo of nfos) {
        artifacts.push({
          targetPath: nfo.path,
          data: generator.mergePosterRecordXml(nfo.xml, { ...posterRecord, cut }),
        });
      }
    }
    artifacts.push({ targetPath, data: await readFile(staged) });
    return artifacts;
  } finally {
    await removeStagingDirectory(stagingDir);
  }
}
