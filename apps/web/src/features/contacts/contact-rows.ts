import { type ContactDto, contactLimits, phoneNumber } from '@inventory/shared';
import { z } from 'zod';
import { isFormEmail } from '@/lib/email';

/** One contact as the form edits it: every field is text, an empty one means "none". */
export type ContactRow = { role: string; name: string; phone: string; email: string };

/** The part of a form's values that the contacts fieldset edits. */
export type ContactsValues = { contacts: ContactRow[] };

export const blankContact: ContactRow = { role: '', name: '', phone: '', email: '' };

/** A row nothing was typed into is left out, so an added row can stay empty. */
export const isBlankContact = (row: ContactRow) => !row.role && !row.name && !row.phone && !row.email;

/** The i18n keys the rows' messages can be (`contactsForm.*`); the fieldset turns them into Czech. */
export type ContactMessage =
  | 'contactsForm.roleRequired'
  | 'contactsForm.roleTooLong'
  | 'contactsForm.nameTooLong'
  | 'contactsForm.reachRequired'
  | 'contactsForm.phoneInvalid'
  | 'contactsForm.emailInvalid';

// The API checks the same limits again (`contactInput` in `@inventory/shared`).
export const contactRowSchema = z
  .object({
    role: z.string().trim().max(contactLimits.role, 'contactsForm.roleTooLong' satisfies ContactMessage),
    name: z.string().trim().max(contactLimits.name, 'contactsForm.nameTooLong' satisfies ContactMessage),
    phone: z
      .string()
      .trim()
      .refine(
        (value) => value === '' || phoneNumber.safeParse(value).success,
        'contactsForm.phoneInvalid' satisfies ContactMessage,
      ),
    email: z
      .string()
      .trim()
      .refine((value) => value === '' || isFormEmail(value), 'contactsForm.emailInvalid' satisfies ContactMessage),
  })
  .superRefine((row, ctx) => {
    if (isBlankContact(row)) return;
    if (!row.role) {
      ctx.addIssue({ code: 'custom', path: ['role'], message: 'contactsForm.roleRequired' satisfies ContactMessage });
    }
    if (!row.phone && !row.email) {
      ctx.addIssue({ code: 'custom', path: ['phone'], message: 'contactsForm.reachRequired' satisfies ContactMessage });
    }
  });

/** The form's rows for the contacts a record has. */
export function rowsOf(contacts: ContactDto[]): ContactRow[] {
  return contacts.map((contact) => ({
    role: contact.role,
    name: contact.name ?? '',
    phone: contact.phone ?? '',
    email: contact.email ?? '',
  }));
}

/** The contacts to send, in the form's order: empty rows left out, empty fields as `null`. */
export function contactsOf(rows: ContactRow[]): ContactDto[] {
  return rows
    .filter((row) => !isBlankContact(row))
    .map((row) => ({
      role: row.role.trim(),
      name: row.name.trim() || null,
      phone: row.phone.trim() || null,
      email: row.email.trim() || null,
    }));
}

const contactKey = (contact: ContactDto) => [contact.role, contact.name, contact.phone, contact.email];

/** Whether two lists hold the same contacts in the same order. */
export const sameContacts = (a: ContactDto[], b: ContactDto[]) =>
  JSON.stringify(a.map(contactKey)) === JSON.stringify(b.map(contactKey));
