import type { ContactDto } from '@inventory/shared';
import { useTranslation } from 'react-i18next';
import { ContactButtons } from '@/components/contact-buttons';

/** Who a contact is, for the buttons' labels: "Správce Jan Novák". */
export const contactWho = (contact: Pick<ContactDto, 'role' | 'name'>) =>
  [contact.role, contact.name].filter(Boolean).join(' ');

/**
 * The contacts of a location or a supplier as a detail lists them: who, the number and the address,
 * and the buttons to reach them.
 */
export function ContactList({ contacts }: { contacts: ContactDto[] }) {
  const { t } = useTranslation();
  return (
    // Narrow on a wide screen, so the buttons stay next to the number they call.
    <ul className="flex flex-col gap-3 sm:max-w-md">
      {contacts.map((contact, index) => {
        const who = contactWho(contact);
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: contacts have no id and a save replaces the whole list
          <li key={index} className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <p>
                <span className="font-semibold">{contact.role}</span>
                {contact.name && <span> · {contact.name}</span>}
              </p>
              {contact.phone && <p className="tabular-nums">{contact.phone}</p>}
              {contact.email && <p className="break-all text-muted-foreground">{contact.email}</p>}
            </div>
            <ContactButtons
              phone={contact.phone}
              email={contact.email}
              labels={{ call: t('contactList.call', { who }), email: t('contactList.email', { who }) }}
            />
          </li>
        );
      })}
    </ul>
  );
}
