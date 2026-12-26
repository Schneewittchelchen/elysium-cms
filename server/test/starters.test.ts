/// <reference lib="dom" />
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import vm from 'node:vm';
import { afterEach, describe, expect, it, vi } from 'vitest';

// proxy.ts der Next-Vorlage braucht nur NextResponse.next – Next selbst ist hier nicht installiert
vi.mock('next/server', () => ({ NextResponse: { next: (init: unknown) => init } }));
import forms from '../../extensions/forms/index';
// @ts-expect-error – reines Node-Skript ohne Typen
import { outdated, STARTERS, STARTERS_DIR } from '../../scripts/sync-starters.mjs';
// @ts-expect-error – reines Node-Skript ohne Typen
import { wanted } from '../../scripts/release-files.mjs';
import { apiPath, fieldPrefix, fileUrl, galleryLayout, genericParts, homePath, imageAttrs, isCurrentUrl, isPreview, isSafePath, linkTarget, loadPage, onLiveChange, pageHead, richText, safeUrl, submitForm } from '../../starters/_shared/elysium/core';
import type { ElysiumMedia, ElysiumPageResponse } from '../../starters/_shared/types/elysium';
import { createTestApp, type TestApp } from './helpers';

/**
 * Frontend-Vorlagen (starters/): ein gemeinsamer Kern, der zu dem passt, was das CMS ausliefert, und fünf Vorlagen,
 * die ihn unverändert mitbringen.
 */
let t: TestApp;
afterEach(async () => {
  await t?.close();
});

const SHARED = path.join(STARTERS_DIR, '_shared');
const names = Object.keys(STARTERS as Record<string, string>);

/** Frische Installation mit Beispielseiten und eingeschalteter Extension „Formulare“ – darauf sind die Vorlagen gebaut */
async function freshInstall() {
  t = await createTestApp({ demo: true, extensions: [forms] });
  const enabled = await t.req({ method: 'POST', url: '/api/admin/extensions/forms/enable', cookie: t.token });
  expect(enabled.statusCode).toBe(200);
  return t;
}

describe('Frontend-Vorlagen', () => {
  it('bringen die Typen einer frischen Installation mit', async () => {
    await freshInstall();
    const types = (await t.req({ method: 'GET', url: '/api/delivery/types.ts' })).body;
    const file = path.join(SHARED, 'types', 'elysium.ts');
    // Nach einer Änderung an den Start-Inhaltstypen oder am Typen-Generator: UPDATE_STARTERS=1 npx vitest run test/starters.test.ts
    if (process.env.UPDATE_STARTERS) fs.writeFileSync(file, types);
    expect(fs.readFileSync(file, 'utf8')).toBe(types);
    for (const key of ['hero', 'text', 'text-image', 'faq', 'gallery', 'columns', 'cta', 'formular']) expect(types).toContain(`${JSON.stringify(key).replace(/^"([a-z]+)"$/, '$1')}: `);
  });

  it('teilen sich Kern, Typen, Aussehen und Typen-Skript unverändert', () => {
    expect(names).toEqual(['nuxt', 'next', 'react', 'vue', 'angular']);
    for (const name of names) expect(fs.existsSync(path.join(STARTERS_DIR, name, 'package.json')), `starters/${name}/package.json`).toBe(true);
    // Abgleichen mit: node scripts/sync-starters.mjs
    expect(outdated()).toEqual([]);
  });

  it('kommen vollständig ins Paket: keine Datei fällt durch die Regeln für Release und Installer', () => {
    const skipDirs = new Set(['node_modules', '.nuxt', '.output', '.next', '.angular', 'dist', '.vite', 'out']);
    const all: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (skipDirs.has(entry.name) || entry.name === '.DS_Store') continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        // Lokale Einstellungen (.env) gehören nie ins Paket – die Vorlage bringt dafür env.example mit
        else if (!/^\.env(\..*)?$/.test(entry.name) && !/\.(log|tsbuildinfo)$/.test(entry.name) && entry.name !== 'next-env.d.ts') all.push(path.relative(path.join(STARTERS_DIR, '..'), full).split(path.sep).join('/'));
      }
    };
    walk(STARTERS_DIR);
    expect(all.length).toBeGreaterThan(20);
    expect(all.filter((file) => !wanted(file))).toEqual([]);
    for (const name of names) expect(fs.existsSync(path.join(STARTERS_DIR, name, 'env.example')), `starters/${name}/env.example`).toBe(true);
  });
});

describe('Kern der Vorlagen', () => {
  const config = (app: TestApp) => ({ url: 'http://cms.test', env: 'Live', app });
  /** fetch, das die Anfragen des Kerns an die Test-Installation gibt (ohne Netz) */
  const viaApp = (app: TestApp, requests: string[] = [], followed = false): typeof fetch =>
    (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      requests.push(`${url.pathname}${url.search}`);
      const res = await app.req({ method: (init?.method ?? 'GET') as 'GET', url: `${url.pathname}${url.search}`, payload: init?.body ? JSON.parse(String(init.body)) : undefined });
      // Wie fetch: internen Weiterleitungen folgen (Location) – außer mit `redirect: 'manual'`, dann kommt die Weiterleitung
      // selbst zurück. Alles andere unverändert durchreichen.
      const location = res.headers.location;
      if (res.statusCode >= 300 && res.statusCode < 400 && typeof location === 'string' && init?.redirect !== 'manual') return viaApp(app, requests, true)(new URL(location, url), init);
      const headers = new Headers({ 'content-type': String(res.headers['content-type'] ?? 'application/json') });
      for (const name of ['location', 'x-elysium-redirect']) if (typeof res.headers[name] === 'string') headers.set(name, res.headers[name]);
      const response = new Response(res.body, { status: res.statusCode, headers });
      Object.defineProperty(response, 'url', { value: url.href });
      Object.defineProperty(response, 'redirected', { value: followed });
      return response;
    }) as typeof fetch;

  it('lädt Seiten, folgt Umbenennungen und reicht fremde Ziele nur als Weiterleitung weiter', async () => {
    await freshInstall();
    const realFetch = globalThis.fetch;
    globalThis.fetch = viaApp(t);
    try {
      const home = await loadPage(config(t), '/');
      expect(home.kind).toBe('page');
      if (home.kind !== 'page') return;
      expect(home.data.page.path).toBe('/');
      expect(home.data.page.elements[0]?.type).toBe('hero');
      expect(pageHead(home.data)).toMatchObject({ title: `Willkommen · ${home.data.site.name}`, description: 'Unsere neue Website.', lang: 'de' });

      // Andere Schreibweise → die Website stellt ihre Adresse um
      expect(await loadPage(config(t), '/Produkte/')).toEqual({ kind: 'page', data: expect.objectContaining({ page: expect.objectContaining({ path: '/produkte' }) }) });
      expect(await loadPage(config(t), '/PRODUKTE/produkt-alpha')).toMatchObject({ kind: 'page', data: { page: { path: '/produkte/produkt-alpha' } } });
      expect(await loadPage(config(t), '/gibt-es-nicht')).toEqual({ kind: 'not-found' });
      // Entwurf: für Besucher nicht da
      expect(await loadPage(config(t), '/kontakt')).toEqual({ kind: 'not-found' });
      // Nie ans CMS: Pfade, die dort auf andere Endpunkte zeigen würden
      for (const bad of ['/../api/admin/users', '/%2e%2e/api', '/a\\b', '/%zz', '/a\tb', '/a%0d%0ab']) expect(await loadPage(config(t), bad)).toEqual({ kind: 'not-found' });

      // Weiterleitungen aus dem CMS
      const add = (body: Record<string, unknown>) => t.req({ method: 'POST', url: '/api/admin/redirects', payload: body, cookie: t.token });
      expect((await add({ fromPath: '/alt', toUrl: 'https://example.org/neu', statusCode: 302 })).statusCode).toBeLessThan(300);
      expect((await add({ fromPath: '/frueher', toUrl: '/produkte', statusCode: 301 })).statusCode).toBeLessThan(300);
      expect(await loadPage(config(t), '/alt')).toEqual({ kind: 'redirect', to: 'https://example.org/neu', status: 302, external: true });
      expect(await loadPage(config(t), '/frueher')).toEqual({ kind: 'redirect', to: '/produkte', status: 301, external: false });
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it('übernimmt Art und Ziel einer internen Weiterleitung – auf dem Server genau, im Browser nie dauerhaft', async () => {
    await freshInstall();
    const add = (body: Record<string, unknown>) => t.req({ method: 'POST', url: '/api/admin/redirects', payload: body, cookie: t.token });
    expect((await add({ fromPath: '/vorher', toUrl: '/produkte', statusCode: 302 })).statusCode).toBeLessThan(300);
    expect((await add({ fromPath: '/frueher', toUrl: '/produkte', statusCode: 301 })).statusCode).toBeLessThan(300);
    // Das CMS behält die Umgebung im Location-Header – wer der Weiterleitung folgt, fragt weiter für dieselbe Umgebung
    const res = await t.req({ method: 'GET', url: '/page/vorher?env=Live' });
    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toBe('/page/produkte?env=Live');
    expect((await t.req({ method: 'GET', url: '/page/vorher?env=Sta%20ging' })).headers.location).toBe('/page/produkte?env=Sta%20ging');
    expect((await t.req({ method: 'GET', url: '/page/vorher' })).headers.location).toBe('/page/produkte');

    const realFetch = globalThis.fetch;
    try {
      // Auf dem Server (SSR): Die Weiterleitung kommt selbst zurück – mit dem Status aus dem CMS
      const requests: string[] = [];
      globalThis.fetch = viaApp(t, requests);
      expect(await loadPage(config(t), '/vorher')).toEqual({ kind: 'redirect', to: '/produkte', status: 302, external: false });
      expect(await loadPage(config(t), '/frueher')).toEqual({ kind: 'redirect', to: '/produkte', status: 301, external: false });
      expect(requests).toEqual(['/page/vorher?env=Live', '/page/frueher?env=Live']);

      // Im Browser folgt fetch der Weiterleitung; aus einer vorübergehenden wird dabei keine dauerhafte
      vi.stubGlobal('window', {});
      const followed: string[] = [];
      globalThis.fetch = viaApp(t, followed);
      expect(await loadPage(config(t), '/vorher')).toEqual({ kind: 'redirect', to: '/produkte', status: 302, external: false });
      expect(followed).toEqual(['/page/vorher?env=Live', '/page/produkte?env=Live']);
    } finally {
      vi.unstubAllGlobals();
      globalThis.fetch = realFetch;
    }
  });

  it('wartet nicht ewig auf das CMS: nach 10 Sekunden ist Schluss', async () => {
    const realFetch = globalThis.fetch;
    const timeouts: number[] = [];
    let timeout = new AbortController();
    vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms: number) => {
      timeouts.push(ms);
      timeout = new AbortController();
      return timeout.signal;
    });
    /** fetch, das nie antwortet – nur ein Abbruch beendet es (wie bei einem hängenden CMS) */
    let seen: AbortSignal | null | undefined;
    globalThis.fetch = ((_input: RequestInfo | URL, init?: RequestInit) => {
      seen = init?.signal;
      return new Promise((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(new DOMException('Zeit abgelaufen', 'TimeoutError'))));
    }) as typeof fetch;
    try {
      const page = loadPage({ url: 'http://cms.test' }, '/');
      await Promise.resolve();
      timeout.abort();
      expect(await page).toEqual({ kind: 'error' });

      // Ein eigenes Signal des Aufrufers gilt weiterhin – zusätzlich zur Zeitgrenze
      const own = new AbortController();
      const cancelled = loadPage({ url: 'http://cms.test' }, '/', { signal: own.signal });
      await Promise.resolve();
      expect(seen?.aborted).toBe(false);
      own.abort();
      expect(await cancelled).toEqual({ kind: 'error' });

      const sent = submitForm({ url: 'http://cms.test' }, 1, { values: [], website: '', elapsedMs: 5000 });
      await Promise.resolve();
      timeout.abort();
      expect(await sent).toMatchObject({ ok: false });
      expect(timeouts).toEqual([10_000, 10_000, 10_000]);
    } finally {
      vi.restoreAllMocks();
      globalThis.fetch = realFetch;
    }
  });

  it('lädt Seiten auch in Browsern ohne AbortSignal.timeout (Safari vor 16)', async () => {
    const realFetch = globalThis.fetch;
    const realTimeout = AbortSignal.timeout;
    // @ts-expect-error – so sieht ein alter Browser aus
    delete AbortSignal.timeout;
    globalThis.fetch = (async () => new Response(JSON.stringify({ page: { path: '/', kind: 'page' } }), { status: 200, headers: { 'content-type': 'application/json' } })) as typeof fetch;
    try {
      expect((await loadPage({ url: 'http://cms.test' }, '/')).kind).toBe('page');
    } finally {
      AbortSignal.timeout = realTimeout;
      globalThis.fetch = realFetch;
    }
  });

  it('hält die Live-Updates nur offen, solange der Tab zu sehen ist – und lädt nicht alle gleichzeitig nach', () => {
    class FakeEventSource {
      static all: FakeEventSource[] = [];
      closed = false;
      listeners: Record<string, (() => void)[]> = {};
      constructor(public url: string) {
        FakeEventSource.all.push(this);
      }
      addEventListener(name: string, cb: () => void) {
        (this.listeners[name] ??= []).push(cb);
      }
      emit(name: string) {
        for (const cb of this.listeners[name] ?? []) cb();
      }
      close() {
        this.closed = true;
      }
    }
    const docListeners: Record<string, (() => void)[]> = {};
    const doc = {
      visibilityState: 'visible',
      addEventListener: (name: string, cb: () => void) => (docListeners[name] ??= []).push(cb),
      removeEventListener: (name: string, cb: () => void) => (docListeners[name] = (docListeners[name] ?? []).filter((c) => c !== cb)),
    };
    const setVisibility = (state: 'visible' | 'hidden') => {
      doc.visibilityState = state;
      for (const cb of docListeners.visibilitychange ?? []) cb();
    };
    const win: Record<string, unknown> = { location: { search: '' } };
    win.parent = win;
    vi.stubGlobal('window', win);
    vi.stubGlobal('document', doc);
    vi.stubGlobal('EventSource', FakeEventSource);
    vi.useFakeTimers();
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    try {
      let calls = 0;
      const off = onLiveChange({ url: 'http://cms.test/' }, () => calls++);
      expect(FakeEventSource.all.map((s) => s.url)).toEqual(['http://cms.test/api/delivery/events']);

      // Eine Veröffentlichung: nachgeladen wird nach einer zufälligen Wartezeit, nicht von allen Besuchern im selben Moment
      FakeEventSource.all[0]!.emit('change');
      vi.advanceTimersByTime(200);
      expect(calls).toBe(0);
      vi.advanceTimersByTime(1500);
      expect(calls).toBe(1);

      // Tab im Hintergrund: Verbindung zu. Wieder sichtbar: neue Verbindung und einmal nachladen
      setVisibility('hidden');
      expect(FakeEventSource.all[0]!.closed).toBe(true);
      setVisibility('visible');
      expect(FakeEventSource.all).toHaveLength(2);
      expect(FakeEventSource.all[1]!.closed).toBe(false);
      vi.advanceTimersByTime(2000);
      expect(calls).toBe(2);
      // Ein zweites „sichtbar“ öffnet keine weitere Verbindung
      setVisibility('visible');
      expect(FakeEventSource.all).toHaveLength(2);

      off();
      expect(FakeEventSource.all[1]!.closed).toBe(true);
      setVisibility('hidden');
      setVisibility('visible');
      expect(FakeEventSource.all).toHaveLength(2);

      // Ein Tab, der im Hintergrund geöffnet wird, verbindet sich erst, wenn er zu sehen ist
      doc.visibilityState = 'hidden';
      const off2 = onLiveChange({ url: 'http://cms.test' }, () => calls++);
      expect(FakeEventSource.all).toHaveLength(2);
      setVisibility('visible');
      expect(FakeEventSource.all).toHaveLength(3);
      off2();

      // In der Vorschau und im iframe bleibt es aus
      win.location = { search: '?elysium-preview=1' };
      onLiveChange({ url: 'http://cms.test' }, () => calls++);
      win.location = { search: '' };
      win.parent = {};
      onLiveChange({ url: 'http://cms.test' }, () => calls++);
      expect(FakeEventSource.all).toHaveLength(3);
    } finally {
      vi.useRealTimers();
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
    }
  });

  it('bauen auch ohne die Extension „Formulare“: Komponenten nutzen nur Typen, die es immer gibt', async () => {
    // Ohne Extension erzeugt `npm run types` keinen Typ „FormularData“ – die Vorlagen müssen trotzdem bauen
    t = await createTestApp({ demo: true });
    const types = (await t.req({ method: 'GET', url: '/api/delivery/types.ts' })).body;
    expect(types).not.toContain('FormularData');
    const exported = new Set([...types.matchAll(/^export (?:interface|type) (\w+)/gm)].map((m) => m[1]));
    const skipDirs = new Set(['node_modules', '.nuxt', '.output', '.next', '.angular', 'dist', '.vite', 'out', 'types']);
    const missing: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (skipDirs.has(entry.name)) continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (/\.(ts|tsx|vue)$/.test(entry.name)) {
          for (const m of fs.readFileSync(full, 'utf8').matchAll(/import\s+(?:type\s+)?\{([^}]*)\}\s+from\s+['"][^'"]*types\/elysium['"]/g)) {
            for (const name of m[1]!.split(',').map((n) => n.trim().replace(/^type\s+/, '').split(/\s+as\s+/)[0]!).filter(Boolean)) {
              if (!exported.has(name)) missing.push(`${path.relative(STARTERS_DIR, full)}: ${name}`);
            }
          }
        }
      }
    };
    walk(STARTERS_DIR);
    expect(missing).toEqual([]);
  });

  it('Vorschau-Wartezustand in Nuxt und Next: nicht in den Suchindex, nicht zwischenspeichern', () => {
    const read = (file: string) => fs.readFileSync(path.join(STARTERS_DIR, file), 'utf8');
    // Nuxt: noindex in der Seite, solange sie auf den Editor wartet; der Server schickt dafür „no-store“
    expect(read('nuxt/app/pages/[...slug].vue')).toMatch(/robots:\s*\(\)\s*=>[^\n]*inPreview\.value[^\n]*noindex/);
    expect(read('nuxt/app/middleware/elysium.global.ts')).toMatch(/isPreview\(to\.query\)[\s\S]*no-store/);
    // Next: Kopfangaben mit noindex, wenn die Seite in der Vorschau (noch) nicht vom CMS kommt
    expect(read('next/src/app/[[...slug]]/page.tsx')).toMatch(/generateMetadata\([^)]*searchParams[\s\S]*isPreview\([\s\S]*index: false/);
  });

  it('Next: das Layout bekommt nur den Pfad, den proxy.ts selbst gesetzt hat – nie einen vom Besucher', async () => {
    // Über die Adresse geladen: Die Typprüfung des Servers kennt Next nicht
    const mod = (await import(pathToFileURL(path.join(STARTERS_DIR, 'next', 'src', 'proxy.ts')).href)) as { proxy: (req: unknown) => unknown; config?: { matcher?: unknown } };
    // proxy.ts läuft für jeden Pfad: Wo es nicht liefe, käme die Kopfzeile des Besuchers unverändert beim Layout an
    expect(mod.config?.matcher).toBeUndefined();
    const forwarded = (pathname: string) => {
      const res = mod.proxy({ headers: new Headers({ 'x-elysium-path': '/vom-besucher' }), nextUrl: { pathname } }) as { request: { headers: Headers } };
      return res.request.headers.get('x-elysium-path');
    };
    expect(forwarded('/produkte')).toBe('/produkte');
    for (const pathname of ['/_next/static/chunks/a.js', '/_next/image', '/favicon.ico', '/sitemap.xml', '/robots.txt']) expect(forwarded(pathname), pathname).toBeNull();
  });

  it('eine Seite der Art „Link“ auf sich selbst schickt den Browser nicht im Kreis', () => {
    expect(isCurrentUrl('/produkte', 'http://localhost:5173/produkte')).toBe(true);
    // Andere Schreibweise, Schrägstrich am Ende, Query und Anker führen trotzdem wieder hierher
    expect(isCurrentUrl('/Produkte/', 'http://localhost:5173/produkte?a=1#x')).toBe(true);
    expect(isCurrentUrl('http://localhost:5173/produkte', 'http://localhost:5173/produkte')).toBe(true);
    expect(isCurrentUrl('/kontakt', 'http://localhost:5173/produkte')).toBe(false);
    expect(isCurrentUrl('https://example.org/produkte', 'http://localhost:5173/produkte')).toBe(false);
    expect(isCurrentUrl('#oben', 'http://localhost:5173/produkte')).toBe(true);
    // Die Browser-Vorlagen prüfen das, bevor sie weiterschicken
    for (const file of ['react/src/elysium/page.tsx', 'vue/src/pages/Page.vue', 'vue/src/router.ts', 'angular/src/app/app.routes.ts']) {
      expect(fs.readFileSync(path.join(STARTERS_DIR, file), 'utf8'), file).toMatch(/isCurrentUrl\(/);
    }
  });

  it('zählt eine Antwort nur, wenn sie vom CMS stammt', async () => {
    const realFetch = globalThis.fetch;
    const page = { site: { name: 'X', languages: [], defaultLanguage: 'de' }, page: { path: '/' } };
    const answer = (url: string, body: unknown, status = 200) => {
      const res = new Response(JSON.stringify(body), { status });
      Object.defineProperty(res, 'url', { value: url });
      return res;
    };
    try {
      globalThis.fetch = (async () => answer('https://boese.example/page', page)) as typeof fetch;
      expect(await loadPage({ url: 'http://cms.test' }, '/')).toEqual({ kind: 'error' });
      globalThis.fetch = (async () => answer('http://cms.test/page', { redirect: { to: 'javascript:alert(1)', status: 301 } }, 301)) as typeof fetch;
      expect(await loadPage({ url: 'http://cms.test' }, '/')).toEqual({ kind: 'not-found' });
      // Die richtige Adresse einer Seite wird zur Weiterleitung – aber nie auf eine fremde Website
      for (const bad of ['//boese.example', '/\\boese.example', '/\t/boese.example', 'boese']) {
        globalThis.fetch = (async () => answer('http://cms.test/page', { ...page, page: { path: bad } })) as typeof fetch;
        expect(await loadPage({ url: 'http://cms.test' }, '/'), JSON.stringify(bad)).toEqual({ kind: 'error' });
      }
      // Nicht erreichbar oder gestört ist nicht „gibt es nicht“: Die Website soll dafür keine 404 senden
      globalThis.fetch = (async () => {
        throw new Error('offline');
      }) as typeof fetch;
      expect(await loadPage({ url: 'http://cms.test' }, '/')).toEqual({ kind: 'error' });
      globalThis.fetch = (async () => answer('http://cms.test/page', { error: 'INTERNAL' }, 502)) as typeof fetch;
      expect(await loadPage({ url: 'http://cms.test' }, '/')).toEqual({ kind: 'error' });
      globalThis.fetch = (async () => {
        const res = new Response('<html>Bad Gateway</html>', { status: 200 });
        Object.defineProperty(res, 'url', { value: 'http://cms.test/page' });
        return res;
      }) as typeof fetch;
      expect(await loadPage({ url: 'http://cms.test' }, '/')).toEqual({ kind: 'error' });
      globalThis.fetch = (async () => answer('http://cms.test/page', { error: 'NOT_FOUND' }, 404)) as typeof fetch;
      expect(await loadPage({ url: 'http://cms.test' }, '/')).toEqual({ kind: 'not-found' });
      globalThis.fetch = (async () => answer('http://cms.test/page', { error: 'GONE' }, 410)) as typeof fetch;
      expect(await loadPage({ url: 'http://cms.test' }, '/')).toEqual({ kind: 'not-found' });
      // Token nötig, Auslieferung nicht öffentlich, zu viele Anfragen: Die Seite kann es geben – also kein 404 der Website
      for (const [status, error] of [
        [401, 'TOKEN_REQUIRED'],
        [403, 'FORBIDDEN'],
        [429, 'RATE_LIMITED'],
        [400, 'BAD_REQUEST'],
      ] as const) {
        globalThis.fetch = (async () => answer('http://cms.test/page', { error }, status)) as typeof fetch;
        expect(await loadPage({ url: 'http://cms.test' }, '/'), String(status)).toEqual({ kind: 'error' });
      }
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it('lässt nur ungefährliche Adressen durch', () => {
    for (const ok of ['https://example.org', 'http://example.org/a?b=1', 'mailto:a@example.org', 'tel:+4930123', '/produkte', '#oben']) expect(safeUrl(ok)).toBe(ok);
    for (const bad of ['javascript:alert(1)', ' JavaScript:alert(1)', 'data:text/html,x', '//boese.example', 'vbscript:x', '', null, 42, {}]) expect(safeUrl(bad)).toBeUndefined();
    // Was Browser wie „//fremd“ lesen: Backslash und Steuerzeichen im Pfad
    for (const bad of ['/\\boese.example', '/\t/boese.example', '/a\nb', 'https://example.org/\u0000']) expect(safeUrl(bad), JSON.stringify(bad)).toBeUndefined();
    expect(linkTarget({ type: 'page', pageId: 2, path: '/produkte', title: 'Produkte', newTab: false })).toEqual({ to: '/produkte', newTab: false, label: 'Produkte' });
    expect(linkTarget({ type: 'url', url: 'https://example.org', newTab: true })).toEqual({ href: 'https://example.org', newTab: true, label: 'https://example.org' });
    expect(linkTarget({ type: 'url', url: 'javascript:alert(1)', newTab: false })).toBeNull();
    // Auch der Pfad einer Seite geht durch dieselben Regeln: nichts, was der Browser als fremde Adresse liest
    for (const bad of ['//boese.example', '/\\boese.example', '/\t/boese.example', 'produkte']) {
      expect(linkTarget({ type: 'page', pageId: 2, path: bad, title: 'X', newTab: false }), JSON.stringify(bad)).toBeNull();
    }
    expect(linkTarget(null)).toBeNull();
  });

  it('Pfade für Links des Routers (Navigation, Brotkrumen, Unterseiten, Sprachen) gehen durch dieselben Regeln', async () => {
    const bad = ['//boese.example', '/\\boese.example', '/\t/boese.example', 'boese'];
    const link = (id: number, p: string) => ({ id, title: `S${id}`, path: p });
    const data = {
      site: { name: 'X', frontends: [], languages: [], defaultLanguage: 'de' },
      page: {
        path: '/',
        lang: 'de',
        alternates: [{ lang: 'en', path: '/en' }, ...bad.map((p) => ({ lang: 'xx', path: p }))],
        breadcrumbs: [link(1, '/a'), ...bad.map((p, i) => link(10 + i, p))],
        children: [link(2, '/b'), ...bad.map((p, i) => link(20 + i, p))],
      },
      navigation: [
        { ...link(3, '/c'), kind: 'page', children: [link(4, '/c/d'), ...bad.map((p, i) => link(30 + i, p))].map((c) => ({ ...c, kind: 'page', children: [] })) },
        // Einträge der Art „Link“ zeigen auf ihre Adresse (url) – die prüft navHref
        { ...link(5, '/link'), kind: 'link', url: 'https://example.org', children: [] },
        ...bad.map((p, i) => ({ ...link(40 + i, p), kind: 'page', children: [] })),
      ],
    } as unknown as ElysiumPageResponse;
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async () => {
      const res = new Response(JSON.stringify(data));
      Object.defineProperty(res, 'url', { value: 'http://cms.test/page' });
      return res;
    }) as typeof fetch;
    try {
      const result = await loadPage({ url: 'http://cms.test' }, '/');
      expect(result.kind).toBe('page');
      if (result.kind !== 'page') return;
      expect(result.data.page.alternates).toEqual([{ lang: 'en', path: '/en' }]);
      expect(result.data.page.breadcrumbs.map((b) => b.path)).toEqual(['/a']);
      expect(result.data.page.children.map((c) => c.path)).toEqual(['/b']);
      expect(result.data.navigation!.map((n) => n.path)).toEqual(['/c', '/link']);
      expect(result.data.navigation![0]!.children.map((n) => n.path)).toEqual(['/c/d']);
    } finally {
      globalThis.fetch = realFetch;
    }
    // Startseite einer Sprache: aus dem Sprachkürzel wird nie eine fremde Adresse
    expect(homePath({ ...data, page: { ...data.page, lang: 'en' } })).toBe('/en');
    expect(homePath({ ...data, page: { ...data.page, lang: '/boese.example' } })).toBe('/');
  });

  it('Dateien (keine Bilder) verlinken nur auf ungefährliche Adressen – in allen fünf Vorlagen', () => {
    const file = (url: string) => ({ id: 1, url, alt: '', mime: 'application/pdf', width: null, height: null, focus: null, name: 'a.pdf' }) as unknown as ElysiumMedia;
    expect(fileUrl(file('http://cms.test/uploads/a.pdf'))).toBe('http://cms.test/uploads/a.pdf');
    for (const bad of ['javascript:alert(1)', 'data:text/html,x', '//boese.example', '/\t/boese.example']) expect(fileUrl(file(bad)), bad).toBeUndefined();
    expect(fileUrl(null)).toBeUndefined();
    for (const component of ['nuxt/app/components/elysium/Image.vue', 'vue/src/components/elysium/Image.vue', 'next/src/components/elysium/Image.tsx', 'react/src/components/elysium/Image.tsx', 'angular/src/app/elysium/image.component.ts']) {
      const code = fs.readFileSync(path.join(STARTERS_DIR, component), 'utf8');
      expect(code, component).toMatch(/fileUrl\(/);
      expect(code, component).not.toMatch(/href\]?=\{?"?(image|file)\.url/);
    }
  });

  it('gibt die Ausrichtung von Absätzen und Überschriften weiter – nur bekannte Werte', () => {
    const block = (type: string, attrs: Record<string, unknown>) => richText({ type: 'doc', content: [{ type, attrs, content: [{ type: 'text', text: 'Hallo' }] }] });
    expect(block('paragraph', { textAlign: 'center' })).toEqual([{ tag: 'p', align: 'center', children: ['Hallo'] }]);
    expect(block('heading', { level: 3, textAlign: 'end' })).toEqual([{ tag: 'h3', align: 'end', children: ['Hallo'] }]);
    for (const textAlign of [undefined, null, 'left', 'center; color: red', 7]) expect(block('paragraph', { textAlign })).toEqual([{ tag: 'p', children: ['Hallo'] }]);
    expect(block('blockquote', { textAlign: 'center' })).toEqual([{ tag: 'blockquote', children: ['Hallo'] }]);
  });

  it('macht aus Richtext einen Baum erlaubter Tags – Text bleibt Text', () => {
    const doc = {
      type: 'doc' as const,
      content: [
        { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'Titel' }] },
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: '<script>alert(1)</script>', marks: [{ type: 'bold' }] },
            { type: 'text', text: 'intern', marks: [{ type: 'link', attrs: { href: '/produkte' } }] },
            { type: 'text', text: 'extern', marks: [{ type: 'link', attrs: { href: 'https://example.org', target: '_blank' } }] },
            { type: 'text', text: 'böse', marks: [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }] },
            { type: 'text', text: 'fremd', marks: [{ type: 'link', attrs: { href: '//boese.example' } }] },
            // Browser lesen „/\“ wie „//“ – und Tab oder Zeilenumbruch lassen sie einfach weg
            { type: 'text', text: 'schräg', marks: [{ type: 'link', attrs: { href: '/\\boese.example' } }] },
            { type: 'text', text: 'tab', marks: [{ type: 'link', attrs: { href: '/\t/boese.example' } }] },
            { type: 'text', text: 'umbruch', marks: [{ type: 'link', attrs: { href: 'https://example.org/\nx' } }] },
          ],
        },
        { type: 'constructor', content: [{ type: 'text', text: 'kein Typ' }] },
        { type: 'script', content: [{ type: 'text', text: 'auch nicht' }] },
      ],
    };
    expect(richText(doc)).toEqual([
      // Überschriften im Text beginnen bei h2 – die h1 gehört der Seite
      { tag: 'h2', children: ['Titel'] },
      {
        tag: 'p',
        children: [
          { tag: 'strong', children: ['<script>alert(1)</script>'] },
          { tag: 'a', to: '/produkte', children: ['intern'] },
          { tag: 'a', attrs: { href: 'https://example.org', rel: 'noopener', target: '_blank' }, children: ['extern'] },
          'böse',
          'fremd',
          'schräg',
          'tab',
          'umbruch',
        ],
      },
    ]);
    // Mit Feldpfad: jeder Textabschnitt ist in der Vorschau direkt bearbeitbar
    expect(richText({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Hallo' }] }] }, 'left.k3.data.body')).toEqual([
      { tag: 'p', children: [{ tag: 'span', attrs: { 'data-elysium-field': 'left.k3.data.body.content.0.content.0' }, children: ['Hallo'] }] },
    ]);
    expect(richText(null)).toEqual([]);
  });

  it('übernimmt die Startnummer einer nummerierten Liste', () => {
    const list = (attrs?: Record<string, unknown>) => ({
      type: 'doc' as const,
      content: [{ type: 'orderedList', ...(attrs ? { attrs } : {}), content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Vier' }] }] }] }],
    });
    const item = { tag: 'li', children: [{ tag: 'p', children: ['Vier'] }] };
    expect(richText(list({ start: 4 }))).toEqual([{ tag: 'ol', attrs: { start: '4' }, children: [item] }]);
    // Ohne, bei 1 oder mit Unsinn: eine gewöhnliche Liste ab 1
    for (const attrs of [undefined, { start: 1 }, { start: 0 }, { start: -3 }, { start: 2.5 }, { start: '7"><script>' }]) {
      expect(richText(list(attrs))).toEqual([{ tag: 'ol', children: [item] }]);
    }
  });

  it('bereitet Bilder, Pfade und Elemente auf', () => {
    const media: ElysiumMedia = { id: 1, url: 'http://cms.test/uploads/a.jpg', alt: 'Ein Haus', mime: 'image/jpeg', width: 2000, height: 1000, focus: { x: 0.25, y: 0.75 }, name: 'a.jpg' };
    expect(imageAttrs(media, { width: 800, ratio: 2 })).toEqual({
      src: 'http://cms.test/uploads/a.jpg?w=800&format=webp&h=400',
      srcset: 'http://cms.test/uploads/a.jpg?w=400&format=webp&h=200 400w, http://cms.test/uploads/a.jpg?w=800&format=webp&h=400 800w, http://cms.test/uploads/a.jpg?w=1200&format=webp&h=600 1200w',
      sizes: '100vw',
      alt: 'Ein Haus',
      width: 800,
      height: 400,
      objectPosition: '25% 75%',
    });
    expect(imageAttrs(media, { width: 800 }).height).toBe(400);
    expect(apiPath('/')).toBe('/page');
    expect(apiPath('/produkte/')).toBe('/page/produkte');
    expect(isSafePath('/produkte/produkt-alpha')).toBe(true);
    // Ein Pfad ist nur ein Pfad: nichts, was an der Anfrage ans CMS Parameter ändert
    for (const bad of ['/a?preview=1', '/a#x', 'produkte', '//host/x']) expect(isSafePath(bad), bad).toBe(false);
    // Steuerzeichen (Tab, Zeilenumbruch …) lassen Browser und Server weg oder lesen sie anders – roh wie kodiert
    for (const bad of ['/a\tb', '/a\rb', '/a\nb', '/a\u0000b', '/a\u007fb', '/a%09b', '/a%0Db', '/a%0d%0a', '/a%0Ab', '/a%00b', '/a%7Fb', '/%09/host']) {
      expect(isSafePath(bad), JSON.stringify(bad)).toBe(false);
    }
    expect(isSafePath('/a%20b')).toBe(true);
    expect(isPreview('?elysium-preview=1')).toBe(true);
    expect(isPreview({ 'elysium-preview': '' })).toBe(true);
    expect(isPreview('?a=1')).toBe(false);
    expect(fieldPrefix({ id: 4, type: 'text', data: {} }, false)).toBe('');
    expect(fieldPrefix({ id: 'k3j9', type: 'text', data: {} }, true, 'left.')).toBe('left.k3j9.data.');
    expect(galleryLayout(3)).toEqual({ columns: 3, featured: true });
    expect(galleryLayout(4)).toEqual({ columns: 4, featured: false });
    expect(galleryLayout(1)).toEqual({ columns: 1, featured: false });
    const parts = genericParts({ title: 'Neues Element', tone: 'brand', text: 'x'.repeat(200), items: [{ name: 'Eins', _uid: 'a' }], date: '2026-12-24', _uid: 'q' });
    expect(parts.title).toEqual({ key: 'title', value: 'Neues Element' });
    expect(parts.texts.map((p) => p.key)).toEqual(['text', 'date']);
    expect(parts.texts[1]?.value).toBe('24. Dezember 2026');
    expect(parts.lists[0]?.items[0]?.title).toEqual({ key: 'items.0.name', value: 'Eins' });
  });

  it('die Skripte der Vorlagen arbeiten im eigenen Ordner – auch mit Leerzeichen und Umlauten im Pfad', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'elysium starter müller-'));
    const server = http.createServer((req, res) => {
      res.setHeader('content-type', 'text/plain; charset=utf-8');
      res.end(req.url === '/api/delivery/types.ts' ? '// Typen\nexport interface ElysiumPageResponse {}\n' : 'nein');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as { port: number };
    const run = promisify(execFile);
    try {
      for (const starter of ['nuxt', 'angular']) {
        const project = path.join(dir, starter);
        fs.mkdirSync(path.join(project, 'scripts'), { recursive: true });
        fs.mkdirSync(path.join(project, starter === 'nuxt' ? 'app' : 'src', 'elysium'), { recursive: true });
        fs.copyFileSync(path.join(STARTERS_DIR, starter, 'scripts', 'types.mjs'), path.join(project, 'scripts', 'types.mjs'));
        fs.writeFileSync(path.join(project, '.env'), `${starter === 'nuxt' ? 'NUXT_PUBLIC' : 'NG_APP'}_ELYSIUM_URL=http://127.0.0.1:${port}\r\n`);
        await run('node', ['scripts/types.mjs'], { cwd: project, env: { ...process.env, ELYSIUM_URL: '' } });
        expect(fs.readFileSync(path.join(project, starter === 'nuxt' ? 'app' : 'src', 'types', 'elysium.ts'), 'utf8')).toContain('export interface ElysiumPageResponse');
      }
      // Angular: Einstellungen aus der .env landen im Quelltext dieses Projekts
      const angular = path.join(dir, 'angular');
      fs.copyFileSync(path.join(STARTERS_DIR, 'angular', 'scripts', 'env.mjs'), path.join(angular, 'scripts', 'env.mjs'));
      await run('node', ['scripts/env.mjs'], { cwd: angular, env: { ...process.env, NG_APP_ELYSIUM_URL: '', NG_APP_ELYSIUM_ENV: '' } });
      expect(fs.readFileSync(path.join(angular, 'src', 'app', 'elysium', 'env.ts'), 'utf8')).toContain(`"http://127.0.0.1:${port}"`);
    } finally {
      server.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('ein Element mit dem Anker „elysium“ steht der Vorschau nicht im Weg', () => {
    // Im Browser heißt ein Element mit id="elysium" auch window.elysium – das ist nicht die Bridge
    class HTMLScriptElement {}
    const element = { tagName: 'SECTION' };
    const window: Record<string, unknown> = { elysium: element };
    window.parent = window;
    const context = vm.createContext({ window, document: { currentScript: null }, HTMLScriptElement, location: { href: 'http://localhost:3000/' }, URL });
    vm.runInContext(fs.readFileSync(path.join(STARTERS_DIR, '..', 'server', 'demo', 'bridge.js'), 'utf8'), context);
    const bridge = window.elysium as { inEditor: boolean; onUpdate: (cb: () => void) => () => void };
    expect(bridge).not.toBe(element);
    expect(typeof bridge.onUpdate).toBe('function');
    // Ein zweites Einbinden lässt die Bridge, wie sie ist
    vm.runInContext(fs.readFileSync(path.join(STARTERS_DIR, '..', 'server', 'demo', 'bridge.js'), 'utf8'), context);
    expect(window.elysium).toBe(bridge);
  });

  it('schickt Formulare so ab, wie die Extension sie erwartet', async () => {
    await freshInstall();
    const api = (method: 'POST' | 'GET', url: string, payload?: unknown) => t.req({ method, url, payload: payload as Record<string, unknown>, cookie: t.token });
    const created = await api('POST', '/api/admin/records', {
      type: 'formular-vorlage',
      data: { name: 'Kontakt', fields: [{ label: 'Name', type: 'text', required: true }, { label: 'E-Mail', type: 'email', required: true }], submitLabel: 'Senden', success: 'Danke dir!' },
    });
    expect(created.statusCode, created.body).toBe(200);
    const form = created.json() as { id: number };
    expect((await api('POST', `/api/admin/records/${form.id}/publish`, {})).statusCode).toBe(200);
    const home = ((await t.req({ method: 'GET', url: '/page' })).json() as ElysiumPageResponse).page;
    const added = await api('POST', `/api/admin/pages/${home.id}/elements`, { type: 'formular', data: { headline: 'Schreib uns', form: form.id } });
    expect(added.statusCode, added.body).toBe(200);
    const el = added.json() as { id: number };
    expect((await api('POST', `/api/admin/pages/${home.id}/publish`, {})).statusCode).toBe(200);

    const realFetch = globalThis.fetch;
    globalThis.fetch = viaApp(t);
    try {
      const page = await loadPage(config(t), '/');
      const delivered = page.kind === 'page' ? page.data.page.elements.find((e) => e.type === 'formular') : undefined;
      expect(delivered?.data).toMatchObject({ headline: 'Schreib uns', submitLabel: 'Senden', fields: [{ label: 'Name', type: 'text', required: true }, { label: 'E-Mail', type: 'email', required: true }] });

      expect(await submitForm(config(t), el.id, { values: ['', 'keine-adresse'], website: '', elapsedMs: 5000, lang: 'de' })).toEqual({
        ok: false,
        message: 'Bitte prüfe deine Angaben.',
        fields: { 0: 'Bitte ausfüllen.', 1: 'Das ist keine gültige E-Mail-Adresse.' },
      });
      expect(await submitForm(config(t), el.id, { values: ['Ada', 'ada@example.org'], website: '', elapsedMs: 5000, lang: 'de' })).toEqual({ ok: true, message: 'Danke dir!' });
      expect((await submitForm(config(t), 999999, { values: [], website: '', elapsedMs: 5000 })).ok).toBe(false);
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it('Formulare: zu viele Versuche und Ausfälle in der Sprache der Seite – die Meldung des CMS hat Vorrang', async () => {
    const realFetch = globalThis.fetch;
    const answer = (status: number, body: unknown) => (async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })) as typeof fetch;
    const cfg = { url: 'http://cms.test' };
    const send = (lang?: string) => submitForm(cfg, 1, { values: [], website: '', elapsedMs: 5000, lang });
    try {
      globalThis.fetch = answer(429, { message: 'Too many submissions right now.' });
      expect(await send('en')).toEqual({ ok: false, message: 'Too many submissions right now.', fields: {} });
      globalThis.fetch = answer(429, {});
      expect((await send('en')).message).toBe('Too many attempts. Please wait a moment.');
      expect((await send('de')).message).toBe('Das waren zu viele Versuche. Bitte warte einen Moment.');
      globalThis.fetch = (async () => {
        throw new Error('offline');
      }) as typeof fetch;
      expect((await send('en-GB')).message).toBe('That did not work. Please try again later.');
      expect((await send('de-AT')).message).toBe('Das hat leider nicht geklappt. Bitte versuch es später noch einmal.');
      globalThis.fetch = answer(200, {});
      expect(await send('en')).toEqual({ ok: true, message: 'Thank you! Your message has arrived.' });
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});
