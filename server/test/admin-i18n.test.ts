import path from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error – reines JavaScript ohne Typen
import { transform } from '../../admin/i18n/transform.mjs';

const admin = path.resolve(import.meta.dirname, '../../admin');
const keys = (template: string): string[] =>
  [...((transform(`<template>${template}</template>`, path.join(admin, 'src/views/Probe.vue'), path.join(admin, 'src/lib/i18n.ts'))?.keys as Set<string> | undefined) ?? [])];

describe('Texte der Oberfläche beim Bauen erkennen', () => {
  it('Platzhalter und Beschriftung eines Textfelds sind Texte, sein Inhalt nicht', () => {
    expect(keys('<textarea placeholder="Frage stellen …" aria-label="Deine Frage">Bleibt wörtlich</textarea>')).toEqual(['Frage stellen …', 'Deine Frage']);
  });
  it('data-no-i18n und Code bleiben wörtlich', () => {
    expect(keys('<textarea data-no-i18n placeholder="Frage stellen …" />')).toEqual([]);
    expect(keys('<pre><textarea placeholder="Frage stellen …" /></pre>')).toEqual([]);
    expect(keys('<code title="Ein Text">Noch Text</code>')).toEqual([]);
  });
});
