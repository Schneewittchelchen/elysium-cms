import { getMedia, typeByKey } from './stores';
import type { FieldDef } from './types';

/**
 * Vom Angeklickten in der Vorschau zum Feld im Element: Die Bridge nennt den Pfad eines Textfeldes in der Nähe
 * (z. B. „items.2.title“ oder „left.0.data.headline“) – daraus ergibt sich, in welchem Teil des Elements der
 * angeklickte Button bzw. das Bild liegt, und welches Link- oder Bildfeld dazugehört.
 */
export type Path = (string | number)[];
type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);

export interface Container {
  fields: FieldDef[];
  data: Obj;
  /** Weg vom Element zu diesem Teil (leer = das Element selbst) */
  path: Path;
  /** Schlüssel des Feldes, auf das der Pfad zeigte */
  key: string | null;
}

/** Den Teil des Elements finden, in dem das Feld des Pfades liegt (Eintrag eines Wiederholfeldes, verschachteltes Element) */
export function containerOf(fields: FieldDef[], data: Obj, fieldPath: string | null): Container {
  const segs = (fieldPath ?? '').split('.').filter(Boolean);
  let cur = { fields, data, path: [] as Path };
  let i = 0;
  while (i < segs.length - 1) {
    const f = cur.fields.find((x) => x.key === segs[i]);
    const list = f && Array.isArray(cur.data[f.key]) ? (cur.data[f.key] as unknown[]) : null;
    if (!f || !list || (f.type !== 'repeater' && f.type !== 'blocks')) break;
    const ref = segs[i + 1]!;
    let index = list.findIndex((it) => isObj(it) && it._uid === ref);
    if (index < 0 && /^\d+$/.test(ref)) index = Number(ref);
    const item = list[index];
    if (!isObj(item)) break;
    if (f.type === 'repeater') {
      cur = { fields: f.fields ?? [], data: item, path: [...cur.path, f.key, index] };
      i += 2;
    } else {
      const type = typeByKey(String(item.type));
      if (!type || !isObj(item.data) || segs[i + 2] !== 'data') break;
      cur = { fields: type.fields, data: item.data, path: [...cur.path, f.key, index, 'data'] };
      i += 3;
    }
  }
  return { ...cur, key: i === segs.length - 1 ? segs[i]! : null };
}

/** Das Link-Feld zu einem Button: ausdrücklich genannt, das einzige – oder das, dessen Name am besten zum Text passt (ctaLabel → ctaLink) */
export function linkFieldFor(c: Container, explicit: string | null): FieldDef | null {
  const links = c.fields.filter((f) => f.type === 'link');
  if (explicit) return links.find((f) => f.key === explicit) ?? null;
  if (links.length <= 1 || !c.key) return links[0] ?? null;
  const label = c.key;
  const common = (a: string, b: string) => {
    let n = 0;
    while (n < a.length && n < b.length && a[n] === b[n]) n++;
    return n;
  };
  const at = (key: string) => c.fields.findIndex((f) => f.key === key);
  return [...links].sort((a, b) => common(b.key, label) - common(a.key, label) || Math.abs(at(a.key) - at(label)) - Math.abs(at(b.key) - at(label)))[0]!;
}

interface MediaSpot {
  path: Path;
  field: FieldDef;
  id: number | null;
}
function mediaSpots(fields: FieldDef[], data: Obj, path: Path, depth = 0): MediaSpot[] {
  const out: MediaSpot[] = [];
  for (const f of fields) {
    const v = data[f.key];
    if (f.type === 'media') out.push({ path, field: f, id: typeof v === 'number' ? v : null });
    if (depth > 3 || !Array.isArray(v)) continue;
    v.forEach((item, index) => {
      if (!isObj(item)) return;
      if (f.type === 'repeater') out.push(...mediaSpots(f.fields ?? [], item, [...path, f.key, index], depth + 1));
      const type = f.type === 'blocks' ? typeByKey(String(item.type)) : null;
      if (type && isObj(item.data)) out.push(...mediaSpots(type.fields, item.data, [...path, f.key, index, 'data'], depth + 1));
    });
  }
  return out;
}

/** Das Bildfeld zu einem angeklickten Bild: am Dateinamen in der Bild-Adresse erkannt, sonst das einzige in der Nähe */
export async function mediaFieldFor(fields: FieldDef[], data: Obj, near: Container, src: string | null): Promise<{ path: Path; field: FieldDef } | null> {
  const local = mediaSpots(near.fields, near.data, near.path);
  const all = near.path.length ? [...local, ...mediaSpots(fields, data, [])] : local;
  let address = src ?? '';
  try {
    address = decodeURIComponent(address);
  } catch {
    /* so lassen */
  }
  for (const spot of all) {
    const media = spot.id ? await getMedia(spot.id) : null;
    if (media && address.includes(`/${media.filename}`)) return spot;
  }
  const direct = near.fields.filter((f) => f.type === 'media');
  if (direct.length === 1) return { path: near.path, field: direct[0]! };
  return all.length === 1 ? all[0]! : null;
}

/** Teil des Elements an einem Weg lesen … */
export function partAt(data: Obj, path: Path): Obj | null {
  let cur: unknown = data;
  for (const seg of path) cur = isObj(cur) || Array.isArray(cur) ? (cur as Record<string | number, unknown>)[seg] : undefined;
  return isObj(cur) ? cur : null;
}
/** … und mit geänderten Werten zurückschreiben (liefert eine neue Fassung der Daten des Elements) */
export function withPart(data: Obj, path: Path, part: Obj): Obj {
  if (path.length === 0) return part;
  const next = JSON.parse(JSON.stringify(data)) as Obj;
  let cur: Record<string | number, unknown> = next;
  for (const seg of path.slice(0, -1)) cur = cur[seg] as Record<string | number, unknown>;
  cur[path[path.length - 1]!] = part;
  return next;
}
