import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from './helpers';
import { classifyIp, forbiddenTarget } from '../src/lib/net';
import { generateTypes, generateVueComponent } from '../src/content/typegen';
import type { ContentTypeDef } from '../src/core/types';

/** Sicherheit der neuen Funktionen: SSRF bei Webhooks, Rechte der Sicherungen, Code-Erzeugung, Bereichs-Kennzahlen. */
let t: TestApp;
afterEach(async () => {
  await t?.close();
});
const api = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown, cookie = t.token) => t.req({ method, url, payload: payload as object, cookie });

describe('Sicherheit (Ergänzungen)', () => {
  it('lässt Webhooks nicht an interne Dienste – in Produktion auch nicht ins private Netz', async () => {
    expect(classifyIp('169.254.169.254')).toBe('blocked');
    expect(classifyIp('::ffff:169.254.169.254')).toBe('blocked');
    expect(classifyIp('0.0.0.0')).toBe('blocked');
    expect(classifyIp('fe80::1')).toBe('blocked');
    expect(classifyIp('127.0.0.1')).toBe('private');
    expect(classifyIp('10.1.2.3')).toBe('private');
    expect(classifyIp('172.20.0.1')).toBe('private');
    expect(classifyIp('192.168.1.10')).toBe('private');
    expect(classifyIp('::1')).toBe('private');
    expect(classifyIp('fd12::1')).toBe('private');
    expect(classifyIp('93.184.216.34')).toBe('public');

    expect(await forbiddenTarget('http://169.254.169.254/latest/meta-data/', true)).toMatch(/gesperrt/);
    expect(await forbiddenTarget('http://[::ffff:a9fe:a9fe]/', true)).not.toBeNull();
    expect(await forbiddenTarget('http://127.0.0.1:4000/hook', true)).toBeNull();
    expect(await forbiddenTarget('http://127.0.0.1:4000/hook', false)).toMatch(/internen Netz/);
    expect(await forbiddenTarget('http://localhost/hook', false)).toMatch(/internen Netz/);

    // Ende-zu-Ende: auch das Testen eines solchen Webhooks schickt nichts los
    t = await createTestApp();
    const hook = (await api('POST', '/api/admin/webhooks', { name: 'Meta', url: 'http://169.254.169.254/latest', events: ['page:afterPublish'] })).json() as { id: number };
    const res = (await api('POST', `/api/admin/webhooks/${hook.id}/test`)).json() as { ok: boolean; status: number | null; attempts: number; error: string };
    expect(res).toMatchObject({ ok: false, status: null, attempts: 0 });
    expect(res.error).toMatch(/gesperrt/);
  });

  it('legt Sicherungen nur für den Server-Benutzer lesbar ab', async () => {
    t = await createTestApp({ demo: true });
    const view = (await api('POST', '/api/admin/backups')).json() as { dir: string; backups: { name: string }[] };
    const dir = path.join(view.dir, view.backups[0]!.name);
    const mode = (p: string) => fs.statSync(p).mode & 0o777;
    expect(mode(view.dir)).toBe(0o700);
    expect(mode(dir)).toBe(0o700);
    expect(mode(path.join(dir, 'elysium.sqlite'))).toBe(0o600);
  });

  it('erzeugt aus feindseligen Beschriftungen trotzdem sauberen Code', () => {
    const evil = '*/ export const pwned = 1; /* --> <script>alert(1)</script> <!--';
    const type: ContentTypeDef = {
      key: 'boese',
      name: evil,
      description: evil,
      icon: 'Square',
      group: '',
      kind: 'element',
      source: 'user',
      fields: [
        { key: 'titel', label: evil, type: 'text' },
        { key: 'an', label: evil, type: 'boolean' },
        { key: 'art', label: evil, type: 'select', options: [{ value: '--> x', label: 'x' }] },
        { key: 'ziel', label: evil, type: 'link' },
      ],
    } as unknown as ContentTypeDef;
    const types = generateTypes([type]);
    // Keine zusätzliche Anweisung im TypeScript, keine ausbrechenden HTML-Kommentare im Vue-Gerüst
    const file = ts.createSourceFile('t.ts', types, ts.ScriptTarget.ES2022);
    const exported = file.statements.flatMap((s) => (ts.isVariableStatement(s) ? s.declarationList.declarations.map((d) => d.name.getText(file)) : []));
    expect(exported).not.toContain('pwned');
    const vue = generateVueComponent(type);
    const comments = vue.match(/<!--[\s\S]*?-->/g) ?? [];
    for (const c of comments) expect(c.slice(4, -3)).not.toContain('--');
    expect(vue).not.toContain('<script>alert');
  });

  it('zeigt Benutzern mit Seitenbereich nur die Zahlen ihres Bereichs', async () => {
    t = await createTestApp({ demo: true });
    const all = ((await api('GET', '/api/admin/dashboard')).json() as { data: { stats: { pages: number } } }).data.stats.pages;
    const produkte = ((await api('GET', '/api/admin/pages')).json() as { id: number; path: string }[]).find((p) => p.path === '/produkte')!;
    const role = ((await api('POST', '/api/admin/roles', { name: 'Nur Produkte', permissions: ['pages.view'], pageMounts: [produkte.id] })).json() as { id: number }).id;
    expect((await api('POST', '/api/admin/users', { name: 'Bereich', email: 'bereich@example.com', password: 'auch-geheim-456', roleIds: [role] })).statusCode).toBe(200);
    const cookie = await t.login('bereich@example.com', 'auch-geheim-456');
    const mine = ((await api('GET', '/api/admin/dashboard', undefined, cookie)).json() as { data: { stats: { pages: number } } }).data.stats.pages;
    expect(mine).toBeLessThan(all);
    expect(mine).toBe(3); // Produkte, Produkt Alpha, Produkt Beta
  });

  it('begrenzt die öffentliche Suche je Absender', async () => {
    t = await createTestApp({ demo: true });
    const codes: number[] = [];
    for (let i = 0; i < 62; i++) codes.push((await t.app.inject({ method: 'GET', url: '/api/delivery/search?q=produkt', remoteAddress: '203.0.113.50' })).statusCode);
    expect(codes.slice(0, 60).every((c) => c === 200)).toBe(true);
    expect(codes.at(-1)).toBe(429);
  });
});
