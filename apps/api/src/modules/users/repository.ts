import { asc, eq, exists, sql } from 'drizzle-orm';
import type { Role } from '../../auth/roles.ts';
import type { DbExecutor } from '../../db/client.ts';
import { account, session, user } from '../../db/schema/index.ts';

/** A user row and whether they have signed in at least once (have an account: Google or password). */
export type User = typeof user.$inferSelect & { signedIn: boolean };

export type NewUser = { email: string; name: string; role: Role };

/** A row of `user` has an account once a sign-in linked one (Google) or the seed set a password. */
const hasAccount = (db: DbExecutor) =>
  sql<boolean>`${exists(db.select({ one: sql`1` }).from(account).where(eq(account.userId, user.id)))}`;

// Better Auth creates accounts and sessions; this covers what the admin screens change.
export function createUserRepository(db: DbExecutor) {
  const withSignedIn = () => db.select({ row: user, signedIn: hasAccount(db) }).from(user);
  const flatten = ({ row, signedIn }: { row: typeof user.$inferSelect; signedIn: boolean }): User => ({ ...row, signedIn });

  async function findById(id: string): Promise<User | undefined> {
    const [found] = await withSignedIn().where(eq(user.id, id));
    return found && flatten(found);
  }

  return {
    findById,

    /** Case-insensitive, like the unique index on email. */
    async findByEmail(email: string): Promise<User | undefined> {
      const [found] = await withSignedIn().where(sql`lower(${user.email}) = lower(${email})`);
      return found && flatten(found);
    },

    /** All users by name (Czech collation). Up to ~10 users, so no paging. */
    async list(): Promise<User[]> {
      const rows = await withSignedIn().orderBy(asc(user.name), asc(user.id));
      return rows.map(flatten);
    },

    /**
     * A user with no account yet: the first Google sign-in with this address links one. The email
     * is expected lower-cased (the shared schema does it), like Better Auth stores it. The admin
     * vouches for the address, so it is stored as verified: Better Auth links a Google account only
     * to a user with a verified email (`account_not_linked` otherwise).
     */
    async create(input: NewUser): Promise<User> {
      const [row] = await db.insert(user).values({ ...input, emailVerified: true }).returning();
      return { ...row!, signedIn: false };
    },

    async setRole(id: string, role: Role): Promise<User | undefined> {
      const [row] = await db.update(user).set({ role }).where(eq(user.id, id)).returning({ id: user.id });
      return row && findById(row.id);
    },

    /** Deactivating does not end sessions by itself; the service also calls deleteSessions. */
    async setActive(id: string, isActive: boolean): Promise<User | undefined> {
      const [row] = await db.update(user).set({ isActive }).where(eq(user.id, id)).returning({ id: user.id });
      return row && findById(row.id);
    },

    /**
     * Removes a user who never signed in; one who has an account is kept. The API's role has no
     * DELETE on "user", so this goes through the one function that may (migration 0043).
     * Returns whether a row went.
     */
    async deleteNeverSignedIn(id: string): Promise<boolean> {
      const result = await db.execute<{ deleted: boolean }>(sql`select delete_never_signed_in_user(${id}) as deleted`);
      return result.rows[0]?.deleted === true;
    },

    /** Signs the user out everywhere. Returns how many sessions ended. */
    async deleteSessions(userId: string): Promise<number> {
      const rows = await db.delete(session).where(eq(session.userId, userId)).returning({ id: session.id });
      return rows.length;
    },
  };
}

export type UserRepository = ReturnType<typeof createUserRepository>;
