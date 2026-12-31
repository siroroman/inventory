import { userSchema } from '@inventory/shared';
import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { account, session } from '../../src/db/schema/index.ts';
import { BASE_URL, createTestApp, loginAs } from '../helpers/app.ts';
import { useTestDb } from '../helpers/db.ts';
import { api, expectJson } from '../helpers/http.ts';

const db = useTestDb();
const google = { clientId: 'client-id', clientSecret: 'secret' };

const base64url = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');

/** Google's token endpoint answering for `email`. The callback only decodes the ID token it gets from there. */
function stubGoogle(email: string) {
  const now = Math.floor(Date.now() / 1000);
  const idToken = [
    base64url({ alg: 'RS256', kid: 'test' }),
    base64url({ iss: 'https://accounts.google.com', aud: google.clientId, sub: `google-${email}`, email, email_verified: true, name: 'Jana z Google', iat: now, exp: now + 3600 }),
    'signature',
  ].join('.');
  vi.stubGlobal('fetch', async () => Response.json({ access_token: 'access', id_token: idToken, token_type: 'Bearer', expires_in: 3600 }));
}

/** The whole round trip as the browser makes it: start, then Google sends it back to the callback. */
async function signInWithGoogle(app: ReturnType<typeof createTestApp>['app'], email: string) {
  const start = await app.request('/api/auth/sign-in/social', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: BASE_URL },
    body: JSON.stringify({ provider: 'google', callbackURL: '/items', errorCallbackURL: '/login' }),
  });
  const { url } = (await start.json()) as { url: string };
  const state = new URL(url).searchParams.get('state')!;
  const cookie = start.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  stubGoogle(email);
  return app.request(`/api/auth/callback/google?${new URLSearchParams({ code: 'code', state })}`, { headers: { cookie } });
}

describe('signing in with Google', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('lets in a user an admin added, and links the Google account to them', async () => {
    const { app } = createTestApp(db().app, { google });
    const admin = api(app, (await loginAs(app, db().app, 'admin')).headers);
    const added = await expectJson(await admin.post('/users', { email: 'jana@example.test', name: 'Jana', role: 'write' }), 201, userSchema);

    const res = await signInWithGoogle(app, 'jana@example.test');

    expect(res.headers.get('location')).toBe('/items');
    expect(await db().app.select().from(account).where(eq(account.userId, added.id))).toHaveLength(1);
    expect(await db().app.select().from(session).where(eq(session.userId, added.id))).toHaveLength(1);
  });

  it('turns away a Google account nobody added', async () => {
    const { app } = createTestApp(db().app, { google });

    const res = await signInWithGoogle(app, 'cizi@example.test');

    expect(res.headers.get('location')).toBe('/login?error=signup_disabled');
    expect(await db().app.select().from(account)).toEqual([]);
  });
});
