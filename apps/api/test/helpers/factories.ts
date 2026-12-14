import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import type { Db } from '../../src/db/client.ts';
import {
  inventories,
  inventoryItems,
  itemExternalIds,
  items,
  locations,
  locationTypes,
  manufacturers,
  serviceProviderContacts,
  serviceProviders,
  serviceRecordDocuments,
  serviceRecords,
  user,
} from '../../src/db/schema/index.ts';

// Real inserts with minimal valid data; override only what a test cares about.

export async function insertUser(db: Db, overrides: Partial<typeof user.$inferInsert> = {}) {
  const [row] = await db
    .insert(user)
    .values({ name: 'Jana Nováková', email: `user-${randomUUID()}@example.com`, ...overrides })
    .returning();
  return row!;
}

export async function locationTypeId(db: Db, code = 'HQ'): Promise<string> {
  const [row] = await db.select({ id: locationTypes.id }).from(locationTypes).where(eq(locationTypes.code, code));
  if (!row) throw new Error(`location type ${code} not seeded`);
  return row.id;
}

export async function insertLocation(
  db: Db,
  overrides: Partial<typeof locations.$inferInsert> = {},
) {
  const isTopLevel = !overrides.parentId;
  const [row] = await db
    .insert(locations)
    .values({
      name: 'Centrála Praha',
      locationTypeId: isTopLevel ? await locationTypeId(db) : null,
      ...overrides,
    })
    .returning();
  return row!;
}

export async function insertManufacturer(
  db: Db,
  overrides: Partial<typeof manufacturers.$inferInsert> = {},
) {
  const [row] = await db
    .insert(manufacturers)
    .values({ name: `Výrobce ${randomUUID().slice(0, 8)}`, ...overrides })
    .returning();
  return row!;
}

export async function insertProvider(
  db: Db,
  overrides: Partial<typeof serviceProviders.$inferInsert> = {},
) {
  const [row] = await db
    .insert(serviceProviders)
    .values({ name: 'Servis Novák s.r.o.', ...overrides })
    .returning();
  return row!;
}

/** A contact of a provider; `sortOrder` is the next free place unless given. */
export async function insertProviderContact(
  db: Db,
  serviceProviderId: string,
  overrides: Partial<typeof serviceProviderContacts.$inferInsert> = {},
) {
  const [counted] = await db
    .select({ next: sql<number>`coalesce(max(${serviceProviderContacts.sortOrder}) + 1, 0)::int` })
    .from(serviceProviderContacts)
    .where(eq(serviceProviderContacts.serviceProviderId, serviceProviderId));
  const [row] = await db
    .insert(serviceProviderContacts)
    .values({ serviceProviderId, sortOrder: counted!.next, role: 'Kontaktní osoba', phone: '601 123 456', ...overrides })
    .returning();
  return row!;
}

export async function insertItem(db: Db, overrides: Partial<typeof items.$inferInsert> = {}) {
  // An explicit `locationId: null` makes an item without a location.
  const locationId = 'locationId' in overrides ? overrides.locationId : (await insertLocation(db)).id;
  const [row] = await db
    .insert(items)
    .values({ name: 'Konvektomat', ...overrides, locationId })
    .returning();
  return row!;
}

/** An external ID of the item, e.g. `insertExternalId(db, item.id, 'Revize ILKO', 'S 129')`. */
export async function insertExternalId(db: Db, itemId: string, source: string, value: string) {
  const [row] = await db.insert(itemExternalIds).values({ itemId, source, value }).returning();
  return row!;
}

export async function insertServiceRecord(db: Db, overrides: Partial<typeof serviceRecords.$inferInsert> = {}) {
  const itemId = overrides.itemId ?? (await insertItem(db)).id;
  const [row] = await db
    .insert(serviceRecords)
    .values({ performedOn: '2026-04-15', title: 'Výměna filtru', ...overrides, itemId })
    .returning();
  return row!;
}

export async function insertServiceRecordDocument(
  db: Db,
  overrides: Partial<typeof serviceRecordDocuments.$inferInsert> = {},
) {
  const serviceRecordId = overrides.serviceRecordId ?? (await insertServiceRecord(db)).id;
  const [row] = await db
    .insert(serviceRecordDocuments)
    .values({
      name: 'Servisní protokol',
      storageKey: `service-records/${serviceRecordId}/${randomUUID()}.pdf`,
      contentType: 'application/pdf',
      sizeBytes: 120_000,
      ...overrides,
      serviceRecordId,
    })
    .returning();
  return row!;
}

export async function insertInventory(db: Db, overrides: Partial<typeof inventories.$inferInsert> = {}) {
  const locationId = overrides.locationId ?? (await insertLocation(db)).id;
  const [row] = await db
    .insert(inventories)
    .values({ ...overrides, locationId })
    .returning();
  return row!;
}

/** An `expected` row for an item in the run's location, unchecked, unless told otherwise. */
export async function insertInventoryItem(
  db: Db,
  overrides: Partial<typeof inventoryItems.$inferInsert> = {},
) {
  const inventoryId = overrides.inventoryId ?? (await insertInventory(db)).id;
  const item = overrides.itemId ? undefined : await insertItem(db);
  const itemId = overrides.itemId ?? item!.id;
  const locationId = overrides.locationId ?? item?.locationId ?? (await insertLocation(db)).id;
  const [row] = await db
    .insert(inventoryItems)
    .values({ kind: 'expected', ...overrides, inventoryId, itemId, locationId })
    .returning();
  return row!;
}
