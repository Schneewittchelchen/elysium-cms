import { randomUUID } from 'node:crypto';
import { GenerateError, type ModelRequest } from './access';
import { runAgent, type Capabilities } from './agent';
import { createExecutor } from './execute';
import { createStore, type Run, type RunStatus } from './store';
import { undoRun } from './undo';
import type { ExtensionContext } from '@elysium/server/extension';

/** Aufträge: ausführen, bestätigen lassen, im Verlauf festhalten und zurücknehmen – samt der Frage, wer was darf */

export const shorten = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);
export const STATUS: Record<RunStatus, string> = {
  running: 'läuft',
  waiting: 'wartet auf Bestätigung',
  done: 'ausgeführt',
  nothing: 'nichts geändert',
  failed: 'fehlgeschlagen',
  cancelled: 'verworfen',
  undone: 'zurückgenommen',
};
/** So lange wartet ein Auftrag auf die Bestätigung, bevor er verfällt */
// Ein Auftrag, der auf die Bestätigung wartet, hält alle anderen auf – deshalb nicht zu lange
const CONFIRM_TIMEOUT_MS = 10 * 60_000;
export const time = (iso: string) => new Date(iso).toLocaleString('de-DE', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
export const undoable = (run: Run) => (run.status === 'done' || run.status === 'failed') && run.journal.length > 0;

/** Der Teil des Benutzers, den die Prüfungen hier brauchen */
export type RunUser = { id: number; can(p: string): boolean; pageAllowed(pageId: number | null): boolean };

export const RIGHTS_CHANGED = 'Angehalten: Deine Rechte haben sich geändert, seit der Auftrag begonnen hat.';

export type Runs = ReturnType<typeof createRuns>;

export function createRuns(ctx: ExtensionContext, model: () => string) {
  const store = createStore(ctx.db);
  /** Der Auftrag, der gerade auf „Ausführen“ wartet (nur im Arbeitsspeicher – ein Neustart beendet ihn) */
  let pending: { id: string; runId: number; plan: string[]; answer: (ok: boolean) => void } | null = null;

  /** Hat die Person noch alles, womit der Auftrag begonnen hat? Sonst hält er an, statt mit alten Rechten weiterzuarbeiten. */
  function assertRights(user: RunUser, caps: Capabilities, pageIds: Iterable<number>) {
    const needed: [boolean, string][] = [
      [true, 'pages.edit'],
      [true, 'ext.ai-pages.generate'],
      [caps.createPages, 'pages.create'],
      [caps.deletePages, 'pages.delete'],
      [caps.images, 'media.manage'],
      [caps.types, 'contentTypes.manage'],
      [caps.records, 'records.edit'],
      [caps.mediaView, 'media.view'],
    ];
    const lost = needed.some(([used, permission]) => used && !user.can(permission)) || (caps.rootAllowed && !user.pageAllowed(null)) || [...pageIds].some((id) => !user.pageAllowed(id) && ctx.content.pages.get(id));
    if (lost) throw new GenerateError(RIGHTS_CHANGED);
  }

  async function produce(run: Run, job: { user: RunUser; userId: number; caps: Capabilities; allowedIds: Set<number>; request: ModelRequest; confirm: boolean; prompt?: string; material?: string; note?: string }) {
    const executor = createExecutor(ctx, job);
    /** Hält fest, was bisher geschehen ist – auch wenn der Auftrag später scheitert, bleibt er so zurücknehmbar */
    const keep = (status: RunStatus, result: string) => {
      run.status = status;
      // Beim Website-Import gehört dazu, was gelesen wurde
      run.result = shorten(result && job.note ? `${job.note} ${result}` : result, 1800);
      run.changes = executor.changes();
      run.journal = executor.journal;
      store.save(run);
    };
    try {
      const outcome = await runAgent(
        {
          // Beim Website-Import ist der Auftrag an die KI viel länger als das, was im Verlauf steht
          prompt: job.prompt ?? run.prompt,
          material: job.material,
          model: model(),
          caps: job.caps,
          state: executor.state,
          loadElements: executor.loadElements,
          execute: (step, state) => {
            const check = () => assertRights(job.user, job.caps, job.allowedIds);
            check();
            return executor.execute(step, state, check);
          },
          confirm: job.confirm
            ? (plan) =>
                new Promise<boolean>((resolve) => {
                  const timer = setTimeout(() => answer(false), CONFIRM_TIMEOUT_MS);
                  timer.unref();
                  const answer = (ok: boolean) => {
                    clearTimeout(timer);
                    if (pending?.runId === run.id) pending = null;
                    keep('running', '');
                    resolve(ok);
                  };
                  pending = { id: randomUUID(), runId: run.id, plan, answer };
                  keep('waiting', '');
                })
            : undefined,
        },
        job.request,
      );
      const report = executor.report();
      if (outcome.cancelled) {
        return keep(report.changed ? 'done' : 'cancelled', report.changed ? `Nach dem ersten Teil verworfen. ${report.text}` : 'Verworfen – es wurde nichts geändert.');
      }
      keep(
        report.changed ? 'done' : 'nothing',
        [outcome.summary || (report.changed ? '' : 'Es wurde nichts geändert.'), report.text, outcome.exhausted ? 'Nach der Höchstzahl an Schritten beendet – der Auftrag ist womöglich nicht ganz erledigt.' : '']
          .filter(Boolean)
          .join(' '),
      );
    } catch (err) {
      // Was in früheren Schritten schon ausgeführt wurde, bleibt – deshalb gehört es mit in die Meldung
      const report = executor.report();
      const already = report.changed ? ` Bis dahin ausgeführt: ${report.text}` : ' Es wurde nichts geändert.';
      if (err instanceof GenerateError) keep('failed', err.message + already);
      else {
        ctx.log.error({ err }, 'Seiten-Assistent: Lauf fehlgeschlagen');
        keep('failed', `Unerwarteter Fehler – Details stehen im Server-Protokoll.${already}`);
      }
    }
  }

  /**
   * Seiten, die das Zurücknehmen eines Auftrags berührt – soweit es sie noch gibt (bei gelöschten Seiten die Seite,
   * unter der sie wiederhergestellt würden). `null` steht für die oberste Ebene.
   */
  function journalPages(journal: Run['journal']): (number | null)[] {
    const pageOfElement = (id: number) => (ctx.db.prepare('SELECT page_id FROM content_elements WHERE id = ?').get(id) as { page_id: number } | undefined)?.page_id;
    const ids: (number | null | undefined)[] = [];
    for (const e of journal) {
      if (e.t === 'page.create' || e.t === 'page.update') ids.push(ctx.content.pages.get(e.id) ? e.id : undefined);
      else if (e.t === 'page.delete') ids.push(trashParent(e.trashId));
      else if (e.t === 'element.create' || e.t === 'element.update') ids.push(pageOfElement(e.id));
      // Zurückgesetzt wird das Element dort, wo es heute steht – und es kommt an seinen alten Platz
      else if (e.t === 'element.reset') ids.push(Number(e.snapshot.row.page_id), pageOfElement(Number(e.snapshot.row.id)));
      else if (e.t === 'element.delete') ids.push(Number(e.snapshot.row.page_id));
      else if (e.t === 'order') ids.push(ctx.content.pages.get(e.pageId) ? e.pageId : undefined);
    }
    return [...new Set(ids.filter((id): id is number | null => id !== undefined && !Number.isNaN(id)))];
  }
  /** Wohin eine gelöschte Seite zurückkäme: an ihren alten Platz, gibt es den nicht mehr, auf die oberste Ebene */
  function trashParent(trashId: number): number | null | undefined {
    const row = ctx.db.prepare('SELECT parent_id FROM trash WHERE id = ?').get(trashId) as { parent_id: number | null } | undefined;
    if (!row) return undefined; // schon wiederhergestellt oder endgültig gelöscht
    return row.parent_id !== null && ctx.content.pages.get(row.parent_id) ? row.parent_id : null;
  }

  /**
   * Aufträge, die diese Person sehen darf: die eigenen – und alle, wenn sie im ganzen Seitenbaum arbeiten darf.
   * (Aufträge und ihre Ergebnisse nennen Seiten, die außerhalb des eigenen Bereichs liegen können.)
   */
  function visibleRuns(user: { id: number; pageAllowed(pageId: number | null): boolean }, limit: number): Run[] {
    const all = user.pageAllowed(null);
    return store.list(all ? limit : 200).filter((r) => all || r.userId === user.id).slice(0, limit);
  }

  /** Fremde Aufträge fasst nur an, wer im ganzen Seitenbaum arbeiten darf (sie können außerhalb des eigenen Bereichs liegen) */
  function own(run: Run, user: { id: number; pageAllowed(pageId: number | null): boolean }) {
    if (run.userId !== user.id && !user.pageAllowed(null)) throw ctx.reject('Diesen Auftrag hat jemand anderes gestartet.');
  }
  function answer(user: { id: number; can(p: string): boolean; pageAllowed(pageId: number | null): boolean }, ok: boolean, shown: string | null = null) {
    if (!user.can('pages.edit')) throw ctx.reject('Dafür brauchst du das Recht, Seiten zu bearbeiten.');
    const run = pending ? store.get(pending.runId) : null;
    if (!pending || !run) throw ctx.reject('Es wartet kein Auftrag auf eine Bestätigung.');
    own(run, user);
    // Ausgeführt wird mit den Rechten dessen, der den Auftrag gestartet hat – bestätigen kann ihn deshalb nur er selbst.
    if (ok && run.userId !== user.id) throw ctx.reject('Bestätigen kann nur, wer den Auftrag gestartet hat. Du kannst ihn verwerfen.');
    // Bestätigt wird genau der Vorschlag, der zu sehen war – nicht ein neuerer, den ein alter Tab noch nicht zeigt
    if (ok && shown !== pending.id) throw ctx.reject('Der Vorschlag hat sich inzwischen geändert. Bitte sieh ihn dir noch einmal an.');
    pending.answer(ok);
    return { message: ok ? 'Wird ausgeführt …' : 'Verworfen.' };
  }

  /** Nimmt einen Auftrag vollständig zurück – mit denselben Rechten, die jeder Schritt von Hand verlangt */
  function takeBack(run: Run, user: RunUser) {
    own(run, user);
    // Zurücknehmen löscht und stellt wieder her (Seiten, Bilder, Inhaltstypen, Datensätze). Dafür braucht man
    // dieselben Rechte wie für diese Schritte von Hand – auch beim eigenen Auftrag (Rechte können inzwischen fehlen).
    {
      const needed: Record<string, string> = {
        'page.create': 'pages.delete',
        'page.delete': 'pages.create',
        'image.create': 'media.manage',
        'type.create': 'contentTypes.manage',
        'record.create': 'records.edit',
      };
      const missing = [...new Set(run.journal.map((e) => needed[e.t]).filter((p): p is string => !!p))].filter((p) => !user.can(p));
      if (missing.length) throw ctx.reject('Zum Zurücknehmen fehlen dir Rechte, die dabei gebraucht werden (z. B. Seiten löschen, Medien oder Inhaltstypen verwalten).');
      // Der Seitenbereich gilt, wie er heute ist: Liegt eine betroffene Seite inzwischen außerhalb, bleibt der Auftrag stehen
      if (journalPages(run.journal).some((id) => !user.pageAllowed(id))) {
        throw ctx.reject('Dieser Auftrag hat Seiten geändert, die inzwischen außerhalb deines Bereichs liegen. Zurücknehmen kann ihn jemand, der dort arbeiten darf.');
      }
      // Titel und SEO-Angaben wirken bei veröffentlichten Seiten sofort – zurücksetzen darf sie dort nur, wer veröffentlichen darf
      const live = run.journal.some((e) => e.t === 'page.update' && ctx.content.pages.get(e.id)?.status === 'published');
      if (live && !user.can('pages.publish')) throw ctx.reject('Dieser Auftrag hat Titel oder SEO-Angaben einer Seite geändert, die inzwischen veröffentlicht ist. Dort wirkt das Zurücknehmen sofort – das darf nur, wer veröffentlichen darf.');
    }
    // Ein inzwischen veröffentlichter Datensatz ginge offline – wie beim Löschen von Hand nur mit dem Recht dazu
    if (!user.can('records.publish') && run.journal.some((e) => e.t === 'record.create' && ctx.content.records.get(e.id)?.status === 'published')) {
      throw ctx.reject('Dieser Auftrag hat einen Datensatz angelegt, der inzwischen veröffentlicht ist. Zurücknehmen nähme ihn offline – das darf nur, wer Datensätze veröffentlichen darf.');
    }
    const { undone, kept } = undoRun(ctx, run.journal, user.id);
    run.status = 'undone';
    run.result = shorten([`Zurückgenommen (${undone} ${undone === 1 ? 'Schritt' : 'Schritte'}).`, ...kept].join(' '), 1800);
    run.journal = [];
    store.save(run);
    return { message: kept.length ? 'Zurückgenommen – nicht alles ließ sich zurücknehmen, siehe Meldung.' : 'Der Auftrag ist zurückgenommen.' };
  }

  /** Läuft gerade ein Auftrag – oder wartet einer auf die Bestätigung? */
  const busy = () => {
    const [latest] = store.list(1);
    return latest?.status === 'running' || latest?.status === 'waiting';
  };

  return { store, busy, pending: () => pending, produce, visibleRuns, answer, takeBack };
}
