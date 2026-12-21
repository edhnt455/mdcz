import { access, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { CrawlerProvider } from "@mdcz/runtime/crawler";
import { MaintenanceRuntime, parseNfoSnapshot } from "@mdcz/runtime/maintenance";
import { NetworkClient } from "@mdcz/runtime/network";
import type { AggregationService } from "@mdcz/runtime/scrape";
import {
  applyPosterTagBadgesIfNeeded,
  DownloadManager,
  FileOrganizer,
  hashPosterFile,
  MemoryImageHostCooldownStore,
  NfoGenerator,
} from "@mdcz/runtime/scrape";
import { configurationSchema } from "@mdcz/shared/config";
import { Website } from "@mdcz/shared/enums";
import type { MaintenanceActiveSessionSnapshot } from "@mdcz/shared/maintenanceTasks";
import type { CrawlerData, MaintenancePresetId } from "@mdcz/shared/types";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  closeTestServers,
  createTempRoot,
  createTestAggregation,
  createTestLibrary,
  createTestPngBytes,
  createTestServer,
  loginAsAdmin,
  startTestImageServer,
} from "./app.testSupport";
import type { ServerConfigService } from "./services/configService";

type TestFastify = Awaited<ReturnType<typeof createTestServer>>["fastify"];

const writeMaintenanceInput = async (root: string, number: string, title: string): Promise<void> => {
  await writeFile(join(root, `${number}.mp4`), "video");
  await writeFile(
    join(root, `${number}.nfo`),
    new NfoGenerator().buildXml({
      title,
      number,
      actors: ["Actor M"],
      genres: ["Drama"],
      scene_images: [],
      website: Website.JAVDB,
    }),
  );
};

const organizedLibrary = { folderTemplate: "{number}", fileTemplate: "{number}" };

const startMaintenancePreview = async (
  fastify: TestFastify,
  token: string,
  { rootId, libraryId }: { rootId: string; libraryId: string },
  presetId: MaintenancePresetId,
  relativePaths: string[],
) => {
  const startResponse = await fastify.inject({
    method: "POST",
    url: "/trpc/maintenance.start",
    headers: { authorization: `Bearer ${token}` },
    payload: {
      rootId,
      presetId,
      libraryId,
      refs: relativePaths.map((relativePath) => ({ rootId, relativePath })),
    },
  });
  expect(startResponse.statusCode, startResponse.body).toBe(200);
  const sessionId = startResponse.json().result.data.sessionId as string;
  const session = await waitForMaintenanceSession(fastify, token, sessionId, "preview", "completed");
  return { session, sessionId };
};

const readMaintenanceSession = async (fastify: TestFastify, token: string) => {
  const response = await fastify.inject({
    method: "GET",
    url: "/trpc/maintenance.getActiveSession",
    headers: { authorization: `Bearer ${token}` },
  });
  expect(response.statusCode).toBe(200);
  return response.json().result.data as MaintenanceActiveSessionSnapshot | null;
};

const waitForMaintenanceSession = async (
  fastify: TestFastify,
  token: string,
  sessionId: string,
  phase: "preview" | "apply",
  status: "paused" | "completed" | "failed",
): Promise<MaintenanceActiveSessionSnapshot> => {
  let session: MaintenanceActiveSessionSnapshot | null = null;
  await expect
    .poll(async () => {
      session = await readMaintenanceSession(fastify, token);
      return session?.id === sessionId ? session : null;
    })
    .toMatchObject({ phase, status });
  if (!session) throw new Error(`Maintenance session disappeared: ${sessionId}`);
  return session;
};

const createMaintenanceRuntime = (
  config: ServerConfigService,
  aggregationService: AggregationService,
  downloadAll: DownloadManager["downloadAll"] = async () => ({ sceneImages: [], downloaded: [] }),
): MaintenanceRuntime =>
  new MaintenanceRuntime({
    aggregationService,
    config,
    downloadManager: {
      downloadAll,
    } as never,
    fileOrganizer: new FileOrganizer(),
    nfoGenerator: new NfoGenerator(),
    signalService: {
      setProgress: () => undefined,
      showLogText: () => undefined,
    },
    translateService: {
      translateCrawlerData: async (data: CrawlerData) => ({ data, error: null }),
    } as never,
  });

afterEach(async () => {
  await closeTestServers();
});

beforeEach(() => {
  (
    globalThis as typeof globalThis & {
      __mdczImpitMock?: { fetch: (url: string, init?: RequestInit) => Promise<Response> };
    }
  ).__mdczImpitMock = {
    fetch: (url, init) => fetch(url, init),
  };
});

describe("buildServer maintenance integration", () => {
  it.each([
    "files",
    "missing",
  ] as const)("validates maintenance directories before starting a session (%s)", async (kind) => {
    const directory = await createTempRoot("maintenance-directory");
    const source = join(directory, "source");
    if (kind !== "missing") await mkdir(source);
    if (kind === "files") {
      await writeMaintenanceInput(source, "ABC-123", "Local movie");
      await writeFile(join(source, "DEF-456.mp4"), "video without NFO");
      await writeFile(join(source, "holiday-video.mp4"), "video without number or NFO");
    }
    const { fastify, services } = await createTestServer();
    const token = await loginAsAdmin(fastify);
    const response = await fastify.inject({
      method: "POST",
      url: "/trpc/maintenance.start",
      headers: { authorization: `Bearer ${token}` },
      payload: { source: { kind: "directory", scanDir: source, recursive: true }, presetId: "import_local" },
    });
    if (kind === "missing") {
      expect(response.statusCode).toBe(400);
      expect(response.body).toContain("目录不存在或无法访问");
      expect(await services.maintenance.getActiveSession()).toBeNull();
      return;
    }
    expect(response.statusCode).toBe(200);
    const sessionId = response.json().result.data.sessionId;
    await expect.poll(async () => (await services.maintenance.getActiveSession())?.status).toBe("completed");
    const session = await services.maintenance.getActiveSession();
    expect(session).toMatchObject({
      id: sessionId,
      phase: "preview",
      totalEntries: 3,
      directoryScope: { scanDir: source, recursive: true },
    });
    expect(session?.refs.map((ref) => ref.relativePath).sort()).toEqual([
      "ABC-123.mp4",
      "DEF-456.mp4",
      "holiday-video.mp4",
    ]);
    expect(session?.previews.every((preview) => preview.status === "ready")).toBe(true);
    const before = await Promise.all(
      (await readdir(source)).sort().map(async (name) => [name, await readFile(join(source, name), "utf8")]),
    );
    const applied = await fastify.inject({
      method: "POST",
      url: "/trpc/maintenance.execute",
      headers: { authorization: `Bearer ${token}` },
      payload: { sessionId, confirmationToken: `maintenance:${sessionId}` },
    });
    expect(applied.statusCode).toBe(200);
    const completed = await waitForMaintenanceSession(fastify, token, sessionId, "apply", "completed");
    expect(completed).toMatchObject({ successCount: 3, failedCount: 0 });
    const { library } = (await services.persistence.getState()).repositories;
    expect(library.summary({})).toMatchObject({ total: 3, issues: { noNfo: 2, missingSynopsis: 3 } });
    expect(
      await Promise.all(
        (await readdir(source)).sort().map(async (name) => [name, await readFile(join(source, name), "utf8")]),
      ),
    ).toEqual(before);
  });
  it("creates exactly one preview per selected ref", async () => {
    const root = await createTempRoot("maintenance-two-selected-root");
    await writeMaintenanceInput(root, "ABC-201", "Local Title ABC-201");
    await writeMaintenanceInput(root, "ABC-202", "Local Title ABC-202");
    await writeMaintenanceInput(root, "ABC-203", "Local Title ABC-203");
    const { fastify } = await createTestServer();
    const token = await loginAsAdmin(fastify);
    const { rootId, libraryId } = await createTestLibrary(fastify, token, root);
    const emptySelection = await fastify.inject({
      method: "POST",
      url: "/trpc/maintenance.start",
      headers: { authorization: `Bearer ${token}` },
      payload: { rootId, presetId: "local_organize", libraryId, refs: [] },
    });
    const startResponse = await fastify.inject({
      method: "POST",
      url: "/trpc/maintenance.start",
      headers: { authorization: `Bearer ${token}` },
      payload: {
        rootId,
        presetId: "local_organize",
        libraryId,
        refs: ["ABC-201.mp4", "ABC-203.mp4"].map((relativePath) => ({ rootId, relativePath })),
      },
    });
    const sessionId = startResponse.json().result.data.sessionId as string;
    const session = await waitForMaintenanceSession(fastify, token, sessionId, "preview", "completed");
    expect(emptySelection.statusCode).toBe(400);
    expect(session.previews.map((item) => item.relativePath)).toEqual(["ABC-201.mp4", "ABC-203.mp4"]);
  });

  it("re-merges stored site results with the current field priorities without crawling", async () => {
    const root = await createTempRoot("maintenance-remerge-root");
    await writeMaintenanceInput(root, "ABC-500", "Local Title ABC-500");
    const { fastify, services } = await createTestServer();
    const token = await loginAsAdmin(fastify);
    const library = await createTestLibrary(fastify, token, root);
    await services.config.update({
      translate: { enableTranslation: false },
      aggregation: { fieldPriorities: { title: [Website.OFFICIAL, Website.DMM] } },
    });
    const siteData = (website: Website, title: string) => ({
      number: "ABC-500",
      title,
      actors: ["Actor M"],
      genres: [],
      scene_images: [],
      website,
      thumb_url: "https://example.com/abc-500.jpg",
    });
    (await services.persistence.getState()).repositories.siteResults.record("ABC-500", [
      { site: Website.DMM, status: "success", elapsedMs: 1, data: siteData(Website.DMM, "DMM Title Actor M") },
      { site: Website.OFFICIAL, status: "success", elapsedMs: 1, data: siteData(Website.OFFICIAL, "Official Title") },
    ]);
    const crawl = vi.spyOn(CrawlerProvider.prototype, "crawl");

    const { session, sessionId } = await startMaintenancePreview(fastify, token, library, "remerge", ["ABC-500.mp4"]);
    expect(session.previews[0].fieldDiffs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ field: "title", oldValue: "Local Title ABC-500", newValue: "Official Title" }),
      ]),
    );
    const applied = await fastify.inject({
      method: "POST",
      url: "/trpc/maintenance.execute",
      headers: { authorization: `Bearer ${token}` },
      payload: { sessionId, confirmationToken: `maintenance:${sessionId}` },
    });
    expect(applied.statusCode).toBe(200);
    await waitForMaintenanceSession(fastify, token, sessionId, "apply", "completed");
    expect(await readFile(join(root, "ABC-500.nfo"), "utf8")).toContain("<title>Official Title</title>");
    expect(crawl).not.toHaveBeenCalled();
  });

  it("redraws registered posters offline, preserves manual replacements and restores the original when disabled", async () => {
    const directory = await createTempRoot("maintenance-poster-badge-base");
    const { fastify, services } = await createTestServer();
    const token = await loginAsAdmin(fastify);
    const library = await createTestLibrary(fastify, token, directory);
    const generator = new NfoGenerator();
    const { repositories } = await services.persistence.getState();
    const initial = configurationSchema.parse({
      download: {
        tagBadges: true,
        tagBadgeItems: [{ condition: "censored", corner: "topLeft" }],
      },
    });
    const base = await sharp({ create: { width: 400, height: 600, channels: 3, background: "#157060" } })
      .jpeg()
      .toBuffer();
    const manual = await sharp({ create: { width: 400, height: 600, channels: 3, background: "#1010a0" } })
      .jpeg()
      .toBuffer();
    const fixtures = await Promise.all(
      ["ABC-601", "ABC-602", "ABC-603"].map(async (number, index) => {
        const fileName = `${number}.mp4`;
        const filePath = join(directory, fileName);
        const posterName = `${number}-poster.jpg`;
        const poster = join(directory, posterName);
        const nfoPath = join(directory, `${number}.nfo`);
        const crawlerData: CrawlerData = {
          title: number,
          number,
          poster_url: posterName,
          thumb_url: index === 0 ? `${number}-thumb.jpg` : undefined,
          actors: [],
          genres: [],
          scene_images: [],
          website: Website.DMM,
        };
        await Promise.all([writeFile(filePath, "video"), writeFile(poster, base)]);
        if (index === 0) await writeFile(join(directory, `${number}-thumb.jpg`), base);
        const assets =
          index === 2
            ? { poster, sceneImages: [], downloaded: [] }
            : await applyPosterTagBadgesIfNeeded({
                assets: { poster, sceneImages: [], downloaded: [poster] },
                crawlerData,
                config: initial,
                dataDir: directory,
                fileInfo: { filePath, fileName, number, extension: ".mp4", isSubtitled: false },
                logger: {
                  warn: (message) => {
                    throw new Error(message);
                  },
                },
              });
        const xml = generator.buildXml(crawlerData, { assets });
        // Pre-upgrade NFOs stored their badge stamp as an attribute.
        const legacy = xml.replace(
          /<poster_record sha256="([a-f0-9]+)">[^<]*<\/poster_record>/u,
          '<poster_record sha256="$1" base_sha256="$1" stamp="legacy"/>',
        );
        if (index < 2) expect(legacy).toContain('stamp="legacy"');
        await writeFile(nfoPath, legacy);
        if (index === 0) await writeFile(join(directory, ".ABC-601-poster.mdcz-base.jpg"), base);
        if (index === 1) await writeFile(poster, manual);
        repositories.siteResults.record(number, [
          { site: Website.DMM, status: "success", elapsedMs: 1, data: crawlerData },
        ]);
        return { fileName, poster, nfoPath, original: await readFile(poster) };
      }),
    );
    await services.config.update({
      translate: { enableTranslation: false },
      download: {
        tagBadges: true,
        tagBadgeItems: [{ condition: "censored", corner: "bottomRight" }],
        nfoNaming: "filename",
      },
    });
    const crawl = vi.spyOn(CrawlerProvider.prototype, "crawl");
    const download = vi.spyOn(NetworkClient.prototype, "download");
    const apply = async (sessionId: string) => {
      const response = await fastify.inject({
        method: "POST",
        url: "/trpc/maintenance.execute",
        headers: { authorization: `Bearer ${token}` },
        payload: { sessionId, confirmationToken: `maintenance:${sessionId}` },
      });
      expect(response.statusCode, response.body).toBe(200);
      return await waitForMaintenanceSession(fastify, token, sessionId, "apply", "completed");
    };
    const { session, sessionId } = await startMaintenancePreview(
      fastify,
      token,
      library,
      "remerge",
      fixtures.map((file) => file.fileName),
    );
    expect(session.previews.map((preview) => [preview.relativePath, preview.posterRedraw])).toEqual([
      ["ABC-601.mp4", "redraw"],
      ["ABC-602.mp4", "kept"],
      ["ABC-603.mp4", "kept"],
    ]);
    await apply(sessionId);
    expect(await readFile(fixtures[0].poster)).not.toEqual(fixtures[0].original);
    expect(parseNfoSnapshot(await readFile(fixtures[0].nfoPath, "utf8")).localState?.posterRecord?.stamp).toBeTruthy();
    expect(await readFile(fixtures[1].poster)).toEqual(manual);
    expect(await readFile(fixtures[2].poster)).toEqual(base);
    const published = (await repositories.library.listEntries({ query: "ABC-601" }))[0];
    expect(published.assets).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: "poster-base", published: true })]),
    );

    await services.config.update({ download: { tagBadges: false } });
    const disabled = await startMaintenancePreview(fastify, token, library, "remerge", [fixtures[0].fileName]);
    expect(disabled.session.previews[0].posterRedraw).toBe("redraw");
    await apply(disabled.sessionId);
    expect(await sharp(fixtures[0].poster).raw().toBuffer()).toEqual(await sharp(base).raw().toBuffer());
    const record = parseNfoSnapshot(await readFile(fixtures[0].nfoPath, "utf8")).localState?.posterRecord;
    expect(record).toMatchObject({ stamp: "", sha256: await hashPosterFile(fixtures[0].poster) });
    expect(await readFile(join(directory, ".ABC-601-poster.mdcz-base.jpg"))).toEqual(base);
    expect(crawl).not.toHaveBeenCalled();
    expect(download).not.toHaveBeenCalled();
  });

  it("exposes paused and resumed previews through HTTP", async () => {
    const root = await createTempRoot("maintenance-pause-resume-root");
    await writeMaintenanceInput(root, "ABC-211", "Local Title ABC-211");
    await writeMaintenanceInput(root, "ABC-212", "Local Title ABC-212");
    let firstCallStarted!: () => void;
    let releaseFirstCall!: () => void;
    const started = new Promise<void>((resolve) => {
      firstCallStarted = resolve;
    });
    const blocked = new Promise<void>((resolve) => {
      releaseFirstCall = resolve;
    });
    let firstPreview = true;
    const { fastify } = await createTestServer({
      createMaintenanceRuntime: (config) => {
        const runtime = createMaintenanceRuntime(
          config,
          createTestAggregation("https://example.com/maintenance.png") as AggregationService,
        );
        const createSession = runtime.createSession.bind(runtime);
        runtime.createSession = async (sessionInput) => {
          const sessionRuntime = await createSession(sessionInput);
          const previewMovie = sessionRuntime.previewMovie.bind(sessionRuntime);
          sessionRuntime.previewMovie = async (input) => {
            if (firstPreview) {
              firstPreview = false;
              firstCallStarted();
              await blocked;
            }
            return await previewMovie(input);
          };
          return sessionRuntime;
        };
        return runtime;
      },
    });
    const token = await loginAsAdmin(fastify);
    const { rootId, libraryId } = await createTestLibrary(fastify, token, root);
    const startResponse = await fastify.inject({
      method: "POST",
      url: "/trpc/maintenance.start",
      headers: { authorization: `Bearer ${token}` },
      payload: {
        rootId,
        presetId: "local_organize",
        libraryId,
        refs: ["ABC-211.mp4", "ABC-212.mp4"].map((relativePath) => ({ rootId, relativePath })),
      },
    });
    const sessionId = startResponse.json().result.data.sessionId as string;
    await started;
    const blockedScrape = await fastify.inject({
      method: "POST",
      url: "/trpc/scrape.start",
      headers: { authorization: `Bearer ${token}` },
      payload: { executionMode: "single", libraryId, refs: [{ rootId, relativePath: "ABC-211.mp4" }] },
    });
    expect(blockedScrape.statusCode).toBe(409);
    const pauseResponsePromise = fastify.inject({
      method: "POST",
      url: "/trpc/maintenance.pause",
      headers: { authorization: `Bearer ${token}` },
      payload: { sessionId },
    });
    await waitForMaintenanceSession(fastify, token, sessionId, "preview", "paused");
    const pausedScrape = await fastify.inject({
      method: "POST",
      url: "/trpc/scrape.start",
      headers: { authorization: `Bearer ${token}` },
      payload: { executionMode: "single", libraryId, refs: [{ rootId, relativePath: "ABC-211.mp4" }] },
    });
    expect(pausedScrape.statusCode).toBe(409);
    releaseFirstCall();
    const pauseResponse = await pauseResponsePromise;
    expect(pauseResponse.statusCode).toBe(200);

    const resumeResponse = await fastify.inject({
      method: "POST",
      url: "/trpc/maintenance.resume",
      headers: { authorization: `Bearer ${token}` },
      payload: { sessionId },
    });
    expect(resumeResponse.statusCode).toBe(200);
    const completed = await waitForMaintenanceSession(fastify, token, sessionId, "preview", "completed");
    expect(completed.previews.map((item) => item.relativePath)).toEqual(["ABC-211.mp4", "ABC-212.mp4"]);
  });

  it("imports every part's MDCx NFOs and poster untouched, then organizes them without leftovers", async () => {
    const root = await createTempRoot("maintenance-selected-root");
    const parts = ["ABC-225-cd1", "ABC-225-cd2"];
    const nfo =
      "<movie><title>Local Title ABC-225</title><num>ABC-225</num><javdbsearchid>ABC-225</javdbsearchid></movie>";
    await writeFile(join(root, "movie.nfo"), nfo);
    for (const part of parts) {
      await writeFile(join(root, `${part}.mp4`), "video");
      await writeFile(join(root, `${part}.nfo`), nfo);
      await writeFile(join(root, `${part}-poster.jpg`), `poster ${part}`);
    }
    const snapshotFiles = async () =>
      Promise.all(
        (await readdir(root, { withFileTypes: true }))
          .filter((entry) => entry.isFile())
          .map((entry) => entry.name)
          .sort()
          .map(async (name) => [name, await readFile(join(root, name), "utf8")] as const),
      );
    const before = await snapshotFiles();
    const { fastify, services } = await createTestServer();
    const token = await loginAsAdmin(fastify);
    const library = await createTestLibrary(fastify, token, root, organizedLibrary);
    const { rootId } = library;

    const startResponse = await fastify.inject({
      method: "POST",
      url: "/trpc/maintenance.start",
      headers: { authorization: `Bearer ${token}` },
      payload: {
        rootId,
        presetId: "import_local",
        refs: parts.map((part) => ({ rootId, relativePath: `${part}.mp4` })),
      },
    });
    expect(startResponse.statusCode).toBe(200);
    const sessionId = startResponse.json().result.data.sessionId as string;
    const session = await waitForMaintenanceSession(fastify, token, sessionId, "preview", "completed");

    expect(session.previews).toHaveLength(1);
    expect(session.previews[0]).toMatchObject({
      relativePath: "ABC-225-cd1.mp4",
      status: "ready",
      proposedCrawlerData: { number: "ABC-225", title: "Local Title ABC-225" },
    });

    await fastify.inject({
      method: "POST",
      url: "/trpc/maintenance.execute",
      headers: { authorization: `Bearer ${token}` },
      payload: { sessionId, confirmationToken: `maintenance:${sessionId}` },
    });
    const applied = await waitForMaintenanceSession(fastify, token, sessionId, "apply", "completed");
    expect(applied.currentBatch?.items[0]).toMatchObject({ status: "success" });
    const fileId = session.previews[0]?.movieGroup?.files[0]?.fileId;
    if (!fileId) throw new Error("Import preview has no movie file");
    const { repositories } = await services.persistence.getState();
    const entry = await repositories.library.getEntryByFileId(fileId);
    expect(entry).toMatchObject({ number: "ABC-225", title: "Local Title ABC-225" });
    expect(
      entry.assets
        .filter((asset) => asset.kind === "nfo" || asset.kind === "poster")
        .map(({ kind, relativePath, published }) => ({ kind, relativePath, published }))
        .sort((left, right) => `${left.kind}${left.relativePath}`.localeCompare(`${right.kind}${right.relativePath}`)),
    ).toEqual([
      ...parts.map((part) => ({ kind: "nfo", relativePath: `${part}.nfo`, published: true })),
      { kind: "nfo", relativePath: "movie.nfo", published: true },
      ...parts.map((part) => ({ kind: "poster", relativePath: `${part}-poster.jpg`, published: true })),
    ]);
    expect(await snapshotFiles()).toEqual(before);

    const organize = await startMaintenancePreview(
      fastify,
      token,
      library,
      "local_organize",
      parts.map((part) => `${part}.mp4`),
    );
    await fastify.inject({
      method: "POST",
      url: "/trpc/maintenance.execute",
      headers: { authorization: `Bearer ${token}` },
      payload: { sessionId: organize.sessionId, confirmationToken: `maintenance:${organize.sessionId}` },
    });
    await waitForMaintenanceSession(fastify, token, organize.sessionId, "apply", "completed");
    expect(await readdir(root)).toEqual(["JAV_output"]);
    expect((await readdir(join(root, "JAV_output", "ABC-225"))).filter((name) => name.endsWith(".jpg"))).toHaveLength(
      1,
    );
  });

  it.each([
    "incoming",
    "organized",
    "nested-root",
  ] as const)("reorganizes the selected layout and preserves named assets (%s)", async (location) => {
    const parent = await createTempRoot("maintenance-organize-root");
    const root = location === "nested-root" ? join(parent, "JAV_output") : parent;
    const sourceRelative =
      location === "incoming" ? "" : location === "organized" ? "JAV_output/Old/ABC-125" : "Old/ABC-125";
    const sourceDir = join(root, sourceRelative);
    const outputPath = location === "nested-root" ? root : join(root, "JAV_output");
    await mkdir(sourceDir, { recursive: true });
    await writeFile(join(sourceDir, "ABC-125.mp4"), "video");
    await writeFile(join(sourceDir, "ABC-125.en.srt"), "subtitle");
    await writeFile(join(sourceDir, "ABC-125-poster.jpg"), "original poster");
    await writeFile(
      join(sourceDir, "ABC-125.nfo"),
      new NfoGenerator().buildXml(
        {
          number: "ABC-125",
          title: "Local Title ABC-125",
          studio: "S",
          actors: [],
          genres: [],
          scene_images: [],
          website: Website.JAVDB,
        },
        { assets: { poster: "ABC-125-poster.jpg", sceneImages: [], downloaded: [] } },
      ),
    );
    const { fastify, services } = await createTestServer();
    const token = await loginAsAdmin(fastify);
    const librarySettings = {
      name: "Library",
      sourcePath: root,
      outputPath,
      placement: "move",
      folderTemplate: "{studio}/{number}",
      fileTemplate: "{number}_new",
    } as const;
    const library = await createTestLibrary(fastify, token, root, librarySettings);
    await services.config.update({ naming: { assetNamingMode: "followVideo" }, download: { nfoNaming: "filename" } });
    const relativePath = join(sourceRelative, "ABC-125.mp4").replaceAll("\\", "/");
    const actorDir = join(sourceDir, ".actors");
    const targetDir = join(outputPath, "S", "ABC-125");
    const sharedPhoto = join(actorDir, "Shared.jpg");
    const exclusivePhoto = join(actorDir, "Exclusive.jpg");
    const remainingDir = location === "incoming" ? sourceDir : join(root, "elsewhere");
    const remainingVideo = join(remainingDir, "XYZ-126.mp4");
    const remainingNfo = join(remainingDir, "XYZ-126.nfo");
    const remainingXml = `<movie><title>Other</title><actor><name>Shared</name><thumb>${relative(remainingDir, sharedPhoto).replaceAll("\\", "/")}</thumb></actor></movie>`;
    const { repositories } = await services.persistence.getState();
    if (location !== "nested-root") {
      await mkdir(actorDir);
      await mkdir(remainingDir, { recursive: true });
      await writeFile(sharedPhoto, "shared photo");
      await writeFile(exclusivePhoto, "exclusive photo");
      await writeFile(remainingVideo, "other movie");
      await writeFile(remainingNfo, remainingXml);
      const asset = (kind: string, path: string) => {
        const relativePath = relative(root, path).replaceAll("\\", "/");
        return { kind, rootId: library.rootId, relativePath, uri: relativePath, published: true };
      };
      const claimedTarget = join(targetDir, ".actors", "Exclusive.jpg");
      const remainingAssets = [asset("nfo", remainingNfo), asset("actor", sharedPhoto)];
      if (location === "organized") {
        await mkdir(join(targetDir, ".actors"), { recursive: true });
        await writeFile(claimedTarget, "other movie's target photo");
      }
      await repositories.library.upsertEntry({
        movie: {
          id: "leaving-movie",
          assets: [
            asset("nfo", join(sourceDir, "ABC-125.nfo")),
            asset("poster", join(sourceDir, "ABC-125-poster.jpg")),
            asset("actor", exclusivePhoto),
            ...(location === "incoming" ? [asset("actor", sharedPhoto)] : []),
          ],
        },
        files: [{ rootId: library.rootId, rootRelativePath: relativePath }],
      });
      await repositories.library.upsertEntry({
        movie: {
          id: "remaining-movie",
          assets: [...remainingAssets, ...(location === "organized" ? [asset("actor", claimedTarget)] : [])],
        },
        files: [{ rootId: library.rootId, rootRelativePath: relative(root, remainingVideo).replaceAll("\\", "/") }],
      });
      if (location === "organized") {
        const preview = await startMaintenancePreview(fastify, token, library, "local_organize", [relativePath]);
        const result = await fastify.inject({
          method: "POST",
          url: "/trpc/maintenance.execute",
          headers: { authorization: `Bearer ${token}` },
          payload: { sessionId: preview.sessionId, confirmationToken: `maintenance:${preview.sessionId}` },
        });
        expect(result.statusCode).toBe(200);
        const conflict = await waitForMaintenanceSession(fastify, token, preview.sessionId, "apply", "failed");
        expect(conflict.currentBatch?.items[0]).toMatchObject({
          status: "skipped",
          error: expect.stringContaining("其他影片仍在使用此演员照片"),
        });
        expect(await readFile(claimedTarget, "utf8")).toBe("other movie's target photo");
        expect(await readFile(exclusivePhoto, "utf8")).toBe("exclusive photo");
        expect(await readFile(join(sourceDir, "ABC-125.mp4"), "utf8")).toBe("video");
        await rm(targetDir, { recursive: true });
        await repositories.library.upsertEntry({
          movie: { id: "remaining-movie", assets: remainingAssets },
          files: [],
        });
      }
    }
    const { session, sessionId } = await startMaintenancePreview(fastify, token, library, "local_organize", [
      relativePath,
    ]);
    // The approved preview fixed the target, so later template edits must not change where it publishes.
    await services.libraries.update(library.libraryId, { ...librarySettings, fileTemplate: "{number}_unexpected" });
    const applyResponse = await fastify.inject({
      method: "POST",
      url: "/trpc/maintenance.execute",
      headers: { authorization: `Bearer ${token}` },
      payload: { sessionId, confirmationToken: `maintenance:${sessionId}` },
    });
    const appliedSession = await waitForMaintenanceSession(fastify, token, sessionId, "apply", "completed");
    const libraryResponse = await fastify.inject({
      method: "POST",
      url: "/trpc/library.list",
      headers: { authorization: `Bearer ${token}` },
      payload: { query: "ABC-125", pageSize: 20 },
    });
    expect(session.previews[0]).toMatchObject({
      presetId: "local_organize",
      relativePath,
      status: "ready",
      proposedCrawlerData: { number: "ABC-125", title: "Local Title ABC-125" },
    });
    expect(applyResponse.statusCode).toBe(200);
    expect(applyResponse.json().result.data).toEqual({ sessionId });
    expect(appliedSession.currentBatch?.items[0]).toMatchObject({ status: "success" });
    expect(libraryResponse.json().result.data.entries[0]).toMatchObject({
      number: "ABC-125",
      title: "Local Title ABC-125",
    });
    const organizedVideo = join(targetDir, "ABC-125_new.mp4");
    const organizedNfo = join(targetDir, "ABC-125_new.nfo");
    await expect(access(organizedVideo)).resolves.toBeUndefined();
    await expect(access(organizedNfo)).resolves.toBeUndefined();
    await expect(readFile(join(targetDir, "ABC-125_new.en.srt"), "utf8")).resolves.toBe("subtitle");
    await expect(readFile(join(targetDir, "ABC-125_new-poster.jpg"), "utf8")).resolves.toBe("original poster");
    expect(await readFile(organizedNfo, "utf8")).toContain("ABC-125_new-poster.jpg");
    await expect(access(join(sourceDir, "ABC-125.en.srt"))).rejects.toMatchObject({ code: "ENOENT" });
    await expect(access(join(sourceDir, "ABC-125.mp4"))).rejects.toMatchObject({ code: "ENOENT" });
    await expect(access(join(sourceDir, "ABC-125-poster.jpg"))).rejects.toMatchObject({ code: "ENOENT" });
    await expect(access(join(sourceDir, "ABC-125.nfo"))).rejects.toMatchObject({ code: "ENOENT" });
    if (location !== "nested-root") {
      expect(await readFile(sharedPhoto, "utf8")).toBe("shared photo");
      expect(await readFile(remainingVideo, "utf8")).toBe("other movie");
      expect(await readFile(remainingNfo, "utf8")).toBe(remainingXml);
      const remaining = await repositories.library.getEntryById("remaining-movie");
      expect(remaining.assets).toContainEqual(
        expect.objectContaining({ kind: "actor", relativePath: relative(root, sharedPhoto).replaceAll("\\", "/") }),
      );
      await expect(access(exclusivePhoto)).rejects.toMatchObject({ code: "ENOENT" });
      expect(await readFile(join(targetDir, ".actors", "Exclusive.jpg"), "utf8")).toBe("exclusive photo");
      const leaving = await repositories.library.getEntryById("leaving-movie");
      const photos = leaving.assets.filter(({ kind }) => kind === "actor").map(({ relativePath }) => relativePath);
      const targetPhotos = ["Exclusive.jpg", ...(location === "incoming" ? ["Shared.jpg"] : [])];
      expect(photos.sort()).toEqual(
        targetPhotos.map((name) => relative(root, join(targetDir, ".actors", name)).replaceAll("\\", "/")).sort(),
      );
      if (location === "incoming")
        expect(await readFile(join(targetDir, ".actors", "Shared.jpg"), "utf8")).toBe("shared photo");
    }
  });

  it.each([
    "single",
    "multipart",
    "missing",
    "added",
    "metadata-changed",
    "conflict",
    "directory_conflict",
    "offline",
    "commit_failure",
  ] as const)("publishes the complete movie or preserves all files (%s)", async (scenario) => {
    const multipart = scenario !== "single";
    const root = await createTempRoot("maintenance-rebuild-root");
    await writeMaintenanceInput(root, "ABC-300", "Stale Local Title");
    const sourceNames = multipart ? ["ABC-300-CD1.mp4", "ABC-300-CD2.mp4"] : ["ABC-300.mp4"];
    if (multipart) {
      await rename(join(root, "ABC-300.mp4"), join(root, sourceNames[0]));
      await writeFile(join(root, sourceNames[1]), "second video");
    }
    await writeFile(join(root, "ABC-300-poster.jpg"), createTestPngBytes());

    const imageServer = await startTestImageServer();
    const aggregation = createTestAggregation(`${imageServer.url}/image.png`, {
      titlePrefix: "Remote Title",
      titleZhPrefix: "远程标题",
    }) as AggregationService;
    const aggregate = vi.spyOn(aggregation, "aggregate");
    const downloadAll = vi.fn(async () => ({ sceneImages: [] as string[], downloaded: [] as string[] }));
    const { fastify, services } = await createTestServer({
      createMaintenanceRuntime: (config) => createMaintenanceRuntime(config, aggregation, downloadAll),
    });
    const token = await loginAsAdmin(fastify);
    const library = await createTestLibrary(fastify, token, root, organizedLibrary);
    const { rootId } = library;
    await services.config.update({
      download: { generateNfo: true, downloadSceneImages: false, downloadTrailer: false },
      translate: { enableTranslation: false },
    });
    const state = await services.persistence.getState();
    for (const name of sourceNames)
      await state.repositories.library.upsertEntry({
        movie: {
          id: "maintenance-movie",
          assets: [
            { kind: "nfo", uri: "ABC-300.nfo", rootId, relativePath: "ABC-300.nfo", published: true },
            { kind: "poster", uri: "ABC-300-poster.jpg", rootId, relativePath: "ABC-300-poster.jpg", published: true },
          ],
        },
        files: [{ fileId: `maintenance-file:${name}`, rootId, rootRelativePath: name, assets: [] }],
      });
    const { session, sessionId } = await startMaintenancePreview(
      fastify,
      token,
      library,
      "rebuild_all",
      sourceNames.slice(-1),
    );
    expect(session.previews).toHaveLength(1);
    expect(session.previews[0]).toMatchObject({
      presetId: "rebuild_all",
      relativePath: sourceNames[0],
      status: "ready",
      proposedCrawlerData: { number: "ABC-300", title: "Remote Title ABC-300" },
    });
    expect(session.previews[0].pathDiff).toBeTruthy();
    expect(session.previews[0].affectedFiles).toHaveLength(sourceNames.length);
    const before = await state.repositories.library.getEntryById("maintenance-movie");
    if (scenario === "missing") await rm(join(root, sourceNames[1]));
    if (scenario === "added") {
      await writeFile(join(root, "ABC-300-CD3.mp4"), "third video");
      await state.repositories.library.upsertEntry({
        movie: { id: before.id },
        files: [{ fileId: "new-file", rootId, rootRelativePath: "ABC-300-CD3.mp4" }],
      });
    }
    if (scenario === "metadata-changed")
      await writeFile(join(root, "ABC-300-CD1.chs.srt"), "Subtitle downloaded after preview");
    if (scenario === "conflict") {
      await mkdir(join(root, "JAV_output", "ABC-300"), { recursive: true });
      await writeFile(join(root, "JAV_output", "ABC-300", sourceNames[0]), "occupied");
    }
    if (scenario === "directory_conflict") {
      const relativePath = "JAV_output/ABC-300/XYZ-999.mp4";
      await mkdir(join(root, "JAV_output", "ABC-300"), { recursive: true });
      await writeFile(join(root, relativePath), "other movie");
      await state.repositories.library.upsertEntry({
        movie: { id: "other-movie", number: "XYZ-999" },
        files: [{ rootId, rootRelativePath: relativePath }],
      });
    }
    if (scenario === "offline")
      await state.repositories.mediaRoots.upsert({
        ...(await state.repositories.mediaRoots.get(rootId)),
        hostPath: join(root, "offline"),
      });
    if (scenario === "commit_failure")
      vi.spyOn(state.repositories.library, "writeEntry").mockImplementation(() => {
        throw new Error("injected maintenance commit failure");
      });
    const originalFiles = await Promise.all(
      (await readdir(root, { recursive: true, withFileTypes: true }))
        .filter((entry) => entry.isFile())
        .map(async (entry) => {
          const path = join(entry.parentPath, entry.name);
          return { path, bytes: await readFile(path) };
        }),
    );

    const applyResponse = await fastify.inject({
      method: "POST",
      url: "/trpc/maintenance.execute",
      headers: { authorization: `Bearer ${token}` },
      payload: { sessionId, confirmationToken: `maintenance:${sessionId}` },
    });
    if (scenario === "offline") {
      expect(applyResponse.statusCode).toBe(500);
      await expect(readFile(join(root, sourceNames[0]), "utf8")).resolves.toBeTruthy();
      return;
    }
    expect(applyResponse.statusCode).toBe(200);
    expect(applyResponse.json().result.data).toEqual({ sessionId });
    const failed = scenario !== "single" && scenario !== "multipart";
    const appliedSession = await waitForMaintenanceSession(
      fastify,
      token,
      sessionId,
      "apply",
      failed ? "failed" : "completed",
    );
    if (failed) {
      expect(appliedSession.currentBatch?.items[0]).toMatchObject({
        status: scenario === "conflict" || scenario === "directory_conflict" ? "skipped" : "failed",
      });
      if (scenario === "directory_conflict")
        expect(appliedSession.currentBatch?.items[0]?.error).toContain("此输出目录已属于其他影片");
      if (scenario === "added" || scenario === "metadata-changed")
        expect(appliedSession.currentBatch?.items[0]?.error).toContain("请刷新维护预览后重试");
      const remainingFiles = (await readdir(root, { recursive: true, withFileTypes: true }))
        .filter((entry) => entry.isFile())
        .map((entry) => join(entry.parentPath, entry.name));
      expect(remainingFiles.sort()).toEqual(originalFiles.map((file) => file.path).sort());
      for (const file of originalFiles) expect(await readFile(file.path)).toEqual(file.bytes);
      if (scenario === "commit_failure")
        expect(await state.repositories.library.getEntryById(before.id)).toEqual(before);
      return;
    }
    expect(appliedSession.currentBatch?.items[0]).toMatchObject({ status: "success" });

    const organizedNfo = join(root, "JAV_output", "ABC-300", "ABC-300.nfo");
    for (const name of sourceNames) {
      await expect(access(join(root, "JAV_output", "ABC-300", name))).resolves.toBeUndefined();
      await expect(access(join(root, name))).rejects.toMatchObject({ code: "ENOENT" });
    }
    expect(aggregate).toHaveBeenCalledOnce();
    expect(downloadAll).toHaveBeenCalledOnce();
    expect(downloadAll).toHaveBeenCalledWith(
      expect.any(String),
      expect.any(Object),
      expect.any(Object),
      expect.any(Object),
      expect.objectContaining({
        assetDecisions: { thumb: "replace", poster: "replace", fanart: "replace" },
        forceReplace: { thumb: true, poster: true, fanart: true },
      }),
      expect.objectContaining({
        existingAssets: expect.objectContaining({ poster: join(root, "ABC-300-poster.jpg") }),
      }),
    );
    const refreshed = await state.repositories.library.getEntryById("maintenance-movie");
    expect(refreshed.files.map((file) => file.id).sort()).toEqual(
      sourceNames.map((name) => `maintenance-file:${name}`).sort(),
    );
    const organizedNfoContent = await readFile(organizedNfo, "utf8");
    expect(organizedNfoContent).toContain("Remote Title ABC-300");
    await expect(access(join(root, "ABC-300.nfo"))).resolves.toBeUndefined();
  });

  it("refreshes mirrored metadata while preserving video names and kept artwork", async () => {
    const root = await createTempRoot("maintenance-override-root");
    const metadataRoot = await createTempRoot("maintenance-refresh-metadata");
    const baseName = "ABC-400_LocalName";
    await writeFile(join(root, `${baseName}.mp4`), "video");

    const posterPath = join(metadataRoot, `${baseName}-poster.jpg`);
    const posterBytes = createTestPngBytes();
    await writeFile(posterPath, posterBytes);

    const imageServer = await startTestImageServer();
    const imageUrl = `${imageServer.url}/image.png`;
    await writeFile(
      join(metadataRoot, `${baseName}.nfo`),
      new NfoGenerator()
        .buildXml(
          {
            number: "ABC-400",
            title: "Local Title ABC-400",
            actors: [],
            genres: [],
            scene_images: [],
            website: Website.JAVDB,
            poster_source_url: imageUrl,
          },
          { assets: { poster: posterPath, sceneImages: [], downloaded: [] } },
        )
        .replace('type="javdb"', 'type="num"'),
    );
    const aggregation = createTestAggregation(`${imageServer.url}/image.png`, {
      titlePrefix: "Remote Title",
      titleZhPrefix: "远程标题",
    }) as AggregationService;
    const network = new NetworkClient();
    const download = vi.spyOn(network, "download");
    const manager = new DownloadManager(network, { imageHostCooldownStore: new MemoryImageHostCooldownStore() });
    const { fastify, services } = await createTestServer({
      createMaintenanceRuntime: (config) =>
        createMaintenanceRuntime(config, aggregation, manager.downloadAll.bind(manager)),
    });
    const token = await loginAsAdmin(fastify);
    const library = await createTestLibrary(fastify, token, root, {
      placement: "metadataOnly",
      outputPath: metadataRoot,
      fileTemplate: "{number}_Changed",
    });
    const { rootId } = library;
    await services.config.update({
      naming: { assetNamingMode: "followVideo" },
      translate: { enableTranslation: false },
      download: {
        downloadThumb: false,
        downloadFanart: false,
        downloadPoster: true,
        downloadSceneImages: false,
        downloadTrailer: false,
        nfoNaming: "filename",
      },
    });
    const state = await services.persistence.getState();
    const outputRoot = await services.mediaRoots.ensurePathRecord({ hostPath: metadataRoot });
    await state.repositories.library.upsertEntry({
      movie: {
        assets: [
          {
            kind: "nfo",
            uri: `${baseName}.nfo`,
            rootId: outputRoot.id,
            relativePath: `${baseName}.nfo`,
            published: true,
          },
          {
            kind: "poster",
            uri: `${baseName}-poster.jpg`,
            rootId: outputRoot.id,
            relativePath: `${baseName}-poster.jpg`,
            published: true,
          },
        ],
      },
      files: [
        {
          rootId,
          rootRelativePath: `${baseName}.mp4`,
          assets: [],
          fileId: `${rootId}:${baseName}.mp4`,
        },
      ],
    });
    const { session, sessionId } = await startMaintenancePreview(fastify, token, library, "refresh_metadata", [
      `${baseName}.mp4`,
    ]);
    expect(session.previews[0].pathDiff).toBeFalsy();
    expect(session.previews[0].fieldDiffs).toEqual(
      expect.arrayContaining([expect.objectContaining({ field: "title", oldValue: "Local Title ABC-400" })]),
    );
    const applied = await fastify.inject({
      method: "POST",
      url: "/trpc/maintenance.execute",
      headers: { authorization: `Bearer ${token}` },
      payload: { sessionId, confirmationToken: `maintenance:${sessionId}` },
    });
    expect(applied.statusCode).toBe(200);
    await waitForMaintenanceSession(fastify, token, sessionId, "apply", "completed");
    await expect(readFile(posterPath)).resolves.toEqual(posterBytes);
    await expect(readFile(join(root, `${baseName}.mp4`), "utf8")).resolves.toBe("video");
    expect(await readFile(join(metadataRoot, `${baseName}.nfo`), "utf8")).toContain("Remote Title ABC-400");
    expect(download).not.toHaveBeenCalled();
  });
});
