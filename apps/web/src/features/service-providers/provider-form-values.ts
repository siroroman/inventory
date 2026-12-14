import {
  type CreateServiceProviderBody,
  MAX_CONTACTS,
  type ServiceProviderDetailDto,
  serviceProviderWeb,
} from '@inventory/shared';
import { z } from 'zod';
import { contactRowSchema, contactsOf, rowsOf } from '@/features/contacts/contact-rows';

// Messages are i18n keys; the form turns them into Czech. The API validates again with the shared
// schemas, so these only need to catch what the user can fix before sending.
const optionalText = (max: number) => z.string().trim().max(max, 'providerForm.errors.tooLong');
const picked = z.object({ id: z.string(), label: z.string() });

/**
 * "novak-servis.cz" is meant as a web address: without a scheme, https is assumed. Only `scheme://`
 * counts as one, so "novak-servis.cz:8443" (a host and port) gets https too.
 */
const withScheme = (address: string) => (/^[a-z][a-z\d+.-]*:\/\//i.test(address) ? address : `https://${address}`);

export const providerFormSchema = z.object({
  name: z.string().trim().min(1, 'providerForm.errors.required').max(120, 'providerForm.errors.tooLong'),
  web: z
    .string()
    .trim()
    .refine((v) => v === '' || serviceProviderWeb.safeParse(withScheme(v)).success, 'providerForm.errors.web'),
  note: optionalText(2000),
  /** The people and numbers to reach the supplier, the first one being the main one. */
  contacts: z.array(contactRowSchema).max(MAX_CONTACTS),
  /** The brands the provider services. */
  brands: z.array(picked).max(100),
});

/** What the form edits: every field is text (or the picked brands), an empty one means "none". */
export type ProviderFormValues = z.input<typeof providerFormSchema>;

export const emptyProviderForm: ProviderFormValues = {
  name: '',
  web: '',
  note: '',
  contacts: [],
  brands: [],
};

export function providerToFormValues(provider: ServiceProviderDetailDto): ProviderFormValues {
  return {
    name: provider.name,
    web: provider.web ?? '',
    note: provider.note ?? '',
    contacts: rowsOf(provider.contacts),
    brands: provider.manufacturers.map(({ id, name }) => ({ id, label: name })),
  };
}

const orNull = (text: string) => text.trim() || null;

/** The API body for validated form values; an empty field becomes `null` (clears it on an edit). */
export function formValuesToBody(values: ProviderFormValues): CreateServiceProviderBody & { name: string } {
  return {
    name: values.name.trim(),
    web: values.web.trim() === '' ? null : withScheme(values.web.trim()),
    note: orNull(values.note),
    contacts: contactsOf(values.contacts),
    manufacturerIds: values.brands.map((brand) => brand.id),
  };
}

/**
 * Only what differs from the loaded supplier, so an edit never rewrites what it did not touch. The
 * contacts are one field (the whole list is sent when any row, or the order, differs); the brands
 * count as one field too and only as changed when the set differs, whatever the order they were
 * added in.
 */
export function changedFields(before: ProviderFormValues, after: ProviderFormValues) {
  const previous = formValuesToBody(before);
  const next = formValuesToBody(after);
  const sorted = (ids: string[] | undefined) => JSON.stringify([...(ids ?? [])].sort());
  return Object.fromEntries(
    Object.entries(next).filter(([key, value]) =>
      key === 'manufacturerIds'
        ? sorted(next.manufacturerIds) !== sorted(previous.manufacturerIds)
        : JSON.stringify(value) !== JSON.stringify(previous[key as keyof typeof previous]),
    ),
  );
}
