import { createHmac } from 'node:crypto';
import { defineExtension } from '@mediend/server/extension';

/**
 * Schickt bei Änderungen einen signierten POST an eine URL –
 * z. B. einen Deploy-Hook von Vercel/Netlify, damit das Frontend neu gebaut wird.
 */
export default defineExtension({
  name: 'webhooks',
  title: 'Webhooks',
  version: '1.0.0',
  description: 'Benachrichtigt externe Dienste (z. B. Deploy-Hooks), wenn Seiten veröffentlicht, geändert oder gelöscht werden.',
  author: 'Mediend',
  settings: [
    { key: 'url', label: 'Webhook-URL', type: 'text', placeholder: 'https://api.vercel.com/v1/integrations/deploy/…', required: true },
    { key: 'secret', label: 'Signatur-Secret', type: 'text', secret: true, help: 'Wird als HMAC-SHA256 im Header X-Mediend-Signature mitgeschickt.' },
    {
      key: 'events',
      label: 'Auslösen bei',
      type: 'select',
      multiple: true,
      options: [
        { value: 'publish', label: 'Veröffentlichen' },
        { value: 'unpublish', label: 'Zurückziehen' },
        { value: 'update', label: 'Jeder Änderung an Seiten' },
        { value: 'delete', label: 'Löschen' },
      ],
    },
  ],
  setup(ctx) {
    interface Settings {
      url?: string;
      secret?: string;
      events?: string[];
    }

    async function send(event: string, payload: Record<string, unknown>) {
      const settings = ctx.settings<Settings>();
      if (!settings.url || !/^https?:\/\//.test(settings.url)) return;
      if (!(settings.events ?? ['publish']).includes(event)) return;

      const body = JSON.stringify({ event, ...payload, sentAt: new Date().toISOString() });
      const headers: Record<string, string> = { 'content-type': 'application/json', 'user-agent': 'Mediend-Webhooks/1.0' };
      if (settings.secret) {
        headers['x-mediend-signature'] = `sha256=${createHmac('sha256', settings.secret).update(body).digest('hex')}`;
      }
      try {
        // Weiterleitungen nicht folgen: Ein Hook-Ziel soll die Anfrage nicht auf interne Adressen umlenken können
        const res = await fetch(settings.url, { method: 'POST', headers, body, redirect: 'manual', signal: AbortSignal.timeout(8000) });
        await res.body?.cancel().catch(() => {});
        ctx.log.info({ event, status: res.status }, 'Webhook gesendet');
      } catch (err) {
        ctx.log.warn({ err, event }, 'Webhook fehlgeschlagen');
      }
    }

    ctx.on('page:afterPublish', ({ page, path }) => send('publish', { page: { id: page.id, title: page.title, path } }));
    ctx.on('page:afterUnpublish', ({ page, path }) => send('unpublish', { page: { id: page.id, title: page.title, path } }));
    ctx.on('page:afterUpdate', ({ page }) => send('update', { page: { id: page.id, title: page.title } }));
    ctx.on('element:afterSave', ({ element }) => send('update', { element: { id: element.id, pageId: element.pageId } }));
    ctx.on('page:afterDelete', ({ page }) => send('delete', { page: { id: page.id, title: page.title } }));
  },
});
