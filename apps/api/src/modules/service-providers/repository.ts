import type { ContactInput } from '@inventory/shared';
import { and, asc, count, eq, inArray, isNotNull, isNull, or, type SQL, sql } from 'drizzle-orm';
import type { DbExecutor } from '../../db/client.ts';
import { afterName, type Page, toPage } from '../../db/pagination.ts';
import {
  manufacturers,
  manufacturerServiceProviders,
  serviceProviderContacts,
  serviceProviders,
} from '../../db/schema/index.ts';
import { containsText } from '../../db/search.ts';
import { setArchived, updateVersioned } from '../../db/versioned.ts';

export type ServiceProvider = typeof serviceProviders.$inferSelect;
export type ServiceProviderContact = typeof serviceProviderContacts.$inferSelect;
export type ServicedBrand = { id: string; name: string; archivedAt: Date | null; priority: number };

type ServiceProviderFields = Pick<typeof serviceProviders.$inferInsert, 'name' | 'web' | 'note'>;
/** `code` is optional: the database assigns the next SUP-nnn unless an existing number is imported. */
export type NewServiceProvider = ServiceProviderFields & { code?: string; createdBy: string };
export type ServiceProviderPatch = Partial<ServiceProviderFields> & { updatedBy: string };
/** `archived` lists the archived providers instead of the active ones. */
export type ServiceProviderFilter = { q?: string; archived?: boolean };

// Tens of providers: the search needs no trigram index. A number of any of the contacts is found
// with or without the spaces it is written with ("+420 601 123 456" and "+420601"), and so is a
// contact's name; a brand name finds the providers that service it, archived brands included.
function listWhere(db: DbExecutor, filter: ServiceProviderFilter): SQL[] {
  const conditions: SQL[] = [filter.archived ? isNotNull(serviceProviders.archivedAt) : isNull(serviceProviders.archivedAt)];
  if (filter.q) {
    const digits = filter.q.replace(/\s+/g, '');
    conditions.push(
      or(
        containsText(serviceProviders.name, filter.q),
        containsText(serviceProviders.code, filter.q),
        inArray(
          serviceProviders.id,
          db
            .select({ id: serviceProviderContacts.serviceProviderId })
            .from(serviceProviderContacts)
            .where(
              or(
                containsText(sql`regexp_replace(${serviceProviderContacts.phone}, '[\\s\\u00a0]', '', 'g')`, digits),
                containsText(serviceProviderContacts.name, filter.q),
              ),
            ),
        ),
        inArray(
          serviceProviders.id,
          db
            .select({ id: manufacturerServiceProviders.serviceProviderId })
            .from(manufacturerServiceProviders)
            .innerJoin(manufacturers, eq(manufacturers.id, manufacturerServiceProviders.manufacturerId))
            .where(containsText(manufacturers.name, filter.q)),
        ),
      )!,
    );
  }
  return conditions;
}

export function createServiceProviderRepository(db: DbExecutor) {
  /** Brands of several providers, one entry per id (an empty list for a provider without brands), each with that provider's priority. */
  async function listManufacturersOf(providerIds: string[]): Promise<Map<string, ServicedBrand[]>> {
    const brands = new Map<string, ServicedBrand[]>(providerIds.map((id) => [id, []]));
    if (providerIds.length === 0) return brands;
    const rows = await db
      .select({
        providerId: manufacturerServiceProviders.serviceProviderId,
        id: manufacturers.id,
        name: manufacturers.name,
        archivedAt: manufacturers.archivedAt,
        priority: manufacturerServiceProviders.priority,
      })
      .from(manufacturerServiceProviders)
      .innerJoin(manufacturers, eq(manufacturers.id, manufacturerServiceProviders.manufacturerId))
      .where(inArray(manufacturerServiceProviders.serviceProviderId, providerIds))
      .orderBy(asc(manufacturers.name));
    for (const { providerId, ...brand } of rows) brands.get(providerId)?.push(brand);
    return brands;
  }

  return {
    async findById(id: string): Promise<ServiceProvider | undefined> {
      const [row] = await db.select().from(serviceProviders).where(eq(serviceProviders.id, id));
      return row;
    },

    async list(
      filter: ServiceProviderFilter,
      page: { limit: number; cursor?: string },
    ): Promise<Page<ServiceProvider>> {
      const rows = await db
        .select()
        .from(serviceProviders)
        .where(and(...listWhere(db, filter), afterName(serviceProviders.name, serviceProviders.id, page.cursor)))
        .orderBy(asc(serviceProviders.name), asc(serviceProviders.id))
        .limit(page.limit + 1);
      return toPage(rows, page.limit, (r) => ({ name: r.name, id: r.id }));
    },

    async count(filter: ServiceProviderFilter): Promise<number> {
      const [row] = await db.select({ n: count() }).from(serviceProviders).where(and(...listWhere(db, filter)));
      return row!.n;
    },

    async insert(values: NewServiceProvider): Promise<ServiceProvider> {
      const [row] = await db
        .insert(serviceProviders)
        .values({ ...values, updatedBy: values.createdBy })
        .returning();
      return row!;
    },

    update(id: string, version: number, patch: ServiceProviderPatch): Promise<ServiceProvider | undefined> {
      return updateVersioned(db, serviceProviders, id, version, patch);
    },

    setArchived(id: string, version: number, archived: boolean, by: string): Promise<ServiceProvider | undefined> {
      return setArchived(db, serviceProviders, id, version, archived, by);
    },

    /** Brands this provider services, each with this provider's priority for that brand. */
    async listManufacturers(providerId: string): Promise<ServicedBrand[]> {
      return (await listManufacturersOf([providerId])).get(providerId) ?? [];
    },

    /** The same for several providers at once, one entry per id (an empty list for a provider without brands). */
    listManufacturersOf,

    /** The contacts of each given provider in their order, one entry per id (an empty list for a provider without any). */
    async listContacts(providerIds: string[]): Promise<Map<string, ServiceProviderContact[]>> {
      const byProvider = new Map<string, ServiceProviderContact[]>(providerIds.map((id) => [id, []]));
      if (providerIds.length === 0) return byProvider;
      const rows = await db
        .select()
        .from(serviceProviderContacts)
        .where(inArray(serviceProviderContacts.serviceProviderId, providerIds))
        .orderBy(asc(serviceProviderContacts.serviceProviderId), asc(serviceProviderContacts.sortOrder));
      for (const row of rows) byProvider.get(row.serviceProviderId)?.push(row);
      return byProvider;
    },

    /** Replaces all contacts of a provider, keeping the given order; run it in the service's transaction. */
    async replaceContacts(providerId: string, contacts: ContactInput[], by: string): Promise<ServiceProviderContact[]> {
      await db.delete(serviceProviderContacts).where(eq(serviceProviderContacts.serviceProviderId, providerId));
      if (contacts.length === 0) return [];
      const rows = await db
        .insert(serviceProviderContacts)
        .values(
          contacts.map((contact, sortOrder) => ({
            serviceProviderId: providerId,
            sortOrder,
            role: contact.role,
            name: contact.name ?? null,
            phone: contact.phone ?? null,
            email: contact.email ?? null,
            createdBy: by,
          })),
        )
        .returning();
      // RETURNING promises no order.
      return rows.sort((a, b) => a.sortOrder - b.sortOrder);
    },
  };
}

export type ServiceProviderRepository = ReturnType<typeof createServiceProviderRepository>;
