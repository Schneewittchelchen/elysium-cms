import { createHmac, randomUUID } from 'node:crypto';
import type { FastifyBaseLogger } from 'fastify';
import type { DB } from '../db/connection';
import { now, parseJson } from '../db/connection';
import { badRequest, notFound } from '../lib/errors';
import { randomToken } from '../lib/crypto';
import { ForbiddenTargetError, forbiddenTarget, guardedPost } from '../lib/net';

/**
 * Webhooks: Bei gewählten Ereignissen schickt Elysium CMS eine kleine JSON-Nachricht an eine Adresse – typisch, um nach
 * dem Veröffentlichen den Build des Frontends anzustoßen oder einen Cache zu leeren.
 *
 * Jede Nachricht ist mit dem Geheimnis des Webhooks signiert (Header `X-Elysium-Signature: sha256=<HMAC des Texts>`),
 * damit der Empfänger prüfen kann, dass sie wirklich von hier kommt. Zugestellt wird im Hintergrund mit bis zu drei
 * Versuchen; das Ergebnis steht im Zustellprotokoll.
 */
export const WEBHOOK_EVENTS = [
  { key: 'page:afterPublish', label: 'Seite veröffentlicht' },
  { key: 'page:afterUnpublish', label: 'Seite zurückgezogen' },
  { key: 'page:afterCreate', label: 'Seite angelegt' },
  { key: 'page:afterUpdate', label: 'Seite geändert (Titel, Slug, Eigenschaften)' },
  { key: 'page:afterMove', label: 'Seite verschoben' },
  { key: 'page:afterDelete', label: 'Seite gelöscht' },
  { key: 'element:afterSave', label: 'Element gespeichert' },
  { key: 'element:afterDelete', label: 'Element gelöscht' },
  { key: 'media:afterUpload', label: 'Datei hochgeladen' },
] as const;
const EVENT_KEYS: readonly string[] = WEBHOOK_EVENTS.map((e) => e.key);

const KEEP_DELIVERIES = 50;
const TIMEOUT_MS = 10_000;
/** Wartezeit vor dem zweiten und dritten Versuch */
const RETRY_DELAYS_MS = [2_000, 15_000];

export interface Webhook {
  id: number;
  name: string;
  url: string;
  events: string[];
  secret: string;
  active: boolean;
  createdAt: string;
  /** Letzte Zustellung */
  last: WebhookDelivery | null;
}

export interface WebhookDelivery {
  id: number;
  event: string;
  ok: boolean;
  /** HTTP-Status der Antwort; null, wenn keine Antwort kam */
  status: number | null;
  attempts: number;
  durationMs: number;
  error: string;
  at: string;
}

interface Row {
  id: number;
  name: string;
  url: string;
  events: string;
  secret: string;
  active: number;
  created_at: string;
}
interface DeliveryRow {
  id: number;
  event: string;
  ok: number;
  status: number | null;
  attempts: number;
  duration_ms: number;
  error: string;
  created_at: string;
}

const toDelivery = (r: DeliveryRow): WebhookDelivery => ({ id: r.id, event: r.event, ok: !!r.ok, status: r.status, attempts: r.attempts, durationMs: r.duration_ms, error: r.error, at: r.created_at });

export interface WebhookInput {
  name: string;
  url: string;
  events: string[];
  active?: boolean;
}

function checkUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw badRequest('Das ist keine gültige Adresse (z. B. https://example.com/hook).');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw badRequest('Die Adresse muss mit https:// oder http:// beginnen.');
  return url.toString().slice(0, 500);
}

/** Aus dem, was ein Ereignis mitbringt, wird eine kleine, stabile Nachricht – ohne interne Felder */
function slim(payload: unknown): Record<string, unknown> {
  const p = (payload && typeof payload === 'object' ? payload : {}) as Record<string, Record<string, unknown> | unknown>;
  const pick = (value: unknown, keys: string[]) => {
    if (!value || typeof value !== 'object') return undefined;
    const src = value as Record<string, unknown>;
    return Object.fromEntries(keys.filter((k) => src[k] !== undefined).map((k) => [k, src[k]]));
  };
  const out: Record<string, unknown> = {};
  const page = pick(p.page, ['id', 'title', 'slug', 'kind', 'status', 'parentId']);
  const element = pick(p.element, ['id', 'pageId', 'type']);
  const media = pick(p.media, ['id', 'originalName', 'mime', 'url']);
  if (page) out.page = page;
  if (typeof p.path === 'string') out.path = p.path;
  if (element) out.element = element;
  if (media) out.media = media;
  return out;
}

export class WebhookService {
  private readonly timers = new Set<ReturnType<typeof setTimeout>>();
  private closed = false;

  /**
   * `allowPrivate`: Dürfen Webhooks Adressen im internen Netz (localhost, 10.x, 192.168.x …) erreichen? In der
   * Entwicklung ja (lokale Build-Hooks), in Produktion nur mit ELYSIUM_WEBHOOKS_ALLOW_PRIVATE=true.
   */
  constructor(
    private readonly db: DB,
    private readonly log: FastifyBaseLogger,
    private readonly allowPrivate = true,
    /** Im Probelauf eines Updates (Kopie der Datenbank) wird nichts zugestellt */
    private readonly deliver = true,
  ) {}

  private last(id: number): WebhookDelivery | null {
    const row = this.db.prepare('SELECT * FROM webhook_deliveries WHERE webhook_id = ? ORDER BY id DESC LIMIT 1').get(id) as DeliveryRow | undefined;
    return row ? toDelivery(row) : null;
  }
  private toHook = (r: Row): Webhook => ({
    id: r.id,
    name: r.name,
    url: r.url,
    events: parseJson<string[]>(r.events, []),
    secret: r.secret,
    active: !!r.active,
    createdAt: r.created_at,
    last: this.last(r.id),
  });

  list(): Webhook[] {
    return (this.db.prepare('SELECT * FROM webhooks ORDER BY id').all() as Row[]).map(this.toHook);
  }
  get(id: number): Webhook {
    const row = this.db.prepare('SELECT * FROM webhooks WHERE id = ?').get(id) as Row | undefined;
    if (!row) throw notFound('Diesen Webhook gibt es nicht (mehr).');
    return this.toHook(row);
  }

  private clean(input: WebhookInput) {
    const name = input.name.trim().slice(0, 100);
    if (!name) throw badRequest('Bitte gib dem Webhook einen Namen.');
    const events = [...new Set(input.events)].filter((e) => EVENT_KEYS.includes(e));
    if (!events.length) throw badRequest('Bitte wähle mindestens ein Ereignis.');
    return { name, url: checkUrl(input.url), events };
  }

  create(input: WebhookInput, userId: number | null): Webhook {
    if ((this.db.prepare('SELECT COUNT(*) AS c FROM webhooks').get() as { c: number }).c >= 30) throw badRequest('Mehr als 30 Webhooks sind nicht möglich.');
    const c = this.clean(input);
    const res = this.db
      .prepare('INSERT INTO webhooks (name, url, events, secret, active, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(c.name, c.url, JSON.stringify(c.events), `whsec_${randomToken(24)}`, input.active === false ? 0 : 1, userId, now());
    return this.get(Number(res.lastInsertRowid));
  }

  update(id: number, input: WebhookInput): Webhook {
    const current = this.get(id);
    const c = this.clean(input);
    this.db.prepare('UPDATE webhooks SET name = ?, url = ?, events = ?, active = ? WHERE id = ?').run(c.name, c.url, JSON.stringify(c.events), (input.active ?? current.active) ? 1 : 0, id);
    return this.get(id);
  }

  delete(id: number): Webhook {
    const hook = this.get(id);
    this.db.prepare('DELETE FROM webhooks WHERE id = ?').run(id);
    return hook;
  }

  deliveries(id: number): WebhookDelivery[] {
    this.get(id);
    return (this.db.prepare('SELECT * FROM webhook_deliveries WHERE webhook_id = ? ORDER BY id DESC LIMIT ?').all(id, KEEP_DELIVERIES) as DeliveryRow[]).map(toDelivery);
  }

  /** Ein Ereignis ist eingetreten: an alle eingeschalteten Webhooks schicken, die es abonniert haben (im Hintergrund) */
  dispatch(event: string, payload: unknown) {
    if (this.closed || !this.deliver || !EVENT_KEYS.includes(event)) return;
    const rows = this.db.prepare('SELECT * FROM webhooks WHERE active = 1').all() as Row[];
    for (const row of rows) {
      if (!parseJson<string[]>(row.events, []).includes(event)) continue;
      void this.send(row, event, slim(payload)).catch((err) => this.log.error({ err, webhook: row.id }, 'Webhook: Zustellung fehlgeschlagen'));
    }
  }

  /** Testnachricht – wartet auf das Ergebnis (ein Versuch) */
  async test(id: number): Promise<WebhookDelivery> {
    const row = this.db.prepare('SELECT * FROM webhooks WHERE id = ?').get(id) as Row | undefined;
    if (!row) throw notFound('Diesen Webhook gibt es nicht (mehr).');
    return this.send(row, 'ping', { message: 'Testnachricht von Elysium CMS' }, 1);
  }

  private async send(hook: Row, event: string, data: Record<string, unknown>, maxAttempts: number = RETRY_DELAYS_MS.length + 1): Promise<WebhookDelivery> {
    const body = JSON.stringify({ event, sentAt: new Date().toISOString(), data });
    const headers = {
      'content-type': 'application/json',
      'user-agent': 'Elysium-Webhook/1',
      'x-elysium-event': event,
      'x-elysium-delivery': randomUUID(),
      'x-elysium-signature': `sha256=${createHmac('sha256', hook.secret).update(body).digest('hex')}`,
    };
    let status: number | null = null;
    let error = '';
    let attempts = 0;
    const started = Date.now();
    const blocked = await forbiddenTarget(hook.url, this.allowPrivate);
    if (blocked) {
      error = blocked;
      maxAttempts = 0;
    }
    for (; attempts < maxAttempts && !this.closed; ) {
      attempts++;
      status = null;
      error = '';
      try {
        // Weiterleitungen werden nicht verfolgt: Die Nachricht geht nur an die eingetragene Adresse
        // (und geprüft wird die Adresse, zu der die Verbindung wirklich aufgebaut wird – bei jedem Versuch neu)
        const res = await guardedPost(hook.url, { headers, body, timeoutMs: TIMEOUT_MS, allowPrivate: this.allowPrivate });
        status = res.status;
        if (res.status >= 200 && res.status < 300) break;
        error = res.status >= 300 && res.status < 400 ? 'Die Adresse leitet weiter – bitte die endgültige Adresse eintragen.' : `Antwort ${res.status}`;
        // Fehler des Aufrufers (4xx) ändern sich durch Wiederholen nicht
        if (res.status < 500 && res.status !== 429) break;
      } catch (err) {
        if (err instanceof ForbiddenTargetError) {
          error = err.message;
          break;
        }
        const e = err as { name?: string; code?: string };
        error = e.name === 'TimeoutError' ? `Keine Antwort innerhalb von ${TIMEOUT_MS / 1000} Sekunden` : `Nicht erreichbar${e.code ? ` (${e.code})` : ''}`;
      }
      const delay = RETRY_DELAYS_MS[attempts - 1];
      if (attempts >= maxAttempts || delay === undefined) break;
      await this.wait(delay);
    }
    const ok = status !== null && status >= 200 && status < 300;
    if (!this.db.open) return { id: 0, event, ok, status, attempts, durationMs: Date.now() - started, error, at: now() };
    // Der Webhook kann inzwischen gelöscht sein – dann gibt es nichts mehr zu protokollieren
    if (!this.db.prepare('SELECT 1 FROM webhooks WHERE id = ?').get(hook.id)) return { id: 0, event, ok, status, attempts, durationMs: Date.now() - started, error, at: now() };
    const res = this.db
      .prepare('INSERT INTO webhook_deliveries (webhook_id, event, ok, status, attempts, duration_ms, error, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(hook.id, event, ok ? 1 : 0, status, attempts, Date.now() - started, error.slice(0, 300), now());
    this.db
      .prepare('DELETE FROM webhook_deliveries WHERE webhook_id = ? AND id NOT IN (SELECT id FROM webhook_deliveries WHERE webhook_id = ? ORDER BY id DESC LIMIT ?)')
      .run(hook.id, hook.id, KEEP_DELIVERIES);
    return toDelivery(this.db.prepare('SELECT * FROM webhook_deliveries WHERE id = ?').get(Number(res.lastInsertRowid)) as DeliveryRow);
  }

  private wait(ms: number) {
    return new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        this.timers.delete(timer);
        resolve();
      }, ms);
      timer.unref();
      this.timers.add(timer);
    });
  }

  /** Beim Herunterfahren: wartende Wiederholungen verwerfen */
  close() {
    this.closed = true;
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
  }
}
