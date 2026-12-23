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
  const text = input.replace(/^\s*(mailto|tel):/i, '').trim();
  // „+49 (0) 151 …“: Die Null in Klammern darf bei der Vorwahl eines Landes nicht mitgewählt werden
  return PREFIX[kind] + (kind === 'phone' ? text.replace(/^(\+[\d ]+)\(0\)\s*/, '$1').replace(/\./g, ' ') : text);
}

export const addressInput = {
  url: { type: 'text', placeholder: 'https://example.com' },
  email: { type: 'email', placeholder: 'name@example.com' },
  phone: { type: 'tel', placeholder: '+49 151 23456789' },
} as const;
