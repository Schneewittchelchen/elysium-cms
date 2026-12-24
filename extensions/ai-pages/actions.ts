import type { Capabilities } from './agent';
import { ALL_LANGUAGES } from './editor';
import { IMPORT_LIMITS, crawlSite, importPrompt } from './import';
import type { ExtensionContext, ModuleActionContext } from '@elysium/server/extension';
import type { EditorActions } from './editor';
import type { Provider } from './provider';
import { RIGHTS_CHANGED, shorten, undoable, type Runs } from './runs';

/** Was sich im Bereich „Seiten-Assistent“ auslösen lässt */

/** So viele Übersetzungen (Seite × Sprache) erledigt ein Auftrag höchstens – der Rest folgt mit dem nächsten */
export const TRANSLATE_LIMIT = 40;
export const TRANSLATE_SCOPES = [
  { value: 'missing', label: 'Nur Seiten ohne Übersetzung' },
  { value: 'outdated', label: 'Fehlende und veraltete Übersetzungen' },
  { value: 'all', label: 'Alle Seiten neu übersetzen' },
] as const;

type Action = (action: ModuleActionContext) => { message?: string } | void;

export function moduleActions(ctx: ExtensionContext, { settings, access, noAccess }: Provider, runs: Runs, translatePage: EditorActions['translatePage']): Record<string, Action> {
  const { store, busy, produce, visibleRuns, answer, takeBack } = runs;

  return {
    ausfuehren: ({ values, user }) => {
      if (!user.can('pages.edit')) throw ctx.reject('Dafür brauchst du das Recht, Seiten zu bearbeiten.');
      const via = access();
      if (!via) throw ctx.reject(noAccess());
      if (busy()) throw ctx.reject('Es läuft bereits ein Auftrag – bitte erst abschließen.');

      // Was der Benutzer darf, wird jetzt festgehalten – die KI sieht und ändert nur, was er selbst dürfte
      const allowedIds = new Set(ctx.content.pages.list().filter((p) => user.pageAllowed(p.id)).map((p) => p.id));
      const caps: Capabilities = {
        updateExisting: true,
        createPages: user.can('pages.create'),
        rootAllowed: user.pageAllowed(null),
        deletePages: user.can('pages.delete'),
        images: user.can('media.manage'),
        types: user.can('contentTypes.manage'),
        records: user.can('records.edit'),
        mediaView: user.can('media.view'),
      };
      const confirm = settings().confirm !== false;
      const run = store.create(user.id, user.name, String(values.prompt ?? '').trim());
      // Im Hintergrund: Die Antwort braucht länger, als eine Anfrage ans Backend offen bleiben sollte
      void produce(run, { user, userId: user.id, caps, allowedIds, request: via.request, confirm });
      return { message: confirm ? 'Gestartet – gleich siehst du hier, was geplant ist.' : 'Gestartet – das Ergebnis erscheint gleich hier.' };
    },

    importieren: ({ values, user }) => {
      if (!user.can('pages.edit') || !user.can('pages.create')) throw ctx.reject('Dafür brauchst du das Recht, Seiten anzulegen und zu bearbeiten.');
      const via = access();
      if (!via) throw ctx.reject(noAccess());
      if (busy()) throw ctx.reject('Es läuft bereits ein Auftrag – bitte erst abschließen.');
      const url = String(values.url ?? '').trim();
      if (!url || /\s/.test(url)) throw ctx.reject('Bitte die Adresse der Website eingeben, z. B. https://www.beispiel.de');
      const limit = Math.min(Math.max(Number(values.limit) || IMPORT_LIMITS.defaultPages, 1), IMPORT_LIMITS.pages);

      const allowedIds = new Set(ctx.content.pages.list().filter((p) => user.pageAllowed(p.id)).map((p) => p.id));
      const caps: Capabilities = {
        // Ein Import legt nur an: Vorhandene Seiten ändert er nicht – was auf der gelesenen Website steht, soll daran nichts drehen können
        updateExisting: false,
        createPages: true,
        rootAllowed: user.pageAllowed(null),
        // Ein Import legt nur an – gelöscht wird dabei nichts, auch wenn die Person es dürfte
        deletePages: false,
        images: user.can('media.manage'),
        types: user.can('contentTypes.manage'),
        records: false,
        mediaView: user.can('media.view'),
      };
      const confirm = settings().confirm !== false;
      const run = store.create(user.id, user.name, `Website übernehmen: ${shorten(url, 200)} (bis zu ${limit} Seiten)`);
      void (async () => {
        let prompt: string;
        let material: string;
        let note: string;
        try {
          const site = await crawlSite(url, limit, (u) => ctx.get(u, { timeoutMs: 12_000 }));
          ({ instruction: prompt, material } = importPrompt(site.pages, { images: caps.images }));
          note = `${site.pages.length} ${site.pages.length === 1 ? 'Seite' : 'Seiten'} gelesen${site.more ? ' (es gibt weitere – Obergrenze erreicht)' : ''}${site.skipped ? `, ${site.skipped} nicht lesbar` : ''}.`;
        } catch (err) {
          run.status = 'failed';
          run.result = shorten(`Die Website ließ sich nicht lesen: ${err instanceof Error ? err.message : 'unbekannter Fehler'} Es wurde nichts geändert.`, 1800);
          store.save(run);
          return;
        }
        await produce(run, { user, userId: user.id, caps, allowedIds, request: via.request, confirm, prompt, material, note });
      })();
      return { message: 'Gestartet – die Website wird gelesen, gleich siehst du hier, was geplant ist.' };
    },

    uebersetzen: ({ values, user }) => {
      if (!user.can('pages.edit')) throw ctx.reject('Dafür brauchst du das Recht, Seiten zu bearbeiten.');
      if (!access()) throw ctx.reject(noAccess());
      if (busy()) throw ctx.reject('Es läuft bereits ein Auftrag – bitte erst abschließen.');
      const foreign = ctx.content.translations.languages().slice(1);
      const targets = values.lang === ALL_LANGUAGES ? foreign : foreign.filter((l) => l.code === values.lang);
      if (!targets.length) throw ctx.reject('Bitte eine Sprache wählen.');
      const scope = TRANSLATE_SCOPES.find((o) => o.value === values.scope) ?? TRANSLATE_SCOPES[0]!;

      // Seite für Seite, Sprache für Sprache – nur im eigenen Bereich, nur was zur Auswahl passt
      const jobs: { pageId: number; title: string; lang: { code: string; name: string } }[] = [];
      for (const p of ctx.content.pages.list()) {
        if (p.kind !== 'page' || !user.pageAllowed(p.id)) continue;
        for (const lang of targets) {
          const existing = ctx.content.translations.page(p.id, lang.code);
          // Veraltet: die Seite wurde nach ihrer Übersetzung geändert – oder der Text eines schon übersetzten Elements
          const outdated = !!existing && (existing.updatedAt < p.updatedAt || ctx.content.translations.outdated(p.id, lang.code).length > 0);
          if (scope.value === 'all' || !existing || (scope.value === 'outdated' && outdated)) jobs.push({ pageId: p.id, title: p.title, lang });
        }
      }
      if (!jobs.length) return { message: 'Es gibt nichts zu übersetzen – für diese Auswahl ist schon alles übersetzt.' };
      const batch = jobs.slice(0, TRANSLATE_LIMIT);
      const run = store.create(user.id, user.name, `Website übersetzen: ${targets.map((l) => l.name).join(', ')} – ${scope.label}`);
      void (async () => {
        let ok = 0;
        /** Veröffentlichte Übersetzungen, deren Titel und SEO-Angaben bleiben mussten (fehlendes Recht zu veröffentlichen) */
        let kept = 0;
        const failed: string[] = [];
        let reason = '';
        for (const [i, job] of batch.entries()) {
          // Rechte können sich ändern, während der Auftrag läuft
          if (!user.can('pages.edit') || (!user.pageAllowed(job.pageId) && ctx.content.pages.get(job.pageId))) {
            reason = RIGHTS_CHANGED;
            failed.push(...batch.slice(i).map((j) => `${j.title} (${j.lang.name})`));
            break;
          }
          run.result = `${i} von ${batch.length} Übersetzungen fertig.`;
          store.save(run);
          try {
            if ((await translatePage(job.pageId, job.lang, user, true)).kept) kept++;
            ok++;
          } catch (err) {
            failed.push(`${job.title} (${job.lang.name})`);
            reason = err instanceof Error ? err.message : 'unbekannter Fehler';
            ctx.log.warn({ err, page: job.pageId, lang: job.lang.code }, 'Seiten-Assistent: Seite ließ sich nicht übersetzen');
            // Klappt von Anfang an nichts, liegt es nicht an der einzelnen Seite – nicht weiter Anfragen verbrauchen
            if (!ok && failed.length >= 3) break;
          }
        }
        const rest = jobs.length - batch.length;
        run.status = ok ? 'done' : 'failed';
        run.result = shorten(
          [
            ok ? `${ok} ${ok === 1 ? 'Übersetzung' : 'Übersetzungen'} gespeichert. Bitte prüfen – online gehen sie erst, wenn du sie veröffentlichst.` : `Es ließ sich nichts übersetzen: ${reason}`,
            kept ? `Bei ${kept} veröffentlichten ${kept === 1 ? 'Übersetzung blieben' : 'Übersetzungen blieben'} Titel und SEO-Angaben unverändert – sie wären sofort öffentlich, deshalb ändert sie nur, wer veröffentlichen darf.` : '',
            failed.length && ok ? `Nicht geklappt: ${failed.join(', ')}.` : '',
            rest > 0 ? `${rest} weitere stehen noch aus – starte den Auftrag dafür noch einmal.` : '',
          ]
            .filter(Boolean)
            .join(' '),
          1800,
        );
        store.save(run);
      })();
      return { message: `Gestartet – ${batch.length} ${batch.length === 1 ? 'Übersetzung' : 'Übersetzungen'}. Den Stand zeigt der Seiten-Assistent.` };
    },

    bestaetigen: ({ user, row }) => answer(user, true, row),
    verwerfen: ({ user }) => answer(user, false),

    zuruecknehmen: ({ row, user }) => {
      if (!user.can('pages.edit')) throw ctx.reject('Dafür brauchst du das Recht, Seiten zu bearbeiten.');
      const run = row ? store.get(Number(row)) : (visibleRuns(user, 1)[0] ?? null);
      if (!run) throw ctx.reject('Diesen Auftrag gibt es nicht mehr.');
      if (!undoable(run)) throw ctx.reject(run.status === 'undone' ? 'Dieser Auftrag ist schon zurückgenommen.' : 'An diesem Auftrag gibt es nichts zurückzunehmen.');
      return takeBack(run, user);
    },
  };
}
