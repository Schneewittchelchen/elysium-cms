import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../core/context';
import { authOf, guard } from '../auth/guard';
import { KINDS, checkQuality, type Finding } from '../content/quality';
import { guardedStatus } from '../lib/net';
import { HttpError } from '../lib/errors';

const MAX_EXTERNAL = 80;
const PARALLEL = 8;
/** Läufe je Person und Stunde: Jeder Lauf schickt bis zu 80 Anfragen an fremde Server – auch über wechselnde Adressen */
const RUNS_PER_HOUR = 10;
const HOUR_MS = 60 * 60_000;

/** Qualitätssicherung: Inhalte prüfen. Sehen darf das, wer Seiten sehen darf – eingeschränkt auf den eigenen Seitenbereich. */
export async function qualityRoutes(app: FastifyInstance, ctx: AppContext) {
  /** Zeitpunkte der Läufe der letzten Stunde je Benutzer */
  const runs = new Map<number, number[]>();
  /** Einen Lauf verbuchen – oder null zurück, wenn das Kontingent aufgebraucht ist, dann die Wartezeit in Sekunden */
  const takeRun = (userId: number): number | null => {
    const now = Date.now();
    const recent = (runs.get(userId) ?? []).filter((at) => now - at < HOUR_MS);
    if (recent.length >= RUNS_PER_HOUR) return Math.ceil((recent[0]! + HOUR_MS - now) / 1000);
    recent.push(now);
    runs.set(userId, recent);
    return null;
  };

  app.get('/api/admin/quality', { preHandler: guard('pages.view') }, async (req) => {
    const { externalLinks, ...report } = checkQuality(ctx, authOf(req).user.pageMounts);
    return { ...report, kinds: KINDS, externalCount: new Set(externalLinks.map((l) => l.url)).size };
  });

  /**
   * Externe Links wirklich aufrufen – auf Wunsch, weil es dauert und fremde Server anspricht. Jede Adresse einmal,
   * höchstens 80 je Lauf; interne Adressen des Servers sind wie bei Webhooks gesperrt. Nur für Personen, die Seiten
   * bearbeiten dürfen, und begrenzt oft je Person. Gemeldet wird nur „funktioniert nicht“ – kein Fehlercode und keine
   * Unterscheidung, ob der Server nicht antwortet oder mit einem Fehler (sonst ließe sich das Netz des Servers abtasten).
   */
  app.post('/api/admin/quality/links', { preHandler: guard('pages.view', 'pages.edit'), config: { rateLimit: { max: 4, timeWindow: '1 minute' } } }, async (req, reply) => {
    const auth = authOf(req);
    const wait = takeRun(auth.user.id);
    if (wait !== null) {
      reply.header('Retry-After', String(wait));
      throw new HttpError(429, 'RATE_LIMITED', `Die externen Links wurden in der letzten Stunde schon ${RUNS_PER_HOUR}-mal geprüft. Bitte versuche es später noch einmal.`);
    }
    const { externalLinks } = checkQuality(ctx, auth.user.pageMounts);
    const urls = [...new Set(externalLinks.map((l) => l.url))];
    const checked = urls.slice(0, MAX_EXTERNAL);
    const allowPrivate = !ctx.config.production || process.env.ELYSIUM_WEBHOOKS_ALLOW_PRIVATE === 'true';
    const broken = new Set<string>();
    let next = 0;
    await Promise.all(
      Array.from({ length: PARALLEL }, async () => {
        while (next < checked.length) {
          const url = checked[next++]!;
          try {
            const status = await guardedStatus(url, { timeoutMs: 7000, allowPrivate });
            // 401/403/429: Die Adresse gibt es, der Server will nur keine Automaten – kein Fehler für Besucher
            if (status >= 400 && ![401, 403, 429].includes(status)) broken.add(url);
          } catch {
            broken.add(url);
          }
        }
      }),
    );
    const findings: Finding[] = externalLinks
      .filter((l) => broken.has(l.url))
      .map((l) => ({ kind: 'external', severity: 'error', pageId: l.pageId, elementId: l.elementId, message: `Der Link „${l.url}“ funktioniert nicht.` }));
    return { checked: checked.length, skipped: urls.length - checked.length, findings };
  });
}
