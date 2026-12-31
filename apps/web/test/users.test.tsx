import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { jsonResponse, me, renderApp, stubApi } from './helpers.tsx';

const admin = { ...me, role: 'admin' };
const created = '2026-12-01T08:00:00.000Z';
const self = { id: admin.id, email: admin.email, name: admin.name, role: 'admin', isActive: true, signedIn: true, createdAt: created };
const jana = { id: '3f1c2b7a-1d2e-4f5a-8b9c-0d1e2f3a4b5c', email: 'jana@example.test', name: 'Jana Malá', role: 'write', isActive: true, signedIn: true, createdAt: created };
const petr = { id: '7a8b9c0d-1e2f-4a3b-8c4d-5e6f7a8b9c0d', email: 'petr@example.test', name: 'Petr Nový', role: 'read', isActive: true, signedIn: false, createdAt: created };
const olga = { id: '9e8d7c6b-5a4f-4e3d-9c2b-1a0f9e8d7c6b', email: 'olga@example.test', name: 'Olga Stará', role: 'read', isActive: false, signedIn: true, createdAt: created };

const problem = (status: number, code: string) => jsonResponse({ type: 'about:blank', title: code, status, code }, { status, problem: true });

function stubUsers(extra: Parameters<typeof stubApi>[0] = {}) {
  return stubApi({
    'GET /api/v1/me': () => jsonResponse(admin),
    'GET /api/v1/users': () => jsonResponse({ items: [jana, self, olga, petr] }),
    ...extra,
  });
}

const row = (name: string) => screen.getByText(name).closest('li')!;

async function openActions(name: string) {
  await userEvent.click(await screen.findByRole('button', { name: `Akce pro uživatele ${name}` }));
}

describe('users screen', () => {
  it('is reached from the user menu by admins only', async () => {
    stubUsers();
    const { router } = renderApp('/');
    await userEvent.click(await screen.findByRole('button', { name: 'Uživatelské menu' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Uživatelé' }));
    expect(await screen.findByRole('heading', { name: 'Uživatelé' })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/users');
  });

  it('shows no link and no list to anyone else', async () => {
    const calls = stubApi({ 'GET /api/v1/me': () => jsonResponse(me) });
    renderApp('/users');
    expect(await screen.findByText('Uživatele spravuje jen správce.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Přidat uživatele' })).not.toBeInTheDocument();
    expect(calls.some((call) => call.url.endsWith('/api/v1/users'))).toBe(false);
    await userEvent.click(screen.getByRole('button', { name: 'Uživatelské menu' }));
    expect(screen.queryByRole('menuitem', { name: 'Uživatelé' })).not.toBeInTheDocument();
  });

  it('lists the users with their role and status; the own row is marked and has no menu', async () => {
    stubUsers();
    renderApp('/users');
    expect(await screen.findByText('Jana Malá')).toBeInTheDocument();
    expect(screen.getByText('4 uživatelé · 1 čeká na první přihlášení')).toBeInTheDocument();
    expect(within(row('Jana Malá')).getByText('Aktivní')).toBeInTheDocument();
    expect(within(row('Petr Nový')).getByText('Čeká na první přihlášení')).toBeInTheDocument();
    expect(within(row('Olga Stará')).getByText('Deaktivován')).toBeInTheDocument();
    expect(within(row('Anna Nováková')).getByText('Vy')).toBeInTheDocument();
    expect(within(row('Anna Nováková')).queryByRole('button')).not.toBeInTheDocument();
  });

  it('adds a user: checks the fields, sends a lower-cased email and says how to sign in', async () => {
    let body: unknown;
    stubUsers({
      'POST /api/v1/users': async (request) => {
        body = await request.json();
        return jsonResponse({ ...petr, id: '1b2c3d4e-5f6a-4b7c-8d9e-0f1a2b3c4d5e', email: 'eva@example.test', name: 'Eva Bílá', role: 'write' }, { status: 201 });
      },
    });
    renderApp('/users');
    await userEvent.click(await screen.findByRole('button', { name: 'Přidat uživatele' }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Přidat' }));
    expect(within(dialog).getByText('Zadejte platný e-mail.')).toBeInTheDocument();
    expect(within(dialog).getByText('Zadejte jméno.')).toBeInTheDocument();

    await userEvent.type(within(dialog).getByLabelText('E-mail'), ' Eva@Example.test ');
    await userEvent.type(within(dialog).getByLabelText('Jméno'), 'Eva Bílá');
    await userEvent.selectOptions(within(dialog).getByLabelText('Role'), 'write');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Přidat' }));

    expect(await within(dialog).findByText('Uživatel přidán')).toBeInTheDocument();
    expect(within(dialog).getByText('eva@example.test')).toBeInTheDocument();
    expect(body).toEqual({ email: 'eva@example.test', name: 'Eva Bílá', role: 'write' });
  });

  it('shows a taken email at the field', async () => {
    stubUsers({ 'POST /api/v1/users': () => problem(409, 'email_taken') });
    renderApp('/users');
    await userEvent.click(await screen.findByRole('button', { name: 'Přidat uživatele' }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.type(within(dialog).getByLabelText('E-mail'), 'jana@example.test');
    await userEvent.type(within(dialog).getByLabelText('Jméno'), 'Jana');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Přidat' }));
    expect(await within(dialog).findByText('Uživatel s tímto e-mailem už existuje.')).toBeInTheDocument();
    expect(within(dialog).getByLabelText('E-mail')).toHaveAttribute('aria-invalid', 'true');
  });

  it('changes the role from the row menu', async () => {
    let body: unknown;
    stubUsers({
      [`PATCH /api/v1/users/${jana.id}`]: async (request) => {
        body = await request.json();
        return jsonResponse({ ...jana, role: 'admin' });
      },
    });
    renderApp('/users');
    await openActions('Jana Malá');
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Správce' }));
    await waitFor(() => expect(within(row('Jana Malá')).getByText('Správce')).toBeInTheDocument());
    expect(body).toEqual({ role: 'admin' });
  });

  it('asks before deactivating, then deactivates', async () => {
    let body: unknown;
    stubUsers({
      [`PATCH /api/v1/users/${jana.id}`]: async (request) => {
        body = await request.json();
        return jsonResponse({ ...jana, isActive: false });
      },
    });
    renderApp('/users');
    await openActions('Jana Malá');
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Deaktivovat' }));
    const confirm = await screen.findByRole('alertdialog');
    expect(within(confirm).getByText('Deaktivovat uživatele Jana Malá?')).toBeInTheDocument();
    await userEvent.click(within(confirm).getByRole('button', { name: 'Deaktivovat' }));
    await waitFor(() => expect(body).toEqual({ isActive: false }));
  });

  it('offers removal only for a user who never signed in', async () => {
    const calls = stubUsers({ [`DELETE /api/v1/users/${petr.id}`]: () => new Response(null, { status: 204 }) });
    renderApp('/users');
    await openActions('Jana Malá');
    expect(screen.queryByRole('menuitem', { name: 'Odebrat' })).not.toBeInTheDocument();
    await userEvent.keyboard('{Escape}');

    await openActions('Petr Nový');
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Odebrat' }));
    await userEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Odebrat' }));
    await waitFor(() => expect(calls.some((call) => call.method === 'DELETE' && call.url.endsWith(`/users/${petr.id}`))).toBe(true));
  });

  it('activates a deactivated user without asking', async () => {
    let body: unknown;
    stubUsers({
      [`PATCH /api/v1/users/${olga.id}`]: async (request) => {
        body = await request.json();
        return jsonResponse({ ...olga, isActive: true });
      },
    });
    renderApp('/users');
    await openActions('Olga Stará');
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Aktivovat' }));
    await waitFor(() => expect(within(row('Olga Stará')).getByText('Aktivní')).toBeInTheDocument());
    expect(body).toEqual({ isActive: true });
  });
});
