import { and, asc, count, desc, eq, getTableColumns, inArray, isNotNull, isNull, ne, or, type SQL, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { DbExecutor } from '../../db/client.ts';
import { beforeTimestamp, type Page, toPage } from '../../db/pagination.ts';
import {
  auditLog,
  inventories,
  inventoryItems,
  itemExternalIds,
  items,
  locations,
  manufacturers,
  user,
} from '../../db/schema/index.ts';
import { setArchived, updateVersioned } from '../../db/versioned.ts';
import { matchesSearch, subtreeOf } from '../locations/repository.ts';

export type Inventory = typeof inventories.$inferSelect;
export type Person = { id: string; name: string };
type LocationRef = { id: string; code: string; name: string };
/** A run with its root location and the people who started and ended it (null: unknown user). */
export type InventoryRow = Inventory & { location: LocationRef; startedBy: Person | null; closedBy: Person | null };

/**
 * `created_at` and `created_by` are the start. The service sets `createdAt` from its clock (see
 * `TimestampKey`). `scopeSource`: only items with an external ID of this source go on the list.
 */
export type NewInventory = { locationId: string; scopeSource?: string | null; createdBy: string; createdAt: Date };
export type InventoryPatch = Partial<Pick<typeof inventories.$inferInsert, 'status' | 'endedAt' | 'endedBy' | 'note' | 'committee'>> & {
  updatedBy: string;
};

/**
 * `open` lists the runs in progress, `closed` the finished and cancelled ones. `q` searches the
 * root location. `archived` lists the archived runs instead of the active ones.
 */
export type InventoryFilter = { state: 'open' | 'closed'; q?: string; archived?: boolean };

/**
 * What a run's rows add up to. `expected` and `checked` count the list taken at the start without
 * the items archived since; `elsewhere` and `new` count the items found or added (checked ones only).
 */
export type InventoryCounts = { expected: number; checked: number; elsewhere: number; new: number; missing: number };
/**
 * One location of a run: `total` and `checked` count the list taken at the start (the items archived
 * since are left out), `extra` the items found or added there (checked ones only), `missing` the
 * list items flagged as missing.
 */
export type LocationProgress = { locationId: string; total: number; checked: number; extra: number; missing: number };
export type LocationChecker = { locationId: string } & Person;

export type StartPreview = { itemCount: number; locationCount: number };
/** A source of external IDs among the items a run would check, and how many of them have one. */
export type SourceCount = { source: string; itemCount: number };
/** An identifier the item has at another party, e.g. "Revize ILKO" "S 129". */
export type ExternalId = { source: string; value: string };

/** Something that happened to a run after its start, with who did it (null: unknown user). */
export type RunEvent = { action: 'finish' | 'cancel' | 'reopen'; at: Date; by: Person | null };

/** The item a label names, with what a scan needs to decide: its state and where it is registered. */
export type ScanTarget = { id: string; code: string; name: string; archived: boolean; locationId: string | null };

/** An item of a run (a row of `inventory_items`) with the item's code, name and state and who checked it. */
export type RunItem = {
  itemId: string;
  code: string;
  name: string;
  itemArchived: boolean;
  kind: string;
  /** Where the row belongs in the run. */
  locationId: string;
  /** Where a found-elsewhere item was registered (null: nowhere). */
  registeredLocationId: string | null;
  /** Where the item is registered now (null: nowhere); it changes with an ordinary edit of the item. */
  itemLocationId: string | null;
  checkedAt: Date | null;
  checkedBy: Person | null;
  method: string | null;
  /** A person flagged the unchecked item of the list as missing (`outcome = 'missing'`). */
  missing: boolean;
  moved: boolean;
  /** What a person wrote about the item during this run; null for none. */
  note: string | null;
  /** The item's external IDs, by source and value (case ignored): what is searched and shown on the checklist. */
  externalIds: ExternalId[];
};

/**
 * An item of a run with what an export needs to compare it with the accounting records: the row's
 * state (`outcome`: `missing`, `skipped` or null) and the item's identifiers, make, model, serial
 * number and price. External IDs are in no particular order.
 */
export type ExportItem = {
  itemId: string;
  code: string;
  name: string;
  itemArchived: boolean;
  kind: string;
  /** Where the row belongs in the run (where it was checked, or where the list had it). */
  locationId: string;
  /** Where the item is registered now (null: nowhere). */
  itemLocationId: string | null;
  checkedAt: Date | null;
  checkedBy: Person | null;
  method: string | null;
  outcome: string | null;
  manufacturer: string | null;
  model: string | null;
  serialNumber: string | null;
  purchasePrice: number | null;
  /** What a person wrote about the item during this run; null for none. */
  note: string | null;
  externalIds: { source: string; value: string }[];
};

const starter = user;
const closer = alias(user, 'closer');
const checker = alias(user, 'checker');

const rowColumns = {
  ...getTableColumns(inventories),
  location: { id: locations.id, code: locations.code, name: locations.name },
  startedBy: { id: starter.id, name: starter.name },
  closedBy: { id: closer.id, name: closer.name },
};

const runItemColumns = {
  itemId: inventoryItems.itemId,
  code: items.code,
  name: items.name,
  itemArchivedAt: items.archivedAt,
  kind: inventoryItems.kind,
  locationId: inventoryItems.locationId,
  registeredLocationId: inventoryItems.registeredLocationId,
  itemLocationId: items.locationId,
  checkedAt: inventoryItems.checkedAt,
  checkedBy: { id: checker.id, name: checker.name },
  method: inventoryItems.method,
  outcome: inventoryItems.outcome,
  movedAt: inventoryItems.movedAt,
  note: inventoryItems.note,
  // In the same order as the item detail lists them.
  externalIds: sql<ExternalId[]>`coalesce((
    SELECT json_agg(json_build_object('source', e.source, 'value', e.value) ORDER BY lower(e.source), lower(e.value))
      FROM ${itemExternalIds} e WHERE e.item_id = ${inventoryItems.itemId}), '[]'::json)`,
};

type RunItemRecord = Omit<RunItem, 'itemArchived' | 'missing' | 'moved'> & {
  itemArchivedAt: Date | null;
  outcome: string | null;
  movedAt: Date | null;
};

function toRunItem({ itemArchivedAt, outcome, movedAt, ...row }: RunItemRecord): RunItem {
  return { ...row, itemArchived: itemArchivedAt !== null, missing: outcome === 'missing', moved: movedAt !== null };
}

/** A run in progress on the location, on any location above it, or on any location below it (archived ones too). */
function overlapWith(locationId: string): SQL {
  return sql`${inventories.locationId} IN (
    WITH RECURSIVE up (id, parent_id) AS (
      SELECT l.id, l.parent_id FROM locations l WHERE l.id = ${locationId}
      UNION ALL
      SELECT p.id, p.parent_id FROM locations p JOIN up ON p.id = up.parent_id
    ), down (id) AS (
      SELECT l.id FROM locations l WHERE l.id = ${locationId}
      UNION ALL
      SELECT c.id FROM locations c JOIN down ON c.parent_id = down.id
    )
    SELECT id FROM up UNION SELECT id FROM down
  )`;
}

function listWhere(db: DbExecutor, filter: InventoryFilter): SQL[] {
  const conditions: SQL[] = [
    filter.state === 'open' ? eq(inventories.status, 'in_progress') : ne(inventories.status, 'in_progress'),
    filter.archived ? isNotNull(inventories.archivedAt) : isNull(inventories.archivedAt),
  ];
  const search = filter.q ? matchesSearch(filter.q) : undefined;
  if (search) {
    conditions.push(inArray(inventories.locationId, db.select({ id: locations.id }).from(locations).where(search)));
  }
  return conditions;
}

/** The item `i` has an external ID of this source; the source's case is ignored, like the unique index does. */
const hasSource = (source: string) =>
  sql`EXISTS (SELECT 1 FROM ${itemExternalIds} e WHERE e.item_id = i.id AND lower(e.source) = lower(${source}))`;

/**
 * Items of the active subtree: active, and in the root or an active location below it. With a
 * scope, only those with an external ID of that source.
 */
const inSnapshot = (rootId: string, scopeSource: string | null = null) =>
  sql`i.archived_at IS NULL AND i.location_id IN (${subtreeOf(rootId)})${scopeSource ? sql` AND ${hasSource(scopeSource)}` : sql``}`;

/** The item `i` has no row in the run, of any kind. */
const notInRun = (inventoryId: string) =>
  sql`NOT EXISTS (SELECT 1 FROM inventory_items r WHERE r.inventory_id = ${inventoryId} AND r.item_id = i.id)`;

/** The rows a person sees: the list taken at the start without the items archived since, plus the items found or added (checked ones). */
const visibleRow = or(
  and(eq(inventoryItems.kind, 'expected'), isNull(items.archivedAt)),
  and(ne(inventoryItems.kind, 'expected'), isNotNull(inventoryItems.checkedAt)),
);

export function createInventoryRepository(db: DbExecutor) {
  const selectRunItems = () =>
    db
      .select(runItemColumns)
      .from(inventoryItems)
      .innerJoin(items, eq(items.id, inventoryItems.itemId))
      .leftJoin(checker, eq(checker.id, inventoryItems.checkedBy));

  const selectRows = () =>
    db
      .select(rowColumns)
      .from(inventories)
      .innerJoin(locations, eq(locations.id, inventories.locationId))
      .leftJoin(starter, eq(starter.id, inventories.createdBy))
      .leftJoin(closer, eq(closer.id, inventories.endedBy));

  return {
    /** Serialises starts until the transaction ends, so two of them cannot both pass the overlap check. */
    async lockStarts(): Promise<void> {
      await db.execute(sql`SELECT pg_advisory_xact_lock(hashtext('inventories_start'))`);
    },

    /** The oldest run in progress that overlaps `locationId` (see `overlapWith`). */
    async findOverlapping(locationId: string): Promise<InventoryRow | undefined> {
      const [row] = await selectRows()
        .where(and(eq(inventories.status, 'in_progress'), overlapWith(locationId)))
        .orderBy(inventories.createdAt, inventories.id)
        .limit(1);
      return row;
    },

    async findById(id: string): Promise<InventoryRow | undefined> {
      const [row] = await selectRows().where(eq(inventories.id, id));
      return row;
    },

    /** The run's row, locked until the end of the transaction (finish and cancel). */
    async lock(id: string): Promise<Inventory | undefined> {
      const [row] = await db.select().from(inventories).where(eq(inventories.id, id)).for('update');
      return row;
    },

    /** The run's row, shared until the end of the transaction: checks go on side by side, but not past a finish or cancel. */
    async lockShared(id: string): Promise<Inventory | undefined> {
      const [row] = await db.select().from(inventories).where(eq(inventories.id, id)).for('share');
      return row;
    },

    /** Runs in progress newest first by start, or ended ones newest first by end. */
    async list(filter: InventoryFilter, page: { limit: number; cursor?: string }): Promise<Page<InventoryRow>> {
      const moment = filter.state === 'open' ? inventories.createdAt : inventories.endedAt;
      const rows = await selectRows()
        .where(and(...listWhere(db, filter), beforeTimestamp(moment, inventories.id, page.cursor)))
        .orderBy(desc(moment), desc(inventories.id))
        .limit(page.limit + 1);
      return toPage(rows, page.limit, (r) => ({
        at: (filter.state === 'open' ? r.createdAt : r.endedAt!).toISOString(),
        id: r.id,
      }));
    },

    async count(filter: InventoryFilter): Promise<number> {
      const [row] = await db
        .select({ n: count() })
        .from(inventories)
        .where(and(...listWhere(db, filter)));
      return row!.n;
    },

    async insert(values: NewInventory): Promise<Inventory> {
      const [row] = await db
        .insert(inventories)
        .values({ ...values, updatedBy: values.createdBy })
        .returning();
      return row!;
    },

    /**
     * Takes the list of the run: every active item in the root or an active location below it, with
     * a scope only those with an external ID of that source. Returns how many.
     */
    async snapshot(inventoryId: string, rootId: string, scopeSource: string | null = null): Promise<number> {
      const result = await db.execute(sql`
        INSERT INTO inventory_items (inventory_id, item_id, kind, location_id)
        SELECT ${inventoryId}::uuid, i.id, 'expected', i.location_id FROM items i WHERE ${inSnapshot(rootId, scopeSource)}`);
      return result.rowCount ?? 0;
    },

    /**
     * How many items a start now would put on the list that the run has no row for: created in the
     * subtree or moved into it since the start, or given an external ID of the scope since.
     */
    async countAddable(inventoryId: string, rootId: string, scopeSource: string | null = null): Promise<number> {
      const result = await db.execute<{ n: number }>(sql`
        SELECT count(*)::int AS n FROM items i
         WHERE ${inSnapshot(rootId, scopeSource)} AND ${notInRun(inventoryId)}`);
      return result.rows[0]!.n;
    },

    /**
     * Puts the items of `countAddable` on the list of the run, unchecked, at their location, like the
     * start did with the others. Rows the run already has (of any kind, checked or not) stay as they
     * are. Returns how many were added.
     */
    async addToList(inventoryId: string, rootId: string, scopeSource: string | null = null): Promise<number> {
      const result = await db.execute(sql`
        INSERT INTO inventory_items (inventory_id, item_id, kind, location_id)
        SELECT ${inventoryId}::uuid, i.id, 'expected', i.location_id FROM items i
         WHERE ${inSnapshot(rootId, scopeSource)} AND ${notInRun(inventoryId)}
        ON CONFLICT (inventory_id, item_id) DO NOTHING`);
      return result.rowCount ?? 0;
    },

    /** What a run on `rootId` would check, in the scope given, for the start screen. */
    async previewCounts(rootId: string, scopeSource: string | null = null): Promise<StartPreview> {
      const result = await db.execute<StartPreview>(sql`
        SELECT count(*)::int AS "itemCount", count(DISTINCT i.location_id)::int AS "locationCount"
          FROM items i WHERE ${inSnapshot(rootId, scopeSource)}`);
      return result.rows[0]!;
    },

    /**
     * The sources of the external IDs that the items a run on `rootId` would check (without a
     * scope) have, with how many items have one, in Czech order. Sources that differ only in case
     * are one, named by one of their spellings.
     */
    async previewSources(rootId: string): Promise<SourceCount[]> {
      const result = await db.execute<SourceCount>(sql`
        SELECT min(e.source) AS source, count(DISTINCT i.id)::int AS "itemCount"
          FROM items i JOIN ${itemExternalIds} e ON e.item_id = i.id
         WHERE ${inSnapshot(rootId)}
         GROUP BY lower(e.source)
         ORDER BY min(e.source) COLLATE cs_cz, lower(e.source)`);
      return result.rows;
    },

    /** Whether the item has an external ID of this source, case ignored: what a run's scope asks. */
    async hasExternalIdSource(itemId: string, source: string): Promise<boolean> {
      const result = await db.execute<{ found: boolean }>(sql`
        SELECT ${hasSource(source)} AS found FROM items i WHERE i.id = ${itemId}`);
      return result.rows[0]?.found ?? false;
    },

    /** The rows a person sees in the run, or in one of its locations, by item name in Czech order. */
    async runItems(inventoryId: string, locationId?: string): Promise<RunItem[]> {
      const rows = await selectRunItems()
        .where(
          and(
            eq(inventoryItems.inventoryId, inventoryId),
            visibleRow,
            locationId ? eq(inventoryItems.locationId, locationId) : undefined,
          ),
        )
        .orderBy(asc(items.name), asc(items.id));
      return rows.map(toRunItem);
    },

    /**
     * Every item of the run for an export: the whole list taken at the start (items archived since
     * too) and the items found or added that are checked, by item name in Czech order.
     */
    async exportItems(inventoryId: string): Promise<ExportItem[]> {
      const rows = await db
        .select({
          itemId: inventoryItems.itemId,
          code: items.code,
          name: items.name,
          itemArchivedAt: items.archivedAt,
          kind: inventoryItems.kind,
          locationId: inventoryItems.locationId,
          itemLocationId: items.locationId,
          checkedAt: inventoryItems.checkedAt,
          checkedBy: { id: checker.id, name: checker.name },
          method: inventoryItems.method,
          outcome: inventoryItems.outcome,
          manufacturer: manufacturers.name,
          model: items.model,
          serialNumber: items.serialNumber,
          purchasePrice: items.purchasePrice,
          note: inventoryItems.note,
        })
        .from(inventoryItems)
        .innerJoin(items, eq(items.id, inventoryItems.itemId))
        .leftJoin(manufacturers, eq(manufacturers.id, items.manufacturerId))
        .leftJoin(checker, eq(checker.id, inventoryItems.checkedBy))
        .where(
          and(
            eq(inventoryItems.inventoryId, inventoryId),
            or(eq(inventoryItems.kind, 'expected'), isNotNull(inventoryItems.checkedAt)),
          ),
        )
        .orderBy(asc(items.name), asc(items.id));
      const ids = rows.map((row) => row.itemId);
      const externalIds =
        ids.length === 0
          ? []
          : await db
              .select({ itemId: itemExternalIds.itemId, source: itemExternalIds.source, value: itemExternalIds.value })
              .from(itemExternalIds)
              .where(inArray(itemExternalIds.itemId, ids));
      const byItem = Map.groupBy(externalIds, (e) => e.itemId);
      return rows.map(({ itemArchivedAt, ...row }) => ({
        ...row,
        itemArchived: itemArchivedAt !== null,
        externalIds: (byItem.get(row.itemId) ?? []).map(({ source, value }) => ({ source, value })),
      }));
    },

    /** The run's row for an item, visible or not. */
    async findRunItem(inventoryId: string, itemId: string): Promise<RunItem | undefined> {
      const [row] = await selectRunItems().where(
        and(eq(inventoryItems.inventoryId, inventoryId), eq(inventoryItems.itemId, itemId)),
      );
      return row && toRunItem(row);
    },

    /**
     * Ticks the row if nobody has yet: false when it was already checked (the first check wins). A
     * flag as missing is taken back with it: the item was found.
     */
    async markChecked(
      inventoryId: string,
      itemId: string,
      check: { checkedAt: Date; checkedBy: string; method: 'scan' | 'manual' },
    ): Promise<boolean> {
      const updated = await db
        .update(inventoryItems)
        .set({ checkedAt: check.checkedAt, checkedBy: check.checkedBy, method: check.method, outcome: null })
        .where(
          and(
            eq(inventoryItems.inventoryId, inventoryId),
            eq(inventoryItems.itemId, itemId),
            isNull(inventoryItems.checkedAt),
          ),
        )
        .returning({ id: inventoryItems.id });
      return updated.length > 0;
    },

    /** Clears a check: false when the row was not checked. */
    async markUnchecked(inventoryId: string, itemId: string): Promise<boolean> {
      const updated = await db
        .update(inventoryItems)
        .set({ checkedAt: null, checkedBy: null, method: null })
        .where(
          and(
            eq(inventoryItems.inventoryId, inventoryId),
            eq(inventoryItems.itemId, itemId),
            isNotNull(inventoryItems.checkedAt),
          ),
        )
        .returning({ id: inventoryItems.id });
      return updated.length > 0;
    },

    /**
     * Flags an unchecked item of the list as missing. False when nothing changed: the row is
     * already flagged, already checked, or is not on the list (the caller reads the row back).
     */
    async markMissing(inventoryId: string, itemId: string): Promise<boolean> {
      const updated = await db
        .update(inventoryItems)
        .set({ outcome: 'missing' })
        .where(
          and(
            eq(inventoryItems.inventoryId, inventoryId),
            eq(inventoryItems.itemId, itemId),
            eq(inventoryItems.kind, 'expected'),
            isNull(inventoryItems.checkedAt),
            isNull(inventoryItems.outcome),
          ),
        )
        .returning({ id: inventoryItems.id });
      return updated.length > 0;
    },

    /** Takes the flag back: false when the row was not flagged. */
    async unmarkMissing(inventoryId: string, itemId: string): Promise<boolean> {
      const updated = await db
        .update(inventoryItems)
        .set({ outcome: null })
        .where(
          and(
            eq(inventoryItems.inventoryId, inventoryId),
            eq(inventoryItems.itemId, itemId),
            eq(inventoryItems.outcome, 'missing'),
          ),
        )
        .returning({ id: inventoryItems.id });
      return updated.length > 0;
    },

    /**
     * Sets the note of the run's row for an item (null takes it away). Returns the note it had, or
     * undefined when nothing changed: the same text, or no such row. The row is locked while it is
     * read and written, so `previous` is exactly what this call replaced (the audit entry says so).
     */
    async setNote(inventoryId: string, itemId: string, note: string | null): Promise<{ previous: string | null } | undefined> {
      const result = await db.execute<{ previous: string | null }>(sql`
        WITH old AS (
          SELECT id, note FROM inventory_items
           WHERE inventory_id = ${inventoryId} AND item_id = ${itemId} FOR UPDATE)
        UPDATE inventory_items r SET note = ${note}::text
          FROM old
         WHERE r.id = old.id AND old.note IS DISTINCT FROM ${note}::text
        RETURNING old.note AS previous`);
      return result.rows[0];
    },

    /** The item with this ID (case ignored, archived ones too). */
    async findItemByCode(code: string): Promise<ScanTarget | undefined> {
      const [row] = await db
        .select({ id: items.id, code: items.code, name: items.name, archivedAt: items.archivedAt, locationId: items.locationId })
        .from(items)
        .where(sql`upper(${items.code}) = ${code.trim().toUpperCase()}`)
        .orderBy(items.code)
        .limit(1);
      return row && { id: row.id, code: row.code, name: row.name, archived: row.archivedAt !== null, locationId: row.locationId };
    },

    /**
     * Adds an item that is not on the list to the run, checked, or checks a found item again that
     * was unticked (such rows are kept). False when the row is there and already checked, or is not
     * a found item: a check by somebody else came first, and the caller reads the row back.
     */
    async recordFound(
      inventoryId: string,
      itemId: string,
      found: {
        locationId: string;
        registeredLocationId: string | null;
        checkedAt: Date;
        checkedBy: string;
        method: 'scan' | 'manual';
      },
    ): Promise<boolean> {
      const rows = await db
        .insert(inventoryItems)
        .values({ inventoryId, itemId, kind: 'elsewhere', ...found })
        .onConflictDoUpdate({
          target: [inventoryItems.inventoryId, inventoryItems.itemId],
          set: found,
          setWhere: and(isNull(inventoryItems.checkedAt), eq(inventoryItems.kind, 'elsewhere')),
        })
        .returning({ id: inventoryItems.id });
      return rows.length > 0;
    },

    /**
     * Settles the unchecked rows of the list at the finish: the items archived since get `skipped`
     * (they are not offered as missing, SPEC §9.3 rule 11). What people flagged as missing stays
     * `missing`, and the rest stays without an outcome: not checked. Found or added rows are not on
     * the list and have no outcome. Returns how many items of the list are missing.
     */
    async settleUnchecked(inventoryId: string): Promise<number> {
      await db.execute(sql`
        UPDATE inventory_items r SET outcome = 'skipped'
          FROM items i
         WHERE i.id = r.item_id AND r.inventory_id = ${inventoryId}
           AND r.kind = 'expected' AND r.checked_at IS NULL AND i.archived_at IS NOT NULL`);
      const [row] = await db
        .select({ n: count() })
        .from(inventoryItems)
        .where(and(eq(inventoryItems.inventoryId, inventoryId), eq(inventoryItems.outcome, 'missing')));
      return row!.n;
    },

    /**
     * Takes back what a finish set, so that the rows wait for a check again: the `skipped` rows of
     * items archived since. The flags people set by hand stay. Returns how many were cleared.
     */
    async clearSkipped(inventoryId: string): Promise<number> {
      const cleared = await db
        .update(inventoryItems)
        .set({ outcome: null })
        .where(and(eq(inventoryItems.inventoryId, inventoryId), eq(inventoryItems.outcome, 'skipped')))
        .returning({ id: inventoryItems.id });
      return cleared.length;
    },

    /** Adds an item created during the run to it as a checked `new` row, at the item's location. */
    async recordNew(
      inventoryId: string,
      itemId: string,
      added: { locationId: string; checkedAt: Date; checkedBy: string; method: 'scan' | 'manual' },
    ): Promise<void> {
      await db.insert(inventoryItems).values({ inventoryId, itemId, kind: 'new', ...added });
    },

    update(id: string, version: number, patch: InventoryPatch): Promise<Inventory | undefined> {
      return updateVersioned(db, inventories, id, version, patch);
    },

    /** Archives or restores an ended run; undefined when the version is stale. */
    setArchived(id: string, version: number, archived: boolean, by: string): Promise<Inventory | undefined> {
      return setArchived(db, inventories, id, version, archived, by);
    },

    async counts(ids: string[]): Promise<Map<string, InventoryCounts>> {
      const counts = new Map<string, InventoryCounts>();
      if (ids.length === 0) return counts;
      const result = await db.execute<InventoryCounts & { id: string }>(sql`
        SELECT r.inventory_id AS id,
          count(*) FILTER (WHERE r.kind = 'expected' AND i.archived_at IS NULL)::int AS expected,
          count(*) FILTER (WHERE r.kind = 'expected' AND i.archived_at IS NULL AND r.checked_at IS NOT NULL)::int AS checked,
          count(*) FILTER (WHERE r.kind = 'elsewhere' AND r.checked_at IS NOT NULL)::int AS elsewhere,
          count(*) FILTER (WHERE r.kind = 'new' AND r.checked_at IS NOT NULL)::int AS "new",
          count(*) FILTER (WHERE r.outcome = 'missing' AND i.archived_at IS NULL)::int AS missing
          FROM inventory_items r JOIN items i ON i.id = r.item_id
         WHERE r.inventory_id = ANY(${sql.param(ids)}::uuid[])
         GROUP BY r.inventory_id`);
      for (const { id, ...row } of result.rows) counts.set(id, row);
      return counts;
    },

    /** Who took part: the person who started it, then everyone who checked something, in order of their first check. */
    async participants(ids: string[]): Promise<Map<string, Person[]>> {
      const people = new Map<string, Person[]>();
      if (ids.length === 0) return people;
      const result = await db.execute<Person & { inventoryId: string }>(sql`
        SELECT p.inventory_id AS "inventoryId", u.id, u.name
          FROM (
            SELECT i.id AS inventory_id, i.created_by AS user_id, 0 AS rank, i.created_at AS at
              FROM inventories i WHERE i.id = ANY(${sql.param(ids)}::uuid[]) AND i.created_by IS NOT NULL
            UNION ALL
            SELECT r.inventory_id, r.checked_by, 1, min(r.checked_at)
              FROM inventory_items r
             WHERE r.inventory_id = ANY(${sql.param(ids)}::uuid[]) AND r.checked_by IS NOT NULL
             GROUP BY r.inventory_id, r.checked_by
          ) p JOIN ${user} u ON u.id = p.user_id
         ORDER BY p.inventory_id, p.rank, p.at`);
      for (const { inventoryId, ...person } of result.rows) {
        const list = people.get(inventoryId) ?? [];
        // The starter may have checked items too.
        if (!list.some((known) => known.id === person.id)) list.push(person);
        people.set(inventoryId, list);
      }
      return people;
    },

    /**
     * The numbers of each location of the run. `total` and `checked` count the list taken at the
     * start without the items archived since, so the locations add up to the run's `expected` and
     * `checked`; the items found or added are `extra`. Locations without any row a person sees are
     * left out.
     */
    async locationProgress(inventoryId: string): Promise<LocationProgress[]> {
      const result = await db.execute<LocationProgress>(sql`
        SELECT r.location_id AS "locationId",
          count(*) FILTER (WHERE r.kind = 'expected')::int AS total,
          count(*) FILTER (WHERE r.kind = 'expected' AND r.checked_at IS NOT NULL)::int AS checked,
          count(*) FILTER (WHERE r.kind <> 'expected')::int AS extra,
          count(*) FILTER (WHERE r.outcome = 'missing')::int AS missing
          FROM inventory_items r JOIN items i ON i.id = r.item_id
         WHERE r.inventory_id = ${inventoryId}
           AND ((r.kind = 'expected' AND i.archived_at IS NULL) OR (r.kind <> 'expected' AND r.checked_at IS NOT NULL))
         GROUP BY r.location_id`);
      return result.rows;
    },

    /** Who checked something in each location, in order of their first check there. */
    async locationCheckers(inventoryId: string): Promise<LocationChecker[]> {
      const result = await db.execute<LocationChecker>(sql`
        SELECT r.location_id AS "locationId", u.id, u.name
          FROM inventory_items r JOIN ${user} u ON u.id = r.checked_by
         WHERE r.inventory_id = ${inventoryId} AND r.checked_at IS NOT NULL
         GROUP BY r.location_id, u.id, u.name
         ORDER BY r.location_id, min(r.checked_at)`);
      return result.rows;
    },

    /**
     * Finish, cancel and reopen of the run, oldest first, from its audit entries (the run itself
     * keeps only the last end, and a reopen clears it).
     */
    async history(inventoryId: string): Promise<RunEvent[]> {
      const rows = await db
        .select({ action: auditLog.action, at: auditLog.occurredAt, userId: user.id, userName: user.name })
        .from(auditLog)
        .leftJoin(user, eq(user.id, auditLog.userId))
        .where(
          and(
            eq(auditLog.entityType, 'inventory'),
            eq(auditLog.entityId, inventoryId),
            inArray(auditLog.action, ['finish', 'cancel', 'reopen']),
          ),
        )
        .orderBy(asc(auditLog.occurredAt), asc(auditLog.id));
      return rows.map((row) => ({
        action: row.action as RunEvent['action'],
        at: row.at,
        by: row.userId ? { id: row.userId, name: row.userName! } : null,
      }));
    },

    /** People who checked something since `since`, most recent first. */
    async recentCheckers(inventoryId: string, since: Date): Promise<Person[]> {
      const result = await db.execute<Person>(sql`
        SELECT u.id, u.name
          FROM inventory_items r JOIN ${user} u ON u.id = r.checked_by
         WHERE r.inventory_id = ${inventoryId} AND r.checked_at >= ${since.toISOString()}::timestamptz
         GROUP BY u.id, u.name
         ORDER BY max(r.checked_at) DESC`);
      return result.rows;
    },
  };
}

export type InventoryRepository = ReturnType<typeof createInventoryRepository>;
