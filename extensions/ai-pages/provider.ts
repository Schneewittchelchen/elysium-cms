import { GenerateError, anthropicRequest, chooseAccess, claudeCodeRequest, codexRequest, findClaudeCode, findCodex, geminiRequest, inContainer, listModels, openAiRequest, type ModelRequest, type Net } from './access';
import type { ExtensionContext } from '@elysium/server/extension';

/** Zugang zur KI: Welcher Anbieter ist gewählt, womit wird gefragt – und warum geht es gerade nicht? */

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

export type Provider = ReturnType<typeof createProvider>;

export function createProvider(ctx: ExtensionContext) {
  const settings = () => ctx.settings<{ via?: string | null; apiKey?: string; baseUrl?: string; model?: string; confirm?: boolean | null }>();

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

  return { settings, model: () => settings().model?.trim() ?? '', envKey, makeNet, access, noAccess, unavailable };
}

// Einstellungen → KI: die Modelle des gewählten Anbieters zur Auswahl. Zugang, Schlüssel und Adresse dürfen noch
// ungespeichert sein (so sieht man die Liste, bevor man speichert); ein leerer Schlüssel meint den gespeicherten –
// aber nur für den gespeicherten Anbieter an der gespeicherten Adresse: Der Schlüssel geht nie an ein anderes Ziel.
// Dieselben Rechte wie zum Speichern der Einstellungen (auch das eigene Recht der Extension).
export function registerModelRoute(ctx: ExtensionContext, permission: string, { settings, envKey, makeNet }: Provider) {
  ctx.routes((app, { guard }) => {
    app.post('/models', { preHandler: guard('extensions.manage', permission), config: { rateLimit: { max: 40, timeWindow: '5 minutes' } } }, async (req) => {
      const body = (req.body ?? {}) as { via?: unknown; apiKey?: unknown; baseUrl?: unknown };
      const saved = settings();
      const via = typeof body.via === 'string' ? body.via : (saved.via ?? '');
      const typed = typeof body.apiKey === 'string' && body.apiKey.trim() && !/^•+$/.test(body.apiKey.trim()) ? body.apiKey.trim() : '';
      const baseUrl = typeof body.baseUrl === 'string' ? body.baseUrl.trim().slice(0, 300) : saved.baseUrl;
      const same = (a: unknown, b: unknown) => String(a ?? '').trim().replace(/(?<!\/)\/+$/, '') === String(b ?? '').trim().replace(/(?<!\/)\/+$/, '');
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
}
