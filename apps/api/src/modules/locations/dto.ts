import type { LocationDetailDto, LocationDto, LocationTypeDto } from '@inventory/shared';
import { contactDto, recordDto } from '../../http/dto.ts';
import type { LocationDetail, LocationSummary } from './service.ts';
import type { LocationType } from './repository.ts';

/** Only the record fields need converting (`recordDto`); the rest the database returns is JSON-ready. */
export function toLocationDto(row: LocationSummary): LocationDto {
  return {
    ...recordDto(row),
    code: row.code,
    name: row.name,
    parentId: row.parentId,
    type: row.type,
    address: row.address,
    note: row.note,
    path: row.path,
    allowsSubLocations: row.allowsSubLocations,
    itemCount: row.itemCount,
    childCount: row.childCount,
  };
}

export function toLocationDetailDto(row: LocationDetail): LocationDetailDto {
  return {
    ...toLocationDto(row),
    contacts: row.contacts.map(contactDto),
    inheritedContacts: row.inheritedContacts.map(({ location, contacts }) => ({
      location: { id: location.id, code: location.code, name: location.name },
      contacts: contacts.map(contactDto),
    })),
  };
}

export function toLocationTypeDto(row: LocationType): LocationTypeDto {
  return {
    ...recordDto(row),
    code: row.code,
    name: row.name,
    sortOrder: row.sortOrder,
    allowsSubLocations: row.allowsSubLocations,
  };
}
