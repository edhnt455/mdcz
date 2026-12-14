import { and, desc, eq, isNotNull, ne, or, sql } from "drizzle-orm";
import type { PersistenceDatabase } from "./database";
import { scrapeConflictResolutions } from "./schema";

export type ScrapeConflictRow = typeof scrapeConflictResolutions.$inferSelect;

export class ScrapeConflictRepository {
  constructor(private readonly database: PersistenceDatabase) {}

  get(itemId: string): ScrapeConflictRow | undefined {
    return this.database.db
      .select()
      .from(scrapeConflictResolutions)
      .where(eq(scrapeConflictResolutions.itemId, itemId))
      .get();
  }

  list(taskId: string): ScrapeConflictRow[] {
    return this.database.db
      .select()
      .from(scrapeConflictResolutions)
      .where(eq(scrapeConflictResolutions.taskId, taskId))
      .all();
  }

  jobs(): ScrapeConflictRow[] {
    return [
      ...this.database.db
        .select()
        .from(scrapeConflictResolutions)
        .where(and(isNotNull(scrapeConflictResolutions.keep), ne(scrapeConflictResolutions.step, "completed")))
        .all(),
      ...this.database.db
        .select()
        .from(scrapeConflictResolutions)
        .where(and(isNotNull(scrapeConflictResolutions.keep), eq(scrapeConflictResolutions.step, "completed")))
        .orderBy(desc(sql`json_extract(${scrapeConflictResolutions.snapshotJson}, '$.previewedAt')`))
        .all(),
    ];
  }

  clearCompleted(): number {
    return this.database.db
      .delete(scrapeConflictResolutions)
      .where(eq(scrapeConflictResolutions.step, "completed"))
      .run().changes;
  }

  deleteJob(itemId: string): boolean {
    return (
      this.database.db
        .delete(scrapeConflictResolutions)
        .where(
          and(
            eq(scrapeConflictResolutions.itemId, itemId),
            isNotNull(scrapeConflictResolutions.keep),
            or(eq(scrapeConflictResolutions.step, "completed"), ne(scrapeConflictResolutions.error, "")),
          ),
        )
        .run().changes > 0
    );
  }

  preview(input: typeof scrapeConflictResolutions.$inferInsert): void {
    const existing = this.get(input.itemId);
    if (existing?.keep) throw new Error("已有重复版本处理正在进行");
    this.database.db
      .insert(scrapeConflictResolutions)
      .values({ ...input, updatedAt: Date.now() })
      .onConflictDoUpdate({ target: scrapeConflictResolutions.itemId, set: { ...input, updatedAt: Date.now() } })
      .run();
  }

  update(itemId: string, patch: Partial<typeof scrapeConflictResolutions.$inferInsert>): void {
    this.database.db
      .update(scrapeConflictResolutions)
      .set({ ...patch, updatedAt: Date.now() })
      .where(eq(scrapeConflictResolutions.itemId, itemId))
      .run();
  }
}
