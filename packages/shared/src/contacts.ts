import { z } from 'zod';
import { emailAddress, nullableText, phoneNumber, requiredText } from './fields.ts';

/** Longest text each field of a contact takes; the forms check the same limits. */
export const contactLimits = { role: 60, name: 120, phone: 30, email: 254 } as const;

/** The most contacts one location or one service provider keeps. */
export const MAX_CONTACTS = 20;

/** Someone to reach: "Správce", "Jan Novák", "+420 601 123 456". Kept by locations and service providers. */
export const contactSchema = z.object({
  role: z.string(),
  name: z.string().nullable(),
  phone: z.string().nullable(),
  email: z.string().nullable(),
});
export type ContactDto = z.infer<typeof contactSchema>;

/** A contact as sent: a role and a phone or an email (or both); a missing name, phone or email is none. */
export const contactInput = z
  .strictObject({
    role: requiredText(contactLimits.role),
    name: nullableText(contactLimits.name),
    phone: phoneNumber.nullable(),
    email: emailAddress.nullable(),
  })
  .partial({ name: true, phone: true, email: true })
  .refine((contact) => Boolean(contact.phone || contact.email), {
    message: 'A phone or an email is required',
    path: ['phone'],
  });
export type ContactInput = z.infer<typeof contactInput>;

/** The whole list of contacts, in the order to show them; it replaces the stored list. */
export const contactListInput = z.array(contactInput).max(MAX_CONTACTS);
