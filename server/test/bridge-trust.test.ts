import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';
import { bridgeAllows, createRefusedSaveNotice } from '../../admin/src/lib/bridge-gate';

const BRIDGE = fs.readFileSync(path.join(import.meta.dirname, '..', 'demo', 'bridge.js'), 'utf8');

/**
 * Die Bridge im Frontend und ihr Gegenstück im Editor: Wem die Bridge glaubt, und was der Editor aus der Vorschau annimmt.
 */

/** Bridge in einem iframe laden (ohne Browser: nur so viel DOM, wie das Skript beim Start und für „update“ braucht) */
function loadBridge(src: string, adminOrigin?: string) {
  class HTMLScriptElement {
    src = src;
    getAttribute(name: string) {
      return name === 'data-admin-origin' ? (adminOrigin ?? null) : null;
    }
  }
  const stub = () => ({ style: {}, setAttribute() {}, appendChild() {}, addEventListener() {}, classList: { add() {}, remove() {} } });
  const parent = { postMessage() {} };
  const handlers: ((e: unknown) => void)[] = [];
  const window: Record<string, unknown> = {
    parent,
    addEventListener: (type: string, fn: (e: unknown) => void) => type === 'message' && handlers.push(fn),
  };
  const document = {
    currentScript: new HTMLScriptElement(),
    createElement: stub,
    head: { appendChild() {} },
    body: stub(),
    documentElement: stub(),
    addEventListener() {},
    querySelectorAll: () => [],
    querySelector: () => null,
  };
  const context = vm.createContext({ window, document, HTMLScriptElement, location: { href: 'http://localhost:3000/' }, URL, setInterval: () => 0, setTimeout: () => 0 });
  vm.runInContext(BRIDGE, context);
  const received: unknown[] = [];
  (window.elysium as { onUpdate: (cb: (p: unknown) => void) => void }).onUpdate((p) => received.push(p));
  /** Nachricht „von der einbettenden Seite“ mit dieser Herkunft: Kommt der Inhalt im Frontend an? */
  const accepts = (origin: string) => {
    const before = received.length;
    for (const fn of handlers) fn({ source: parent, origin, data: { source: 'elysium-admin', type: 'update', payload: { from: origin } } });
    return received.length > before;
  };
  return { accepts };
}

describe('Bridge: Wem sie glaubt', () => {
  it('glaubt dem Backend, von dem sie geladen wurde, und sonst niemandem', () => {
    const bridge = loadBridge('https://cms.example.com/bridge.js');
    expect(bridge.accepts('https://evil.example')).toBe(false);
    expect(bridge.accepts('http://localhost:5173')).toBe(false);
    expect(bridge.accepts('https://cms.example.com')).toBe(true);
  });

  it('glaubt zusätzlich der ausdrücklich genannten Adresse des Editors', () => {
    const bridge = loadBridge('https://static.example.com/bridge.js', 'https://cms.example.com');
    expect(bridge.accepts('https://cms.example.com')).toBe(true);
    expect(bridge.accepts('https://static.example.com')).toBe(true);
  });

  it('lokal: nur das Backend selbst und der Entwicklungs-Server des Editors, nicht jeder Port des Rechners', () => {
    for (const host of ['localhost', '127.0.0.1']) {
      const bridge = loadBridge(`http://${host}:4000/bridge.js`);
      expect(bridge.accepts('http://localhost:8888')).toBe(false);
      expect(bridge.accepts('http://127.0.0.1:3000')).toBe(false);
      expect(bridge.accepts('http://[::1]:9999')).toBe(false);
      expect(bridge.accepts('http://localhost:5173')).toBe(true);
      expect(bridge.accepts(`http://${host}:4000`)).toBe(true);
    }
  });

  it('ein Backend unter einer echten Adresse vertraut dem lokalen Entwicklungs-Server nicht', () => {
    const bridge = loadBridge('https://cms.example.com/bridge.js', 'https://admin.example.com');
    expect(bridge.accepts('http://localhost:5173')).toBe(false);
    expect(bridge.accepts('http://127.0.0.1:5173')).toBe(false);
  });
});

describe('Editor: was er aus der Vorschau annimmt', () => {
  it('speichert, solange die Vorschau die Tastatur hat – wie bis 0.8, auch ohne laufende Bearbeitung im Text', () => {
    // ⌘S in der Vorschau, nachdem die Person dort geklickt oder fertig getippt hat
    expect(bridgeAllows('save', true)).toBe(true);
  });

  it('speichert nicht, wenn die Vorschau „speichern“ schickt, während die Person im Backend arbeitet', () => {
    // Die Tastatur ist im Backend (oder in einem anderen Fenster): Das Skript der Vorschau kann nicht allein speichern
    expect(bridgeAllows('save', false)).toBe(false);
  });

  it('ein abgewiesenes „speichern“ meldet der Editor – höchstens alle zehn Sekunden einmal', () => {
    let now = 1_000;
    const notice = createRefusedSaveNotice(10_000, () => now);
    expect(notice()).toBe(true);
    now += 2_000;
    expect(notice()).toBe(false); // eine Vorschau, die es dauernd schickt, flutet das Backend nicht
    now += 8_000;
    expect(notice()).toBe(true);
  });

  it('Texte und Aufbau ändert die Vorschau nur, solange die Person dort arbeitet', () => {
    for (const type of ['edit', 'structure'] as const) {
      expect(bridgeAllows(type, false)).toBe(false);
      expect(bridgeAllows(type, true)).toBe(true);
    }
    // Auswahl, Klick daneben, Anklopfen: öffnen oder schließen nur Fenster im Backend
    for (const type of ['select', 'pointer', 'ready', 'focus'] as const) expect(bridgeAllows(type, false)).toBe(true);
  });
});
