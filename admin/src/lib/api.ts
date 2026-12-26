import { t as translate, uiLanguage } from './i18n';
export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly fields: Record<string, string> = {},
    /** Rohe Zusatzinfos vom Server (z. B. bei 409 der aktuelle Stand) */
    public readonly details: unknown = undefined,
  ) {
    super(message);
  }
}

/**
 * Texte, die der Server für die Oberfläche mitliefert, erscheinen in der Sprache der Oberfläche: Rechte, Menüpunkte,
 * Aktionen und Einstellungen der Extensions. Nur diese Antworten und nur diese Felder – Inhalte der Website (Titel,
 * Texte, eigene Inhaltstypen) bleiben unangetastet, und was ein Formular zurückspeichert (`settings`), ebenso.
 */
const SERVER_TEXTS: { url: RegExp; keys: Set<string>; only?: string }[] = [
  { url: /^\/api\/admin\/permissions$/, keys: new Set(['label', 'group']) },
  { url: /^\/api\/admin\/modules$/, keys: new Set(['label', 'extensionTitle']) },
  { url: /^\/api\/admin\/editor-actions$/, keys: new Set(['label', 'hint', 'placeholder']) },
  { url: /^\/api\/admin\/extensions$/, keys: new Set(['title', 'description', 'label', 'help']) },
  { url: /^\/api\/admin\/extensions\/(ai|scaffold)$/, keys: new Set(['via', 'reason']) },
  { url: /^\/api\/admin\/extensions\/ai\/drafts\/[^/]+$/, keys: new Set(['error']) },
  // Übersicht: nur die Namen der Kästen – in `data` stehen Seitentitel, also Inhalte
  { url: /^\/api\/admin\/dashboard$/, keys: new Set(['title', 'description', 'source']), only: 'available' },
];
function localize(value: unknown, keys: Set<string>): void {
  if (Array.isArray(value)) for (const item of value) localize(item, keys);
  else if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    for (const [key, item] of Object.entries(record)) {
      if (key === 'settings') continue;
      if (typeof item === 'string' && keys.has(key)) record[key] = translate(item);
      else localize(item, keys);
    }
  }
}

let unauthorizedHandler: (() => void) | null = null;
export function onUnauthorized(fn: () => void) {
  unauthorizedHandler = fn;
}

export async function api<T = unknown>(path: string, options: { method?: string; body?: unknown } = {}): Promise<T> {
  const headers: Record<string, string> = { 'x-requested-with': 'elysium', accept: 'application/json' };
  let body: BodyInit | undefined;
  if (options.body instanceof FormData) body = options.body;
  else if (options.body !== undefined) {
    headers['content-type'] = 'application/json';
    body = JSON.stringify(options.body);
  }

  let res: Response;
  try {
    res = await fetch(path, { method: options.method ?? 'GET', headers, body, credentials: 'same-origin' });
  } catch {
    throw new ApiError(0, 'NETWORK', 'Server nicht erreichbar. Läuft das Backend?');
  }

  const text = await res.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }

  if (!res.ok) {
    if (res.status === 401 && !path.startsWith('/api/auth/')) unauthorizedHandler?.();
    // Meldungen des Servers: übersetzt, wo das Wörterbuch sie kennt
    const fields = Object.fromEntries(Object.entries((data?.details?.fields ?? {}) as Record<string, string>).map(([k, v]) => [k, typeof v === 'string' ? translate(v) : v]));
    throw new ApiError(res.status, data?.error ?? 'ERROR', typeof data?.message === 'string' ? translate(data.message) : `Fehler ${res.status}`, fields, data?.details);
  }
  if (uiLanguage !== 'de' && (options.method ?? 'GET') === 'GET') {
    const texts = SERVER_TEXTS.find((s) => s.url.test(path.split('?')[0]!));
    if (texts) localize(texts.only ? (data as Record<string, unknown> | null)?.[texts.only] : data, texts.keys);
  }
  return data as T;
}

export const http = {
  get: <T>(path: string) => api<T>(path),
  post: <T>(path: string, body?: unknown) => api<T>(path, { method: 'POST', body }),
  put: <T>(path: string, body?: unknown) => api<T>(path, { method: 'PUT', body }),
  patch: <T>(path: string, body?: unknown) => api<T>(path, { method: 'PATCH', body }),
  del: <T>(path: string, body?: unknown) => api<T>(path, { method: 'DELETE', body }),
};

export function errorMessage(err: unknown): string {
  if (err instanceof ApiError) return err.message;
  if (err instanceof Error) return err.message;
  return 'Unbekannter Fehler';
}

export function fieldErrors(err: unknown): Record<string, string> {
  return err instanceof ApiError ? err.fields : {};
}

/** Basis-URL der Delivery-API (im Dev läuft der Server auf :4000, Admin auf :5173). */
export const deliveryOrigin: string =
  (import.meta.env.VITE_BACKEND_ORIGIN as string | undefined) ?? (import.meta.env.DEV ? `${location.protocol}//${location.hostname}:4000` : location.origin);
