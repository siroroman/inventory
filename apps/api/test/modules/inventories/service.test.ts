import { describe, expect, it } from 'vitest';
import type { Actor, Role } from '../../../src/auth/roles.ts';
import { DomainError } from '../../../src/errors.ts';
import { createInventoryService } from '../../../src/modules/inventories/service.ts';
import { createFakeInventoryStore } from '../../fakes/inventories.ts';
import { expectCode } from '../../helpers/service-errors.ts';

const MINUTE = 60_000;

async function setup() {
  const store = createFakeInventoryStore();
  let time = new Date('2026-10-03T07:15:00.000Z');
  const clock = {
    now: () => new Date(time),
    advance: (ms: number) => {
      time = new Date(time.getTime() + ms);
    },
  };
  const service = createInventoryService({ repos: store.repos, transact: store.transact, now: clock.now });
  const users = { read: store.addUser('Petra Čtenářová'), write: store.addUser('Roman Siro'), other: store.addUser('Jan Novák') };
  const actor = (role: Role, user = users.write): Actor => ({ id: user.id, role });
  const praha = await store.itemStore.addLocation('Centrála Praha');
  return { store, service, clock, users, actor, praha };
}

describe('inventory service', () => {
  describe('roles', () => {
    it('lets readers view runs but not start, preview or cancel them', async () => {
      const { store, service, users, actor, praha } = await setup();
      const run = await service.start(actor('write'), { locationId: praha.id });
      const reader = actor('read', users.read);
      const auditBefore = store.state.audit.length;

      await expect(service.get(reader, run.id)).resolves.toMatchObject({ id: run.id });
      await expect(service.list(reader, { state: 'open' }, { limit: 20 })).resolves.toMatchObject({ total: 1 });
      await expectCode(service.preview(reader, praha.id), 'forbidden');
      await expectCode(service.start(reader, { locationId: praha.id }), 'forbidden');
      await expectCode(service.cancel(reader, run.id, run.version), 'forbidden');

      expect(store.state.audit).toHaveLength(auditBefore);
      expect(store.state.inventories[0]!.status).toBe('in_progress');
    });

    it('lets readers see the rows of a run but not tick or untick them', async () => {
      const { store, service, users, actor, praha } = await setup();
      const item = await store.addItem(praha.id);
      const run = await service.start(actor('write'), { locationId: praha.id });
      store.check(run.id, item.id, users.write.id);
      const reader = actor('read', users.read);
      const auditBefore = store.state.audit.length;

      await expect(service.listItems(reader, run.id)).resolves.toHaveLength(1);
      await expectCode(service.check(reader, run.id, item.id), 'forbidden');
      await expectCode(service.uncheck(reader, run.id, item.id), 'forbidden');
      await expectCode(service.markMissing(reader, run.id, item.id), 'forbidden');
      await expectCode(service.unmarkMissing(reader, run.id, item.id), 'forbidden');
      await expectCode(service.setNote(reader, run.id, item.id, 'Chybí kus'), 'forbidden');
      await expectCode(service.scan(reader, run.id, { code: item.code }), 'forbidden');

      expect(store.state.audit).toHaveLength(auditBefore);
      expect(store.state.rows[0]!.checkedBy).toBe(users.write.id);
    });

    it('lets writers and admins start and cancel runs', async () => {
      const { store, service, actor, praha, users } = await setup();
      const brno = await store.itemStore.addLocation('Centrála Brno');
      const first = await service.start(actor('write'), { locationId: praha.id });
      const second = await service.start(actor('admin', users.other), { locationId: brno.id });
      await expect(service.cancel(actor('admin', users.other), first.id, first.version)).resolves.toMatchObject({
        status: 'cancelled',
      });
      await expect(service.cancel(actor('write'), second.id, second.version)).resolves.toMatchObject({
        status: 'cancelled',
      });
    });
  });

  describe('start', () => {
    it('takes the list of active items in the root and its active sub-locations', async () => {
      const { store, service, actor, praha } = await setup();
      const { addLocation } = store.itemStore;
      const patro = await addLocation('Patro', praha.id);
      const zasedacka = await addLocation('Zasedačka', patro.id);
      const archivedRoom = await addLocation('Stará dílna', praha.id);
      const elsewhere = await addLocation('Centrála Brno');
      const inRoot = await store.addItem(praha.id, 'Tiskárna');
      const inRoom = await store.addItem(zasedacka.id, 'Projektor');
      const archivedItem = await store.addItem(patro.id, 'Vyřazený stůl');
      const inArchivedRoom = await store.addItem(archivedRoom.id, 'Soustruh');
      await store.addItem(null, 'Bez lokality');
      await store.addItem(elsewhere.id, 'V Brně');
      store.itemStore.state.items.find((i) => i.id === archivedItem.id)!.archivedAt = new Date();
      store.itemStore.locationStore.state.locations.find((l) => l.id === archivedRoom.id)!.archivedAt = new Date();

      const run = await service.start(actor('write'), { locationId: praha.id });

      expect(store.state.rows.map((r) => r.itemId).sort()).toEqual([inRoot.id, inRoom.id].sort());
      expect(store.state.rows.map((r) => r.itemId)).not.toContain(inArchivedRoom.id);
      expect(store.state.rows.every((r) => r.kind === 'expected' && r.checkedAt === null)).toBe(true);
      expect(run.counts).toEqual({ expected: 2, checked: 0, elsewhere: 0, new: 0, missing: 0 });
      expect(run.locations.map((l) => [l.name, l.total, l.checked])).toEqual([
        ['Centrála Praha', 1, 0],
        ['Zasedačka', 1, 0],
      ]);
    });

    it('starts the run for the user at the time of the clock, in progress', async () => {
      const { service, actor, praha, users, clock } = await setup();
      const run = await service.start(actor('write'), { locationId: praha.id });
      expect(run).toMatchObject({
        status: 'in_progress',
        version: 1,
        createdAt: clock.now(),
        endedAt: null,
        location: { id: praha.id, name: 'Centrála Praha' },
        path: [{ id: praha.id, name: 'Centrála Praha' }],
        startedBy: users.write,
        closedBy: null,
        participants: [users.write],
        activeNow: [],
      });
    });

    it('can inventory a location without items', async () => {
      const { service, actor, praha } = await setup();
      const run = await service.start(actor('write'), { locationId: praha.id });
      expect(run.counts.expected).toBe(0);
      expect(run.locations).toEqual([]);
    });

    it('audits the start with the location and the number of items', async () => {
      const { store, service, actor, praha, users } = await setup();
      await store.addItem(praha.id);
      const run = await service.start(actor('write'), { locationId: praha.id });
      expect(store.state.audit).toEqual([
        expect.objectContaining({
          userId: users.write.id,
          entityType: 'inventory',
          entityId: run.id,
          action: 'start',
          changes: { locationId: { from: null, to: praha.id }, items: { from: null, to: 1 } },
        }),
      ]);
    });

    describe('scope', () => {
      /** An item in the location with these external IDs ("Source: value"). */
      async function itemWith(store: Awaited<ReturnType<typeof setup>>['store'], locationId: string, name: string, ...ids: string[]) {
        const item = await store.addItem(locationId, name);
        const externalIds = ids.map((id) => {
          const [source, value] = id.split(': ');
          return { source: source!, value: value! };
        });
        await store.itemStore.repos.items.replaceExternalIds(item.id, externalIds, 'setup');
        return item;
      }

      it('takes only the items with an external ID of the scope, case ignored, and keeps the scope', async () => {
        const { store, service, actor, praha } = await setup();
        const accounted = await itemWith(store, praha.id, 'Konvektomat', 'Účetnictví: 73-1');
        const both = await itemWith(store, praha.id, 'Lednice', 'účetnictví: 73-2', 'Revize ILKO: S 129');
        await itemWith(store, praha.id, 'Prodlužovačka', 'Revize ILKO: S 130');
        await store.addItem(praha.id, 'Bez ID');

        const run = await service.start(actor('write'), { locationId: praha.id, scopeSource: ' Účetnictví ' });

        expect(run.scopeSource).toBe('Účetnictví');
        expect(store.state.rows.map((r) => r.itemId).sort()).toEqual([accounted.id, both.id].sort());
        expect(run.counts.expected).toBe(2);
      });

      it('takes every item without a scope, and stores none', async () => {
        const { store, service, actor, praha } = await setup();
        await itemWith(store, praha.id, 'Prodlužovačka', 'Revize ILKO: S 130');
        await store.addItem(praha.id, 'Bez ID');
        const run = await service.start(actor('write'), { locationId: praha.id, scopeSource: null });
        expect(run.scopeSource).toBeNull();
        expect(run.counts.expected).toBe(2);
      });

      it('audits the scope with the start', async () => {
        const { store, service, actor, praha } = await setup();
        await itemWith(store, praha.id, 'Prodlužovačka', 'Revize ILKO: S 130');
        await service.start(actor('write'), { locationId: praha.id, scopeSource: 'Revize ILKO' });
        expect(store.state.audit[0]!.changes).toEqual({
          locationId: { from: null, to: praha.id },
          items: { from: null, to: 1 },
          scopeSource: { from: null, to: 'Revize ILKO' },
        });
      });

      it('previews the scope and lists the sources to choose from', async () => {
        const { store, service, actor, praha } = await setup();
        const patro = await store.itemStore.addLocation('Patro', praha.id);
        await itemWith(store, praha.id, 'Konvektomat', 'Účetnictví: 73-1');
        await itemWith(store, patro.id, 'Lednice', 'Účetnictví: 73-2', 'Revize ILKO: S 129');
        await itemWith(store, patro.id, 'Prodlužovačka', 'Revize ILKO: S 130');
        await store.addItem(patro.id, 'Bez ID');

        const sources = [
          { source: 'Revize ILKO', itemCount: 2 },
          { source: 'Účetnictví', itemCount: 2 },
        ];
        await expect(service.preview(actor('write'), praha.id)).resolves.toEqual({
          itemCount: 4,
          locationCount: 2,
          sources,
          overlap: null,
        });
        await expect(service.preview(actor('write'), praha.id, 'Revize ILKO')).resolves.toEqual({
          itemCount: 2,
          locationCount: 1,
          sources,
          overlap: null,
        });
      });
    });

    it('refuses a location that does not exist or is archived', async () => {
      const { store, service, actor, praha } = await setup();
      await expectCode(service.start(actor('write'), { locationId: crypto.randomUUID() }), 'location_not_found');
      store.itemStore.locationStore.state.locations.find((l) => l.id === praha.id)!.archivedAt = new Date();
      await expectCode(service.start(actor('write'), { locationId: praha.id }), 'location_archived');
      expect(store.state.inventories).toEqual([]);
    });

    describe('overlap', () => {
      it('refuses the same location, naming the run in progress', async () => {
        const { store, service, actor, praha } = await setup();
        const first = await service.start(actor('write'), { locationId: praha.id });
        const error = await service.start(actor('write'), { locationId: praha.id }).catch((e: unknown) => e);
        expect(error).toBeInstanceOf(DomainError);
        expect(error).toMatchObject({ code: 'inventory_overlap', details: { inventoryId: first.id } });
        expect(store.state.inventories).toHaveLength(1);
        expect(store.state.rows).toHaveLength(0);
        expect(store.state.audit).toHaveLength(1);
      });

      it('refuses a location below a run in progress and a location above it', async () => {
        const { store, service, actor, praha } = await setup();
        const patro = await store.itemStore.addLocation('Patro', praha.id);
        const zasedacka = await store.itemStore.addLocation('Zasedačka', patro.id);
        await service.start(actor('write'), { locationId: patro.id });
        await expectCode(service.start(actor('write'), { locationId: zasedacka.id }), 'inventory_overlap');
        await expectCode(service.start(actor('write'), { locationId: praha.id }), 'inventory_overlap');
      });

      it('allows a sibling, another tree, and the same location again once the run is cancelled', async () => {
        const { store, service, actor, praha } = await setup();
        const patro1 = await store.itemStore.addLocation('Patro 1', praha.id);
        const patro2 = await store.itemStore.addLocation('Patro 2', praha.id);
        const brno = await store.itemStore.addLocation('Centrála Brno');
        const run = await service.start(actor('write'), { locationId: patro1.id });
        await service.start(actor('write'), { locationId: patro2.id });
        await service.start(actor('write'), { locationId: brno.id });

        await service.cancel(actor('write'), run.id, run.version);
        await expect(service.start(actor('write'), { locationId: patro1.id })).resolves.toBeDefined();
      });

      it('still counts a run whose location was archived since', async () => {
        const { store, service, actor, praha } = await setup();
        const patro = await store.itemStore.addLocation('Patro', praha.id);
        await service.start(actor('write'), { locationId: patro.id });
        store.itemStore.locationStore.state.locations.find((l) => l.id === patro.id)!.archivedAt = new Date();
        await expectCode(service.start(actor('write'), { locationId: praha.id }), 'inventory_overlap');
      });
    });
  });

  describe('preview', () => {
    it('counts the items and the locations that hold them, without starting anything', async () => {
      const { store, service, actor, praha } = await setup();
      const patro = await store.itemStore.addLocation('Patro', praha.id);
      await store.itemStore.addLocation('Prázdná', praha.id);
      await store.addItem(praha.id);
      await store.addItem(patro.id);
      await store.addItem(patro.id);

      await expect(service.preview(actor('write'), praha.id)).resolves.toEqual({
        itemCount: 3,
        locationCount: 2,
        sources: [],
        overlap: null,
      });
      expect(store.state.inventories).toEqual([]);
      expect(store.state.audit).toEqual([]);
    });

    it('reports the run it would clash with', async () => {
      const { store, service, actor, praha, users, clock } = await setup();
      const patro = await store.itemStore.addLocation('Patro', praha.id);
      const run = await service.start(actor('write'), { locationId: praha.id });
      const preview = await service.preview(actor('write'), patro.id);
      expect(preview.overlap).toEqual({
        id: run.id,
        location: { id: praha.id, code: praha.code, name: 'Centrála Praha' },
        startedBy: users.write,
        startedAt: clock.now(),
      });
    });

    it('refuses a location that does not exist or is archived', async () => {
      const { store, service, actor, praha } = await setup();
      await expectCode(service.preview(actor('write'), crypto.randomUUID()), 'location_not_found');
      store.itemStore.locationStore.state.locations.find((l) => l.id === praha.id)!.archivedAt = new Date();
      await expectCode(service.preview(actor('write'), praha.id), 'location_archived');
    });
  });

  describe('cancel', () => {
    it('ends the run for good, keeps what was checked and audits it', async () => {
      const { store, service, clock, actor, praha, users } = await setup();
      const item = await store.addItem(praha.id);
      const run = await service.start(actor('write'), { locationId: praha.id });
      store.check(run.id, item.id, users.write.id, clock.now());
      clock.advance(30 * MINUTE);

      const cancelled = await service.cancel(actor('write', users.other), run.id, run.version);

      expect(cancelled).toMatchObject({
        status: 'cancelled',
        version: 2,
        endedAt: clock.now(),
        closedBy: users.other,
        counts: { expected: 1, checked: 1 },
        activeNow: [],
      });
      expect(store.state.rows).toHaveLength(1);
      expect(store.state.rows[0]!.checkedAt).not.toBeNull();
      expect(store.state.audit.at(-1)).toMatchObject({
        userId: users.other.id,
        entityType: 'inventory',
        entityId: run.id,
        action: 'cancel',
        changes: { status: { from: 'in_progress', to: 'cancelled' } },
      });
    });

    it('cannot end a run twice', async () => {
      const { service, actor, praha } = await setup();
      const run = await service.start(actor('write'), { locationId: praha.id });
      await service.cancel(actor('write'), run.id, run.version);
      // Even with the version it had, or the one it has now.
      await expectCode(service.cancel(actor('write'), run.id, run.version), 'inventory_closed');
      await expectCode(service.cancel(actor('write'), run.id, run.version + 1), 'inventory_closed');
    });

    it('refuses a stale version and an unknown run', async () => {
      const { store, service, actor, praha } = await setup();
      const run = await service.start(actor('write'), { locationId: praha.id });
      await expectCode(service.cancel(actor('write'), run.id, 7), 'conflict');
      await expectCode(service.cancel(actor('write'), crypto.randomUUID(), 1), 'not_found');
      expect(store.state.inventories[0]!.status).toBe('in_progress');
    });
  });

  describe('finish', () => {
    it('ends the run, counts the flagged items as missing, leaves the other unchecked ones and audits it', async () => {
      const { store, service, clock, actor, praha, users } = await setup();
      const checked = await store.addItem(praha.id, 'Tiskárna');
      const lost = await store.addItem(praha.id, 'Kávovar');
      await store.addItem(praha.id, 'Lednice');
      const run = await service.start(actor('write'), { locationId: praha.id });
      store.check(run.id, checked.id, users.write.id, clock.now());
      await service.markMissing(actor('write'), run.id, lost.id);
      clock.advance(30 * MINUTE);

      const finished = await service.finish(actor('write', users.other), run.id, run.version);

      expect(finished).toMatchObject({
        status: 'finished',
        version: 2,
        endedAt: clock.now(),
        closedBy: users.other,
        counts: { expected: 3, checked: 1, missing: 1 },
      });
      expect(finished.locations).toMatchObject([{ total: 3, checked: 1, missing: 1 }]);
      // The unflagged unchecked item is not checked, not missing.
      const outcomes = new Map(store.state.rows.map((r) => [r.itemId, r.outcome]));
      expect([...outcomes.values()].filter((o) => o === 'missing')).toHaveLength(1);
      expect(outcomes.get(lost.id)).toBe('missing');
      expect([...outcomes.values()].filter((o) => o === null)).toHaveLength(2);
      expect(store.state.audit.at(-1)).toMatchObject({
        userId: users.other.id,
        entityType: 'inventory',
        entityId: run.id,
        action: 'finish',
        changes: { status: { from: 'in_progress', to: 'finished' }, missing: { from: null, to: 1 } },
      });
    });

    it('marks nothing missing by itself: with no flags every unchecked item stays not checked', async () => {
      const { store, service, actor, praha } = await setup();
      await store.addItem(praha.id, 'Kávovar');
      await store.addItem(praha.id, 'Lednice');
      const run = await service.start(actor('write'), { locationId: praha.id });

      const finished = await service.finish(actor('write'), run.id, run.version);

      expect(finished.counts).toMatchObject({ expected: 2, checked: 0, missing: 0 });
      expect(store.state.rows.every((r) => r.outcome === null)).toBe(true);
    });

    it('does not offer an item archived since the start as missing, even if it was flagged, nor touch found or added rows', async () => {
      const { store, service, actor, praha, users } = await setup();
      const kept = await store.addItem(praha.id, 'Zůstává');
      const gone = await store.addItem(praha.id, 'Vyřazeno');
      const stranger = await store.addItem(null, 'Pokladní systém');
      const run = await service.start(actor('write'), { locationId: praha.id });
      await service.markMissing(actor('write'), run.id, kept.id);
      await service.markMissing(actor('write'), run.id, gone.id);
      store.itemStore.state.items.find((i) => i.id === gone.id)!.archivedAt = new Date();
      store.addRow(run.id, stranger.id, praha.id, { checkedAt: new Date(), checkedBy: users.write.id, method: 'scan' });

      const finished = await service.finish(actor('write'), run.id, run.version);

      expect(finished.counts).toMatchObject({ expected: 1, checked: 0, elsewhere: 1, missing: 1 });
      const outcomes = new Map(store.state.rows.map((r) => [r.itemId, r.outcome]));
      expect(outcomes.get(kept.id)).toBe('missing');
      expect(outcomes.get(gone.id)).toBe('skipped');
      expect(outcomes.get(stranger.id)).toBeNull();
    });

    it('cancelling marks nothing more missing, and keeps the flags people set', async () => {
      const { store, service, actor, praha } = await setup();
      const lost = await store.addItem(praha.id);
      await store.addItem(praha.id);
      const run = await service.start(actor('write'), { locationId: praha.id });
      await service.markMissing(actor('write'), run.id, lost.id);

      await service.cancel(actor('write'), run.id, run.version);

      expect(store.state.rows.filter((r) => r.outcome === 'missing').map((r) => r.itemId)).toEqual([lost.id]);
      expect(store.state.rows.filter((r) => r.outcome === null)).toHaveLength(1);
    });

    it('cannot end a run twice, or finish a cancelled one', async () => {
      const { service, actor, praha } = await setup();
      const first = await service.start(actor('write'), { locationId: praha.id });
      await service.finish(actor('write'), first.id, first.version);
      await expectCode(service.finish(actor('write'), first.id, first.version), 'inventory_closed');
      await expectCode(service.cancel(actor('write'), first.id, first.version + 1), 'inventory_closed');

      const second = await service.start(actor('write'), { locationId: praha.id });
      await service.cancel(actor('write'), second.id, second.version);
      await expectCode(service.finish(actor('write'), second.id, second.version + 1), 'inventory_closed');
    });

    it('refuses a stale version, an unknown run and a reader', async () => {
      const { store, service, actor, praha } = await setup();
      const run = await service.start(actor('write'), { locationId: praha.id });
      await expectCode(service.finish(actor('write'), run.id, 7), 'conflict');
      await expectCode(service.finish(actor('write'), crypto.randomUUID(), 1), 'not_found');
      await expectCode(service.finish(actor('read'), run.id, run.version), 'forbidden');
      expect(store.state.inventories[0]!.status).toBe('in_progress');
    });

    it('refuses ticks and scans afterwards', async () => {
      const { store, service, actor, praha } = await setup();
      const item = await store.addItem(praha.id);
      const run = await service.start(actor('write'), { locationId: praha.id });
      await service.finish(actor('write'), run.id, run.version);

      await expectCode(service.check(actor('write'), run.id, item.id), 'inventory_closed');
      await expectCode(service.markMissing(actor('write'), run.id, item.id), 'inventory_closed');
      await expectCode(service.unmarkMissing(actor('write'), run.id, item.id), 'inventory_closed');
      await expectCode(service.scan(actor('write'), run.id, { code: item.code }), 'inventory_closed');
    });
  });

  describe('reopen', () => {
    it('takes a finished run back into progress; checks and flags stay, what the finish set on archived items goes', async () => {
      const { store, service, actor, praha, users } = await setup();
      const checked = await store.addItem(praha.id, 'Tiskárna');
      const lost = await store.addItem(praha.id, 'Kávovar');
      await store.addItem(praha.id, 'Lednice');
      const gone = await store.addItem(praha.id, 'Vyřazeno');
      const run = await service.start(actor('write'), { locationId: praha.id });
      store.check(run.id, checked.id, users.write.id);
      await service.markMissing(actor('write'), run.id, lost.id);
      store.itemStore.state.items.find((i) => i.id === gone.id)!.archivedAt = new Date();
      const finished = await service.finish(actor('write'), run.id, run.version);
      expect(finished.counts).toMatchObject({ expected: 3, checked: 1, missing: 1 });
      expect(store.state.rows.find((r) => r.itemId === gone.id)!.outcome).toBe('skipped');

      const reopened = await service.reopen(actor('write', users.other), run.id, finished.version);

      expect(reopened).toMatchObject({
        status: 'in_progress',
        version: finished.version + 1,
        endedAt: null,
        endedBy: null,
        closedBy: null,
        counts: { expected: 3, checked: 1, missing: 1 },
      });
      const outcomes = new Map(store.state.rows.map((r) => [r.itemId, r.outcome]));
      expect(outcomes.get(lost.id)).toBe('missing');
      expect(outcomes.get(gone.id)).toBeNull();
      // Checked rows stay checked, and the run takes ticks again.
      expect(store.state.rows.find((r) => r.itemId === checked.id)!.checkedAt).not.toBeNull();
      const open = store.state.rows.find((r) => r.itemId === lost.id)!;
      await expect(service.check(actor('write'), run.id, open.itemId)).resolves.toMatchObject({
        checkedAt: expect.any(Date),
        missing: false,
      });
      expect(store.state.audit.filter((e) => e.action === 'reopen')).toEqual([
        expect.objectContaining({
          userId: users.other.id,
          entityType: 'inventory',
          entityId: run.id,
          changes: { status: { from: 'finished', to: 'in_progress' } },
        }),
      ]);
    });

    it('can be finished again, and then counts what is flagged', async () => {
      const { store, service, actor, praha } = await setup();
      const first = await store.addItem(praha.id, 'Tiskárna');
      const second = await store.addItem(praha.id, 'Kávovar');
      const run = await service.start(actor('write'), { locationId: praha.id });
      const finished = await service.finish(actor('write'), run.id, run.version);
      const reopened = await service.reopen(actor('write'), run.id, finished.version);
      await service.check(actor('write'), run.id, first.id);
      await service.markMissing(actor('write'), run.id, second.id);

      const again = await service.finish(actor('write'), run.id, reopened.version);

      expect(again).toMatchObject({ status: 'finished', counts: { checked: 1, missing: 1 } });
    });

    it('is refused while another run is in progress on the location, one above it or one below it', async () => {
      const { store, service, actor, praha } = await setup();
      const patro = await store.itemStore.addLocation('Patro', praha.id);
      const run = await service.start(actor('write'), { locationId: praha.id });
      const finished = await service.finish(actor('write'), run.id, run.version);
      const other = await service.start(actor('write'), { locationId: patro.id });

      await expect(service.reopen(actor('write'), run.id, finished.version)).rejects.toMatchObject({
        code: 'inventory_overlap',
        details: { inventoryId: other.id },
      });
      expect(store.state.inventories.find((r) => r.id === run.id)!.status).toBe('finished');

      // Once that one has ended, the finished run can be taken back.
      await service.cancel(actor('write'), other.id, other.version);
      await expect(service.reopen(actor('write'), run.id, finished.version)).resolves.toMatchObject({ status: 'in_progress' });
    });

    it('takes a cancelled run back into progress too, keeping its checks and flags', async () => {
      const { store, service, actor, praha, users } = await setup();
      const checked = await store.addItem(praha.id, 'Tiskárna');
      const lost = await store.addItem(praha.id, 'Kávovar');
      const run = await service.start(actor('write'), { locationId: praha.id });
      store.check(run.id, checked.id, users.write.id);
      await service.markMissing(actor('write'), run.id, lost.id);
      const cancelled = await service.cancel(actor('write'), run.id, run.version);
      expect(cancelled).toMatchObject({ status: 'cancelled', endedAt: expect.any(Date) });

      const reopened = await service.reopen(actor('write', users.other), run.id, cancelled.version);

      expect(reopened).toMatchObject({
        status: 'in_progress',
        version: cancelled.version + 1,
        endedAt: null,
        endedBy: null,
        counts: { expected: 2, checked: 1, missing: 1 },
      });
      expect(store.state.audit.filter((e) => e.action === 'reopen')).toEqual([
        expect.objectContaining({
          userId: users.other.id,
          entityId: run.id,
          changes: { status: { from: 'cancelled', to: 'in_progress' } },
        }),
      ]);
      // It takes ticks again (finding what was flagged), and can be finished.
      await service.check(actor('write'), run.id, lost.id);
      const again = await service.finish(actor('write'), run.id, reopened.version);
      expect(again).toMatchObject({ status: 'finished', counts: { checked: 2, missing: 0 } });
    });

    it('keeps a record of the cancel, the reopen and the finish, oldest first, with who did each', async () => {
      const { service, actor, praha, users } = await setup();
      const run = await service.start(actor('write'), { locationId: praha.id });
      expect(run.history).toEqual([]);
      const cancelled = await service.cancel(actor('write', users.write), run.id, run.version);
      // Nothing of the end is on the run once it is reopened; the record still has it.
      const reopened = await service.reopen(actor('write', users.other), run.id, cancelled.version);
      expect(reopened).toMatchObject({ endedAt: null, endedBy: null });
      const finished = await service.finish(actor('write', users.write), run.id, reopened.version);

      expect(finished.history.map((e) => [e.action, e.by?.id])).toEqual([
        ['cancel', users.write.id],
        ['reopen', users.other.id],
        ['finish', users.write.id],
      ]);
      expect(finished.history.every((e) => e.at instanceof Date)).toBe(true);
    });

    it('is refused for a cancelled run while another run is in progress on the location', async () => {
      const { service, actor, praha } = await setup();
      const run = await service.start(actor('write'), { locationId: praha.id });
      const cancelled = await service.cancel(actor('write'), run.id, run.version);
      const other = await service.start(actor('write'), { locationId: praha.id });

      await expect(service.reopen(actor('write'), run.id, cancelled.version)).rejects.toMatchObject({
        code: 'inventory_overlap',
        details: { inventoryId: other.id },
      });
    });

    it('refuses a run in progress and an archived one', async () => {
      const { service, actor, praha } = await setup();
      const open = await service.start(actor('write'), { locationId: praha.id });
      await expectCode(service.reopen(actor('write'), open.id, open.version), 'inventory_in_progress');

      const cancelledRun = await service.cancel(actor('write'), open.id, open.version);
      const archivedCancelled = await service.archive(actor('write'), open.id, cancelledRun.version);
      await expectCode(service.reopen(actor('write'), open.id, archivedCancelled.version), 'archived');

      const second = await service.start(actor('write'), { locationId: praha.id });
      const finished = await service.finish(actor('write'), second.id, second.version);
      const archived = await service.archive(actor('write'), second.id, finished.version);
      await expectCode(service.reopen(actor('write'), second.id, archived.version), 'archived');
    });

    it('refuses a stale version, an unknown run and a reader', async () => {
      const { service, actor, praha } = await setup();
      const run = await service.start(actor('write'), { locationId: praha.id });
      const finished = await service.finish(actor('write'), run.id, run.version);
      await expectCode(service.reopen(actor('write'), run.id, 99), 'conflict');
      await expectCode(service.reopen(actor('write'), crypto.randomUUID(), 1), 'not_found');
      await expectCode(service.reopen(actor('read'), run.id, finished.version), 'forbidden');
    });
  });

  describe('archive and restore', () => {
    async function endedRun() {
      const ctx = await setup();
      const run = await ctx.service.start(ctx.actor('write'), { locationId: ctx.praha.id });
      const finished = await ctx.service.finish(ctx.actor('write'), run.id, run.version);
      return { ...ctx, run: finished };
    }

    it('takes an ended run out of the lists and brings it back, auditing both', async () => {
      const { store, service, actor, run, users } = await endedRun();
      const active = { state: 'closed' as const };
      const archivedOnly = { state: 'closed' as const, archived: true };

      const archived = await service.archive(actor('write', users.other), run.id, run.version);

      expect(archived).toMatchObject({ status: 'finished', archivedAt: expect.any(Date), version: run.version + 1 });
      expect((await service.list(actor('read'), active, { limit: 20 })).items).toEqual([]);
      expect((await service.list(actor('read'), archivedOnly, { limit: 20 })).items.map((r) => r.id)).toEqual([run.id]);
      expect(store.state.audit.at(-1)).toMatchObject({ userId: users.other.id, entityId: run.id, action: 'archive' });

      const restored = await service.restore(actor('write'), run.id, archived.version);

      expect(restored.archivedAt).toBeNull();
      expect((await service.list(actor('read'), active, { limit: 20 })).items.map((r) => r.id)).toEqual([run.id]);
      expect((await service.list(actor('read'), archivedOnly, { limit: 20 })).items).toEqual([]);
      expect(store.state.audit.at(-1)).toMatchObject({ action: 'restore' });
    });

    it('archives a cancelled run too, and an archived run can still be read', async () => {
      const { service, actor, praha } = await setup();
      const run = await service.start(actor('write'), { locationId: praha.id });
      const cancelled = await service.cancel(actor('write'), run.id, run.version);

      await service.archive(actor('write'), run.id, cancelled.version);

      expect(await service.get(actor('read'), run.id)).toMatchObject({ status: 'cancelled', archivedAt: expect.any(Date) });
    });

    it('does not archive a run in progress', async () => {
      const { service, actor, praha } = await setup();
      const run = await service.start(actor('write'), { locationId: praha.id });
      await expectCode(service.archive(actor('write'), run.id, run.version), 'inventory_in_progress');
    });

    it('refuses to archive twice, to restore what is not archived, a stale version and an unknown run', async () => {
      const { service, actor, run } = await endedRun();
      await expectCode(service.restore(actor('write'), run.id, run.version), 'not_archived');
      const archived = await service.archive(actor('write'), run.id, run.version);
      await expectCode(service.archive(actor('write'), run.id, archived.version), 'archived');
      await expectCode(service.restore(actor('write'), run.id, run.version), 'conflict');
      await expectCode(service.archive(actor('write'), crypto.randomUUID(), 1), 'not_found');
      await expectCode(service.restore(actor('write'), crypto.randomUUID(), 1), 'not_found');
    });

    it('is for writers', async () => {
      const { service, actor, run } = await endedRun();
      await expectCode(service.archive(actor('read'), run.id, run.version), 'forbidden');
    });
  });

  describe('listItems', () => {
    it('lists the rows of the run by item name in Czech order, or those of one location', async () => {
      const { store, service, actor, praha } = await setup();
      const patro = await store.itemStore.addLocation('Patro', praha.id);
      await store.addItem(praha.id, 'Žebřík');
      await store.addItem(patro.id, 'Čepice');
      await store.addItem(praha.id, 'Mixér');
      await store.addItem(patro.id, 'Cukřenka');
      const run = await service.start(actor('write'), { locationId: praha.id });

      const all = await service.listItems(actor('read'), run.id);
      expect(all.map((r) => r.name)).toEqual(['Cukřenka', 'Čepice', 'Mixér', 'Žebřík']);
      expect(all[0]).toMatchObject({ kind: 'expected', locationId: patro.id, checkedAt: null, checkedBy: null, registeredPath: [] });
      const inPatro = await service.listItems(actor('read'), run.id, patro.id);
      expect(inPatro.map((r) => r.name)).toEqual(['Cukřenka', 'Čepice']);
    });

    it('shows who checked a row and how, and where an item found elsewhere was registered', async () => {
      const { store, service, clock, actor, praha, users } = await setup();
      const brno = await store.itemStore.addLocation('Centrála Brno');
      const sklad = await store.itemStore.addLocation('Sklad', brno.id);
      const listed = await store.addItem(praha.id, 'Tiskárna');
      const stranger = await store.addItem(sklad.id, 'Pokladní systém');
      const unregistered = await store.addItem(null, 'Stojan na tácy');
      const run = await service.start(actor('write'), { locationId: praha.id });
      store.check(run.id, listed.id, users.other.id, clock.now(), 'scan');
      const found = (itemId: string, registeredLocationId: string | null, extra = {}) =>
        store.addRow(run.id, itemId, praha.id, {
          kind: 'elsewhere',
          registeredLocationId,
          checkedAt: clock.now(),
          checkedBy: users.write.id,
          method: 'manual',
          ...extra,
        });
      found(stranger.id, sklad.id, { movedAt: clock.now(), movedBy: users.write.id });
      found(unregistered.id, null);

      const rows = new Map((await service.listItems(actor('read'), run.id)).map((r) => [r.name, r]));
      expect(rows.get('Tiskárna')).toMatchObject({ checkedBy: users.other, method: 'scan', checkedAt: clock.now() });
      expect(rows.get('Pokladní systém')).toMatchObject({ kind: 'elsewhere', moved: true });
      expect(rows.get('Pokladní systém')!.registeredPath.map((s) => s.name)).toEqual(['Centrála Brno', 'Sklad']);
      expect(rows.get('Stojan na tácy')).toMatchObject({ kind: 'elsewhere', moved: false, registeredPath: [] });
    });

    it('stops reporting an item found elsewhere as registered elsewhere once its location is the one it was found in', async () => {
      const { store, service, actor, praha } = await setup();
      const patro = await store.itemStore.addLocation('Patro', praha.id);
      const sklad = await store.itemStore.addLocation('Sklad');
      const stranger = await store.addItem(sklad.id, 'Pokladní systém');
      const run = await service.start(actor('write'), { locationId: praha.id });
      await service.scan(actor('write'), run.id, { code: stranger.code, locationId: patro.id });

      const before = await service.listItems(actor('read'), run.id, patro.id);
      expect(before).toMatchObject([{ kind: 'elsewhere', registeredElsewhere: true }]);

      // An ordinary edit of the item: its location is now the checklist's.
      store.itemStore.state.items.find((i) => i.id === stranger.id)!.locationId = patro.id;

      const after = await service.listItems(actor('read'), run.id, patro.id);
      // Still a find of this run (kind and counts do not change), but it is in place.
      expect(after).toMatchObject([{ kind: 'elsewhere', registeredElsewhere: false, checkedAt: expect.any(Date) }]);
      expect((await service.get(actor('read'), run.id)).counts).toMatchObject({ elsewhere: 1 });

      // Moved somewhere else again: elsewhere once more.
      store.itemStore.state.items.find((i) => i.id === stranger.id)!.locationId = sklad.id;
      expect(await service.listItems(actor('read'), run.id, patro.id)).toMatchObject([{ registeredElsewhere: true }]);
    });

    it('never reports a listed item or an added one as registered elsewhere', async () => {
      const { store, service, actor, praha, users } = await setup();
      const listed = await store.addItem(praha.id, 'Tiskárna');
      const run = await service.start(actor('write'), { locationId: praha.id });
      const added = await store.addItem(praha.id, 'Nová police');
      store.addRow(run.id, added.id, praha.id, { kind: 'new', checkedAt: new Date(), checkedBy: users.write.id, method: 'manual' });
      // The listed item moved away by an edit: its row is still a listed one.
      store.itemStore.state.items.find((i) => i.id === listed.id)!.locationId = null;

      const rows = await service.listItems(actor('read'), run.id);
      expect(rows.map((r) => r.registeredElsewhere)).toEqual([false, false]);
    });

    it('leaves out archived items and found or added items that are not checked', async () => {
      const { store, service, clock, actor, praha, users } = await setup();
      const gone = await store.addItem(praha.id, 'Vyřazeno');
      await store.addItem(praha.id, 'Zůstává');
      const run = await service.start(actor('write'), { locationId: praha.id });
      store.itemStore.state.items.find((i) => i.id === gone.id)!.archivedAt = new Date();
      const unticked = await store.addItem(null, 'Odškrtnuto');
      store.addRow(run.id, unticked.id, praha.id, { kind: 'new' });
      const added = await store.addItem(praha.id, 'Přidáno');
      store.addRow(run.id, added.id, praha.id, { kind: 'new', checkedAt: clock.now(), checkedBy: users.write.id, method: 'manual' });

      const rows = await service.listItems(actor('read'), run.id);
      expect(rows.map((r) => r.name)).toEqual(['Přidáno', 'Zůstává']);
    });

    it('throws not_found for an unknown run', async () => {
      const { service, actor } = await setup();
      await expectCode(service.listItems(actor('read'), crypto.randomUUID()), 'not_found');
    });
  });

  describe('exportItems', () => {
    it('gives every item a result: found, missing, not checked, archived, found elsewhere and new', async () => {
      const { store, service, clock, actor, praha, users } = await setup();
      const sklad = await store.itemStore.addLocation('Sklad');
      const found = await store.addItem(praha.id, 'Tiskárna');
      const flagged = await store.addItem(praha.id, 'Projektor');
      await store.addItem(praha.id, 'Židle');
      const retired = await store.addItem(praha.id, 'Starý stůl');
      const stranger = await store.addItem(sklad.id, 'Pokladní systém');
      const unticked = await store.addItem(sklad.id, 'Odškrtnutý');
      const run = await service.start(actor('write'), { locationId: praha.id });
      const added = await store.addItem(praha.id, 'Nová police');
      store.check(run.id, found.id, users.write.id, clock.now(), 'scan');
      store.state.rows.find((r) => r.itemId === flagged.id)!.outcome = 'missing';
      store.itemStore.state.items.find((i) => i.id === retired.id)!.archivedAt = clock.now();
      const checked = { checkedAt: clock.now(), checkedBy: users.write.id, method: 'manual' };
      store.addRow(run.id, stranger.id, praha.id, { kind: 'elsewhere', registeredLocationId: sklad.id, ...checked });
      store.addRow(run.id, added.id, praha.id, { kind: 'new', ...checked });
      // Found, then unticked: no longer part of the run.
      store.addRow(run.id, unticked.id, praha.id, { kind: 'elsewhere', registeredLocationId: sklad.id });

      const rows = new Map((await service.exportItems(actor('read'), run.id)).map((r) => [r.name, r]));
      expect(Object.fromEntries([...rows].map(([name, r]) => [name, r.result]))).toEqual({
        Tiskárna: 'found',
        Projektor: 'missing',
        Židle: 'not_checked',
        'Starý stůl': 'archived',
        'Pokladní systém': 'found_elsewhere',
        'Nová police': 'new',
      });
      expect(rows.get('Tiskárna')).toMatchObject({ checkedBy: users.write, method: 'scan', itemArchived: false });
      expect(rows.get('Starý stůl')).toMatchObject({ itemArchived: true });
      expect(rows.get('Pokladní systém')!.registeredPath.map((l) => l.name)).toEqual(['Sklad']);
      expect(rows.get('Pokladní systém')!.foundPath.map((l) => l.name)).toEqual(['Centrála Praha']);
    });

    it('splits the external IDs into the accounting number, the original code and the rest', async () => {
      const { store, service, actor, praha } = await setup();
      const patro = await store.itemStore.addLocation('Patro', praha.id);
      const item = await store.addItem(patro.id, 'Tiskárna');
      await store.addItem(null, 'Bez všeho');
      const brand = await store.itemStore.catalog.addManufacturer('Canon');
      Object.assign(store.itemStore.state.items.find((i) => i.id === item.id)!, {
        manufacturerId: brand.id,
        model: 'i-SENSYS',
        serialNumber: 'SN-42',
        purchasePrice: 12500.5,
      });
      await store.itemStore.repos.items.replaceExternalIds(
        item.id,
        [
          { source: 'Účetnictví', value: '74-1512' },
          { source: 'Původní kód', value: 'HK-0042' },
          { source: 'Servis', value: 'S-9' },
          { source: 'Elektrikář', value: 'EL-1' },
        ],
        'setup',
      );
      const run = await service.start(actor('write'), { locationId: praha.id });

      const rows = new Map((await service.exportItems(actor('read'), run.id)).map((r) => [r.name, r]));
      expect(rows.get('Tiskárna')).toMatchObject({
        accountingId: '74-1512',
        originalCode: 'HK-0042',
        otherExternalIds: ['Elektrikář: EL-1', 'Servis: S-9'],
        manufacturer: 'Canon',
        model: 'i-SENSYS',
        serialNumber: 'SN-42',
        purchasePrice: 12500.5,
      });
      expect(rows.get('Tiskárna')!.foundPath.map((l) => l.name)).toEqual(['Centrála Praha', 'Patro']);
      expect(rows.has('Bez všeho')).toBe(false);
    });

    it('lets readers export, and answers not_found for an unknown run', async () => {
      const { store, service, users, actor, praha } = await setup();
      await store.addItem(praha.id, 'Tiskárna');
      const run = await service.start(actor('write'), { locationId: praha.id });
      const item = (await service.exportItems(actor('read', users.read), run.id))[0]!;
      expect(item).toMatchObject({ accountingId: null, originalCode: null, otherExternalIds: [], manufacturer: null });
      await expectCode(service.exportItems(actor('read'), crypto.randomUUID()), 'not_found');
    });

    it('finds the accounting number whatever the case of its source', async () => {
      const { store, service, actor, praha } = await setup();
      const item = await store.addItem(praha.id, 'Tiskárna');
      await store.itemStore.repos.items.replaceExternalIds(
        item.id,
        [
          { source: 'účetnictví', value: '74-1512' },
          { source: 'PŮVODNÍ KÓD', value: 'HK-0042' },
        ],
        'setup',
      );
      const run = await service.start(actor('write'), { locationId: praha.id });

      const [row] = await service.exportItems(actor('read'), run.id);
      expect(row).toMatchObject({ accountingId: '74-1512', originalCode: 'HK-0042', otherExternalIds: [] });
    });

    it('carries the note of each row, null where there is none', async () => {
      const { store, service, actor, praha, users } = await setup();
      const noted = await store.addItem(praha.id, 'Lednice Liebherr');
      await store.addItem(praha.id, 'Váha');
      const run = await service.start(actor('write'), { locationId: praha.id });
      store.check(run.id, noted.id, users.write.id);
      await service.setNote(actor('write'), run.id, noted.id, 'Nalezeny 2 ze 3 ks');

      const rows = new Map((await service.exportItems(actor('read'), run.id)).map((r) => [r.name, r]));

      expect(rows.get('Lednice Liebherr')).toMatchObject({ result: 'found', note: 'Nalezeny 2 ze 3 ks' });
      expect(rows.get('Váha')).toMatchObject({ note: null });
    });
  });

  describe('check', () => {
    it('ticks the row for the user at the time of the clock, by hand, and audits it', async () => {
      const { store, service, clock, actor, praha, users } = await setup();
      const item = await store.addItem(praha.id, 'Tiskárna');
      const run = await service.start(actor('write'), { locationId: praha.id });
      clock.advance(10 * MINUTE);

      const row = await service.check(actor('write', users.other), run.id, item.id);

      expect(row).toMatchObject({
        itemId: item.id,
        name: 'Tiskárna',
        checkedAt: clock.now(),
        checkedBy: users.other,
        method: 'manual',
      });
      expect(store.state.rows[0]).toMatchObject({ checkedAt: clock.now(), checkedBy: users.other.id, method: 'manual' });
      expect(store.state.audit.at(-1)).toMatchObject({
        userId: users.other.id,
        entityType: 'inventory',
        entityId: run.id,
        action: 'check',
        changes: { itemId: { from: null, to: item.id }, method: { from: null, to: 'manual' } },
      });
      const detail = await service.get(actor('read'), run.id);
      expect(detail.counts).toMatchObject({ expected: 1, checked: 1 });
      expect(detail.participants).toEqual([users.write, users.other]);
    });

    it('does not touch the version of the run', async () => {
      const { store, service, actor, praha } = await setup();
      const item = await store.addItem(praha.id);
      const run = await service.start(actor('write'), { locationId: praha.id });
      await service.check(actor('write'), run.id, item.id);
      expect(store.state.inventories[0]!.version).toBe(run.version);
    });

    it('leaves a row that is already checked as it is: the first check wins, with no new audit entry', async () => {
      const { store, service, clock, actor, praha, users } = await setup();
      const item = await store.addItem(praha.id);
      const run = await service.start(actor('write'), { locationId: praha.id });
      const first = await service.check(actor('write'), run.id, item.id);
      clock.advance(5 * MINUTE);
      const auditBefore = store.state.audit.length;

      const second = await service.check(actor('write', users.other), run.id, item.id);

      expect(second).toEqual(first);
      expect(second.checkedBy).toEqual(users.write);
      expect(store.state.audit).toHaveLength(auditBefore);
    });

    it('refuses an item the run does not have, an unknown run and a closed run', async () => {
      const { store, service, actor, praha } = await setup();
      const brno = await store.itemStore.addLocation('Centrála Brno');
      const listed = await store.addItem(praha.id);
      const outside = await store.addItem(brno.id);
      const run = await service.start(actor('write'), { locationId: praha.id });
      const later = await store.addItem(praha.id, 'Přidáno po zahájení');

      await expectCode(service.check(actor('write'), run.id, outside.id), 'item_not_in_inventory');
      await expectCode(service.check(actor('write'), run.id, later.id), 'item_not_in_inventory');
      await expectCode(service.check(actor('write'), run.id, crypto.randomUUID()), 'item_not_in_inventory');
      await expectCode(service.check(actor('write'), crypto.randomUUID(), listed.id), 'not_found');

      await service.cancel(actor('write'), run.id, run.version);
      await expectCode(service.check(actor('write'), run.id, listed.id), 'inventory_closed');
      expect(store.state.rows.every((r) => r.checkedAt === null)).toBe(true);
      expect(store.state.audit.map((e) => e.action)).toEqual(['start', 'cancel']);
    });

    it('refuses an item archived since the start', async () => {
      const { store, service, actor, praha } = await setup();
      const item = await store.addItem(praha.id);
      const run = await service.start(actor('write'), { locationId: praha.id });
      store.itemStore.state.items.find((i) => i.id === item.id)!.archivedAt = new Date();
      await expectCode(service.check(actor('write'), run.id, item.id), 'archived');
      expect(store.state.rows[0]!.checkedAt).toBeNull();
    });

    it('ticks an item found elsewhere again after it was unticked', async () => {
      const { store, service, actor, praha, users } = await setup();
      const stranger = await store.addItem(null, 'Pokladní systém');
      const run = await service.start(actor('write'), { locationId: praha.id });
      store.addRow(run.id, stranger.id, praha.id, { kind: 'elsewhere' });

      expect(await service.listItems(actor('read'), run.id)).toEqual([]);
      const row = await service.check(actor('write'), run.id, stranger.id);
      expect(row).toMatchObject({ kind: 'elsewhere', checkedBy: users.write });
      expect(await service.listItems(actor('read'), run.id)).toHaveLength(1);
    });
  });

  describe('uncheck', () => {
    it('returns the row to unchecked and audits it', async () => {
      const { store, service, clock, actor, praha, users } = await setup();
      const item = await store.addItem(praha.id, 'Tiskárna');
      const run = await service.start(actor('write'), { locationId: praha.id });
      store.check(run.id, item.id, users.other.id, clock.now());

      const row = await service.uncheck(actor('write'), run.id, item.id);

      expect(row).toMatchObject({ name: 'Tiskárna', kind: 'expected', checkedAt: null, checkedBy: null, method: null });
      expect(store.state.rows[0]).toMatchObject({ checkedAt: null, checkedBy: null, method: null });
      expect(store.state.audit.at(-1)).toMatchObject({
        userId: users.write.id,
        entityType: 'inventory',
        entityId: run.id,
        action: 'uncheck',
        changes: { itemId: { from: item.id, to: null } },
      });
      expect((await service.get(actor('read'), run.id)).counts).toMatchObject({ expected: 1, checked: 0 });
    });

    it('changes nothing for a row that is not checked, and leaves no audit entry', async () => {
      const { store, service, actor, praha } = await setup();
      const item = await store.addItem(praha.id);
      const run = await service.start(actor('write'), { locationId: praha.id });
      const auditBefore = store.state.audit.length;
      await expect(service.uncheck(actor('write'), run.id, item.id)).resolves.toMatchObject({ checkedAt: null });
      expect(store.state.audit).toHaveLength(auditBefore);
    });

    it('drops an item found elsewhere or added out of the rows but keeps its record', async () => {
      const { store, service, clock, actor, praha, users } = await setup();
      const stranger = await store.addItem(null, 'Pokladní systém');
      const run = await service.start(actor('write'), { locationId: praha.id });
      store.addRow(run.id, stranger.id, praha.id, {
        kind: 'elsewhere',
        checkedAt: clock.now(),
        checkedBy: users.write.id,
        method: 'manual',
      });
      expect(await service.listItems(actor('read'), run.id)).toHaveLength(1);

      await service.uncheck(actor('write'), run.id, stranger.id);

      expect(await service.listItems(actor('read'), run.id)).toEqual([]);
      expect(store.state.rows).toHaveLength(1);
      expect((await service.get(actor('read'), run.id)).counts).toMatchObject({ elsewhere: 0 });
    });

    it('refuses an item the run does not have, an unknown run and a closed run', async () => {
      const { store, service, actor, praha, users, clock } = await setup();
      const listed = await store.addItem(praha.id);
      const outside = await store.addItem(null);
      const run = await service.start(actor('write'), { locationId: praha.id });
      store.check(run.id, listed.id, users.write.id, clock.now());

      await expectCode(service.uncheck(actor('write'), run.id, outside.id), 'item_not_in_inventory');
      await expectCode(service.uncheck(actor('write'), crypto.randomUUID(), listed.id), 'not_found');
      await service.cancel(actor('write'), run.id, run.version);
      await expectCode(service.uncheck(actor('write'), run.id, listed.id), 'inventory_closed');
      expect(store.state.rows[0]!.checkedAt).not.toBeNull();
    });
  });

  describe('mark missing', () => {
    it('flags an unchecked item of the list and audits it', async () => {
      const { store, service, actor, praha, users } = await setup();
      const item = await store.addItem(praha.id, 'Tiskárna');
      await store.addItem(praha.id, 'Kávovar');
      const run = await service.start(actor('write'), { locationId: praha.id });

      const row = await service.markMissing(actor('write', users.other), run.id, item.id);

      expect(row).toMatchObject({ itemId: item.id, name: 'Tiskárna', missing: true, checkedAt: null });
      expect(store.state.rows.find((r) => r.itemId === item.id)!.outcome).toBe('missing');
      expect(store.state.audit.at(-1)).toMatchObject({
        userId: users.other.id,
        entityType: 'inventory',
        entityId: run.id,
        action: 'mark_missing',
        changes: { itemId: { from: null, to: item.id } },
      });
      const detail = await service.get(actor('read'), run.id);
      expect(detail.counts).toMatchObject({ expected: 2, checked: 0, missing: 1 });
      expect(detail.locations).toMatchObject([{ total: 2, checked: 0, missing: 1 }]);
      // Still on the list: the row shows as missing.
      expect(await service.listItems(actor('read'), run.id)).toEqual(
        expect.arrayContaining([expect.objectContaining({ itemId: item.id, missing: true })]),
      );
      // Flagging does not change the run itself.
      expect(store.state.inventories[0]!.version).toBe(run.version);
    });

    it('takes the flag back and audits it', async () => {
      const { store, service, actor, praha } = await setup();
      const item = await store.addItem(praha.id);
      const run = await service.start(actor('write'), { locationId: praha.id });
      await service.markMissing(actor('write'), run.id, item.id);

      const row = await service.unmarkMissing(actor('write'), run.id, item.id);

      expect(row).toMatchObject({ missing: false, checkedAt: null });
      expect(store.state.rows[0]!.outcome).toBeNull();
      expect(store.state.audit.at(-1)).toMatchObject({
        action: 'unmark_missing',
        changes: { itemId: { from: item.id, to: null } },
      });
      expect((await service.get(actor('read'), run.id)).counts).toMatchObject({ missing: 0 });
    });

    it('changes nothing, and leaves no audit entry, for a row that is flagged already or not flagged', async () => {
      const { store, service, actor, praha } = await setup();
      const item = await store.addItem(praha.id);
      const run = await service.start(actor('write'), { locationId: praha.id });
      await expect(service.unmarkMissing(actor('write'), run.id, item.id)).resolves.toMatchObject({ missing: false });
      await service.markMissing(actor('write'), run.id, item.id);
      const auditBefore = store.state.audit.length;

      await expect(service.markMissing(actor('write'), run.id, item.id)).resolves.toMatchObject({ missing: true });

      expect(store.state.audit).toHaveLength(auditBefore);
    });

    it('leaves a row somebody checked as it is: found beats missing', async () => {
      const { store, service, actor, praha, users } = await setup();
      const item = await store.addItem(praha.id);
      const run = await service.start(actor('write'), { locationId: praha.id });
      store.check(run.id, item.id, users.other.id);
      const auditBefore = store.state.audit.length;

      const row = await service.markMissing(actor('write'), run.id, item.id);

      expect(row).toMatchObject({ missing: false, checkedBy: users.other });
      expect(store.state.rows[0]!.outcome).toBeNull();
      expect(store.state.audit).toHaveLength(auditBefore);
    });

    it('is taken back by a check, by hand or by scan, so a row is never both checked and missing', async () => {
      const { store, service, actor, praha } = await setup();
      const byHand = await store.addItem(praha.id, 'Kávovar');
      const byScan = await store.addItem(praha.id, 'Lednice');
      const run = await service.start(actor('write'), { locationId: praha.id });
      await service.markMissing(actor('write'), run.id, byHand.id);
      await service.markMissing(actor('write'), run.id, byScan.id);

      await expect(service.check(actor('write'), run.id, byHand.id)).resolves.toMatchObject({
        missing: false,
        checkedAt: expect.any(Date),
      });
      await expect(service.scan(actor('write'), run.id, { code: byScan.code })).resolves.toMatchObject({
        outcome: 'found',
        row: { missing: false, checkedAt: expect.any(Date) },
      });

      expect(store.state.rows.every((r) => r.outcome === null && r.checkedAt !== null)).toBe(true);
      expect((await service.get(actor('read'), run.id)).counts).toMatchObject({ checked: 2, missing: 0 });
    });

    it('does not bring the flag back when the item is unticked after a check took it', async () => {
      const { store, service, actor, praha } = await setup();
      const item = await store.addItem(praha.id);
      const run = await service.start(actor('write'), { locationId: praha.id });
      await service.markMissing(actor('write'), run.id, item.id);
      await service.check(actor('write'), run.id, item.id);

      // Unticking does not bring the flag back (like the Nezvěstná status, SPEC §9.3 rule 12).
      await expect(service.uncheck(actor('write'), run.id, item.id)).resolves.toMatchObject({
        missing: false,
        checkedAt: null,
      });
    });

    it('refuses an item that is not on the list, an archived one, an unknown item and run, and a closed run', async () => {
      const { store, service, actor, praha, users } = await setup();
      const listed = await store.addItem(praha.id);
      const gone = await store.addItem(praha.id, 'Vyřazeno');
      const stranger = await store.addItem(null, 'Pokladní systém');
      const outside = await store.addItem(null, 'Jinde');
      const run = await service.start(actor('write'), { locationId: praha.id });
      store.addRow(run.id, stranger.id, praha.id, { kind: 'elsewhere', checkedAt: new Date(), checkedBy: users.write.id, method: 'scan' });
      store.itemStore.state.items.find((i) => i.id === gone.id)!.archivedAt = new Date();

      await expectCode(service.markMissing(actor('write'), run.id, stranger.id), 'item_not_in_inventory');
      await expectCode(service.markMissing(actor('write'), run.id, outside.id), 'item_not_in_inventory');
      await expectCode(service.markMissing(actor('write'), run.id, crypto.randomUUID()), 'item_not_in_inventory');
      await expectCode(service.markMissing(actor('write'), run.id, gone.id), 'archived');
      await expectCode(service.markMissing(actor('write'), crypto.randomUUID(), listed.id), 'not_found');
      await expectCode(service.unmarkMissing(actor('write'), run.id, stranger.id), 'item_not_in_inventory');

      await service.cancel(actor('write'), run.id, run.version);
      await expectCode(service.markMissing(actor('write'), run.id, listed.id), 'inventory_closed');
      expect(store.state.rows.every((r) => r.outcome === null)).toBe(true);
    });
  });

  describe('note', () => {
    it('writes a note on a row and audits it; the item and the run are untouched', async () => {
      const { store, service, actor, praha, users } = await setup();
      const item = await store.addItem(praha.id, 'Lednice Liebherr');
      const run = await service.start(actor('write'), { locationId: praha.id });
      const itemBefore = structuredClone(store.itemStore.state.items.find((i) => i.id === item.id));

      const row = await service.setNote(actor('write', users.other), run.id, item.id, 'Nalezeny 2 ze 3 ks');

      expect(row).toMatchObject({ itemId: item.id, note: 'Nalezeny 2 ze 3 ks', checkedAt: null, missing: false });
      expect(store.state.rows[0]!.note).toBe('Nalezeny 2 ze 3 ks');
      expect(store.state.audit.at(-1)).toMatchObject({
        userId: users.other.id,
        entityType: 'inventory',
        entityId: run.id,
        action: 'note',
        changes: { itemId: { from: item.id, to: item.id }, note: { from: null, to: 'Nalezeny 2 ze 3 ks' } },
      });
      // The note belongs to the run: the item (and so its own note) is not changed, nor is the run's version.
      expect(store.itemStore.state.items.find((i) => i.id === item.id)).toEqual(itemBefore);
      expect(store.state.inventories[0]!.version).toBe(run.version);
      expect(await service.listItems(actor('read'), run.id)).toEqual([
        expect.objectContaining({ itemId: item.id, note: 'Nalezeny 2 ze 3 ks' }),
      ]);
    });

    it('replaces and clears the note, each change audited with what it replaced', async () => {
      const { store, service, actor, praha } = await setup();
      const item = await store.addItem(praha.id);
      const run = await service.start(actor('write'), { locationId: praha.id });
      await service.setNote(actor('write'), run.id, item.id, 'První');

      await expect(service.setNote(actor('write'), run.id, item.id, 'Druhá')).resolves.toMatchObject({ note: 'Druhá' });
      expect(store.state.audit.at(-1)).toMatchObject({ action: 'note', changes: { note: { from: 'První', to: 'Druhá' } } });

      await expect(service.setNote(actor('write'), run.id, item.id, null)).resolves.toMatchObject({ note: null });
      expect(store.state.rows[0]!.note).toBeNull();
      expect(store.state.audit.at(-1)).toMatchObject({ action: 'note', changes: { note: { from: 'Druhá', to: null } } });
    });

    it('changes nothing, and leaves no audit entry, for the same text or no note to clear', async () => {
      const { store, service, actor, praha } = await setup();
      const item = await store.addItem(praha.id);
      const run = await service.start(actor('write'), { locationId: praha.id });
      const auditBefore = store.state.audit.length;
      await expect(service.setNote(actor('write'), run.id, item.id, null)).resolves.toMatchObject({ note: null });
      await service.setNote(actor('write'), run.id, item.id, 'Poškozeno');
      await expect(service.setNote(actor('write'), run.id, item.id, 'Poškozeno')).resolves.toMatchObject({ note: 'Poškozeno' });

      // Only the one real change was audited.
      expect(store.state.audit).toHaveLength(auditBefore + 1);
    });

    it('is independent of the state of the row: checked, flagged as missing, ticked later or unticked', async () => {
      const { store, service, actor, praha, users } = await setup();
      const checked = await store.addItem(praha.id, 'Lednice');
      const flagged = await store.addItem(praha.id, 'Váha');
      const later = await store.addItem(praha.id, 'Stůl');
      const run = await service.start(actor('write'), { locationId: praha.id });
      store.check(run.id, checked.id, users.write.id);
      await service.markMissing(actor('write'), run.id, flagged.id);

      // A note on a ticked row is the point: "found, but 2 of 3".
      await expect(service.setNote(actor('write'), run.id, checked.id, 'Jen 2 ze 3 ks')).resolves.toMatchObject({
        note: 'Jen 2 ze 3 ks',
        checkedBy: users.write,
      });
      await expect(service.setNote(actor('write'), run.id, flagged.id, 'Vedoucí říká, že je v servisu')).resolves.toMatchObject({
        note: 'Vedoucí říká, že je v servisu',
        missing: true,
      });
      // Ticking, unticking and flagging keep the note.
      await service.setNote(actor('write'), run.id, later.id, 'Kousek chybí');
      await service.check(actor('write'), run.id, later.id);
      await service.uncheck(actor('write'), run.id, later.id);
      await service.markMissing(actor('write'), run.id, later.id);
      await service.unmarkMissing(actor('write'), run.id, later.id);

      expect(store.state.rows.map((r) => r.note).sort()).toEqual(['Jen 2 ze 3 ks', 'Kousek chybí', 'Vedoucí říká, že je v servisu']);
      expect((await service.get(actor('read'), run.id)).counts).toMatchObject({ expected: 3, checked: 1, missing: 1 });
    });

    it('can be written on an item found elsewhere or added, once it is checked', async () => {
      const { store, service, actor, praha, users } = await setup();
      const stranger = await store.addItem(null, 'Pokladní systém');
      const hidden = await store.addItem(null, 'Odškrtnuté');
      const run = await service.start(actor('write'), { locationId: praha.id });
      store.addRow(run.id, stranger.id, praha.id, { kind: 'elsewhere', checkedAt: new Date(), checkedBy: users.write.id, method: 'scan' });
      // An unticked found item is hidden from the run: nothing to write a note on.
      store.addRow(run.id, hidden.id, praha.id, { kind: 'elsewhere' });

      await expect(service.setNote(actor('write'), run.id, stranger.id, 'Patří do Brna')).resolves.toMatchObject({
        kind: 'elsewhere',
        note: 'Patří do Brna',
      });
      await expectCode(service.setNote(actor('write'), run.id, hidden.id, 'Nic'), 'item_not_in_inventory');
    });

    it('refuses an item the run does not have, an archived item, an unknown run and a closed run', async () => {
      const { store, service, actor, praha } = await setup();
      const listed = await store.addItem(praha.id);
      const gone = await store.addItem(praha.id, 'Vyřazeno');
      const outside = await store.addItem(null, 'Jinde');
      const run = await service.start(actor('write'), { locationId: praha.id });
      store.itemStore.state.items.find((i) => i.id === gone.id)!.archivedAt = new Date();
      const auditBefore = store.state.audit.length;

      await expectCode(service.setNote(actor('write'), run.id, outside.id, 'Ne'), 'item_not_in_inventory');
      await expectCode(service.setNote(actor('write'), run.id, crypto.randomUUID(), 'Ne'), 'item_not_in_inventory');
      await expectCode(service.setNote(actor('write'), run.id, gone.id, 'Ne'), 'archived');
      await expectCode(service.setNote(actor('write'), crypto.randomUUID(), listed.id, 'Ne'), 'not_found');
      await service.cancel(actor('write'), run.id, run.version);
      await expectCode(service.setNote(actor('write'), run.id, listed.id, 'Ne'), 'inventory_closed');

      expect(store.state.rows.every((r) => r.note === null)).toBe(true);
      // Only the cancel was audited.
      expect(store.state.audit).toHaveLength(auditBefore + 1);
    });

    it('stays on the run after it is finished and reopened', async () => {
      const { store, service, actor, praha } = await setup();
      const item = await store.addItem(praha.id);
      const run = await service.start(actor('write'), { locationId: praha.id });
      await service.setNote(actor('write'), run.id, item.id, 'Chybí šuplík');
      const finished = await service.finish(actor('write'), run.id, run.version);
      await service.reopen(actor('write'), run.id, finished.version);

      expect(await service.listItems(actor('read'), run.id)).toEqual([expect.objectContaining({ note: 'Chybí šuplík' })]);
    });
  });

  describe('scan', () => {
    it('checks an item of the list by its code, case ignored, and audits it as a scan', async () => {
      const { store, service, clock, actor, praha, users } = await setup();
      const patro = await store.itemStore.addLocation('Patro', praha.id);
      const item = await store.addItem(patro.id, 'Kávovar');
      const run = await service.start(actor('write'), { locationId: praha.id });
      clock.advance(10 * MINUTE);

      const result = await service.scan(actor('write', users.other), run.id, { code: item.code.toLowerCase() });

      expect(result).toMatchObject({
        outcome: 'found',
        misplaced: false,
        wasMissing: false,
        item: { id: item.id, code: item.code, name: 'Kávovar', path: [{ name: 'Centrála Praha' }, { name: 'Patro' }] },
        row: { itemId: item.id, kind: 'expected', checkedAt: clock.now(), checkedBy: users.other, method: 'scan' },
      });
      expect(store.state.rows[0]).toMatchObject({ checkedBy: users.other.id, method: 'scan', locationId: patro.id });
      expect(store.state.audit.at(-1)).toMatchObject({
        userId: users.other.id,
        entityType: 'inventory',
        entityId: run.id,
        action: 'check',
        changes: { itemId: { from: null, to: item.id }, method: { from: null, to: 'scan' } },
      });
      expect(store.state.inventories[0]!.version).toBe(run.version);
      expect((await service.get(actor('read'), run.id)).counts).toMatchObject({ expected: 1, checked: 1 });
    });

    it('records a code typed by hand as a hand check', async () => {
      const { store, service, actor, praha } = await setup();
      const item = await store.addItem(praha.id);
      const run = await service.start(actor('write'), { locationId: praha.id });

      await service.scan(actor('write'), run.id, { code: item.code, method: 'manual' });

      expect(store.state.rows[0]).toMatchObject({ method: 'manual' });
      expect(store.state.audit.at(-1)!.changes).toMatchObject({ method: { from: null, to: 'manual' } });
    });

    describe('where the user stands', () => {
      it('is not misplaced without a context location, wherever the item is registered', async () => {
        const { store, service, actor, praha } = await setup();
        const patro = await store.itemStore.addLocation('Patro', praha.id);
        const item = await store.addItem(patro.id);
        const run = await service.start(actor('write'), { locationId: praha.id });
        await expect(service.scan(actor('write'), run.id, { code: item.code })).resolves.toMatchObject({
          outcome: 'found',
          misplaced: false,
        });
      });

      it('is not misplaced from the checklist of the location the item is registered in', async () => {
        const { store, service, actor, praha } = await setup();
        const patro = await store.itemStore.addLocation('Patro', praha.id);
        const item = await store.addItem(patro.id);
        const run = await service.start(actor('write'), { locationId: praha.id });
        await expect(
          service.scan(actor('write'), run.id, { code: item.code, locationId: patro.id }),
        ).resolves.toMatchObject({ outcome: 'found', misplaced: false });
      });

      it('is misplaced from the checklist of another location of the run, and still counts where it is registered', async () => {
        const { store, service, actor, praha } = await setup();
        const patro = await store.itemStore.addLocation('Patro', praha.id);
        const sklad = await store.itemStore.addLocation('Sklad', praha.id);
        const item = await store.addItem(sklad.id, 'Vozík');
        const run = await service.start(actor('write'), { locationId: praha.id });

        const result = await service.scan(actor('write'), run.id, { code: item.code, locationId: patro.id });

        expect(result).toMatchObject({
          outcome: 'found',
          misplaced: true,
          item: { path: [{ name: 'Centrála Praha' }, { name: 'Sklad' }] },
        });
        // No move: the row stays in the location it was listed in.
        expect(store.state.rows[0]).toMatchObject({ kind: 'expected', locationId: sklad.id });
      });
    });

    describe('an item that is not on the list', () => {
      it('adds it to the run as found elsewhere at the root, remembering where it is registered', async () => {
        const { store, service, clock, actor, praha, users } = await setup();
        const brno = await store.itemStore.addLocation('Centrála Brno');
        const sklad = await store.itemStore.addLocation('Sklad', brno.id);
        const stranger = await store.addItem(sklad.id, 'Pokladní systém');
        const run = await service.start(actor('write'), { locationId: praha.id });
        clock.advance(MINUTE);

        const result = await service.scan(actor('write'), run.id, { code: stranger.code });

        expect(result).toMatchObject({
          outcome: 'found_elsewhere',
          wasMissing: false,
          item: { id: stranger.id, path: [{ name: 'Centrála Brno' }, { name: 'Sklad' }] },
          row: {
            kind: 'elsewhere',
            locationId: praha.id,
            checkedAt: clock.now(),
            checkedBy: users.write,
            method: 'scan',
            registeredPath: [{ name: 'Centrála Brno' }, { name: 'Sklad' }],
          },
        });
        expect(store.state.rows[0]).toMatchObject({ kind: 'elsewhere', registeredLocationId: sklad.id });
        expect(store.state.audit.at(-1)).toMatchObject({
          action: 'check',
          entityId: run.id,
          changes: {
            itemId: { to: stranger.id },
            kind: { from: null, to: 'elsewhere' },
            locationId: { to: praha.id },
            registeredLocationId: { to: sklad.id },
          },
        });
        expect((await service.listItems(actor('read'), run.id)).map((r) => r.itemId)).toEqual([stranger.id]);
        expect((await service.get(actor('read'), run.id)).counts).toMatchObject({ expected: 0, elsewhere: 1 });
      });

      it('records it at the location of the checklist the scanner was opened from', async () => {
        const { store, service, actor, praha } = await setup();
        const patro = await store.itemStore.addLocation('Patro', praha.id);
        const stranger = await store.addItem(null, 'Pokladní systém');
        const run = await service.start(actor('write'), { locationId: praha.id });

        const result = await service.scan(actor('write'), run.id, { code: stranger.code, locationId: patro.id });

        expect(result).toMatchObject({ outcome: 'found_elsewhere', item: { path: [] }, row: { registeredPath: [] } });
        expect(store.state.rows[0]).toMatchObject({ locationId: patro.id, registeredLocationId: null });
        const detail = await service.get(actor('read'), run.id);
        expect(detail.locations).toMatchObject([{ name: 'Patro', total: 0, checked: 0, extra: 1 }]);
      });

      it('takes an item moved into the run by an ordinary edit after the start', async () => {
        const { store, service, actor, praha } = await setup();
        const item = await store.addItem(null, 'Přenosný projektor');
        const run = await service.start(actor('write'), { locationId: praha.id });
        store.itemStore.state.items.find((i) => i.id === item.id)!.locationId = praha.id;

        await expect(service.scan(actor('write'), run.id, { code: item.code })).resolves.toMatchObject({
          outcome: 'found_elsewhere',
          item: { path: [{ name: 'Centrála Praha' }] },
        });
      });

      it('checks a found item again after it was unticked, at the location it is found in now', async () => {
        const { store, service, actor, praha, users } = await setup();
        const patro = await store.itemStore.addLocation('Patro', praha.id);
        const stranger = await store.addItem(null, 'Pokladní systém');
        const run = await service.start(actor('write'), { locationId: praha.id });
        await service.scan(actor('write'), run.id, { code: stranger.code });
        await service.uncheck(actor('write'), run.id, stranger.id);
        expect(await service.listItems(actor('read'), run.id)).toEqual([]);

        const result = await service.scan(actor('write', users.other), run.id, {
          code: stranger.code,
          locationId: patro.id,
        });

        expect(result).toMatchObject({ outcome: 'found_elsewhere', row: { checkedBy: users.other } });
        expect(store.state.rows).toHaveLength(1);
        expect(store.state.rows[0]).toMatchObject({ kind: 'elsewhere', locationId: patro.id });
        expect(store.state.audit.map((e) => e.action)).toEqual(['start', 'check', 'uncheck', 'check']);
      });

      it('checks an item added during the run again after it was unticked, keeping it as added', async () => {
        const { store, service, actor, praha } = await setup();
        const added = await store.addItem(praha.id, 'Nový stůl');
        const run = await service.start(actor('write'), { locationId: praha.id });
        // As the item form will add it (rule 9): created after the start, in the run as new.
        store.state.rows.length = 0;
        store.addRow(run.id, added.id, praha.id, { kind: 'new' });

        await expect(service.scan(actor('write'), run.id, { code: added.code })).resolves.toMatchObject({
          outcome: 'found',
          row: { kind: 'new' },
        });
        expect(store.state.rows).toHaveLength(1);
        expect(store.state.rows[0]).toMatchObject({ kind: 'new', locationId: praha.id });
      });
    });

    describe('nothing to record', () => {
      it('leaves a row that is already checked as it is: the first check wins, who and when are answered', async () => {
        const { store, service, clock, actor, praha, users } = await setup();
        const item = await store.addItem(praha.id);
        const run = await service.start(actor('write'), { locationId: praha.id });
        const first = await service.scan(actor('write'), run.id, { code: item.code });
        clock.advance(5 * MINUTE);
        const auditBefore = store.state.audit.length;

        const second = await service.scan(actor('write', users.other), run.id, { code: item.code });

        expect(first.outcome).toBe('found');
        expect(second).toMatchObject({ outcome: 'already_checked', row: { checkedBy: users.write } });
        expect('row' in first && 'row' in second && second.row).toEqual('row' in first && first.row);
        expect(store.state.audit).toHaveLength(auditBefore);
      });

      it('answers already checked for a found item that is scanned twice', async () => {
        const { store, service, actor, praha, users } = await setup();
        const stranger = await store.addItem(null);
        const run = await service.start(actor('write'), { locationId: praha.id });
        await service.scan(actor('write'), run.id, { code: stranger.code });
        const again = await service.scan(actor('write', users.other), run.id, { code: stranger.code });
        expect(again).toMatchObject({ outcome: 'already_checked', row: { kind: 'elsewhere', checkedBy: users.write } });
        expect(store.state.rows).toHaveLength(1);
      });

      it('reports an archived item and does not count it, listed or not', async () => {
        const { store, service, actor, praha } = await setup();
        const listed = await store.addItem(praha.id, 'Stará tiskárna');
        const stranger = await store.addItem(null, 'Starý server');
        const run = await service.start(actor('write'), { locationId: praha.id });
        for (const item of [listed, stranger]) {
          store.itemStore.state.items.find((i) => i.id === item.id)!.archivedAt = new Date();
        }
        const auditBefore = store.state.audit.length;

        await expect(service.scan(actor('write'), run.id, { code: listed.code })).resolves.toMatchObject({
          outcome: 'archived',
          item: { id: listed.id, name: 'Stará tiskárna' },
        });
        await expect(service.scan(actor('write'), run.id, { code: stranger.code })).resolves.toMatchObject({
          outcome: 'archived',
        });

        expect(store.state.rows).toHaveLength(1);
        expect(store.state.rows[0]!.checkedAt).toBeNull();
        expect(store.state.audit).toHaveLength(auditBefore);
      });

      describe('a run with a scope', () => {
        it('reports an item out of the scope and records nothing, wherever it is registered', async () => {
          const { store, service, actor, praha } = await setup();
          const accounted = await store.addItem(praha.id, 'Konvektomat');
          await store.itemStore.repos.items.replaceExternalIds(accounted.id, [{ source: 'Účetnictví', value: '73-1' }], 'setup');
          const cord = await store.addItem(praha.id, 'Prodlužovačka');
          await store.itemStore.repos.items.replaceExternalIds(cord.id, [{ source: 'Revize ILKO', value: 'S 129' }], 'setup');
          const stranger = await store.addItem(null, 'Bez lokality');
          const run = await service.start(actor('write'), { locationId: praha.id, scopeSource: 'Účetnictví' });
          const auditBefore = store.state.audit.length;

          await expect(service.scan(actor('write'), run.id, { code: cord.code })).resolves.toEqual({
            outcome: 'out_of_scope',
            item: { id: cord.id, code: cord.code, name: 'Prodlužovačka', path: [expect.objectContaining({ name: 'Centrála Praha' })] },
            scopeSource: 'Účetnictví',
          });
          await expect(service.scan(actor('write'), run.id, { code: stranger.code })).resolves.toMatchObject({
            outcome: 'out_of_scope',
            item: { path: [] },
          });

          expect(store.state.rows.map((r) => r.itemId)).toEqual([accounted.id]);
          expect(store.state.audit).toHaveLength(auditBefore);
        });

        it('still checks the list and takes an item of the scope found elsewhere, its source in any case', async () => {
          const { store, service, actor, praha } = await setup();
          const brno = await store.itemStore.addLocation('Centrála Brno');
          const listed = await store.addItem(praha.id, 'Konvektomat');
          await store.itemStore.repos.items.replaceExternalIds(listed.id, [{ source: 'Účetnictví', value: '73-1' }], 'setup');
          const moved = await store.addItem(brno.id, 'Lednice');
          await store.itemStore.repos.items.replaceExternalIds(moved.id, [{ source: 'účetnictví', value: '74-1' }], 'setup');
          const run = await service.start(actor('write'), { locationId: praha.id, scopeSource: 'Účetnictví' });

          await expect(service.scan(actor('write'), run.id, { code: listed.code })).resolves.toMatchObject({ outcome: 'found' });
          await expect(service.scan(actor('write'), run.id, { code: moved.code })).resolves.toMatchObject({
            outcome: 'found_elsewhere',
          });
        });
      });

      it('answers an unknown code and records nothing', async () => {
        const { store, service, actor, praha } = await setup();
        await store.addItem(praha.id);
        const run = await service.start(actor('write'), { locationId: praha.id });
        const auditBefore = store.state.audit.length;

        await expect(service.scan(actor('write'), run.id, { code: 'INV-99999' })).resolves.toEqual({
          outcome: 'unknown_code',
        });

        expect(store.state.rows).toHaveLength(1);
        expect(store.state.rows[0]!.checkedAt).toBeNull();
        expect(store.state.audit).toHaveLength(auditBefore);
      });
    });

    describe('refusals', () => {
      it('refuses an unknown run and a run that has ended, whatever the code', async () => {
        const { store, service, actor, praha } = await setup();
        const item = await store.addItem(praha.id);
        const run = await service.start(actor('write'), { locationId: praha.id });
        await expectCode(service.scan(actor('write'), crypto.randomUUID(), { code: item.code }), 'not_found');

        await service.cancel(actor('write'), run.id, run.version);
        await expectCode(service.scan(actor('write'), run.id, { code: item.code }), 'inventory_closed');
        await expectCode(service.scan(actor('write'), run.id, { code: 'INV-99999' }), 'inventory_closed');
        expect(store.state.rows[0]!.checkedAt).toBeNull();
        expect(store.state.audit.map((e) => e.action)).toEqual(['start', 'cancel']);
      });

      it('refuses a context location that is not in the run, or does not exist', async () => {
        const { store, service, actor, praha } = await setup();
        const brno = await store.itemStore.addLocation('Centrála Brno');
        const above = await store.itemStore.addLocation('Budova A');
        const patro = await store.itemStore.addLocation('Patro', above.id);
        const item = await store.addItem(patro.id);
        const run = await service.start(actor('write'), { locationId: patro.id });

        await expectCode(service.scan(actor('write'), run.id, { code: item.code, locationId: brno.id }), 'location_outside_inventory');
        // The parent of the root is not part of the run either.
        await expectCode(service.scan(actor('write'), run.id, { code: item.code, locationId: above.id }), 'location_outside_inventory');
        await expectCode(service.scan(actor('write'), run.id, { code: item.code, locationId: praha.id }), 'location_outside_inventory');
        await expectCode(service.scan(actor('write'), run.id, { code: item.code, locationId: crypto.randomUUID() }), 'location_not_found');
        expect(store.state.rows[0]!.checkedAt).toBeNull();
      });

      it('accepts the root, a sub-location of any depth and an archived one as the context', async () => {
        const { store, service, actor, praha } = await setup();
        const patro = await store.itemStore.addLocation('Patro', praha.id);
        const zasedacka = await store.itemStore.addLocation('Zasedačka', patro.id);
        const stranger = await store.addItem(null);
        const run = await service.start(actor('write'), { locationId: praha.id });
        store.itemStore.locationStore.state.locations.find((l) => l.id === zasedacka.id)!.archivedAt = new Date();

        for (const locationId of [praha.id, patro.id, zasedacka.id]) {
          await expect(service.scan(actor('write'), run.id, { code: stranger.code, locationId })).resolves.toMatchObject({
            outcome: expect.stringMatching(/found_elsewhere|already_checked/),
          });
        }
      });
    });
  });

  describe('add items', () => {
    it('puts the items created or moved into the subtree since the start on the list, unchecked', async () => {
      const { store, service, actor, praha, users } = await setup();
      const { addLocation } = store.itemStore;
      const patro = await addLocation('Patro', praha.id);
      const oldRoom = await addLocation('Stará dílna', praha.id);
      const brno = await addLocation('Centrála Brno');
      const listed = await store.addItem(praha.id, 'Tiskárna');
      const run = await service.start(actor('write'), { locationId: praha.id });
      store.check(run.id, listed.id, users.write.id);
      const created = await store.addItem(patro.id, 'Projektor');
      const movedIn = await store.addItem(brno.id, 'Lednice');
      store.itemStore.state.items.find((i) => i.id === movedIn.id)!.locationId = praha.id;
      // Not taken: archived, outside the subtree, without a location, in an archived room, or with a row already.
      const archived = await store.addItem(praha.id, 'Vyřazený stůl');
      store.itemStore.state.items.find((i) => i.id === archived.id)!.archivedAt = new Date();
      await store.addItem(brno.id, 'Brněnský stůl');
      await store.addItem(null, 'Bez lokality');
      await store.addItem(oldRoom.id, 'Soustruh');
      store.itemStore.locationStore.state.locations.find((l) => l.id === oldRoom.id)!.archivedAt = new Date();
      const foundBefore = await store.addItem(praha.id, 'Kávovar');
      store.addRow(run.id, foundBefore.id, praha.id, { checkedAt: new Date(), checkedBy: users.write.id, method: 'scan' });

      expect((await service.get(actor('read'), run.id)).addableCount).toBe(2);
      const detail = await service.addItems(actor('write'), run.id);

      expect(detail.addableCount).toBe(0);
      expect(detail.counts).toMatchObject({ expected: 3, checked: 1, elsewhere: 1 });
      const added = store.state.rows.filter((r) => r.itemId === created.id || r.itemId === movedIn.id);
      expect(added).toEqual([
        expect.objectContaining({ itemId: created.id, kind: 'expected', locationId: patro.id, checkedAt: null, outcome: null }),
        expect.objectContaining({ itemId: movedIn.id, kind: 'expected', locationId: praha.id, checkedAt: null, outcome: null }),
      ]);
      expect(store.state.rows.find((r) => r.itemId === foundBefore.id)).toMatchObject({ kind: 'elsewhere' });
      expect(store.state.audit.at(-1)).toMatchObject({
        userId: users.write.id,
        entityType: 'inventory',
        entityId: run.id,
        action: 'add_items',
        changes: { items: { from: null, to: 2 } },
      });
    });

    it('takes only the items with an external ID of the scope, also those that got one since the start', async () => {
      const { store, service, actor, praha } = await setup();
      const run = await service.start(actor('write'), { locationId: praha.id, scopeSource: 'Účetnictví' });
      const numbered = await store.addItem(praha.id, 'Konvektomat');
      await store.itemStore.repos.items.replaceExternalIds(numbered.id, [{ source: 'účetnictví', value: '73-1' }], 'setup');
      const electrician = await store.addItem(praha.id, 'Prodlužovačka');
      await store.itemStore.repos.items.replaceExternalIds(electrician.id, [{ source: 'Revize ILKO', value: 'S 129' }], 'setup');

      expect((await service.get(actor('read'), run.id)).addableCount).toBe(1);
      await service.addItems(actor('write'), run.id);

      expect(store.state.rows.map((r) => r.itemId)).toEqual([numbered.id]);
    });

    it('lets an added item be checked, flagged and exported like the rest of the list', async () => {
      const { store, service, actor, praha } = await setup();
      const run = await service.start(actor('write'), { locationId: praha.id });
      const found = await store.addItem(praha.id, 'Projektor');
      const lost = await store.addItem(praha.id, 'Lednice');
      const untouched = await store.addItem(praha.id, 'Stůl');
      await service.addItems(actor('write'), run.id);

      await service.check(actor('write'), run.id, found.id);
      await service.markMissing(actor('write'), run.id, lost.id);

      const results = Object.fromEntries((await service.exportItems(actor('read'), run.id)).map((r) => [r.itemId, r.result]));
      expect(results).toEqual({ [found.id]: 'found', [lost.id]: 'missing', [untouched.id]: 'not_checked' });
    });

    it('adds nothing and records nothing when the list is complete', async () => {
      const { store, service, actor, praha } = await setup();
      await store.addItem(praha.id, 'Tiskárna');
      const run = await service.start(actor('write'), { locationId: praha.id });
      const auditBefore = store.state.audit.length;

      await expect(service.addItems(actor('write'), run.id)).resolves.toMatchObject({ addableCount: 0 });

      expect(store.state.rows).toHaveLength(1);
      expect(store.state.audit).toHaveLength(auditBefore);
    });

    it('refuses readers, an ended run and an unknown run', async () => {
      const { store, service, users, actor, praha } = await setup();
      const run = await service.start(actor('write'), { locationId: praha.id });
      await store.addItem(praha.id, 'Projektor');

      await expectCode(service.addItems(actor('read', users.read), run.id), 'forbidden');
      await expectCode(service.addItems(actor('write'), '00000000-0000-4000-8000-000000000000'), 'not_found');
      const ended = await service.finish(actor('write'), run.id, run.version);
      expect(ended.addableCount).toBe(0);
      await expectCode(service.addItems(actor('write'), run.id), 'inventory_closed');
      expect(store.state.rows).toHaveLength(0);
    });
  });

  describe('get', () => {
    it('throws not_found for an unknown run', async () => {
      const { service, actor } = await setup();
      await expectCode(service.get(actor('read'), crypto.randomUUID()), 'not_found');
    });

    it('sums up the run: counts, people, who is active now, and each location in Czech path order', async () => {
      const { store, service, clock, actor, praha, users } = await setup();
      const { addLocation } = store.itemStore;
      const names = ['Šatna', 'Sklad', 'Čistírna', 'Chodba', 'Hala'];
      const rooms = await Promise.all(names.map((name) => addLocation(name, praha.id)));
      const hala = rooms[4]!;
      const deep = await addLocation('Regál', hala.id);
      await addLocation('Prázdná', praha.id);
      const items = [];
      for (const room of [...rooms, deep, praha]) items.push(await store.addItem(room.id, `Věc v ${room.name}`));

      const run = await service.start(actor('write'), { locationId: praha.id });
      // 40 minutes ago: Jan checked the first two; 5 minutes ago: Petra checked one.
      clock.advance(-40 * MINUTE);
      store.check(run.id, items[0]!.id, users.other.id, clock.now());
      store.check(run.id, items[1]!.id, users.other.id, clock.now());
      clock.advance(35 * MINUTE);
      store.check(run.id, items[2]!.id, users.read.id, clock.now());
      clock.advance(5 * MINUTE);

      const detail = await service.get(actor('read'), run.id);

      expect(detail.counts).toEqual({ expected: 7, checked: 3, elsewhere: 0, new: 0, missing: 0 });
      expect(detail.participants).toEqual([users.write, users.other, users.read]);
      expect(detail.activeNow).toEqual([users.read]);
      expect(detail.locations.map((l) => [l.name, l.checked, l.total])).toEqual([
        ['Centrála Praha', 0, 1],
        ['Čistírna', 1, 1],
        ['Hala', 0, 1],
        ['Regál', 0, 1],
        ['Chodba', 0, 1],
        ['Sklad', 1, 1],
        ['Šatna', 1, 1],
      ]);
      expect(detail.locations.find((l) => l.name === 'Regál')!.path.map((s) => s.name)).toEqual([
        'Centrála Praha',
        'Hala',
        'Regál',
      ]);
      expect(detail.locations.find((l) => l.name === 'Sklad')!.participants).toEqual([users.other]);
      expect(detail.locations.find((l) => l.name === 'Čistírna')!.participants).toEqual([users.read]);
      expect(detail.locations.find((l) => l.name === 'Hala')!.participants).toEqual([]);
    });

    it('keeps the items found or added apart, so the locations add up to the run', async () => {
      const { store, service, actor, praha } = await setup();
      const patro = await store.itemStore.addLocation('Patro', praha.id);
      const listed = await store.addItem(praha.id, 'Kávovar');
      await store.addItem(patro.id, 'Lednice');
      const stranger = await store.addItem(null, 'Pokladní systém');
      const run = await service.start(actor('write'), { locationId: praha.id });
      await service.check(actor('write'), run.id, listed.id);
      await service.scan(actor('write'), run.id, { code: stranger.code });

      const detail = await service.get(actor('read'), run.id);

      expect(detail.counts).toMatchObject({ expected: 2, checked: 1, elsewhere: 1 });
      expect(detail.locations).toMatchObject([
        { name: 'Centrála Praha', total: 1, checked: 1, extra: 1 },
        { name: 'Patro', total: 1, checked: 0, extra: 0 },
      ]);
      expect(detail.locations.reduce((sum, l) => sum + l.total, 0)).toBe(detail.counts.expected);
      expect(detail.locations.reduce((sum, l) => sum + l.checked, 0)).toBe(detail.counts.checked);
    });

    it('leaves an item archived since the start out of the numbers', async () => {
      const { store, service, actor, praha } = await setup();
      await store.addItem(praha.id, 'Zůstává');
      const gone = await store.addItem(praha.id, 'Vyřazeno');
      const run = await service.start(actor('write'), { locationId: praha.id });
      store.check(run.id, gone.id, run.startedBy!.id);
      store.itemStore.state.items.find((i) => i.id === gone.id)!.archivedAt = new Date();

      const detail = await service.get(actor('read'), run.id);
      expect(detail.counts).toMatchObject({ expected: 1, checked: 0 });
      expect(detail.locations).toMatchObject([{ id: praha.id, total: 1, checked: 0 }]);
    });
  });

  describe('list', () => {
    it('lists runs in progress apart from ended ones, newest first, with totals', async () => {
      const { store, service, clock, actor, praha } = await setup();
      const brno = await store.itemStore.addLocation('Centrála Brno');
      const ostrava = await store.itemStore.addLocation('Centrála Ostrava');
      const first = await service.start(actor('write'), { locationId: praha.id });
      clock.advance(MINUTE);
      const second = await service.start(actor('write'), { locationId: brno.id });
      clock.advance(MINUTE);
      const third = await service.start(actor('write'), { locationId: ostrava.id });
      clock.advance(MINUTE);
      await service.cancel(actor('write'), second.id, second.version);
      clock.advance(MINUTE);
      await service.cancel(actor('write'), first.id, first.version);

      const open = await service.list(actor('read'), { state: 'open' }, { limit: 20 });
      const closed = await service.list(actor('read'), { state: 'closed' }, { limit: 20 });

      expect(open.items.map((r) => r.id)).toEqual([third.id]);
      expect(open.total).toBe(1);
      // Newest end first: the first run was cancelled last.
      expect(closed.items.map((r) => r.id)).toEqual([first.id, second.id]);
      expect(closed.total).toBe(2);
      expect(closed.items[0]).toMatchObject({ status: 'cancelled', path: [{ name: 'Centrála Praha' }] });
    });

    it('pages through runs that ended in the same moment without gaps or repeats', async () => {
      const { store, service, clock, actor } = await setup();
      const ids: string[] = [];
      for (const name of ['A', 'B', 'C', 'D', 'E']) {
        const location = await store.itemStore.addLocation(name);
        ids.push((await service.start(actor('write'), { locationId: location.id })).id);
      }
      clock.advance(MINUTE);
      for (const id of ids) await service.cancel(actor('write'), id, 1);

      const seen: string[] = [];
      let cursor: string | undefined;
      do {
        const page = await service.list(actor('read'), { state: 'closed' }, { limit: 2, cursor });
        seen.push(...page.items.map((r) => r.id));
        cursor = page.nextCursor ?? undefined;
      } while (cursor);

      expect(seen).toHaveLength(5);
      expect(new Set(seen)).toEqual(new Set(ids));
    });

    it('searches the root by name, code and the names above it', async () => {
      const { store, service, actor, praha } = await setup();
      const sklad = await store.itemStore.addLocation('Sklad', praha.id);
      const brno = await store.itemStore.addLocation('Centrála Brno');
      await service.start(actor('write'), { locationId: sklad.id });
      await service.start(actor('write'), { locationId: brno.id });

      const names = async (q: string) =>
        (await service.list(actor('read'), { state: 'open', q }, { limit: 20 })).items.map((r) => r.location.name);
      expect(await names('brno')).toEqual(['Centrála Brno']);
      expect(await names('sklad praha')).toEqual(['Sklad']);
      expect(await names(brno.code)).toEqual(['Centrála Brno']);
      expect(await names('ostrava')).toEqual([]);
    });
  });
});
