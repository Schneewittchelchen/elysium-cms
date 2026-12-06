import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from './helpers';
import { hasUnsaved, registerUnsaved, unsavedWarning, unauthorizedAction } from '../../admin/src/lib/unsaved';
import { isStaleAppError, mayReloadNow, takeReloadNotice, noteReload, staleAppAction } from '../../admin/src/lib/stale-app';

/**
 * Oberfläche nach abgelaufener Anmeldung und nach einem Update: Ungespeichertes geht nicht kommentarlos verloren,
 * und offene Tabs mit der alten Oberfläche laden einmal neu, statt „tote“ Menüpunkte zu zeigen.
 */

/** Speicher wie sessionStorage (im Test ohne Browser) */
function memoryStore() {
  const data = new Map<string, string>();
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, String(v)),
    removeItem: (k: string) => void data.delete(k),
  };
}

describe('Ungespeicherte Änderungen (Oberfläche)', () => {
  it('meldet ungespeicherte Änderungen, solange ein Editor welche hat – und nach dem Abmelden des Editors nicht mehr', () => {
    expect(hasUnsaved()).toBe(false);
    let dirty = false;
    const off = registerUnsaved(() => dirty);
    expect(hasUnsaved()).toBe(false);
    dirty = true;
    expect(hasUnsaved()).toBe(true);
    off();
    expect(hasUnsaved()).toBe(false);
  });

  it('warnt beim Schließen oder Neuladen nur mit ungespeicherten Änderungen', () => {
    const event = () => ({ returnValue: undefined as unknown, prevented: false, preventDefault() { this.prevented = true; } });
    const clean = event();
    unsavedWarning(clean);
    expect(clean.prevented).toBe(false);

    const off = registerUnsaved(() => true);
    const dirty = event();
    unsavedWarning(dirty);
    expect(dirty.prevented).toBe(true);
    expect(dirty.returnValue).toBe('');
    off();
  });

  it('abgelaufene Anmeldung: mit ungespeicherten Änderungen erst neu anmelden lassen, sonst wie bisher zur Anmeldung', () => {
    expect(unauthorizedAction({ loggedIn: false, unsaved: true, asking: false })).toBe('none');
    expect(unauthorizedAction({ loggedIn: true, unsaved: false, asking: false })).toBe('login');
    expect(unauthorizedAction({ loggedIn: true, unsaved: true, asking: false })).toBe('ask');
    // Fragt die Oberfläche schon, kommt keine zweite Frage (Hintergrundabfragen laufen weiter)
    expect(unauthorizedAction({ loggedIn: true, unsaved: true, asking: true })).toBe('none');
  });
});

describe('Alte Oberfläche nach einem Update', () => {
  it('erkennt fehlende nachgeladene Teile in allen gängigen Browsern', () => {
    for (const message of [
      'Failed to fetch dynamically imported module: https://cms.example/admin/assets/MediaView-abc123.js',
      'error loading dynamically imported module: https://cms.example/admin/assets/MediaView-abc123.js',
      'Importing a module script failed.',
      "Failed to load module script: Expected a JavaScript-or-Wasm module script but the server responded with a MIME type of \"text/html\".",
      'Unable to preload CSS for /admin/assets/MediaView-abc123.css',
    ]) {
      expect(isStaleAppError(new TypeError(message)), message).toBe(true);
    }
    expect(isStaleAppError(new Error('Cannot read properties of undefined'))).toBe(false);
    expect(isStaleAppError(null)).toBe(false);
  });

  it('nur im fertig gebauten Backend: neu laden – und sonst um Neuladen bitten statt still zu scheitern', () => {
    const stale = new TypeError('Failed to fetch dynamically imported module: /admin/assets/x.js');
    // Entwicklung (Vite): nichts tun, der Fehler soll sichtbar bleiben
    expect(staleAppAction(stale, { prod: false, store: memoryStore(), now: 1 })).toBe('ignore');
    // Andere Fehler: nichts tun
    expect(staleAppAction(new Error('kaputt'), { prod: true, store: memoryStore(), now: 1 })).toBe('ignore');
    const store = memoryStore();
    expect(staleAppAction(stale, { prod: true, store, now: 1_000_000 })).toBe('reload');
    // Gleich danach noch einmal (oder ohne Speicher): nicht wieder neu laden, sondern darum bitten
    expect(staleAppAction(stale, { prod: true, store, now: 1_001_000 })).toBe('ask');
    expect(staleAppAction(stale, { prod: true, store: null, now: 1 })).toBe('ask');
  });

  it('lädt höchstens einmal kurz hintereinander neu (keine Endlosschleife) und zeigt danach einen Hinweis', () => {
    const store = memoryStore();
    expect(mayReloadNow(store, 1_000_000)).toBe(true);
    // Fehlt der Teil auch nach dem Neuladen, nicht gleich wieder
    expect(mayReloadNow(store, 1_005_000)).toBe(false);
    expect(mayReloadNow(store, 1_000_000 + 60_000)).toBe(true);
    // Ohne nutzbaren Speicher lieber gar nicht automatisch neu laden
    expect(mayReloadNow(null, 1_000_000)).toBe(false);

    expect(takeReloadNotice(store)).toBe(false);
    noteReload(store);
    expect(takeReloadNotice(store)).toBe(true);
    // nur einmal
    expect(takeReloadNotice(store)).toBe(false);
  });
});

describe('Admin-Dateien nach einem Update', () => {
  let t: TestApp | undefined;
  let dist = '';
  afterEach(async () => {
    await t?.close();
    t = undefined;
    if (dist) fs.rmSync(dist, { recursive: true, force: true });
  });

  it('eine nicht (mehr) vorhandene Datei unter /admin/assets/ → 404 statt der Startseite', async () => {
    dist = fs.mkdtempSync(path.join(os.tmpdir(), 'elysium-admin-dist-'));
    fs.writeFileSync(path.join(dist, 'index.html'), '<!doctype html><div id="app"></div>');
    fs.mkdirSync(path.join(dist, 'assets'));
    fs.writeFileSync(path.join(dist, 'assets', 'index-neu.js'), 'export {};');
    t = await createTestApp({ config: { adminDistDir: dist } });

    const gone = await t.app.inject({ method: 'GET', url: '/admin/assets/MediaView-alt123.js' });
    expect(gone.statusCode).toBe(404);
    expect(gone.headers['content-type']).not.toMatch(/text\/html/);

    // Vorhandene Dateien und die Seiten der Oberfläche gehen wie bisher
    expect((await t.app.inject({ method: 'GET', url: '/admin/assets/index-neu.js' })).statusCode).toBe(200);
    const page = await t.app.inject({ method: 'GET', url: '/admin/pages/5' });
    expect(page.statusCode).toBe(200);
    expect(page.headers['content-type']).toMatch(/text\/html/);
  });
});
