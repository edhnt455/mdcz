import type { MoviePilotConnection, MoviePilotFile, StrmCloudBinding } from "@mdcz/shared/moviePilot";
import { describe, expect, it, vi } from "vitest";
import { MoviePilotClient } from "./moviePilotClient";

const storageId = "storage-8e3066cec5195687be28fc5f90bb2cbe";
const otherStorageId = "storage-other-account";
const directory: MoviePilotFile = {
  storage: storageId,
  type: "dir",
  path: "/Media/AV/",
  fileid: "3545480291139191977",
};
const files: MoviePilotFile[] = Array.from({ length: 281 }, (_, i) => ({
  storage: storageId,
  type: "file",
  path: `/Media/AV/video-${i}.mp4`,
  name: `video-${i}.mp4`,
  fileid: `354594339842896${String(i).padStart(4, "0")}`,
  parent_fileid: directory.fileid,
  pickcode: `pick-${i}`,
  size: 123,
}));

describe("MoviePilot storage contract", () => {
  it("indexes independently available identities without hiding ambiguous pickcodes", async () => {
    const root = { ...directory, path: "/AV/", name: "AV", parent_fileid: "0" };
    const rows = [
      { ...files[0], path: "/AV/video.mp4" },
      { ...files[1], path: "/AV/incomplete.mp4", pickcode: null, size: null },
      { ...files[2], path: "/AV/ambiguous.mp4", pickcode: files[0].pickcode, size: null },
    ];
    const connection: MoviePilotConnection = {
      id: "connection",
      baseUrl: "https://mp.test",
      storage: "u115",
      rootPath: "/AV",
      root,
    };
    for (const storages of [
      [{ id: storageId, type: "u115" }],
      [
        { id: otherStorageId, type: "u115" },
        { id: storageId, type: "u115" },
      ],
    ]) {
      const fetcher = vi.fn<typeof fetch>(async (input, init) => {
        if (new URL(String(input)).pathname.endsWith("/storage/options"))
          return Response.json({ success: true, message: "", data: storages });
        const body = JSON.parse(String(init?.body)) as MoviePilotFile;
        expect(body.storage).toBe(storageId);
        const data = body.fileid === "0" ? [root] : rows;
        return Response.json(
          { success: true, message: "", data },
          { headers: { "X-Total-Count": String(data.length), "X-Result-Count": String(data.length) } },
        );
      });
      const progress = vi.fn();
      const client = new MoviePilotClient(
        { baseUrl: "https://mp.test", storage: "u115", rootPath: "/AV" },
        "token",
        fetcher,
        { onProgress: progress },
      );
      const index = await client.index(connection);
      expect(index.size).toBe(1);
      expect(index.get(files[0].pickcode ?? "")?.map((entry) => entry.target)).toEqual([rows[0], rows[2]]);
      expect(progress).toHaveBeenCalledWith(expect.stringContaining("扫描目录 /AV/"));
      expect(progress).toHaveBeenCalledWith(expect.stringContaining("115 来源索引完成"));
      await expect(client.test(storageId)).resolves.toEqual({ storage: storageId });
      if (storages.length === 1) {
        await expect(client.resolveRoot()).resolves.toEqual({ root, ancestors: [root] });
      } else {
        await expect(client.resolveRoot()).rejects.toThrow("多个 u115 存储实例");
        const binding: StrmCloudBinding = {
          connectionId: connection.id,
          fileUpdatedAt: 0,
          source: { sourcePath: "/Normal/video.strm", sha256: "hash" },
          target: { ...rows[0], storage: otherStorageId },
          ancestors: [root],
        };
        const requestCount = fetcher.mock.calls.length;
        await expect(client.verify(connection, binding)).rejects.toThrow("存储实例已变化");
        await expect(
          client.verify(connection, { ...binding, target: rows[0], ancestors: [{ ...root, storage: otherStorageId }] }),
        ).rejects.toThrow("存储实例已变化");
        expect(fetcher).toHaveBeenCalledTimes(requestCount);
      }
      expect(fetcher.mock.calls.filter(([input]) => String(input).endsWith("/storage/options"))).toHaveLength(1);
    }
  });

  it("accepts only complete, typed directory snapshots without pagination", async () => {
    for (const [scenario, expectedError] of [
      ["complete", undefined],
      ["empty", undefined],
      ["missing total", undefined],
      ["missing count", undefined],
      ["invalid total", undefined],
      ["invalid count", undefined],
      ["truncated", undefined],
      ["paginated", undefined],
      ["over limit", "10000 项扫描上限"],
      ["duplicate identity", "目录返回重复文件 ID"],
      ["wrong parent", `父目录 ID 不匹配（预期="${directory.fileid}"，实际="other-root"）`],
      ["missing parent", `父目录 ID 不匹配（预期="${directory.fileid}"，实际=null）`],
      ["wrong storage", `存储实例不匹配（预期="${storageId}"，实际="local"）`],
      ["wrong instance", `存储实例不匹配（预期="${storageId}"，实际="${otherStorageId}"）`],
      ["unknown instance", "存储实例不可用"],
      ["missing instance id", undefined],
      ["invalid path", "文件路径不合法"],
      ["wrong path", "文件路径不属于查询目录"],
      ["numeric identity", undefined],
      ["business failure", undefined],
      ["upstream failure", `MoviePilot storage/list ${directory.path}：HTTP 503`],
    ] as const) {
      const fetcher = vi.fn<typeof fetch>(async (input, init) => {
        const url = new URL(String(input));
        if (url.pathname.endsWith("/storage/options"))
          return Response.json({
            success: true,
            message: "",
            data:
              scenario === "missing instance id"
                ? [{ type: "u115" }]
                : [
                    { id: storageId, type: "u115" },
                    { id: otherStorageId, type: "u115" },
                    { id: "local", type: "local" },
                  ],
          });
        expect(url.pathname).toBe("/api/v1/storage/list");
        expect(url.searchParams.has("page")).toBe(false);
        expect(url.searchParams.has("count")).toBe(false);
        expect(init?.method).toBe("POST");
        expect(init?.redirect).toBe("error");
        expect(new Headers(init?.headers).get("X-API-KEY")).toBe("test-token");
        expect(JSON.parse(String(init?.body))).toEqual(directory);
        const data = structuredClone(scenario === "empty" ? [] : files);
        if (scenario === "duplicate identity") data[200] = files[0];
        if (scenario === "wrong parent") data[0].parent_fileid = "other-root";
        if (scenario === "missing parent") data[0].parent_fileid = null;
        if (scenario === "wrong storage") data[0].storage = "local";
        if (scenario === "wrong instance") data[0].storage = otherStorageId;
        if (scenario === "invalid path") data[0].path = "/Media/AV/../video.mp4";
        if (scenario === "wrong path") data[0].path = "/Media/Other/video.mp4";
        if (scenario === "numeric identity") Object.assign(data[0], { fileid: Number(files[0].fileid) });
        const headers: Record<string, string> = {
          "X-Total-Count": String(data.length),
          "X-Result-Count": String(data.length),
        };
        if (scenario === "missing total") delete headers["X-Total-Count"];
        if (scenario === "missing count") delete headers["X-Result-Count"];
        if (scenario === "invalid total") headers["X-Total-Count"] = "";
        if (scenario === "invalid count") headers["X-Result-Count"] = "invalid";
        if (scenario === "truncated") headers["X-Total-Count"] = String(data.length + 1);
        if (scenario === "over limit") headers["X-Total-Count"] = "10001";
        if (scenario === "paginated") headers["X-Page"] = "1";
        return Response.json(
          { success: scenario !== "business failure", message: "", data },
          { headers, status: scenario === "upstream failure" ? 503 : 200 },
        );
      });
      const client = new MoviePilotClient(
        { baseUrl: "https://mp.test", storage: "u115", rootPath: "/Media/AV" },
        "test-token",
        fetcher,
      );
      if (scenario === "complete" || scenario === "empty") {
        expect(await client.list(directory)).toEqual(scenario === "empty" ? [] : files);
      } else {
        const listing = client.list(
          scenario === "unknown instance" ? { ...directory, storage: "storage-unknown" } : directory,
        );
        await expect(listing).rejects.toThrow(expectedError);
        if (
          expectedError &&
          scenario !== "over limit" &&
          scenario !== "upstream failure" &&
          scenario !== "unknown instance"
        ) {
          await expect(listing).rejects.toThrow(`查询目录="${directory.path}"（ID="${directory.fileid}"）`);
          await expect(listing).rejects.toThrow(`（ID="${files[0].fileid}"）`);
          await expect(listing).rejects.not.toThrow("test-token");
        }
      }
      expect(fetcher).toHaveBeenCalledTimes(
        scenario === "missing instance id" || scenario === "unknown instance" ? 1 : 2,
      );
    }
  });

  it("requires explicit deletion success, never retries a lost response and redacts upstream errors", async () => {
    const progress = vi.fn();
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ success: true, message: "", data: [{ id: storageId, type: "u115" }] }))
      .mockResolvedValueOnce(Response.json({ success: false, message: "secret-test-token", data: null }))
      .mockRejectedValueOnce(new Error("secret-test-token"));
    const client = new MoviePilotClient(
      { baseUrl: "https://mp.test", storage: "u115", rootPath: "/Media/AV" },
      "secret-test-token",
      fetcher,
      { onProgress: progress },
    );
    await expect(client.deleteFile(files[0])).rejects.toThrow("业务请求未成功");
    await expect(client.deleteFile(files[0])).rejects.toThrow("连接失败或响应丢失");
    expect(fetcher).toHaveBeenCalledTimes(3);
    for (const [, init] of fetcher.mock.calls.filter(([, init]) => init?.body))
      expect(JSON.parse(String(init?.body)).storage).toBe(storageId);
    await expect(client.deleteFile({ ...files[0], storage: "storage-unknown" })).rejects.toThrow("存储实例不可用");
    const controller = new AbortController();
    const stalled = vi.fn<typeof fetch>((input, init) => {
      if (String(input).endsWith("/storage/options"))
        return Promise.resolve(Response.json({ success: true, message: "", data: [{ id: storageId, type: "u115" }] }));
      return new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("secret-test-token")), { once: true });
      });
    });
    const waiting = new MoviePilotClient(
      { baseUrl: "https://mp.test", storage: "u115", rootPath: "/Media/AV" },
      "secret-test-token",
      stalled,
      { signal: controller.signal, onProgress: progress },
    ).list(directory);
    const rejected = expect(waiting).rejects.toThrow("请求超时或操作已取消");
    await vi.waitFor(() => expect(stalled).toHaveBeenCalledTimes(2));
    controller.abort();
    await rejected;
    expect(stalled).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(progress.mock.calls)).not.toContain("secret-test-token");
    await expect(client.deleteFile(directory)).rejects.toThrow("已核验的文件身份");
    expect(fetcher).toHaveBeenCalledTimes(3);
  });
});
