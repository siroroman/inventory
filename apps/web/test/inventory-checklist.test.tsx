import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { inventoryItemsQueryOptions } from '../src/features/inventories/api.ts';
import { inventory, inventoryLocation, inventoryRow, person, ref } from './fixtures.ts';
import { jsonResponse, me, renderApp, stubApi, stubTouchScreen } from './helpers.tsx';

const runId = '5d9e2a63-8b5c-4e7a-9f1b-0a2c3d4e5f60';
const root = ref('LOC-001', 'Centrála Praha');
const floor = ref('LOC-010', 'Přízemí výroba');
const kitchen = ref('LOC-019', '0.19 – Teplá kuchyně');
const roman = person('Roman Siro');
const jan = person('Jan Novák');
const checklistUrl = `/inventories/${runId}/locations/${kitchen.id}`;

const problem = (status: number, code: string) =>
  jsonResponse({ type: 'about:blank', title: code, status, code }, { status, problem: true });

type Row = ReturnType<typeof inventoryRow>;
type Person = ReturnType<typeof person>;
type Handler = Parameters<typeof stubApi>[0][string];

let sequence = 0;
const row = (name: string, over: Record<string, unknown> = {}): Row =>
  inventoryRow({ name, code: `INV-${String(++sequence).padStart(5, '0')}`, locationId: kitchen.id, ...over });
const done = (by: Person, at = '2026-10-03T08:42:00.000Z', method = 'scan') => ({ checkedAt: at, checkedBy: by, method });
/** Eight checked rows, a minute apart, the last of them the newest. */
const manyChecked = () =>
  Array.from({ length: 8 }, (_, n) => row(`Hotová věc ${n + 1}`, done(roman, `2026-10-03T08:0${n}:00.000Z`)));

type Options = {
  /** Where to open the checklist; by default the kitchen's. */
  url?: string;
  role?: string;
  run?: Record<string, unknown>;
  /** The numbers of the location; by default they are counted from the rows (the list, and the finds apart). */
  numbers?: { total: number; checked: number; extra?: number; missing?: number };
  /** Answers a tick; `apply` stores it (by Roman, or by whoever is passed) and returns the row. */
  check?: (row: Row, apply: (by?: Person) => Response) => Response | Promise<Response>;
  uncheck?: (row: Row, apply: () => Response) => Response | Promise<Response>;
  /** Answers a flag as missing; `apply` stores it (or the given change instead) and returns the row. */
  flag?: (row: Row, apply: (change?: Record<string, unknown>) => Response) => Response | Promise<Response>;
  unflag?: (row: Row, apply: () => Response) => Response | Promise<Response>;
  /** Answers a note; `apply` stores the note the request carried and returns the row. */
  note?: (row: Row, apply: () => Promise<Response>) => Response | Promise<Response>;
  items?: Handler;
};

/** A run with one location, `kitchen`, whose rows are `rows`; the API keeps what is ticked. */
function openChecklist(rows: Row[], options: Options = {}) {
  const state = { rows: [...rows] };
  const routes: Record<string, Handler> = {
    'GET /api/v1/me': () => jsonResponse({ ...me, role: options.role ?? 'write' }),
    [`GET /api/v1/inventories/${runId}`]: () => {
      const listed = state.rows.filter((r) => r.kind === 'expected');
      const found = state.rows.filter((r) => r.kind !== 'expected' && r.checkedAt);
      const { total, checked: count, extra = 0, missing = 0 } = options.numbers ?? {
        total: listed.length,
        checked: listed.filter((r) => r.checkedAt).length,
        extra: found.length,
        missing: listed.filter((r) => r.missing && !r.checkedAt).length,
      };
      return jsonResponse(
        inventory({
          id: runId,
          location: root,
          path: [root],
          locations: [
            inventoryLocation({ ...kitchen, path: [root, floor, kitchen], total, checked: count, extra, missing, participants: [roman, jan] }),
          ],
          ...options.run,
        }),
      );
    },
    [`GET /api/v1/inventories/${runId}/items`]: options.items ?? (() => jsonResponse({ items: state.rows })),
  };
  const apply = (target: Row, change: Record<string, unknown>) => {
    const next = { ...target, ...change };
    const gone = next.kind !== 'expected' && !next.checkedAt;
    // An item found elsewhere drops out once unticked (the API keeps its record) and is back when ticked again.
    const present = state.rows.some((r) => r.id === target.id);
    state.rows = gone
      ? state.rows.filter((r) => r.id !== target.id)
      : present
        ? state.rows.map((r) => (r.id === target.id ? next : r))
        : [...state.rows, next];
    return jsonResponse(next);
  };
  for (const r of rows) {
    // A check takes the flag as missing back, as the API does.
    const ticked = (by: Person = roman) => apply(r, { ...done(by, new Date().toISOString(), 'manual'), missing: false });
    const cleared = () => apply(r, { checkedAt: null, checkedBy: null, method: null });
    const flagged = (change: Record<string, unknown> = { missing: true }) => apply(r, change);
    const unflagged = () => apply(r, { missing: false });
    const item = `POST /api/v1/inventories/${runId}/items/${r.id}`;
    routes[`${item}/check`] = () => (options.check ? options.check(r, ticked) : ticked());
    routes[`${item}/uncheck`] = () => (options.uncheck ? options.uncheck(r, cleared) : cleared());
    routes[`${item}/mark-missing`] = () => (options.flag ? options.flag(r, flagged) : flagged());
    routes[`${item}/unmark-missing`] = () => (options.unflag ? options.unflag(r, unflagged) : unflagged());
    routes[`PUT ${item.slice('POST '.length)}/note`] = async (request) => {
      const { note } = (await request.clone().json()) as { note: string | null };
      // Whatever the row is by now (ticked, flagged): the note changes only itself.
      const stored = async () => apply(state.rows.find((x) => x.id === r.id) ?? r, { note });
      return options.note ? options.note(r, stored) : stored();
    };
  }
  const calls = stubApi(routes);
  return { calls, state, ...renderApp(options.url ?? checklistUrl) };
}

const posts = (calls: Request[]) => calls.filter((call) => call.method === 'POST').map((call) => new URL(call.url).pathname.split('/').slice(-3).join('/'));

/**
 * The rows come in their own request, after the header, and the sections start folded: wait for
 * the sections, open all of them, and return the rows.
 */
async function rowsLoaded() {
  // (The toaster is a region too, so the sections are told apart by what labels them.)
  await waitFor(() => expect(document.querySelector('section[aria-labelledby]')).not.toBeNull());
  for (const bar of screen.queryAllByRole('button', { expanded: false })) {
    if (bar.hasAttribute('aria-controls')) await userEvent.click(bar);
  }
  // The item links (the page has others: Zpět, Přidat položku), once the rows are in.
  return waitFor(() => {
    const links = Array.from(document.querySelectorAll<HTMLAnchorElement>('section[aria-labelledby] a'));
    expect(links.length).toBeGreaterThan(0);
    return links;
  });
}

/** The checkbox of an item, once the sections are open (they start folded). */
async function checkbox(name: string) {
  await rowsLoaded();
  return screen.getByRole('checkbox', { name });
}

/** The card with this heading ("Nezkontrolované", "Zkontrolované"). */
const group = (title: RegExp | string) => screen.getByRole('region', { name: typeof title === 'string' ? new RegExp(`^${title}`) : title });
/** The names of the items in a card, from their links to the item (they exist for every role). */
const names = (card: HTMLElement) =>
  within(card)
    .getAllByRole('link', { hidden: true })
    .map((link) => link.textContent!);

describe('inventory checklist', () => {
  it('shows the location, how far it is and who checked there, with the unchecked items first', async () => {
    openChecklist([row('Mixér tyčový'), row('Kávovar', done(roman))], { numbers: { total: 32, checked: 24 } });

    await rowsLoaded();
    expect(screen.getByRole('heading', { name: '0.19 – Teplá kuchyně', level: 1 })).toBeInTheDocument();
    expect(screen.getByText('Zkontrolováno 75 % položek (24/32)')).toBeInTheDocument();
    const bar = screen.getByRole('progressbar', { name: 'Průběh inventury' });
    expect(bar).toHaveAttribute('aria-valuenow', '24');
    expect(bar).toHaveAttribute('aria-valuemax', '32');
    expect(screen.getByText('Roman Siro, Jan Novák')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Zpět' })).not.toBeInTheDocument();

    const headings = screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent);
    expect(headings).toEqual(['Nezkontrolované1', 'Zkontrolované1']);
  });

  describe('sections', () => {
    const mixed = () => [
      row('Mixér tyčový'),
      row('Kávovar', done(roman)),
      row('Pokladní systém', { kind: 'elsewhere', registeredPath: [ref('LOC-002', 'Centrála Brno')], ...done(jan) }),
      row('Nová police', { kind: 'new', ...done(roman) }),
    ];
    const bar = (title: string) => screen.getByRole('button', { name: new RegExp(`^${title}`) });

    it('starts folded: the three sections show their title and count and nothing else', async () => {
      openChecklist(mixed());
      await waitFor(() => expect(document.querySelector('section[aria-labelledby]')).not.toBeNull());

      expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual([
        'Nezkontrolované1',
        'Zkontrolované1',
        'Nové2',
      ]);
      for (const title of ['Nezkontrolované', 'Zkontrolované', 'Nové']) {
        expect(bar(title)).toHaveAttribute('aria-expanded', 'false');
      }
      // Folded rows are out of sight and out of the accessibility tree.
      expect(screen.queryByRole('link', { name: 'Mixér tyčový' })).not.toBeInTheDocument();
      expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    });

    it('opens and folds one section at a time', async () => {
      openChecklist(mixed());
      await waitFor(() => expect(document.querySelector('section[aria-labelledby]')).not.toBeNull());

      await userEvent.click(bar('Nezkontrolované'));
      expect(bar('Nezkontrolované')).toHaveAttribute('aria-expanded', 'true');
      expect(screen.getByRole('checkbox', { name: 'Mixér tyčový' })).toBeInTheDocument();
      expect(screen.queryByRole('checkbox', { name: 'Kávovar' })).not.toBeInTheDocument();

      await userEvent.click(bar('Nové'));
      expect(screen.getByRole('checkbox', { name: 'Pokladní systém' })).toBeInTheDocument();
      expect(screen.getByRole('checkbox', { name: 'Nová police' })).toBeInTheDocument();

      await userEvent.click(bar('Nezkontrolované'));
      expect(screen.queryByRole('checkbox', { name: 'Mixér tyčový' })).not.toBeInTheDocument();
      expect(bar('Nové')).toHaveAttribute('aria-expanded', 'true');
    });

    it('keeps what was found elsewhere or added in a section of its own, apart from the checked ones of the list', async () => {
      openChecklist(mixed());
      await rowsLoaded();
      expect(names(group('Zkontrolované'))).toEqual(['Kávovar']);
      // Newest check first; checked at the same time, by name.
      expect(names(group('Nové'))).toEqual(['Nová police', 'Pokladní systém']);
    });

    it('keeps an open section open while the rows are fetched again, and a ticked row moves to its folded section', async () => {
      openChecklist([row('Mixér tyčový'), row('Regál kovový A')]);
      await userEvent.click(await screen.findByRole('button', { name: /^Nezkontrolované/ }));
      await userEvent.click(screen.getByRole('checkbox', { name: 'Mixér tyčový' }));

      expect(await screen.findByRole('button', { name: /^Zkontrolované/ })).toHaveAttribute('aria-expanded', 'false');
      expect(bar('Nezkontrolované')).toHaveAttribute('aria-expanded', 'true');
      expect(screen.getByRole('checkbox', { name: 'Regál kovový A' })).toBeInTheDocument();
    });

    it('lists every match of a search at once: the sections cannot be folded while it is on', async () => {
      openChecklist(mixed(), { url: `${checklistUrl}?q=a` });
      await waitFor(() => expect(document.querySelector('section[aria-labelledby]')).not.toBeNull());

      // No fold buttons, rows in sight.
      expect(screen.queryByRole('button', { name: /^Nezkontrolované/ })).not.toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'Kávovar' })).toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'Nová police' })).toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'Pokladní systém' })).toBeInTheDocument();
    });
  });

  describe('adding an item', () => {
    it('offers a writer a link to the item form, in this location and for this run', async () => {
      openChecklist([row('Mixér tyčový')]);
      const add = await screen.findByRole('link', { name: 'Přidat položku' });
      expect(add).toHaveAttribute('href', `/items/new?locationId=${kitchen.id}&inventoryId=${runId}`);
    });

    it('offers nothing to a reader, nor on a run that has ended', async () => {
      openChecklist([row('Mixér tyčový')], { role: 'read' });
      await screen.findByRole('heading', { name: '0.19 – Teplá kuchyně', level: 1 });
      expect(screen.queryByRole('link', { name: 'Přidat položku' })).not.toBeInTheDocument();
    });

    it('is not offered once the run has ended', async () => {
      openChecklist([row('Mixér tyčový')], {
        run: { status: 'finished', endedAt: '2026-10-04T14:02:00.000Z', endedBy: jan },
      });
      expect(await screen.findByText('Dokončená')).toBeInTheDocument();
      expect(screen.queryByRole('link', { name: 'Přidat položku' })).not.toBeInTheDocument();
    });
  });

  describe('summary and search', () => {
    /** The figure under a label of the summary ("Zkontrolováno" → "1"). */
    const figure = (label: string) => screen.getByText(label, { selector: 'dt' }).nextElementSibling!.textContent;

    it('adds the location up in four figures, in a box of its own with the bar', async () => {
      openChecklist(
        [
          row('Mixér tyčový'),
          row('Kávovar'),
          row('Lednice', done(roman)),
          row('Pokladní systém', { kind: 'elsewhere', ...done(jan) }),
        ],
        { numbers: { total: 3, checked: 1, extra: 1, missing: 0 } },
      );
      await rowsLoaded();

      expect(['Zkontrolováno', 'Nezkontrolováno', 'Nové', 'Chybí'].map(figure)).toEqual(['1', '2', '1', '0']);
      // The bar and the figures belong to one box; the bar counts the find on both sides: 1 + 1 of 2 + 1 + 1.
      const box = screen.getByRole('progressbar', { name: 'Průběh inventury' }).closest('section')!;
      expect(within(box).getByText('Zkontrolováno 50 % položek (2/4)')).toBeInTheDocument();
      expect(within(box).getByText('Nové', { selector: 'dt' })).toBeInTheDocument();
    });

    it('reads 100 % once everything is checked, found or flagged as missing, whatever the kind', async () => {
      openChecklist([row('Pračka průmyslová', { missing: true }), row('Šatní skříně', done(roman))], {
        numbers: { total: 2, checked: 1, extra: 0, missing: 1 },
      });
      await rowsLoaded();

      expect(['Zkontrolováno', 'Nezkontrolováno', 'Nové', 'Chybí'].map(figure)).toEqual(['1', '0', '0', '1']);
      expect(screen.getByText('Zkontrolováno 100 % položek (2/2)')).toBeInTheDocument();
      const bar = screen.getByRole('progressbar', { name: 'Průběh inventury' });
      expect(bar).toHaveAttribute('aria-valuenow', '2');
      expect(bar).toHaveAttribute('aria-valuemax', '2');
    });

    it('has the search field on a row of its own, outside the box', async () => {
      openChecklist([row('Mixér tyčový')]);
      await rowsLoaded();

      const box = screen.getByRole('progressbar', { name: 'Průběh inventury' }).closest('section')!;
      const search = screen.getByRole('searchbox', { name: 'Hledat položky v lokalitě' });
      expect(box).not.toContainElement(search);
      // Its own row: nothing else shares its wrapper.
      expect(search.closest('div')!.parentElement).toBe(box.parentElement);
    });

    it('shows what is unchecked and missing when the run has finished', async () => {
      openChecklist([row('Mixér tyčový'), row('Kávovar', done(roman))], {
        numbers: { total: 10, checked: 7, extra: 2, missing: 3 },
        run: { status: 'finished', endedAt: '2026-10-04T14:02:00.000Z', endedBy: jan },
      });
      await rowsLoaded();
      expect(['Zkontrolováno', 'Nezkontrolováno', 'Nové', 'Chybí'].map(figure)).toEqual(['7', '0', '2', '3']);
    });
  });

  describe('breadcrumb', () => {
    const crumbs = () => within(screen.getByRole('navigation', { name: 'Umístění' }));
    const href = (name: string) => crumbs().getByRole('link', { name }).getAttribute('href');

    /** A run whose root is `top`, with checklists for `locations` (each with its path from the top of the tree). */
    function openRun(top: ReturnType<typeof ref>, topPath: ReturnType<typeof ref>[], locations: Record<string, unknown>[], url: string) {
      stubApi({
        'GET /api/v1/me': () => jsonResponse(me),
        [`GET /api/v1/inventories/${runId}`]: () => jsonResponse(inventory({ id: runId, location: top, path: topPath, locations })),
        [`GET /api/v1/inventories/${runId}/items`]: () => jsonResponse({ items: [] }),
      });
      return renderApp(url);
    }

    it('runs from the Inventura tab through the root of the run to the location, which is bold and the current page', async () => {
      openChecklist([row('Mixér tyčový')]);
      await screen.findByRole('heading', { name: '0.19 – Teplá kuchyně', level: 1 });

      // The floor in between has no checklist in this run, so it has no crumb.
      expect(crumbs().getAllByRole('link').map((link) => link.textContent)).toEqual([
        'Inventura',
        'Centrála Praha',
        '0.19 – Teplá kuchyně',
      ]);
      expect(href('Inventura')).toBe('/?tab=inventory');
      // The run's root is the run: its overview.
      expect(href('Centrála Praha')).toBe(`/inventories/${runId}`);
      const current = crumbs().getByRole('link', { name: '0.19 – Teplá kuchyně' });
      expect(current).toHaveAttribute('href', `/inventories/${runId}/locations/${kitchen.id}`);
      expect(current).toHaveAttribute('aria-current', 'page');
      expect(current).toHaveClass('font-bold');
      for (const name of ['Inventura', 'Centrála Praha']) {
        expect(crumbs().getByRole('link', { name })).not.toHaveClass('font-bold');
        expect(crumbs().getByRole('link', { name })).not.toHaveAttribute('aria-current');
      }
    });

    it('goes back to the overview from the root crumb', async () => {
      stubApi({
        'GET /api/v1/me': () => jsonResponse(me),
        [`GET /api/v1/inventories/${runId}`]: () =>
          jsonResponse(
            inventory({
              id: runId,
              location: root,
              path: [root],
              locations: [inventoryLocation({ ...kitchen, path: [root, floor, kitchen], total: 1 })],
            }),
          ),
        [`GET /api/v1/inventories/${runId}/items`]: () => jsonResponse({ items: [] }),
      });
      renderApp(checklistUrl);
      await userEvent.click(await screen.findByRole('link', { name: 'Centrála Praha' }));
      expect(await screen.findByRole('heading', { name: 'Centrála Praha', level: 1 })).toBeInTheDocument();
      expect(screen.getByRole('link', { name: /0\.19 – Teplá kuchyně/ })).toHaveAttribute(
        'href',
        `/inventories/${runId}/locations/${kitchen.id}`,
      );
    });

    it('starts at the root of the run: what is above it, and a floor without a checklist, have no crumb', async () => {
      const sklad = ref('LOC-021', 'Sklad');
      const praha = ref('LOC-002', 'Pobočka');
      openRun(
        floor,
        [root, floor],
        [inventoryLocation({ ...sklad, path: [root, praha, floor, sklad], total: 1 })],
        `/inventories/${runId}/locations/${sklad.id}`,
      );
      expect(await screen.findByRole('heading', { name: 'Sklad', level: 1 })).toBeInTheDocument();

      expect(crumbs().getAllByRole('link').map((link) => link.textContent)).toEqual(['Inventura', 'Přízemí výroba', 'Sklad']);
      expect(href('Přízemí výroba')).toBe(`/inventories/${runId}`);
      expect(href('Sklad')).toBe(`/inventories/${runId}/locations/${sklad.id}`);
      // Nothing in the breadcrumb leads out of the inventory.
      for (const link of crumbs().getAllByRole('link')) expect(link.getAttribute('href')).not.toMatch(/^\/locations\//);
    });

    it('opens the checklist of a location on the way down when the run has one for it', async () => {
      const patro = ref('LOC-010', 'Patro 2');
      const room = ref('LOC-011', 'Zasedačka');
      openRun(
        root,
        [root],
        [
          inventoryLocation({ ...patro, path: [root, patro], total: 2 }),
          inventoryLocation({ ...room, path: [root, patro, room], total: 1 }),
        ],
        `/inventories/${runId}/locations/${room.id}`,
      );
      await screen.findByRole('heading', { name: 'Zasedačka', level: 1 });

      expect(href('Patro 2')).toBe(`/inventories/${runId}/locations/${patro.id}`);
      await userEvent.click(crumbs().getByRole('link', { name: 'Patro 2' }));
      expect(await screen.findByRole('heading', { name: 'Patro 2', level: 1 })).toBeInTheDocument();
      expect(crumbs().getByRole('link', { name: 'Patro 2' })).toHaveAttribute('aria-current', 'page');
    });

    it('keeps the root leading to the overview on the checklist of the root itself, in bold', async () => {
      openRun(root, [root], [inventoryLocation({ ...root, path: [root], total: 3 })], `/inventories/${runId}/locations/${root.id}`);
      await screen.findByRole('heading', { name: 'Centrála Praha', level: 1 });

      expect(crumbs().getAllByRole('link').map((link) => link.textContent)).toEqual(['Inventura', 'Centrála Praha']);
      expect(href('Centrála Praha')).toBe(`/inventories/${runId}`);
      expect(crumbs().getByRole('link', { name: 'Centrála Praha' })).toHaveClass('font-bold');
    });

    it('is still the same page with a search typed', async () => {
      openChecklist([row('Mixér tyčový')], { url: `${checklistUrl}?q=mix` });
      await screen.findByRole('heading', { name: '0.19 – Teplá kuchyně', level: 1 });
      expect(crumbs().getByRole('link', { name: '0.19 – Teplá kuchyně' })).toHaveAttribute('aria-current', 'page');
      expect(crumbs().getByRole('link', { name: 'Centrála Praha' })).not.toHaveAttribute('aria-current');
    });
  });

  it('lists the unchecked by name in Czech order and the checked with the newest first, with who and how', async () => {
    openChecklist([
      row('Žebřík hliníkový'),
      row('Čepice'),
      row('Cukřenka'),
      row('Starší', done(jan, '2026-10-03T08:10:00.000Z', 'manual')),
      row('Novější', done(roman, '2026-10-03T08:42:00.000Z', 'scan')),
    ]);
    await rowsLoaded();

    expect(names(group('Nezkontrolované'))).toEqual(['Cukřenka', 'Čepice', 'Žebřík hliníkový']);
    expect(names(group('Zkontrolované'))).toEqual(['Novější', 'Starší']);
    const checked = group('Zkontrolované');
    const newer = within(checked).getAllByRole('listitem')[0]!;
    expect(within(newer).getByText(/^RS · \d{1,2}:\d{2}$/)).toBeInTheDocument();
    expect(within(newer).getByText('sken')).toBeInTheDocument();
    const older = within(checked).getAllByRole('listitem')[1]!;
    expect(within(older).getByText(/^JN · \d{1,2}:\d{2}$/)).toBeInTheDocument();
    expect(within(older).getByText('ručně')).toBeInTheDocument();
    // An unchecked row has nothing to say about a check.
    expect(within(group('Nezkontrolované')).queryByText(/·/)).not.toBeInTheDocument();
  });

  it('shows the ID of each item, and the name, underlined, as the link to its detail', async () => {
    const mixer = row('Mixér tyčový', { code: 'INV-73-2023016' });
    openChecklist([mixer]);
    await rowsLoaded();
    expect(screen.getByText('INV-73-2023016')).toBeInTheDocument();
    const link = screen.getByRole('link', { name: 'Mixér tyčový' });
    expect(link).toHaveAttribute('href', `/items/${mixer.id}`);
    expect(link).toHaveClass('underline');
    // The name is the link; there is no chevron to open the item with.
    expect(screen.getAllByRole('link').filter((candidate) => candidate.getAttribute('href') === `/items/${mixer.id}`)).toHaveLength(1);
  });

  describe('rows that were not on the list', () => {
    it('marks an item found elsewhere with where it is registered, and says when it was moved', async () => {
      const brno = ref('LOC-002', 'Centrála Brno');
      const sklad = ref('LOC-003', 'Sklad');
      openChecklist([
        row('Pokladní systém', { kind: 'elsewhere', registeredPath: [brno, sklad], ...done(roman) }),
        row('Stojan na tácy', { kind: 'elsewhere', registeredPath: [], moved: true, ...done(jan) }),
      ]);
      await rowsLoaded();

      const system = screen.getByText('Pokladní systém').closest('li')!;
      expect(within(system).getByText('Vedeno v: Centrála Brno › Sklad')).toBeInTheDocument();
      expect(within(system).getByText('Jinde')).toBeInTheDocument();
      const stand = screen.getByText('Stojan na tácy').closest('li')!;
      expect(within(stand).getByText('Vedeno v: bez lokality · přesunuto')).toBeInTheDocument();
    });

    it('shows an item found elsewhere as an ordinary check once its location was changed to this one', async () => {
      const brno = ref('LOC-002', 'Centrála Brno');
      openChecklist([
        row('Pokladní systém', { kind: 'elsewhere', registeredElsewhere: false, registeredPath: [brno], ...done(roman) }),
      ]);
      await rowsLoaded();

      const system = screen.getByText('Pokladní systém').closest('li')!;
      expect(within(system).queryByText(/Vedeno v/)).not.toBeInTheDocument();
      expect(within(system).queryByText('Jinde')).not.toBeInTheDocument();
      // A blue checkbox, like any other check: no warning colour.
      const box = within(system).getByRole('checkbox').nextElementSibling!;
      expect(box).toHaveClass('bg-primary');
      expect(box).not.toHaveClass('bg-warning');
    });

    it('marks an item added during the inventory', async () => {
      openChecklist([row('Nová police', { kind: 'new', ...done(roman) })]);
      const added = (await screen.findByText('Nová police')).closest('li')!;
      expect(within(added).getByText('přidáno při inventuře')).toBeInTheDocument();
      expect(within(added).getByText('Nové')).toBeInTheDocument();
    });
  });

  describe('the checked group', () => {
    it('lists every checked row, the newest check first, with no button to expand', async () => {
      openChecklist(manyChecked());
      await rowsLoaded();

      expect(names(group('Zkontrolované'))).toEqual([8, 7, 6, 5, 4, 3, 2, 1].map((n) => `Hotová věc ${n}`));
      expect(screen.getByRole('heading', { name: 'Zkontrolované8' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /zkontrolované|zkontrolovaná|zkontrolovaných|Zobrazit méně/ })).not.toBeInTheDocument();
    });
  });

  describe('search', () => {
    const rows = () => [
      row('Žebřík hliníkový', { code: 'INV-00053' }),
      row('Regál kovový A', { code: 'INV-00050' }),
      row('Regál kovový B', { code: 'INV-00051', ...done(roman) }),
    ];

    it('follows the text in the URL, ignoring case and diacritics, in name and ID', async () => {
      openChecklist(rows());
      await rowsLoaded();
      const field = screen.getByRole('searchbox', { name: 'Hledat položky v lokalitě' });

      await userEvent.type(field, 'ZEBRIK');
      await waitFor(() => expect(screen.queryByText('Regál kovový A')).not.toBeInTheDocument());
      expect(names(group('Nezkontrolované'))).toEqual(['Žebřík hliníkový']);
      expect(screen.queryByRole('region', { name: /^Zkontrolované/ })).not.toBeInTheDocument();

      await userEvent.clear(field);
      await userEvent.type(field, 'inv-00051');
      await waitFor(() => expect(screen.queryByText('Žebřík hliníkový')).not.toBeInTheDocument());
      expect(names(group('Zkontrolované'))).toEqual(['Regál kovový B']);
    });

    it('finds an item by an external ID, the electrician ID too, with or without the space', async () => {
      openChecklist([
        row('Prodlužovačka 5 m', {
          code: 'INV-00060',
          externalIds: [
            { source: 'Revize ILKO', value: 'S 129' },
            { source: 'Účetnictví', value: '73-2023016' },
          ],
        }),
        row('Regál kovový A', { code: 'INV-00050', externalIds: [{ source: 'Revize ILKO', value: 'S 130' }] }),
        row('Stůl', { code: 'INV-00129' }),
      ]);
      await rowsLoaded();
      const field = screen.getByRole('searchbox', { name: 'Hledat položky v lokalitě' });
      expect(field).toHaveAttribute('placeholder', 'Hledat podle názvu, ID nebo externího ID…');

      for (const q of ['S 129', 's129', '73-2023016']) {
        await userEvent.clear(field);
        await userEvent.type(field, q);
        await waitFor(() => expect(names(group('Nezkontrolované'))).toEqual(['Prodlužovačka 5 m']));
      }
    });

    it('shows the external IDs of a row under its ID', async () => {
      openChecklist([
        row('Prodlužovačka 5 m', {
          code: 'INV-00060',
          externalIds: [
            { source: 'Revize ILKO', value: 'S 129' },
            { source: 'Účetnictví', value: '73-2023016' },
          ],
        }),
      ]);
      await rowsLoaded();
      const item = within(group('Nezkontrolované')).getByText('INV-00060').parentElement!;
      expect(item).toHaveTextContent('Externí ID: Revize ILKO: S 129 · Účetnictví: 73-2023016');
    });

    it('starts from the text in the URL', async () => {
      const { router } = openChecklist(rows(), { url: `${checklistUrl}?q=regal` });
      await rowsLoaded();
      expect(screen.getByRole('searchbox', { name: 'Hledat položky v lokalitě' })).toHaveValue('regal');
      expect(names(group('Nezkontrolované'))).toEqual(['Regál kovový A']);
      expect(names(group('Zkontrolované'))).toEqual(['Regál kovový B']);
      expect(router.state.location.search).toEqual({ q: 'regal' });
    });

    it('replaces the history entry as the text is typed', async () => {
      const { router } = openChecklist(rows());
      await userEvent.type(await screen.findByRole('searchbox', { name: 'Hledat položky v lokalitě' }), 'regal');
      await waitFor(() => expect(router.state.location.search).toEqual({ q: 'regal' }));
      expect(router.history.length).toBe(1);
    });

    it('says nothing was found, and lists every match instead of only the newest', async () => {
      openChecklist([...manyChecked(), row('Mixér')]);
      await rowsLoaded();
      const field = screen.getByRole('searchbox', { name: 'Hledat položky v lokalitě' });

      await userEvent.type(field, 'hotova');
      await waitFor(() => expect(names(group('Zkontrolované'))).toHaveLength(8));

      await userEvent.clear(field);
      await userEvent.type(field, 'nic takového');
      expect(await screen.findByText('Nic jsme nenašli')).toBeInTheDocument();
    });
  });

  describe('ticking', () => {
    it('shows the tick at once, moves the row when the server confirms it, and ignores a second tap meanwhile', async () => {
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const { calls } = openChecklist([row('Mixér tyčový'), row('Regál kovový A')], {
        check: async (_row, apply) => {
          await gate;
          return apply();
        },
      });
      const mixer = await checkbox('Mixér tyčový');
      expect(mixer).not.toBeChecked();

      await userEvent.click(mixer);

      // Pending: the box is ticked, the row is still among the unchecked ones.
      expect(mixer).toBeChecked();
      expect(mixer.closest('li')).toHaveAttribute('aria-busy', 'true');
      expect(names(group('Nezkontrolované'))).toContain('Mixér tyčový');
      // A second tap while the answer is on its way does nothing.
      await userEvent.click(mixer);
      expect(mixer).toBeChecked();

      release();
      await waitFor(() => expect(names(group('Zkontrolované'))).toEqual(['Mixér tyčový']));
      expect(names(group('Nezkontrolované'))).toEqual(['Regál kovový A']);
      // The checked section is folded, so the row is moved but out of sight.
      const moved = screen.getByRole('checkbox', { name: 'Mixér tyčový', hidden: true });
      expect(moved).toBeChecked();
      expect(moved.closest('li')).toHaveAttribute('aria-busy', 'false');
      expect(posts(calls)).toHaveLength(1);
      expect(posts(calls)[0]).toMatch(/items\/[^/]+\/check$/);
      // The numbers in the header follow.
      expect(await screen.findByText('Zkontrolováno 50 % položek (1/2)')).toBeInTheDocument();
    });

    it('can be done from the keyboard with Space', async () => {
      const { calls } = openChecklist([row('Mixér tyčový')]);
      const mixer = await checkbox('Mixér tyčový');
      mixer.focus();
      await userEvent.keyboard(' ');
      await waitFor(() => expect(names(group('Zkontrolované'))).toEqual(['Mixér tyčový']));
      expect(posts(calls)).toHaveLength(1);
    });

    it('is the checkbox that ticks, not the rest of the row', async () => {
      const { calls } = openChecklist([row('Mixér tyčový', { code: 'INV-00046' })]);
      await rowsLoaded();
      const box = screen.getByRole('checkbox', { name: 'Mixér tyčový' });
      // The ID, the name's line and the row itself do nothing; only the checkbox's own label ticks.
      await userEvent.click(screen.getByText('INV-00046'));
      await userEvent.click(box.closest('li')!);
      expect(box).not.toBeChecked();
      expect(posts(calls)).toHaveLength(0);

      await userEvent.click(box.closest('label')!);

      await waitFor(() => expect(names(group('Zkontrolované'))).toEqual(['Mixér tyčový']));
      expect(posts(calls)).toHaveLength(1);
    });

    it('opens the item from its name instead of ticking it', async () => {
      const mixer = row('Mixér tyčový');
      const { router, calls } = openChecklist([mixer]);
      await rowsLoaded();
      const box = screen.getByRole('checkbox', { name: 'Mixér tyčový' });

      await userEvent.click(screen.getByRole('link', { name: 'Mixér tyčový' }));

      await waitFor(() => expect(router.state.location.pathname).toBe(`/items/${mixer.id}`));
      expect(box).not.toBeChecked();
      expect(posts(calls)).toHaveLength(0);
    });

    it('shows who checked the item first when somebody else was quicker', async () => {
      openChecklist([row('Mixér tyčový')], {
        check: (_row, apply) => apply(jan),
      });
      await userEvent.click(await checkbox('Mixér tyčový'));
      const checked = await screen.findByRole('region', { name: /^Zkontrolované/ });
      expect(within(checked).getByText(/^JN · \d{1,2}:\d{2}$/)).toBeInTheDocument();
    });

    it('puts the box back and says so when the tick was not saved', async () => {
      const { calls } = openChecklist([row('Mixér tyčový')], { check: () => problem(500, 'internal_error') });
      const mixer = await checkbox('Mixér tyčový');

      await userEvent.click(mixer);

      expect(await screen.findByText('Zaškrtnutí se neuložilo')).toBeInTheDocument();
      expect(screen.getByRole('checkbox', { name: 'Mixér tyčový' })).not.toBeChecked();
      expect(names(group('Nezkontrolované'))).toEqual(['Mixér tyčový']);
      expect(posts(calls)).toHaveLength(1);
    });

    it('gives the reason when the server refuses: the run was closed meanwhile', async () => {
      openChecklist([row('Mixér tyčový')], { check: () => problem(409, 'inventory_closed') });
      await userEvent.click(await checkbox('Mixér tyčový'));
      expect(await screen.findByText('Zaškrtnutí se neuložilo')).toBeInTheDocument();
      expect(await screen.findByText('Inventura už je ukončená.')).toBeInTheDocument();
    });

    it('reports a lost connection', async () => {
      openChecklist([row('Mixér tyčový')], {
        check: () => {
          throw new TypeError('Failed to fetch');
        },
      });
      await userEvent.click(await checkbox('Mixér tyčový'));
      expect(await screen.findByText('Zaškrtnutí se neuložilo')).toBeInTheDocument();
      expect(await screen.findByText(/Server není dostupný/)).toBeInTheDocument();
    });
  });

  describe('unticking', () => {
    it('returns the item to the unchecked ones and offers to undo it', async () => {
      const { calls } = openChecklist([row('Kávovar', done(roman))]);
      const box = await checkbox('Kávovar');
      expect(box).toBeChecked();

      await userEvent.click(box);

      expect(await screen.findByText('Kávovar: kontrola zrušena')).toBeInTheDocument();
      await waitFor(() => expect(names(group('Nezkontrolované'))).toEqual(['Kávovar']));
      expect(screen.queryByRole('region', { name: /^Zkontrolované/ })).not.toBeInTheDocument();
      expect(posts(calls)[0]).toMatch(/uncheck$/);

      await userEvent.click(screen.getByRole('button', { name: 'Vrátit' }));
      await waitFor(() => expect(names(group('Zkontrolované'))).toEqual(['Kávovar']));
      expect(posts(calls)).toHaveLength(2);
      expect(posts(calls)[1]).toMatch(/items\/[^/]+\/check$/);
    });

    it('drops an item found elsewhere out of the list, and the undo brings it back', async () => {
      const brno = ref('LOC-002', 'Centrála Brno');
      openChecklist([row('Pokladní systém', { kind: 'elsewhere', registeredPath: [brno], ...done(roman) })]);
      await userEvent.click(await checkbox('Pokladní systém'));

      await waitFor(() => expect(screen.queryByText('Pokladní systém')).not.toBeInTheDocument());
      await userEvent.click(await screen.findByRole('button', { name: 'Vrátit' }));
      expect(await screen.findByText('Pokladní systém')).toBeInTheDocument();
    });
  });

  describe('flagging as missing', () => {
    /** The figure under a label of the summary ("Chybí" → "1"). */
    const figure = (label: string) => screen.getByText(label, { selector: 'dt' }).nextElementSibling!.textContent;
    const flagButton = (name: string) => screen.getByRole('button', { name: `Označit jako chybějící: ${name}` });

    it('moves an unchecked item to its own section, says so, and offers to undo it', async () => {
      const { calls } = openChecklist([row('Mixér tyčový'), row('Kávovar')]);
      await rowsLoaded();

      await userEvent.click(flagButton('Mixér tyčový'));

      expect(await screen.findByText('Mixér tyčový: označeno jako chybějící')).toBeInTheDocument();
      await waitFor(() => expect(names(group('Chybí'))).toEqual(['Mixér tyčový']));
      expect(names(group('Nezkontrolované'))).toEqual(['Kávovar']);
      // The row carries the badge, and its button now takes the flag back (the section starts folded).
      await userEvent.click(screen.getByRole('button', { name: /^Chybí/ }));
      const flagged = screen.getByText('Mixér tyčový').closest('li')!;
      expect(within(flagged).getByText('Chybí')).toBeInTheDocument();
      expect(within(flagged).getByRole('button', { name: 'Zrušit označení chybějící položky: Mixér tyčový' })).toBeInTheDocument();
      // It is not checked but it is dealt with: the bar moves and the figures follow the next fetch.
      expect(await screen.findByText('Zkontrolováno 50 % položek (1/2)')).toBeInTheDocument();
      await waitFor(() => expect(['Zkontrolováno', 'Nezkontrolováno', 'Nové', 'Chybí'].map(figure)).toEqual(['0', '1', '0', '1']));
      expect(posts(calls)).toHaveLength(1);
      expect(posts(calls)[0]).toMatch(/items\/[^/]+\/mark-missing$/);

      await userEvent.click(screen.getByRole('button', { name: 'Vrátit' }));
      await waitFor(() => expect(names(group('Nezkontrolované'))).toEqual(['Kávovar', 'Mixér tyčový']));
      expect(screen.queryByRole('region', { name: /^Chybí/ })).not.toBeInTheDocument();
      expect(posts(calls)[1]).toMatch(/items\/[^/]+\/unmark-missing$/);
    });

    it('takes the flag back from the button of a flagged row, without a toast', async () => {
      const { calls } = openChecklist([row('Mixér tyčový', { missing: true }), row('Kávovar')]);
      await rowsLoaded();
      expect(names(group('Chybí'))).toEqual(['Mixér tyčový']);

      await userEvent.click(screen.getByRole('button', { name: 'Zrušit označení chybějící položky: Mixér tyčový' }));

      await waitFor(() => expect(names(group('Nezkontrolované'))).toEqual(['Kávovar', 'Mixér tyčový']));
      expect(screen.queryByRole('region', { name: /^Chybí/ })).not.toBeInTheDocument();
      expect(posts(calls)).toHaveLength(1);
      expect(screen.queryByText(/označeno jako chybějící/)).not.toBeInTheDocument();
    });

    it('is taken back when the item is found: ticking a flagged row checks it', async () => {
      openChecklist([row('Mixér tyčový', { missing: true })]);
      await userEvent.click(await checkbox('Mixér tyčový'));

      await waitFor(() => expect(names(group('Zkontrolované'))).toEqual(['Mixér tyčový']));
      expect(screen.queryByRole('region', { name: /^Chybí/ })).not.toBeInTheDocument();
      // Checked, so there is nothing to flag any more.
      expect(screen.queryByRole('button', { name: /chybějící/ })).not.toBeInTheDocument();
    });

    it('does not say it flagged an item that somebody checked first', async () => {
      // Somebody scanned it between the tap and the answer: the server keeps their check.
      openChecklist([row('Mixér tyčový')], {
        flag: (_row, apply) => apply({ ...done(jan, '2026-10-03T08:42:00.000Z', 'scan'), missing: false }),
      });
      await rowsLoaded();

      await userEvent.click(flagButton('Mixér tyčový'));

      await waitFor(() => expect(names(group('Zkontrolované'))).toEqual(['Mixér tyčový']));
      expect(screen.queryByText(/označeno jako chybějící/)).not.toBeInTheDocument();
      expect(screen.queryByRole('region', { name: /^Chybí/ })).not.toBeInTheDocument();
    });

    it('shows the button busy while the answer is on its way, and ignores a second tap', async () => {
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const { calls } = openChecklist([row('Mixér tyčový')], {
        flag: async (_row, apply) => {
          await gate;
          return apply();
        },
      });
      await rowsLoaded();
      const button = flagButton('Mixér tyčový');

      await userEvent.click(button);

      expect(button).toBeDisabled();
      expect(button.closest('li')).toHaveAttribute('aria-busy', 'true');
      await userEvent.click(button);
      release();
      await waitFor(() => expect(names(group('Chybí'))).toEqual(['Mixér tyčový']));
      expect(posts(calls)).toHaveLength(1);
    });

    it('leaves the row where it was and says so when the flag was not saved', async () => {
      openChecklist([row('Mixér tyčový')], { flag: () => problem(409, 'inventory_closed') });
      await rowsLoaded();

      await userEvent.click(flagButton('Mixér tyčový'));

      expect(await screen.findByText('Označení se neuložilo')).toBeInTheDocument();
      expect(await screen.findByText('Inventura už je ukončená.')).toBeInTheDocument();
      expect(names(group('Nezkontrolované'))).toEqual(['Mixér tyčový']);
      expect(screen.queryByRole('region', { name: /^Chybí/ })).not.toBeInTheDocument();
    });

    it('has no button on a checked row, or on an item that was found elsewhere or added', async () => {
      openChecklist([
        row('Kávovar', done(roman)),
        row('Pokladní systém', { kind: 'elsewhere', ...done(jan) }),
        row('Nová police', { kind: 'new', ...done(roman) }),
        row('Mixér tyčový'),
      ]);
      await rowsLoaded();

      expect(screen.getAllByRole('button', { name: /^Označit jako chybějící: / })).toHaveLength(1);
      expect(flagButton('Mixér tyčový')).toBeInTheDocument();
    });

    it('is listed with the flagged rows when searching, and does not say everything is checked', async () => {
      openChecklist([row('Mixér tyčový', { missing: true }), row('Kávovar', done(roman))], { url: `${checklistUrl}?q=mix` });
      await rowsLoaded();
      expect(names(group('Chybí'))).toEqual(['Mixér tyčový']);
      // Not foldable while a search is on.
      expect(screen.queryByRole('button', { name: /^Chybí/ })).not.toBeInTheDocument();
    });

    it('does not claim that everything is checked while an item is flagged', async () => {
      openChecklist([row('Mixér tyčový', { missing: true }), row('Kávovar', done(roman))]);
      await rowsLoaded();
      expect(screen.queryByText('Všechny položky v této lokalitě jsou zkontrolované.')).not.toBeInTheDocument();
      expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual(['Chybí1', 'Zkontrolované1']);
    });

    it('shows a reader the flagged items without a button', async () => {
      openChecklist([row('Mixér tyčový', { missing: true }), row('Kávovar')], { role: 'read' });
      await rowsLoaded();
      expect(names(group('Chybí'))).toEqual(['Mixér tyčový']);
      expect(within(screen.getByText('Mixér tyčový').closest('li')!).getByText('Chybí')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /chybějící/ })).not.toBeInTheDocument();
    });

    it('shows the flagged items of a finished run, read-only, and counts them in the figures', async () => {
      openChecklist([row('Mixér tyčový', { missing: true }), row('Kávovar'), row('Lednice', done(roman))], {
        run: { status: 'finished', endedAt: '2026-10-04T14:02:00.000Z', endedBy: jan },
      });
      await rowsLoaded();

      expect(names(group('Chybí'))).toEqual(['Mixér tyčový']);
      expect(names(group('Nezkontrolované'))).toEqual(['Kávovar']);
      expect(screen.queryByRole('button', { name: /chybějící/ })).not.toBeInTheDocument();
      expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
      expect(['Zkontrolováno', 'Nezkontrolováno', 'Nové', 'Chybí'].map(figure)).toEqual(['1', '1', '0', '1']);
    });
  });

  describe('notes', () => {
    const noteButton = (name: string) => screen.getByRole('button', { name: `Přidat poznámku k inventuře: ${name}` });
    const editButton = (name: string) => screen.getByRole('button', { name: `Upravit poznámku k inventuře: ${name}` });
    const puts = (calls: Request[]) => calls.filter((call) => call.method === 'PUT');
    const bodyOf = (call: Request) => call.clone().json();

    it('writes a note for this inventory, shows it under the item and leaves the row where it was', async () => {
      const { calls } = openChecklist([row('Lednice Liebherr'), row('Váha')]);
      await rowsLoaded();

      await userEvent.click(noteButton('Lednice Liebherr'));
      const dialog = await screen.findByRole('dialog', { name: 'Poznámka k inventuře' });
      expect(within(dialog).getByText(/Platí jen pro tuto inventuru, u položky se neukládá/)).toBeInTheDocument();
      // Nothing to save until something is written.
      expect(within(dialog).getByRole('button', { name: 'Uložit' })).toBeDisabled();
      await userEvent.type(within(dialog).getByRole('textbox', { name: 'Poznámka' }), '  V evidenci 3 ks, nalezeny 2  ');
      await userEvent.click(within(dialog).getByRole('button', { name: 'Uložit' }));

      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      expect(await screen.findByText('Poznámka: V evidenci 3 ks, nalezeny 2')).toBeInTheDocument();
      expect(await screen.findByText('Uloženo')).toBeInTheDocument();
      expect(puts(calls)).toHaveLength(1);
      expect(new URL(puts(calls)[0]!.url).pathname).toMatch(/\/items\/[^/]+\/note$/);
      // Trimmed, and nothing else was sent: the item is not ticked or flagged by a note.
      expect(await bodyOf(puts(calls)[0]!)).toEqual({ note: 'V evidenci 3 ks, nalezeny 2' });
      expect(posts(calls)).toEqual([]);
      expect(names(group('Nezkontrolované'))).toEqual(['Lednice Liebherr', 'Váha']);
      // The button now says it edits, and is highlighted by the note it holds.
      expect(editButton('Lednice Liebherr')).toBeInTheDocument();
      expect(noteButton('Váha')).toBeInTheDocument();
    });

    it('can be written on a ticked row and on an item found elsewhere, which stay as they are', async () => {
      openChecklist([
        row('Lednice Liebherr', done(roman)),
        row('Pokladní systém', { kind: 'elsewhere', registeredPath: [ref('LOC-002', 'Centrála Brno')], ...done(roman) }),
      ]);
      await rowsLoaded();

      await userEvent.click(noteButton('Lednice Liebherr'));
      await userEvent.type(await screen.findByRole('textbox', { name: 'Poznámka' }), 'Jen 2 ze 3 ks');
      await userEvent.click(screen.getByRole('button', { name: 'Uložit' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

      await userEvent.click(noteButton('Pokladní systém'));
      await userEvent.type(await screen.findByRole('textbox', { name: 'Poznámka' }), 'Patří do Brna');
      await userEvent.click(screen.getByRole('button', { name: 'Uložit' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

      expect(await screen.findByText('Poznámka: Jen 2 ze 3 ks')).toBeInTheDocument();
      expect(await screen.findByText('Poznámka: Patří do Brna')).toBeInTheDocument();
      expect(names(group('Zkontrolované'))).toEqual(['Lednice Liebherr']);
      expect(names(group('Nové'))).toEqual(['Pokladní systém']);
      expect(screen.getByRole('checkbox', { name: 'Lednice Liebherr' })).toBeChecked();
    });

    it('opens with the note that is there, changes it, and takes it away', async () => {
      const { calls } = openChecklist([row('Lednice Liebherr', { note: 'Nalezeny 2 ze 3 ks' })]);
      await rowsLoaded();
      expect(screen.getByText('Poznámka: Nalezeny 2 ze 3 ks')).toBeInTheDocument();

      await userEvent.click(editButton('Lednice Liebherr'));
      const field = await screen.findByRole('textbox', { name: 'Poznámka' });
      expect(field).toHaveValue('Nalezeny 2 ze 3 ks');
      expect(field).toHaveAttribute('maxlength', '500');
      await userEvent.clear(field);
      await userEvent.type(field, 'Nalezeny 2 ze 3 ks, 1 ks u opravy');
      await userEvent.click(screen.getByRole('button', { name: 'Uložit' }));
      expect(await screen.findByText('Poznámka: Nalezeny 2 ze 3 ks, 1 ks u opravy')).toBeInTheDocument();

      await userEvent.click(editButton('Lednice Liebherr'));
      await userEvent.click(await screen.findByRole('button', { name: 'Smazat poznámku' }));

      await waitFor(() => expect(screen.queryByText(/^Poznámka:/)).not.toBeInTheDocument());
      expect(await bodyOf(puts(calls)[1]!)).toEqual({ note: null });
      expect(noteButton('Lednice Liebherr')).toBeInTheDocument();
    });

    it('takes a blank text for no note: nothing to save when there was none, a removal when there was', async () => {
      const { calls } = openChecklist([row('Lednice Liebherr', { note: 'Poškozeno' }), row('Váha')]);
      await rowsLoaded();

      await userEvent.click(noteButton('Váha'));
      await userEvent.type(await screen.findByRole('textbox', { name: 'Poznámka' }), '   ');
      expect(screen.getByRole('button', { name: 'Uložit' })).toBeDisabled();
      await userEvent.click(screen.getByRole('button', { name: 'Zrušit' }));
      expect(screen.queryByRole('button', { name: 'Smazat poznámku' })).not.toBeInTheDocument();

      await userEvent.click(editButton('Lednice Liebherr'));
      await userEvent.clear(await screen.findByRole('textbox', { name: 'Poznámka' }));
      await userEvent.click(screen.getByRole('button', { name: 'Uložit' }));

      await waitFor(() => expect(screen.queryByText(/^Poznámka:/)).not.toBeInTheDocument());
      expect(puts(calls)).toHaveLength(1);
      expect(await bodyOf(puts(calls)[0]!)).toEqual({ note: null });
    });

    it('closes without saving on Zrušit', async () => {
      const { calls } = openChecklist([row('Lednice Liebherr')]);
      await rowsLoaded();

      await userEvent.click(noteButton('Lednice Liebherr'));
      await userEvent.type(await screen.findByRole('textbox', { name: 'Poznámka' }), 'Rozmyslel jsem si to');
      await userEvent.click(screen.getByRole('button', { name: 'Zrušit' }));

      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      expect(puts(calls)).toHaveLength(0);
      expect(screen.queryByText(/^Poznámka:/)).not.toBeInTheDocument();
    });

    it('says why it was not saved and keeps what was typed', async () => {
      openChecklist([row('Lednice Liebherr')], { note: () => problem(409, 'inventory_closed') });
      await rowsLoaded();

      await userEvent.click(noteButton('Lednice Liebherr'));
      await userEvent.type(await screen.findByRole('textbox', { name: 'Poznámka' }), 'Nalezeny 2 ze 3 ks');
      await userEvent.click(screen.getByRole('button', { name: 'Uložit' }));

      expect(await within(screen.getByRole('dialog')).findByRole('alert')).toBeInTheDocument();
      expect(screen.getByRole('textbox', { name: 'Poznámka' })).toHaveValue('Nalezeny 2 ze 3 ks');
      expect(screen.queryByText(/^Poznámka:/)).not.toBeInTheDocument();
    });

    it('shows a reader the notes without a button', async () => {
      openChecklist([row('Lednice Liebherr', { note: 'Nalezeny 2 ze 3 ks' })], { role: 'read' });
      await rowsLoaded();
      expect(screen.getByText('Poznámka: Nalezeny 2 ze 3 ks')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /poznámku k inventuře/ })).not.toBeInTheDocument();
    });

    it('keeps the notes of a finished run, read-only', async () => {
      openChecklist([row('Lednice Liebherr', { note: 'Nalezeny 2 ze 3 ks', ...done(roman) })], {
        run: { status: 'finished', endedAt: '2026-10-04T14:02:00.000Z', endedBy: jan },
      });
      await rowsLoaded();
      expect(screen.getByText('Poznámka: Nalezeny 2 ze 3 ks')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /poznámku k inventuře/ })).not.toBeInTheDocument();
    });
  });

  describe('who may tick', () => {
    it('shows a reader the states without checkboxes', async () => {
      openChecklist([row('Mixér tyčový'), row('Kávovar', done(roman))], { role: 'read' });
      await rowsLoaded();

      expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
      expect(names(group('Nezkontrolované'))).toEqual(['Mixér tyčový']);
      expect(names(group('Zkontrolované'))).toEqual(['Kávovar']);
      // They can still open the item.
      expect(screen.getByRole('link', { name: 'Mixér tyčový' })).toHaveAttribute('href', expect.stringMatching(/^\/items\//));
      expect(screen.getByRole('link', { name: 'Kávovar' })).toHaveAttribute('href', expect.stringMatching(/^\/items\//));
    });

    it('shows a writer the checkboxes, and leaves cancelling the run to the overview', async () => {
      openChecklist([row('Mixér tyčový')]);
      expect(await checkbox('Mixér tyčový')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Zrušit inventuru' })).not.toBeInTheDocument();
    });

    it('offers Skenovat to a writer on a phone, opening the scanner in this location', async () => {
      stubTouchScreen();
      openChecklist([row('Mixér tyčový')]);
      await rowsLoaded();
      expect(screen.getByRole('link', { name: 'Skenovat' })).toHaveAttribute(
        'href',
        `/inventories/${runId}/scan?locationId=${kitchen.id}`,
      );
    });

    it('offers no scanning, and no note, where there is no finger', async () => {
      openChecklist([row('Mixér tyčový')]);
      await rowsLoaded();
      expect(screen.queryByRole('link', { name: 'Skenovat' })).not.toBeInTheDocument();
      expect(screen.queryByText('Skenovat lze v telefonu.')).not.toBeInTheDocument();
    });

    it('offers no scanning to a reader on a phone', async () => {
      stubTouchScreen();
      openChecklist([row('Mixér tyčový')], { role: 'read' });
      await rowsLoaded();
      expect(screen.queryByRole('link', { name: 'Skenovat' })).not.toBeInTheDocument();
    });

    it('offers no scanning on a run that has ended', async () => {
      stubTouchScreen();
      openChecklist([row('Mixér tyčový')], {
        run: { status: 'cancelled', endedAt: '2026-10-04T14:02:00.000Z', endedBy: jan },
      });
      await rowsLoaded();
      expect(screen.queryByRole('link', { name: 'Skenovat' })).not.toBeInTheDocument();
    });

    it('shows a cancelled run read-only for everyone', async () => {
      openChecklist([row('Mixér tyčový'), row('Kávovar', done(roman))], {
        run: { status: 'cancelled', endedAt: '2026-10-04T14:02:00.000Z', endedBy: jan },
      });
      expect(await screen.findByText('Zrušená')).toBeInTheDocument();
      await rowsLoaded();
      expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
      expect(names(group('Nezkontrolované'))).toEqual(['Mixér tyčový']);
    });

    it('stops offering the checkboxes once it turns out that somebody cancelled the run', async () => {
      let cancelled = false;
      const mixer = row('Mixér tyčový');
      stubApi({
        'GET /api/v1/me': () => jsonResponse(me),
        [`GET /api/v1/inventories/${runId}`]: () =>
          jsonResponse(
            inventory({
              id: runId,
              version: cancelled ? 2 : 1,
              status: cancelled ? 'cancelled' : 'in_progress',
              endedAt: cancelled ? '2026-10-04T14:02:00.000Z' : null,
              endedBy: cancelled ? jan : null,
              locations: [inventoryLocation({ ...kitchen, path: [root, kitchen], total: 1 })],
            }),
          ),
        [`GET /api/v1/inventories/${runId}/items`]: () => jsonResponse({ items: [mixer] }),
        // Somebody cancelled the run since this screen last asked.
        [`POST /api/v1/inventories/${runId}/items/${mixer.id}/check`]: () => {
          cancelled = true;
          return problem(409, 'inventory_closed');
        },
      });
      renderApp(checklistUrl);

      await userEvent.click(await checkbox('Mixér tyčový'));

      expect(await screen.findByText('Inventura už je ukončená.')).toBeInTheDocument();
      expect(await screen.findByText('Zrušená')).toBeInTheDocument();
      await waitFor(() => expect(screen.queryAllByRole('checkbox')).toHaveLength(0));
    });
  });

  describe('states', () => {
    it('shows a skeleton while loading', async () => {
      stubApi({
        'GET /api/v1/me': () => jsonResponse(me),
        [`GET /api/v1/inventories/${runId}`]: () => new Promise<Response>(() => {}),
      });
      renderApp(checklistUrl);
      expect(await screen.findByRole('status', { name: 'Načítání' })).toBeInTheDocument();
    });

    it('says when everything in the location is checked', async () => {
      openChecklist([row('Kávovar', done(roman))]);
      expect(await screen.findByText('Všechny položky v této lokalitě jsou zkontrolované.')).toBeInTheDocument();
      expect(screen.queryByRole('region', { name: /^Nezkontrolované/ })).not.toBeInTheDocument();
    });

    it('says the location is not part of the run, and leads back to the overview', async () => {
      stubApi({
        'GET /api/v1/me': () => jsonResponse(me),
        [`GET /api/v1/inventories/${runId}`]: () => jsonResponse(inventory({ id: runId, locations: [] })),
        [`GET /api/v1/inventories/${runId}/items`]: () => jsonResponse({ items: [] }),
      });
      renderApp(checklistUrl);
      expect(await screen.findByText('Lokalita v inventuře není')).toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'Zpět na přehled inventury' })).toHaveAttribute('href', `/inventories/${runId}`);
    });

    it('says the run does not exist on a 404, without a retry button', async () => {
      stubApi({
        'GET /api/v1/me': () => jsonResponse(me),
        [`GET /api/v1/inventories/${runId}`]: () => problem(404, 'not_found'),
      });
      renderApp(checklistUrl);
      expect(await screen.findByText('Inventura nenalezena')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Zkusit znovu' })).not.toBeInTheDocument();
    });

    it('offers a retry when the rows cannot be loaded', async () => {
      let fail = true;
      openChecklist([row('Mixér tyčový')], {
        items: () => (fail ? problem(500, 'internal_error') : jsonResponse({ items: [row('Mixér tyčový')] })),
      });
      const retry = await screen.findByRole('button', { name: 'Zkusit znovu' });
      // The header is there even though the list is not.
      expect(screen.getByRole('heading', { name: '0.19 – Teplá kuchyně', level: 1 })).toBeInTheDocument();
      fail = false;
      await userEvent.click(retry);
      expect(await checkbox('Mixér tyčový')).toBeInTheDocument();
    });
  });

  it('fetches the rows again every few seconds while the run is in progress, and never once it ended', () => {
    expect(inventoryItemsQueryOptions(runId, kitchen.id, true).refetchInterval).toBe(5000);
    expect(inventoryItemsQueryOptions(runId, kitchen.id, false).refetchInterval).toBe(false);
  });
});
