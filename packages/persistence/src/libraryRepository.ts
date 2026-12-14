import { randomUUID } from "node:crypto";
import path from "node:path";
import { filesystemPathKey } from "@mdcz/media-store";
import { and, asc, desc, eq, inArray, isNotNull, or, type SQL, sql } from "drizzle-orm";
import type { PersistenceDatabase } from "./database";
import { writeLibraryRows } from "./libraryWrite";
import {
  type LibraryItemAssetRow,
  type LibraryItemFileRow,
  type LibraryItemRow,
  libraryItemAssets,
  libraryItemFiles,
  libraryItems,
  mediaRoots,
} from "./schema";

export interface LibraryEntryRecord {
  id: string;
  mediaIdentity: string | null;
  displayFileId: string;
  size: number;
  title: string | null;
  number: string | null;
  actors: string[];
  crawlerDataJson: string | null;
  thumbnailPath: string | null;
  thumbnailRootId: string | null;
  createdAt: Date;
  lastRefreshedAt: Date | null;
  hiddenFromRecentAt: Date | null;
  files: LibraryItemFileRecord[];
  assets: LibraryItemAssetRecord[];
}

export interface LibraryMovieInput {
  id?: string;
  mediaIdentity?: string | null;
  title?: string | null;
  number?: string | null;
  actors?: string[];
  crawlerDataJson?: string | null;
  createdAt?: Date;
  lastRefreshedAt?: Date | null;
  assets?: LibraryAssetInput[];
}

export interface LibraryAssetInput {
  kind: string;
  uri: string;
  rootId?: string | null;
  relativePath?: string | null;
  published?: boolean;
}

export interface LibraryFileInput {
  fileId?: string;
  entryIdentity?: string;
  sourceEntryIdentity?: string;
  /** A hardlinked or copied file's source, which stays on disk. */
  retainedSourceIdentity?: string | null;
  strmSourceJson?: string | null;
  rootId: string;
  rootRelativePath: string;
  size?: number;
  modifiedAt?: Date | null;
  partNumber?: number | null;
  partSuffix?: string | null;
  resolution?: string | null;
  assets?: LibraryAssetInput[];
  lastKnownPath?: string | null;
}

export interface UpsertLibraryEntryInput {
  movie: LibraryMovieInput;
  files: LibraryFileInput[];
}

export const LIBRARY_HEALTH_ISSUES = [
  "missingPoster",
  "missingBackdrop",
  "missingSynopsis",
  "noNfo",
  "duplicate",
] as const;
export type LibraryHealthIssue = (typeof LIBRARY_HEALTH_ISSUES)[number];

/** What narrows a listing or a summary; a movie matches when every given field matches. */
export interface LibraryEntryFilter {
  query?: string;
  rootId?: string;
  /** Host directories; a movie matches when one of its files is inside one of them. */
  pathPrefixes?: readonly string[];
  issues?: Partial<Record<LibraryHealthIssue, boolean>>;
  actors?: string[];
  studios?: string[];
  tags?: string[];
  missingActors?: boolean;
  missingSubtitles?: { missing: boolean; pattern: string; excludedPattern: string };
  hasTranslation?: boolean;
}

export interface ListLibraryEntriesInput extends LibraryEntryFilter {
  page?: number;
  limit: number;
  sortBy?: "createdAt" | "number" | "title";
  sortOrder?: "asc" | "desc";
}

export interface LibraryFacetCount {
  name: string;
  count: number;
}

type LibraryFacetKind = keyof LibrarySummary["facets"];

export interface LibrarySummary {
  resourceTotal: number;
  includeBackdrop: boolean;
  total: number;
  issues: Record<LibraryHealthIssue, number>;
  facets: { actors: LibraryFacetCount[]; studios: LibraryFacetCount[]; tags: LibraryFacetCount[] };
}

export interface LibraryEntriesPage {
  fileCount: number;
  totalBytes: number;
  entries: LibraryEntryRecord[];
  page: number;
  total: number;
}

export interface LibraryAvailabilityEntryRecord {
  id: string;
  files: LibraryItemFileRecord[];
}

export interface LibraryOverviewEntryRecord {
  id: string;
  rootId: string;
  rootRelativePath: string;
  fileName: string;
  size: number;
  number: string | null;
  title: string | null;
  actors: string[];
  thumbnailPath: string | null;
  thumbnailRootId: string | null;
  lastKnownPath: string | null;
  createdAt: Date;
  hiddenFromRecentAt: Date | null;
}

export interface LibraryOverviewSummary {
  fileCount: number;
  totalBytes: number;
  latestEntryTimestamp: Date | null;
  recentEntries: LibraryOverviewEntryRecord[];
}

export interface LibraryItemFileRecord {
  id: string;
  itemId: string;
  rootId: string;
  rootRelativePath: string;
  fileName: string;
  directory: string;
  size: number;
  modifiedAt: Date | null;
  lastKnownPath: string | null;
  partNumber: number | null;
  partSuffix: string | null;
  resolution: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface LibraryItemAssetRecord {
  id: string;
  itemId: string;
  fileId: string | null;
  kind: string;
  uri: string;
  rootId: string | null;
  relativePath: string | null;
  published: boolean;
  createdAt: Date;
}

type RootPathCandidate = {
  hostPath: string;
  rootId: string;
  rootRelativePath: string;
};

const safeActors = (value: string): string[] => {
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
};

const toLibraryItemFileRecord = (row: LibraryItemFileRow): LibraryItemFileRecord => ({
  id: row.id,
  itemId: row.itemId,
  rootId: row.rootId,
  rootRelativePath: row.rootRelativePath,
  fileName: row.fileName,
  directory: row.directory,
  size: row.size,
  modifiedAt: row.modifiedAt,
  lastKnownPath: row.lastKnownPath,
  partNumber: row.partNumber,
  partSuffix: row.partSuffix,
  resolution: row.resolution,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
});

const toLibraryItemAssetRecord = (row: LibraryItemAssetRow): LibraryItemAssetRecord => ({
  id: row.id,
  itemId: row.itemId,
  fileId: row.fileId,
  kind: row.kind,
  uri: row.uri,
  rootId: row.rootId,
  relativePath: row.relativePath,
  published: row.published,
  createdAt: row.createdAt,
});

const resolutionRank = (resolution: string | null): number => {
  const value = resolution?.trim().toLowerCase();
  if (!value) return 0;
  if (value === "4k" || value.includes("2160")) return 2160;
  const vertical = value.match(/(?:^|\D)(\d{3,4})p?(?:\D|$)/u)?.[1];
  return vertical ? Number(vertical) : 0;
};

export const selectRepresentativeFile = <TFile extends Pick<LibraryItemFileRecord, "id" | "partNumber" | "resolution">>(
  files: readonly TFile[],
): TFile | undefined => {
  const parts = files.filter((file) => file.partNumber !== null && file.partNumber >= 1);
  const candidates = parts.length > 0 ? parts : files;
  return [...candidates].sort((left, right) => {
    if (parts.length > 0) {
      const partOrder = (left.partNumber ?? Number.MAX_SAFE_INTEGER) - (right.partNumber ?? Number.MAX_SAFE_INTEGER);
      if (partOrder !== 0) return partOrder;
    } else {
      const resolutionOrder = resolutionRank(right.resolution) - resolutionRank(left.resolution);
      if (resolutionOrder !== 0) return resolutionOrder;
    }
    return left.id.localeCompare(right.id);
  })[0];
};

const toLibraryEntryRecord = (
  item: LibraryItemRow,
  files: LibraryItemFileRecord[],
  assets: LibraryItemAssetRecord[],
): LibraryEntryRecord => {
  const primaryFile = selectRepresentativeFile(files);
  if (!primaryFile) {
    throw new Error(`媒体库条目没有文件引用：${item.id}`);
  }
  const thumbnail =
    assets.find((asset) => asset.kind === "poster" && !isRemoteAssetUri(asset.uri)) ??
    assets.find((asset) => asset.kind === "thumb" && !isRemoteAssetUri(asset.uri)) ??
    assets.find((asset) => asset.kind === "poster" || asset.kind === "thumb");

  return {
    id: item.id,
    mediaIdentity: item.mediaIdentity,
    displayFileId: primaryFile.id,
    size: files.reduce((total, file) => total + Math.max(0, file.size), 0),
    title: item.title,
    number: item.number,
    actors: safeActors(item.actorsJson),
    crawlerDataJson: item.crawlerDataJson,
    thumbnailPath: thumbnail?.uri ?? null,
    thumbnailRootId: thumbnail?.rootId ?? null,
    createdAt: item.createdAt,
    lastRefreshedAt: item.lastRefreshedAt,
    hiddenFromRecentAt: item.hiddenFromRecentAt,
    files,
    assets,
  };
};

const nameCollator = new Intl.Collator("zh-CN", { numeric: true, sensitivity: "base" });
const validCrawlerData = sql`CASE WHEN json_valid(${libraryItems.crawlerDataJson}) THEN ${libraryItems.crawlerDataJson} END`;
const nameSortKeys = {
  number: sql<string>`coalesce(
    nonblank_text(${libraryItems.number}),
    nonblank_text(json_extract(${validCrawlerData}, '$.number')),
    nonblank_text(${libraryItems.mediaIdentity}),
    ''
  )`,
  title: sql<string>`coalesce(
    nonblank_text(json_extract(${validCrawlerData}, '$.title_zh')),
    nonblank_text(${libraryItems.title}),
    nonblank_text(json_extract(${validCrawlerData}, '$.title')),
    nonblank_text(${libraryItems.number}),
    ''
  )`,
};

const isRemoteAssetUri = (value: string): boolean => /^https?:\/\//iu.test(value.trim());

export class LibraryRepository {
  private sortedLibraryIds?: { scope: string; dataVersion: number; changes: number; ids: string[] };

  constructor(private readonly database: PersistenceDatabase) {}

  publicationRoots() {
    return this.database.db.select({ id: mediaRoots.id, hostPath: mediaRoots.hostPath }).from(mediaRoots).all();
  }

  publicationSnapshot(query: { paths?: readonly string[]; kind?: string; includeOwners?: boolean }) {
    const roots = this.database.db.select().from(mediaRoots).all();
    const candidates = [...new Set(query.paths ?? [])].flatMap((value) => this.pathCandidates(value, roots));
    const locations = sql`SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]')
      FROM json_each(${JSON.stringify(candidates.map((ref) => [ref.rootId, ref.rootRelativePath]))})`;
    const fileWhere = sql`(${libraryItemFiles.rootId}, ${libraryItemFiles.rootRelativePath}) IN (${locations})`;
    const assetWhere =
      or(
        query.kind ? and(eq(libraryItemAssets.kind, query.kind), eq(libraryItemAssets.published, true)) : undefined,
        sql`(${libraryItemAssets.rootId}, ${libraryItemAssets.relativePath}) IN (${locations})`,
      ) ?? sql`0`;
    const owners = query.includeOwners
      ? [
          ...new Set(
            [
              ...this.database.db.select({ id: libraryItemFiles.itemId }).from(libraryItemFiles).where(fileWhere).all(),
              ...this.database.db
                .select({ id: libraryItemAssets.itemId })
                .from(libraryItemAssets)
                .where(assetWhere)
                .all(),
            ].map((row) => row.id),
          ),
        ]
      : [];
    return {
      files: this.database.db
        .select({
          fileId: libraryItemFiles.id,
          itemId: libraryItemFiles.itemId,
          mediaIdentity: libraryItems.mediaIdentity,
          size: libraryItemFiles.size,
          rootId: libraryItemFiles.rootId,
          relativePath: libraryItemFiles.rootRelativePath,
        })
        .from(libraryItemFiles)
        .innerJoin(libraryItems, eq(libraryItems.id, libraryItemFiles.itemId))
        .where(owners.length ? or(fileWhere, inArray(libraryItemFiles.itemId, owners)) : fileWhere)
        .all(),
      assets: this.database.db
        .select()
        .from(libraryItemAssets)
        .where(owners.length ? or(assetWhere, inArray(libraryItemAssets.itemId, owners)) : assetWhere)
        .all()
        .flatMap((asset) =>
          asset.rootId && asset.relativePath
            ? [
                {
                  id: asset.id,
                  itemId: asset.itemId,
                  fileId: asset.fileId,
                  kind: asset.kind,
                  rootId: asset.rootId,
                  relativePath: asset.relativePath,
                  published: asset.published,
                },
              ]
            : [],
        ),
    };
  }

  countCreatedSince(since: Date): number {
    return (
      this.database.db
        .select({ count: sql<number>`count(*)` })
        .from(libraryItems)
        .where(sql`${libraryItems.createdAt} >= ${since.getTime()}`)
        .get()?.count ?? 0
    );
  }

  /** Entry identities among `identities` that a library file is, or was hardlinked or copied from. */
  knownMediaIdentities(identities: readonly string[]): Set<string> {
    if (!identities.length) return new Set();
    const values = JSON.stringify(identities);
    return new Set(
      this.database.sqlite
        .prepare<[string, string, string, string], { identity: string }>(`
          SELECT entry_identity AS identity FROM library_item_files WHERE entry_identity IN (SELECT value FROM json_each(?))
          UNION
          SELECT retained_source_identity AS identity FROM library_item_files
          WHERE retained_source_identity IN (SELECT value FROM json_each(?))
          UNION
          SELECT source_path AS identity FROM strm_cloud_bindings WHERE source_path IN (SELECT value FROM json_each(?))
          UNION
          SELECT link_path AS identity FROM strm_cloud_bindings WHERE blocked = 1 AND link_path IN (SELECT value FROM json_each(?))
        `)
        .all(values, values, values, values)
        .map((row) => row.identity),
    );
  }

  assertNotSuppressed(identities: readonly string[], resources: readonly string[] = []): void {
    if (
      this.database.sqlite
        .prepare(
          `SELECT 1 FROM strm_cloud_bindings WHERE blocked = 1 AND (source_path IN (SELECT value FROM json_each(?)) OR link_path IN (SELECT value FROM json_each(?)) OR json_extract(snapshot_json, '$.source.resourceIdentity') IN (SELECT value FROM json_each(?))) LIMIT 1`,
        )
        .get(JSON.stringify(identities), JSON.stringify(identities), JSON.stringify(resources))
    )
      throw new Error("影片已被删除过，不再入库");
  }

  inventoryOwnership(refs?: readonly { rootId: string; relativePath: string; entryIdentity?: string }[]) {
    if (refs?.length === 0) return [];
    const roots = new Map(
      this.database.db
        .select()
        .from(mediaRoots)
        .all()
        .map((root) => [root.id, root]),
    );
    const identities = refs
      ? JSON.stringify(
          refs.map((ref) => {
            if (ref.entryIdentity) return ref.entryIdentity;
            const root = roots.get(ref.rootId);
            if (!root) throw new Error(`未找到媒体根目录：${ref.rootId}`);
            return filesystemPathKey(path.resolve(root.realPath ?? root.hostPath, ref.relativePath));
          }),
        )
      : null;
    return this.database.sqlite
      .prepare<
        [string | null, string | null],
        {
          rootId: string;
          relativePath: string;
          movieId: string;
          fileId: string | null;
          kind: string;
          published: number;
        }
      >(`
      WITH selected AS (SELECT DISTINCT item_id FROM library_item_files
        WHERE ? IS NULL OR entry_identity IN (SELECT value FROM json_each(?)))
      SELECT root_id AS rootId, root_relative_path AS relativePath, item_id AS movieId, id AS fileId, 'video' AS kind, 1 AS published
      FROM library_item_files WHERE item_id IN (SELECT item_id FROM selected)
      UNION ALL
      SELECT root_id AS rootId, relative_path AS relativePath, item_id AS movieId, file_id AS fileId, kind, published
      FROM library_item_assets WHERE item_id IN (SELECT item_id FROM selected) AND root_id IS NOT NULL AND relative_path IS NOT NULL
    `)
      .all(identities, identities);
  }

  writeEntry(movie: LibraryMovieInput, files: readonly LibraryFileInput[]): string {
    return this.database.sqlite.transaction(() => writeLibraryRows(this.database, movie, files))();
  }

  async upsertEntry(input: UpsertLibraryEntryInput): Promise<LibraryEntryRecord> {
    const movie = { ...input.movie, id: input.movie.id ?? randomUUID() };
    const files = input.files.map((file) => ({ ...file, fileId: file.fileId ?? randomUUID() }));
    const transaction = this.database.sqlite.transaction(() => writeLibraryRows(this.database, movie, files));
    const id = transaction();
    return await this.getEntryById(id);
  }

  async touchEntry(id: string, refreshedAt = new Date()): Promise<LibraryEntryRecord> {
    this.database.db.update(libraryItems).set({ lastRefreshedAt: refreshedAt }).where(eq(libraryItems.id, id)).run();
    return await this.getEntryById(id);
  }

  async hideFromRecent(id: string, hiddenAt = new Date()): Promise<LibraryEntryRecord> {
    await this.getLibraryItem(id);
    this.database.db.update(libraryItems).set({ hiddenFromRecentAt: hiddenAt }).where(eq(libraryItems.id, id)).run();
    return await this.getEntryById(id);
  }

  async relinkFile(input: {
    fileId: string;
    entryIdentity?: string;
    rootId: string;
    rootRelativePath: string;
    resolution?: string | null;
    size?: number;
    modifiedAt?: Date | null;
  }): Promise<LibraryEntryRecord> {
    const file = this.database.db.select().from(libraryItemFiles).where(eq(libraryItemFiles.id, input.fileId)).get();
    if (!file) throw new Error(`未找到媒体库文件：${input.fileId}`);
    const root = this.database.db.select().from(mediaRoots).where(eq(mediaRoots.id, input.rootId)).get();
    if (!root) throw new Error(`未找到媒体根目录：${input.rootId}`);
    if (
      [...new Set([root.hostPath, root.realPath].filter((value): value is string => Boolean(value)))].some((base) =>
        this.findLibraryFilesAtAbsolutePath(path.resolve(base, input.rootRelativePath)).some(
          (match) => match.file.id !== file.id,
        ),
      )
    )
      throw new Error("目标路径已属于其他文件");
    const occupied = this.database.db
      .select({ id: libraryItemFiles.id })
      .from(libraryItemFiles)
      .where(
        and(eq(libraryItemFiles.rootId, input.rootId), eq(libraryItemFiles.rootRelativePath, input.rootRelativePath)),
      )
      .get();
    if (occupied && occupied.id !== file.id) {
      throw new Error(`媒体库路径已属于其他文件：${input.rootId}:${input.rootRelativePath}`);
    }
    const directory = path.posix.dirname(input.rootRelativePath);
    const now = new Date();
    this.database.db
      .update(libraryItemFiles)
      .set({
        rootId: input.rootId,
        rootRelativePath: input.rootRelativePath,
        entryIdentity:
          input.entryIdentity ??
          filesystemPathKey(path.resolve(root.realPath ?? root.hostPath, input.rootRelativePath)),
        fileName: path.posix.basename(input.rootRelativePath),
        directory: directory === "." ? "" : directory,
        resolution: input.resolution ?? null,
        size: input.size ?? 0,
        modifiedAt: input.modifiedAt ?? null,
        lastKnownPath: input.rootRelativePath,
        updatedAt: now,
      })
      .where(eq(libraryItemFiles.id, file.id))
      .run();
    return await this.getEntryById(file.itemId);
  }

  getFileById(fileId: string): LibraryItemFileRow {
    const file = this.database.db.select().from(libraryItemFiles).where(eq(libraryItemFiles.id, fileId)).get();
    if (!file) throw new Error(`未找到媒体库文件：${fileId}`);
    return file;
  }

  async getEntryByFileId(fileId: string): Promise<LibraryEntryRecord> {
    return this.getEntryById(this.getFileById(fileId).itemId);
  }

  removeFile(fileId: string): void {
    const file = this.database.db.select().from(libraryItemFiles).where(eq(libraryItemFiles.id, fileId)).get();
    if (!file) throw new Error(`未找到媒体库文件：${fileId}`);
    this.database.sqlite.transaction(() => {
      this.database.db.delete(libraryItemAssets).where(eq(libraryItemAssets.fileId, fileId)).run();
      this.database.db.delete(libraryItemFiles).where(eq(libraryItemFiles.id, fileId)).run();
      if (!this.database.db.select().from(libraryItemFiles).where(eq(libraryItemFiles.itemId, file.itemId)).get())
        this.deleteEntries([file.itemId]);
    })();
  }

  deleteEntries(ids: readonly string[]): void {
    this.database.sqlite.transaction(() => {
      for (const id of new Set(ids)) {
        this.database.db.delete(libraryItemAssets).where(eq(libraryItemAssets.itemId, id)).run();
        this.database.db.delete(libraryItemFiles).where(eq(libraryItemFiles.itemId, id)).run();
        this.database.db.delete(libraryItems).where(eq(libraryItems.id, id)).run();
      }
    })();
  }

  async getEntry(rootId: string, rootRelativePath: string): Promise<LibraryEntryRecord> {
    const row = this.database.db
      .select()
      .from(libraryItemFiles)
      .where(
        and(
          eq(libraryItemFiles.rootId, rootId),
          or(
            eq(libraryItemFiles.rootRelativePath, rootRelativePath),
            eq(libraryItemFiles.lastKnownPath, rootRelativePath),
          ),
        ),
      )
      .limit(1)
      .get();
    if (!row) {
      throw new Error(`未找到媒体库条目：${rootId}:${rootRelativePath}`);
    }
    return await this.getEntryById(row.itemId);
  }

  async getEntryById(id: string): Promise<LibraryEntryRecord> {
    const item = this.database.db.select().from(libraryItems).where(eq(libraryItems.id, id)).get();
    if (!item) {
      const file = this.database.db.select().from(libraryItemFiles).where(eq(libraryItemFiles.id, id)).get();
      if (file) {
        const entry = await this.getEntryById(file.itemId);
        return {
          ...entry,
          files: [...entry.files.filter((f) => f.id === file.id), ...entry.files.filter((f) => f.id !== file.id)],
        };
      }
      throw new Error(`未找到媒体库条目：${id}`);
    }
    const files = this.listFilesForItems([id]);
    const assets = this.listAssetsForItems([id]);
    return toLibraryEntryRecord(item, files.get(id) ?? [], assets.get(id) ?? []);
  }

  async getEntriesByIds(ids: string[]): Promise<LibraryEntryRecord[]> {
    const normalizedIds = [...new Set(ids.map((id) => id.trim()).filter(Boolean))];
    if (normalizedIds.length === 0) {
      return [];
    }
    const items = this.database.db.select().from(libraryItems).where(inArray(libraryItems.id, normalizedIds)).all();
    const filesByItem = this.listFilesForItems(normalizedIds);
    const assetsByItem = this.listAssetsForItems(normalizedIds);
    const itemMap = new Map(items.map((item) => [item.id, item]));
    return normalizedIds.flatMap((id) => {
      const item = itemMap.get(id);
      return item ? [toLibraryEntryRecord(item, filesByItem.get(id) ?? [], assetsByItem.get(id) ?? [])] : [];
    });
  }

  async getAvailabilityEntriesByIds(ids: string[]): Promise<LibraryAvailabilityEntryRecord[]> {
    const normalizedIds = [...new Set(ids.map((id) => id.trim()).filter(Boolean))];
    if (normalizedIds.length === 0) {
      return [];
    }
    const rows = this.database.db
      .select({ id: libraryItems.id })
      .from(libraryItems)
      .where(inArray(libraryItems.id, normalizedIds))
      .all();
    const filesByItem = this.listFilesForItems(normalizedIds);
    const rowById = new Map(rows.map((row) => [row.id, row]));
    return normalizedIds.flatMap((id) => {
      const row = rowById.get(id);
      if (!row) return [];
      const files = filesByItem.get(row.id) ?? [];
      return files.length ? [{ id: row.id, files }] : [];
    });
  }

  async listEntries(filter: LibraryEntryFilter = {}): Promise<LibraryEntryRecord[]> {
    const items = this.database.db
      .select()
      .from(libraryItems)
      .where(buildLibraryListWhere(filter))
      .orderBy(desc(libraryItems.createdAt), desc(libraryItems.id))
      .all();
    const ids = items.map((item) => item.id);
    const filesByItem = this.listFilesForItems(ids);
    const assetsByItem = this.listAssetsForItems(ids);
    return items.map((item) =>
      toLibraryEntryRecord(item, filesByItem.get(item.id) ?? [], assetsByItem.get(item.id) ?? []),
    );
  }

  /** Every numbered video at the path a media server plays it through: its link where it has one, else the file. */
  listPlayedFiles() {
    return this.database.db
      .select({
        movieId: libraryItemFiles.itemId,
        number: sql<string>`${libraryItems.number}`,
        partNumber: libraryItemFiles.partNumber,
        link: libraryItemAssets.relativePath,
        sourceRoot: libraryItemFiles.rootId,
        sourcePath: libraryItemFiles.rootRelativePath,
        rootId: sql<string>`coalesce(${libraryItemAssets.rootId}, ${libraryItemFiles.rootId})`,
        relativePath: sql<string>`coalesce(${libraryItemAssets.relativePath}, ${libraryItemFiles.rootRelativePath})`,
      })
      .from(libraryItemFiles)
      .innerJoin(libraryItems, eq(libraryItems.id, libraryItemFiles.itemId))
      .leftJoin(
        libraryItemAssets,
        and(
          eq(libraryItemAssets.itemId, libraryItemFiles.itemId),
          eq(libraryItemAssets.published, true),
          eq(libraryItemAssets.kind, "link"),
        ),
      )
      .where(isNotNull(libraryItems.number))
      .all();
  }

  /**
   * Raw crawler payloads only — no file/asset joins and no record mapping. For callers that need a
   * single field out of every entry, this avoids the per-entry work a full listing would do.
   */
  async listCrawlerDataJson(): Promise<string[]> {
    return this.database.db
      .select({ crawlerDataJson: libraryItems.crawlerDataJson })
      .from(libraryItems)
      .where(isNotNull(libraryItems.crawlerDataJson))
      .all()
      .map((row) => row.crawlerDataJson)
      .filter((value): value is string => value !== null);
  }

  async listEntriesPage({
    page: requestedPage = 1,
    limit: requestedLimit,
    sortBy = "createdAt",
    sortOrder = "desc",
    ...filter
  }: ListLibraryEntriesInput): Promise<LibraryEntriesPage> {
    return this.database.sqlite.transaction(() => {
      const limit = Math.max(1, Math.trunc(requestedLimit));
      const where = buildLibraryListWhere(filter);
      const total = this.getListCount(where);
      const page = Math.min(Math.max(1, Math.trunc(requestedPage)), Math.max(1, Math.ceil(total / limit)));
      const offset = (page - 1) * limit;
      const order = sortOrder === "asc" ? asc : desc;
      const items =
        sortBy === "createdAt"
          ? this.database.db
              .select()
              .from(libraryItems)
              .where(where)
              .orderBy(order(libraryItems.createdAt), order(libraryItems.id))
              .limit(limit)
              .offset(offset)
              .all()
          : this.listNameSortedPage(sortBy, sortOrder, filter, where, offset, limit);
      const ids = items.map((item) => item.id);
      const filesByItem = this.listFilesForItems(ids);
      const assetsByItem = this.listAssetsForItems(ids);
      const entries = items.map((item) =>
        toLibraryEntryRecord(item, filesByItem.get(item.id) ?? [], assetsByItem.get(item.id) ?? []),
      );
      const totals = this.database.db
        .select({
          fileCount: sql<number>`count(${libraryItemFiles.id})`,
          totalBytes: sql<number>`coalesce(sum(${libraryItemFiles.size}), 0)`,
        })
        .from(libraryItems)
        .innerJoin(libraryItemFiles, eq(libraryItemFiles.itemId, libraryItems.id))
        .where(where)
        .get();
      if (!totals) throw new Error("媒体库汇总查询未返回结果");

      return { entries, page, ...totals, total };
    })();
  }

  private listNameSortedPage(
    field: keyof typeof nameSortKeys,
    order: "asc" | "desc",
    filter: LibraryEntryFilter,
    where: SQL | undefined,
    offset: number,
    limit: number,
  ): LibraryItemRow[] {
    const scope = JSON.stringify([field, filter]);
    // The WebUI reads from a separate SQLite connection while the worker writes to the database.
    const dataVersion = Number(this.database.sqlite.pragma("data_version", { simple: true }));
    const changes = Number(this.database.sqlite.prepare("SELECT total_changes()").pluck().get());
    let cached = this.sortedLibraryIds;
    if (cached?.scope !== scope || cached.dataVersion !== dataVersion || cached.changes !== changes) {
      const keys = this.database.db
        .select({ id: libraryItems.id, value: nameSortKeys[field] })
        .from(libraryItems)
        .where(where)
        .all();
      keys.sort((left, right) => {
        const byName = nameCollator.compare(left.value, right.value);
        if (byName || left.id === right.id) return byName;
        return left.id < right.id ? -1 : 1;
      });
      cached = { scope, dataVersion, changes, ids: keys.map(({ id }) => id) };
      this.sortedLibraryIds = cached;
    }
    const { ids } = cached;
    const pageIds =
      order === "asc"
        ? ids.slice(offset, offset + limit)
        : ids.slice(Math.max(0, ids.length - offset - limit), ids.length - offset).reverse();
    if (!pageIds.length) return [];

    const items = this.database.db.select().from(libraryItems).where(inArray(libraryItems.id, pageIds)).all();
    const itemsById = new Map(items.map((item) => [item.id, item]));
    return pageIds.map((id) => {
      const item = itemsById.get(id);
      if (!item) throw new Error(`未找到媒体库条目：${id}`);
      return item;
    });
  }

  /** Health counts and the most common actors, studios and tags among the movies a filter selects. */
  summary(
    filter: Pick<LibraryEntryFilter, "pathPrefixes"> & { includeBackdrop?: boolean },
    facetLimit = 30,
  ): LibrarySummary {
    const scope = buildLibraryListWhere(filter) ?? sql`1`;
    const issueColumns = sql.join(
      LIBRARY_HEALTH_ISSUES.map((issue) => {
        const condition =
          issue === "missingBackdrop" && filter.includeBackdrop === false
            ? sql`0`
            : issueCondition(issue, filter.pathPrefixes);
        return sql`coalesce(sum(CASE WHEN ${condition} THEN 1 ELSE 0 END), 0) AS ${sql.identifier(issue)}`;
      }),
      sql`, `,
    );
    const counts = this.database.db.get<Record<"total" | "resourceTotal" | LibraryHealthIssue, number>>(
      sql`SELECT count(*) AS total,count(*) FILTER (WHERE coalesce(media_identity,'') NOT LIKE 'copy-as-is:%') AS resourceTotal, ${issueColumns} FROM library_items WHERE ${scope}`,
    );
    return {
      total: counts.total,
      resourceTotal: counts.resourceTotal,
      includeBackdrop: filter.includeBackdrop !== false,
      issues: Object.fromEntries(
        LIBRARY_HEALTH_ISSUES.map((issue) => [issue, counts[issue]]),
      ) as LibrarySummary["issues"],
      facets: {
        actors: this.listFacet(filter, "actors", "", facetLimit),
        studios: this.listFacet(filter, "studios", "", facetLimit),
        tags: this.listFacet(filter, "tags", "", facetLimit),
      },
    };
  }

  listFacet(
    filter: Pick<LibraryEntryFilter, "pathPrefixes">,
    kind: LibraryFacetKind,
    query = "",
    limit = 30,
  ): LibraryFacetCount[] {
    const scope = buildLibraryListWhere(filter) ?? sql`1`;
    const value = kind === "studios" ? STUDIO : sql`facet.value`;
    const source = kind === "studios" ? sql`` : sql`, json_each(${FACET_ARRAYS[kind]}) AS facet`;
    const pattern = `%${escapeLikePattern(query.toLowerCase())}%`;
    const matching = query ? sql`AND lower(${value}) LIKE ${pattern} ESCAPE '\\'` : sql``;
    return this.database.db.all<LibraryFacetCount>(
      sql`SELECT ${value} AS name, count(DISTINCT ${libraryItems.id}) AS count
        FROM library_items ${source}
        WHERE ${scope} AND nonblank_text(${value}) IS NOT NULL ${matching}
        GROUP BY ${value} ORDER BY count DESC, name LIMIT ${limit}`,
    );
  }

  async getOverviewSummary(recentLimit: number): Promise<LibraryOverviewSummary> {
    const baseWhere = buildLibraryListWhere({});
    const aggregate = this.database.db
      .select({
        fileCount: sql<number>`count(${libraryItemFiles.id})`,
        totalBytes: sql<number>`coalesce(sum(${libraryItemFiles.size}), 0)`,
        latestEntryTimestamp: sql<Date | null>`max(${libraryItems.createdAt})`,
      })
      .from(libraryItems)
      .innerJoin(libraryItemFiles, eq(libraryItemFiles.itemId, libraryItems.id))
      .where(baseWhere)
      .get();
    const items = this.database.db
      .select()
      .from(libraryItems)
      .where(and(baseWhere, sql`${libraryItems.hiddenFromRecentAt} IS NULL`))
      .orderBy(desc(libraryItems.createdAt), desc(libraryItems.id))
      .limit(Math.max(1, Math.trunc(recentLimit)))
      .all();
    const itemIds = items.map((item) => item.id);
    const filesByItem = this.listFilesForItems(itemIds);
    const assetsByItem = this.listAssetsForItems(itemIds);
    return {
      fileCount: Number(aggregate?.fileCount ?? 0),
      totalBytes: Number(aggregate?.totalBytes ?? 0),
      latestEntryTimestamp: aggregate?.latestEntryTimestamp ?? null,
      recentEntries: items.flatMap((item) => {
        const files = filesByItem.get(item.id) ?? [];
        const representativeFile = selectRepresentativeFile(files);
        const assets = assetsByItem.get(item.id) ?? [];
        const thumbnail =
          assets.find((asset) => asset.kind === "poster" && !isRemoteAssetUri(asset.uri)) ??
          assets.find((asset) => asset.kind === "thumb" && !isRemoteAssetUri(asset.uri)) ??
          assets.find((asset) => asset.kind === "poster" || asset.kind === "thumb");
        return representativeFile
          ? [
              {
                id: item.id,
                rootId: representativeFile.rootId,
                rootRelativePath: representativeFile.rootRelativePath,
                fileName: representativeFile.fileName,
                size: files.reduce((total, file) => total + Math.max(0, file.size), 0),
                number: item.number,
                title: item.title,
                actors: safeActors(item.actorsJson),
                thumbnailPath: thumbnail?.uri ?? null,
                thumbnailRootId: thumbnail?.rootId ?? null,
                lastKnownPath: representativeFile.lastKnownPath,
                createdAt: item.createdAt,
                hiddenFromRecentAt: item.hiddenFromRecentAt,
              },
            ]
          : [];
      }),
    };
  }

  private pathCandidates(
    absolutePath: string,
    roots = this.database.db.select().from(mediaRoots).all(),
  ): RootPathCandidate[] {
    const resolvedPath = path.resolve(absolutePath);
    const seen = new Set<string>();
    return roots
      .flatMap((root): RootPathCandidate[] =>
        [...new Set([root.hostPath, root.realPath].filter((value): value is string => Boolean(value)))].flatMap(
          (base): RootPathCandidate[] => {
            const resolvedRootPath = path.resolve(base);
            const relative = path.relative(resolvedRootPath, resolvedPath);
            if (!relative || relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
              return [];
            }
            const rootRelativePath = relative.replace(/\\/gu, "/");
            const key = `${root.id}\0${rootRelativePath}`;
            if (seen.has(key)) return [];
            seen.add(key);
            return [{ hostPath: resolvedRootPath, rootId: root.id, rootRelativePath }];
          },
        ),
      )
      .sort((left, right) => right.hostPath.length - left.hostPath.length || left.rootId.localeCompare(right.rootId));
  }

  private findLibraryFilesAtAbsolutePath(
    absolutePath: string,
  ): Array<{ candidate: RootPathCandidate; file: LibraryItemFileRow }> {
    return this.pathCandidates(absolutePath).flatMap((candidate) => {
      const file = this.database.db
        .select()
        .from(libraryItemFiles)
        .where(
          and(
            eq(libraryItemFiles.rootId, candidate.rootId),
            eq(libraryItemFiles.rootRelativePath, candidate.rootRelativePath),
          ),
        )
        .limit(1)
        .get();
      return file ? [{ candidate, file }] : [];
    });
  }

  private async getLibraryItem(id: string): Promise<LibraryItemRow> {
    const row = this.database.db.select().from(libraryItems).where(eq(libraryItems.id, id)).limit(1).get();
    if (!row) {
      throw new Error(`未找到媒体库条目：${id}`);
    }
    return row;
  }

  private listFilesForItems(ids: string[]): Map<string, LibraryItemFileRecord[]> {
    const rows =
      ids.length > 0
        ? this.database.db
            .select()
            .from(libraryItemFiles)
            .where(inArray(libraryItemFiles.itemId, ids))
            .orderBy(asc(libraryItemFiles.partNumber), asc(libraryItemFiles.createdAt), asc(libraryItemFiles.id))
            .all()
        : [];
    return groupByItem(rows.map(toLibraryItemFileRecord));
  }

  private listAssetsForItems(ids: string[]): Map<string, LibraryItemAssetRecord[]> {
    const rows =
      ids.length > 0
        ? this.database.db
            .select()
            .from(libraryItemAssets)
            .where(inArray(libraryItemAssets.itemId, ids))
            .orderBy(libraryItemAssets.kind)
            .all()
        : [];
    return groupByItem(rows.map(toLibraryItemAssetRecord));
  }

  private getListCount(baseWhere: SQL | undefined): number {
    return Number(
      this.database.db.select({ count: sql<number>`count(*)` }).from(libraryItems).where(baseWhere).get()?.count ?? 0,
    );
  }
}

const STUDIO = sql`json_extract(${libraryItems.crawlerDataJson}, '$.studio')`;
const FACET_ARRAYS = {
  actors: sql`${libraryItems.actorsJson}`,
  tags: sql`json_extract(${libraryItems.crawlerDataJson}, '$.genres')`,
};

const hasLocalAsset = (kind: string): SQL =>
  sql`EXISTS (SELECT 1 FROM library_item_assets AS asset WHERE asset.item_id = ${libraryItems.id} AND asset.kind = ${kind} AND asset.root_id IS NOT NULL)`;

// One definition per issue serves the listing filter and the summary counts, so they cannot disagree.
const HEALTH_CONDITIONS: Record<Exclude<LibraryHealthIssue, "duplicate">, SQL> = {
  missingPoster: sql`NOT ${hasLocalAsset("poster")}`,
  missingBackdrop: sql`NOT ${hasLocalAsset("fanart")}`,
  noNfo: sql`NOT ${hasLocalAsset("nfo")}`,
  missingSynopsis: sql`coalesce(
    nullif(trim(json_extract(${libraryItems.crawlerDataJson}, '$.plot_zh')), ''),
    nullif(trim(json_extract(${libraryItems.crawlerDataJson}, '$.plot')), '')
  ) IS NULL`,
};

const pathPrefixCondition = (prefixes: readonly string[], itemId: SQL): SQL => {
  const matches = prefixes.map((prefix) => {
    const pattern = `${escapeLikePattern(prefix.replaceAll("\\", "/").replace(/\/+$/u, "").toLowerCase())}/%`;
    return sql`lower(rtrim(replace(prefix_root.host_path, '\\', '/'), '/') || '/' || prefix_file.root_relative_path) LIKE ${pattern} ESCAPE '\\'`;
  });
  return sql`EXISTS (
    SELECT 1
    FROM library_item_files AS prefix_file
    INNER JOIN media_roots AS prefix_root ON prefix_root.id = prefix_file.root_id
    WHERE prefix_file.item_id = ${itemId}
      AND (${sql.join(matches.length ? matches : [sql`0`], sql` OR `)})
  )`;
};

const issueCondition = (issue: LibraryHealthIssue, pathPrefixes: readonly string[] | undefined): SQL => {
  if (issue !== "duplicate")
    return sql`coalesce(${libraryItems.mediaIdentity},'') NOT LIKE 'copy-as-is:%' AND (${HEALTH_CONDITIONS[issue]})`;
  // The same number in another library is a different copy, not a duplicate.
  const sameScope = pathPrefixes ? sql`AND ${pathPrefixCondition(pathPrefixes, sql`other.id`)}` : sql``;
  return sql`trim(coalesce(${libraryItems.number}, '')) <> '' AND EXISTS (
    SELECT 1 FROM library_items AS other
    WHERE other.id <> ${libraryItems.id} AND lower(other.number) = lower(${libraryItems.number}) ${sameScope}
  )`;
};

const buildLibraryListWhere = (input: LibraryEntryFilter): SQL | undefined => {
  const filters: SQL[] = [];
  if (input.pathPrefixes) filters.push(pathPrefixCondition(input.pathPrefixes, sql`${libraryItems.id}`));
  for (const issue of LIBRARY_HEALTH_ISSUES) {
    const missing = input.issues?.[issue];
    if (missing === undefined) continue;
    const condition = issueCondition(issue, input.pathPrefixes);
    filters.push(missing ? condition : sql`NOT (${condition})`);
  }
  if (input.missingActors !== undefined) {
    const condition = sql`EXISTS (
      SELECT 1 FROM json_each(${libraryItems.actorsJson}) AS actor WHERE nonblank_text(actor.atom) IS NOT NULL
    )`;
    filters.push(input.missingActors ? sql`NOT ${condition}` : condition);
  }
  if (input.missingSubtitles) {
    const condition = sql`EXISTS (
      SELECT 1 FROM library_item_files AS subtitle_file
      INNER JOIN media_roots AS subtitle_root ON subtitle_root.id = subtitle_file.root_id
      WHERE subtitle_file.item_id = ${libraryItems.id}
        AND NOT regexp_excluding(
          rtrim(subtitle_root.host_path, '/') || '/' || subtitle_file.root_relative_path,
          ${input.missingSubtitles.pattern}, ${input.missingSubtitles.excludedPattern}
        )
        AND NOT EXISTS (
          SELECT 1 FROM library_item_assets AS subtitle_asset
          WHERE subtitle_asset.item_id = ${libraryItems.id}
            AND subtitle_asset.file_id = subtitle_file.id AND subtitle_asset.kind = 'subtitle'
        )
    )`;
    filters.push(input.missingSubtitles.missing ? condition : sql`NOT ${condition}`);
  }
  if (input.hasTranslation !== undefined) {
    const data = libraryItems.crawlerDataJson;
    const hasTranslation = sql`CASE WHEN json_valid(${data}) THEN coalesce(
      nonblank_text(json_extract(${data}, '$.title_zh')) <> coalesce(nonblank_text(json_extract(${data}, '$.title')), '')
      OR nonblank_text(json_extract(${data}, '$.plot_zh')) <> coalesce(nonblank_text(json_extract(${data}, '$.plot')), ''),
      0
    ) ELSE 0 END`;
    filters.push(input.hasTranslation ? hasTranslation : sql`NOT (${hasTranslation})`);
  }
  if (input.studios?.length) filters.push(inArray(STUDIO, input.studios));
  for (const kind of ["actors", "tags"] as const) {
    const values = input[kind];
    if (!values?.length) continue;
    filters.push(sql`EXISTS (SELECT 1 FROM json_each(${FACET_ARRAYS[kind]}) WHERE ${inArray(sql`value`, values)})`);
  }
  const rootId = input.rootId?.trim();
  if (rootId) {
    filters.push(
      sql`EXISTS (
        SELECT 1
        FROM library_item_files AS root_file
        LEFT JOIN media_roots AS root ON root.id = root_file.root_id
        WHERE root_file.item_id = ${libraryItems.id}
          AND root_file.root_id = ${rootId}
      )`,
    );
  }

  const query = input.query?.trim().toLowerCase();
  if (query) {
    const pattern = `%${escapeLikePattern(query)}%`;
    const escapeClause = sql`ESCAPE '\\'`;
    filters.push(
      sql`(
        lower(coalesce(${libraryItems.title}, '')) LIKE ${pattern} ${escapeClause}
        OR lower(coalesce(${libraryItems.number}, '')) LIKE ${pattern} ${escapeClause}
        OR lower(coalesce(${libraryItems.mediaIdentity}, '')) LIKE ${pattern} ${escapeClause}
        OR lower(coalesce(${libraryItems.actorsJson}, '')) LIKE ${pattern} ${escapeClause}
        OR EXISTS (
          SELECT 1
          FROM library_item_files AS search_file
          WHERE search_file.item_id = ${libraryItems.id}
            AND (
              lower(search_file.file_name) LIKE ${pattern} ${escapeClause}
              OR lower(search_file.root_relative_path) LIKE ${pattern} ${escapeClause}
            )
        )
        OR EXISTS (
          SELECT 1
          FROM library_item_files AS display_file
          INNER JOIN media_roots AS display_root ON display_root.id = display_file.root_id
          WHERE display_file.item_id = ${libraryItems.id}
            AND lower(display_root.display_name) LIKE ${pattern} ${escapeClause}
        )
      )`,
    );
  }

  return filters.length > 0 ? and(...filters) : undefined;
};

const escapeLikePattern = (value: string): string => value.replaceAll(/[\\%_]/gu, (character) => `\\${character}`);

const groupByItem = <TRecord extends { itemId: string }>(records: TRecord[]): Map<string, TRecord[]> => {
  const grouped = new Map<string, TRecord[]>();
  for (const record of records) {
    const group = grouped.get(record.itemId) ?? [];
    group.push(record);
    grouped.set(record.itemId, group);
  }
  return grouped;
};
