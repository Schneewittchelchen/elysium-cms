/**
 * Nach einem Update: Offene Tabs laufen noch mit der alten Oberfläche. Deren nachgeladene Teile (eine Datei je
 * Ansicht) gibt es auf dem Server nicht mehr – der erste Klick auf eine noch nicht geladene Ansicht scheitert dann.
 * Statt eines „toten“ Menüpunkts wird die Seite einmal neu geladen (mit der neuen Oberfläche) und danach ein kurzer
 * Hinweis gezeigt. Ohne Abhängigkeiten, damit es sich testen lässt.
 */

/** Was hier gebraucht wird von sessionStorage */
export interface SmallStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

const RELOADED_AT = 'elysium:stale-reload-at';
const NOTICE = 'elysium:stale-reload-notice';
/** So lange nach einem Neuladen nicht noch einmal – fehlt ein Teil dauerhaft, lädt die Seite nicht endlos neu */
const WINDOW_MS = 30_000;

/** Fehler eines nachgeladenen Teils, den es nicht (mehr) gibt – so melden es Chrome, Firefox, Safari und Vite */
export function isStaleAppError(err: unknown): boolean {
  if (!err) return false;
  const text = String((err as { message?: unknown }).message ?? err);
  return /Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed|Failed to load module script|Unable to preload CSS/i.test(
    text,
  );
}

/** Darf jetzt neu geladen werden? Merkt sich den Zeitpunkt. Ohne nutzbaren Speicher: nein (sonst droht eine Schleife). */
export function mayReloadNow(store: SmallStore | null, now: number, windowMs = WINDOW_MS): boolean {
  if (!store) return false;
  try {
    const last = Number(store.getItem(RELOADED_AT) ?? 0);
    if (last && now - last >= 0 && now - last < windowMs) return false;
    store.setItem(RELOADED_AT, String(now));
    return true;
  } catch {
    return false;
  }
}

/**
 * Was tun bei diesem Fehler? `ignore`: kein fehlender Teil, oder Entwicklung (dort soll der Fehler sichtbar bleiben);
 * `reload`: einmal neu laden (der Zeitpunkt ist gemerkt); `ask`: gerade erst neu geladen oder kein Speicher – um
 * Neuladen von Hand bitten, statt still zu scheitern.
 */
export function staleAppAction(err: unknown, opts: { prod: boolean; store: SmallStore | null; now: number }): 'ignore' | 'reload' | 'ask' {
  if (!opts.prod || !isStaleAppError(err)) return 'ignore';
  return mayReloadNow(opts.store, opts.now) ? 'reload' : 'ask';
}

/** sessionStorage des Tabs – oder null, wo es nicht nutzbar ist (z. B. gesperrt) */
export function sessionStore(): SmallStore | null {
  try {
    return (globalThis as { sessionStorage?: SmallStore }).sessionStorage ?? null;
  } catch {
    return null;
  }
}

/** Vor dem Neuladen: Nach dem Laden soll ein Hinweis erscheinen */
export function noteReload(store: SmallStore | null): void {
  try {
    store?.setItem(NOTICE, '1');
  } catch {
    // ohne Hinweis – das Neuladen selbst klappt trotzdem
  }
}

/** Nach dem Laden: Gab es ein Neuladen wegen eines Updates? (nur einmal wahr) */
export function takeReloadNotice(store: SmallStore | null): boolean {
  try {
    if (store?.getItem(NOTICE) !== '1') return false;
    store.removeItem(NOTICE);
    return true;
  } catch {
    return false;
  }
}
