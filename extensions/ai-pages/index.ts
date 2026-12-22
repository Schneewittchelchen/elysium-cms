import { randomUUID } from 'node:crypto';
import { defineExtension, type ModuleBlock } from '@elysium/server/extension';
import { GenerateError, MODELS, anthropicRequest, chooseAccess, claudeCodeRequest, codexRequest, findClaudeCode, findCodex, geminiRequest, inContainer, listModels, openAiRequest, type ModelRequest, type Net } from './access';
import { registerHelp } from './help';
import { runAgent, type Capabilities } from './agent';
import { createExecutor } from './execute';
import { ALL_LANGUAGES, registerEditorActions } from './editor';
import { createStore, type Run, type RunStatus } from './store';
import { undoRun } from './undo';
import { IMPORT_LIMITS, crawlSite, importPrompt } from './import';

/**
 * Seiten-Assistent (KI): Im eigenen Bereich „Seiten-Assistent“ gibt man einen frei formulierten Auftrag ein – Claude legt
 * dazu Seiten an, überarbeitet vorhandene, zeichnet Beispielbilder, legt neue Elementtypen oder Datensätze an und
 * räumt unveröffentlichte Seiten wieder auf. Alles landet im Arbeitsstand: Neue Seiten sind Entwürfe, Änderungen an
 * veröffentlichten Seiten gehen erst mit „Veröffentlichen“ live. Von selbst wird nichts öffentlich.
 *
 * Sicherheitsnetz: Vor dem Ausführen zeigt der Assistent, was er vorhat (abschaltbar), jeder Auftrag steht im Verlauf
 * und lässt sich dort vollständig zurücknehmen.
 *
 * Zugang: Standard ist das auf diesem Rechner installierte und angemeldete Claude Code (kein Schlüssel nötig).
 * Steht in den Einstellungen ein API-Schlüssel (oder hat der Server ANTHROPIC_API_KEY), läuft es über die Anthropic-API.
 */

/** Für Tests: die Anfrage an die KI ersetzen */
let requestOverride: ModelRequest | null = null;
export function setModelRequestForTests(request: ModelRequest | null) {
  requestOverride = request;
}

/** Für Tests: Container-Erkennung und Programmsuche ersetzen */
let environmentOverride: { inContainer: boolean; findClaude: () => string | null; findCodex: () => string | null } | null = null;
export function setAccessEnvironmentForTests(environment: typeof environmentOverride) {
  environmentOverride = environment;
}
/** Wo Claude Code und Codex gesucht werden – und ob Elysium in einem Container läuft */
const environment = () => environmentOverride ?? { inContainer: inContainer(), findClaude: findClaudeCode, findCodex };

const shorten = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);
const STATUS: Record<RunStatus, string> = {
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

/** So viele Übersetzungen (Seite × Sprache) erledigt ein Auftrag höchstens – der Rest folgt mit dem nächsten */
const TRANSLATE_LIMIT = 40;
const TRANSLATE_SCOPES = [
  { value: 'missing', label: 'Nur Seiten ohne Übersetzung' },
  { value: 'outdated', label: 'Fehlende und veraltete Übersetzungen' },
  { value: 'all', label: 'Alle Seiten neu übersetzen' },
] as const;

export default defineExtension({
  name: 'ai-pages',
  title: 'Seiten-Assistent',
  version: '1.9.0',
  description: 'Legt auf Zuruf Seiten, Bilder und Elementtypen an, überarbeitet vorhandene Seiten und räumt Entwürfe auf – mit Vorschau, Verlauf und Rückgängig. Läuft über Claude, Codex, OpenAI, Gemini oder einen anderen Anbieter – einstellbar unter „Einstellungen → KI“.',
  author: 'Elysium CMS',
  settings: [
    { key: 'confirm', label: 'Vor dem Ausführen zeigen, was geplant ist', type: 'boolean', help: 'Der Assistent führt erst aus, wenn du seinen Plan bestätigt hast. Ohne Einstellung: an.' },
    {
      key: 'via',
      label: 'Zugang zur KI',
      type: 'select',
      options: [
        { value: 'claude-code', label: 'Claude Code – auf diesem Server, ohne Schlüssel' },
        { value: 'codex', label: 'Codex – auf diesem Server, ohne Schlüssel' },
        { value: 'api', label: 'Anthropic (Claude) – mit API-Schlüssel' },
        { value: 'gemini', label: 'Google (Gemini) – mit API-Schlüssel' },
        { value: 'openai', label: 'OpenAI (GPT) – mit API-Schlüssel' },
        { value: 'compatible', label: 'Anderer Anbieter – z. B. Mistral, OpenRouter, Ollama' },
      ],
      help: 'Welcher Anbieter die KI liefert. Ohne Auswahl gilt, was eingerichtet ist: ein eingetragener Schlüssel (Anthropic), sonst Claude Code oder Codex auf dem Server.',
    },
    {
      key: 'apiKey',
      label: 'API-Schlüssel',
      type: 'text',
      secret: true,
      // Der gespeicherte Schlüssel gehört zu Anbieter und Adresse – wechselt eines davon, muss er neu eingetragen werden
      secretFor: ['via', 'baseUrl'],
      help: 'Der Schlüssel des gewählten Anbieters. Abgerechnet wird dort nach Verbrauch. Wechselst du den Anbieter oder die Adresse, trage den Schlüssel neu ein.',
    },
    {
      key: 'baseUrl',
      label: 'Adresse der Schnittstelle',
      type: 'text',
      help: 'Nur für „Anderer Anbieter“: die Adresse seiner OpenAI-kompatiblen Schnittstelle, z. B. https://api.mistral.ai/v1 – oder http://localhost:11434/v1 für Ollama auf diesem Server.',
    },
    { key: 'model', label: 'Modell', type: 'text', help: 'Der Name des Modells, wie ihn der Anbieter nennt. Unter „Einstellungen → KI“ steht die Liste des Anbieters zur Auswahl.' },
  ],
  setup(ctx) {
    const permission = ctx.registerPermission('generate', 'Seiten per KI anlegen und überarbeiten');
    const settings = () => ctx.settings<{ via?: string | null; apiKey?: string; baseUrl?: string; model?: string; confirm?: boolean | null }>();
    const store = createStore(ctx.db);
    /** Der Auftrag, der gerade auf „Ausführen“ wartet (nur im Arbeitsspeicher – ein Neustart beendet ihn) */
    let pending: { id: string; runId: number; plan: string[]; answer: (ok: boolean) => void } | null = null;

    /** Worüber gefragt wird: die Einstellung „Zugang zur KI“ – ohne Auswahl wählt ein eingetragener Schlüssel die Anthropic-API, sonst das lokale Claude Code */
    const envKey = (via: string) =>
      via === 'openai' ? process.env.OPENAI_API_KEY : via === 'gemini' ? (process.env.GEMINI_API_KEY ?? process.env.GOOGLE_API_KEY) : via === 'compatible' ? undefined : (process.env.ANTHROPIC_API_KEY ?? process.env.ANTHROPIC_AUTH_TOKEN);
    /**
     * Anfragen an OpenAI, Gemini und andere Anbieter: über die Sperren des Servers (keine internen Adressen, keine
     * Weiterleitungen). Ein Dienst auf diesem Rechner (z. B. Ollama) bleibt erreichbar, wenn die Adresse ausdrücklich
     * „localhost“ lautet – und nur für die gespeicherte Adresse (`allowLoopback`): Wer die Modell-Liste abfragt, soll
     * damit nicht beliebige Ports dieses Rechners abtasten können. Das übrige interne Netz nur mit
     * ELYSIUM_WEBHOOKS_ALLOW_PRIVATE=true.
     */
    const makeNet = (allowLoopback: boolean): Net => ({
      send: (url, init) => ctx.request(url, { ...init, maxBytes: 10 * 1024 * 1024, allowLoopback }),
      warn: (detail) => ctx.log.warn(detail, 'Seiten-Assistent: Der KI-Anbieter meldet einen Fehler'),
    });
    /** Aufträge laufen immer mit den gespeicherten Einstellungen */
    const net = makeNet(true);
    const chosen = () => {
      const { via, apiKey, model, baseUrl } = settings();
      const env = environment();
      return chooseAccess({ via, hasKey: !!(apiKey?.trim() || envKey(via ?? '')), findBin: env.findClaude, findCodex: env.findCodex, inContainer: env.inContainer, modelName: model, baseUrl });
    };
    const access = (): { label: string; request: ModelRequest } | null => {
      if (requestOverride) return { label: 'Test', request: requestOverride };
      const choice = chosen();
      const s = settings();
      const key = s.apiKey?.trim() || undefined;
      const model = s.model?.trim() ?? '';
      switch (choice.kind) {
        case 'api':
          return { label: 'Claude von Anthropic', request: anthropicRequest(key) };
        case 'claude-code':
          return { label: 'Claude Code auf diesem Rechner', request: claudeCodeRequest(choice.bin) };
        case 'codex':
          return { label: 'Codex auf diesem Rechner', request: codexRequest(choice.bin, model) };
        case 'openai':
          return { label: 'OpenAI', request: openAiRequest({ apiKey: key ?? envKey('openai'), model, label: 'OpenAI', net }) };
        case 'gemini':
          return { label: 'Google Gemini', request: geminiRequest({ apiKey: key ?? envKey('gemini') ?? '', model, net }) };
        case 'compatible':
          return { label: `${model} (anderer Anbieter)`, request: openAiRequest({ apiKey: key, baseUrl: s.baseUrl, model, label: 'Der Anbieter', net }) };
        default:
          return null;
      }
    };
    /** Warum gerade kein Zugang da ist – mit dem, was zu tun ist */
    const noAccess = (): string => {
      const choice = chosen();
      return choice.kind === null ? choice.reason : '';
    };
    /**
     * Zugänge, die auf diesem Server nicht gehen können: Claude Code und Codex in einem Container, wenn das Programm
     * dort nicht zu finden ist (ein eigenes Image mit ELYSIUM_CLAUDE_BIN / ELYSIUM_CODEX_BIN zählt). Die Einstellungen
     * bieten sie dann nicht mehr an – eine schon gespeicherte Wahl bleibt mit ihrer Meldung lesbar.
     */
    const unavailable = (): string[] => {
      const env = environment();
      if (!env.inContainer) return [];
      return [...(env.findClaude() ? [] : ['claude-code']), ...(env.findCodex() ? [] : ['codex'])];
    };

    async function produce(run: Run, job: { userId: number; caps: Capabilities; allowedIds: Set<number>; request: ModelRequest; confirm: boolean; prompt?: string; material?: string; note?: string }) {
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
        const { model } = settings();
        const outcome = await runAgent(
          {
            // Beim Website-Import ist der Auftrag an die KI viel länger als das, was im Verlauf steht
            prompt: job.prompt ?? run.prompt,
            material: job.material,
            model: model?.trim() ?? '',
            caps: job.caps,
            state: executor.state,
            loadElements: executor.loadElements,
            execute: executor.execute,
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

    const time = (iso: string) => new Date(iso).toLocaleString('de-DE', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
    const undoable = (run: Run) => (run.status === 'done' || run.status === 'failed') && run.journal.length > 0;

    ctx.registerBackendModule({
      key: 'assistent',
      ai: true,
      label: 'Seiten-Assistent',
      icon: 'Sparkle',
      permission,
      view: ({ user }) => {
        const via = access();
        const [latest, ...older] = visibleRuns(user, 12);
        const running = latest?.status === 'running';
        const waiting = latest?.status === 'waiting' && pending?.runId === latest.id ? pending : null;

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
          blocks.push({ type: 'table', title: 'Geplant', columns: [{ key: 'step', label: 'Schritt' }], rows: waiting.plan.map((step, i) => ({ id: i, step })) });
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
      },
      actions: {
        ausfuehren: ({ values, user }) => {
          if (!user.can('pages.edit')) throw ctx.reject('Dafür brauchst du das Recht, Seiten zu bearbeiten.');
          const via = access();
          if (!via) throw ctx.reject(noAccess());
          const [latest] = store.list(1);
          if (latest?.status === 'running' || latest?.status === 'waiting') throw ctx.reject('Es läuft bereits ein Auftrag – bitte erst abschließen.');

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
          void produce(run, { userId: user.id, caps, allowedIds, request: via.request, confirm });
          return { message: confirm ? 'Gestartet – gleich siehst du hier, was geplant ist.' : 'Gestartet – das Ergebnis erscheint gleich hier.' };
        },

        importieren: ({ values, user }) => {
          if (!user.can('pages.edit') || !user.can('pages.create')) throw ctx.reject('Dafür brauchst du das Recht, Seiten anzulegen und zu bearbeiten.');
          const via = access();
          if (!via) throw ctx.reject(noAccess());
          const [latest] = store.list(1);
          if (latest?.status === 'running' || latest?.status === 'waiting') throw ctx.reject('Es läuft bereits ein Auftrag – bitte erst abschließen.');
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
            await produce(run, { userId: user.id, caps, allowedIds, request: via.request, confirm, prompt, material, note });
          })();
          return { message: 'Gestartet – die Website wird gelesen, gleich siehst du hier, was geplant ist.' };
        },

        uebersetzen: ({ values, user }) => {
          if (!user.can('pages.edit')) throw ctx.reject('Dafür brauchst du das Recht, Seiten zu bearbeiten.');
          if (!access()) throw ctx.reject(noAccess());
          const [latest] = store.list(1);
          if (latest?.status === 'running' || latest?.status === 'waiting') throw ctx.reject('Es läuft bereits ein Auftrag – bitte erst abschließen.');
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
              run.result = `${i} von ${batch.length} Übersetzungen fertig.`;
              store.save(run);
              try {
                if ((await editor.translatePage(job.pageId, job.lang, user, true)).kept) kept++;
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
        },
      },
    });

    // Widget für die Übersicht: die letzten Aufträge
    ctx.registerDashboardWidget({
      key: 'auftraege',
      title: 'Seiten-Assistent',
      description: 'Die letzten Aufträge an den Assistenten und was daraus geworden ist.',
      permission,
      view: ({ user }) => ({
        blocks: [
          {
            type: 'table',
            columns: [{ key: 'prompt', label: 'Auftrag' }, { key: 'status', label: 'Stand' }],
            rows: visibleRuns(user, 4).map((r) => ({ id: r.id, prompt: shorten(r.prompt, 140), status: STATUS[r.status] })),
            empty: 'Noch keine Aufträge. Beschreibe unter „Seiten-Assistent“, was du brauchst.',
          },
        ],
        link: { label: 'Seiten-Assistent', to: '/ext/ai-pages/assistent' },
      }),
    });

    // Einstellungen → KI: die Modelle des gewählten Anbieters zur Auswahl. Zugang, Schlüssel und Adresse dürfen noch
    // ungespeichert sein (so sieht man die Liste, bevor man speichert); ein leerer Schlüssel meint den gespeicherten –
    // aber nur für den gespeicherten Anbieter an der gespeicherten Adresse: Der Schlüssel geht nie an ein anderes Ziel.
    // Dieselben Rechte wie zum Speichern der Einstellungen (auch das eigene Recht der Extension).
    ctx.routes((app, { guard }) => {
      app.post('/models', { preHandler: guard('extensions.manage', permission), config: { rateLimit: { max: 40, timeWindow: '5 minutes' } } }, async (req) => {
        const body = (req.body ?? {}) as { via?: unknown; apiKey?: unknown; baseUrl?: unknown };
        const saved = settings();
        const via = typeof body.via === 'string' ? body.via : (saved.via ?? '');
        const typed = typeof body.apiKey === 'string' && body.apiKey.trim() && !/^•+$/.test(body.apiKey.trim()) ? body.apiKey.trim() : '';
        const baseUrl = typeof body.baseUrl === 'string' ? body.baseUrl.trim().slice(0, 300) : saved.baseUrl;
        const same = (a: unknown, b: unknown) => String(a ?? '').trim().replace(/\/+$/, '') === String(b ?? '').trim().replace(/\/+$/, '');
        const savedAddress = same(baseUrl, saved.baseUrl);
        const savedTarget = same(via, saved.via) && (via !== 'compatible' || savedAddress);
        const apiKey = typed || (savedTarget ? saved.apiKey?.trim() : '') || envKey(via) || undefined;
        // Ein Modell muss für die Liste noch nicht gewählt sein
        const env = environment();
        const choice = chooseAccess({ via, hasKey: !!apiKey, findBin: env.findClaude, findCodex: env.findCodex, inContainer: env.inContainer, modelName: '-', baseUrl });
        if (choice.kind === null) return { kind: null, models: [], error: choice.reason };
        try {
          return { kind: choice.kind, models: await listModels(choice.kind, { apiKey, baseUrl: choice.kind === 'compatible' ? baseUrl : undefined, net: makeNet(savedAddress) }), error: null };
        } catch (err) {
          // Ein Dienst auf diesem Rechner wird erst unter der gespeicherten Adresse abgefragt – das sagen wir dazu
          const local = /^https?:\/\/(localhost|127\.|\[::1\])/i.test(String(baseUrl ?? '').trim());
          if (err instanceof GenerateError && local && !savedAddress && choice.kind === 'compatible') {
            return { kind: choice.kind, models: [], error: 'Ein Dienst auf diesem Server wird erst nach dem Speichern abgefragt. Speichere die Adresse – dann erscheint hier die Liste der Modelle.' };
          }
          if (err instanceof GenerateError) return { kind: choice.kind, models: [], error: err.message };
          throw err;
        }
      });
    });

    // Eigenschaften einer Übersetzung (Titel, Adresse, Navigationstitel, SEO) von der KI vorschlagen lassen – fürs Formular
    ctx.routes((app, { guard, pageAllowed }) => {
      app.post('/translate-properties', { preHandler: guard(permission, 'pages.edit'), config: { rateLimit: { max: 30, timeWindow: '5 minutes' } } }, async (req) => {
        const body = (req.body ?? {}) as { pageId?: unknown; lang?: unknown };
        const pageId = Number(body.pageId);
        const lang = ctx.content.translations.languages().slice(1).find((l) => l.code === body.lang);
        if (!lang) throw ctx.reject('Diese Sprache ist nicht eingerichtet.');
        if (!Number.isInteger(pageId) || !pageAllowed(req, pageId)) throw ctx.reject('Diese Seite gibt es nicht – oder sie liegt außerhalb deines Bereichs.');
        return editor.translateProperties(pageId, lang);
      });
    });

    // Hilfs-Assistent (Menü „Infos“): beantwortet Fragen zum Backend – über denselben Zugang, für alle Angemeldeten
    // (mit einer Tagesgrenze je Person)
    registerHelp(ctx, {
      access,
      unavailable,
      noAccess,
      model: () => settings().model?.trim() ?? '',
    });

    // Derselbe Assistent direkt im Seiten-Editor (Menü „Assistent“ an der Seite und an jedem Element)
    const editor = registerEditorActions(ctx, {
      permission,
      access,
      noAccess,
      model: () => settings().model?.trim() ?? '',
      busy: () => {
        const [latest] = store.list(1);
        return latest?.status === 'running' || latest?.status === 'waiting';
      },
      record: (user, prompt, result, changes, journal) => {
        const run = store.create(user.id, user.name, shorten(prompt, 400));
        Object.assign(run, { status: 'done', result, changes, journal });
        store.save(run);
      },
    });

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
  },
});
