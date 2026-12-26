import { z } from 'zod';
import type { DB } from '../db/connection';
import { now, parseJson } from '../db/connection';
import { assertValidFieldDefs, fieldListSchema, type FieldDef } from './fields';
import { conflict, notFound } from '../lib/errors';
import type { ContentTypeDef } from '../core/types';
import type { ExtensionManager } from '../extensions/manager';

export const contentTypeInputSchema = z.object({
  name: z.string().trim().min(1, 'Name fehlt').max(80),
  description: z.string().trim().max(300).default(''),
  icon: z.string().regex(/^[A-Za-z]{1,40}$/).default('Square'),
  group: z.string().trim().max(40).default(''),
  kind: z.enum(['element', 'record']).default('element'),
  fields: fieldListSchema,
});

export const contentTypeKeySchema = z
  .string()
  .regex(/^[a-z][a-z0-9-]{1,49}$/, 'Schlüssel: Kleinbuchstaben, Ziffern und Bindestriche (z. B. „text-bild“)');

interface Row {
  key: string;
  name: string;
  description: string;
  icon: string;
  group_name: string;
  kind: string;
  fields: string;
  created_at: string;
  updated_at: string;
}

const toDef = (r: Row): ContentTypeDef => ({
  key: r.key,
  name: r.name,
  description: r.description,
  icon: r.icon,
  group: r.group_name ?? '',
  kind: r.kind === 'record' ? 'record' : 'element',
  fields: parseJson<FieldDef[]>(r.fields, []),
  source: 'user',
  readOnly: false,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

export class ContentTypeService {
  constructor(
    private readonly db: DB,
    private readonly extensions: ExtensionManager,
  ) {}

  list(): ContentTypeDef[] {
    const own = (this.db.prepare("SELECT * FROM content_types ORDER BY group_name = '', group_name COLLATE NOCASE, name COLLATE NOCASE").all() as Row[]).map(toDef);
    const keys = new Set(own.map((t) => t.key));
    const fromExtensions = this.extensions.contentTypes().filter((t) => !keys.has(t.key));
    return [...own, ...fromExtensions];
  }

  get(key: string): ContentTypeDef | null {
    const row = this.db.prepare('SELECT * FROM content_types WHERE key = ?').get(key) as Row | undefined;
    if (row) return toDef(row);
    return this.extensions.contentTypes().find((t) => t.key === key) ?? null;
  }

  require(key: string): ContentTypeDef {
    const type = this.get(key);
    if (!type) throw notFound(`Inhaltstyp „${key}“ existiert nicht (oder seine Extension ist deaktiviert).`);
    return type;
  }

  create(key: string, input: z.input<typeof contentTypeInputSchema>): ContentTypeDef {
    contentTypeKeySchema.parse(key);
    assertValidFieldDefs(input.fields as FieldDef[]);
    if (this.get(key)) throw conflict(`Ein Inhaltstyp mit dem Schlüssel „${key}“ existiert bereits.`);
    const ts = now();
    this.db
      .prepare(
        'INSERT INTO content_types (key, name, description, icon, group_name, kind, fields, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run(key, input.name, input.description, input.icon, input.group ?? '', input.kind ?? 'element', JSON.stringify(input.fields), ts, ts);
    return this.get(key)!;
  }

  update(key: string, input: z.input<typeof contentTypeInputSchema>): ContentTypeDef {
    const existing = this.require(key);
    if (existing.readOnly) throw conflict('Inhaltstypen aus Extensions können nicht bearbeitet werden.');
    assertValidFieldDefs(input.fields as FieldDef[]);
    const kind = input.kind ?? existing.kind;
    if (kind !== existing.kind && this.usage(key) > 0) {
      throw conflict('Die Art (Element/Datensatz) lässt sich nur ändern, solange der Typ nirgends verwendet wird.');
    }
    this.db
      .prepare('UPDATE content_types SET name = ?, description = ?, icon = ?, group_name = ?, kind = ?, fields = ?, updated_at = ? WHERE key = ?')
      .run(input.name, input.description, input.icon, input.group ?? '', kind, JSON.stringify(input.fields), now(), key);
    return this.get(key)!;
  }

  /** Verwendung: Elemente auf Seiten + Datensätze dieses Typs */
  usage(key: string): number {
    const els = (this.db.prepare('SELECT COUNT(*) AS c FROM content_elements WHERE type_key = ?').get(key) as { c: number }).c;
    const recs = (this.db.prepare('SELECT COUNT(*) AS c FROM records WHERE type_key = ?').get(key) as { c: number }).c;
    return els + recs;
  }

  /** Dazu alles, was `usage` nicht zählt: Live-Fassungen, verschachtelte Elemente, globale Blöcke (Vorlagen nicht: Sie überspringen fehlende Typen) */
  private assertUnused(key: string) {
    const used = this.usage(key);
    if (used > 0) throw conflict(`Der Inhaltstyp wird noch ${used}× verwendet (Elemente oder Datensätze).`, { usage: used });
    const needle = `"type":"${key}"`;
    const places: [string, string, unknown[]][] = [
      ['Der Inhaltstyp steht noch auf veröffentlichten Seiten – im Entwurf ist er dort schon entfernt. Veröffentliche diese Seiten neu, dann lässt er sich löschen.', 'SELECT 1 FROM pages p JOIN page_versions v ON v.id = p.live_version_id WHERE INSTR(v.snapshot, ?) > 0 LIMIT 1', [needle]],
      ['Der Inhaltstyp wird noch innerhalb anderer Elemente verwendet.', 'SELECT 1 FROM content_elements WHERE INSTR(data, ?) > 0 LIMIT 1', [needle]],
      ['Der Inhaltstyp wird noch in Übersetzungen verwendet.', 'SELECT 1 FROM element_translations WHERE INSTR(data, ?) > 0 LIMIT 1', [needle]],
      ['Der Inhaltstyp wird noch in Datensätzen verwendet.', 'SELECT 1 FROM records WHERE INSTR(data, ?) > 0 OR INSTR(published_data, ?) > 0 LIMIT 1', [needle, needle]],
      ['Der Inhaltstyp wird noch in globalen Blöcken verwendet.', 'SELECT 1 FROM blocks WHERE type_key = ? OR INSTR(data, ?) > 0 LIMIT 1', [key, needle]],
    ];
    for (const [message, sql, params] of places) {
      if (this.db.prepare(sql).get(...params)) throw conflict(message);
    }
  }

  delete(key: string) {
    const existing = this.require(key);
    if (existing.readOnly) throw conflict('Inhaltstypen aus Extensions können nicht gelöscht werden.');
    this.assertUnused(key);
    this.db.prepare('DELETE FROM content_types WHERE key = ?').run(key);
  }
}
