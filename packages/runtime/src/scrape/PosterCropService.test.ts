import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { configurationSchema } from "@mdcz/shared/config";
import { Website } from "@mdcz/shared/enums";
import sharp from "sharp";
import { expect, it, onTestFinished, vi } from "vitest";
import { parseNfoSnapshot } from "../maintenance/nfoSnapshot";
import { applyAmazonPosters } from "../tools/amazonPoster";
import { NfoGenerator } from "./nfo";
import { PosterCropService } from "./PosterCropService";
import { PosterWatermarkService } from "./PosterWatermarkService";
import { hashPosterFile } from "./posterBadges";

it("crops the clean cover and publishes the exact selected framing for later redraws", async () => {
  const root = await mkdtemp(join(tmpdir(), "mdcz-crop-badge-base-"));
  onTestFinished(async () => {
    await rm(root, { recursive: true, force: true });
  });
  const videoPath = join(root, "ABC-123.mp4");
  const thumb = join(root, "thumb.jpg");
  const poster = join(root, "poster.jpg");
  const nfoPaths = [join(root, "ABC-123.nfo"), join(root, "movie.nfo")];
  const config = configurationSchema.parse({
    download: {
      tagBadges: true,
      tagBadgeItems: [{ condition: "censored", corner: "topLeft" }],
    },
  });
  const generator = new NfoGenerator();
  const watermark = new PosterWatermarkService({ dataDir: root });
  const service = new PosterCropService(watermark);
  const cover = await sharp(
    Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" width="900" height="600"><path fill="blue" d="M0 0h450v600H0z"/><path fill="red" d="M450 0h450v600H450z"/></svg>',
    ),
  )
    .jpeg()
    .toBuffer();
  await Promise.all([writeFile(videoPath, "video"), writeFile(thumb, cover)]);
  const crawlerData = {
    title: "ABC-123",
    number: "ABC-123",
    actors: [],
    genres: [],
    scene_images: [],
    website: Website.DMM,
  };
  const assets = { thumb, sceneImages: [], downloaded: [thumb] };
  const xml = generator.buildXml(crawlerData, { assets });
  await Promise.all(nfoPaths.map((path) => writeFile(path, xml)));
  const library = {
    publicationSnapshot: () => ({
      files: [{ itemId: "movie", rootId: "root", relativePath: "ABC-123.mp4" }],
      assets: [],
    }),
    getEntryById: async () => ({ assets: [] }),
    writeEntry: vi.fn(() => "movie"),
  };
  const selection = { x: 0.5, y: 0, width: 4 / 9, height: 1 };
  const save = () =>
    service.save(
      videoPath,
      "fixed",
      selection,
      { thumb, poster },
      {
        library,
        movieId: "movie",
        roots: [{ id: "root", hostPath: root }],
        nfoPaths,
        configuration: config,
      },
    );
  const saved = await save();
  expect(saved.sourcePath).toBe(thumb);
  expect(await readFile(thumb)).toEqual(cover);
  const record = parseNfoSnapshot(await readFile(nfoPaths[0], "utf8")).localState?.posterRecord;
  if (!record) throw new Error("missing cropped poster record");
  expect(record.stamp).toBeTruthy();
  expect(parseNfoSnapshot(await readFile(nfoPaths[1], "utf8")).localState?.posterRecord).toEqual(record);
  expect(record.cut).toEqual({ source: "cover", crop: selection });
  const { data, info } = await sharp(poster).raw().toBuffer({ resolveWithObject: true });
  expect(info).toMatchObject({ width: 400, height: 600 });
  const center = (300 * 400 + 200) * info.channels;
  expect(data[center]).toBeGreaterThan(240);
  expect(data[center + 1]).toBeLessThan(10);
  expect(data[center + 2]).toBeLessThan(10);
  expect(library.writeEntry).toHaveBeenCalledWith(
    expect.objectContaining({
      assets: expect.arrayContaining([expect.objectContaining({ kind: "poster", published: true })]),
    }),
    [],
  );
  expect((await service.prepare(videoPath, "fixed", { thumb, poster }, record)).initialCrop).toEqual(selection);

  const url = "https://example.test/cover.jpg";
  const [result] = await applyAmazonPosters(
    {
      download: async (_, path) => {
        await writeFile(path, Buffer.concat([cover, Buffer.alloc(10000)]));
        return path;
      },
    },
    [{ nfoPath: nfoPaths[0], amazonPosterUrl: url }],
    {
      config,
      dataDir: root,
      roots: [{ id: "root", hostPath: root }],
      outputs: {
        publicationRoots: () => [{ id: "root", hostPath: root }],
        publicationSnapshot: () => ({
          ...library.publicationSnapshot(),
          assets: nfoPaths.map((path) => ({
            kind: "nfo",
            fileId: null,
            published: true,
            itemId: "movie",
            rootId: "root",
            relativePath: basename(path),
          })),
        }),
      },
      library,
    },
  );
  expect(result.success, result.error).toBe(true);
  const sha256 = await hashPosterFile(result.savedPosterPath);
  for (const path of nfoPaths)
    expect(parseNfoSnapshot(await readFile(path, "utf8")).localState?.posterRecord).toMatchObject({
      sha256,
      cut: { source: url },
      stamp: expect.stringContaining("censored"),
    });
});
