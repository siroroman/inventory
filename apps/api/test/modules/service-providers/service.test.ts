import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { Actor, Role } from '../../../src/auth/roles.ts';
import { DomainError, type ErrorCode } from '../../../src/errors.ts';
import { createManufacturerService } from '../../../src/modules/manufacturers/service.ts';
import { createServiceProviderService } from '../../../src/modules/service-providers/service.ts';
import { createFakeCatalogStore } from '../../fakes/catalog.ts';

const actor = (role: Role): Actor => ({ id: `user-${role}`, role });
const reader = actor('read');
const writer = actor('write');
const admin = actor('admin');

async function expectCode(action: Promise<unknown>, code: ErrorCode) {
  await expect(action).rejects.toThrow(DomainError);
  await expect(action).rejects.toMatchObject({ code });
}

/** Saves the brands on top of the provider's current version, as a form that just loaded would. */
async function setBrands(service: ReturnType<typeof createServiceProviderService>, id: string, ids: string[]) {
  return service.setManufacturers(writer, id, (await service.get(writer, id)).version, ids);
}

function setup() {
  const store = createFakeCatalogStore();
  const service = createServiceProviderService(store);
  const manufacturers = createManufacturerService(store);
  return { store, service, manufacturers };
}

describe('service provider service', () => {
  describe('roles', () => {
    it('lets readers view but not change anything', async () => {
      const { store, service } = setup();
      const provider = await store.addProvider('Servis Novák');
      const rational = await store.addManufacturer('Rational');
      const auditBefore = store.state.audit.length;

      await expect(service.get(reader, provider.id)).resolves.toMatchObject({ name: 'Servis Novák', manufacturers: [] });
      await expect(service.list(reader, {}, { limit: 50 })).resolves.toMatchObject({ total: 1 });
      await expectCode(service.create(reader, { name: 'X' }), 'forbidden');
      await expectCode(service.update(reader, provider.id, { version: 1, name: 'X' }), 'forbidden');
      await expectCode(service.setManufacturers(reader, provider.id, 1, [rational.id]), 'forbidden');
      await expectCode(service.archive(reader, provider.id, 1), 'forbidden');
      await expectCode(service.restore(reader, provider.id, 1), 'forbidden');

      expect(store.state.providers).toHaveLength(1);
      expect(store.state.links).toEqual([]);
      expect(store.state.audit).toHaveLength(auditBefore);
    });

    it('lets writers and admins change providers', async () => {
      const { service } = setup();
      await expect(service.create(writer, { name: 'A' })).resolves.toBeDefined();
      await expect(service.create(admin, { name: 'B' })).resolves.toBeDefined();
    });
  });

  describe('create and update', () => {
    it('creates a provider with a code and audits every set field', async () => {
      const { store, service } = setup();
      const row = await service.create(writer, {
        name: 'Servis Novák',
        web: 'https://novak.example.test',
        contacts: [{ role: 'Dispečink', phone: '+420 777 123 456' }, { role: 'Technik', name: 'Jan Novák', email: 'jan@example.test' }],
      });
      expect(row).toMatchObject({ code: 'SUP-001', createdBy: writer.id, note: null });
      expect(row.contacts.map((c) => [c.sortOrder, c.role, c.name, c.phone, c.email])).toEqual([
        [0, 'Dispečink', null, '+420 777 123 456', null],
        [1, 'Technik', 'Jan Novák', null, 'jan@example.test'],
      ]);
      expect(store.state.audit).toEqual([
        expect.objectContaining({
          userId: writer.id,
          entityType: 'service_provider',
          entityId: row.id,
          action: 'create',
          changes: {
            code: { from: null, to: 'SUP-001' },
            name: { from: null, to: 'Servis Novák' },
            web: { from: null, to: 'https://novak.example.test' },
            contacts: { from: [], to: ['Dispečink · +420 777 123 456', 'Technik · Jan Novák · jan@example.test'] },
          },
        }),
      ]);
    });

    it('creates and updates the brands together with the provider, in one audit entry', async () => {
      const { store, service, manufacturers } = setup();
      const other = await store.addProvider('Jiný servis');
      const rational = await store.addManufacturer('Rational');
      const unox = await store.addManufacturer('Unox');
      await manufacturers.setProviders(writer, rational.id, [other.id]);

      const row = await service.create(writer, { name: 'Servis Novák', manufacturerIds: [rational.id] });
      expect(row.manufacturers.map((b) => [b.name, b.priority])).toEqual([['Rational', 2]]);
      expect(store.state.audit.filter((e) => e.entityType === 'service_provider')[0]!.changes).toMatchObject({
        name: { from: null, to: 'Servis Novák' },
        manufacturers: { from: [], to: [rational.id] },
      });

      const updated = await service.update(writer, row.id, { version: 1, web: 'https://novak.example.test', manufacturerIds: [unox.id] });
      expect(updated).toMatchObject({ web: 'https://novak.example.test', version: 2 });
      expect(updated.manufacturers.map((b) => b.name)).toEqual(['Unox']);
      expect((await manufacturers.get(reader, rational.id)).providers.map((p) => p.id)).toEqual([other.id]);
      expect(store.state.audit.at(-1)).toMatchObject({
        entityType: 'service_provider',
        changes: { web: { from: null, to: 'https://novak.example.test' }, manufacturers: { from: [rational.id], to: [unox.id] } },
      });
    });

    it('does not write when only the brands are sent and they are the same', async () => {
      const { store, service } = setup();
      const rational = await store.addManufacturer('Rational');
      const row = await service.create(writer, { name: 'Servis Novák', manufacturerIds: [rational.id] });
      const auditBefore = store.state.audit.length;

      await expect(service.update(writer, row.id, { version: 1, manufacturerIds: [rational.id] })).resolves.toMatchObject({ version: 1 });
      expect(store.state.audit).toHaveLength(auditBefore);
    });

    it('rolls the fields back when a brand is refused', async () => {
      const { store, service } = setup();
      const row = await service.create(writer, { name: 'Servis Novák' });
      const auditBefore = store.state.audit.length;

      await expectCode(service.update(writer, row.id, { version: 1, name: 'Nový', manufacturerIds: [randomUUID()] }), 'manufacturer_not_found');
      await expectCode(service.create(writer, { name: 'Další', manufacturerIds: [randomUUID()] }), 'manufacturer_not_found');
      expect(store.state.providers.map((p) => p.name)).toEqual(['Servis Novák']);
      expect(store.state.audit).toHaveLength(auditBefore);
    });

    it('changes only the sent fields, can clear a field, and audits the difference', async () => {
      const { store, service } = setup();
      const row = await service.create(writer, { name: 'Servis Novák', web: 'https://novak.example.test', note: 'Jen Morava' });
      const updated = await service.update(writer, row.id, { version: 1, web: null, note: 'Celá ČR' });
      expect(updated).toMatchObject({ name: 'Servis Novák', web: null, note: 'Celá ČR', version: 2 });
      expect(store.state.audit.at(-1)).toMatchObject({
        action: 'update',
        changes: { web: { from: 'https://novak.example.test', to: null }, note: { from: 'Jen Morava', to: 'Celá ČR' } },
      });
    });

    describe('contacts', () => {
      const dispatch = { role: 'Dispečink', phone: '+420 777 123 456' };
      const technician = { role: 'Technik', name: 'Jan Novák', email: 'jan@example.test' };

      it('replaces the whole list in the order sent and audits it as labels', async () => {
        const { store, service } = setup();
        const row = await service.create(writer, { name: 'Servis Novák', contacts: [dispatch, technician] });

        const updated = await service.update(writer, row.id, { version: 1, contacts: [technician] });
        expect(updated).toMatchObject({ version: 2 });
        expect(updated.contacts.map((c) => c.role)).toEqual(['Technik']);
        expect((await service.get(reader, row.id)).contacts.map((c) => [c.sortOrder, c.role])).toEqual([[0, 'Technik']]);
        expect(store.state.audit.at(-1)).toMatchObject({
          action: 'update',
          changes: {
            contacts: {
              from: ['Dispečink · +420 777 123 456', 'Technik · Jan Novák · jan@example.test'],
              to: ['Technik · Jan Novák · jan@example.test'],
            },
          },
        });
      });

      it('clears the list with an empty one, and counts a new order as a change', async () => {
        const { service } = setup();
        const row = await service.create(writer, { name: 'Servis Novák', contacts: [dispatch, technician] });

        const reordered = await service.update(writer, row.id, { version: 1, contacts: [technician, dispatch] });
        expect(reordered).toMatchObject({ version: 2 });
        expect(reordered.contacts.map((c) => c.role)).toEqual(['Technik', 'Dispečink']);

        const cleared = await service.update(writer, row.id, { version: 2, contacts: [] });
        expect(cleared).toMatchObject({ version: 3, contacts: [] });
      });

      it('does not write when only the contacts are sent and they are the same', async () => {
        const { store, service } = setup();
        const row = await service.create(writer, { name: 'Servis Novák', contacts: [dispatch, technician] });
        const auditBefore = store.state.audit.length;

        // A missing name, phone or email is the same as null.
        const same = [{ ...dispatch, name: null, email: null }, { ...technician, phone: null }];
        await expect(service.update(writer, row.id, { version: 1, contacts: same })).resolves.toMatchObject({ version: 1 });
        expect(store.state.audit).toHaveLength(auditBefore);
      });

      it('moves the version once when fields, contacts and brands change together', async () => {
        const { store, service } = setup();
        const rational = await store.addManufacturer('Rational');
        const row = await service.create(writer, { name: 'Servis Novák' });

        const updated = await service.update(writer, row.id, {
          version: 1,
          name: 'Nový název',
          contacts: [dispatch],
          manufacturerIds: [rational.id],
        });
        expect(updated).toMatchObject({ name: 'Nový název', version: 2 });
        expect(store.state.audit.filter((e) => e.entityType === 'service_provider')).toHaveLength(2);
        expect(store.state.audit.at(-1)).toMatchObject({
          changes: {
            name: { from: 'Servis Novák', to: 'Nový název' },
            contacts: { from: [], to: ['Dispečink · +420 777 123 456'] },
            manufacturers: { from: [], to: [rational.id] },
          },
        });
      });

      it('rolls the contacts back when a brand is refused', async () => {
        const { store, service } = setup();
        const row = await service.create(writer, { name: 'Servis Novák', contacts: [dispatch] });

        await expectCode(
          service.update(writer, row.id, { version: 1, contacts: [technician], manufacturerIds: [randomUUID()] }),
          'manufacturer_not_found',
        );
        expect(store.state.contacts.map((c) => c.role)).toEqual(['Dispečink']);
      });

      it('lists the contacts of every provider on a page, and refuses readers and archived providers', async () => {
        const { store, service } = setup();
        const first = await service.create(writer, { name: 'Alfa', contacts: [dispatch] });
        await service.create(writer, { name: 'Beta' });

        const page = await service.list(reader, {}, { limit: 50 });
        expect(page.items.map((p) => [p.name, p.contacts.map((c) => c.role)])).toEqual([['Alfa', ['Dispečink']], ['Beta', []]]);
        await expectCode(service.update(reader, first.id, { version: 1, contacts: [] }), 'forbidden');

        await service.archive(writer, first.id, 1);
        await expectCode(service.update(writer, first.id, { version: 2, contacts: [] }), 'archived');
        expect(store.state.contacts).toHaveLength(1);
      });

      it('finds a provider by the phone or the name of a contact', async () => {
        const { service } = setup();
        await service.create(writer, { name: 'Alfa', contacts: [dispatch, { ...technician, phone: '602 333 444' }] });
        await service.create(writer, { name: 'Beta' });

        const names = async (q: string) => (await service.list(reader, { q }, { limit: 50 })).items.map((p) => p.name);
        expect(await names('777123')).toEqual(['Alfa']);
        expect(await names('novak')).toEqual(['Alfa']);
        expect(await names('602 333')).toEqual(['Alfa']);
        expect(await names('nikdo')).toEqual([]);
      });
    });

    it('reports a stale version as a conflict and writes nothing', async () => {
      const { store, service } = setup();
      const row = await service.create(writer, { name: 'Servis Novák' });
      await service.update(writer, row.id, { version: 1, name: 'První' });
      const auditBefore = store.state.audit.length;
      await expectCode(service.update(writer, row.id, { version: 1, name: 'Druhý' }), 'conflict');
      expect(store.state.providers[0]!.name).toBe('První');
      expect(store.state.audit).toHaveLength(auditBefore);
    });

    it('reports an unknown provider as not found and does not edit an archived one', async () => {
      const { service } = setup();
      await expectCode(service.update(writer, randomUUID(), { version: 1, name: 'X' }), 'not_found');
      await expectCode(service.get(reader, randomUUID()), 'not_found');
      const row = await service.create(writer, { name: 'Servis Novák' });
      await service.archive(writer, row.id, 1);
      await expectCode(service.update(writer, row.id, { version: 2, name: 'X' }), 'archived');
    });
  });

  describe('list', () => {
    it('carries the brands each provider services and an empty list for one without', async () => {
      const { store, service } = setup();
      const novak = await service.create(writer, { name: 'Servis Novák' });
      await service.create(writer, { name: 'Zeta servis' });
      const rational = await store.addManufacturer('Rational');
      const unox = await store.addManufacturer('Unox');
      await setBrands(service, novak.id, [rational.id, unox.id]);

      const { items } = await service.list(reader, {}, { limit: 50 });

      expect(items.map((p) => [p.name, p.manufacturers.map((b) => [b.name, b.priority])])).toEqual([
        [
          'Servis Novák',
          [
            ['Rational', 1],
            ['Unox', 1],
          ],
        ],
        ['Zeta servis', []],
      ]);
    });
  });

  describe('archive and restore', () => {
    it('archives and restores with audit entries and hides archived rows from the list', async () => {
      const { store, service } = setup();
      const row = await service.create(writer, { name: 'Servis Novák' });
      await service.archive(writer, row.id, 1);
      expect(await service.list(reader, {}, { limit: 50 })).toMatchObject({ total: 0, items: [] });
      expect(await service.list(reader, { archived: true }, { limit: 50 })).toMatchObject({ total: 1 });
      expect(await service.get(reader, row.id)).toMatchObject({ name: 'Servis Novák' });
      await service.restore(writer, row.id, 2);
      expect(await service.list(reader, {}, { limit: 50 })).toMatchObject({ total: 1 });
      expect(store.state.audit.map((e) => e.action)).toEqual(['create', 'archive', 'restore']);
    });

    it('rejects archiving twice, restoring an active row and stale versions', async () => {
      const { service } = setup();
      const row = await service.create(writer, { name: 'Servis Novák' });
      await expectCode(service.restore(writer, row.id, 1), 'not_archived');
      await expectCode(service.archive(writer, row.id, 7), 'conflict');
      await service.archive(writer, row.id, 1);
      await expectCode(service.archive(writer, row.id, 2), 'archived');
    });
  });

  describe('setManufacturers', () => {
    async function withBrands() {
      const { store, service, manufacturers } = setup();
      const novak = await service.create(writer, { name: 'Servis Novák' });
      const other = await store.addProvider('Jiný servis');
      const rational = await store.addManufacturer('Rational');
      const unox = await store.addManufacturer('Unox');
      return { store, service, manufacturers, novak, other, rational, unox };
    }

    it('ranks the provider last for a new brand', async () => {
      const { service, manufacturers, novak, other, rational, unox } = await withBrands();
      await manufacturers.setProviders(writer, rational.id, [other.id]);

      const { manufacturers: brands } = await setBrands(service, novak.id, [rational.id, unox.id]);

      expect(brands.map((b) => [b.name, b.priority])).toEqual([
        ['Rational', 2],
        ['Unox', 1],
      ]);
      expect((await manufacturers.get(reader, rational.id)).providers.map((p) => p.id)).toEqual([other.id, novak.id]);
    });

    it('closes the gap in the order of a dropped brand and keeps the other brands', async () => {
      const { service, manufacturers, novak, other, rational, unox } = await withBrands();
      await manufacturers.setProviders(writer, rational.id, [other.id, novak.id]);
      await manufacturers.setProviders(writer, unox.id, [novak.id, other.id]);

      const { manufacturers: brands } = await setBrands(service, novak.id, [unox.id]);

      expect(brands.map((b) => b.name)).toEqual(['Unox']);
      expect((await manufacturers.get(reader, rational.id)).providers.map((p) => [p.id, p.priority])).toEqual([[other.id, 1]]);
      expect((await manufacturers.get(reader, unox.id)).providers.map((p) => [p.id, p.priority])).toEqual([
        [novak.id, 1],
        [other.id, 2],
      ]);
    });

    it('audits the provider and every manufacturer whose order changed', async () => {
      const { store, service, novak, rational, unox } = await withBrands();
      await setBrands(service, novak.id, [rational.id]);
      const before = store.state.audit.length;

      await setBrands(service, novak.id, [unox.id]);

      const entries = store.state.audit.slice(before);
      expect(entries).toHaveLength(3);
      expect(entries).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            entityType: 'manufacturer',
            entityId: unox.id,
            changes: { providers: { from: [], to: [novak.id] } },
          }),
          expect.objectContaining({
            entityType: 'manufacturer',
            entityId: rational.id,
            changes: { providers: { from: [novak.id], to: [] } },
          }),
          expect.objectContaining({
            entityType: 'service_provider',
            entityId: novak.id,
            changes: { manufacturers: { from: [rational.id], to: [unox.id] } },
          }),
        ]),
      );
    });

    it('writes nothing when the brands are unchanged', async () => {
      const { store, service, novak, rational } = await withBrands();
      await setBrands(service, novak.id, [rational.id]);
      const before = store.state.audit.length;
      await setBrands(service, novak.id, [rational.id]);
      expect(store.state.audit).toHaveLength(before);
    });

    it('rejects a repeated brand, an unknown brand and an archived brand, leaving the links as they were', async () => {
      const { store, service, manufacturers, novak, rational, unox } = await withBrands();
      await setBrands(service, novak.id, [rational.id]);
      const auditBefore = store.state.audit.length;

      await expectCode(setBrands(service, novak.id, [unox.id, unox.id]), 'duplicate_manufacturer');
      await expectCode(setBrands(service, novak.id, [unox.id, randomUUID()]), 'manufacturer_not_found');
      await manufacturers.archive(writer, unox.id, 1);
      const archivedBefore = store.state.audit.length;
      await expectCode(setBrands(service, novak.id, [unox.id]), 'manufacturer_archived');

      expect(store.state.links).toEqual([{ manufacturerId: rational.id, providerId: novak.id, priority: 1 }]);
      expect(store.state.audit).toHaveLength(archivedBefore);
      expect(archivedBefore).toBe(auditBefore + 1);
    });

    it('lets a provider leave an archived brand', async () => {
      const { service, manufacturers, novak, rational } = await withBrands();
      await setBrands(service, novak.id, [rational.id]);
      await manufacturers.archive(writer, rational.id, 1);
      expect((await setBrands(service, novak.id, [])).manufacturers).toEqual([]);
    });

    it('bumps the provider version only when the brands change', async () => {
      const { service, novak, rational, unox } = await withBrands();
      expect(await setBrands(service, novak.id, [rational.id])).toMatchObject({ version: 2 });
      expect(await setBrands(service, novak.id, [rational.id])).toMatchObject({ version: 2 });
      expect(await setBrands(service, novak.id, [unox.id])).toMatchObject({ version: 3 });
    });

    it('rejects a stale version without changing anything', async () => {
      const { store, service, manufacturers, novak, rational, unox } = await withBrands();
      await service.setManufacturers(writer, novak.id, 1, [rational.id]);
      const auditBefore = store.state.audit.length;

      await expectCode(service.setManufacturers(writer, novak.id, 1, [unox.id]), 'conflict');
      await expectCode(service.setManufacturers(writer, novak.id, 1, [rational.id]), 'conflict');

      expect((await service.get(reader, novak.id)).manufacturers.map((b) => b.id)).toEqual([rational.id]);
      expect((await manufacturers.get(reader, unox.id)).providers).toEqual([]);
      expect(store.state.audit).toHaveLength(auditBefore);
    });

    it('conflicts with an edit made after the form was loaded', async () => {
      const { service, novak, rational } = await withBrands();
      await service.update(writer, novak.id, { version: 1, web: 'https://novak.example.test' });
      await expectCode(service.setManufacturers(writer, novak.id, 1, [rational.id]), 'conflict');
    });

    it('rejects an unknown or archived provider', async () => {
      const { service, novak, rational } = await withBrands();
      await expectCode(service.setManufacturers(writer, randomUUID(), 1, [rational.id]), 'not_found');
      await service.archive(writer, novak.id, 1);
      await expectCode(setBrands(service, novak.id, [rational.id]), 'archived');
    });
  });
});
