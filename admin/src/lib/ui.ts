import { reactive } from 'vue';

// ---------------------------------------------------------------- Toasts

export interface Toast {
  id: number;
  tone: 'success' | 'error';
  message: string;
  /** Zweite, kleinere Zeile – z. B. die Antwort eines anderen Servers */
  detail?: string;
}

export const toasts = reactive<Toast[]>([]);
let nextId = 1;

function push(tone: Toast['tone'], message: string, detail?: string) {
  const id = nextId++;
  toasts.push({ id, tone, message, ...(detail ? { detail } : {}) });
  setTimeout(() => {
    const i = toasts.findIndex((t) => t.id === id);
    if (i >= 0) toasts.splice(i, 1);
  }, tone === 'error' ? (detail ? 9000 : 6000) : 3200);
}

export const toast = {
  success: (message: string) => push('success', message),
  error: (message: string, detail?: string) => push('error', message, detail),
};

// ---------------------------------------------------------------- Bestätigungsdialog

export const confirmState = reactive({
  open: false,
  title: '',
  message: '',
  confirmLabel: 'Bestätigen',
  danger: false,
  resolve: null as ((ok: boolean) => void) | null,
});

export function confirmDialog(opts: { title: string; message: string; confirmLabel?: string; danger?: boolean }): Promise<boolean> {
  // Eine noch offene Frage gilt als abgelehnt – sonst wartete ihr Aufrufer für immer
  confirmState.resolve?.(false);
  return new Promise((resolve) => {
    Object.assign(confirmState, {
      open: true,
      title: opts.title,
      message: opts.message,
      confirmLabel: opts.confirmLabel ?? 'Bestätigen',
      danger: opts.danger ?? false,
      resolve,
    });
  });
}

// ---------------------------------------------------------------- Anmeldung abgelaufen, Ungespeichertes da

/**
 * Dialog „Anmeldung abgelaufen“ (ReloginHost): offen, solange gefragt wird. `snoozedUntil`: nach dem Schließen eine
 * Weile nicht erneut fragen – Hintergrundabfragen melden sonst alle paar Sekunden wieder „nicht angemeldet“.
 */
export const reloginState = reactive({ open: false, snoozedUntil: 0 });

// ---------------------------------------------------------------- Formatierung

const dateFmt = new Intl.DateTimeFormat('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric' });
const timeFmt = new Intl.DateTimeFormat('de-DE', { hour: '2-digit', minute: '2-digit' });

export function formatDate(iso: string | null | undefined): string {
  if (!iso) return '–';
  const d = new Date(iso);
  return `${dateFmt.format(d)}, ${timeFmt.format(d)}`;
}

export function relativeTime(iso: string | null | undefined): string {
  if (!iso) return 'nie';
  const diff = (Date.now() - Date.parse(iso)) / 1000;
  if (diff < 45) return 'gerade eben';
  if (diff < 3600) return `vor ${Math.round(diff / 60)} Min.`;
  if (diff < 86_400) return `vor ${Math.round(diff / 3600)} Std.`;
  if (diff < 7 * 86_400) return `vor ${Math.round(diff / 86_400)} Tg.`;
  return dateFmt.format(new Date(iso));
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1).replace('.', ',')} MB`;
}

export function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]!.toUpperCase())
    .join('');
}

const UMLAUTS: Record<string, string> = { ä: 'ae', ö: 'oe', ü: 'ue', ß: 'ss', Ä: 'ae', Ö: 'oe', Ü: 'ue' };

export function slugify(input: string): string {
  return (
    input
      .replace(/[äöüßÄÖÜ]/g, (c) => UMLAUTS[c] ?? c)
      .normalize('NFKD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 80) || 'seite'
  );
}

export function keyify(input: string): string {
  const words = input
    .replace(/[äöüßÄÖÜ]/g, (c) => UMLAUTS[c] ?? c)
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-zA-Z0-9]+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean);
  const key = words.map((w, i) => (i === 0 ? w.toLowerCase() : w[0]!.toUpperCase() + w.slice(1).toLowerCase())).join('');
  return /^[a-zA-Z]/.test(key) ? key.slice(0, 50) : `feld${key}`.slice(0, 50);
}

export function storage<T>(key: string, fallback: T): { get(): T; set(v: T): void } {
  return {
    get() {
      try {
        const raw = localStorage.getItem(`elysium:${key}`);
        return raw ? (JSON.parse(raw) as T) : fallback;
      } catch {
        return fallback;
      }
    },
    set(v) {
      try {
        localStorage.setItem(`elysium:${key}`, JSON.stringify(v));
      } catch {
        /* privat / blockiert */
      }
    },
  };
}

/** Tiefe Kopie für JSON-Daten. Anders als structuredClone() auch für Vue-Proxys geeignet. */
export function clone<T>(value: T): T {
  return value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T);
}
