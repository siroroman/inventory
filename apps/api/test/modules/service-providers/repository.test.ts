import { describe, expect, it } from 'vitest';
import { createManufacturerRepository } from '../../../src/modules/manufacturers/repository.ts';
import { createServiceProviderRepository } from '../../../src/modules/service-providers/repository.ts';
import { useTestDb } from '../../helpers/db.ts';
import { insertManufacturer, insertUser } from '../../helpers/factories.ts';

describe('service provider repository', () => {
  const t = useTestDb();
  const repo = () => createServiceProviderRepository(t().app);

  async function setup() {
    const user = await insertUser(t().app);
    const add = (name: string) => repo().insert({ name, createdBy: user.id });
    return { user, add };
  }

  it('inserts with a generated code, finds and updates with optimistic locking', async () => {
    const { user, add } = await setup();
    const p = await add('Servis Novák s.r.o.');
    expect(p).toMatchObject({ code: 'SUP-001', createdBy: user.id, updatedBy: user.id });
    const updated = await repo().update(p.id, 1, { web: 'https://novak.example.test', updatedBy: user.id });
    expect(updated).toMatchObject({ web: 'https://novak.example.test', version: 2 });
    expect(await repo().update(p.id, 1, { web: 'https://stale.example.test', updatedBy: user.id })).toBeUndefined();
    expect(await repo().findById(p.id)).toMatchObject({ version: 2 });
  });

  it('keeps an imported code', async () => {
    const { user } = await setup();
    expect(await repo().insert({ name: 'Import', code: 'SUP-900', createdBy: user.id })).toMatchObject({ code: 'SUP-900' });
  });

  it('lists active providers in Czech order and searches without diacritics', async () => {
    const { user, add } = await setup();
    for (const name of ['Čistírna Kolín', 'Chladservis', 'Elektro Dvořák']) await add(name);
    const archived = await add('Zrušený');
    await repo().setArchived(archived.id, 1, true, user.id);

    expect((await repo().list({}, { limit: 50 })).items.map((p) => p.name)).toEqual([
      'Čistírna Kolín',
      'Elektro Dvořák',
      'Chladservis',
    ]);
    expect((await repo().list({ q: 'dvorak' }, { limit: 50 })).items.map((p) => p.name)).toEqual(['Elektro Dvořák']);
    expect(await repo().count({})).toBe(3);
  });

  it('searches the code and the phone of a contact ignoring spaces, and lists the archived ones on request', async () => {
    const { user, add } = await setup();
    const alfa = await add('Alfa');
    await repo().replaceContacts(alfa.id, [{ role: 'Dispečink', phone: '+420 601 123 456' }], user.id);
    const beta = await add('Beta');
    await repo().setArchived(beta.id, 1, true, user.id);

    const names = async (filter: { q?: string; archived?: boolean }) =>
      (await repo().list(filter, { limit: 50 })).items.map((p) => p.name);
    expect(await names({ q: 'sup-001' })).toEqual(['Alfa']);
    expect(await names({ q: '601123' })).toEqual(['Alfa']);
    expect(await names({ q: '601 123' })).toEqual(['Alfa']);
    // A number pasted from a web page often has non-breaking spaces, which go the same way.
    const gama = await add('Gama');
    await repo().replaceContacts(gama.id, [{ role: 'Technik', phone: '+420\u00a0777\u00a0234\u00a0111' }], user.id);
    expect(await names({ q: '777234' })).toEqual(['Gama']);
    expect(await names({ q: 'sup-002' })).toEqual([]);
    expect(await names({ archived: true })).toEqual(['Beta']);
    expect(await names({ archived: true, q: 'sup-002' })).toEqual(['Beta']);
    expect(await repo().count({ archived: true })).toBe(1);
  });

  it('finds a provider by the name or the number of any of its contacts, once', async () => {
    const { user, add } = await setup();
    const alfa = await add('Alfa');
    await add('Beta');
    await repo().replaceContacts(
      alfa.id,
      [
        { role: 'Dispečink', phone: '+420 601 111 111' },
        { role: 'Technik', name: 'Jiří Žák', phone: '+420 602 222 222', email: 'zak@example.test' },
        { role: 'Technik', name: 'Jiří Novák', phone: '+420 602 222 333' },
      ],
      user.id,
    );

    const names = async (q: string) => (await repo().list({ q }, { limit: 50 })).items.map((p) => p.name);
    expect(await names('602 222')).toEqual(['Alfa']);
    expect(await names('zak')).toEqual(['Alfa']);
    // Two contacts match "jiri": the provider is listed once, and counted once.
    expect(await names('jiri')).toEqual(['Alfa']);
    expect(await repo().count({ q: 'jiri' })).toBe(1);
    // The role and the email are not searched.
    expect(await names('dispecink')).toEqual([]);
    expect(await names('example.test')).toEqual([]);
  });

  it('finds a provider by the name of a brand it services, once, whatever else matches', async () => {
    const { user, add } = await setup();
    const first = await add('Rational servis');
    const second = await add('Druhý');
    await add('Třetí');
    const rational = await insertManufacturer(t().app, { name: 'Rational' });
    const unox = await insertManufacturer(t().app, { name: 'Unox' });
    const manufacturers = createManufacturerRepository(t().app);
    await manufacturers.replaceProviders(rational.id, [first.id, second.id], user.id);
    await manufacturers.replaceProviders(unox.id, [second.id], user.id);

    const names = async (q: string) => (await repo().list({ q }, { limit: 50 })).items.map((p) => p.name);
    // "Rational servis" matches by its name and by its brand: listed once.
    expect(await names('rational')).toEqual(['Druhý', 'Rational servis']);
    expect(await names('uno')).toEqual(['Druhý']);
    expect(await repo().count({ q: 'rational' })).toBe(2);
  });

  it('replaces the whole list of contacts and keeps their order', async () => {
    const { user, add } = await setup();
    const alfa = await add('Alfa');
    const beta = await add('Beta');

    const first = await repo().replaceContacts(
      alfa.id,
      [
        { role: 'Technik', name: 'Jan Novák', phone: '601 111 222' },
        { role: 'Dispečink', email: 'servis@example.test' },
      ],
      user.id,
    );
    expect(first.map((c) => [c.sortOrder, c.role, c.name, c.phone, c.email])).toEqual([
      [0, 'Technik', 'Jan Novák', '601 111 222', null],
      [1, 'Dispečink', null, null, 'servis@example.test'],
    ]);
    await repo().replaceContacts(beta.id, [{ role: 'Kancelář', phone: '222 333 444' }], user.id);

    await repo().replaceContacts(alfa.id, [{ role: 'Dispečink', phone: '777 888 999' }], user.id);
    const contacts = await repo().listContacts([alfa.id, beta.id]);
    expect(contacts.get(alfa.id)?.map((c) => [c.sortOrder, c.role])).toEqual([[0, 'Dispečink']]);
    // Another provider's list is left alone.
    expect(contacts.get(beta.id)?.map((c) => c.role)).toEqual(['Kancelář']);

    expect(await repo().replaceContacts(alfa.id, [], user.id)).toEqual([]);
    expect((await repo().listContacts([alfa.id])).get(alfa.id)).toEqual([]);
  });

  it('lists the contacts of several providers at once, an empty list for one without', async () => {
    const { user, add } = await setup();
    const alfa = await add('Alfa');
    const beta = await add('Beta');
    await repo().replaceContacts(alfa.id, [{ role: 'B', phone: '1 2 3' }, { role: 'A', phone: '4 5 6' }], user.id);

    const contacts = await repo().listContacts([alfa.id, beta.id]);
    // In the order they were given, not alphabetically.
    expect(contacts.get(alfa.id)?.map((c) => c.role)).toEqual(['B', 'A']);
    expect(contacts.get(beta.id)).toEqual([]);
    expect((await repo().listContacts([])).size).toBe(0);
  });

  it('lists the brands it services with its priority for each', async () => {
    const { user, add } = await setup();
    const first = await add('První');
    const second = await add('Druhý');
    const rational = await insertManufacturer(t().app, { name: 'Rational' });
    const daikin = await insertManufacturer(t().app, { name: 'Daikin' });
    const manufacturers = createManufacturerRepository(t().app);
    await manufacturers.replaceProviders(rational.id, [first.id, second.id], user.id);
    await manufacturers.replaceProviders(daikin.id, [second.id], user.id);

    expect(await repo().listManufacturers(second.id)).toEqual([
      { id: daikin.id, name: 'Daikin', archivedAt: null, priority: 1 },
      { id: rational.id, name: 'Rational', archivedAt: null, priority: 2 },
    ]);
  });

  it('lists the brands of several providers at once, an empty list for one without', async () => {
    const { user, add } = await setup();
    const first = await add('První');
    const second = await add('Druhý');
    const third = await add('Třetí');
    const rational = await insertManufacturer(t().app, { name: 'Rational' });
    const daikin = await insertManufacturer(t().app, { name: 'Daikin' });
    const manufacturers = createManufacturerRepository(t().app);
    await manufacturers.replaceProviders(rational.id, [first.id, second.id], user.id);
    await manufacturers.replaceProviders(daikin.id, [second.id], user.id);

    const brands = await repo().listManufacturersOf([first.id, second.id, third.id]);
    expect(brands.get(first.id)).toEqual([{ id: rational.id, name: 'Rational', archivedAt: null, priority: 1 }]);
    expect(brands.get(second.id)).toEqual([
      { id: daikin.id, name: 'Daikin', archivedAt: null, priority: 1 },
      { id: rational.id, name: 'Rational', archivedAt: null, priority: 2 },
    ]);
    expect(brands.get(third.id)).toEqual([]);
    expect((await repo().listManufacturersOf([])).size).toBe(0);
  });
});
