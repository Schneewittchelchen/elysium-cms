import { DatabaseUnavailable } from '../db/mysql/bridge';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../core/context';
import { authOf, guard } from '../auth/guard';
import { loadAuthUser, type AuthUser } from '../auth/session';
import { grants } from '../auth/permissions';
import { badRequest, conflict, forbidden } from '../lib/errors';
import { normalizeData } from '../content/fields';
import { MAX_RELEASE_ITEMS, type ReleaseRecord } from '../content/releases';
import { parseId } from './helpers';

const CHECK_MS = 20_000;

/** Veröffentlichungen: mehrere Seiten und Datensätze gemeinsam veröffentlichen – sofort oder zum Termin */
export async function releaseRoutes(app: FastifyInstance, ctx: AppContext) {
  const { releases, pages, records, contentTypes } = ctx;

  /** Was in der Veröffentlichung steckt – mit dem heutigen Zustand jedes Eintrags. Fremde Seitenbereiche bleiben anonym. */
  const describe = (release: ReleaseRecord, mounts: number[] | null) => {
    const paths = pages.paths();
    const items = release.items.map((it) => {
      if (it.kind === 'page') {
        const page = pages.get(it.id);
        if (!page) return { kind: it.kind, id: it.id, missing: true as const, title: 'Gelöschte Seite' };
        if (!pages.isWithin(page.id, mounts)) return { kind: it.kind, id: it.id, hidden: true as const, title: 'Seite außerhalb deines Bereichs' };
        // Was passiert beim Veröffentlichen? Entwurf geht online, geänderte Live-Seite wird aktualisiert, sonst nichts
        const change = page.status === 'draft' ? 'new' : page.contentChanged ? 'changed' : 'none';
        return { kind: it.kind, id: it.id, title: page.title, path: paths.get(page.id) ?? '', change, pageKind: page.kind };
      }
      const rec = records.get(it.id);
      if (!rec) return { kind: it.kind, id: it.id, missing: true as const, title: 'Gelöschter Datensatz' };
      const change = rec.status === 'draft' ? 'new' : rec.contentChanged ? 'changed' : 'none';
      return { kind: it.kind, id: it.id, title: rec.title, type: rec.type, typeName: contentTypes.get(rec.type)?.name ?? rec.type, change };
    });
    return { ...release, items };
  };

  /**
   * Veröffentlicht alles, was in der Veröffentlichung steckt – ganz oder gar nicht. Erst wird alles geprüft (Rechte, Bereiche,
   * Pflichtfelder, Einsprüche von Extensions), dann in einem Zug geschrieben.
   */
  async function publish(release: ReleaseRecord, user: AuthUser, req: FastifyRequest | null) {
    if (release.status !== 'open') throw conflict('Diese Veröffentlichung ist bereits online.');
    const can = (p: string) => grants(user.permissions, p);
    const pageItems = release.items.filter((i) => i.kind === 'page').flatMap((i) => pages.get(i.id) ?? []);
    const recordItems = release.items.filter((i) => i.kind === 'record').flatMap((i) => records.get(i.id) ?? []);
    if (pageItems.length + recordItems.length === 0) throw badRequest('Diese Veröffentlichung ist leer – füge zuerst Seiten oder Datensätze hinzu.');
    if (pageItems.length && !can('pages.publish')) throw forbidden('Zum Veröffentlichen der Seiten fehlt das Recht.');
    if (recordItems.length && !can('records.publish')) throw forbidden('Diese Veröffentlichung enthält Datensätze – dafür fehlt das Recht, Datensätze zu veröffentlichen.');
    for (const page of pageItems) {
      if (!pages.isWithin(page.id, user.pageMounts)) throw forbidden('Diese Veröffentlichung enthält Seiten außerhalb deines Bereichs.');
      if (page.kind !== 'page') throw badRequest(`„${page.title}“ ist keine Seite mit Inhalten (Ordner oder Link) – bitte aus der Veröffentlichung nehmen.`);
    }
    const recordData = recordItems.map((rec) => {
      const type = contentTypes.get(rec.type);
      if (!type) throw badRequest(`Den Inhaltstyp von „${rec.title}“ gibt es nicht mehr.`);
      try {
        return { rec, type, data: normalizeData(type.fields, rec.data, ctx.values) };
      } catch (err) {
        throw badRequest(`${type.name} „${rec.title}“ ist unvollständig: ${err instanceof Error ? err.message : 'Pflichtfelder fehlen'}`);
      }
    });
    for (const page of pageItems) await ctx.extensions.runBefore('page:beforePublish', { page, userId: user.id });

    const note = `Veröffentlichung „${release.name}“`.slice(0, 200);
    ctx.db.transaction(() => {
      for (const page of pageItems) {
        ctx.versions.publish(page.id, user.id, note);
        if (page.status !== 'published') pages.update(page.id, { status: 'published' }, user.id);
      }
      for (const { rec, data } of recordData) records.publish(rec.id, user.id, data);
      releases.markPublished(release.id, user.id);
    })();

    ctx.audit(req, 'release.publish', 'release', release.id, `Veröffentlichung „${release.name}“ online gestellt (${pageItems.length} Seite(n), ${recordItems.length} Datensatz/Datensätze)${req ? '' : ` – geplant von ${user.name}`}`);
    for (const before of pageItems) {
      const page = pages.get(before.id)!;
      void ctx.extensions.emit('page:afterPublish', { page, path: pages.pathOf(page.id), userId: user.id });
    }
    return releases.require(release.id);
  }

  // ---------------------------------------------------------------- Termine
  let running = false;
  async function runDue() {
    if (running) return;
    running = true;
    try {
      for (const release of releases.due(new Date().toISOString())) {
        // Es gilt, was die Person, die geplant hat, *jetzt* darf – ein inzwischen gesperrtes Konto veröffentlicht nichts mehr
        const user = release.scheduledBy ? loadAuthUser(ctx.db, release.scheduledBy.id) : null;
        try {
          if (!user) throw new Error('Das Konto, das den Termin gesetzt hat, gibt es nicht mehr oder es ist deaktiviert.');
          await publish(release, user, null);
        } catch (err) {
          // Datenbank gerade weg: Der Termin bleibt stehen und wird gleich noch einmal versucht
          if (err instanceof DatabaseUnavailable) throw err;
          const message = err instanceof Error ? err.message : 'Unbekannter Fehler';
          releases.markFailed(release.id, message);
          ctx.audit(null, 'release.failed', 'release', release.id, `Geplante Veröffentlichung „${release.name}“ nicht online gegangen: ${message}`);
        }
      }
    } finally {
      running = false;
    }
  }
  // Im Probelauf eines Updates geht nichts von selbst online (Kopie der Datenbank, keine Seiteneffekte)
  if (!ctx.config.trial) {
    const timer = setInterval(() => void runDue().catch((err) => ctx.log.error(err)), CHECK_MS);
    timer.unref();
    app.addHook('onClose', async () => clearInterval(timer));
  }

  // ---------------------------------------------------------------- Routen
  const mountsOf = (req: FastifyRequest) => authOf(req).user.pageMounts;
  const open = (id: number) => {
    const release = releases.require(id);
    if (release.status !== 'open') throw conflict('Eine abgeschlossene Veröffentlichung lässt sich nicht mehr ändern.');
    return release;
  };
  const itemSchema = z.object({ kind: z.enum(['page', 'record']), id: z.number().int().positive() });
  /**
   * Umbenennen, Einträge herausnehmen, löschen: die Person, die die Veröffentlichung angelegt hat, wer veröffentlichen darf
   * oder wer auf alle Seiten zugreift – sonst könnte jemand mit Bereich unbemerkt die Planung anderer ausdünnen.
   */
  const assertManage = (req: FastifyRequest, release: ReleaseRecord) => {
    const auth = authOf(req);
    if (release.createdBy?.id === auth.user.id || auth.can('pages.publish') || auth.user.pageMounts === null) return;
    throw forbidden('Diese Veröffentlichung hat jemand anderes angelegt – ändern kann sie nur diese Person oder wer veröffentlichen darf.');
  };
  /** Seiten außerhalb des eigenen Bereichs nimmt niemand mit Bereich aus einer Veröffentlichung (auch nicht durch Löschen) */
  const foreignPages = (req: FastifyRequest, release: ReleaseRecord) =>
    release.items.some((i) => i.kind === 'page' && pages.exists(i.id) && !pages.isWithin(i.id, mountsOf(req)));

  app.get('/api/admin/releases', { preHandler: guard('pages.view') }, async (req) => releases.list().map((r) => describe(r, mountsOf(req))));

  app.get('/api/admin/releases/:id', { preHandler: guard('pages.view') }, async (req) => describe(releases.require(parseId(req)), mountsOf(req)));

  /** In welchen offenen Veröffentlichungen steckt diese Seite / dieser Datensatz? */
  app.get('/api/admin/releases/for/:kind/:id', { preHandler: guard('pages.view') }, async (req) => {
    const { kind, id } = z.object({ kind: z.enum(['page', 'record']), id: z.coerce.number().int().positive() }).parse(req.params);
    // Für Seiten außerhalb des eigenen Bereichs gibt es keine Auskunft – auch nicht, in welcher Veröffentlichung sie stecken
    if (kind === 'page' && !pages.isWithin(id, mountsOf(req))) return [];
    return releases.openFor(kind, id);
  });

  app.post('/api/admin/releases', { preHandler: guard('pages.edit') }, async (req) => {
    const input = z.object({ name: z.string().trim().min(1, 'Name fehlt').max(120), note: z.string().trim().max(500).default('') }).parse(req.body);
    const release = releases.create(input.name, input.note, authOf(req).user.id);
    ctx.audit(req, 'release.create', 'release', release.id, `Veröffentlichung „${release.name}“ angelegt`);
    return describe(release, mountsOf(req));
  });

  app.patch('/api/admin/releases/:id', { preHandler: guard('pages.edit') }, async (req) => {
    const id = parseId(req);
    const release = open(id);
    assertManage(req, release);
    // Wie beim Löschen: Was auch Seiten anderer Bereiche enthält, ändert nur, wer dort arbeiten darf
    if (foreignPages(req, release)) throw forbidden('Diese Veröffentlichung enthält Seiten außerhalb deines Bereichs – ändern kann sie nur, wer auf alle Seiten zugreifen darf.');
    const input = z.object({ name: z.string().trim().min(1, 'Name fehlt').max(120).optional(), note: z.string().trim().max(500).optional() }).parse(req.body);
    return describe(releases.update(id, input), mountsOf(req));
  });

  app.delete('/api/admin/releases/:id', { preHandler: guard('pages.edit') }, async (req) => {
    const release = releases.require(parseId(req));
    // Ein Termin ist eine angekündigte Veröffentlichung – ihn absagen darf nur, wer auch veröffentlichen darf
    if (release.status === 'open' && release.publishAt && !authOf(req).can('pages.publish')) throw forbidden('Eine geplante Veröffentlichung löscht nur, wer veröffentlichen darf.');
    if (release.status === 'open') {
      assertManage(req, release);
      if (foreignPages(req, release)) throw forbidden('Diese Veröffentlichung enthält Seiten außerhalb deines Bereichs – löschen kann sie nur, wer auf alle Seiten zugreifen darf.');
      if (release.publishAt && release.items.some((i) => i.kind === 'record') && !authOf(req).can('records.publish')) throw forbidden('Diese Veröffentlichung enthält Datensätze – dafür fehlt das Recht, Datensätze zu veröffentlichen.');
    }
    releases.delete(release.id);
    ctx.audit(req, 'release.delete', 'release', release.id, `Veröffentlichung „${release.name}“ gelöscht – an den Inhalten ändert das nichts`);
    return { ok: true };
  });

  app.post('/api/admin/releases/:id/items', { preHandler: guard('pages.edit') }, async (req) => {
    const release = open(parseId(req));
    const item = itemSchema.parse(req.body);
    // Eine geplante Veröffentlichung erweitern heißt: mehr wird zum Termin veröffentlicht
    if (release.publishAt && !authOf(req).can('pages.publish')) throw forbidden('Eine geplante Veröffentlichung ändert nur, wer veröffentlichen darf.');
    if (item.kind === 'page') {
      const page = pages.require(item.id);
      if (!pages.isWithin(page.id, mountsOf(req))) throw forbidden('Diese Seite liegt außerhalb deines Bereichs.');
      if (page.kind !== 'page') throw badRequest('Nur Seiten mit Inhalten lassen sich veröffentlichen (keine Ordner oder Links).');
    } else {
      if (!authOf(req).can('records.edit')) throw forbidden('Zum Hinzufügen von Datensätzen fehlt das Recht.');
      // Zum Termin geht der Datensatz mit den Rechten der planenden Person online – also nur, wer ihn selbst veröffentlichen dürfte
      if (release.publishAt && !authOf(req).can('records.publish')) throw forbidden('Einen Datensatz nimmt nur in eine geplante Veröffentlichung auf, wer Datensätze veröffentlichen darf.');
      records.require(item.id);
    }
    if (release.items.length >= MAX_RELEASE_ITEMS) throw conflict(`Eine Veröffentlichung kann höchstens ${MAX_RELEASE_ITEMS} Einträge haben.`);
    releases.addItem(release.id, item.kind, item.id, authOf(req).user.id);
    return describe(releases.require(release.id), mountsOf(req));
  });

  app.post('/api/admin/releases/:id/items/remove', { preHandler: guard('pages.edit') }, async (req) => {
    const release = open(parseId(req));
    const item = itemSchema.parse(req.body);
    if (release.publishAt && !authOf(req).can('pages.publish')) throw forbidden('Eine geplante Veröffentlichung ändert nur, wer veröffentlichen darf.');
    assertManage(req, release);
    if (item.kind === 'page' && pages.exists(item.id) && !pages.isWithin(item.id, mountsOf(req))) throw forbidden('Diese Seite liegt außerhalb deines Bereichs.');
    if (release.publishAt && item.kind === 'record' && !authOf(req).can('records.publish')) throw forbidden('Einen Datensatz nimmt nur aus einer geplanten Veröffentlichung, wer Datensätze veröffentlichen darf.');
    releases.removeItem(release.id, item.kind, item.id);
    return describe(releases.require(release.id), mountsOf(req));
  });

  app.post('/api/admin/releases/:id/publish', { preHandler: guard('pages.view') }, async (req) => {
    const release = await publish(releases.require(parseId(req)), authOf(req).user, req);
    return describe(release, mountsOf(req));
  });

  /** Termin setzen (`publishAt`) oder entfernen (`null`). Geprüft wird wie beim Veröffentlichen – nur eben vorab. */
  app.post('/api/admin/releases/:id/schedule', { preHandler: guard('pages.publish') }, async (req) => {
    const release = open(parseId(req));
    const { publishAt } = z.object({ publishAt: z.union([z.null(), z.iso.datetime({ offset: true, error: 'Ungültiger Zeitpunkt' })]) }).parse(req.body);
    const user = authOf(req).user;
    // Einen Termin absagen oder verschieben: nur, wer alles darin auch selbst veröffentlichen dürfte
    if (publishAt || release.publishAt) {
      if (release.items.some((i) => i.kind === 'record') && !authOf(req).can('records.publish')) throw forbidden('Diese Veröffentlichung enthält Datensätze – dafür fehlt das Recht, Datensätze zu veröffentlichen.');
      if (foreignPages(req, release)) throw forbidden('Diese Veröffentlichung enthält Seiten außerhalb deines Bereichs.');
    }
    if (publishAt) {
      if (Date.parse(publishAt) <= Date.now()) throw badRequest('Der Termin liegt in der Vergangenheit – veröffentliche stattdessen jetzt.');
      if (release.items.length === 0) throw badRequest('Diese Veröffentlichung ist leer – füge zuerst Seiten oder Datensätze hinzu.');
    }
    const updated = releases.schedule(release.id, publishAt ? new Date(publishAt).toISOString() : null, user.id);
    ctx.audit(req, 'release.schedule', 'release', release.id, publishAt ? `Veröffentlichung „${release.name}“ geplant für ${updated.publishAt}` : `Termin von Veröffentlichung „${release.name}“ entfernt`);
    return describe(updated, mountsOf(req));
  });

  // Nach einem Neustart sofort nachholen, was inzwischen fällig wurde (und für Tests direkt auslösbar)
  ctx.jobs.set('releases', runDue);
  void runDue().catch((err) => ctx.log.error(err));
}
