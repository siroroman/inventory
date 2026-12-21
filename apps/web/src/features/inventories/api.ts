import { queryOptions } from '@tanstack/react-query';
import { pathLabel } from '@/features/locations/path';
import { api, unwrap } from '@/lib/api';
import { pagedListQueryOptions } from '@/lib/query';

/** How often a run in progress is fetched again, so everyone sees the others' checks. */
export const inventoryPollMs = 5000;

/**
 * One run with its counts, people and locations. A run in progress is fetched again every few
 * seconds while its screen is visible (TanStack pauses it in a hidden tab); an ended one never changes.
 */
export const inventoryQueryOptions = (id: string) =>
  queryOptions({
    queryKey: ['inventories', 'detail', id],
    queryFn: () => unwrap(api.api.v1.inventories[':id'].$get({ param: { id } })),
    staleTime: 0,
    refetchInterval: (query) => (query.state.data?.status === 'in_progress' ? inventoryPollMs : false),
  });

export const inventoryItemsQueryKey = (id: string, locationId: string) =>
  ['inventories', 'items', id, locationId] as const;

/**
 * Every row of one location of a run (not paged: a location holds at most a few hundred). Fetched
 * again every few seconds while the run is in progress and its screen is visible, like the run.
 */
export const inventoryItemsQueryOptions = (id: string, locationId: string, inProgress: boolean) =>
  queryOptions({
    queryKey: inventoryItemsQueryKey(id, locationId),
    queryFn: () => unwrap(api.api.v1.inventories[':id'].items.$get({ param: { id }, query: { locationId } })),
    staleTime: 0,
    refetchInterval: inProgress ? inventoryPollMs : false,
  });

/** Every item of a run with its result and identifiers, for the CSV export (not cached: a snapshot). */
export const fetchInventoryExport = (id: string) =>
  unwrap(api.api.v1.inventories[':id'].export.$get({ param: { id } }));

/** Ticks an item by hand. An item somebody else ticked first is left as it is; the answer says who. */
export const checkInventoryItem = (id: string, itemId: string) =>
  unwrap(api.api.v1.inventories[':id'].items[':itemId'].check.$post({ param: { id, itemId } }));

export const uncheckInventoryItem = (id: string, itemId: string) =>
  unwrap(api.api.v1.inventories[':id'].items[':itemId'].uncheck.$post({ param: { id, itemId } }));

/** Flags an unchecked item of the list as missing. An item somebody checked first stays checked; the answer says so. */
export const markInventoryItemMissing = (id: string, itemId: string) =>
  unwrap(api.api.v1.inventories[':id'].items[':itemId']['mark-missing'].$post({ param: { id, itemId } }));

/** Takes the missing flag of an item back; the item is not checked. */
export const unmarkInventoryItemMissing = (id: string, itemId: string) =>
  unwrap(api.api.v1.inventories[':id'].items[':itemId']['unmark-missing'].$post({ param: { id, itemId } }));

/**
 * Writes the note of an item of a run in progress, or takes it away (`null`). The note belongs to this
 * run, not to the item; the accountant gets it in the CSV export.
 */
export const setInventoryItemNote = (id: string, itemId: string, note: string | null) =>
  unwrap(api.api.v1.inventories[':id'].items[':itemId'].note.$put({ param: { id, itemId }, json: { note } }));

/**
 * Checks an item by the code on its label. `locationId` is the checklist the scanner was opened
 * from (nothing for the overview). The answer says what happened, see `scanResultSchema`.
 */
export const scanInventory = (id: string, body: { code: string; locationId?: string }) =>
  unwrap(api.api.v1.inventories[':id'].scans.$post({ param: { id }, json: { ...body, method: 'scan' } }));

export const cancelInventory = (id: string, version: number) =>
  unwrap(api.api.v1.inventories[':id'].cancel.$post({ param: { id }, json: { version } }));

/** Ends a run in progress; the items flagged as missing are the ones missing, the other unchecked ones stay not checked. */
export const finishInventory = (id: string, version: number) =>
  unwrap(api.api.v1.inventories[':id'].finish.$post({ param: { id }, json: { version } }));

/** Takes a finished run back into progress; checks and missing flags stay. */
export const reopenInventory = (id: string, version: number) =>
  unwrap(api.api.v1.inventories[':id'].reopen.$post({ param: { id }, json: { version } }));

/** Puts the items added since the start on the list of a run in progress, unchecked (`addableCount`). */
export const addInventoryItems = (id: string) =>
  unwrap(api.api.v1.inventories[':id']['add-items'].$post({ param: { id } }));

export const archiveInventory = (id: string, version: number) =>
  unwrap(api.api.v1.inventories[':id'].archive.$post({ param: { id }, json: { version } }));

export const restoreInventory = (id: string, version: number) =>
  unwrap(api.api.v1.inventories[':id'].restore.$post({ param: { id }, json: { version } }));

/**
 * Locations at every level matching `q`, each followed by those below it. The label is the name;
 * the hint tells equal names apart: the ID and the locations above.
 */
export const inventoryRootPickerOptions = (q: string) => ({
  queryKey: ['locations', 'inventory-picker', q] as const,
  queryFn: async () => {
    const query = q ? { q, withSubLocations: 'true' as const, limit: '20' } : { limit: '20' };
    const page = await unwrap(api.api.v1.locations.$get({ query }));
    return page.items.map((location) => ({
      id: location.id,
      label: location.name,
      hint: [location.code, pathLabel(location.path.slice(0, -1))].filter(Boolean).join(' · '),
    }));
  },
});

/** What a run on the location would check, and the run in progress it would clash with. Always fresh. */
/**
 * What a run on the location would check, only the items with an external ID of `scopeSource` when
 * one is given, and the sources to choose from. A change of the scope keeps showing the last answer
 * for the same location until the new one is in, so the screen does not flicker.
 */
export const inventoryPreviewQueryOptions = (locationId: string, scopeSource: string | null = null) =>
  queryOptions({
    queryKey: ['inventories', 'preview', locationId, scopeSource ?? ''],
    queryFn: () =>
      unwrap(
        api.api.v1.inventories.preview.$get({ query: { locationId, ...(scopeSource !== null && { scopeSource }) } }),
      ),
    staleTime: 0,
    placeholderData: (previous, previousQuery) => (previousQuery?.queryKey[2] === locationId ? previous : undefined),
  });

/** Starts a run on the location; with `scopeSource` only the items with an external ID of that source go on its list. */
export const startInventory = (locationId: string, scopeSource: string | null = null) =>
  unwrap(api.api.v1.inventories.$post({ json: { locationId, scopeSource } }));

/**
 * Pages of the runs in progress (`open`, newest start first) or the finished and cancelled ones
 * (`closed`, newest end first), or with `archived` the archived runs; `q` searches the root
 * location. Always fetched fresh, so the tab shows the others' runs when it is opened or focused.
 */
export const inventoryListQueryOptions = (state: 'open' | 'closed', q: string, archived = false) => ({
  ...pagedListQueryOptions(
    `inventories:${state}`,
    q,
    ({ q: search, archived: onlyArchived, cursor, limit }) =>
      unwrap(api.api.v1.inventories.$get({ query: { q: search, archived: onlyArchived, cursor, limit, state } })),
    archived,
  ),
  staleTime: 0,
});
