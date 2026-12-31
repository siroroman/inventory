import { type Actor, assertRole, type Role } from '../../auth/roles.ts';
import type { DbExecutor } from '../../db/client.ts';
import type { Transact } from '../../db/transaction.ts';
import { DomainError } from '../../errors.ts';
import { type AuditRepository, createAuditRepository } from '../audit/repository.ts';
import { createUserRepository, type NewUser, type User, type UserRepository } from './repository.ts';

export type UserRepos = { users: UserRepository; audit: AuditRepository };

export const userRepos = (db: DbExecutor): UserRepos => ({
  users: createUserRepository(db),
  audit: createAuditRepository(db),
});

export type UserDeps = { repos: UserRepos; transact: Transact<UserRepos> };

/** Whether someone other than `excludeId` can still administer the app. */
function hasOtherActiveAdmin(users: User[], excludeId: string): boolean {
  return users.some((u) => u.id !== excludeId && u.isActive && u.role === 'admin');
}

/** Managing users is admin-only. Better Auth owns sign-in; this covers what the admin screens change. */
export function createUserService({ repos, transact }: UserDeps) {
  /** Shared by role and active changes: the target must exist, must not be the actor, and must not be the last active admin. */
  async function loadTarget(r: UserRepos, actor: Actor, id: string, losesAdmin: (user: User) => boolean): Promise<User> {
    if (id === actor.id) throw new DomainError('cannot_modify_self');
    const target = await r.users.findById(id);
    if (!target) throw new DomainError('not_found');
    if (target.isActive && target.role === 'admin' && losesAdmin(target)) {
      if (!hasOtherActiveAdmin(await r.users.list(), id)) throw new DomainError('last_admin');
    }
    return target;
  }

  return {
    async list(actor: Actor): Promise<User[]> {
      assertRole(actor, 'admin');
      return repos.users.list();
    },

    /**
     * Adds a person, who then signs in with the Google account of that address (SPEC §2): no email
     * is sent. An address that already has a user (any case) is rejected; the unique index on
     * `user.email` backs the check against a race.
     */
    async create(actor: Actor, input: NewUser): Promise<User> {
      assertRole(actor, 'admin');
      return transact(async (r) => {
        if (await r.users.findByEmail(input.email)) throw new DomainError('email_taken');
        const created = await r.users.create(input);
        await r.audit.record({
          userId: actor.id,
          entityType: 'user',
          entityId: created.id,
          action: 'create',
          changes: {
            email: { from: null, to: created.email },
            name: { from: null, to: created.name },
            role: { from: null, to: created.role },
          },
        });
        return created;
      });
    },

    /**
     * Removes for good a user who never signed in (added by mistake). Anyone who did is the author
     * of records and audit entries and is deactivated instead (`user_signed_in`).
     */
    async remove(actor: Actor, id: string): Promise<void> {
      assertRole(actor, 'admin');
      await transact(async (r) => {
        if (id === actor.id) throw new DomainError('cannot_modify_self');
        const target = await r.users.findById(id);
        if (!target) throw new DomainError('not_found');
        if (target.signedIn || !(await r.users.deleteNeverSignedIn(id))) throw new DomainError('user_signed_in');
        await r.audit.record({
          userId: actor.id,
          entityType: 'user',
          entityId: id,
          action: 'delete',
          changes: {
            email: { from: target.email, to: null },
            name: { from: target.name, to: null },
            role: { from: target.role, to: null },
          },
        });
      });
    },

    async changeRole(actor: Actor, id: string, role: Role): Promise<User> {
      assertRole(actor, 'admin');
      return transact(async (r) => {
        const target = await loadTarget(r, actor, id, () => role !== 'admin');
        if (target.role === role) return target;
        const updated = await r.users.setRole(id, role);
        if (!updated) throw new DomainError('not_found');
        await r.audit.record({
          userId: actor.id,
          entityType: 'user',
          entityId: id,
          action: 'update',
          changes: { role: { from: target.role, to: role } },
        });
        return updated;
      });
    },

    /** Deactivating also ends every session, so it takes effect immediately. */
    async setActive(actor: Actor, id: string, isActive: boolean): Promise<User> {
      assertRole(actor, 'admin');
      return transact(async (r) => {
        const target = await loadTarget(r, actor, id, () => !isActive);
        if (target.isActive === isActive) return target;
        const updated = await r.users.setActive(id, isActive);
        if (!updated) throw new DomainError('not_found');
        if (!isActive) await r.users.deleteSessions(id);
        await r.audit.record({
          userId: actor.id,
          entityType: 'user',
          entityId: id,
          action: 'update',
          changes: { isActive: { from: target.isActive, to: isActive } },
        });
        return updated;
      });
    },
  };
}

export type UserService = ReturnType<typeof createUserService>;
