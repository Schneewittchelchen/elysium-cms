import { defineExtension } from '@elysium/server/extension';
import { ask, GenerateError } from './access';
import { registerHelp } from './help';
import { registerEditorActions } from './editor';
import { createProvider, registerModelRoute } from './provider';
import { createRuns, STATUS, shorten } from './runs';
import { moduleView } from './view';
import { moduleActions } from './actions';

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

export { setAccessEnvironmentForTests, setModelRequestForTests } from './provider';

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
    const provider = createProvider(ctx);
    const runs = createRuns(ctx, provider.model);

    ctx.registerBackendModule({
      key: 'assistent',
      ai: true,
      label: 'Seiten-Assistent',
      icon: 'Sparkle',
      permission,
      view: moduleView(ctx, provider, runs),
      actions: moduleActions(ctx, provider, runs, (...args) => editor.translatePage(...args)),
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
            rows: runs.visibleRuns(user, 4).map((r) => ({ id: r.id, prompt: shorten(r.prompt, 140), status: STATUS[r.status] })),
            empty: 'Noch keine Aufträge. Beschreibe unter „Seiten-Assistent“, was du brauchst.',
          },
        ],
        link: { label: 'Seiten-Assistent', to: '/ext/ai-pages/assistent' },
      }),
    });

    registerModelRoute(ctx, permission, provider);

    // Derselbe Zugang für den Kern: „Extensions → Von der KI schreiben lassen“ (Prüfung und Freigabe liegen dort)
    ctx.provideModel({
      access: () => {
        const via = provider.access();
        return via && { label: via.label };
      },
      unavailable: provider.noAccess,
      ask: async (input) => {
        const via = provider.access();
        try {
          if (!via) throw new GenerateError(provider.noAccess() || 'Es ist kein Zugang zur KI eingerichtet – siehe „Einstellungen → KI“.');
          return await ask(via.request, { model: provider.model(), ...input });
        } catch (err) {
          if (err instanceof GenerateError) throw Object.assign(err, { forPeople: true });
          throw err;
        }
      },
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
    registerHelp(ctx, provider);

    // Derselbe Assistent direkt im Seiten-Editor (Menü „Assistent“ an der Seite und an jedem Element)
    const editor = registerEditorActions(ctx, {
      permission,
      access: provider.access,
      noAccess: provider.noAccess,
      model: provider.model,
      busy: runs.busy,
      record: (user, prompt, result, changes, journal) => {
        const run = runs.store.create(user.id, user.name, shorten(prompt, 400));
        Object.assign(run, { status: 'done', result, changes, journal });
        runs.store.save(run);
      },
    });
  },
});
