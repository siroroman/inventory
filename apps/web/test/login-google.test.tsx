import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { leavePage } from '../src/lib/leave-page.ts';
import { jsonResponse, renderApp, stubApi, unauthenticated } from './helpers.tsx';

vi.mock('../src/lib/leave-page.ts', () => ({ leavePage: vi.fn() }));

const GOOGLE_URL = 'https://accounts.google.com/o/oauth2/v2/auth?client_id=x';

function googleApi(google = true) {
  return stubApi({
    'GET /api/v1/me': () => unauthenticated(),
    'GET /api/v1/sign-in-options': () => jsonResponse({ google }),
    'POST /api/auth/sign-in/social': () => jsonResponse({ url: GOOGLE_URL, redirect: true }),
  });
}

describe('login with Google', () => {
  beforeEach(() => vi.mocked(leavePage).mockClear());

  it('offers Google first and keeps the password form behind a link', async () => {
    googleApi();
    renderApp('/login');
    expect(await screen.findByRole('button', { name: 'Přihlásit se přes Google' })).toBeEnabled();
    expect(screen.queryByLabelText('Heslo')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Přihlásit se e-mailem a heslem' }));
    expect(screen.getByLabelText('Heslo')).toBeInTheDocument();
    expect(screen.getByLabelText('E-mail')).toHaveFocus();
  });

  it('shows only the password form when Google is not configured', async () => {
    googleApi(false);
    renderApp('/login');
    expect(await screen.findByLabelText('Heslo')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Přihlásit se přes Google' })).not.toBeInTheDocument();
  });

  it('leaves for Google, asking to come back to the page that was asked for', async () => {
    const calls = googleApi();
    renderApp('/login?redirect=%2Fitems%3Fq%3Dvrtacka');
    await userEvent.click(await screen.findByRole('button', { name: 'Přihlásit se přes Google' }));
    await waitFor(() => expect(leavePage).toHaveBeenCalledWith(GOOGLE_URL));
    const start = calls.find((call) => call.url.endsWith('/api/auth/sign-in/social'))!;
    expect(await start.json()).toEqual({
      provider: 'google',
      callbackURL: '/items?q=vrtacka',
      errorCallbackURL: '/login?redirect=%2Fitems%3Fq%3Dvrtacka',
    });
    expect(screen.getByRole('button', { name: 'Přesměrovávám na Google…' })).toBeDisabled();
  });

  it('never asks Google to come back to another site', async () => {
    const calls = googleApi();
    renderApp('/login?redirect=%2F%2Fevil.example');
    await userEvent.click(await screen.findByRole('button', { name: 'Přihlásit se přes Google' }));
    await waitFor(() => expect(leavePage).toHaveBeenCalled());
    const start = calls.find((call) => call.url.endsWith('/api/auth/sign-in/social'))!;
    expect(await start.json()).toMatchObject({ callbackURL: '/', errorCallbackURL: '/login' });
  });

  it.each(['signup_disabled', 'unable_to_create_session'])('says that the account has no access after %s', async (code) => {
    googleApi();
    renderApp(`/login?error=${code}`);
    expect(await screen.findByRole('alert')).toHaveTextContent('Tento účet Google nemá do aplikace přístup. Obraťte se na správce.');
  });

  it('says nothing when the person cancelled at Google, and a general message for anything else', async () => {
    googleApi();
    renderApp('/login?error=access_denied');
    expect(await screen.findByRole('button', { name: 'Přihlásit se přes Google' })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('shows a general message for another Google error', async () => {
    googleApi();
    renderApp('/login?error=invalid_code');
    expect(await screen.findByRole('alert')).toHaveTextContent('Přihlášení přes Google se nepovedlo. Zkuste to znovu.');
  });

  it('stays on the page and says so when Google sign-in cannot start', async () => {
    stubApi({
      'GET /api/v1/me': () => unauthenticated(),
      'GET /api/v1/sign-in-options': () => jsonResponse({ google: true }),
      'POST /api/auth/sign-in/social': () => {
        throw new TypeError('Failed to fetch');
      },
    });
    renderApp('/login');
    await userEvent.click(await screen.findByRole('button', { name: 'Přihlásit se přes Google' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Server není dostupný.');
    expect(leavePage).not.toHaveBeenCalled();
  });
});
