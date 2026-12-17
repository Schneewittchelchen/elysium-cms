/**
 * Was der visuelle Editor aus der Vorschau annimmt. Die Vorschau ist eine fremde Seite (das Frontend); ihr Skript
 * könnte Nachrichten auch ohne jede Handlung der Person schicken. Deshalb:
 *  - Texte (`edit`) und Aufbau (`structure`) nur, solange die Vorschau die Tastatur hat – also die Person dort arbeitet
 *  - Speichern (`save`, ⌘S in der Vorschau) nur, solange dort eine Bearbeitung im Text läuft: Die Person hat in einen
 *    Text der Vorschau geklickt, und die Tastatur ist seitdem nicht ins Backend zurückgekehrt
 * Alles andere (Auswahl, Klick daneben, Anklopfen) öffnet oder schließt nur Fenster im Backend.
 *
 * `focused`: Die Vorschau hat gerade die Tastatur (`document.activeElement` ist ihr iframe).
 */
export type BridgeMessage = 'ready' | 'focus' | 'edit' | 'structure' | 'save' | 'select' | 'pointer';

export function createBridgeGate() {
  let inline = false;
  return {
    /** Eine Nachricht kam an – merkt sich, ob gerade im Text der Vorschau bearbeitet wird */
    message(type: BridgeMessage, focused: boolean) {
      if (type === 'ready') inline = false; // neu geladen
      if (type === 'focus' && focused) inline = true;
    },
    /** Die Tastatur hat die Vorschau verlassen */
    frameBlurred() {
      inline = false;
    },
    allows(type: BridgeMessage, focused: boolean): boolean {
      if (type === 'save') return inline && focused;
      if (type === 'edit' || type === 'structure') return focused;
      return true;
    },
  };
}
