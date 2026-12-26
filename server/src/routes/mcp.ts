import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../core/context';
import { now } from '../db/connection';
import { sha256 } from '../lib/crypto';
import { HttpError } from '../lib/errors';
import { AGENT_CALL_HEADER, beginAgentCall, endAgentCall } from '../auth/agent';
import { grants } from '../auth/permissions';
import { loadAuthUser, type AuthContext } from '../auth/session';

/**
 * MCP-Schnittstelle (Model Context Protocol, „Streamable HTTP“ ohne Sitzung): KI-Agenten wie Claude pflegen Inhalte
 * über Werkzeuge – Seiten, Elemente, Datensätze, Medien, Übersetzungen.
 *
 *   POST /api/mcp     Authorization: Bearer mdt_…   (Token vom Typ „Agent“ unter API-Zugriff)
 *
 * Ein Agent-Token handelt als das Konto, das ihn angelegt hat – mit dessen heutigen Rechten und Seitenbereichen.
 * Jedes Werkzeug ruft intern die Route auf, die auch die Oberfläche benutzt: dieselben Prüfungen, dieselben Regeln
 * (Arbeitsstand und Live-Stand, Papierkorb, Versionen, Verlauf).
 */
const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];

type Call = { method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE'; url: string; body?: unknown };
interface Tool {
  name: string;
  title: string;
  description: string;
  input: z.ZodObject;
  /** Ändert etwas (für Nur-lesen-Tokens gesperrt) */
  write?: boolean;
  /** Entfernt etwas (wandert in den Papierkorb bzw. nimmt eine Seite offline) */
  destructive?: boolean;
  call(args: any): Call;
}

const id = z.number().int().positive();
const key = z.string().min(1).max(60);
const lang = z.string().regex(/^[a-zA-Z]{2,3}(-[a-zA-Z0-9]{2,8})?$/, 'Sprachcode wie „en“ oder „pt-BR“');
const data = z.record(z.string(), z.unknown()).describe('Feldwerte des Inhaltstyps: { feldschlüssel: wert } – die Felder nennt list_content_types');
const query = (params: Record<string, unknown>) => {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') q.set(k, String(v));
  const text = q.toString();
  return text ? `?${text}` : '';
};
const seg = (v: string | number) => encodeURIComponent(String(v));
const meta = z
  .object({ seoTitle: z.string().optional(), seoDescription: z.string().optional(), navTitle: z.string().optional(), noIndex: z.boolean().optional() })
  .passthrough()
  .describe('SEO-Angaben der Seite. Weggelassene bleiben, wie sie sind; ein leerer Text entfernt die Angabe.');

const TOOLS: Tool[] = [
  // ------------------------------------------------------------ Lesen
  {
    name: 'site_info',
    title: 'Website',
    description: 'Name der Website, eingerichtete Sprachen (die erste ist die Standardsprache) und Frontends.',
    input: z.object({}),
    call: () => ({ method: 'GET', url: '/api/admin/site' }),
  },
  {
    name: 'list_pages',
    title: 'Seitenbaum',
    description: 'Alle Seiten, Ordner und Links mit id, parentId, Titel, Pfad und Status (draft/published). Ausgangspunkt für alles Weitere.',
    input: z.object({}),
    call: () => ({ method: 'GET', url: '/api/admin/pages' }),
  },
  {
    name: 'get_page',
    title: 'Seite lesen',
    description: 'Eine Seite mit Eigenschaften, SEO-Angaben und allen Elementen (Arbeitsstand, in Reihenfolge) samt deren Feldwerten.',
    input: z.object({ id }),
    call: (a) => ({ method: 'GET', url: `/api/admin/pages/${seg(a.id)}` }),
  },
  {
    name: 'list_content_types',
    title: 'Inhaltstypen',
    description: 'Alle Inhaltstypen mit ihren Feldern (Schlüssel, Typ, Pflicht, Optionen). kind „element“ = Baustein einer Seite, kind „record“ = Datensatz. Vor dem Anlegen oder Ändern von Elementen und Datensätzen lesen.',
    input: z.object({}),
    call: () => ({ method: 'GET', url: '/api/admin/content-types' }),
  },
  {
    name: 'search',
    title: 'Suchen',
    description: 'Volltextsuche über Seiten, Inhalte, Datensätze und Dateien.',
    input: z.object({ query: z.string().min(1).max(100) }),
    call: (a) => ({ method: 'GET', url: `/api/admin/search${query({ q: a.query })}` }),
  },
  {
    name: 'list_records',
    title: 'Datensätze',
    description: 'Datensätze eines Datensatz-Typs (z. B. Produkte, Teammitglieder).',
    input: z.object({ type: key.describe('Schlüssel des Datensatz-Typs'), search: z.string().max(200).optional() }),
    call: (a) => ({ method: 'GET', url: `/api/admin/records${query({ type: a.type, search: a.search })}` }),
  },
  {
    name: 'get_record',
    title: 'Datensatz lesen',
    description: 'Ein Datensatz mit allen Feldwerten.',
    input: z.object({ id }),
    call: (a) => ({ method: 'GET', url: `/api/admin/records/${seg(a.id)}` }),
  },
  {
    name: 'list_media',
    title: 'Dateien',
    description: 'Dateien der Medienverwaltung mit id, Name, Alt-Text und Maßen. Die id gehört in Bild-Felder von Elementen.',
    input: z.object({ search: z.string().max(100).optional(), kind: z.enum(['image', 'document', 'video']).optional(), limit: z.number().int().min(1).max(200).optional(), offset: z.number().int().min(0).optional() }),
    call: (a) => ({ method: 'GET', url: `/api/admin/media${query({ q: a.search, kind: a.kind, limit: a.limit, offset: a.offset })}` }),
  },
  {
    name: 'get_page_translation',
    title: 'Übersetzung lesen',
    description: 'Übersetzung einer Seite in eine weitere Sprache: Titel, Adresse, Status und die übersetzten Feldwerte je Element.',
    input: z.object({ pageId: id, lang }),
    call: (a) => ({ method: 'GET', url: `/api/admin/pages/${seg(a.pageId)}/translations/${seg(a.lang)}` }),
  },

  // ------------------------------------------------------------ Seiten
  {
    name: 'create_page',
    title: 'Seite anlegen',
    description: 'Neue Seite (oder Ordner/Link) als Entwurf anlegen. Ohne parentId auf oberster Ebene.',
    input: z.object({ title: z.string().min(1).max(200), parentId: id.nullable().optional(), slug: z.string().max(80).optional(), kind: z.enum(['page', 'folder', 'link']).optional(), index: z.number().int().min(0).optional() }),
    write: true,
    call: (a) => ({ method: 'POST', url: '/api/admin/pages', body: a }),
  },
  {
    name: 'update_page',
    title: 'Seite ändern',
    description: 'Titel, Adresse (slug), SEO-Angaben oder Sichtbarkeit in der Navigation ändern. Bei veröffentlichten Seiten gilt das sofort live und braucht das Veröffentlichungsrecht.',
    input: z.object({ id, title: z.string().min(1).max(200).optional(), slug: z.string().max(80).optional(), hiddenInNav: z.boolean().optional(), meta: meta.optional() }),
    write: true,
    call: ({ id: pageId, ...body }) => ({ method: 'PATCH', url: `/api/admin/pages/${seg(pageId)}`, body }),
  },
  {
    name: 'move_page',
    title: 'Seite verschieben',
    description: 'Seite unter eine andere Seite (parentId, null = oberste Ebene) an eine Position (index, 0 = erste) verschieben.',
    input: z.object({ id, parentId: id.nullable(), index: z.number().int().min(0) }),
    write: true,
    call: ({ id: pageId, ...body }) => ({ method: 'POST', url: `/api/admin/pages/${seg(pageId)}/move`, body }),
  },
  {
    name: 'publish_page',
    title: 'Seite veröffentlichen',
    description: 'Den Arbeitsstand einer Seite live stellen. Erst damit sind Änderungen an Elementen für Besucher sichtbar.',
    input: z.object({ id, note: z.string().max(200).optional().describe('Kurze Notiz für den Versionsverlauf') }),
    write: true,
    call: (a) => ({ method: 'POST', url: `/api/admin/pages/${seg(a.id)}/publish`, body: { note: a.note ?? '' } }),
  },
  {
    name: 'unpublish_page',
    title: 'Seite offline nehmen',
    description: 'Eine veröffentlichte Seite wieder zum Entwurf machen – sie ist dann für Besucher nicht mehr erreichbar.',
    input: z.object({ id }),
    write: true,
    destructive: true,
    call: (a) => ({ method: 'PATCH', url: `/api/admin/pages/${seg(a.id)}`, body: { status: 'draft' } }),
  },
  {
    name: 'delete_page',
    title: 'Seite löschen',
    description: 'Seite samt Unterseiten in den Papierkorb legen (dort wiederherstellbar).',
    input: z.object({ id }),
    write: true,
    destructive: true,
    call: (a) => ({ method: 'DELETE', url: `/api/admin/pages/${seg(a.id)}` }),
  },

  // ------------------------------------------------------------ Elemente
  {
    name: 'add_element',
    title: 'Element hinzufügen',
    description: 'Neues Element (Baustein) auf einer Seite anlegen. type = Schlüssel eines Inhaltstyps mit kind „element“. Landet im Arbeitsstand – live erst nach publish_page.',
    input: z.object({ pageId: id, type: key, data: data.optional(), index: z.number().int().min(0).optional().describe('Position, 0 = ganz oben; ohne Angabe ans Ende') }),
    write: true,
    call: ({ pageId, ...body }) => ({ method: 'POST', url: `/api/admin/pages/${seg(pageId)}/elements`, body }),
  },
  {
    name: 'update_element',
    title: 'Element ändern',
    description: 'Feldwerte eines Elements ersetzen (immer alle Felder mitschicken, die bleiben sollen) oder es aus-/einblenden.',
    input: z.object({ id, data: data.optional(), hidden: z.boolean().optional() }),
    write: true,
    call: ({ id: elementId, ...body }) => ({ method: 'PATCH', url: `/api/admin/elements/${seg(elementId)}`, body }),
  },
  {
    name: 'move_element',
    title: 'Element verschieben',
    description: 'Element innerhalb seiner Seite an eine andere Position setzen (0 = ganz oben).',
    input: z.object({ id, index: z.number().int().min(0) }),
    write: true,
    call: (a) => ({ method: 'POST', url: `/api/admin/elements/${seg(a.id)}/move`, body: { index: a.index } }),
  },
  {
    name: 'delete_element',
    title: 'Element löschen',
    description: 'Element von seiner Seite entfernen (über „Verwerfen“ bzw. den Versionsverlauf der Seite zurückholbar).',
    input: z.object({ id }),
    write: true,
    destructive: true,
    call: (a) => ({ method: 'DELETE', url: `/api/admin/elements/${seg(a.id)}` }),
  },

  // ------------------------------------------------------------ Datensätze
  {
    name: 'create_record',
    title: 'Datensatz anlegen',
    description: 'Neuen Datensatz als Entwurf anlegen. type = Schlüssel eines Inhaltstyps mit kind „record“.',
    input: z.object({ type: key, data }),
    write: true,
    call: (a) => ({ method: 'POST', url: '/api/admin/records', body: a }),
  },
  {
    name: 'update_record',
    title: 'Datensatz ändern',
    description: 'Feldwerte eines Datensatzes ersetzen (alle Felder mitschicken, die bleiben sollen).',
    input: z.object({ id, data }),
    write: true,
    call: (a) => ({ method: 'PATCH', url: `/api/admin/records/${seg(a.id)}`, body: { data: a.data } }),
  },
  {
    name: 'publish_record',
    title: 'Datensatz veröffentlichen',
    description: 'Den Arbeitsstand eines Datensatzes live stellen.',
    input: z.object({ id }),
    write: true,
    call: (a) => ({ method: 'POST', url: `/api/admin/records/${seg(a.id)}/publish`, body: {} }),
  },
  {
    name: 'unpublish_record',
    title: 'Datensatz offline nehmen',
    description: 'Einen veröffentlichten Datensatz wieder zum Entwurf machen.',
    input: z.object({ id }),
    write: true,
    destructive: true,
    call: (a) => ({ method: 'POST', url: `/api/admin/records/${seg(a.id)}/unpublish`, body: {} }),
  },
  {
    name: 'delete_record',
    title: 'Datensatz löschen',
    description: 'Datensatz in den Papierkorb legen (dort wiederherstellbar).',
    input: z.object({ id }),
    write: true,
    destructive: true,
    call: (a) => ({ method: 'DELETE', url: `/api/admin/records/${seg(a.id)}` }),
  },

  // ------------------------------------------------------------ Medien & Übersetzungen
  {
    name: 'update_media',
    title: 'Alt-Text setzen',
    description: 'Alt-Text (Bildbeschreibung für Screenreader und Suchmaschinen) einer Datei setzen.',
    input: z.object({ id, alt: z.string().max(500) }),
    write: true,
    call: (a) => ({ method: 'PATCH', url: `/api/admin/media/${seg(a.id)}`, body: { alt: a.alt } }),
  },
  {
    name: 'set_page_translation',
    title: 'Seite übersetzen',
    description: 'Titel, Adresse und SEO-Angaben einer Seite in einer weiteren Sprache setzen (nicht für die Standardsprache). status „published“ stellt die Übersetzung live und braucht das Veröffentlichungsrecht, „draft“ nimmt sie offline. Ohne status (bzw. ohne meta) bleibt es beim bisherigen Stand.',
    input: z.object({ pageId: id, lang, title: z.string().min(1).max(200), slug: z.string().min(1).max(80), meta: meta.optional(), status: z.enum(['draft', 'published']).optional() }),
    write: true,
    call: ({ pageId, lang: code, ...body }) => ({ method: 'PUT', url: `/api/admin/pages/${seg(pageId)}/translations/${seg(code)}`, body }),
  },
  {
    name: 'set_element_translation',
    title: 'Element übersetzen',
    description: 'Feldwerte eines Elements in einer weiteren Sprache setzen. Gleiche Felder wie das Original; Bilder und Verweise dürfen übernommen werden.',
    input: z.object({ elementId: id, lang, data }),
    write: true,
    call: (a) => ({ method: 'PUT', url: `/api/admin/elements/${seg(a.elementId)}/translations/${seg(a.lang)}`, body: { data: a.data } }),
  },
];

const INSTRUCTIONS = [
  'Elysium CMS ist ein Headless-CMS. Inhalte liegen in einem Seitenbaum; jede Seite besteht aus Elementen (Bausteinen) eines Inhaltstyps.',
  'Zuerst list_pages und list_content_types lesen: Die Felder eines Inhaltstyps bestimmen, wie „data“ eines Elements aussehen muss.',
  'Änderungen an Elementen landen im Arbeitsstand und sind für Besucher erst nach publish_page sichtbar. Veröffentliche nur, wenn das ausdrücklich gewünscht ist.',
  'Gelöschte Seiten und Datensätze liegen im Papierkorb des Backends. Was du darfst, bestimmen die Rechte des Kontos, zu dem dein Token gehört – ein abgelehnter Aufruf nennt den Grund.',
].join(' ');

const rpcError = (requestId: unknown, code: number, message: string) => ({ jsonrpc: '2.0' as const, id: requestId ?? null, error: { code, message } });

export async function mcpRoutes(app: FastifyInstance, ctx: AppContext) {
  const { db } = ctx;
  const touch = db.prepare('UPDATE api_tokens SET last_used_at = ? WHERE id = ? AND (last_used_at IS NULL OR last_used_at < ?)');
  const schemas = new Map(TOOLS.map((t) => [t.name, z.toJSONSchema(t.input, { io: 'input' })]));

  function authenticate(req: FastifyRequest, reply: FastifyReply): { auth: AuthContext; readOnly: boolean } {
    const refuse = (message: string) => {
      reply.header('WWW-Authenticate', 'Bearer realm="elysium"');
      return new HttpError(401, 'INVALID_TOKEN', message);
    };
    const header = req.headers.authorization;
    if (!header?.startsWith('Bearer ')) throw refuse('Die MCP-Schnittstelle braucht einen Agent-Token (Authorization: Bearer mdt_…).');
    const row = db.prepare('SELECT id, name, scope, expires_at, created_by FROM api_tokens WHERE token_hash = ?').get(sha256(header.slice(7).trim())) as
      | { id: number; name: string; scope: string; expires_at: string | null; created_by: number | null }
      | undefined;
    if (!row || (row.expires_at && Date.parse(row.expires_at) < Date.now())) throw refuse('Ungültiger oder abgelaufener API-Token.');
    if (row.scope !== 'mcp' && row.scope !== 'mcp-read') throw refuse('Dieser Token ist kein Agent-Token. Lege unter „API-Zugriff“ einen vom Typ „Agent“ an.');
    // Der Token handelt als das Konto, das ihn angelegt hat – mit dessen heutigen Rechten. Ist es deaktiviert oder gelöscht, gilt er nicht mehr.
    const user = row.created_by ? loadAuthUser(db, row.created_by) : null;
    if (!user) throw refuse('Dieser Agent-Token gilt nicht mehr: Das Konto, das ihn angelegt hat, ist deaktiviert oder gelöscht.');
    touch.run(now(), row.id, new Date(Date.now() - 60_000).toISOString());
    return {
      auth: { user, sessionId: `agent:${row.id}`, can: (permission) => grants(user.permissions, permission), agent: { tokenId: row.id, name: row.name } },
      readOnly: row.scope === 'mcp-read',
    };
  }

  /** Werkzeug ausführen: intern die Route der Oberfläche aufrufen – als das Konto des Tokens */
  async function run(tool: Tool, args: unknown, who: { auth: AuthContext; readOnly: boolean }, ip: string) {
    const text = (value: string, isError = false) => ({ content: [{ type: 'text', text: value }], isError });
    if (tool.write && who.readOnly) return text('Dieser Token darf nur lesen.', true);
    const parsed = tool.input.safeParse(args ?? {});
    if (!parsed.success) return text(`Ungültige Angaben: ${parsed.error.issues.map((i) => `${i.path.join('.') || 'Eingabe'}: ${i.message}`).join('; ')}`, true);
    const call = tool.call(parsed.data);
    const pass = beginAgentCall(who.auth);
    try {
      const res = await app.inject({
        method: call.method,
        url: call.url,
        remoteAddress: ip,
        headers: { 'x-requested-with': 'elysium', [AGENT_CALL_HEADER]: pass, ...(call.body !== undefined ? { 'content-type': 'application/json' } : {}) },
        ...(call.body !== undefined ? { payload: JSON.stringify(call.body) } : {}),
      });
      if (res.statusCode >= 400) {
        let body: { message?: string; details?: { fields?: Record<string, string> } } = {};
        try {
          body = JSON.parse(res.body);
        } catch {
          /* keine JSON-Antwort */
        }
        const fields = Object.entries(body.details?.fields ?? {}).map(([k, v]) => `${k}: ${v}`);
        return text(`${body.message ?? `Fehler ${res.statusCode}`}${fields.length ? ` (${fields.join('; ')})` : ''}`, true);
      }
      return text(res.body || '{"ok":true}');
    } finally {
      endAgentCall(pass);
    }
  }

  async function handle(msg: unknown, who: { auth: AuthContext; readOnly: boolean }, ip: string) {
    const m = msg as { jsonrpc?: unknown; id?: unknown; method?: unknown; params?: Record<string, unknown> } | null;
    if (!m || typeof m !== 'object' || m.jsonrpc !== '2.0' || typeof m.method !== 'string') return rpcError(null, -32600, 'Keine gültige JSON-RPC-Anfrage.');
    // Mitteilungen (ohne id) bekommen keine Antwort
    if (m.id === undefined || m.id === null) return null;
    if (typeof m.id !== 'string' && typeof m.id !== 'number') return rpcError(null, -32600, 'Ungültige id.');
    const result = (value: unknown) => ({ jsonrpc: '2.0' as const, id: m.id, result: value });
    const visible = TOOLS.filter((t) => !(t.write && who.readOnly));
    switch (m.method) {
      case 'initialize': {
        const wanted = m.params?.protocolVersion;
        return result({
          protocolVersion: typeof wanted === 'string' && PROTOCOL_VERSIONS.includes(wanted) ? wanted : PROTOCOL_VERSIONS[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'elysium', title: `${ctx.settings.site().name || 'Elysium CMS'} (Elysium CMS)`, version: '1.0.0' },
          instructions: INSTRUCTIONS,
        });
      }
      case 'ping':
        return result({});
      case 'tools/list':
        return result({
          tools: visible.map((t) => ({
            name: t.name,
            title: t.title,
            description: t.description,
            inputSchema: schemas.get(t.name),
            annotations: { title: t.title, readOnlyHint: !t.write, destructiveHint: !!t.destructive, idempotentHint: !t.write, openWorldHint: false },
          })),
        });
      case 'tools/call': {
        const tool = visible.find((t) => t.name === m.params?.name);
        if (!tool) return rpcError(m.id, -32602, `Unbekanntes Werkzeug: ${String(m.params?.name)}`);
        return result(await run(tool, m.params?.arguments, who, ip));
      }
      default:
        return rpcError(m.id, -32601, `Methode nicht unterstützt: ${m.method}`);
    }
  }

  app.post('/api/mcp', { config: { rateLimit: { max: 240, timeWindow: '1 minute' } } }, async (req, reply) => {
    // Browser schicken ihre Herkunft mit: Seiten fremder Adressen haben hier nichts zu suchen (Schutz vor DNS-Rebinding)
    const origin = req.headers.origin;
    if (origin) {
      let host = '';
      try {
        host = new URL(origin).host;
      } catch {
        /* ungültig → abweisen */
      }
      if (host !== req.host) throw new HttpError(403, 'FORBIDDEN', 'Die MCP-Schnittstelle ist für Programme gedacht, nicht für fremde Webseiten.');
    }
    const who = authenticate(req, reply);
    const body = req.body;
    if (Array.isArray(body)) {
      if (body.length === 0 || body.length > 50) return rpcError(null, -32600, 'Leerer oder zu großer Stapel.');
      const out = [];
      for (const msg of body) {
        const res = await handle(msg, who, req.ip);
        if (res) out.push(res);
      }
      return out.length ? out : reply.code(202).send();
    }
    const res = await handle(body, who, req.ip);
    return res ?? reply.code(202).send();
  });

  // Kein Server-Stream, keine Sitzungen: Dafür sieht das Protokoll 405 vor
  const notOffered = async (_req: FastifyRequest, reply: FastifyReply) =>
    reply.code(405).header('Allow', 'POST').send({ error: 'METHOD_NOT_ALLOWED', message: 'Die MCP-Schnittstelle nimmt nur POST an.' });
  app.get('/api/mcp', notOffered);
  app.delete('/api/mcp', notOffered);
}
