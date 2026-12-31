import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { Actor } from '../../../src/auth/roles.ts';
import { transactor } from '../../../src/db/transaction.ts';
import { session, user } from '../../../src/db/schema/index.ts';
import { createUserService, userRepos } from '../../../src/modules/users/service.ts';
import { useTestDb } from '../../helpers/db.ts';
import { insertUser } from '../../helpers/factories.ts';
import { insertUserWithPassword } from '../../helpers/app.ts';
import { expectCode } from '../../helpers/service-errors.ts';

// The rules are unit-tested with fakes; this checks the wiring against a real database.
describe('user service with the database', () => {
  const t = useTestDb();

  async function setup() {
    const admin = await insertUser(t().app, { name: 'Adam Admin', role: 'admin' });
    const actor: Actor = { id: admin.id, role: 'admin' };
    const service = createUserService({
      repos: userRepos(t().app),
      transact: transactor(t().app, userRepos),
    });
    const addSession = (userId: string) =>
      t().app.insert(session).values({ userId, token: randomUUID(), expiresAt: new Date(Date.now() + 3_600_000), updatedAt: new Date() });
    return { actor, service, repos: userRepos(t().app), addSession };
  }

  it('changes roles and activity, ending sessions on deactivation, with audit entries', async () => {
    const { actor, service, repos, addSession } = await setup();
    const jana = await insertUser(t().app, { role: 'read' });
    await addSession(jana.id);
    await addSession(jana.id);

    await service.changeRole(actor, jana.id, 'write');
    await service.setActive(actor, jana.id, false);

    expect(await t().app.select().from(session)).toEqual([]);
    expect(await repos.users.findById(jana.id)).toMatchObject({ role: 'write', isActive: false });
    const history = await repos.audit.list({ entityType: 'user', entityId: jana.id }, { limit: 10 });
    expect(history.items.map((e) => e.changes)).toEqual([
      { isActive: { from: true, to: false } },
      { role: { from: 'read', to: 'write' } },
    ]);
  });

  it('protects the last active admin', async () => {
    const { actor, service } = await setup();
    const stale: Actor = { id: randomUUID(), role: 'admin' };
    await expectCode(service.setActive(stale, actor.id, false), 'last_admin');
    await expectCode(service.changeRole(stale, actor.id, 'read'), 'last_admin');
    expect((await t().app.select().from(user)).find((u) => u.id === actor.id)).toMatchObject({ role: 'admin', isActive: true });
  });

  it('adds a user who has not signed in, removes them, and audits both', async () => {
    const { actor, service, repos } = await setup();
    const created = await service.create(actor, { email: 'jana@example.test', name: 'Jana Nováková', role: 'write' });
    expect(created).toMatchObject({ email: 'jana@example.test', role: 'write', signedIn: false });
    expect(await repos.users.findById(created.id)).toMatchObject({ signedIn: false });
    await expectCode(service.create(actor, { email: 'JANA@example.test', name: 'Jiná', role: 'read' }), 'email_taken');

    await service.remove(actor, created.id);
    expect(await repos.users.findById(created.id)).toBeUndefined();
    const history = await repos.audit.list({ entityType: 'user', entityId: created.id }, { limit: 10 });
    expect(history.items.map((e) => e.action)).toEqual(['delete', 'create']);
  });

  it('tells who has signed in and keeps them on remove', async () => {
    const { actor, service, repos } = await setup();
    const jana = await insertUserWithPassword(t().app, { role: 'read' });
    expect((await repos.users.list()).find((u) => u.id === jana.id)).toMatchObject({ signedIn: true });
    await expectCode(service.remove(actor, jana.id), 'user_signed_in');
    expect(await repos.users.findById(jana.id)).toMatchObject({ signedIn: true });
  });
});
