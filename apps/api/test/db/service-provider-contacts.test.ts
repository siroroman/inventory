import { randomUUID } from 'node:crypto';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import { afterEach, describe, expect, it } from 'vitest';
import { migrationsFolder } from '../../src/db/migrate.ts';
import { serviceProviderContacts } from '../../src/db/schema/index.ts';
import { createDatabase, dropDatabase, urlFor, useTestDb } from '../helpers/db.ts';
import { insertProvider, insertProviderContact } from '../helpers/factories.ts';
import { expectPgError, PG } from '../helpers/pg-error.ts';

describe('service_provider_contacts', () => {
  const t = useTestDb();

  it('keep several contacts of a provider in their order', async () => {
    const provider = await insertProvider(t().app);
    await insertProviderContact(t().app, provider.id, { sortOrder: 1, role: 'Technik', phone: '+420 495 111 222' });
    await insertProviderContact(t().app, provider.id, {
      sortOrder: 0,
      role: 'Dispečink',
      name: 'Jan Novák',
      phone: null,
      email: 'novak@example.cz',
    });
    const rows = await t()
      .app.select()
      .from(serviceProviderContacts)
      .where(eq(serviceProviderContacts.serviceProviderId, provider.id))
      .orderBy(serviceProviderContacts.sortOrder);
    expect(rows.map((row) => row.role)).toEqual(['Dispečink', 'Technik']);
  });

  it('reject two contacts at the same place of one list', async () => {
    const provider = await insertProvider(t().app);
    await insertProviderContact(t().app, provider.id, { sortOrder: 0 });
    await expectPgError(insertProviderContact(t().app, provider.id, { sortOrder: 0, role: 'Technik' }), {
      code: PG.uniqueViolation,
      constraint: 'service_provider_contacts_provider_id_sort_order_key',
    });
  });

  it('let two providers use the same place', async () => {
    const [first, second] = [await insertProvider(t().app), await insertProvider(t().app)];
    await insertProviderContact(t().app, first.id, { sortOrder: 0 });
    await expect(insertProviderContact(t().app, second.id, { sortOrder: 0 })).resolves.toBeDefined();
  });

  it('reject a blank role', async () => {
    const provider = await insertProvider(t().app);
    await expectPgError(insertProviderContact(t().app, provider.id, { role: '  ' }), {
      code: PG.checkViolation,
      constraint: 'service_provider_contacts_role_not_blank',
    });
  });

  it.each([
    ['neither', { phone: null, email: null }],
    ['only blanks', { phone: ' ', email: '' }],
  ])('reject a contact with no phone and no email (%s)', async (_, contact) => {
    const provider = await insertProvider(t().app);
    await expectPgError(insertProviderContact(t().app, provider.id, contact), {
      code: PG.checkViolation,
      constraint: 'service_provider_contacts_phone_or_email',
    });
  });

  it('reject an unknown provider', async () => {
    await expectPgError(insertProviderContact(t().app, randomUUID()), {
      code: PG.foreignKeyViolation,
      constraint: 'service_provider_contacts_provider_id_fk',
    });
  });

  it('keep a provider that has contacts from being deleted', async () => {
    const provider = await insertProvider(t().app);
    await insertProviderContact(t().app, provider.id);
    // The runtime role may not delete providers at all; the owner is stopped by the foreign key.
    await expectPgError(t().owner.execute(sql`DELETE FROM service_providers WHERE id = ${provider.id}`), {
      code: PG.foreignKeyViolation,
      constraint: 'service_provider_contacts_provider_id_fk',
    });
  });

  it('are deleted by the runtime role, which replaces the whole list on a save', async () => {
    const provider = await insertProvider(t().app);
    await insertProviderContact(t().app, provider.id);
    await t().app.delete(serviceProviderContacts).where(eq(serviceProviderContacts.serviceProviderId, provider.id));
    expect(await t().app.select().from(serviceProviderContacts)).toEqual([]);
  });
});

// The move of the old columns into the list (migrations 0040 and 0041) runs on real data, so it is
// tested on a database that stops right before it.
describe('moving the single contact of a provider into the list of contacts', () => {
  const FIRST_MIGRATION_AFTER_TABLE = 40;
  let scratch: string | undefined;
  let folder: string | undefined;
  afterEach(async () => {
    if (scratch) await dropDatabase(scratch);
    if (folder) await rm(folder, { recursive: true, force: true });
    scratch = undefined;
    folder = undefined;
  });

  /** A copy of the migrations folder whose journal ends before `idx`, so the rest can be applied later. */
  async function folderBefore(idx: number) {
    folder = await mkdtemp(join(tmpdir(), 'migrations-'));
    await cp(migrationsFolder, folder, { recursive: true });
    const journalFile = join(folder, 'meta/_journal.json');
    const journal = JSON.parse(await readFile(journalFile, 'utf8'));
    journal.entries = journal.entries.filter((entry: { idx: number }) => entry.idx < idx);
    await writeFile(journalFile, JSON.stringify(journal));
    return folder;
  }

  it('creates a contact from the person, phone and email, and keeps a lone name in the note', async () => {
    scratch = await createDatabase({ template: false });
    const pool = new pg.Pool({ connectionString: urlFor(scratch, 'owner'), max: 1 });
    try {
      const db = drizzle({ client: pool });
      await migrate(db, { migrationsFolder: await folderBefore(FIRST_MIGRATION_AFTER_TABLE) });

      const insert = async (name: string, columns: { person?: string; phone?: string; email?: string; note?: string }) => {
        await pool.query(
          'INSERT INTO service_providers (name, contact_person, phone, email, note) VALUES ($1, $2, $3, $4, $5)',
          [name, columns.person ?? null, columns.phone ?? null, columns.email ?? null, columns.note ?? null],
        );
      };
      await insert('Všechno', { person: ' Jan Novák ', phone: '+420 601 111 222', email: 'servis@example.cz', note: 'Do 16:00' });
      await insert('Jen telefon', { phone: '495 111 222' });
      await insert('Jen e-mail', { email: 'servis@example.cz' });
      await insert('Jen jméno', { person: 'Eva Svobodová' });
      await insert('Jméno a poznámka', { person: 'Pavel Kučera', note: 'Pouze Morava.' });
      await insert('Prázdné', { person: '  ', phone: ' ', email: '' });

      await migrate(db, { migrationsFolder });

      const providers = await pool.query(
        `SELECT p.name, p.note, c.sort_order, c.role, c.name AS contact_name, c.phone, c.email
         FROM service_providers p LEFT JOIN service_provider_contacts c ON c.service_provider_id = p.id
         ORDER BY p.name COLLATE "C"`,
      );
      const byName = new Map(providers.rows.map((row) => [row.name, row]));

      expect(byName.get('Všechno')).toMatchObject({
        sort_order: 0,
        role: 'Kontaktní osoba',
        contact_name: 'Jan Novák',
        phone: '+420 601 111 222',
        email: 'servis@example.cz',
        note: 'Do 16:00',
      });
      expect(byName.get('Jen telefon')).toMatchObject({ role: 'Kontakt', contact_name: null, phone: '495 111 222', email: null });
      expect(byName.get('Jen e-mail')).toMatchObject({ role: 'Kontakt', contact_name: null, phone: null, email: 'servis@example.cz' });
      // A contact needs a phone or an email: the name goes to the note instead of getting lost.
      expect(byName.get('Jen jméno')).toMatchObject({ role: null, note: 'Kontaktní osoba: Eva Svobodová' });
      expect(byName.get('Jméno a poznámka')).toMatchObject({
        role: null,
        note: 'Pouze Morava.\nKontaktní osoba: Pavel Kučera',
      });
      expect(byName.get('Prázdné')).toMatchObject({ role: null, note: null });
      expect(providers.rows.filter((row) => row.role !== null)).toHaveLength(3);

      // The old columns are gone.
      const columns = await pool.query(
        `SELECT column_name FROM information_schema.columns WHERE table_name = 'service_providers' AND column_name IN ('contact_person', 'phone', 'email')`,
      );
      expect(columns.rows).toEqual([]);
    } finally {
      await pool.end();
    }
  });
});
