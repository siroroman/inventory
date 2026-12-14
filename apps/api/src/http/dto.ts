import type { ContactDto, recordFields } from '@inventory/shared';
import type { z } from 'zod';

type StoredContact = { role: string; name: string | null; phone: string | null; email: string | null };

/** A stored contact of a location or a service provider, as the API returns it. */
export function contactDto(row: StoredContact): ContactDto {
  return { role: row.role, name: row.name, phone: row.phone, email: row.email };
}

type StoredRecord = { id: string; version: number; archivedAt: Date | null; createdAt: Date; updatedAt: Date };

/** The fields every stored record carries, as the API returns them: timestamps become ISO strings. */
export function recordDto(row: StoredRecord): z.infer<z.ZodObject<typeof recordFields>> {
  return {
    id: row.id,
    version: row.version,
    archivedAt: row.archivedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
