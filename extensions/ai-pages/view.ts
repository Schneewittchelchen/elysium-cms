import { ALL_LANGUAGES } from './editor';
import { IMPORT_LIMITS } from './import';
import type { ExtensionContext, ModuleBlock, ModuleViewContext } from '@elysium/server/extension';
import type { Provider } from './provider';
import { STATUS, shorten, time, undoable, type Runs } from './runs';
import { TRANSLATE_LIMIT, TRANSLATE_SCOPES } from './actions';

/** Ansicht des Bereichs „Seiten-Assistent“: laufender Auftrag, Vorschlag zum Bestätigen, Formulare und Verlauf */

export function moduleView(ctx: ExtensionContext, { settings, access, noAccess }: Provider, { pending, visibleRuns }: Runs) {
  return ({ user }: ModuleViewContext) => {
    const via = access();
    const [latest, ...older] = visibleRuns(user, 12);
    const running = latest?.status === 'running';
    const waiting = latest?.status === 'waiting' && pending()?.runId === latest.id ? pending() : null;

    const blocks: ModuleBlock[] = [];
    if (!via) {
      blocks.push({
        type: 'text',
        tone: 'warning',
        text: noAccess(),
      });
    }
    if (latest && running) {
      blocks.push({
        type: 'text',
        tone: 'info',
        text: `Die KI arbeitet gerade an: „${shorten(latest.prompt, 200)}“.${latest.result ? ` ${latest.result}` : ''} Das dauert meist ein bis zwei Minuten, mit Bildern oder vielen Seiten länger – diese Ansicht aktualisiert sich von selbst.`,
      });
    } else if (latest && waiting) {
      blocks.push({ type: 'text', tone: 'info', text: `Zu „${shorten(latest.prompt, 200)}“ schlägt die KI Folgendes vor. Ausgeführt wird erst, wenn du bestätigst – und auch dann landet alles nur im Arbeitsstand.` });
      blocks.push({ type: 'table', title: 'Geplant', columns: [{ key: 'step', label: 'Schritt' }], details: { title: 'Schritt' }, rows: waiting.plan.map((step, i) => ({ id: i, step: shorten(step, 400), ...(step.length > 400 ? { _details: [{ label: 'Schritt', value: shorten(step, 5900) }] } : {}) })) });
      blocks.push({ type: 'actions', items: [{ action: 'bestaetigen', label: 'Ausführen', primary: true, row: waiting.id }, { action: 'verwerfen', label: 'Verwerfen' }] });
    } else if (latest) {
      // Ergebnis des letzten Auftrags: ausgeschrieben, damit nichts abgeschnitten wird
      blocks.push({
        type: 'text',
        tone: latest.status === 'done' ? 'success' : latest.status === 'failed' ? 'warning' : 'info',
        text: `${time(latest.startedAt)} Uhr · „${shorten(latest.prompt, 120)}“ – ${latest.result}`,
      });
      if (latest.changes.length && undoable(latest)) {
        blocks.push({
          type: 'table',
          title: 'Geändert in diesem Auftrag',
          columns: [{ key: 'label', label: 'Was' }, { key: 'note', label: 'Änderung' }],
          rows: latest.changes.map((c, i) => ({ id: i, label: c.label, note: c.note, ...(c.to ? { _to: c.to } : {}) })),
        });
        blocks.push({
          type: 'actions',
          items: [{ action: 'zuruecknehmen', label: 'Diesen Auftrag zurücknehmen', confirm: 'Alles, was dieser Auftrag angelegt, geändert oder gelöscht hat, wird wieder so wie vorher.' }],
        });
      }
    }
    // Ohne Zugang kann kein Auftrag gelingen – dann steht nur der Hinweis da
    if (!running && !waiting && via) {
      blocks.push({
        type: 'form',
        action: 'ausfuehren',
        submitLabel: settings().confirm === false ? 'Ausführen' : 'Plan zeigen',
        fields: [
          {
            key: 'prompt',
            label: 'Was soll passieren?',
            type: 'textarea',
            required: true,
            maxLength: 4000,
            placeholder: 'z. B. Lege drei Seiten für eine Tischlerei in Köln an, mit passenden Beispielbildern – oder: Überarbeite „Über uns“, kürzer und persönlicher, und ergänze eine FAQ.',
          },
        ],
      });
    }
    // Umstieg von einer bestehenden Website: Adresse eingeben, der Assistent liest die Seiten und baut sie nach
    if (!running && !waiting && via) {
      blocks.push({
        type: 'form',
        title: 'Bestehende Website übernehmen',
        action: 'importieren',
        submitLabel: settings().confirm === false ? 'Übernehmen' : 'Lesen und Plan zeigen',
        fields: [
          { key: 'url', label: 'Adresse der Website', type: 'text', required: true, maxLength: 300, placeholder: 'https://www.alte-website.de', help: 'Der Assistent liest die öffentlichen Seiten (Startseite und was sie verlinkt) und legt sie hier als Entwürfe an – Texte und Aufbau, keine Bilddateien.' },
          { key: 'limit', label: 'Höchstens so viele Seiten', type: 'select', options: [5, 8, 12, 20].map((n) => ({ value: String(n), label: `${n} Seiten` })) },
        ],
        values: { limit: String(IMPORT_LIMITS.defaultPages) },
      });
    }
    // Mehrsprachige Website: alle Seiten auf einmal übersetzen lassen
    const foreign = ctx.content.translations.languages().slice(1);
    if (!running && !waiting && via && foreign.length && user.can('pages.edit')) {
      blocks.push({
        type: 'form',
        title: 'Website übersetzen',
        action: 'uebersetzen',
        submitLabel: 'Übersetzen',
        fields: [
          {
            key: 'lang',
            label: 'In welche Sprache',
            type: 'select',
            options: [...(foreign.length > 1 ? [{ value: ALL_LANGUAGES, label: 'Alle Sprachen' }] : []), ...foreign.map((l) => ({ value: l.code, label: l.name }))],
          },
          {
            key: 'scope',
            label: 'Welche Seiten',
            type: 'select',
            options: TRANSLATE_SCOPES.map((o) => ({ value: o.value, label: o.label })),
            help: `Übersetzt werden Titel, SEO-Angaben und Inhalte. Neue Übersetzungen sind Entwürfe – online gehen sie erst, wenn du sie veröffentlichst. Je Auftrag höchstens ${TRANSLATE_LIMIT} Übersetzungen.`,
          },
        ],
        values: { lang: foreign.length > 1 ? ALL_LANGUAGES : foreign[0]!.code, scope: 'missing' },
      });
    }
    if (older.length) {
      blocks.push({
        type: 'table',
        title: 'Frühere Aufträge',
        columns: [{ key: 'time', label: 'Zeit' }, { key: 'prompt', label: 'Auftrag' }, { key: 'by', label: 'Von' }, { key: 'status', label: 'Stand' }, { key: 'result', label: 'Ergebnis' }],
        rows: older.map((r) => ({ id: r.id, time: time(r.startedAt), prompt: shorten(r.prompt, 120), by: r.userName, status: STATUS[r.status], result: shorten(r.result, 300) })),
        rowActions: older.some(undoable) ? [{ action: 'zuruecknehmen', label: 'Zurücknehmen', confirm: 'Alles, was dieser Auftrag angelegt, geändert oder gelöscht hat, wird wieder so wie vorher.' }] : undefined,
      });
    }

    return {
      title: 'Seiten-Assistent',
      // In einfachen Worten, was hier passiert – und dass nichts ungefragt live geht
      description: `Beschreib in eigenen Worten, was du brauchst. Der Assistent legt die Seiten an oder überarbeitet sie – ${settings().confirm === false ? 'du kannst alles zurücknehmen' : 'du siehst vorher, was er vorhat, und kannst alles zurücknehmen'}. Für Besucher sichtbar wird etwas erst, wenn du es veröffentlichst.${via ? ` Zugang: ${via.label}.` : ''}`,
      blocks,
      refresh: running ? 3 : undefined,
    };
  };
}
