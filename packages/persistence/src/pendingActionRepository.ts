import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray, isNull, lte, or, sql } from "drizzle-orm";
import type { PersistenceDatabase } from "./database";
import { pendingActions, pendingItems } from "./schema";

export type PendingActionRecord = typeof pendingActions.$inferSelect;

export class PendingActionRepository {
  constructor(private readonly database: PersistenceDatabase) {}

  list(): PendingActionRecord[] {
    return this.database.db
      .select()
      .from(pendingActions)
      .orderBy(
        sql`case
          when ${pendingActions.status} = 'running' then 0
          when ${pendingActions.status} in ('queued', 'retrying') then 1
          else 2
        end`,
        asc(pendingActions.createdAt),
        sql`rowid asc`,
      )
      .all();
  }

  hasReady(): boolean {
    return Boolean(
      this.database.sqlite
        .prepare(
          "SELECT id FROM pending_actions WHERE status IN ('queued', 'retrying') AND (next_attempt_at IS NULL OR next_attempt_at <= ?) LIMIT 1",
        )
        .get(Date.now()),
    );
  }

  enqueue(
    input: Pick<PendingActionRecord, "itemId" | "itemUpdatedAt" | "action" | "inputJson" | "itemJson">,
  ): PendingActionRecord {
    return this.database.sqlite.transaction(() => {
      const active = this.database.db
        .select()
        .from(pendingActions)
        .where(
          and(
            eq(pendingActions.itemId, input.itemId),
            inArray(pendingActions.status, ["queued", "running", "retrying"]),
          ),
        )
        .get();
      if (active) {
        if (active.action !== input.action || active.inputJson !== input.inputJson)
          throw new Error("此文件已有正在执行的操作");
        return active;
      }
      const now = Date.now();
      const item = this.database.db.select().from(pendingItems).where(eq(pendingItems.id, input.itemId)).get();
      if (!item || item.updatedAt.getTime() !== input.itemUpdatedAt)
        throw new Error("提交期间条目已变化，请刷新后重试");
      const row: PendingActionRecord = {
        ...input,
        id: randomUUID(),
        status: "queued",
        progress: "等待执行",
        error: null,
        attempts: 0,
        nextAttemptAt: null,
        createdAt: now,
        updatedAt: now,
        completedAt: null,
      };
      this.database.db.insert(pendingActions).values(row).run();
      if (row.action === "delete" && item.taskId)
        this.database.db
          .delete(pendingActions)
          .where(
            and(
              eq(pendingActions.id, item.taskId),
              eq(pendingActions.action, "delete"),
              eq(pendingActions.status, "failed"),
            ),
          )
          .run();
      return row;
    })();
  }

  clearCompletedDeletions(): number {
    return this.database.db
      .delete(pendingActions)
      .where(and(eq(pendingActions.action, "delete"), eq(pendingActions.status, "completed")))
      .run().changes;
  }

  deleteJob(id: string): boolean {
    return this.database.sqlite.transaction(() => {
      const deleted =
        this.database.db
          .delete(pendingActions)
          .where(
            and(
              eq(pendingActions.id, id),
              eq(pendingActions.action, "delete"),
              inArray(pendingActions.status, ["failed", "completed"]),
            ),
          )
          .run().changes > 0;
      if (deleted)
        this.database.db
          .update(pendingItems)
          .set({ taskId: null, taskKind: null })
          .where(and(eq(pendingItems.taskId, id), eq(pendingItems.taskKind, "action")))
          .run();
      return deleted;
    })();
  }

  completeManually(ids: readonly string[]): void {
    if (!ids.length) return;
    const now = Date.now();
    this.database.db
      .update(pendingActions)
      .set({
        status: "completed",
        progress: "manual_cleanup",
        error: null,
        nextAttemptAt: null,
        updatedAt: now,
        completedAt: now,
      })
      .where(and(inArray(pendingActions.id, [...ids]), eq(pendingActions.status, "failed")))
      .run();
  }

  recover(): void {
    this.database.db
      .update(pendingActions)
      .set({ status: "queued", progress: "服务重启，等待继续", updatedAt: Date.now() })
      .where(eq(pendingActions.status, "running"))
      .run();
  }

  claim(): PendingActionRecord | undefined {
    return this.database.sqlite.transaction(() => {
      const row = this.database.db
        .select()
        .from(pendingActions)
        .where(
          and(
            inArray(pendingActions.status, ["queued", "retrying"]),
            or(isNull(pendingActions.nextAttemptAt), lte(pendingActions.nextAttemptAt, Date.now())),
          ),
        )
        .orderBy(asc(pendingActions.createdAt), sql`rowid asc`)
        .get();
      if (!row) return;
      return this.database.db
        .update(pendingActions)
        .set({
          status: "running",
          progress: "正在核验",
          attempts: row.attempts + 1,
          nextAttemptAt: null,
          updatedAt: Date.now(),
        })
        .where(eq(pendingActions.id, row.id))
        .returning()
        .get();
    })();
  }

  progress(id: string, progress: string): void {
    this.database.db
      .update(pendingActions)
      .set({ progress, updatedAt: Date.now() })
      .where(eq(pendingActions.id, id))
      .run();
  }

  finish(row: PendingActionRecord, error?: string, retryAt?: number): void {
    this.database.sqlite.transaction(() => {
      const now = Date.now();
      this.database.db
        .update(pendingActions)
        .set({
          status: retryAt ? "retrying" : error ? "failed" : "completed",
          progress: retryAt ? "等待自动重试" : error ? "需要人工处理" : "处理完成",
          error: error ?? null,
          nextAttemptAt: retryAt ?? null,
          updatedAt: now,
          completedAt: retryAt ? null : now,
        })
        .where(eq(pendingActions.id, row.id))
        .run();
      if (error && !retryAt)
        this.database.db
          .update(pendingItems)
          .set({
            taskId: row.id,
            kind: row.action === "delete" ? "failed" : "uncensored",
            taskKind: "action",
            updatedAt: new Date(now),
            detail: `${row.action === "delete" ? "删除" : "确认类型"}失败：${error}`,
          })
          .where(and(eq(pendingItems.id, row.itemId), eq(pendingItems.updatedAt, new Date(row.itemUpdatedAt))))
          .run();
    })();
  }
}
