import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';
import { createBridgeGate } from '../../admin/src/lib/bridge-gate';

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
  it('speichert nur, solange in der Vorschau gerade ein Text bearbeitet wird', () => {
    const gate = createBridgeGate();
    // Die Vorschau schickt „speichern“, ohne dass dort jemand tippt
    expect(gate.allows('save', true)).toBe(false);
    expect(gate.allows('save', false)).toBe(false);
    // Die Person klickt in einen Text in der Vorschau
    gate.message('focus', true);
    expect(gate.allows('save', true)).toBe(true);
    // ⌘S nach Enter: Der Text ist beendet, die Vorschau hat aber noch die Tastatur
    expect(gate.allows('save', true)).toBe(true);
    // Die Tastatur ist zurück im Backend: Die Bearbeitung in der Vorschau ist vorbei
    gate.frameBlurred();
    expect(gate.allows('save', true)).toBe(false);
  });

  it('ein „focus“ aus der Vorschau zählt nur, wenn die Vorschau wirklich die Tastatur hat', () => {
    const gate = createBridgeGate();
    gate.message('focus', false);
    expect(gate.allows('save', true)).toBe(false);
  });

  it('eine neu geladene Vorschau beginnt ohne laufende Bearbeitung', () => {
    const gate = createBridgeGate();
    gate.message('focus', true);
    gate.message('ready', true);
    expect(gate.allows('save', true)).toBe(false);
  });

  it('Texte und Aufbau ändert die Vorschau nur, solange die Person dort arbeitet', () => {
    const gate = createBridgeGate();
    for (const type of ['edit', 'structure'] as const) {
      expect(gate.allows(type, false)).toBe(false);
      expect(gate.allows(type, true)).toBe(true);
    }
    // Auswahl, Klick daneben, Anklopfen: öffnen oder schließen nur Fenster im Backend
    for (const type of ['select', 'pointer', 'ready', 'focus'] as const) expect(gate.allows(type, false)).toBe(true);
  });
});
