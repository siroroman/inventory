import { contactLimits, MAX_CONTACTS } from '@inventory/shared';
import { Plus, Trash2 } from 'lucide-react';
import type { ComponentProps } from 'react';
import { useFieldArray, useFormContext } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { type ContactMessage, type ContactRow, type ContactsValues, blankContact } from './contact-rows';

/** What the list is for: it decides the hint, the example role and the role suggestions. */
export type ContactsKind = 'location' | 'provider';

// Suggestions for the role field; any other text is fine too.
const ROLE_SUGGESTIONS = {
  location: [
    'contactsForm.location.roles.owner',
    'contactsForm.location.roles.manager',
    'contactsForm.location.roles.store',
    'contactsForm.location.roles.head',
    'contactsForm.location.roles.maintenance',
  ],
  provider: [
    'contactsForm.provider.roles.dispatch',
    'contactsForm.provider.roles.technician',
    'contactsForm.provider.roles.sales',
    'contactsForm.provider.roles.invoicing',
  ],
} as const;

/** One labelled input of a contact row, with its error under it. */
function ContactField({
  id,
  label,
  error,
  ...input
}: ComponentProps<typeof Input> & { id: string; label: string; error: string | undefined }) {
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        autoComplete="off"
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-error` : undefined}
        {...input}
      />
      {error && (
        <p id={`${id}-error`} className="text-sm text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}

/**
 * The "Kontakty" part of a form: rows of role, name, phone and email that are added and removed as
 * needed. It edits the `contacts` array of the surrounding `FormProvider`, whose schema holds
 * `z.array(contactRowSchema)`. `idPrefix` keeps the ids of two such lists apart.
 */
export function ContactsFieldset({ kind, idPrefix }: { kind: ContactsKind; idPrefix: string }) {
  const { t } = useTranslation();
  const {
    register,
    control,
    formState: { errors },
  } = useFormContext<ContactsValues>();
  const contacts = useFieldArray({ control, name: 'contacts' });
  const hintId = `${idPrefix}-contacts-hint`;
  const rolesId = `${idPrefix}-contact-roles`;

  return (
    <fieldset className="flex min-w-0 flex-col gap-3" aria-describedby={hintId}>
      <legend className="mb-1.5 text-sm leading-none font-medium">{t('contactsForm.title')}</legend>
      <p id={hintId} className="text-xs text-muted-foreground">
        {t(`contactsForm.${kind}.hint`)}
      </p>
      {contacts.fields.length > 0 && (
        <ul className="flex flex-col gap-3">
          {contacts.fields.map((row, index) => {
            const rowErrors = errors.contacts?.[index];
            const id = (field: keyof ContactRow) => `${idPrefix}-contact-${index}-${field}`;
            const error = (field: keyof ContactRow, max = 0) => {
              const message = rowErrors?.[field]?.message as ContactMessage | undefined;
              return message && t(message, { max });
            };
            return (
              <li key={row.id}>
                <fieldset className="flex min-w-0 items-start gap-2 rounded-md border p-3">
                  <legend className="sr-only">{t('contactsForm.group', { n: index + 1 })}</legend>
                  <div className="grid min-w-0 flex-1 gap-3 sm:grid-cols-2">
                    <ContactField
                      id={id('role')}
                      label={t('contactsForm.role')}
                      error={error('role', contactLimits.role)}
                      list={rolesId}
                      placeholder={t(`contactsForm.${kind}.rolePlaceholder`)}
                      maxLength={contactLimits.role}
                      {...register(`contacts.${index}.role`)}
                    />
                    <ContactField
                      id={id('name')}
                      label={t('contactsForm.name')}
                      error={error('name', contactLimits.name)}
                      maxLength={contactLimits.name}
                      {...register(`contacts.${index}.name`)}
                    />
                    <ContactField
                      id={id('phone')}
                      label={t('contactsForm.phone')}
                      error={error('phone')}
                      type="tel"
                      inputMode="tel"
                      maxLength={contactLimits.phone}
                      {...register(`contacts.${index}.phone`)}
                    />
                    <ContactField
                      id={id('email')}
                      label={t('contactsForm.email')}
                      error={error('email')}
                      type="email"
                      inputMode="email"
                      maxLength={contactLimits.email}
                      {...register(`contacts.${index}.email`)}
                    />
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    size="icon"
                    aria-label={t('contactsForm.remove', { n: index + 1 })}
                    onClick={() => contacts.remove(index)}
                  >
                    <Trash2 aria-hidden />
                  </Button>
                </fieldset>
              </li>
            );
          })}
        </ul>
      )}
      {contacts.fields.length < MAX_CONTACTS && (
        <Button type="button" variant="outline" className="self-start" onClick={() => contacts.append(blankContact)}>
          <Plus aria-hidden />
          {t('contactsForm.add')}
        </Button>
      )}
      <datalist id={rolesId}>
        {ROLE_SUGGESTIONS[kind].map((key) => (
          <option key={key} value={t(key)} />
        ))}
      </datalist>
    </fieldset>
  );
}
