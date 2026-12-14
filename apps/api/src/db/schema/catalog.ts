import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  index,
  integer,
  pgSequence,
  pgTable,
  primaryKey,
  smallint,
  text,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { auditColumns, createdColumns, id } from './common.ts';

export const manufacturers = pgTable(
  'manufacturers',
  {
    id: id(),
    name: text().notNull(),
    note: text(),
    ...auditColumns(),
  },
  (t) => [
    uniqueIndex('manufacturers_name_lower_key').on(sql`lower(${t.name})`),
    check('manufacturers_name_not_blank', sql`btrim(${t.name}) <> ''`),
  ],
);

export const serviceProviderCodeSeq = pgSequence('service_provider_code_seq');

export const serviceProviders = pgTable(
  'service_providers',
  {
    id: id(),
    code: text()
      .notNull()
      .default(sql`format_code('SUP', nextval('service_provider_code_seq'), 3)`),
    name: text().notNull(),
    // Who to reach is in `service_provider_contacts`; `web` is the company's own site.
    web: text(),
    note: text(),
    ...auditColumns(),
  },
  (t) => [
    unique('service_providers_code_key').on(t.code),
    check('service_providers_name_not_blank', sql`btrim(${t.name}) <> ''`),
  ],
);

/**
 * People and numbers to reach for a service provider (the dispatcher, the technician, the office).
 * The form saves the whole list at once, so rows are replaced, never edited; `sort_order` keeps the
 * order entered. The same shape as `location_contacts`.
 */
export const serviceProviderContacts = pgTable(
  'service_provider_contacts',
  {
    id: id(),
    serviceProviderId: uuid().notNull(),
    sortOrder: integer().notNull(),
    role: text().notNull(),
    name: text(),
    phone: text(),
    email: text(),
    ...createdColumns(),
  },
  (t) => [
    // Named explicitly: the generated name exceeds Postgres' 63-character identifier limit.
    foreignKey({
      name: 'service_provider_contacts_provider_id_fk',
      columns: [t.serviceProviderId],
      foreignColumns: [serviceProviders.id],
    }).onDelete('restrict'),
    // Also the index on the foreign key: service_provider_id leads.
    unique('service_provider_contacts_provider_id_sort_order_key').on(t.serviceProviderId, t.sortOrder),
    check('service_provider_contacts_role_not_blank', sql`btrim(${t.role}) <> ''`),
    // A contact nobody can call or write to is no contact.
    check(
      'service_provider_contacts_phone_or_email',
      sql`coalesce(btrim(${t.phone}), '') <> '' OR coalesce(btrim(${t.email}), '') <> ''`,
    ),
  ],
);

// UNIQUE (manufacturer_id, priority) is DEFERRABLE and lives in a custom migration (0002_db_rules).
export const manufacturerServiceProviders = pgTable(
  'manufacturer_service_providers',
  {
    manufacturerId: uuid().notNull(),
    serviceProviderId: uuid().notNull(),
    priority: smallint().notNull(),
    ...createdColumns(),
  },
  (t) => [
    primaryKey({
      name: 'manufacturer_service_providers_pkey',
      columns: [t.manufacturerId, t.serviceProviderId],
    }),
    // Named explicitly: generated names exceed Postgres' 63-character identifier limit.
    foreignKey({
      name: 'msp_manufacturer_id_fk',
      columns: [t.manufacturerId],
      foreignColumns: [manufacturers.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'msp_service_provider_id_fk',
      columns: [t.serviceProviderId],
      foreignColumns: [serviceProviders.id],
    }).onDelete('restrict'),
    index('manufacturer_service_providers_service_provider_id_idx').on(t.serviceProviderId),
    check('manufacturer_service_providers_priority_positive', sql`${t.priority} >= 1`),
  ],
);
