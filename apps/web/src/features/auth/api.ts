import { type QueryClient, queryOptions } from '@tanstack/react-query';
import { ApiError, api, unwrap } from '@/lib/api';
import { safeRedirect } from './redirect';

/** The signed-in user. Its query is the session: a 401 here means "not signed in". */
export const meQueryOptions = queryOptions({
  queryKey: ['me'],
  queryFn: () => unwrap(api.api.v1.me.$get()),
});

/**
 * The signed-in user, from the cache while it is fresh (30 s) and from the server after that, so
 * an expired or deactivated session is noticed on the next navigation. No retries: the caller is
 * a route guard, and its error screen has a retry button.
 */
export function currentUser(queryClient: QueryClient) {
  return queryClient.fetchQuery({ ...meQueryOptions, retry: false });
}

/**
 * Better Auth answers `{ code, message }`, not problem+json, so these two calls do not go through
 * `unwrap`. A wrong password and a deactivated account are both 401 and differ only by `code`.
 */
async function authRequest(path: string, body: unknown): Promise<void> {
  let res: Response;
  try {
    res = await fetch(`/api/auth/${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch {
    throw new ApiError('network', 0);
  }
  if (res.ok) return;

  const { code } = (await res.json().catch(() => ({}))) as { code?: unknown };
  if (res.status === 429) throw new ApiError('rate_limited', res.status);
  if (res.status === 401 && code === 'FAILED_TO_CREATE_SESSION') {
    throw new ApiError('no_access', res.status);
  }
  if (res.status === 401) throw new ApiError('invalid_credentials', res.status);
  throw new ApiError('unexpected', res.status);
}

/** What the login page offers; a failure counts as "Google not configured" (the password form shows). */
export const signInOptionsQueryOptions = queryOptions({
  queryKey: ['sign-in-options'],
  queryFn: () => unwrap(api.api.v1['sign-in-options'].$get()),
  staleTime: Number.POSITIVE_INFINITY,
});

/**
 * Starts Google sign-in and returns Google's page to go to. Better Auth brings the browser back to
 * `redirectTo` (a same-site path, see `safeRedirect`), or to the login page with `?error=`.
 */
export async function signInWithGoogle(redirectTo: string | undefined): Promise<string> {
  const back = safeRedirect(redirectTo);
  let res: Response;
  try {
    res = await fetch('/api/auth/sign-in/social', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        provider: 'google',
        callbackURL: back,
        errorCallbackURL: back === '/' ? '/login' : `/login?${new URLSearchParams({ redirect: back })}`,
      }),
    });
  } catch {
    throw new ApiError('network', 0);
  }
  if (res.status === 429) throw new ApiError('rate_limited', res.status);
  const body = (await res.json().catch(() => ({}))) as { url?: unknown };
  if (!res.ok || typeof body.url !== 'string') throw new ApiError('unexpected', res.status);
  return body.url;
}

export function signIn(credentials: { email: string; password: string }) {
  return authRequest('sign-in/email', credentials);
}

export function signOut() {
  return authRequest('sign-out', {});
}
