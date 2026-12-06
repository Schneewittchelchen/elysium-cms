/**
 * Ungespeicherte Änderungen der offenen Editoren – an einer Stelle gesammelt, damit sie nicht kommentarlos verloren
 * gehen: beim Schließen oder Neuladen des Tabs (Warnung des Browsers) und wenn die Anmeldung abläuft (erst neu
 * anmelden lassen, statt sofort zur Anmeldeseite zu springen). Ohne Abhängigkeiten, damit es sich testen lässt.
 */

const sources = new Set<() => boolean>();
/** Ausdrücklich verworfen (z. B. „Verwerfen“ im Anmelde-Dialog): beim Verlassen nicht mehr warnen */
let leaving = false;

/** Einen Editor anmelden: `isDirty` sagt, ob er gerade Ungespeichertes hat. Rückgabe: wieder abmelden. */
export function registerUnsaved(isDirty: () => boolean): () => void {
  sources.add(isDirty);
  return () => {
    sources.delete(isDirty);
  };
}

/** Hat irgendein offener Editor ungespeicherte Änderungen? */
export function hasUnsaved(): boolean {
  for (const isDirty of sources) if (isDirty()) return true;
  return false;
}

/** Ab jetzt ohne Warnung verlassen (die Änderungen wurden bewusst verworfen) */
export function allowLeave(): void {
  leaving = true;
}

/** Für `beforeunload`: Mit ungespeicherten Änderungen fragt der Browser, ob die Seite wirklich verlassen werden soll */
export function unsavedWarning(event: { preventDefault(): void; returnValue?: unknown }): void {
  if (leaving || !hasUnsaved()) return;
  event.preventDefault();
  // Ältere Browser zeigen die Frage nur mit gesetztem returnValue
  event.returnValue = '';
}

/**
 * Was tun, wenn eine Anfrage „nicht angemeldet“ meldet? `none`: nichts (schon abgemeldet, oder es wird gerade
 * gefragt); `ask`: Ungespeichertes da – erst neu anmelden lassen, die Seite bleibt; `login`: zur Anmeldeseite.
 */
export function unauthorizedAction(state: { loggedIn: boolean; unsaved: boolean; asking: boolean }): 'none' | 'ask' | 'login' {
  if (!state.loggedIn || state.asking) return 'none';
  return state.unsaved ? 'ask' : 'login';
}
