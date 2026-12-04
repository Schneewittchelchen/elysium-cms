import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../core/context';
import { authOf, guard } from '../auth/guard';
import { KINDS, checkQuality, type Finding } from '../content/quality';
import { guardedStatus } from '../lib/net';

const MAX_EXTERNAL = 80;
const PARALLEL = 8;

/** Qualitätssicherung: Inhalte prüfen. Sehen darf das, wer Seiten sehen darf – eingeschränkt auf den eigenen Seitenbereich. */
export async function qualityRoutes(app: FastifyInstance, ctx: AppContext) {
  app.get('/api/admin/quality', { preHandler: guard('pages.view') }, async (req) => {
    const { externalLinks, ...report } = checkQuality(ctx, authOf(req).user.pageMounts);
    return { ...report, kinds: KINDS, externalCount: new Set(externalLinks.map((l) => l.url)).size };
  });

  /**
   * Externe Links wirklich aufrufen – auf Wunsch, weil es dauert und fremde Server anspricht. Jede Adresse einmal,
   * höchstens 80 je Lauf; interne Adressen des Servers sind wie bei Webhooks gesperrt.
   */
  app.post('/api/admin/quality/links', { preHandler: guard('pages.view'), config: { rateLimit: { max: 4, timeWindow: '1 minute' } } }, async (req) => {
    const { externalLinks } = checkQuality(ctx, authOf(req).user.pageMounts);
    const urls = [...new Set(externalLinks.map((l) => l.url))];
    const checked = urls.slice(0, MAX_EXTERNAL);
    const allowPrivate = !ctx.config.production || process.env.MEDIEND_WEBHOOKS_ALLOW_PRIVATE === 'true';
    const broken = new Map<string, string>();
    let next = 0;
    await Promise.all(
      Array.from({ length: PARALLEL }, async () => {
        while (next < checked.length) {
          const url = checked[next++]!;
          try {
            const status = await guardedStatus(url, { timeoutMs: 7000, allowPrivate });
            // 401/403/429: Die Adresse gibt es, der Server will nur keine Automaten – kein Fehler für Besucher
            if (status >= 400 && ![401, 403, 429].includes(status)) broken.set(url, `antwortet mit Fehler ${status}`);
          } catch (err) {
            broken.set(url, (err as Error).name === 'TimeoutError' ? 'antwortet nicht (Zeitüberschreitung)' : 'ist nicht erreichbar');
          }
        }
      }),
    );
    const findings: Finding[] = externalLinks
      .filter((l) => broken.has(l.url))
      .map((l) => ({ kind: 'external', severity: 'error', pageId: l.pageId, elementId: l.elementId, message: `Der Link „${l.url}“ ${broken.get(l.url)}.` }));
    return { checked: checked.length, skipped: urls.length - checked.length, findings };
  });
}
