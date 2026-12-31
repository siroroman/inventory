import { createFileRoute, redirect } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { z } from 'zod';
import { AppLogo } from '@/components/app-logo';
import { Button } from '@/components/ui/button';
import { currentUser, signInOptionsQueryOptions } from '@/features/auth/api';
import { GoogleSignIn } from '@/features/auth/google-sign-in';
import { LoginForm } from '@/features/auth/login-form';
import { safeRedirect } from '@/features/auth/redirect';

export const Route = createFileRoute('/login')({
  // `redirect` is where to go after signing in; a value that is not a string is ignored.
  // `error` is set by Better Auth when Google sign-in fails and it comes back here.
  validateSearch: z.object({
    redirect: z.string().optional().catch(undefined),
    error: z.string().optional().catch(undefined),
  }),
  // Someone who is already signed in has no business here. If the check fails for any reason the
  // form is shown: signing in is what fixes it. Sent here by the route guard, the session was just
  // found missing, so there is nothing to ask again (one request less before the form shows).
  beforeLoad: async ({ context, search, location }) => {
    if (location.state.anonymous) return;
    const user = await currentUser(context.queryClient).catch(() => undefined);
    if (user) throw redirect({ href: safeRedirect(search.redirect) });
  },
  // Known before the page shows, so the Google button and the password form do not swap places.
  loader: ({ context }) =>
    context.queryClient.ensureQueryData(signInOptionsQueryOptions).catch(() => ({ google: false })),
  component: LoginPage,
});

/**
 * Why Google sign-in came back here. A missing user (`signup_disabled`) and a deactivated one (the
 * session hook refuses: `unable_to_create_session`) both have no access; the person cancelling at
 * Google (`access_denied`) needs no message.
 */
function googleError(code: string | undefined): 'auth.google.noAccess' | 'auth.google.failed' | null {
  if (!code || code === 'access_denied') return null;
  if (['signup_disabled', 'unable_to_create_session', 'FAILED_TO_CREATE_SESSION'].includes(code)) return 'auth.google.noAccess';
  return 'auth.google.failed';
}

/**
 * Google is how people sign in (SPEC §2); email and password stay for the test accounts, behind a
 * link so the page shows one clear way in.
 */
function GoogleFirst({ redirectTo, error }: { redirectTo: string | undefined; error: string | undefined }) {
  const { t } = useTranslation();
  const [withPassword, setWithPassword] = useState(false);
  const message = googleError(error);
  // The link that opened the form is gone: carry the keyboard focus on to its first field.
  useEffect(() => {
    if (withPassword) document.getElementById('email')?.focus();
  }, [withPassword]);
  return (
    <div className="flex flex-col gap-5">
      <p className="text-sm text-muted-foreground">{t('auth.google.hint')}</p>
      {message && (
        <p role="alert" className="rounded-md bg-danger-soft px-3 py-2.5 text-sm text-destructive">
          {t(message)}
        </p>
      )}
      <GoogleSignIn redirectTo={redirectTo} />
      <div className="flex items-center gap-3 text-sm text-muted-foreground">
        <span className="h-px flex-1 bg-border" />
        {t('auth.or')}
        <span className="h-px flex-1 bg-border" />
      </div>
      {withPassword ? (
        <LoginForm redirectTo={redirectTo} />
      ) : (
        <Button type="button" variant="link" className="self-center" onClick={() => setWithPassword(true)}>
          {t('auth.usePassword')}
        </Button>
      )}
    </div>
  );
}

/**
 * One layout, two looks. On a phone the logo and name sit above the form. From 1024 px the brand
 * block becomes the dark panel on the right (it comes first in the DOM, `flex-row-reverse` moves
 * it) and the form fills the left side under its own "Přihlášení" heading.
 */
function LoginPage() {
  const { t } = useTranslation();
  const { redirect, error } = Route.useSearch();
  const { google } = Route.useLoaderData();
  return (
    <div className="flex min-h-dvh flex-col justify-center gap-7 bg-background p-8 lg:flex-row-reverse lg:gap-0 lg:p-0">
      <div className="flex flex-col items-center gap-3 text-center lg:w-110 lg:shrink-0 lg:items-start lg:justify-center lg:gap-4 lg:bg-panel lg:p-14 lg:text-left lg:text-panel-foreground">
        <AppLogo className="size-14 rounded-[14px] lg:size-12 lg:rounded-xl" />
        <h1 className="text-xl font-semibold lg:text-[26px]">{t('app.name')}</h1>
        <p className="hidden text-[15px] leading-normal text-panel-muted lg:block">{t('auth.tagline')}</p>
      </div>
      <main className="flex w-full flex-col items-center lg:flex-1 lg:justify-center lg:p-12">
        <div className="flex w-full max-w-95 flex-col gap-5">
          <h2 className="hidden text-[22px] font-semibold lg:block">{t('auth.title')}</h2>
          {google ? <GoogleFirst redirectTo={redirect} error={error} /> : <LoginForm redirectTo={redirect} />}
        </div>
      </main>
    </div>
  );
}
