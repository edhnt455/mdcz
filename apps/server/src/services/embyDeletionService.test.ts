import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  createPersistenceDatabase,
  type EmbyDeletionEventRow,
  EmbyDeletionRepository,
  LibraryRepository,
  MediaRootRepository,
  PendingRepository,
  runMigrations,
  ScrapeRunRepository,
  SiteResultRepository,
} from "@mdcz/persistence";
import { mergeRuntimeConfig } from "@mdcz/runtime/config";
import type { MediaLibrary } from "@mdcz/runtime/library";
import { type Configuration, configurationSchema, type DeepPartial, defaultConfiguration } from "@mdcz/shared/config";
import type { EmbyDeletionNotification } from "@mdcz/shared/embyDeletion";
import { type MoviePilotFile, moviePilotResourceIdentity } from "@mdcz/shared/moviePilot";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTaskEventBus } from "../taskEvents";
import { EmbyDeletionService } from "./embyDeletionService";
import { readStrmBinding, StrmDeletionService } from "./strmDeletionService";

const cleanups: (() => Promise<void>)[] = [];
const storageId = "storage-8e3066cec5195687be28fc5f90bb2cbe";
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

const fixture = async (mode: "off" | "delete" | "observe" = "delete", cloud = false) => {
  const directory = await mkdtemp(path.join(tmpdir(), "mdcz-emby-delete-"));
  const output = path.join(directory, "Link");
  const source = path.join(directory, "Normal");
  await mkdir(output);
  await mkdir(source);
  let database = createPersistenceDatabase({ path: path.join(directory, "test.sqlite") });
  runMigrations(database);
  cleanups.push(async () => {
    database.close();
    await rm(directory, { force: true, recursive: true });
  });
  const root = await new MediaRootRepository(database).ensurePath(output);
  const mediaLibrary: MediaLibrary = {
    id: "library-1",
    createdAt: new Date(),
    updatedAt: new Date(),
    name: "AV",
    sourcePath: source,
    outputPath: output,
    folderTemplate: "{number}",
    fileTemplate: "{number}",
    placement: cloud ? "copy" : "move",
    automation: "off",
    discovery: "events",
    cloudPath: "",
    scanIntervalMinutes: 15,
  };
  let now = Date.now() + 1_000;
  const maintenance = { isBusy: false };
  const notifications = vi.fn();
  const taskEvents = createTaskEventBus();
  taskEvents.subscribe(notifications);
  const invalidateAvailability = vi.fn();
  const cloudFile: MoviePilotFile = {
    storage: storageId,
    type: "file",
    path: "/Media/AV/original.mp4",
    name: "original.mp4",
    fileid: "3545943398428968654",
    parent_fileid: "3545480291139191977",
    pickcode: "sample-pickcode",
    size: 123456,
  };
  const media: MoviePilotFile = {
    storage: storageId,
    type: "dir",
    path: "/Media/",
    name: "Media",
    fileid: "3296841631948340730",
    parent_fileid: "0",
  };
  const av: MoviePilotFile = {
    storage: storageId,
    type: "dir",
    path: "/Media/AV/",
    name: "AV",
    fileid: "3545480291139191977",
    parent_fileid: media.fileid,
  };
  const remote = {
    files: [cloudFile],
    loseAcknowledgement: false,
    rejectDeletion: false,
    deleteCalls: 0,
    listCalls: 0,
    failLists: false,
  };
  const fetcher = vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(String(input));
    expect(url.origin).toBe("https://mp.test");
    expect(new Headers(init?.headers).get("X-API-KEY")).toBe("test-mp-token");
    if (url.pathname.endsWith("/storage/options"))
      return Response.json({ success: true, message: "", data: [{ id: storageId, type: "u115", name: "115" }] });
    const body = JSON.parse(String(init?.body)) as MoviePilotFile;
    expect(body.storage).toBe(storageId);
    if (url.pathname.endsWith("/storage/delete")) {
      remote.deleteCalls++;
      expect(remote.files).toContainEqual(body);
      if (remote.rejectDeletion) return Response.json({ success: false, message: "denied", data: null });
      remote.files = remote.files.filter((file) => file.fileid !== body.fileid);
      if (remote.loseAcknowledgement) throw new Error("Connection reset after deletion");
      return Response.json({ success: true, message: "", data: null });
    }
    expect(url.pathname).toBe("/api/v1/storage/list");
    remote.listCalls++;
    if (remote.failLists) return Response.json({ success: false, message: "storage unavailable", data: null });
    const rows = body.fileid === "0" ? [media] : body.fileid === media.fileid ? [av] : remote.files;
    expect(url.searchParams.has("page")).toBe(false);
    expect(url.searchParams.has("count")).toBe(false);
    const data = rows;
    return Response.json(
      { success: true, message: "", data },
      {
        headers: {
          "X-Total-Count": String(rows.length),
          "X-Result-Count": String(data.length),
        },
      },
    );
  });
  let configuration = defaultConfiguration;
  const dependencies = {
    persistence: { getState: async () => ({ database, repositories: {} as never }) },
    libraries: { list: async () => [{ ...mediaLibrary, placement: cloud ? "copy" : "move" } as MediaLibrary] },
    maintenance,
    taskEvents,
    invalidateAvailability,
    logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    now: () => now,
    config: {
      get: async () => configuration,
      update: async (patch: DeepPartial<Configuration>) => {
        configuration = configurationSchema.parse(mergeRuntimeConfig(configuration, patch));
        return configuration;
      },
    },
    moviePilotFetch: fetcher,
  };
  const createService = () => new EmbyDeletionService(dependencies);
  const service = createService();
  const token = mode === "off" ? "" : (await service.rotateSecret()).token;
  if (cloud)
    await service.configureMoviePilot({
      baseUrl: "https://mp.test",
      rootPath: "/Media/AV",
      storage: "u115",
      token: "test-mp-token",
    });
  await service.configure({ mode, serverId: mode === "off" ? "" : "emby-server", libraryIds: [mediaLibrary.id] });
  const addMovie = async (name = "ABC-123", movieId = "movie", files = [`${name}.mp4`]) =>
    await new LibraryRepository(database).upsertEntry({
      movie: {
        id: movieId,
        number: name,
        crawlerDataJson: JSON.stringify({ number: name }),
        assets: [{ kind: "poster", uri: `${name}.jpg`, rootId: root.id, relativePath: `${name}.jpg` }],
      },
      files: files.map((relativePath, index) => ({
        fileId: `${movieId}-${index}`,
        rootId: root.id,
        rootRelativePath: relativePath,
        size: 100,
        ...(cloud
          ? {
              retainedSourceIdentity: path.join(source, relativePath),
              strmSourceJson: JSON.stringify({
                sourcePath: path.join(source, relativePath),
                sha256: createHash("sha256")
                  .update("https://mp.test/api/v1/plugin/P115StrmHelper/redirect_url?pickcode=sample-pickcode\n")
                  .digest("hex"),
                resourceIdentity: moviePilotResourceIdentity(
                  "https://mp.test/api/v1/plugin/P115StrmHelper/redirect_url?pickcode=sample-pickcode",
                ),
              }),
            }
          : {}),
        assets: [
          { kind: "subtitle", uri: `${relativePath}.srt`, rootId: root.id, relativePath: `${relativePath}.srt` },
        ],
      })),
    });
  const notification = (
    relativePath = "ABC-123.mp4",
    overrides: Partial<EmbyDeletionNotification> = {},
  ): EmbyDeletionNotification => ({
    Event: "library.deleted",
    Date: new Date(now).toISOString(),
    Server: { Id: "emby-server" },
    Item: { Id: relativePath, Type: "Movie", IsFolder: false, Path: path.join(output, relativePath) },
    ...overrides,
  });
  const advance = async (target = service, elapsed = 6_000) => {
    now += elapsed;
    await target.runDue();
  };
  const count = (table: string) =>
    (database.sqlite.prepare(`SELECT count(*) AS count FROM ${table}`).get() as { count: number }).count;
  return {
    service,
    createService,
    addMovie,
    notification,
    advance,
    count,
    root,
    mediaLibrary,
    output,
    source,
    token,
    maintenance,
    remote,
    fetcher,
    notifications,
    logger: dependencies.logger,
    invalidateAvailability,
    get database() {
      return database;
    },
    get now() {
      return now;
    },
    repository: () => new EmbyDeletionRepository(database),
    events: () =>
      (
        database.sqlite.prepare("SELECT id FROM emby_deletion_events ORDER BY received_at DESC, id DESC").all() as {
          id: string;
        }[]
      ).map(({ id }) => new EmbyDeletionRepository(database).event(id) as EmbyDeletionEventRow),
    reopen: () => {
      database.close();
      database = createPersistenceDatabase({ path: path.join(directory, "test.sqlite") });
      runMigrations(database);
    },
  };
};

describe("Emby deletion sync", () => {
  it("atomically removes movie records, assets and pending work while retaining task history and disk sidecars", async () => {
    const f = await fixture();
    await f.addMovie();
    const pending = new PendingRepository(f.database);
    pending.upsert({
      kind: "uncensored",
      rootId: f.root.id,
      relativePath: "old.mp4",
      movieId: "movie",
      number: "ABC-123",
    });
    pending.upsert({ kind: "failed", rootId: f.root.id, relativePath: "ABC-123.mp4" });
    new SiteResultRepository(f.database).record("ABC-123", [{ site: "javdb", status: "success", elapsedMs: 1 }]);
    const runs = new ScrapeRunRepository(f.database);
    const run = await runs.create({
      libraryId: f.mediaLibrary.id,
      rootId: f.root.id,
      executionMode: "single",
      items: [{ ordinal: 0, rootId: f.root.id, relativePath: "source.mp4" }],
    });
    await runs.finalize({ runId: run.id, disposition: "failed" });
    await writeFile(path.join(f.output, "ABC-123.jpg"), "poster");
    await writeFile(path.join(f.source, "unrelated.mp4"), "source");
    const event = await f.service.accept(f.notification());
    expect(await f.service.accept(f.notification())).toMatchObject({ id: event.id, duplicate: true });
    expect(f.logger.info.mock.calls.filter(([message]) => message.includes(event.id))).toHaveLength(1);
    for (let i = 0; i < 25; i++)
      await f.service.accept(f.notification(`noise-${i}.mp4`, { Server: { Id: "other-server" } }));
    expect(
      f
        .repository()
        .jobs()
        .filter((entry) => entry.status === "pending")
        .map((entry) => entry.id),
    ).toEqual([event.id]);
    expect((await f.service.status()).counts).toEqual({ pending: 1, needs_review: 0 });
    await f.advance();
    expect(f.count("library_items")).toBe(1);
    await f.advance();
    for (const table of ["library_items", "library_item_files", "library_item_assets", "pending_items", "site_results"])
      expect(f.count(table)).toBe(0);
    expect(f.count("scrape_runs")).toBe(1);
    expect(await readFile(path.join(f.output, "ABC-123.jpg"), "utf8")).toBe("poster");
    expect(await readFile(path.join(f.source, "unrelated.mp4"), "utf8")).toBe("source");
    expect(f.invalidateAvailability).toHaveBeenCalledOnce();
    expect(f.notifications).toHaveBeenCalledWith({
      kind: "invalidate",
      resources: ["library", "pending"],
    });
    expect(f.repository().event(event.id)).toMatchObject({ status: "completed", result: "records_removed" });
    expect(
      f
        .repository()
        .jobs()
        .filter((entry) => entry.status === "pending" || entry.status === "needs_review"),
    ).toEqual([]);
    expect((await f.service.status()).counts).toEqual({ pending: 0, needs_review: 0 });
    expect(f.logger.info).toHaveBeenCalledWith(expect.stringContaining('"result":"records_removed"'));
  });

  it.each([
    "version",
    "movie",
    "pending",
  ] as const)("preserves shared metadata referenced by another %s", async (reference) => {
    const f = await fixture();
    await f.addMovie("ABC-123", "movie", reference === "version" ? ["ABC-123.mp4", "ABC-123-4K.mp4"] : undefined);
    if (reference === "movie") await f.addMovie("ABC-123", "another-movie", ["other.mp4"]);
    if (reference === "pending")
      new PendingRepository(f.database).upsert({
        kind: "failed",
        rootId: f.root.id,
        relativePath: "pending.mp4",
        number: "abc-123",
      });
    new SiteResultRepository(f.database).record("ABC-123", [{ site: "javdb", status: "success", elapsedMs: 1 }]);
    await f.service.accept(f.notification());
    await f.advance();
    await f.advance();
    expect(f.count("site_results")).toBe(1);
    expect(f.count("library_item_files")).toBe(reference === "pending" ? 0 : 1);
    if (reference === "version")
      expect(
        (await new LibraryRepository(f.database).getEntryById("movie")).files.map((file) => file.rootRelativePath),
      ).toEqual(["ABC-123-4K.mp4"]);
  });

  it.each([
    ["wrong server", "server_not_allowed"],
    ["wrong event", "event_not_supported"],
    ["episode", "item_not_a_movie_file"],
    ["folder", "item_not_a_movie_file"],
    ["missing date", "event_date_missing"],
    ["outside", "path_not_allowed"],
    ["traversal", "path_not_allowed"],
    ["unknown", "file_not_registered"],
    ["stale", "event_predates_file_record"],
    ["no path", "path_not_allowed"],
  ])("ignores %s notifications without removing records", async (kind, reason) => {
    const f = await fixture();
    await f.addMovie();
    const event = f.notification();
    if (!event.Item) throw new Error("Expected movie notification");
    if (kind === "wrong server") event.Server.Id = "other";
    if (kind === "wrong event") event.Event = "library.new";
    if (kind === "episode") event.Item.Type = "Episode";
    if (kind === "folder") event.Item.IsFolder = true;
    if (kind === "missing date") delete event.Date;
    if (kind === "outside") event.Item.Path = `${f.output}-other/ABC-123.mp4`;
    if (kind === "traversal") event.Item.Path = `${f.output}/../Link/ABC-123.mp4`;
    if (kind === "unknown") event.Item.Path = path.join(f.output, "unknown.mp4");
    if (kind === "stale") event.Date = new Date(f.now - 120_000).toISOString();
    if (kind === "no path") delete event.Item.Path;
    expect(await f.service.accept(event)).toMatchObject({ status: "ignored" });
    await f.advance();
    await f.advance();
    expect(f.count("library_items")).toBe(1);
    expect(f.events()[0]?.result).toBe(reason);
    expect(
      f
        .repository()
        .jobs()
        .filter((entry) => entry.status === "pending" || entry.status === "needs_review"),
    ).toEqual([]);
    expect(f.logger.info).toHaveBeenCalledWith(expect.stringContaining(`"result":"${reason}"`));
  });

  it.each(["observe", "existing", "reappeared", "updated"] as const)("retains records when %s", async (condition) => {
    const f = await fixture(condition === "observe" ? "observe" : "delete");
    await f.addMovie();
    if (condition === "existing") await writeFile(path.join(f.output, "ABC-123.mp4"), "video");
    await f.service.accept(f.notification());
    await f.advance();
    if (condition === "reappeared") await writeFile(path.join(f.output, "ABC-123.mp4"), "new video");
    if (condition === "updated")
      f.database.sqlite.prepare("UPDATE library_item_files SET updated_at = updated_at + 1").run();
    await f.advance();
    expect(f.count("library_items")).toBe(1);
    expect(f.events()[0]).toMatchObject({
      status: condition === "existing" || condition === "reappeared" ? "pending" : "ignored",
      result:
        condition === "observe"
          ? "would_remove_records"
          : condition === "updated"
            ? "file_record_changed"
            : "waiting_for_link_removal",
    });
    if (condition === "existing" || condition === "reappeared") {
      for (let i = 0; i < 9; i++) await f.advance();
      expect(f.events()[0]).toMatchObject({ status: "needs_review", result: "link_wait_timeout", attempts: 0 });
    }
  });

  it("recovers queued work after reopening the database and allows secret rotation independently of jobs", async () => {
    const f = await fixture();
    await f.addMovie();
    await f.service.assertToken(f.token);
    const payload = f.notification();
    const receipt = { id: "durable-receipt", receivedAt: Date.now() - 5000 };
    const accepted = await f.service.accept(payload, receipt);
    expect(await f.service.accept(payload, { ...receipt, id: "second-delivery" })).toMatchObject({
      id: accepted.id,
      duplicate: true,
    });
    await f.advance();
    f.reopen();
    const restarted = f.createService();
    expect(await restarted.accept(payload, receipt)).toMatchObject({ id: accepted.id, duplicate: true });
    const next = await restarted.rotateSecret();
    await expect(restarted.assertToken(f.token)).rejects.toThrow("Emby Webhook 凭证无效");
    await restarted.assertToken(next.token);
    await f.advance(restarted);
    expect(f.count("library_items")).toBe(0);
    expect(await restarted.accept(payload, receipt)).toMatchObject({ id: accepted.id, duplicate: true });
    expect(f.events()).toHaveLength(1);
    expect(JSON.stringify(await restarted.status())).not.toContain(next.token);
  });

  it("waits for live media tasks and never deletes records while they can publish", async () => {
    const f = await fixture();
    await f.addMovie();
    const runs = new ScrapeRunRepository(f.database);
    const run = await runs.create({
      libraryId: f.mediaLibrary.id,
      rootId: f.root.id,
      executionMode: "single",
      items: [],
    });
    await f.service.accept(f.notification());
    await f.advance();
    expect(f.events()[0]?.result).toBe("waiting_for_media_tasks");
    await runs.finalize({ runId: run.id, disposition: "failed" });
    await f.advance();
    f.maintenance.isBusy = true;
    await f.advance();
    expect(f.count("library_items")).toBe(1);
    f.maintenance.isBusy = false;
    await f.advance();
    expect(f.count("library_items")).toBe(0);
  });

  it("requires mount identity, stops retrying after repeated errors, and can be disabled with the mount offline", async () => {
    const f = await fixture();
    await f.addMovie();
    await f.service.accept(f.notification());
    await rm(path.join(f.output, ".mdcz-library-id"));
    for (let attempt = 0; attempt < 8; attempt++) {
      f.database.sqlite.prepare("UPDATE emby_deletion_events SET next_attempt_at = 0").run();
      await f.advance();
    }
    expect(f.events()[0]).toMatchObject({ status: "needs_review", attempts: 8 });
    expect(f.count("library_items")).toBe(1);
    await expect(
      f.service.configure({ mode: "delete", serverId: "emby-server", libraryIds: [f.mediaLibrary.id] }),
    ).rejects.toThrow("缺少媒体库身份标记");
    await rename(f.output, `${f.output}-offline`);
    expect(
      (await f.service.configure({ mode: "off", serverId: "emby-server", libraryIds: [f.mediaLibrary.id] })).settings
        .mode,
    ).toBe("off");
  });

  it("cancels old jobs when changing modes and reconciles only registered output files", async () => {
    const manual = await fixture("off", true);
    expect((await manual.createService().status()).settings).toEqual({
      mode: "off",
      serverId: "",
      libraryIds: [manual.mediaLibrary.id],
    });
    expect((await manual.service.status()).configured).toBe(false);
    expect(await readFile(path.join(manual.source, ".mdcz-library-id"), "utf8")).toMatch(/^mdcz:/u);
    manual.fetcher.mockClear();
    expect(await manual.service.bindSources()).toEqual({ verified: 0, unverified: 0 });
    expect(manual.fetcher).not.toHaveBeenCalled();
    await expect(
      manual.service.configure({ mode: "observe", serverId: "emby-server", libraryIds: [manual.mediaLibrary.id] }),
    ).rejects.toThrow("Webhook");
    const f = await fixture("observe");
    await f.addMovie();
    await writeFile(path.join(f.output, "unregistered.mp4"), "video");
    await f.service.accept(f.notification());
    await f.service.configure({ mode: "delete", serverId: "emby-server", libraryIds: [f.mediaLibrary.id] });
    await f.advance();
    await f.advance();
    expect(f.count("library_items")).toBe(1);
    expect(await f.service.reconcile()).toEqual({ queued: 1 });
    await f.advance();
    await f.advance();
    expect(f.count("library_items")).toBe(0);
    expect(await readFile(path.join(f.output, "unregistered.mp4"), "utf8")).toBe("video");
    expect((await f.service.configure({ mode: "off", serverId: "", libraryIds: [] })).settings).toEqual({
      mode: "off",
      serverId: "",
      libraryIds: [],
    });
  });

  it("rolls back every business record and completion state when cleanup fails", async () => {
    const f = await fixture();
    await f.addMovie();
    new SiteResultRepository(f.database).record("ABC-123", [{ site: "javdb", status: "success", elapsedMs: 1 }]);
    new PendingRepository(f.database).upsert({
      kind: "failed",
      rootId: f.root.id,
      relativePath: "ABC-123.mp4",
      movieId: "movie",
    });
    f.database.sqlite.exec(
      "CREATE TRIGGER reject_site_delete BEFORE DELETE ON site_results BEGIN SELECT RAISE(ABORT, 'simulated write failure'); END",
    );
    await f.service.accept(f.notification());
    await f.advance();
    await f.advance();
    for (const table of ["library_items", "library_item_files", "pending_items", "site_results"])
      expect(f.count(table)).toBe(1);
    expect(f.events()[0]).toMatchObject({
      status: "pending",
      attempts: 1,
      result: "simulated write failure",
    });
    f.database.sqlite.exec("DROP TRIGGER reject_site_delete");
    f.database.sqlite.prepare("UPDATE emby_deletion_events SET next_attempt_at = 0").run();
    await f.advance();
    expect(f.count("library_items")).toBe(0);
  });
});

const unboundFixture = async (mode: "delete" | "observe" = "delete", files = ["ABC-123.strm"]) => {
  const f = await fixture(mode, true);
  const content = "https://mp.test/api/v1/plugin/P115StrmHelper/redirect_url?pickcode=sample-pickcode\n";
  for (const name of files) {
    await writeFile(path.join(f.source, name), content);
    await writeFile(path.join(f.output, name), content);
  }
  await f.addMovie("ABC-123", "movie", files);
  return Object.assign(f, { content });
};

const strmFixture = async (mode: "delete" | "observe" = "delete", files = ["ABC-123.strm"]) => {
  const f = await unboundFixture(mode, files);
  expect(await f.service.bindSources()).toEqual({ verified: files.length, unverified: 0 });
  await rm(path.join(f.output, files[0]));
  return Object.assign(f, { event: f.notification(files[0], { Event: "deep.delete" }) });
};

describe("copy STRM deep deletion", () => {
  it("persists cloud acknowledgement, confirms source cleanup and suppresses reimport across database reopen", async () => {
    const f = await strmFixture();
    const unrelated = path.join(f.output, "unrelated.strm");
    const unrelatedSource = path.join(f.source, "unrelated.strm");
    const unrelatedContent = "https://mp.test/api/v1/plugin/P115StrmHelper/redirect_url?pickcode=unrelated\n";
    const source = {
      sourcePath: unrelatedSource,
      sha256: createHash("sha256").update(unrelatedContent).digest("hex"),
      resourceIdentity: moviePilotResourceIdentity(unrelatedContent.trim()),
    };
    const entry = await new LibraryRepository(f.database).upsertEntry({
      movie: { number: "OTHER" },
      files: [
        {
          fileId: "unrelated",
          rootId: f.root.id,
          rootRelativePath: "unrelated.strm",
          strmSourceJson: JSON.stringify(source),
        },
      ],
    });
    const original = readStrmBinding(f.repository(), "movie-0");
    if (!original) throw new Error("Missing fixture source");
    const badTarget = {
      ...original.target,
      fileid: "other-file",
      pickcode: "unrelated",
      path: "/Media/AV/unrelated.mp4",
    };
    f.remote.files.push(badTarget);
    f.repository().bind({
      fileId: "unrelated",
      libraryId: f.mediaLibrary.id,
      linkPath: unrelated,
      sourcePath: unrelatedSource,
      blocked: false,
      snapshotJson: JSON.stringify({
        ...original,
        source,
        target: badTarget,
        fileUpdatedAt: entry.files[0].updatedAt.getTime(),
      }),
    });
    await writeFile(unrelatedSource, "replaced-resource");
    const broken = await f.service.accept(f.notification("unrelated.strm", { Event: "deep.delete" }));
    const accepted = await f.service.accept(f.event);
    f.repository().update(accepted.id, {
      snapshotJson: JSON.stringify({
        ...original,
        target: { ...original.target, storage: "u115" },
        ancestors: original.ancestors.map((item) => ({ ...item, storage: "u115" })),
      }),
    });
    expect(await f.service.accept({ ...f.event, Date: new Date(f.now + 1_000).toISOString() })).toMatchObject({
      id: accepted.id,
      duplicate: true,
    });
    await f.advance();
    await f.advance();
    expect(f.repository().event(broken.id)?.attempts).toBeGreaterThan(0);
    expect(f.repository().event(broken.id)?.result).toContain("已被替换");
    expect(f.repository().event(accepted.id)).toMatchObject({
      status: "completed",
      step: "completed",
      result: "records_removed",
    });
    expect(f.remote.deleteCalls).toBe(1);
    expect(f.count("library_item_files")).toBe(1);
    await expect(readFile(path.join(f.source, "ABC-123.strm"))).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readFile(unrelatedSource, "utf8")).toBe("replaced-resource");
    f.reopen();
    await f.advance(f.createService());
    expect(f.count("library_item_files")).toBe(1);
    expect(f.repository().associationCounts().blocked).toBe(1);
    const repository = new LibraryRepository(f.database);
    expect(repository.knownMediaIdentities([path.join(f.source, "ABC-123.strm")])).toContain(
      path.join(f.source, "ABC-123.strm"),
    );
    const snapshot = readStrmBinding(f.repository(), "movie-0");
    expect(() =>
      repository.assertNotSuppressed(["/different/source.strm"], [snapshot?.source.resourceIdentity ?? ""]),
    ).toThrow("影片已被删除过，不再入库");
    expect(() =>
      repository.writeEntry({ id: "reimport" }, [
        {
          fileId: "reimport",
          rootId: f.root.id,
          rootRelativePath: "different.strm",
          sourceEntryIdentity: "/different/source.strm",
          strmSourceJson: JSON.stringify({ resourceIdentity: snapshot?.source.resourceIdentity }),
        },
      ]),
    ).toThrow("影片已被删除过，不再入库");
    expect(f.count("library_item_files")).toBe(1);
    await expect(readFile(unrelated)).rejects.toMatchObject({ code: "ENOENT" });
    expect(f.repository().event(accepted.id)?.status).toBe("completed");
    expect(f.repository().event(broken.id)?.status).toBe("pending");
    expect(JSON.stringify(await f.createService().status())).not.toContain("test-mp-token");
    expect(JSON.stringify(f.logger.info.mock.calls)).not.toContain("test-mp-token");
    expect(JSON.stringify(f.logger.info.mock.calls)).not.toContain("sample-pickcode");
  });

  it("keeps shared cloud resources and sources until the final registered reference is deleted", async () => {
    const f = await strmFixture("delete", ["ABC-123.strm", "shared.strm"]);
    f.database.sqlite.prepare("DELETE FROM strm_cloud_bindings WHERE file_id = ?").run("movie-1");
    await rm(path.join(f.output, "shared.strm"));
    await f.service.accept(f.event);
    await f.advance();
    await f.advance();
    expect(f.remote.deleteCalls).toBe(0);
    expect(f.count("library_item_files")).toBe(1);
    expect(await readFile(path.join(f.source, "ABC-123.strm"), "utf8")).toBe(f.content);
    expect(await readFile(path.join(f.source, "shared.strm"), "utf8")).toBe(f.content);
    expect(new LibraryRepository(f.database).knownMediaIdentities([path.join(f.source, "ABC-123.strm")])).toContain(
      path.join(f.source, "ABC-123.strm"),
    );
    await writeFile(path.join(f.output, "shared.strm"), f.content);
    expect(await f.service.bindSources()).toEqual({ verified: 1, unverified: 0 });
    await rm(path.join(f.output, "shared.strm"));
    await f.service.accept(f.notification("shared.strm", { Event: "deep.delete" }));
    await f.advance();
    await f.advance();
    await f.advance();
    expect(f.remote.deleteCalls).toBe(1);
    expect(f.count("library_item_files")).toBe(0);
    for (const name of ["ABC-123.strm", "shared.strm"])
      await expect(readFile(path.join(f.source, name))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("serializes simultaneous notifications for shared resources without consuming error retries", async () => {
    const f = await strmFixture("delete", ["ABC-123.strm", "shared.strm"]);
    await rm(path.join(f.output, "shared.strm"));
    await f.service.accept(f.event);
    const shared = await f.service.accept(f.notification("shared.strm"));
    await f.advance();
    expect(f.repository().event(shared.id)).toMatchObject({
      status: "pending",
      attempts: 0,
      result: "waiting_for_resource",
    });
    for (let i = 0; i < 5; i++) await f.advance();
    expect(f.remote.deleteCalls).toBe(1);
    expect(f.count("library_item_files")).toBe(0);
    expect(f.events().every((event) => event.status === "completed" && event.attempts === 0)).toBe(true);
    for (const name of ["ABC-123.strm", "shared.strm"])
      await expect(readFile(path.join(f.source, name))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("merges both deletion events and allows reviewed observations to resume in delete mode", async () => {
    const f = await strmFixture("observe");
    expect(await f.service.reconcile()).toEqual({ queued: 0 });
    f.database.sqlite.prepare("DELETE FROM strm_cloud_bindings WHERE file_id = ?").run("movie-0");
    const event = await f.service.accept({ ...f.event, Event: "library.deleted" });
    expect(event.status).toBe("needs_review");
    expect(await f.service.accept(f.event)).toMatchObject({ id: event.id, duplicate: true });
    await f.service.retry(event.id);
    expect(f.repository().event(event.id)?.snapshotJson).toBeTruthy();
    await f.advance();
    await f.advance();
    expect(f.remote.deleteCalls).toBe(0);
    expect(f.count("library_item_files")).toBe(1);
    expect(f.events().find((candidate) => candidate.id === event.id)?.result).toBe("would_delete_strm_resource");
    await f.service.configure({ mode: "delete", serverId: "emby-server", libraryIds: [f.mediaLibrary.id] });
    await f.service.retry(event.id);
    await f.advance();
    await f.advance();
    expect(f.remote.deleteCalls).toBe(1);
    expect(f.count("library_item_files")).toBe(0);
    expect(await f.service.accept(f.event)).toMatchObject({ id: event.id, status: "completed", duplicate: true });
    expect(f.events()).toHaveLength(1);
  });

  it.each([
    "lost acknowledgement",
    "replaced source",
    "query failure",
    "notification mismatch",
  ] as const)("preserves sources and records on %s", async (failure) => {
    const f = await strmFixture();
    if (failure === "lost acknowledgement") f.remote.loseAcknowledgement = true;
    if (failure === "replaced source") await writeFile(path.join(f.source, "ABC-123.strm"), "different-resource");
    if (failure === "query failure") f.remote.failLists = true;
    if (failure === "notification mismatch")
      f.event.Description =
        "Mount Paths:\nhttps://mp.test/api/v1/plugin/P115StrmHelper/redirect_url?pickcode=unrelated-resource";
    await f.service.accept(f.event);
    await f.advance();
    await f.advance();
    expect(f.count("library_item_files")).toBe(1);
    expect(await readFile(path.join(f.source, "ABC-123.strm"), "utf8")).toBe(
      failure === "replaced source" ? "different-resource" : f.content,
    );
    expect(f.remote.deleteCalls).toBe(failure === "lost acknowledgement" ? 1 : 0);
    if (failure === "lost acknowledgement") {
      f.database.sqlite.prepare("UPDATE emby_deletion_events SET next_attempt_at = 0").run();
      await f.advance();
      expect(f.events()[0].result).toContain("没有已保存的删除确认记录");
      expect(f.remote.deleteCalls).toBe(1);
    }
  });

  it("completes after cloud acknowledgement without cloud queries or source regeneration checks", async () => {
    const files = [`${"界".repeat(83)}a.strm`, `${"界".repeat(82)}ab.strm`];
    const f = await strmFixture("delete", files);
    await f.service.accept(f.event);
    await f.advance();
    await f.advance();
    await rm(path.join(f.output, files[1]));
    const fetcher = f.fetcher.getMockImplementation();
    if (!fetcher) throw new Error("Missing fixture fetcher");
    f.fetcher.mockImplementation(async (url, init) => {
      if (f.remote.deleteCalls) throw new Error("Unexpected query after deletion");
      const response = await fetcher(url, init);
      if (new URL(String(url)).pathname.endsWith("/storage/delete")) f.maintenance.isBusy = true;
      return response;
    });
    const accepted = await f.service.accept(f.notification(files[1], { Event: "deep.delete" }));
    await f.advance();
    await f.advance();
    expect(f.repository().event(accepted.id)).toMatchObject({
      status: "pending",
      step: "cleaning_source",
      attempts: 0,
    });
    expect(f.count("library_item_files")).toBe(1);
    f.maintenance.isBusy = false;
    const removeSource = StrmDeletionService.prototype.removeSource;
    let parkedSources = 0;
    const parkSources = vi.spyOn(StrmDeletionService.prototype, "removeSource").mockImplementation(async function (
      this: StrmDeletionService,
      eventId,
      library,
      snapshot,
      active,
    ) {
      let checks = 0;
      await removeSource.call(this, eventId, library, snapshot, () => checks++ === 0 && active());
      if (++parkedSources === files.length) f.maintenance.isBusy = true;
    });
    try {
      await f.advance();
      const parked = (await readdir(f.source)).filter((name) => name.includes(".mdcz-delete-"));
      expect(parked).toHaveLength(files.length);
      expect(parked.every((name) => Buffer.byteLength(name) <= 255)).toBe(true);
      for (const name of files)
        await expect(readFile(path.join(f.source, name))).rejects.toMatchObject({ code: "ENOENT" });
      expect(f.repository().event(accepted.id)).toMatchObject({ status: "pending", step: "cleaning_source" });
    } finally {
      parkSources.mockRestore();
    }
    await writeFile(path.join(f.source, files[0]), "replacement");
    f.reopen();
    f.maintenance.isBusy = false;
    await f.advance(f.createService());
    expect(f.repository().event(accepted.id)).toMatchObject({ status: "completed", attempts: 0 });
    expect(f.count("library_item_files")).toBe(0);
    expect(await readFile(path.join(f.source, files[0]), "utf8")).toBe("replacement");
    await expect(readFile(path.join(f.source, files[1]))).rejects.toMatchObject({ code: "ENOENT" });
    expect((await readdir(f.source)).filter((name) => name.includes(".mdcz-delete-"))).toEqual([]);
    await writeFile(path.join(f.source, files[0]), f.content);
    await f.advance();
    expect(await readFile(path.join(f.source, files[0]), "utf8")).toBe(f.content);
    expect(f.repository().event(accepted.id)).toMatchObject({ status: "completed", attempts: 0 });
    expect(f.remote.deleteCalls).toBe(1);
  });
});

describe("unbound STRM management", () => {
  it("lists local records, verifies only the selected file and rejects outdated actions", async () => {
    const f = await unboundFixture("observe", ["one.strm", "two.strm"]);
    f.fetcher.mockClear();
    const { unbound } = (await f.service.status()).associations;
    expect(unbound).toHaveLength(2);
    expect(f.fetcher).not.toHaveBeenCalled();
    const [one, two] = unbound;
    expect(await f.service.recheckSource(one)).toEqual({ verified: 1, unverified: 0 });
    expect((await f.service.status()).associations.unbound).toEqual([two]);
    f.fetcher.mockClear();
    await expect(f.service.deleteLocalSource(one)).rejects.toThrow("已关联");
    await expect(f.service.recheckSource({ ...two, version: "b".repeat(64) })).rejects.toThrow("已变化");
    expect(f.fetcher).not.toHaveBeenCalled();
    await rm(two.linkPath);
    expect(await f.service.recheckSource(two)).toEqual({ verified: 0, unverified: 1 });
    expect((await f.service.status()).associations.unbound[0].reason).toBe("missingLink");
    expect(f.fetcher).not.toHaveBeenCalled();
    await writeFile(two.linkPath, f.content);
    f.remote.files = [];
    expect(await f.service.recheckSource(two)).toEqual({ verified: 0, unverified: 1 });
    expect((await f.service.status()).associations.unbound[0].reason).toBe("notFound");
    f.fetcher.mockClear();
    await rm(two.sourcePath ?? "");
    await f.service.recheckSource(two);
    expect((await f.service.status()).associations.unbound[0].reason).toBe("missingNormal");
    await rm(two.linkPath);
    await f.service.recheckSource(two);
    expect((await f.service.status()).associations.unbound[0].reason).toBe("missingBoth");
    await f.service.deleteLocalSource(two);
    expect(f.count("library_item_files")).toBe(1);
    expect(f.fetcher).not.toHaveBeenCalled();
  });

  it("retains both files on validation or transaction failure, then removes only the selected pair locally", async () => {
    const f = await unboundFixture("delete", ["a.strm", "b.strm"]);
    f.fetcher.mockClear();
    const [first, other] = (await f.service.status()).associations.unbound;
    const normal = first.sourcePath ?? "";
    await writeFile(normal, "replacement");
    await expect(f.service.deleteLocalSource(first)).rejects.toThrow("已变化");
    expect(await readFile(first.linkPath, "utf8")).toBe(f.content);
    expect(await readFile(normal, "utf8")).toBe("replacement");
    await writeFile(normal, f.content);
    f.database.sqlite
      .prepare("UPDATE library_item_files SET retained_source_identity = ? WHERE id = ?")
      .run(normal, other.fileId);
    await expect(f.service.deleteLocalSource(first)).rejects.toThrow("引用");
    f.database.sqlite
      .prepare("UPDATE library_item_files SET retained_source_identity = ? WHERE id = ?")
      .run(other.sourcePath, other.fileId);
    f.database.sqlite.exec(
      "CREATE TRIGGER reject_remove BEFORE DELETE ON library_item_files BEGIN SELECT RAISE(ABORT, 'write failed'); END",
    );
    await expect(f.service.deleteLocalSource(first)).rejects.toThrow("write failed");
    f.database.sqlite.exec("DROP TRIGGER reject_remove");
    for (const name of [normal, first.linkPath]) expect(await readFile(name, "utf8")).toBe(f.content);
    expect(f.count("library_item_files")).toBe(2);
    await f.service.deleteLocalSource(first);
    for (const name of [normal, first.linkPath]) await expect(readFile(name)).rejects.toMatchObject({ code: "ENOENT" });
    for (const name of [other.sourcePath ?? "", other.linkPath]) expect(await readFile(name, "utf8")).toBe(f.content);
    expect((await f.service.status()).associations.unbound).toEqual([other]);
    expect(f.count("library_item_files")).toBe(1);
    await rm(other.linkPath);
    const remaining = other.sourcePath ?? "";
    await writeFile(remaining, "replacement");
    await expect(f.service.deleteLocalSource(other)).rejects.toThrow("已变化");
    expect(await readFile(remaining, "utf8")).toBe("replacement");
    await writeFile(remaining, f.content);
    await f.service.deleteLocalSource(other);
    await expect(readFile(remaining)).rejects.toMatchObject({ code: "ENOENT" });
    expect(f.count("library_item_files")).toBe(0);
    expect(f.fetcher).not.toHaveBeenCalled();
  });
});

describe("deletion scheduling", () => {
  it("only scans for eligible changes and lets manual binding refresh unmatched sources", async () => {
    const f = await unboundFixture();
    const files = f.remote.files;
    f.remote.files = [];
    f.remote.listCalls = 0;
    await f.advance();
    expect(f.remote.listCalls).toBe(3);
    expect(f.count("strm_cloud_bindings")).toBe(0);
    expect(f.logger.warn).not.toHaveBeenCalled();
    f.fetcher.mockClear();
    f.remote.files = files;
    for (const elapsed of [30_000, 900_000, 86_400_000]) await f.advance(f.service, elapsed);
    expect(f.fetcher).not.toHaveBeenCalled();
    expect(await f.service.bindSources()).toEqual({ verified: 1, unverified: 0 });
    f.fetcher.mockClear();
    await f.addMovie("DEF-456", "second", ["shared.strm"]);
    await f.advance(f.service, 30_000);
    expect(f.count("strm_cloud_bindings")).toBe(1);
    for (const dir of [f.output, f.source]) await writeFile(path.join(dir, "shared.strm"), f.content);
    f.database.sqlite.prepare("UPDATE library_item_files SET updated_at = updated_at + 1 WHERE id = ?").run("second-0");
    await f.advance(f.service, 30_000);
    expect(f.count("strm_cloud_bindings")).toBe(2);
    expect(f.fetcher).not.toHaveBeenCalled();
  });

  it("backs off failed scans, stops after three failures and pauses immediately on rate limits", async () => {
    const f = await unboundFixture();
    f.remote.failLists = true;
    f.remote.listCalls = 0;
    for (const [minutes, calls] of [
      [1, 1],
      [4, 1],
      [1, 2],
      [9, 2],
      [1, 3],
      [1440, 3],
    ]) {
      await f.advance(f.service, minutes * 60_000);
      expect(f.remote.listCalls).toBe(calls);
    }
    f.remote.failLists = false;
    expect(await f.service.bindSources()).toEqual({ verified: 1, unverified: 0 });
    f.repository().clearUnblockedBindings();
    f.fetcher
      .mockClear()
      .mockResolvedValueOnce(Response.json({ success: false, message: "115 风控冷却中", data: null }));
    await f.advance(f.service, 900_000);
    await f.advance(f.service, 86_400_000);
    expect(f.fetcher).toHaveBeenCalledTimes(1);
    expect(f.logger.warn).toHaveBeenLastCalledWith(expect.stringContaining("已暂停自动核验"));
    expect(await f.service.bindSources()).toEqual({ verified: 1, unverified: 0 });
  });

  it("waits for delayed Link removal without losing either notification or its missing confirmation", async () => {
    const f = await strmFixture();
    const link = path.join(f.output, "ABC-123.strm");
    await writeFile(link, f.content);
    const event = await f.service.accept({ ...f.event, Event: "library.deleted" });
    await f.advance();
    expect(f.events()[0]).toMatchObject({ status: "pending", attempts: 0, result: "waiting_for_link_removal" });
    await rm(link);
    await f.advance();
    await writeFile(link, f.content);
    await f.advance();
    expect(f.events()[0].missingSince).toBeNull();
    await rm(link);
    await f.advance();
    expect(f.remote.deleteCalls).toBe(0);
    expect(await f.service.accept(f.event)).toMatchObject({ id: event.id, duplicate: true });
    await f.advance();
    await f.advance();
    expect(f.remote.deleteCalls).toBe(1);
    expect(f.events()[0].status).toBe("completed");
  });

  it("runs at most three independent resources while slow MP responses remain in flight", async () => {
    const f = await strmFixture();
    for (let i = 1; i <= 4; i++) {
      const name = `movie-${i}.strm`;
      const content = `https://mp.test/api/v1/plugin/P115StrmHelper/redirect_url?pickcode=code-${i}\n`;
      const sourcePath = path.join(f.source, name);
      await writeFile(sourcePath, content);
      await writeFile(path.join(f.output, name), content);
      f.remote.files.push({
        ...f.remote.files[0],
        fileid: `cloud-${i}`,
        path: `/Media/AV/movie-${i}.mp4`,
        name: `movie-${i}.mp4`,
        pickcode: `code-${i}`,
      });
      await new LibraryRepository(f.database).upsertEntry({
        movie: { id: `extra-${i}`, number: `EXTRA-${i}` },
        files: [
          {
            fileId: `extra-${i}`,
            rootId: f.root.id,
            rootRelativePath: name,
            strmSourceJson: JSON.stringify({
              sourcePath,
              sha256: createHash("sha256").update(content).digest("hex"),
              resourceIdentity: moviePilotResourceIdentity(content.trim()),
            }),
          },
        ],
      });
    }
    await f.service.bindSources();
    await f.service.accept(f.event);
    for (let i = 1; i <= 4; i++) {
      await rm(path.join(f.output, `movie-${i}.strm`));
      await f.service.accept(f.notification(`movie-${i}.strm`));
    }
    for (const event of f.events())
      f.repository().update(event.id, { missingSince: f.now - 6_000, nextAttemptAt: f.now });
    const original = f.fetcher.getMockImplementation();
    if (!original) throw new Error("Missing MP fixture implementation");
    const waiting = new Map<string, () => void>();
    const started: string[] = [];
    f.fetcher.mockImplementation(async (input, init) => {
      if (String(input).endsWith("/storage/delete")) {
        const file = JSON.parse(String(init?.body)) as MoviePilotFile;
        started.push(file.fileid);
        await new Promise<void>((resolve) => waiting.set(file.fileid, resolve));
      }
      return original(input, init);
    });
    const running = f.advance();
    await vi.waitFor(() => expect(waiting.size).toBe(3));
    expect(f.service.processing.size).toBe(3);
    expect(f.remote.deleteCalls).toBe(0);
    await f.advance();
    expect(started).toHaveLength(3);
    const first = started[0];
    const releaseFirst = waiting.get(first);
    if (!releaseFirst) throw new Error("Missing suspended MP response");
    releaseFirst();
    await vi.waitFor(() => expect(f.service.processing.size).toBe(2));
    const next = f.advance();
    await vi.waitFor(() => expect(started).toHaveLength(4));
    expect(f.service.processing.size).toBe(3);
    for (const resolve of waiting.values()) resolve();
    await Promise.all([running, next]);
    f.fetcher.mockImplementation(original);
    for (let i = 0; i < 4; i++) await f.advance();
    expect(f.remote.deleteCalls).toBe(5);
    expect(f.count("library_item_files")).toBe(0);
    expect(f.events().every((event) => event.status === "completed")).toBe(true);
    expect(f.service.processing.size).toBe(0);
  });
});
