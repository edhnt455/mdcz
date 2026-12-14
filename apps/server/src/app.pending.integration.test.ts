import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { closeTestServers, createTempRoot, createTestLibrary, createTestServer, loginAsAdmin } from "./app.testSupport";
import { PendingDeletionService } from "./services/pendingDeletionService";

afterEach(async () => {
  await closeTestServers();
  vi.restoreAllMocks();
});

it("unifies queued deletions, preserves failure recovery and clears completed tasks", async () => {
  const root = await createTempRoot("pending-workflow");
  for (const name of ["first.strm", "second.strm"]) await writeFile(join(root, name), "original STRM");
  const { fastify, services } = await createTestServer();
  const token = await loginAsAdmin(fastify);
  const headers = { authorization: `Bearer ${token}` };
  const library = await createTestLibrary(fastify, token, root, { placement: "inPlace" });
  const { pending } = (await services.persistence.getState()).repositories;
  for (const relativePath of ["first.strm", "second.strm", "new.mp4"])
    pending.upsert({ ...library, kind: relativePath === "new.mp4" ? "new_file" : "failed", relativePath });
  const first = pending.list().find((item) => item.relativePath === "first.strm");
  const second = pending.list().find((item) => item.relativePath === "second.strm");
  if (!first || !second) throw new Error("Missing fixtures");
  let release!: () => void;
  const running = new Promise<void>((resolve) => {
    release = resolve;
  });
  const execute = vi.spyOn(PendingDeletionService.prototype, "delete").mockImplementation(async (id, progress) => {
    progress?.("115 已删除，正在清理 STRM");
    if (id === first.id) {
      pending.saveDeletion(id, pending.get(id).updatedAt, '{"step":"cleaning_source"}');
      await running;
      throw new Error("Source cleanup denied");
    }
    pending.delete([id]);
  });
  const request = (procedure: string, payload: object) =>
    fastify.inject({ method: "POST", url: `/trpc/${procedure}`, headers, payload });
  try {
    expect((await fastify.inject({ method: "GET", url: "/trpc/pending.jobs" })).statusCode).toBe(401);
    expect((await services.pending.list()).items.map((item) => item.fileName).sort()).toEqual([
      "first.strm",
      "second.strm",
    ]);
    expect((await services.pending.list(true)).items.map((item) => item.fileName)).toEqual(["new.mp4"]);
    const accepted = await request("pending.delete", { id: first.id });
    expect(accepted.statusCode).toBe(200);
    const jobId = accepted.json().result.data.taskId as string;
    expect((await request("pending.delete", { id: first.id })).json().result.data.taskId).toBe(jobId);
    await expect.poll(() => execute.mock.calls.length).toBe(1);
    expect((await services.pending.list()).items.map((item) => item.id)).toEqual([second.id]);
    expect((await services.pending.jobs()).jobs.find((job) => job.id === jobId)).toMatchObject({
      status: "running",
      progress: "115 已删除，正在清理 STRM",
    });
    expect((await request("pending.ignore", { id: first.id })).statusCode).not.toBe(200);
    const next = await request("pending.delete", { id: second.id });
    expect(next.statusCode).toBe(200);
    expect((await services.pending.jobs()).jobs.map((job) => [job.id, job.status])).toEqual([
      [jobId, "running"],
      [next.json().result.data.taskId, "queued"],
    ]);
    expect((await services.deletions.list()).jobs.map((job) => [job.id, job.status, job.source])).toEqual([
      [`action/${jobId}`, "running", "pending"],
      [`action/${next.json().result.data.taskId}`, "pending", "pending"],
    ]);
    expect((await services.pending.list()).items).toEqual([]);
    await writeFile(join(root, "second.strm"), "replaced STRM");
    release();
    await services.pending.waitForIdle();
    expect(execute).toHaveBeenCalledTimes(1);
    const failed = (await services.pending.jobs()).jobs;
    expect(failed.every((job) => job.status === "failed")).toBe(true);
    expect(failed.find((job) => job.itemId === second.id)?.error).toContain("STRM 文件已变化");
    expect((await services.pending.list()).items).toEqual([]);
    expect(await services.deletions.detail(`action/${jobId}`)).toMatchObject({
      status: "needs_review",
      error: "Source cleanup denied",
      canRetry: true,
    });
    const retry = await request("deletions.retry", { id: `action/${next.json().result.data.taskId}` });
    expect(retry.statusCode).toBe(200);
    await services.pending.waitForIdle();
    expect((await services.pending.list()).items).toEqual([]);
    const retriedId = retry.json().result.data.jobId as string;
    expect((await services.deletions.list()).jobs.map((job) => [job.id, job.status])).toEqual([
      [`action/${jobId}`, "needs_review"],
      [retriedId, "completed"],
    ]);
    expect(await services.deletions.clearCompleted()).toEqual({ cleared: 1 });
    expect((await services.deletions.list()).jobs.map((job) => job.id)).toEqual([`action/${jobId}`]);
  } finally {
    release();
  }
});

it("indexes a pending STRM copy, keeps its source and refuses an unrelated existing destination", async () => {
  const source = await createTempRoot("copy-source"),
    outputPath = await createTempRoot("copy-target");
  const { fastify, services } = await createTestServer();
  const token = await loginAsAdmin(fastify);
  const lib = await createTestLibrary(fastify, token, source, { placement: "copy", outputPath });
  const { pending, library } = (await services.persistence.getState()).repositories;
  const relativePath = "example.strm";
  await writeFile(join(source, relativePath), "video.mp4");
  pending.upsert({ ...lib, relativePath, kind: "failed" });
  const item = pending.list()[0];
  await services.pending.copyAsIs(item.id);
  expect(await readFile(join(outputPath, relativePath), "utf8")).toContain(join(source, "video.mp4"));
  expect(await readFile(join(source, relativePath), "utf8")).toBe("video.mp4");
  expect(pending.list()).toHaveLength(0);
  expect(library.summary({})).toMatchObject({ total: 1, issues: { noNfo: 0, missingPoster: 0 } });
  await writeFile(join(outputPath, "other.strm"), "preserve");
  await writeFile(join(source, "other.strm"), "new");
  pending.upsert({ ...lib, relativePath: "other.strm", kind: "failed" });
  await expect(services.pending.copyAsIs(pending.list()[0].id)).rejects.toThrow("目标已存在");
  expect(await readFile(join(outputPath, "other.strm"), "utf8")).toBe("preserve");
  expect(pending.list()).toHaveLength(1);
});

it("reports missing links without touching outputs and rebuilds only a requested missing link", async () => {
  const source = await createTempRoot("check-source"),
    outputPath = await createTempRoot("check-output");
  const { fastify, services } = await createTestServer();
  const token = await loginAsAdmin(fastify);
  const { rootId, libraryId } = await createTestLibrary(fastify, token, source, { placement: "strm", outputPath });
  const { library, mediaRoots } = (await services.persistence.getState()).repositories;
  const output = await mediaRoots.ensurePath(outputPath);
  const video = join(source, "movie.mp4"),
    link = join(outputPath, "movie.strm");
  await writeFile(video, "video");
  library.writeEntry(
    {
      id: "m",
      title: "movie",
      assets: [{ kind: "link", published: true, rootId: output.id, relativePath: "movie.strm", uri: link }],
    },
    [{ fileId: "f", rootId, rootRelativePath: "movie.mp4" }],
  );
  const check = async (assetId?: string) => {
    const state = await services.library.checkFiles({ libraryId, action: assetId ? "rebuild" : "start", assetId });
    await expect.poll(() => state.running).toBe(false);
    expect(state.error).toBeUndefined();
    return state.report?.issues;
  };
  const issues = await check();
  expect(issues).toMatchObject([{ kind: "missingLink", assetId: expect.any(String) }]);
  await expect(readFile(link)).rejects.toMatchObject({ code: "ENOENT" });
  await writeFile(link, "custom");
  expect(await check(issues?.[0].assetId)).toMatchObject([{ kind: "broken" }]);
  expect(await readFile(link, "utf8")).toBe("custom");
  const { unlink } = await import("node:fs/promises");
  await unlink(link);
  const missing = await check();
  expect(await check(missing?.[0].assetId)).toEqual([]);
  expect((await readFile(link, "utf8")).trim()).toBe(video);
  expect(await readFile(video, "utf8")).toBe("video");
  const next = join(source, "new.mp4");
  await writeFile(next, "replacement");
  await services.library.relink({ fileId: "f", rootId, relativePath: "new.mp4" });
  expect((await readFile(link, "utf8")).trim()).toBe(next);
  await writeFile(link, "custom");
  await services.library.relink({ fileId: "f", rootId, relativePath: "movie.mp4" });
  expect(await readFile(link, "utf8")).toBe("custom");
});
