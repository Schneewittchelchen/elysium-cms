import { describe, expect, it } from 'vitest';
import { isAddress, kindOf, shownAddress, toAddress } from '../../admin/src/lib/links';
import { isSafeUrl, tidyAddress } from '../src/lib/text';

describe('Link-Feld: E-Mail und Telefon', () => {
  it('speichert gewöhnliche Adressen, die der Server annimmt', () => {
    for (const [kind, input, href] of [
      ['email', ' hallo@example.com ', 'mailto:hallo@example.com'],
      ['email', 'mailto:hallo@example.com', 'mailto:hallo@example.com'],
      ['phone', '0151 / 234-56', 'tel:0151 / 234-56'],
      ['phone', '+49 (0) 151 23456', 'tel:+49 151 23456'],
      ['phone', '0151.234.56', 'tel:0151 234 56'],
      ['phone', '+49\u00a0151 – 234', 'tel:+49 151 - 234'],
      ['phone', 'tel:tel:0151', 'tel:0151'],
      ['email', 'mailto:mailto:a@b.de', 'mailto:a@b.de'],
      ['url', 'https://example.com', 'https://example.com'],
    ] as const) {
      expect(toAddress(kind, input)).toBe(href);
      expect(isSafeUrl(href)).toBe(true);
      expect(isAddress(href)).toBe(true);
      // Der Server räumt genauso auf – mit ⌘S verlässt man das Feld nicht
      if (kind !== 'url') expect(tidyAddress(input.includes(':') ? input : `${kind === 'email' ? 'mailto' : 'tel'}:${input}`)).toBe(href);
      expect(kindOf(href)).toBe(kind);
    }
    expect(shownAddress('mailto:a@b.de')).toBe('a@b.de');
    expect(shownAddress('tel:+49 1')).toBe('+49 1');
    expect(shownAddress('/kontakt')).toBe('/kontakt');
  });
});
