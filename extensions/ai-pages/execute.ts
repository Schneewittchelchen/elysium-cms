import type { ContentTypeDef, ExtensionContext, FieldDef } from '@elysium/server/extension';
import type { Json } from './access';
import type { Capabilities, SitePage, SiteState, Step, TypeField } from './agent';
import { isLinked, toElementData, usableTypes, type FillContext } from './fields';
import { checkSvg, isFormat, renderSvg } from './images';
import type { Change, JournalEntry } from './store';

/**
 * Führt die Aktionen aus, die die KI in einem Schritt vorschlägt – und prüft dabei jede einzelne: Die KI kann nur,
 * was der angemeldete Benutzer selbst dürfte (Rechte, Seitenbereiche), und nichts davon wird von selbst öffentlich.
 * Was fehlschlägt, wird ausgelassen und der KI mit Grund zurückgemeldet; der Rest des Schritts bleibt.
 */

export interface Job {
  userId: number;
  caps: Capabilities;
  /** Seiten, an denen der Benutzer arbeiten darf (wächst um die Seiten, die der Lauf anlegt) */
  allowedIds: Set<number>;
}

const shorten = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);
const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
export const fileName = (alt: string) =>
  `${
    alt
      .toLowerCase()
      .replace(/[äöüß]/g, (c) => ({ ä: 'ae', ö: 'oe', ü: 'ue', ß: 'ss' })[c] ?? c)
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 40) || 'illustration'
  }.webp`;

/** Feld eines neuen Elementtyps aus der Antwort der KI → Felddefinition des CMS (das CMS prüft sie beim Anlegen) */
function toFieldDef(f: TypeField, nested = false): FieldDef {
  const type = f.type === 'list' && !nested ? 'repeater' : f.type;
  return {
    key: f.key,
    label: f.label || f.key,
    type: type as FieldDef['type'],
    ...(f.required ? { required: true } : {}),
    ...(type === 'select' ? { options: [...new Set(f.options)].slice(0, 30).map((o) => ({ value: o.slice(0, 100), label: o.slice(0, 100) })) } : {}),
    ...(type === 'repeater' ? { fields: f.fields.map((sub) => toFieldDef(sub, true)), maxItems: 12 } : {}),
  };
}

/** Gezeichnete Bilder landen gesammelt in diesem Ordner der Medienverwaltung */
export const IMAGE_FOLDER = 'KI-Assistent';

export function createExecutor(ctx: Pick<ExtensionContext, 'content' | 'db' | 'log'>, job: Job) {
  const { caps, userId } = job;
  const typeKeys: string[] = [];
  const done = {
    created: [] as number[],
    updated: new Map<number, { changed: number; added: number; removed: number; moved: boolean; meta: boolean }>(),
    deleted: [] as string[],
    images: [] as number[],
    types: [] as string[],
    records: 0,
    liveTouched: false,
    notes: new Set<string>(),
    /** Fehlgeschlagene Aktionen des letzten Schritts, in dem etwas getan wurde */
    lastProblems: 0,
  };
  /** Alles, was ausgeführt wurde – mit dem, was nötig ist, um es zurückzunehmen */
  const journal: JournalEntry[] = [];
  /** Seiten, die dieser Lauf angelegt hat (nur sie darf er ändern, wenn vorhandene Seiten tabu sind) */
  const createdInRun = new Set<number>();

  /** Grund eines Fehlers so, dass die KI ihn korrigieren kann */
  const why = (err: unknown): string => {
    const e = err as { statusCode?: unknown; message?: unknown; details?: { fields?: Record<string, string> } } | null;
    if (typeof e?.statusCode === 'number' && e.statusCode >= 400 && e.statusCode < 500) {
      const fields = e.details?.fields;
      if (fields && Object.keys(fields).length) return Object.entries(fields).slice(0, 6).map(([k, v]) => `${k}: ${v}`).join('; ');
      return shorten(String(e.message ?? 'ungültig'), 200);
    }
    ctx.log.error({ err }, 'Seiten-Assistent: Aktion fehlgeschlagen');
    return 'interner Fehler';
  };

  function state(): SiteState {
    const types = ctx.content.contentTypes.list();
    const pages: SitePage[] = ctx.content.pages
      .list()
      .filter((p) => job.allowedIds.has(p.id))
      .map((p) => ({ id: p.id, parentId: p.parentId, title: p.title, path: ctx.content.pages.path(p.id) ?? `/${p.slug}`, kind: p.kind, status: p.status, isHome: p.isHome }))
      .sort((a, b) => a.path.localeCompare(b.path));
    return {
      pages,
      elementTypes: usableTypes(types, 'element'),
      recordTypes: caps.records ? usableTypes(types, 'record') : [],
      // Namen und Beschreibungen vorhandener Bilder nur für die, die die Medien sehen dürfen
      images: caps.mediaView ? ctx.content.media.list({ kind: 'image', limit: 40 }).map((m) => ({ id: m.id, name: m.originalName, alt: m.alt })) : [],
    };
  }

  async function execute(step: Step, st: SiteState, assertRights: () => void = () => {}): Promise<{ lines: string[]; problems: number }> {
    const lines: string[] = [];
    let problems = 0;
    const fail = (line: string) => {
      lines.push(line);
      problems++;
    };

    // 1. Bilder: SVG prüfen, in eine gewöhnliche Bilddatei umrechnen, in die Medienverwaltung legen
    const newImageIds: (number | undefined)[] = [];
    for (const [i, img] of step.createImages.entries()) {
      newImageIds.push(undefined);
      const reason = !caps.images ? 'du darfst keine Bilder anlegen' : !isFormat(img.format) ? 'unbekanntes Format' : checkSvg(img.svg);
      if (reason || !isFormat(img.format)) {
        fail(`Bild ${i + 1} nicht angelegt: ${reason}`);
        continue;
      }
      try {
        const file = ctx.content.media.upload(await renderSvg(img.svg, img.format), fileName(img.alt), { alt: img.alt, userId, folder: IMAGE_FOLDER });
        newImageIds[i] = file.id;
        done.images.push(file.id);
        journal.push({ t: 'image.create', id: file.id });
        lines.push(`Bild ${i + 1} angelegt: medien:${file.id}`);
      } catch (err) {
        ctx.log.warn({ err }, 'Seiten-Assistent: Bild ließ sich nicht umrechnen');
        fail(`Bild ${i + 1} nicht angelegt: das SVG ließ sich nicht darstellen (fehlerhaft oder zu aufwendig)`);
      }
    }

    // Bilder umrechnen dauert – gelten die Rechte noch?
    assertRights();

    // 2. Neue Elementtypen (bleiben bestehen und sind im Backend unter „Inhaltstypen“ bearbeitbar)
    for (const t of step.createTypes) {
      if (!caps.types) {
        fail(`Elementtyp „${t.key}“ nicht angelegt: du darfst keine Inhaltstypen anlegen`);
        continue;
      }
      try {
        const type = ctx.content.contentTypes.create({ key: t.key, name: t.name, description: t.description, fields: t.fields.map((f) => toFieldDef(f)) });
        done.types.push(type.name);
        typeKeys.push(type.key);
        journal.push({ t: 'type.create', key: type.key });
        lines.push(`Elementtyp „${type.key}“ angelegt (ab dem nächsten Schritt benutzbar)`);
      } catch (err) {
        fail(`Elementtyp „${t.key}“ nicht angelegt: ${why(err)}`);
      }
    }

    // 3. Seiten, Elemente, Datensätze – in einer Transaktion, damit ein Schritt nicht halb stehen bleibt
    const usable = new Map(st.elementTypes.map((t) => [t.key, t]));
    const recordTypes = new Map(st.recordTypes.map((t) => [t.key, t]));
    const known = new Map(st.pages.map((p) => [p.id, p]));

    const entries: JournalEntry[] = [];
    ctx.db.transaction(() => {
      /** Führt einen Teilschritt aus; schlägt er fehl, wird nur er ausgelassen */
      const attempt = (label: string, fn: () => void): boolean => {
        try {
          fn();
          return true;
        } catch (err) {
          fail(`${label}: ${why(err)}`);
          return false;
        }
      };
      const element = (label: string, type: ContentTypeDef | undefined, key: string, fn: (type: ContentTypeDef) => void) =>
        type ? attempt(label, () => fn(type)) : (fail(`${label}: Typ „${key}“ gibt es nicht`), false);

      // Neue Seiten: erst alle anlegen, damit Links untereinander ein Ziel haben
      const newPageIds: (number | undefined)[] = [];
      for (const p of step.createPages) {
        let parentId: number | null | undefined;
        const ref = /^(seite|neu):\s*(\d+)$/i.exec(p.parent);
        if (!caps.createPages) parentId = undefined;
        else if (!p.parent) parentId = caps.rootAllowed ? null : undefined;
        else if (ref?.[1]!.toLowerCase() === 'neu') parentId = newPageIds[Number(ref[2]) - 1];
        else if (ref) parentId = known.get(Number(ref[2]))?.kind === 'link' ? undefined : known.get(Number(ref[2]))?.id;
        newPageIds.push(undefined);
        if (parentId === undefined) {
          done.notes.add(`„${shorten(p.title, 60)}“ wurde nicht angelegt (dort darfst du keine Seiten anlegen).`);
          fail(`Seite „${shorten(p.title, 60)}“ nicht angelegt: an dieser Stelle nicht erlaubt`);
          continue;
        }
        const at = parentId;
        attempt(`Seite „${shorten(p.title, 60)}“ nicht angelegt`, () => {
          const page = ctx.content.pages.create({ title: p.title, parentId: at, meta: { seoTitle: p.seoTitle, seoDescription: p.seoDescription } }, { userId });
          newPageIds[newPageIds.length - 1] = page.id;
          job.allowedIds.add(page.id);
          createdInRun.add(page.id);
          done.created.push(page.id);
          entries.push({ t: 'page.create', id: page.id });
        });
      }
      const fill: FillContext = {
        newPageIds,
        pageExists: (id) => !!ctx.content.pages.get(id),
        newImageIds,
        imageExists: (id) => !!ctx.content.media.get(id)?.mime.startsWith('image/'),
      };

      step.createPages.forEach((p, i) => {
        const pageId = newPageIds[i];
        if (!pageId) return;
        let made = 0;
        p.elements.forEach((el, n) => {
          if (element(`Seite „${shorten(p.title, 40)}“, Element ${n + 1} (${el.type}) ausgelassen`, usable.get(el.type), el.type, (type) => void entries.push({ t: 'element.create', id: ctx.content.elements.create(pageId, type.key, toElementData(type, el.data, fill), { userId }).id }))) made++;
        });
        lines.push(`Seite angelegt: seite:${pageId} ${ctx.content.pages.path(pageId) ?? ''} „${shorten(p.title, 60)}“ (${count(made, 'Element', 'Elemente')})`);
      });

      // Vorhandene Seiten überarbeiten
      for (const u of step.updatePages) {
        const page = known.get(u.pageId) ?? (job.allowedIds.has(u.pageId) ? st.pages.find((p) => p.id === u.pageId) : undefined);
        const fresh = job.allowedIds.has(u.pageId) ? ctx.content.pages.get(u.pageId) : null;
        if (!fresh || fresh.kind !== 'page') {
          fail(`Seite ${u.pageId} nicht geändert: gibt es nicht oder hat keine Inhalte`);
          continue;
        }
        // Beim Übernehmen einer Website bleibt alles Vorhandene, wie es ist – auch wenn die gelesenen Seiten etwas anderes „verlangen“
        if (!caps.updateExisting && !createdInRun.has(fresh.id)) {
          fail(`Seite ${u.pageId} nicht geändert: in diesem Auftrag bleiben vorhandene Seiten unverändert`);
          continue;
        }
        const label = `Seite ${u.pageId}`;
        const before = new Map(ctx.content.elements.forPage(fresh.id).map((el) => [el.id, el]));
        const tally = done.updated.get(fresh.id) ?? { changed: 0, added: 0, removed: 0, moved: false, meta: false };
        const start = JSON.stringify(tally);

        for (const id of u.remove) {
          if (!before.has(id)) fail(`${label}: Element ${id} gehört nicht zu dieser Seite`);
          else if (
            attempt(`${label}: Element ${id} nicht gelöscht`, () => {
              const snapshot = ctx.content.elements.snapshot(id);
              ctx.content.elements.delete(id, { userId });
              entries.push({ t: 'element.delete', snapshot });
            })
          ) {
            before.delete(id);
            tally.removed++;
          }
        }
        for (const r of u.rewrite) {
          const el = before.get(r.id);
          if (!el) fail(`${label}: Element ${r.id} gehört nicht zu dieser Seite`);
          else if (r.type !== el.type) fail(`${label}: Element ${r.id} ist vom Typ „${el.type}“ – der Typ lässt sich nicht ändern`);
          else if (isLinked(el)) fail(`${label}: Element ${r.id} ist ein globaler Block – sein Inhalt wird am Block gepflegt, nicht hier`);
          else if (element(`${label}: Element ${r.id} (${el.type}) nicht geändert`, usable.get(el.type), el.type, (type) => {
            ctx.content.elements.update(el.id, toElementData(type, r.data, fill, el.data as Json), { userId });
            entries.push({ t: 'element.update', id: el.id, data: el.data as Json });
          })) tally.changed++;
        }
        // Mehrere Elemente hinter derselben Stelle behalten ihre Reihenfolge
        const lastAt = new Map<number, number>();
        for (const a of u.add) {
          const order = ctx.content.elements.forPage(fresh.id).map((el) => el.id);
          const anchor = lastAt.get(a.after) ?? a.after;
          const index = anchor === 0 ? 0 : order.includes(anchor) ? order.indexOf(anchor) + 1 : order.length;
          if (
            element(`${label}: neues Element (${a.type}) ausgelassen`, usable.get(a.type), a.type, (type) => {
              const el = ctx.content.elements.create(fresh.id, type.key, toElementData(type, a.data, fill), { userId, index });
              lastAt.set(a.after, el.id);
              entries.push({ t: 'element.create', id: el.id });
            })
          ) tally.added++;
        }
        if (u.order.length) {
          const current = ctx.content.elements.forPage(fresh.id).map((el) => el.id);
          // Genannte Elemente in der gewünschten Folge, nicht genannte dahinter in ihrer bisherigen
          const wanted = [...u.order.filter((id) => current.includes(id)), ...current.filter((id) => !u.order.includes(id))];
          if (wanted.join() !== current.join() && attempt(`${label}: Reihenfolge nicht geändert`, () => {
            wanted.forEach((id, i) => ctx.content.elements.move(id, i, { userId }));
            entries.push({ t: 'order', pageId: fresh.id, ids: current });
          })) tally.moved = true;
        }
        // Titel und SEO-Angaben sind nicht versioniert und wären bei veröffentlichten Seiten sofort öffentlich
        if (u.title || u.seoTitle || u.seoDescription) {
          if (fresh.status === 'published') {
            done.notes.add(`Titel und SEO-Angaben von „${shorten(fresh.title, 60)}“ bleiben unverändert (die Seite ist veröffentlicht – sie wären sofort öffentlich).`);
            fail(`${label}: Titel/SEO nicht geändert – die Seite ist veröffentlicht`);
          } else if (attempt(`${label}: Titel/SEO nicht geändert`, () => {
            ctx.content.pages.update(fresh.id, { title: u.title, meta: { seoTitle: u.seoTitle, seoDescription: u.seoDescription } }, { userId });
            const meta = fresh.meta as { seoTitle?: string; seoDescription?: string };
            entries.push({ t: 'page.update', id: fresh.id, title: fresh.title, seoTitle: meta.seoTitle ?? null, seoDescription: meta.seoDescription ?? null });
          })) tally.meta = true;
        }

        if (JSON.stringify(tally) !== start) {
          done.updated.set(fresh.id, tally);
          if (fresh.status === 'published' && (tally.changed || tally.added || tally.removed || tally.moved)) done.liveTouched = true;
          lines.push(`${label} ${page?.path ?? ''} geändert`);
        }
      }

      // Datensätze
      step.createRecords.forEach((r, n) => {
        if (!caps.records) return fail(`Datensatz ${n + 1} nicht angelegt: du darfst keine Datensätze anlegen`);
        if (element(`Datensatz ${n + 1} (${r.type}) nicht angelegt`, recordTypes.get(r.type), r.type, (type) => void entries.push({ t: 'record.create', id: ctx.content.records.create(type.key, toElementData(type, r.data, fill), { userId }).id }))) {
          done.records++;
          lines.push(`Datensatz angelegt (${r.type})`);
        }
      });

      // Seiten löschen: nur, was nicht öffentlich ist – sonst verschwände etwas von der Website
      for (const id of step.deletePages) {
        const page = job.allowedIds.has(id) ? ctx.content.pages.get(id) : null;
        const all = ctx.content.pages.list();
        const subtree = new Set([id]);
        for (let grew = true; grew; ) {
          grew = false;
          for (const p of all) if (p.parentId !== null && subtree.has(p.parentId) && !subtree.has(p.id)) grew = !!subtree.add(p.id);
        }
        const parentAllowed = page ? (page.parentId === null ? caps.rootAllowed : job.allowedIds.has(page.parentId)) : false;
        const reason = !caps.deletePages
          ? 'du darfst keine Seiten löschen'
          : !page
            ? 'gibt es nicht'
            : page.isHome
              ? 'die Startseite bleibt'
              : !parentAllowed
                ? 'das ist der Einstiegspunkt deines Bereichs'
                : all.some((p) => subtree.has(p.id) && p.status === 'published')
                  ? 'sie oder eine Unterseite ist veröffentlicht'
                  : null;
        if (reason || !page) {
          fail(`Seite ${id} nicht gelöscht: ${reason}`);
          continue;
        }
        if (attempt(`Seite ${id} nicht gelöscht`, () => void entries.push({ t: 'page.delete', trashId: ctx.content.pages.delete(id, { userId }).trashId, title: page.title }))) {
          for (const gone of subtree) {
            job.allowedIds.delete(gone);
            done.updated.delete(gone);
          }
          done.created = done.created.filter((c) => !subtree.has(c));
          done.deleted.push(`„${shorten(page.title, 60)}“${subtree.size > 1 ? ` (mit ${count(subtree.size - 1, 'Unterseite', 'Unterseiten')})` : ''}`);
          lines.push(`Seite ${id} „${shorten(page.title, 60)}“ gelöscht`);
        }
      }
    })();
    journal.push(...entries);

    if (lines.length) done.lastProblems = problems;
    return { lines, problems };
  }

  /** Was der Lauf insgesamt getan hat – für die Meldung an die Redaktion */
  function report(): { changed: boolean; text: string } {
    const path = (id: number) => ctx.content.pages.path(id) ?? `Seite ${id}`;
    const updated = [...done.updated]
      .filter(([id]) => !done.created.includes(id))
      .map(([id, t]) => {
        const parts = [t.changed ? count(t.changed, 'Element geändert', 'Elemente geändert') : '', t.added ? `${t.added} neu` : '', t.removed ? `${t.removed} gelöscht` : '', t.moved ? 'umsortiert' : '', t.meta ? 'Titel/SEO' : ''].filter(Boolean);
        return `${path(id)} (${parts.join(', ')})`;
      });
    const parts = [
      done.created.length ? `Neu als Entwurf: ${done.created.map(path).join(', ')}.` : '',
      updated.length ? `Überarbeitet: ${updated.join(', ')}.` : '',
      done.deleted.length ? `Gelöscht: ${done.deleted.join(', ')}.` : '',
      done.images.length ? `${count(done.images.length, 'Bild', 'Bilder')} in der Medienverwaltung angelegt.` : '',
      done.types.length ? `Neue Elementtypen: ${done.types.join(', ')}.` : '',
      done.records ? `${count(done.records, 'Datensatz', 'Datensätze')} als Entwurf angelegt.` : '',
      done.liveTouched ? 'Änderungen an veröffentlichten Seiten gehen erst mit „Veröffentlichen“ live – dort lassen sie sich auch verwerfen.' : '',
      done.lastProblems ? `${count(done.lastProblems, 'Aktion ließ', 'Aktionen ließen')} sich nicht ausführen.` : '',
      ...done.notes,
    ].filter(Boolean);
    const changed = done.created.length + updated.length + done.deleted.length + done.images.length + done.types.length + done.records > 0;
    return { changed, text: parts.join(' ') };
  }

  /** Dasselbe als Liste mit Sprungzielen – für die Übersicht im Backend */
  function changes(): Change[] {
    const title = (id: number) => ctx.content.pages.get(id)?.title ?? `Seite ${id}`;
    const path = (id: number) => ctx.content.pages.path(id) ?? '';
    return [
      ...done.created.map((id) => ({ label: title(id), note: `neu als Entwurf · ${path(id)}`, to: `/pages/${id}` })),
      ...[...done.updated]
        .filter(([id]) => !done.created.includes(id))
        .map(([id, t]) => ({
          label: title(id),
          note: [t.changed ? count(t.changed, 'Element geändert', 'Elemente geändert') : '', t.added ? `${t.added} neu` : '', t.removed ? `${t.removed} gelöscht` : '', t.moved ? 'umsortiert' : '', t.meta ? 'Titel/SEO' : ''].filter(Boolean).join(', '),
          to: `/pages/${id}`,
        })),
      ...done.deleted.map((d) => ({ label: d, note: 'gelöscht – liegt im Papierkorb', to: '/trash' })),
      ...(done.images.length ? [{ label: count(done.images.length, 'Bild', 'Bilder'), note: 'neu in der Medienverwaltung', to: '/media' }] : []),
      ...done.types.map((name, i) => ({ label: name, note: 'neuer Elementtyp', to: `/content-types/${typeKeys[i]}` })),
      ...(done.records ? [{ label: count(done.records, 'Datensatz', 'Datensätze'), note: 'neu als Entwurf', to: '/records' }] : []),
    ];
  }

  return { state, execute, report, changes, journal, loadElements: (pageId: number) => ctx.content.elements.forPage(pageId) as { id: number; type: string; data: Json }[] };
}
