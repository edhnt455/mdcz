import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  createPersistenceDatabase,
  EmbyDeletionRepository,
  LibraryRepository,
  MediaRootRepository,
  PendingActionRepository,
  PendingRepository,
  runMigrations,
} from "@mdcz/persistence";
import type { MediaLibrary } from "@mdcz/runtime/library";
import { defaultConfiguration } from "@mdcz/shared/config";
import { type MoviePilotFile, moviePilotResourceIdentity } from "@mdcz/shared/moviePilot";
import { afterEach, expect, test, vi } from "vitest";
import { LibraryDeletionService } from "./libraryDeletionService";
import { PendingDeletionService } from "./pendingDeletionService";
import type { ServerPersistenceService } from "./persistenceService";

const cleanups: (() => Promise<void>)[] = [];
const storageId = "storage-8e3066cec5195687be28fc5f90bb2cbe";
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function fixture(filename = "ABC-123.strm") {
  const directory = await realpath(await mkdtemp(path.join(tmpdir(), "mdcz-pending-delete-")));
  const normal = path.join(directory, "Normal");
  const link = path.join(directory, "Link");
  for (const root of [normal, link]) {
    await mkdir(root);
    await writeFile(path.join(root, ".mdcz-library-id"), root);
  }
  const sourcePath = path.join(normal, filename);
  const content = "https://mp.test/api/v1/plugin/P115StrmHelper/redirect_url?pickcode=code\n";
  await writeFile(sourcePath, content);
  const database = createPersistenceDatabase({ path: path.join(directory, "db.sqlite") });
  runMigrations(database);
  cleanups.push(async () => {
    database.close();
    await rm(directory, { recursive: true, force: true });
  });
  const mediaRoots = new MediaRootRepository(database);
  const root = await mediaRoots.ensurePath(normal);
  const library = new LibraryRepository(database);
  const pending = new PendingRepository(database);
  const pendingActions = new PendingActionRepository(database);
  pending.upsert({ rootId: root.id, relativePath: filename, libraryId: "library", kind: "failed" });
  const id = pending.list()[0].id;
  const configuration = structuredClone(defaultConfiguration);
  const cloudRoot: MoviePilotFile = {
    storage: storageId,
    type: "dir",
    path: "/AV/",
    name: "AV",
    fileid: "root",
    parent_fileid: "0",
  };
  const target: MoviePilotFile = {
    storage: storageId,
    type: "file",
    path: "/AV/source.mp4",
    fileid: "115-file",
    parent_fileid: "root",
    pickcode: "code",
    size: 1024,
  };
  const remote = {
    files: [target],
    reject: false,
    loseResponse: false,
    verifyFails: false,
    deleted: [] as string[],
    beforeDelete: undefined as (() => Promise<void>) | undefined,
  };
  const fetcher = vi.fn<typeof fetch>(async (url, init) => {
    const endpoint = new URL(String(url)).pathname;
    if (endpoint.endsWith("/options"))
      return Response.json({ success: true, message: "", data: [{ id: storageId, type: "u115" }] });
    const body = JSON.parse(String(init?.body)) as MoviePilotFile;
    expect(body.storage).toBe(storageId);
    if (endpoint.endsWith("/delete")) {
      await remote.beforeDelete?.();
      if (remote.reject) return Response.json({ success: false, message: "denied", data: null });
      remote.deleted.push(body.fileid);
      remote.files = remote.files.filter((file) => file.fileid !== body.fileid);
      if (remote.loseResponse) throw new Error("lost response");
      return Response.json({ success: true, message: "", data: null });
    }
    if (remote.verifyFails && remote.deleted.length) throw new Error("verification unavailable");
    const data = body.fileid === "0" ? [cloudRoot] : remote.files.filter((file) => file.parent_fileid === body.fileid);
    return Response.json(
      { success: true, message: "", data },
      {
        headers: {
          "X-Total-Count": String(data.length),
          "X-Result-Count": String(data.length),
        },
      },
    );
  });
  configuration.embyDeletion.moviePilot = {
    id: "connection",
    baseUrl: "https://mp.test",
    storage: "u115",
    rootPath: "/AV",
    root: cloudRoot,
    token: "token",
  };
  configuration.embyDeletion.libraries = [
    {
      id: "library",
      outputPath: link,
      realPath: link,
      marker: link,
      source: { path: normal, realPath: normal, marker: normal },
    },
  ];
  let busy = false;
  const logger = { info: vi.fn(), error: vi.fn() };
  const deps = {
    persistence: {
      getState: async () => ({ database, repositories: { pending, pendingActions, mediaRoots, library } }),
    } as unknown as Pick<ServerPersistenceService, "getState">,
    config: { get: async () => configuration },
    libraries: {
      get: async () => ({ id: "library", placement: "copy", sourcePath: normal, outputPath: link }) as MediaLibrary,
    },
    isBusy: () => busy,
    invalidate: vi.fn(),
    moviePilotFetch: fetcher,
    logger,
  };
  return {
    id,
    sourcePath,
    content,
    remote,
    pending,
    pendingActions,
    library,
    mediaRoots,
    link,
    configuration,
    fetcher,
    logger,
    repository: new EmbyDeletionRepository(database),
    restart: () => new PendingDeletionService(deps),
    libraryDeletion: () =>
      new LibraryDeletionService(
        deps.persistence,
        deps.config.get,
        new PendingDeletionService(deps),
        vi.fn(),
        deps.invalidate,
      ),
    setBusy: () => {
      busy = true;
    },
  };
}

test.each([
  "pending",
  "file",
  "entries",
] as const)("deep deletes verified 115, local STRM and records via %s", async (mode) => {
  const published = mode !== "pending";
  const filename = `${"界".repeat(83)}a.strm`;
  expect(Buffer.byteLength(filename)).toBe(255);
  const f = await fixture(filename);
  const service = f.restart();
  const linkPath = path.join(f.link, "ABC-123.strm");
  if (published) {
    await writeFile(linkPath, f.content);
    const root = await f.mediaRoots.ensurePath(f.link);
    const entry = await f.library.upsertEntry({
      movie: { number: "ABC-123" },
      files: [
        {
          fileId: "published",
          rootId: root.id,
          rootRelativePath: "ABC-123.strm",
          strmSourceJson: JSON.stringify({
            sourcePath: f.sourcePath,
            sha256: createHash("sha256").update(f.content).digest("hex"),
            resourceIdentity: moviePilotResourceIdentity(f.content.trim()),
          }),
        },
      ],
    });
    f.pending.delete([f.id]);
    f.pending.upsert({
      rootId: root.id,
      relativePath: "ABC-123.strm",
      libraryId: "library",
      kind: "uncensored",
      movieId: entry.id,
    });
    f.id = f.pending.list()[0].id;
    const file = f.repository.findFile(linkPath);
    if (!file) throw new Error("Expected a published STRM");
    f.repository.bind({
      fileId: file.id,
      libraryId: "library",
      linkPath,
      sourcePath: f.sourcePath,
      blocked: false,
      snapshotJson: JSON.stringify({
        connectionId: "connection",
        fileUpdatedAt: file.updatedAt.getTime(),
        source: JSON.parse(file.strmSourceJson ?? "{}"),
        target: f.remote.files[0],
        ancestors: [f.configuration.embyDeletion.moviePilot?.root],
      }),
    });
  } else {
    f.remote.files.push({
      storage: storageId,
      type: "dir",
      path: "/AV/Unrelated/",
      name: "Unrelated",
      fileid: "unrelated",
      parent_fileid: "root",
    });
    f.remote.files.push({ ...f.remote.files[0], fileid: "second", path: "/AV/second.mp4", pickcode: "second" });
    f.remote.files.push({ ...f.remote.files[0], fileid: "stale", path: "/AV/stale.mp4", pickcode: "stale" });
  }
  if (mode === "entries") f.pending.delete([f.id]);
  f.remote.beforeDelete = async () => {
    if (mode === "entries") f.id = f.pending.list()[0].id;
    expect(await readFile(f.sourcePath, "utf8")).toBe(f.content);
    expect(f.pending.get(f.id).deletionJson).toContain("deleting_cloud");
    f.remote.verifyFails = true;
  };
  const remove = async () => {
    if (mode === "pending") await service.delete(f.id);
    else {
      const deletion = f.libraryDeletion();
      const submitted = await deletion.submit(
        mode === "file" ? { fileId: "published" } : { ids: [(await f.library.getEntryByFileId("published")).id] },
      );
      let job = f.pendingActions.claim();
      if (!job) throw new Error("Missing deletion job");
      expect(job.id).toBe(submitted.taskIds[0]);
      if (mode === "entries") {
        const snapshot = job.inputJson;
        f.pendingActions.recover();
        job = f.pendingActions.claim();
        if (!job) throw new Error("Missing recovered deletion job");
        expect(job.inputJson).toBe(snapshot);
        expect(job.id).toBe(submitted.taskIds[0]);
      }
      try {
        await deletion.execute(job.itemId, JSON.parse(job.inputJson).libraryFile, vi.fn());
        f.pendingActions.finish(job);
      } catch (error) {
        f.pendingActions.finish(job, String(error));
        throw error;
      }
    }
  };
  if (published) {
    f.remote.reject = true;
    await expect(remove()).rejects.toThrow("业务请求未成功");
    expect(f.pending.get(f.id).deletionJson).toContain("deleting_cloud");
    expect((await f.library.getEntryByFileId("published")).files).toHaveLength(1);
    expect(await readFile(linkPath, "utf8")).toBe(f.content);
    f.remote.reject = false;
    f.logger.error.mockClear();
  }
  await remove();
  expect(String(f.fetcher.mock.calls.at(-1)?.[0])).toContain("/storage/delete");
  f.remote.verifyFails = false;
  expect(f.remote.deleted).toEqual(["115-file"]);
  await expect(readFile(f.sourcePath)).rejects.toMatchObject({ code: "ENOENT" });
  expect(f.pending.list()).toEqual([]);
  expect(f.repository.binding(`pending:${f.id}`)?.blocked).toBe(true);
  if (published) {
    await expect(readFile(linkPath)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await f.library.listEntries()).toEqual([]);
    expect(f.logger.info).toHaveBeenCalledWith(expect.stringContaining("复用已核验的 115 来源关联"));
    expect(f.logger.info).not.toHaveBeenCalledWith(expect.stringContaining("开始建立 115 来源索引"));
  } else {
    const root = await f.mediaRoots.ensurePath(path.dirname(f.sourcePath));
    const secondPath = path.join(path.dirname(f.sourcePath), "second.strm");
    await writeFile(secondPath, f.content.replace("pickcode=code", "pickcode=second"));
    f.pending.upsert({ rootId: root.id, relativePath: "second.strm", libraryId: "library", kind: "failed" });
    f.remote.beforeDelete = undefined;
    await service.delete(f.pending.list()[0].id);
    expect(f.remote.deleted).toEqual(["115-file", "second"]);
    await expect(readFile(secondPath)).rejects.toMatchObject({ code: "ENOENT" });
    expect(
      f.fetcher.mock.calls.filter(([, init]) => init?.body && JSON.parse(String(init.body)).fileid === "unrelated"),
    ).toHaveLength(1);
    expect(f.logger.info).toHaveBeenCalledWith(expect.stringContaining("复用 115 来源索引"));
    expect(f.pending.list()).toEqual([]);
    const stale = f.remote.files.find((file) => file.fileid === "stale");
    if (!stale) throw new Error("Expected a cached file");
    stale.size = 2048;
    await writeFile(
      path.join(path.dirname(f.sourcePath), "stale.strm"),
      f.content.replace("pickcode=code", "pickcode=stale"),
    );
    f.pending.upsert({ rootId: root.id, relativePath: "stale.strm", libraryId: "library", kind: "failed" });
    const staleId = f.pending.list()[0].id;
    await expect(service.delete(staleId)).rejects.toThrow("目标身份已变化");
    expect(f.remote.deleted).toEqual(["115-file", "second"]);
    expect(f.pending.get(staleId).deletionJson).toBeNull();
    f.pending.delete([staleId]);
    f.logger.error.mockClear();
    for (const reason of ["expired", "missing", "connection"]) {
      const code = `next-${reason}`;
      f.remote.files.push({
        storage: storageId,
        type: "file",
        fileid: code,
        pickcode: code,
        path: `/AV/${code}.mp4`,
        parent_fileid: "root",
        size: 1024,
      });
      await writeFile(
        path.join(path.dirname(f.sourcePath), `${code}.strm`),
        f.content.replace("pickcode=code", `pickcode=${code}`),
      );
      f.pending.upsert({ rootId: root.id, relativePath: `${code}.strm`, libraryId: "library", kind: "failed" });
      const clock = reason === "expired" ? vi.spyOn(Date, "now").mockReturnValue(Date.now() + 5 * 60_000 + 1) : null;
      if (reason === "connection" && f.configuration.embyDeletion.moviePilot)
        f.configuration.embyDeletion.moviePilot.id = "new-connection";
      try {
        await service.delete(f.pending.list()[0].id);
      } finally {
        clock?.mockRestore();
      }
    }
    expect(
      f.fetcher.mock.calls.filter(([, init]) => init?.body && JSON.parse(String(init.body)).fileid === "unrelated"),
    ).toHaveLength(4);
    expect(f.remote.deleted).toEqual(["115-file", "second", "next-expired", "next-missing", "next-connection"]);
    expect(f.pending.list()).toEqual([]);
  }
  expect(f.logger.info).toHaveBeenCalledWith(expect.stringContaining("删除完成"));
  expect(f.logger.error).not.toHaveBeenCalled();
});

test.each([
  "denied",
  "replacement",
  "lost response",
] as const)("preserves retry evidence and local files after %s", async (scenario) => {
  const f = await fixture();
  const service = f.restart();
  if (scenario === "denied") {
    f.fetcher.mockRejectedValueOnce(new Error("index unavailable"));
    await expect(service.delete(f.id)).rejects.toThrow("连接失败");
    expect(f.pending.get(f.id).deletionJson).toBeNull();
  }
  f.remote.reject = scenario === "denied";
  f.remote.loseResponse = scenario === "lost response";
  if (scenario === "replacement")
    f.remote.beforeDelete = async () => {
      await writeFile(f.sourcePath, "replacement");
    };
  await expect(service.delete(f.id)).rejects.toThrow();
  expect(f.logger.error).toHaveBeenCalledWith(expect.stringContaining("删除失败"));
  expect(await readFile(f.sourcePath, "utf8")).toBe(scenario === "replacement" ? "replacement" : f.content);
  expect(f.pending.get(f.id).deletionJson).toBeTruthy();
  if (scenario === "lost response") {
    await expect(f.restart().delete(f.id)).rejects.toThrow("没有删除成功记录");
    expect(f.remote.deleted).toEqual(["115-file"]);
    return;
  }
  f.remote.reject = false;
  f.remote.beforeDelete = undefined;
  if (scenario === "replacement") await writeFile(f.sourcePath, f.content);
  await f.restart().delete(f.id);
  expect(f.remote.deleted).toEqual(["115-file"]);
  expect(f.pending.list()).toEqual([]);
});

test.each([
  "busy",
  "wrong server",
  "ambiguous",
  "shared",
  "changed mount",
] as const)("rejects unsafe deletion before side effects: %s", async (scenario) => {
  const f = await fixture();
  if (scenario === "busy") f.setBusy();
  if (scenario === "wrong server") await writeFile(f.sourcePath, f.content.replace("mp.test", "other.test"));
  if (scenario === "ambiguous")
    f.remote.files.push({ ...f.remote.files[0], fileid: "another", path: "/AV/another.mp4" });
  if (scenario === "changed mount") await writeFile(path.join(f.link, ".mdcz-library-id"), "changed");
  if (scenario === "shared") {
    const root = await f.mediaRoots.ensurePath(f.link);
    await f.library.upsertEntry({
      movie: { number: "ABC-123" },
      files: [
        {
          fileId: "published",
          rootId: root.id,
          rootRelativePath: "ABC-123.strm",
          strmSourceJson: JSON.stringify({
            sourcePath: f.sourcePath,
            resourceIdentity: moviePilotResourceIdentity(f.content.trim()),
          }),
        },
      ],
    });
  }
  await expect(f.restart().delete(f.id)).rejects.toThrow();
  expect(f.remote.deleted).toEqual([]);
  expect(f.pending.get(f.id).deletionJson).toBeNull();
  expect(await readFile(f.sourcePath, "utf8")).toBe(
    scenario === "wrong server" ? f.content.replace("mp.test", "other.test") : f.content,
  );
});

test.each([
  "missing source and remote",
  "missing source with remote present",
  "missing link and remote",
  "missing binding",
  "changed mount",
  "remote unavailable",
  "remote moved",
  "missing directory",
  "escaped directory",
] as const)("handles missing library STRM safely: %s", async (scenario) => {
  const f = await fixture();
  const linkPath = path.join(f.link, "ABC-123.strm");
  await writeFile(linkPath, f.content);
  const root = await f.mediaRoots.ensurePath(f.link);
  const sourcePath = ["missing directory", "escaped directory"].includes(scenario)
    ? path.join(path.dirname(f.sourcePath), "nested", "ABC-123.strm")
    : f.sourcePath;
  if (scenario === "escaped directory") await symlink(f.link, path.dirname(sourcePath));
  const source = {
    sourcePath,
    sha256: createHash("sha256").update(f.content).digest("hex"),
    resourceIdentity: moviePilotResourceIdentity(f.content.trim()),
  };
  await f.library.upsertEntry({
    movie: { number: "ABC-123" },
    files: [
      {
        fileId: "published",
        rootId: root.id,
        rootRelativePath: "ABC-123.strm",
        strmSourceJson: JSON.stringify(source),
      },
    ],
  });
  const file = f.repository.findFile(linkPath);
  if (!file) throw new Error("Expected a published STRM");
  if (scenario !== "missing binding")
    f.repository.bind({
      fileId: file.id,
      libraryId: "library",
      linkPath,
      sourcePath,
      blocked: false,
      snapshotJson: JSON.stringify({
        connectionId: "connection",
        fileUpdatedAt: file.updatedAt.getTime(),
        source,
        target: f.remote.files[0],
        ancestors: [f.configuration.embyDeletion.moviePilot?.root],
      }),
    });
  if (scenario !== "missing link and remote") await rm(f.sourcePath);
  await rm(linkPath);
  if (scenario !== "missing source with remote present") f.remote.files = [];
  if (scenario === "remote moved")
    f.remote.files = [
      {
        ...JSON.parse(f.repository.binding("published")?.snapshotJson ?? "{}").target,
        fileid: "moved",
        path: "/AV/moved.mp4",
      },
    ];
  if (scenario === "changed mount") await writeFile(path.join(f.link, ".mdcz-library-id"), "changed");
  if (scenario === "remote unavailable") f.fetcher.mockRejectedValue(new Error("offline"));
  const deletion = f.libraryDeletion();
  await deletion.submit({ fileId: "published" });
  const job = f.pendingActions.claim();
  if (!job) throw new Error("Missing deletion job");
  const execute = () => deletion.execute(job.itemId, JSON.parse(job.inputJson).libraryFile, vi.fn());
  if (
    ["missing binding", "changed mount", "remote unavailable", "remote moved", "escaped directory"].includes(scenario)
  ) {
    await expect(execute()).rejects.toThrow();
    expect((await f.library.getEntryByFileId("published")).files).toHaveLength(1);
    expect(f.remote.deleted).toEqual([]);
  } else {
    await execute();
    await expect(f.library.getEntryByFileId("published")).rejects.toThrow("未找到");
    expect(f.remote.deleted).toEqual(scenario === "missing source with remote present" ? ["115-file"] : []);
    await expect(readFile(sourcePath)).rejects.toMatchObject({ code: "ENOENT" });
  }
});
