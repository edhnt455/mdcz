import type { DeletionBatchResult, DeletionJob } from "@mdcz/shared/deletions";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import { useState } from "react";
import { toast } from "sonner";
import { expect, test, vi } from "vitest";
import { render } from "vitest-browser-react";
import { api } from "./client";
import { DeletionTasksPage } from "./deletionTasks";
import { queryKeys } from "./lib/queryKeys";

const pending: DeletionJob = {
  id: "emby/pending",
  source: "emby",
  status: "pending",
  step: "validating",
  name: "Pending movie",
  libraryName: "Movies",
  linkPath: null,
  sourcePaths: [],
  cloudPath: null,
  cloudFileId: null,
  cloudSize: null,
  cloudDeleted: false,
  cloudPlanned: false,
  sharedResource: false,
  error: null,
  result: null,
  attempts: 0,
  nextAttemptAt: null,
  createdAt: 1,
  updatedAt: 1,
  completedAt: null,
  canRetry: false,
  retryRunId: null,
  retryPlanned: false,
};

test("deletion actions follow persisted progress, recover stalled requests and refresh cleared selections", async () => {
  const completed: DeletionJob = { ...pending, id: "emby/completed", name: "Finished movie", status: "completed" };
  let jobs = [pending, completed];
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  vi.spyOn(api.deletions, "list").mockImplementation(async () => ({ jobs }));
  vi.spyOn(api.deletions, "detail").mockImplementation(async ({ id }) => {
    const selected = jobs.find((job) => job.id === id);
    if (!selected) throw new Error("未找到删除任务");
    return selected;
  });
  const clear = vi
    .spyOn(api.deletions, "clearCompleted")
    .mockRejectedValueOnce(new Error("Clear failed"))
    .mockImplementation(async () => {
      jobs = jobs.filter((job) => job.status !== "completed");
      return { cleared: 1 };
    });
  const error = vi.spyOn(toast, "error");
  const success = vi.spyOn(toast, "success");
  let finishFirst!: (value: { runId: null }) => void;
  let finishSecond!: (value: { runId: null }) => void;
  const first = new Promise<{ runId: null }>((resolve) => {
    finishFirst = resolve;
  });
  const second = new Promise<{ runId: null }>((resolve) => {
    finishSecond = resolve;
  });
  const retry = vi.spyOn(api.deletions, "retry").mockReturnValueOnce(first).mockReturnValueOnce(second);
  function Workbench() {
    const [selectedId, onSelect] = useState<string | undefined>(completed.id);
    return <DeletionTasksPage selectedId={selectedId} onSelect={onSelect} />;
  }
  const routeTree = createRootRoute({ component: Workbench });
  const router = createRouter({ routeTree, history: createMemoryHistory({ initialEntries: ["/"] }) });
  const screen = await render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  try {
    await expect.element(screen.getByRole("heading", { name: completed.name })).toBeVisible();
    await screen.getByRole("button", { name: "未完成", exact: true }).click();
    await expect.element(screen.getByRole("heading", { name: pending.name })).toBeVisible();
    const next = { ...pending, id: "action/next", name: "Next movie", status: "running" as const };
    jobs = [{ ...pending, status: "completed" }, next, completed];
    await client.invalidateQueries({ queryKey: queryKeys.deletions.all });
    await expect.element(screen.getByRole("heading", { name: next.name })).toBeVisible();
    jobs = [pending, completed];
    await client.invalidateQueries({ queryKey: queryKeys.deletions.all });
    await screen.getByRole("button", { name: "全部任务", exact: true }).click();
    await expect.element(screen.getByRole("heading", { name: completed.name })).toBeVisible();
    await screen.getByRole("button", { name: "清除已结束记录" }).click();
    await expect.poll(() => error.mock.calls).toEqual([["Clear failed"]]);
    await expect.element(screen.getByRole("button", { name: /Finished movie/ })).toBeVisible();
    await screen.getByRole("button", { name: "清除已结束记录" }).click();
    await expect.element(screen.getByRole("heading", { name: pending.name })).toBeVisible();
    await expect.element(screen.getByRole("button", { name: /Finished movie/ })).not.toBeInTheDocument();
    await expect.element(screen.getByRole("button", { name: "清除已结束记录" })).toBeDisabled();
    await expect.element(screen.getByRole("alert")).not.toBeInTheDocument();
    expect(clear).toHaveBeenCalledTimes(2);
    expect(success).toHaveBeenCalledExactlyOnceWith("已清除已结束记录");
    jobs = [
      {
        ...pending,
        source: "duplicate",
        status: "needs_review",
        step: "cleaning_source",
        cloudPlanned: true,
        cloudDeleted: true,
        canRetry: true,
        updatedAt: 2,
        error: "来源清理失败",
      },
    ];
    await client.invalidateQueries({ queryKey: queryKeys.deletions.all });
    const resume = screen.getByRole("button", { name: "继续已确认的删除" });
    await resume.click();
    await expect.element(screen.getByRole("button", { name: "加载中…" })).toBeDisabled();
    jobs = [{ ...jobs[0], status: "running", canRetry: false, updatedAt: 3, error: null }];
    await client.invalidateQueries({ queryKey: queryKeys.deletions.all });
    await expect.element(resume).not.toBeInTheDocument();
    jobs = [{ ...jobs[0], status: "needs_review", canRetry: true, updatedAt: 4, error: "来源仍无法清理" }];
    await client.invalidateQueries({ queryKey: queryKeys.deletions.all });
    await expect.element(resume).toBeEnabled();
    await expect.element(screen.getByRole("alert")).toHaveTextContent("来源仍无法清理");
    await resume.click();
    expect(retry).toHaveBeenCalledTimes(2);
    finishFirst({ runId: null });
    await expect.poll(() => success.mock.calls.length).toBe(2);
    await expect.element(screen.getByRole("button", { name: "加载中…" })).toBeDisabled();
    finishSecond({ runId: null });
    await expect.element(resume).toBeEnabled();
    for (const result of [
      "deep_delete_required",
      "file_still_exists",
      "would_remove_records",
      "would_delete_strm_resource",
      "would_keep_shared_resource",
    ]) {
      const observed = result.startsWith("would_");
      jobs = [{ ...pending, status: "ignored", result, canRetry: observed }];
      await client.invalidateQueries({ queryKey: queryKeys.deletions.all });
      await expect.element(screen.getByRole("list", { name: "查看删除流程" })).not.toBeInTheDocument();
      await expect.element(screen.getByText("等待执行", { exact: true })).not.toBeInTheDocument();
      await expect
        .element(screen.getByRole("button", { name: /Pending movie/ }))
        .toHaveTextContent(observed ? "观察完成" : "已忽略");
      await expect.element(screen.getByRole("button", { name: /Pending movie/ })).not.toHaveTextContent("核验当前影片");
      await expect.element(screen.getByRole("heading", { name: "处理结果 / 原因" })).toBeVisible();
      if (result === "deep_delete_required")
        await expect
          .element(screen.getByText("旧版普通删除通知已忽略，核对资源后重新发送通知可触发深度删除"))
          .toBeVisible();
      if (observed) await expect.element(screen.getByRole("button", { name: "重试未完成步骤" })).toBeEnabled();
      else await expect.element(screen.getByRole("button", { name: "重试未完成步骤" })).not.toBeInTheDocument();
    }
    jobs = [{ ...pending, status: "completed" }];
    await client.invalidateQueries({ queryKey: queryKeys.deletions.all });
    await expect.element(screen.getByRole("list", { name: "查看删除流程" })).toBeVisible();
    await screen.getByRole("button", { name: "清除已结束记录" }).click();
    await expect.element(screen.getByText("暂无删除任务")).toBeVisible();
    await expect.element(screen.getByText("选择任务，查看删除进度")).toBeVisible();
    await expect.element(screen.getByRole("alert")).not.toBeInTheDocument();
  } finally {
    finishFirst({ runId: null });
    finishSecond({ runId: null });
    screen.unmount();
    client.clear();
    vi.restoreAllMocks();
  }
});

test("batch selection follows the filter, isolates failures and confirms record deletion", async () => {
  const first: DeletionJob = {
    ...pending,
    id: "emby/first",
    name: "First movie",
    status: "needs_review",
    canRetry: true,
  };
  const second: DeletionJob = { ...first, id: "emby/second", name: "Second movie" };
  const completed: DeletionJob = { ...pending, id: "emby/completed", name: "Finished movie", status: "completed" };
  const running: DeletionJob = { ...pending, id: "emby/running", name: "Running movie", status: "running" };
  let jobs = [first, second, completed, running];
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  vi.spyOn(api.deletions, "list").mockImplementation(async () => ({ jobs }));
  vi.spyOn(api.deletions, "detail").mockImplementation(async ({ id }) => {
    const selected = jobs.find((job) => job.id === id);
    if (!selected) throw new Error("未找到删除任务");
    return selected;
  });
  let finishRetry!: (result: DeletionBatchResult) => void;
  const retry = vi.spyOn(api.deletions, "retryBatch").mockReturnValue(
    new Promise((resolve) => {
      finishRetry = resolve;
    }),
  );
  const remove = vi
    .spyOn(api.deletions, "deleteBatch")
    .mockRejectedValueOnce(new Error("Delete request failed"))
    .mockImplementation(async ({ ids }) => {
      const processed = ids.filter((id) => id !== second.id);
      jobs = jobs.filter((job) => !processed.includes(job.id));
      return { processed, failed: [{ id: second.id, error: "Task is now running" }] };
    });
  const success = vi.spyOn(toast, "success");
  const error = vi.spyOn(toast, "error");
  function Workbench() {
    const [selectedId, onSelect] = useState<string | undefined>(completed.id);
    return <DeletionTasksPage selectedId={selectedId} onSelect={onSelect} />;
  }
  const routeTree = createRootRoute({ component: Workbench });
  const router = createRouter({ routeTree, history: createMemoryHistory({ initialEntries: ["/"] }) });
  const screen = await render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  try {
    await expect.element(screen.getByRole("heading", { name: completed.name })).toBeVisible();
    const all = screen.getByRole("checkbox", { name: "全选当前筛选" });
    await screen.getByRole("checkbox", { name: "选择任务：First movie" }).click();
    await expect.element(screen.getByRole("heading", { name: completed.name })).toBeVisible();
    await expect.element(all).toHaveAttribute("aria-checked", "mixed");
    await screen.getByRole("button", { name: "未完成", exact: true }).click();
    await expect.element(screen.getByText("已选 0 项")).toBeVisible();
    await all.click();
    await expect.element(screen.getByText("已选 3 项")).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "批量删除 (2)", exact: true })).toBeEnabled();
    await screen.getByRole("button", { name: "全部任务", exact: true }).click();
    await expect.element(screen.getByText("已选 0 项")).toBeVisible();
    await all.click();
    await screen.getByRole("checkbox", { name: "选择任务：Second movie" }).click();
    await expect.element(screen.getByRole("button", { name: "批量重试 (1)", exact: true })).toBeEnabled();
    await all.click();
    await screen.getByRole("button", { name: "批量重试 (2)", exact: true }).click();
    expect(retry).toHaveBeenCalledExactlyOnceWith({ ids: [first.id, second.id] });
    await expect.element(all).toBeDisabled();
    await expect.element(screen.getByRole("button", { name: "清除已结束记录" })).toBeDisabled();
    jobs = [{ ...first, status: "running", canRetry: false }, second, completed, running];
    finishRetry({ processed: [first.id], failed: [{ id: second.id, error: "Retry failed" }] });
    await expect.element(screen.getByText("已选 1 项")).toBeVisible();
    await expect.element(screen.getByRole("checkbox", { name: "选择任务：Second movie" })).toBeChecked();
    await expect.element(screen.getByRole("alert")).toHaveTextContent("Second movie：Retry failed");
    expect(success).toHaveBeenCalledWith("已重试 1 项任务");
    expect(error).toHaveBeenCalledWith("1 项任务未能处理，请查看失败明细");
    await screen.getByRole("button", { name: "批量删除 (1)", exact: true }).click();
    await expect.element(screen.getByRole("dialog")).toHaveTextContent("保留本地文件、115 文件和媒体库记录");
    await expect.element(screen.getByRole("dialog")).not.toHaveTextContent("Retry failed");
    await screen.getByRole("button", { name: "取消", exact: true }).click();
    expect(remove).not.toHaveBeenCalled();
    await all.click();
    await screen.getByRole("button", { name: "批量删除 (2)", exact: true }).click();
    await expect.element(screen.getByRole("dialog")).toHaveTextContent("删除 2 条任务记录？");
    await screen.getByRole("button", { name: "删除任务记录", exact: true }).click();
    await expect.element(screen.getByRole("dialog")).toHaveTextContent("Delete request failed");
    await expect.element(screen.getByRole("button", { name: "删除任务记录", exact: true })).toBeEnabled();
    await screen.getByRole("button", { name: "删除任务记录", exact: true }).click();
    expect(remove.mock.calls).toEqual([[{ ids: [second.id, completed.id] }], [{ ids: [second.id, completed.id] }]]);
    await expect.element(screen.getByRole("dialog")).not.toBeInTheDocument();
    await expect.element(screen.getByRole("button", { name: /Finished movie/ })).not.toBeInTheDocument();
    await expect.element(screen.getByRole("heading", { name: first.name })).toBeVisible();
    await expect.element(screen.getByText("已选 1 项")).toBeVisible();
    await expect.element(screen.getByRole("alert")).toHaveTextContent("Second movie：Task is now running");
    expect(success).toHaveBeenCalledWith("已删除 1 条任务记录");
    jobs = jobs.map((job) => (job.id === second.id ? { ...job, status: "running", canRetry: false } : job));
    await client.invalidateQueries({ queryKey: queryKeys.deletions.all });
    await expect.element(screen.getByRole("button", { name: "批量重试 (0)", exact: true })).toBeDisabled();
    await expect.element(screen.getByRole("button", { name: "批量删除 (0)", exact: true })).toBeDisabled();
    jobs = jobs.filter((job) => job.id !== second.id);
    await client.invalidateQueries({ queryKey: queryKeys.deletions.all });
    await expect.element(screen.getByText("已选 0 项")).toBeVisible();
  } finally {
    finishRetry({ processed: [], failed: [] });
    await screen.unmount();
    client.clear();
    vi.restoreAllMocks();
  }
});
