/**
 * Was der visuelle Editor aus der Vorschau annimmt. Die Vorschau ist eine fremde Seite (das Frontend); ihr Skript
 * könnte Nachrichten auch ohne jede Handlung der Person schicken. Deshalb nur, solange die Vorschau die Tastatur hat –
 * also die Person dort arbeitet:
 *  - Texte (`edit`) und Aufbau (`structure`)
 *  - Speichern (`save`, ⌘S in der Vorschau – wie bis 0.8 auch ohne laufende Bearbeitung im Text)
 * Alles andere (Auswahl, Klick daneben, Anklopfen) öffnet oder schließt nur Fenster im Backend.
 *
 * `focused`: Die Vorschau hat gerade die Tastatur (`document.activeElement` ist ihr iframe).
 */
export type BridgeMessage = 'ready' | 'focus' | 'edit' | 'structure' | 'save' | 'select' | 'pointer';

export function bridgeAllows(type: BridgeMessage, focused: boolean): boolean {
  if (type === 'save' || type === 'edit' || type === 'structure') return focused;
  return true;
}

/**
 * Ein abgewiesenes „speichern“ soll die Person merken (nie still verschlucken) – aber eine Vorschau, die es dauernd
 * schickt, soll das Backend nicht mit Meldungen fluten: höchstens eine je `intervalMs`.
 * Liefert eine Funktion, die sagt, ob jetzt eine Meldung erscheinen soll.
 */
export function createRefusedSaveNotice(intervalMs = 10_000, clock: () => number = Date.now) {
  let last = -Infinity;
  return () => {
    const now = clock();
    if (now - last < intervalMs) return false;
    last = now;
    return true;
  };
}
