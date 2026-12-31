import { useMutation } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { leavePage } from '@/lib/leave-page';
import { problemMessage } from '@/lib/problem';
import { signInWithGoogle } from './api';

/** Google's "G", in its own colours (Google's sign-in branding asks for it unchanged). */
function GoogleMark() {
  return (
    <svg aria-hidden viewBox="0 0 48 48" className="size-5">
      <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
      <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
      <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
      <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
    </svg>
  );
}

/**
 * "Přihlásit se přes Google": the way in for people (SPEC §2). The browser leaves for Google and
 * comes back to `redirectTo`, or to the login page with `?error=` when Google sign-in fails.
 */
export function GoogleSignIn({ redirectTo }: { redirectTo: string | undefined }) {
  const { t } = useTranslation();
  const start = useMutation({
    mutationFn: () => signInWithGoogle(redirectTo),
    meta: { silentError: true },
    onSuccess: (url) => leavePage(url),
  });
  // Success leaves the page; until it does, the button stays busy.
  const busy = start.isPending || start.isSuccess;
  return (
    <div className="flex flex-col gap-3">
      <Button type="button" variant="outline" disabled={busy} onClick={() => start.mutate()}>
        <GoogleMark />
        {busy ? t('auth.google.starting') : t('auth.google.submit')}
      </Button>
      {start.isError && (
        <p role="alert" className="rounded-md bg-danger-soft px-3 py-2.5 text-sm text-destructive">
          {problemMessage(start.error)}
        </p>
      )}
    </div>
  );
}
