import { randomUUID } from "node:crypto";
import path from "node:path";
import { filesystemPathKey, isPathInside } from "@mdcz/media-store";
import { and, asc, desc, eq, inArray, isNull, lt, lte, notInArray, sql } from "drizzle-orm";
import type { PersistenceDatabase } from "./database";
import { LibraryRepository } from "./libraryRepository";
import {
  embyDeletionEvents,
  embyNotificationReceipts,
  libraryItemFiles,
  libraryItems,
  mediaRoots,
  pendingItems,
  scrapeRuns,
  siteResults,
  strmCloudBindings,
} from "./schema";

export type EmbyDeletionEventRow = typeof embyDeletionEvents.$inferSelect;
export interface EmbyDeletionLibraryBinding {
  id: string;
  outputPath: string;
  realPath: string;
  marker: string;
  source?: { path: string; realPath: string; marker: string };
}

export class EmbyDeletionRepository {
  constructor(private readonly database: PersistenceDatabase) {}

  ignorePendingLibraryDeletions(completedAt = Date.now()): void {
    this.database.db
      .update(embyDeletionEvents)
      .set({ status: "ignored", result: "settings_changed", completedAt })
      .where(and(eq(embyDeletionEvents.status, "pending"), eq(embyDeletionEvents.eventType, "library.deleted")))
      .run();
  }

  clearUnblockedBindings(): void {
    this.database.db.delete(strmCloudBindings).where(eq(strmCloudBindings.blocked, false)).run();
  }

  hasCloudWork(): boolean {
    return Boolean(
      this.database.db
        .select({ id: embyDeletionEvents.id })
        .from(embyDeletionEvents)
        .where(
          and(
            eq(embyDeletionEvents.eventType, "deep.delete"),
            sql`${embyDeletionEvents.status} in ('pending', 'needs_review')`,
          ),
        )
        .limit(1)
        .get(),
    );
  }

  binding(fileId: string) {
    return this.database.db.select().from(strmCloudBindings).where(eq(strmCloudBindings.fileId, fileId)).get();
  }

  bind(values: typeof strmCloudBindings.$inferInsert): void {
    if (this.binding(values.fileId)?.blocked) throw new Error("STRM 来源已因删除操作被禁用，请检查后再重新绑定");
    this.database.db
      .insert(strmCloudBindings)
      .values(values)
      .onConflictDoUpdate({ target: strmCloudBindings.fileId, set: values })
      .run();
  }

  suppress(fileIds: readonly string[]): void {
    if (fileIds.length)
      this.database.db
        .update(strmCloudBindings)
        .set({ blocked: true })
        .where(inArray(strmCloudBindings.fileId, [...fileIds]))
        .run();
  }

  relatedBindings(connectionId: string, cloudFileId: string) {
    return this.database.db
      .select()
      .from(strmCloudBindings)
      .where(
        sql`json_extract(${strmCloudBindings.snapshotJson}, '$.connectionId') = ${connectionId} and json_extract(${strmCloudBindings.snapshotJson}, '$.target.fileid') = ${cloudFileId}`,
      )
      .all();
  }

  relatedSourcePaths(targets: readonly { connectionId: string; fileId: string }[]): Map<string, string[]> {
    const unique = [
      ...new Map(targets.map((target) => [JSON.stringify([target.connectionId, target.fileId]), target])).values(),
    ];
    const result = new Map<string, string[]>();
    for (let offset = 0; offset < unique.length; offset += 200) {
      const batch = unique.slice(offset, offset + 200);
      const where = batch
        .map(
          () =>
            "(json_extract(snapshot_json, '$.connectionId') = ? AND json_extract(snapshot_json, '$.target.fileid') = ?)",
        )
        .join(" OR ");
      const rows = this.database.sqlite
        .prepare<unknown[], { connectionId: string; fileId: string; sourcePath: string }>(`
        SELECT json_extract(snapshot_json, '$.connectionId') AS connectionId,
          json_extract(snapshot_json, '$.target.fileid') AS fileId, source_path AS sourcePath
        FROM strm_cloud_bindings WHERE ${where}`)
        .all(...batch.flatMap((target) => [target.connectionId, target.fileId]));
      for (const row of rows) {
        const key = JSON.stringify([row.connectionId, row.fileId]);
        const paths = result.get(key) ?? [];
        paths.push(row.sourcePath);
        result.set(key, paths);
      }
    }
    return result;
  }

  otherReference(
    fileId: string | null,
    connectionId: string,
    cloudFileId: string,
    resource: string | undefined,
  ): string | undefined {
    const row = this.database.sqlite
      .prepare<unknown[], { root: string; relative: string }>(`
      SELECT coalesce(r.real_path, r.host_path) AS root, f.root_relative_path AS relative
      FROM library_item_files f JOIN media_roots r ON r.id = f.root_id
      LEFT JOIN strm_cloud_bindings b ON b.file_id = f.id
      WHERE f.id != ? AND (
        CASE WHEN json_valid(f.strm_source_json) THEN json_extract(f.strm_source_json, '$.resourceIdentity') END = ?
        OR CASE WHEN json_valid(b.snapshot_json) THEN (
          json_extract(b.snapshot_json, '$.connectionId') = ?
          AND json_extract(b.snapshot_json, '$.target.fileid') = ?
          AND json_extract(b.snapshot_json, '$.fileUpdatedAt') = f.updated_at
        ) END
      ) LIMIT 1
    `)
      .get(fileId ?? "", resource ?? null, connectionId, cloudFileId);
    return row ? filesystemPathKey(path.resolve(row.root, row.relative)) : undefined;
  }

  jobs(): EmbyDeletionEventRow[] {
    const table = this.database.db.select().from(embyDeletionEvents);
    return [
      ...table.where(notInArray(embyDeletionEvents.status, ["completed", "ignored"])).all(),
      ...this.database.db
        .select()
        .from(embyDeletionEvents)
        .where(inArray(embyDeletionEvents.status, ["completed", "ignored"]))
        .orderBy(desc(embyDeletionEvents.receivedAt))
        .all(),
    ];
  }

  clearCompleted(processingIds: readonly string[]): number {
    return this.database.db
      .delete(embyDeletionEvents)
      .where(
        and(
          inArray(embyDeletionEvents.status, ["completed", "ignored"]),
          processingIds.length ? notInArray(embyDeletionEvents.id, [...processingIds]) : undefined,
        ),
      )
      .run().changes;
  }

  deleteJob(id: string, paused: boolean): boolean {
    return (
      this.database.db
        .delete(embyDeletionEvents)
        .where(
          and(
            eq(embyDeletionEvents.id, id),
            inArray(
              embyDeletionEvents.status,
              paused ? ["pending", "needs_review", "completed", "ignored"] : ["needs_review", "completed", "ignored"],
            ),
          ),
        )
        .run().changes > 0
    );
  }

  associationCounts(connectionId?: string) {
    const verified =
      this.database.db
        .select({ count: sql<number>`count(*)` })
        .from(strmCloudBindings)
        .innerJoin(libraryItemFiles, eq(libraryItemFiles.id, strmCloudBindings.fileId))
        .where(
          sql`${strmCloudBindings.blocked} = 0 and json_extract(${strmCloudBindings.snapshotJson}, '$.connectionId') = ${connectionId ?? null} and json_extract(${strmCloudBindings.snapshotJson}, '$.fileUpdatedAt') = ${libraryItemFiles.updatedAt}`,
        )
        .get()?.count ?? 0;
    const blocked =
      this.database.db
        .select({ count: sql<number>`count(*)` })
        .from(strmCloudBindings)
        .where(eq(strmCloudBindings.blocked, true))
        .get()?.count ?? 0;
    return { verified, blocked };
  }

  retry(id: string): void {
    const row = this.database.db.select().from(embyDeletionEvents).where(eq(embyDeletionEvents.id, id)).get();
    if (
      !row ||
      !(
        row.status === "pending" ||
        row.status === "needs_review" ||
        (row.status === "ignored" &&
          ["would_remove_records", "would_delete_strm_resource", "would_keep_shared_resource"].includes(
            row.result ?? "",
          ))
      )
    )
      throw new Error("只能重试未完成的任务或观察模式下的删除事件");
    this.update(id, { status: "pending", attempts: 0, result: null, completedAt: null, nextAttemptAt: Date.now() });
  }

  findFile(absolutePath: string) {
    for (const root of this.database.db.select().from(mediaRoots).all()) {
      for (const rootPath of new Set(
        [root.hostPath, root.realPath].filter((value): value is string => Boolean(value)),
      )) {
        if (!isPathInside(rootPath, absolutePath)) continue;
        const relativePath = path.relative(rootPath, absolutePath).split(path.sep).join("/");
        const file = this.database.db
          .select()
          .from(libraryItemFiles)
          .where(and(eq(libraryItemFiles.rootId, root.id), eq(libraryItemFiles.rootRelativePath, relativePath)))
          .get();
        if (file) return file;
      }
    }
    return undefined;
  }

  findDeepDeletion(serverId: string, absolutePath: string): EmbyDeletionEventRow | undefined {
    return this.database.db
      .select()
      .from(embyDeletionEvents)
      .where(
        and(
          eq(embyDeletionEvents.serverId, serverId),
          eq(embyDeletionEvents.path, absolutePath),
          eq(embyDeletionEvents.eventType, "deep.delete"),
        ),
      )
      .orderBy(desc(embyDeletionEvents.receivedAt))
      .limit(1)
      .get();
  }

  knownFiles(bindings: readonly EmbyDeletionLibraryBinding[], unbound?: { connectionId?: string; fileId?: string }) {
    if (!bindings.length) return [];
    return this.database.db
      .select({ file: libraryItemFiles, root: mediaRoots, number: libraryItems.number })
      .from(libraryItemFiles)
      .innerJoin(mediaRoots, eq(libraryItemFiles.rootId, mediaRoots.id))
      .innerJoin(libraryItems, eq(libraryItemFiles.itemId, libraryItems.id))
      .where(
        unbound
          ? and(
              unbound.fileId ? eq(libraryItemFiles.id, unbound.fileId) : undefined,
              sql`lower(substr(${libraryItemFiles.rootRelativePath}, -5)) = '.strm' AND NOT EXISTS (
          SELECT 1 FROM strm_cloud_bindings b WHERE b.file_id = ${libraryItemFiles.id}
          AND (b.blocked = 1 OR (json_extract(b.snapshot_json, '$.connectionId') = ${unbound.connectionId ?? null}
            AND json_extract(b.snapshot_json, '$.fileUpdatedAt') = ${libraryItemFiles.updatedAt})))`,
            )
          : undefined,
      )
      .all()
      .flatMap(({ file, root, number }) => {
        const absolutePath = filesystemPathKey(path.resolve(root.hostPath, file.rootRelativePath));
        const binding = bindings.find(
          (binding) => absolutePath !== binding.outputPath && isPathInside(binding.outputPath, absolutePath),
        );
        return binding ? [{ file, path: absolutePath, libraryId: binding.id, number }] : [];
      });
  }

  receipt(id: string): { id: string; status: EmbyDeletionEventRow["status"] } | undefined {
    const row = this.database.db
      .select()
      .from(embyNotificationReceipts)
      .where(eq(embyNotificationReceipts.id, id))
      .get();
    return row ? JSON.parse(row.resultJson) : undefined;
  }

  rememberReceipt(
    id: string,
    result: { id: string; status: EmbyDeletionEventRow["status"] },
    receivedAt: number,
  ): void {
    this.database.db
      .insert(embyNotificationReceipts)
      .values({ id, resultJson: JSON.stringify(result), receivedAt })
      .onConflictDoNothing()
      .run();
  }

  enqueue(input: Omit<typeof embyDeletionEvents.$inferInsert, "id">, receiptId?: string) {
    return this.database.sqlite.transaction(() => {
      const id = randomUUID();
      this.database.db
        .insert(embyDeletionEvents)
        .values({ ...input, id })
        .onConflictDoNothing({ target: embyDeletionEvents.dedupKey })
        .run();
      const event = this.database.db
        .select()
        .from(embyDeletionEvents)
        .where(eq(embyDeletionEvents.dedupKey, input.dedupKey))
        .get();
      if (!event) throw new Error("Emby 删除事件未保存");
      if (receiptId) this.rememberReceipt(receiptId, { id: event.id, status: event.status }, input.receivedAt);
      return { event, duplicate: event.id !== id };
    })();
  }

  due(now: number): EmbyDeletionEventRow[] {
    return this.database.db
      .select()
      .from(embyDeletionEvents)
      .where(and(eq(embyDeletionEvents.status, "pending"), lte(embyDeletionEvents.nextAttemptAt, now)))
      .orderBy(asc(embyDeletionEvents.receivedAt))
      .limit(20)
      .all();
  }

  update(id: string, patch: Partial<typeof embyDeletionEvents.$inferInsert>): void {
    this.database.db.update(embyDeletionEvents).set(patch).where(eq(embyDeletionEvents.id, id)).run();
  }

  event(id: string): EmbyDeletionEventRow | undefined {
    return this.database.db.select().from(embyDeletionEvents).where(eq(embyDeletionEvents.id, id)).get();
  }

  finish(id: string, status: "completed" | "ignored" | "needs_review", result: string, now: number): void {
    this.update(id, { status, result, completedAt: now });
  }

  hasLiveScrapes(): boolean {
    return Boolean(
      this.database.db
        .select({ id: scrapeRuns.id })
        .from(scrapeRuns)
        .where(isNull(scrapeRuns.disposition))
        .limit(1)
        .get(),
    );
  }

  clean(event: EmbyDeletionEventRow, now: number): boolean {
    return this.database.sqlite.transaction(() => {
      if (
        this.database.db.select().from(embyDeletionEvents).where(eq(embyDeletionEvents.id, event.id)).get()?.status !==
        "pending"
      )
        return false;
      const file = this.database.db
        .select()
        .from(libraryItemFiles)
        .where(eq(libraryItemFiles.id, event.fileId ?? ""))
        .get();
      if (!file) {
        this.finish(event.id, "completed", "already_removed", now);
        return false;
      }
      if (file.itemId !== event.movieId || file.updatedAt.getTime() !== event.fileUpdatedAt) {
        this.finish(event.id, "ignored", "file_record_changed", now);
        return false;
      }
      this.removeRecords(file);
      this.update(event.id, { step: "completed" });
      this.finish(event.id, "completed", "records_removed", now);
      return true;
    })();
  }

  assertLocalRemoval(file: typeof libraryItemFiles.$inferSelect, sourcePath: string) {
    if (
      this.database.sqlite
        .prepare(`
      SELECT 1 FROM library_item_files WHERE id <> ? AND (
        retained_source_identity = ? OR entry_identity = ? OR json_extract(strm_source_json, '$.sourcePath') = ?)
      UNION ALL SELECT 1 FROM strm_cloud_bindings WHERE file_id <> ? AND source_path = ?
    `)
        .get(file.id, sourcePath, sourcePath, sourcePath, file.id, sourcePath)
    )
      throw new Error("Normal 来源仍被其他记录引用");
    if (
      this.database.sqlite
        .prepare(`
      SELECT 1 FROM emby_deletion_events WHERE file_id = ? AND status IN ('pending','needs_review')
      UNION ALL SELECT 1 FROM pending_items p LEFT JOIN pending_actions a ON a.item_id = p.id
        WHERE p.root_id = ? AND p.relative_path = ? AND (p.deletion_json IS NOT NULL OR a.status IN ('queued','running','retrying'))
    `)
        .get(file.id, file.rootId, file.rootRelativePath)
    )
      throw new Error("此文件还有未完成的处理任务");
  }

  removeLocalRecords(file: typeof libraryItemFiles.$inferSelect) {
    this.database.sqlite.transaction(() => {
      this.database.db.delete(strmCloudBindings).where(eq(strmCloudBindings.fileId, file.id)).run();
      this.removeRecords(file);
    })();
  }

  private removeRecords(file: typeof libraryItemFiles.$inferSelect) {
    const item = this.database.db.select().from(libraryItems).where(eq(libraryItems.id, file.itemId)).get();
    if (!item) throw new Error("Emby 删除目标影片不存在");
    this.database.db
      .delete(pendingItems)
      .where(and(eq(pendingItems.rootId, file.rootId), eq(pendingItems.relativePath, file.rootRelativePath)))
      .run();
    new LibraryRepository(this.database).removeFile(file.id);
    const number = item.number?.trim().toUpperCase();
    if (
      number &&
      !this.database.db
        .select({ id: libraryItems.id })
        .from(libraryItems)
        .where(sql`upper(trim(${libraryItems.number})) = ${number}`)
        .limit(1)
        .get() &&
      !this.database.db
        .select({ id: pendingItems.id })
        .from(pendingItems)
        .where(sql`upper(trim(${pendingItems.number})) = ${number}`)
        .limit(1)
        .get()
    ) {
      this.database.db.delete(siteResults).where(eq(siteResults.number, number)).run();
    }
  }

  pruneCompleted(now: number): void {
    this.database.db
      .delete(embyDeletionEvents)
      .where(
        and(
          lt(embyDeletionEvents.completedAt, now - 30 * 24 * 60 * 60_000),
          inArray(embyDeletionEvents.status, ["completed", "ignored"]),
        ),
      )
      .run();
  }

  status() {
    const counts = { pending: 0, needs_review: 0 };
    for (const row of this.database.db
      .select({ status: embyDeletionEvents.status, count: sql<number>`count(*)` })
      .from(embyDeletionEvents)
      .where(inArray(embyDeletionEvents.status, ["pending", "needs_review"]))
      .groupBy(embyDeletionEvents.status)
      .all())
      if (row.status === "pending" || row.status === "needs_review") counts[row.status] = row.count;
    return { counts };
  }
}
