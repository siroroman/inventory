import { describe, expect, it } from 'vitest';
import { contactInput, contactListInput, MAX_CONTACTS } from '../src/index.ts';

describe('contacts', () => {
  const contact = { role: ' Správce ', name: ' Jan Novák ', phone: ' +420 601 123 456 ', email: ' novak@example.cz ' };

  it('trims a contact and needs only a role and a phone or an email', () => {
    expect(contactInput.parse(contact)).toEqual({
      role: 'Správce',
      name: 'Jan Novák',
      phone: '+420 601 123 456',
      email: 'novak@example.cz',
    });
    expect(contactInput.parse({ role: 'Prodejna', phone: '495111222' })).toEqual({ role: 'Prodejna', phone: '495111222' });
    expect(contactInput.parse({ role: 'Majitel', phone: null, email: 'a@b.cz' })).toMatchObject({ email: 'a@b.cz' });
  });

  it.each(['601 123 456', '+420601123456', '(495) 111-222', '112'])('takes the phone %j', (phone) => {
    expect(contactInput.safeParse({ role: 'x', phone }).success).toBe(true);
  });

  it.each(['', '12', '601 123 456 ext. 5', '420+601', 'tel:601123456', '+', '0'.repeat(31)])(
    'refuses the phone %j',
    (phone) => {
      expect(contactInput.safeParse({ role: 'x', phone }).success).toBe(false);
    },
  );

  it('refuses a contact nobody can reach, a blank role, a bad email and unknown keys', () => {
    for (const body of [
      { role: 'Správce' },
      { role: 'Správce', name: 'Jan Novák', phone: null, email: null },
      { role: ' ', phone: '601123456' },
      { role: 'x'.repeat(61), phone: '601123456' },
      { role: 'Správce', email: 'novak' },
      { role: 'Správce', phone: '601123456', note: 'x' },
    ]) {
      expect(contactInput.safeParse(body).success, JSON.stringify(body)).toBe(false);
    }
  });
});

describe('contactListInput', () => {
  const one = { role: 'Dispečink', phone: '601123456' };

  it('takes up to MAX_CONTACTS contacts, none included', () => {
    expect(contactListInput.parse([])).toEqual([]);
    expect(contactListInput.parse(Array(MAX_CONTACTS).fill(one))).toHaveLength(MAX_CONTACTS);
    expect(contactListInput.safeParse(Array(MAX_CONTACTS + 1).fill(one)).success).toBe(false);
  });

  it('refuses the whole list when one contact is bad', () => {
    expect(contactListInput.safeParse([one, { role: 'Technik' }]).success).toBe(false);
  });
});
