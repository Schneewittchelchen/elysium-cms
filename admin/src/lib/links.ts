/**
 * Adressen in Link-Feldern: Gespeichert wird immer eine gewöhnliche Adresse (`mailto:…`, `tel:…`) – so funktionieren
 * E-Mail- und Telefon-Links in jedem Frontend. Nur die Eingabe unterscheidet die Arten.
 */
export type AddressKind = 'url' | 'email' | 'phone';

const PREFIX: Record<AddressKind, string> = { url: '', email: 'mailto:', phone: 'tel:' };

export const kindOf = (href: string): AddressKind => (/^mailto:/i.test(href) ? 'email' : /^tel:/i.test(href) ? 'phone' : 'url');

/** Was im Eingabefeld steht: ohne `mailto:` bzw. `tel:` */
export const shownAddress = (href: string): string => href.slice(PREFIX[kindOf(href)].length);

/** Aus der Eingabe die Adresse. Wer eine ganze Adresse einfügt (`mailto:…`), bekommt sie nicht doppelt. */
export function toAddress(kind: AddressKind, input: string): string {
  if (kind === 'url') return input;
  // Aus Dokumenten Eingefügtes bringt geschützte Leerzeichen und Gedankenstriche mit
  const text = input.replace(/^(\s*(mailto|tel):)+/i, '').trim();
  if (kind === 'email') return PREFIX.email + text;
  const phone = text.replace(/\s+/g, ' ').replace(/[\u2010-\u2015\u2212]/g, '-').replace(/\./g, ' ');
  // „+49 (0) 151 …“: Die Null in Klammern darf bei der Vorwahl eines Landes nicht mitgewählt werden
  return PREFIX.phone + phone.replace(/^(\+[\d ]+)\(0\)\s*/, '$1');
}

/** Dieselbe Regel wie auf dem Server – was sie nicht besteht, entfernte er beim Speichern aus dem Text */
export const isAddress = (href: string): boolean =>
  href.length <= 2000 && !href.includes('\\') && /^(https?:\/\/[^\s]+|mailto:[^\s]+|tel:[+\d ()/-]+|\/(?!\/)[^\s]*|#[^\s]*)$/i.test(href);

export const addressInput = {
  url: { type: 'text', placeholder: 'https://example.com' },
  email: { type: 'email', placeholder: 'name@example.com' },
  phone: { type: 'tel', placeholder: '+49 151 23456789' },
} as const;
