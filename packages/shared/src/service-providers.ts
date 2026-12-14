import { z } from 'zod';
import { contactListInput, contactSchema } from './contacts.ts';
import { hasChange, nullableText, pageOf, recordFields, requiredText, timestamp } from './fields.ts';
import { archivedQuery, searchPageQuery, versionField } from './http.ts';

/**
 * A web link the SPA renders as an anchor: only http(s), so a `javascript:` link never gets in,
 * and no `user:pass@`, so `https://known-supplier.cz@elsewhere.test` cannot pose as a trusted host.
 */
const web = z
  .string()
  .trim()
  .max(2048)
  .pipe(z.url({ protocol: /^https?$/ }))
  .refine((link) => {
    // Runs even when the URL check failed, so an unparsable link is left to that check.
    const url = URL.canParse(link) ? new URL(link) : undefined;
    return !url?.username && !url?.password;
  });

/** The same rules, for a form to check before it sends. */
export { web as serviceProviderWeb };

const providerFields = {
  name: requiredText(120),
  web: web.nullable(),
  note: nullableText(2000),
};

export const serviceProviderSchema = z.object({
  ...recordFields,
  code: z.string(),
  ...providerFields,
});
export type ServiceProviderDto = z.infer<typeof serviceProviderSchema>;

/** A brand the provider services, with this provider's priority for it (1 is contacted first). */
export const servicedBrandSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  archivedAt: timestamp.nullable(),
  priority: z.number().int().min(1),
});
export type ServicedBrandDto = z.infer<typeof servicedBrandSchema>;

/** A provider with who to reach (in the order they were entered) and the brands it services. */
export const serviceProviderDetailSchema = serviceProviderSchema.extend({
  contacts: z.array(contactSchema),
  manufacturers: z.array(servicedBrandSchema),
});
export type ServiceProviderDetailDto = z.infer<typeof serviceProviderDetailSchema>;

/** A page of the list: every row carries its brands, so the Suppliers tab can show them. */
export const serviceProviderListSchema = pageOf(serviceProviderDetailSchema);

/** The whole set of brands a provider services; saving it with the provider makes a form one request. */
const manufacturerIds = z.array(z.uuid()).max(100);

const optionalFields = { web: true, note: true, contacts: true, manufacturerIds: true } as const;

export const createServiceProviderBody = z
  .strictObject({ ...providerFields, contacts: contactListInput, manufacturerIds })
  .partial(optionalFields);
export type CreateServiceProviderBody = z.infer<typeof createServiceProviderBody>;

/**
 * Only the fields present change; `null` clears the web address or the note. `contacts`, when
 * present, replaces the whole list (`[]` clears it). `manufacturerIds`, when present, replaces the
 * brands the provider services (see `setManufacturersBody`).
 */
export const updateServiceProviderBody = z
  .strictObject({ ...providerFields, contacts: contactListInput, manufacturerIds, version: versionField })
  .partial({ name: true, ...optionalFields })
  .refine(hasChange, { message: 'Nothing to change' });
export type UpdateServiceProviderBody = z.infer<typeof updateServiceProviderBody>;

/** `archived=true` lists the archived providers instead of the active ones. */
export const serviceProviderListQuery = searchPageQuery.extend(archivedQuery.shape);

/**
 * The whole set of brands at once, based on the provider's `version`. A new brand ranks the
 * provider last for it; the order per brand is changed on the manufacturer. An empty list drops
 * the provider from every brand.
 */
export const setManufacturersBody = z.strictObject({ version: versionField, manufacturerIds });
export type SetManufacturersBody = z.infer<typeof setManufacturersBody>;
