import { describe, expect, it } from 'vitest';
import { kindOf, shownAddress, toAddress } from '../../admin/src/lib/links';
import { isSafeUrl } from '../src/lib/text';

describe('Link-Feld: E-Mail und Telefon', () => {
  it('speichert gewöhnliche Adressen, die der Server annimmt', () => {
    for (const [kind, input, href] of [
      ['email', ' hallo@example.com ', 'mailto:hallo@example.com'],
      ['email', 'mailto:hallo@example.com', 'mailto:hallo@example.com'],
      ['phone', '0151 / 234-56', 'tel:0151 / 234-56'],
      ['phone', '+49 (0) 151 23456', 'tel:+49 151 23456'],
      ['phone', '0151.234.56', 'tel:0151 234 56'],
      ['url', 'https://example.com', 'https://example.com'],
    ] as const) {
      expect(toAddress(kind, input)).toBe(href);
      expect(isSafeUrl(href)).toBe(true);
      expect(kindOf(href)).toBe(kind);
    }
    expect(shownAddress('mailto:a@b.de')).toBe('a@b.de');
    expect(shownAddress('tel:+49 1')).toBe('+49 1');
    expect(shownAddress('/kontakt')).toBe('/kontakt');
  });
});
