import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  type MoviePilotConnection,
  type MoviePilotFile,
  type MoviePilotSettings,
  moviePilotEnvelopeSchema,
  moviePilotFilesSchema,
  moviePilotOptionsSchema,
  type StrmCloudBinding,
} from "@mdcz/shared/moviePilot";

const MAX_ENTRIES = 10_000;

export class MoviePilotRateLimitError extends Error {}

export class MoviePilotClient {
  private storages?: { id: string; type: string }[];

  constructor(
    private readonly settings: Omit<MoviePilotSettings, "token">,
    private readonly token: string,
    private readonly fetcher: typeof fetch = fetch,
    private readonly options: { signal?: AbortSignal; onProgress?: (message: string) => void } = {},
  ) {}

  private async request(endpoint: string, body?: MoviePilotFile, query = "") {
    const started = Date.now();
    const signal = this.options.signal
      ? AbortSignal.any([this.options.signal, AbortSignal.timeout(20_000)])
      : AbortSignal.timeout(20_000);
    const label = `${endpoint}${body ? ` ${body.path}` : ""}`;
    this.options.onProgress?.(`请求 MoviePilot ${label}`);
    let response: Response;
    try {
      signal.throwIfAborted();
      response = await this.fetcher(
        new URL(`api/v1/${endpoint}${query}`, `${this.settings.baseUrl.replace(/\/+$/u, "")}/`),
        {
          method: body ? "POST" : "GET",
          headers: { "X-API-KEY": this.token, "Content-Type": "application/json" },
          body: body ? JSON.stringify(body) : undefined,
          signal,
          redirect: "error",
        },
      );
    } catch {
      if (signal.aborted) throw new Error(`MoviePilot ${label}：请求超时或操作已取消`);
      throw new Error(`MoviePilot ${endpoint}：连接失败或响应丢失`);
    }
    if (response.status === 429 || response.status === 403)
      throw new MoviePilotRateLimitError(`MoviePilot ${label}：HTTP ${response.status}`);
    if (!response.ok) throw new Error(`MoviePilot ${label}：HTTP ${response.status}`);
    let bodyData: unknown;
    try {
      bodyData = await response.json();
    } catch {
      if (signal.aborted) throw new Error(`MoviePilot ${label}：读取响应超时或操作已取消`);
      throw new Error(`MoviePilot ${endpoint}：JSON 响应无效`);
    }
    const parsed = moviePilotEnvelopeSchema.safeParse(bodyData);
    if (
      parsed.success &&
      !parsed.data.success &&
      /风控|冷却|频繁|限流|too many requests|rate limit|\b429\b/iu.test(parsed.data.message)
    )
      throw new MoviePilotRateLimitError(`MoviePilot ${endpoint}：上游限制访问`);
    if (!parsed.success || !parsed.data.success) throw new Error(`MoviePilot ${endpoint}：业务请求未成功`);
    this.options.onProgress?.(`MoviePilot ${label} 完成，耗时 ${((Date.now() - started) / 1000).toFixed(1)} 秒`);
    return { data: parsed.data.data, headers: response.headers };
  }

  async test(reference: string = this.settings.storage): Promise<{ storage: string }> {
    if (!this.storages) {
      const { data } = await this.request("storage/options");
      this.storages = moviePilotOptionsSchema.parse(data);
    }
    const matches = this.storages.filter(
      (option) => option.type === this.settings.storage && (option.id === reference || option.type === reference),
    );
    if (!matches.length) throw new Error(`MoviePilot 的 u115 存储实例不可用：${JSON.stringify(reference)}`);
    if (matches.length !== 1) throw new Error("MoviePilot 配置了多个 u115 存储实例，无法自动选择");
    return { storage: matches[0].id };
  }

  async list(directory: MoviePilotFile): Promise<MoviePilotFile[]> {
    if (directory.type !== "dir") throw new Error("MoviePilot 目录身份无效");
    const { storage } = await this.test(directory.storage);
    // MoviePilot 先读取整个目录再切片；一次读取避免跨页混用不同时间的目录结果。
    const response = await this.request("storage/list", { ...directory, storage }, "?sort=name");
    const items = moviePilotFilesSchema.parse(response.data);
    const total = response.headers.get("X-Total-Count");
    const count = response.headers.get("X-Result-Count");
    if (items.length > MAX_ENTRIES || (total !== null && Number(total) > MAX_ENTRIES))
      throw new Error(`MoviePilot 目录超出 ${MAX_ENTRIES} 项扫描上限：${directory.path}`);
    if (
      total === null ||
      count === null ||
      !/^\d+$/u.test(total) ||
      !/^\d+$/u.test(count) ||
      Number(total) !== items.length ||
      Number(count) !== items.length ||
      response.headers.has("X-Page") ||
      response.headers.has("X-Page-Size")
    )
      throw new Error(
        `MoviePilot 未返回可核验的完整目录：${directory.path}（总数=${total ?? "缺失"}，返回数=${count ?? "缺失"}，实际=${items.length}）；请检查 MoviePilot 版本及代理是否保留数量响应头`,
      );
    const directoryPath = path.posix.normalize(directory.path).replace(/\/$/u, "") || "/";
    const seen = new Set<string>();
    for (const item of items) {
      const itemPath = item.path.replace(/\/$/u, "");
      const problems: string[] = [];
      if (item.storage !== storage)
        problems.push(`存储实例不匹配（预期=${JSON.stringify(storage)}，实际=${JSON.stringify(item.storage)}）`);
      if (item.parent_fileid !== directory.fileid)
        problems.push(
          `父目录 ID 不匹配（预期=${JSON.stringify(directory.fileid)}，实际=${JSON.stringify(item.parent_fileid ?? null)}）`,
        );
      if (
        !itemPath.startsWith("/") ||
        itemPath.includes("\\") ||
        itemPath.includes("\0") ||
        itemPath.split("/").some((part) => part === "." || part === "..")
      )
        problems.push("文件路径不合法");
      if (path.posix.dirname(itemPath) !== directoryPath)
        problems.push(
          `文件路径不属于查询目录（预期父目录=${JSON.stringify(directoryPath)}，实际父目录=${JSON.stringify(path.posix.dirname(itemPath))}）`,
        );
      if (seen.has(item.fileid)) problems.push("目录返回重复文件 ID");
      if (problems.length)
        throw new Error(
          `无法核验 MoviePilot 目录归属或文件身份：${problems.join("；")}；查询目录=${JSON.stringify(directory.path)}（ID=${JSON.stringify(directory.fileid)}），返回项=${JSON.stringify(item.path)}（ID=${JSON.stringify(item.fileid)}）`,
        );
      seen.add(item.fileid);
    }
    return items;
  }

  async resolveRoot(
    reference: string = this.settings.storage,
  ): Promise<{ root: MoviePilotFile; ancestors: MoviePilotFile[] }> {
    let directory: MoviePilotFile = { storage: reference, path: "/", type: "dir", fileid: "0" };
    const ancestors: MoviePilotFile[] = [];
    for (const part of path.posix.normalize(this.settings.rootPath).split("/").filter(Boolean)) {
      const matches = (await this.list(directory)).filter((item) => item.type === "dir" && item.name === part);
      if (matches.length !== 1) throw new Error("无法唯一确定 MoviePilot 允许访问的根目录");
      directory = matches[0];
      ancestors.push(directory);
    }
    if (!ancestors.length) throw new Error("不能将云盘根目录设为允许访问的目录");
    return { root: directory, ancestors };
  }

  async index(
    connection: MoviePilotConnection,
  ): Promise<Map<string, { target: MoviePilotFile; ancestors: MoviePilotFile[] }[]>> {
    this.options.onProgress?.(`开始建立 115 来源索引：${connection.rootPath}`);
    const resolved = await this.resolveRoot(connection.root.storage);
    if (resolved.root.fileid !== connection.root.fileid)
      throw new Error("MoviePilot 允许访问的根目录身份已变化，请重新连接并绑定");
    const queue = [{ directory: resolved.root, ancestors: resolved.ancestors }];
    const visited = new Set<string>();
    const index = new Map<string, { target: MoviePilotFile; ancestors: MoviePilotFile[] }[]>();
    let scanned = 0;
    for (let current = queue.shift(); current; current = queue.shift()) {
      if (visited.has(current.directory.fileid) || visited.size >= 1_000)
        throw new Error("MoviePilot 目录遍历结果不明确或超出扫描上限");
      visited.add(current.directory.fileid);
      this.options.onProgress?.(
        `扫描目录 ${current.directory.path}，已扫描 ${visited.size - 1} 个目录、${scanned} 项，待扫描 ${queue.length + 1} 个目录`,
      );
      for (const item of await this.list(current.directory)) {
        if (++scanned > MAX_ENTRIES) throw new Error("MoviePilot 资源扫描超出上限");
        if (item.type === "dir") queue.push({ directory: item, ancestors: [...current.ancestors, item] });
        else {
          if (!item.pickcode) continue;
          const matches = index.get(item.pickcode) ?? [];
          matches.push({ target: item, ancestors: current.ancestors });
          index.set(item.pickcode, matches);
        }
      }
      if (queue.length) await delay(200);
    }
    this.options.onProgress?.(`115 来源索引完成：${visited.size} 个目录、${scanned} 项`);
    return index;
  }

  async verify(connection: MoviePilotConnection, binding: StrmCloudBinding): Promise<MoviePilotFile | undefined> {
    if (
      binding.connectionId !== connection.id ||
      !binding.ancestors.some(
        (item) =>
          item.fileid === connection.root.fileid &&
          path.posix.normalize(item.path).replace(/\/$/u, "") ===
            path.posix.normalize(connection.rootPath).replace(/\/$/u, ""),
      )
    )
      throw new Error("MoviePilot 来源绑定已变化");
    const { storage } = await this.test(connection.root.storage);
    for (const item of [binding.target, ...binding.ancestors]) {
      if ((await this.test(item.storage)).storage !== storage) throw new Error("MoviePilot 来源绑定的存储实例已变化");
    }
    let directory: MoviePilotFile = { storage, path: "/", type: "dir", fileid: "0" };
    for (const ancestor of binding.ancestors) {
      const matches = (await this.list(directory)).filter(
        (item) => item.type === "dir" && item.fileid === ancestor.fileid && item.path === ancestor.path,
      );
      if (matches.length !== 1) throw new Error("MoviePilot 绑定的目录已移动或变化");
      directory = matches[0];
    }
    const items = await this.list(directory);
    const target = items.find((item) => item.fileid === binding.target.fileid);
    if (!target) return undefined;
    if (
      target.type !== "file" ||
      target.pickcode !== binding.target.pickcode ||
      target.size !== binding.target.size ||
      target.path !== binding.target.path ||
      target.parent_fileid !== binding.target.parent_fileid ||
      items.filter((item) => item.pickcode === target.pickcode).length !== 1
    )
      throw new Error("MoviePilot 目标身份已变化");
    return target;
  }

  async deleteFile(file: MoviePilotFile): Promise<void> {
    if (file.type !== "file" || !file.fileid || !file.parent_fileid || !file.pickcode || file.size == null)
      throw new Error("MoviePilot 删除操作需要已核验的文件身份");
    const { storage } = await this.test(file.storage);
    await this.request("storage/delete", { ...file, storage });
  }
}
