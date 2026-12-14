import type { ManufacturerDetailDto, ManufacturerDto, RankedProviderDto } from '@inventory/shared';
import { contactDto, recordDto } from '../../http/dto.ts';
import type { Manufacturer } from './repository.ts';
import type { ManufacturerDetail, RankedProviderWithContacts } from './service.ts';

export function toManufacturerDto(row: Manufacturer): ManufacturerDto {
  return { ...recordDto(row), name: row.name, note: row.note };
}

export function toRankedProviderDto(row: RankedProviderWithContacts): RankedProviderDto {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    web: row.web,
    archivedAt: row.archivedAt?.toISOString() ?? null,
    priority: row.priority,
    contacts: row.contacts.map(contactDto),
  };
}

export function toManufacturerDetailDto(row: ManufacturerDetail): ManufacturerDetailDto {
  return { ...toManufacturerDto(row), providers: row.providers.map(toRankedProviderDto) };
}
