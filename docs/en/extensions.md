---
title: Extensions
description: Add content types, routes, backend areas, permissions, scheduled tasks and event hooks to Elysium CMS with a TypeScript extension.
updated: 2026-12-24
---

## What an extension is

An extension adds features to Elysium CMS that go beyond maintaining content: its own content types and record types, API routes, areas in the admin, permissions, settings, scheduled tasks and reactions to events. It is a folder in `extensions/` with an `index.ts`:

```ts
import { defineExtension } from '@elysium/server/extension';

export default defineExtension({
  name: 'hello-world',
  title: 'Hello World',
  version: '1.0.0',
  setup(ctx) {
    ctx.on('page:afterPublish', ({ path }) => ctx.log.info(`${path} is live`));
  },
});
```

- `name` is the folder name: lower-case letters, digits and hyphens. It must be unique.
- The entry file is `index.ts`, `index.mjs` or `index.js`. Folders whose name starts with `.` or `_` are skipped.
- The folder is `./extensions` in the project; `ELYSIUM_EXTENSIONS_DIR` points elsewhere.

> **Warning:** Extensions run on the server with full rights. Only install extensions you trust.

## Turn extensions on and off

Extensions are managed under **Settings → Extensions**, with the permission "Manage extensions". The tab **Installed** lists every extension found, with a switch, its settings and what it brings along (content types, events, routes, permissions).

- An extension you put into the folder by hand appears after the next server start, **switched off**. Turn it on under **Installed**.
- Turning an extension on or off takes effect without a restart. `setup()` runs at start for every extension found, also for switched-off ones; what it registers only runs while the extension is on.
- **Uninstall** (trash icon) switches the extension off at once, moves its folder to `extensions/.papierkorb/` and deletes its settings. Content that uses its types stays stored. To bring it back, move the folder back.
- Changing an extension's settings or running its tasks by hand needs "Manage extensions" plus the permissions the extension registers itself.

## Bundled extensions

| Folder | What it does |
| --- | --- |
| `forms` | Forms built in the admin, placed on pages with the "Form" element, submissions in the admin, by email or to a URL. See [Forms](forms.md). |
| `ai-pages` | The page assistant and the help assistant. See [AI assistant](ai-assistant.md). |
| `webhooks` | Sends a signed POST to one URL when pages change. See [Webhooks](#webhooks). |
| `reading-time` | A small example: adds `readingTime` to every delivered page, brings the content type "Zitat" (quote) and the route `GET /api/ext/reading-time/stats`. |

## Have the AI write one

Under **Settings → Extensions → Create your own**, administrators can describe in their own words what is missing, for example "A list of events that I manage in the admin and can show on the website". The AI writes the extension; nothing runs until you approve it.

1. Describe what the extension should do and click **Write draft**. This usually takes a few minutes; you can leave the page.
2. Read what it can do. The server reads this list from the code itself, not from the AI's description: for example whether it sends email, contacts other servers, deletes content or can be reached from the internet without signing in. Points marked with a warning sign deserve a close look. **View code** shows the whole file.
3. If something should be different, say so under **Should something be different?** and get a new version.
4. Click **Approve …** and enter your current password. The extension is written to `extensions/<name>/index.mjs`, installed and switched on. A list shows what is left to do, such as adding a form to your website.

What protects you:

- The server checks the code before you see it. Code that reaches for files, the database, programs, environment variables or other packages is rejected, and so is code the check cannot follow.
- You approve exactly the version you read. If the draft has changed since, the server asks you to look again.
- The check reads the code; it cannot tell how long the code will run. A loop that never ends would block the server until you restart it without the extension.
- While it runs, an approved extension gets only the data of a request and can answer only with data (JSON). This depends on the first line of the file, `// elysium:checked`; leave it in place.
- Only administrators can use this, and every installation is recorded in the activity log.

The check does not replace your own judgement: an approved extension still runs on your server and can do everything in its list. If you are unsure, ask someone who programs to look over the code.

The AI features must be turned on ([AI assistant](ai-assistant.md#turn-it-on)). Your description and the names of your content types and extensions are sent to the provider. Drafts are kept for 24 hours and are lost when the server restarts. In production, installing from the admin is off, as described below: download the file and add it to your deployment.

## Create one in the admin

Under **Settings → Extensions → Create your own**, the section **Scaffold to write it yourself** gives you a starting point in three steps:

1. Enter a title. The folder name follows the title until you change it.
2. Choose with switches what it starts with: **Your own area in the backend with its own records**, **Custom content element**, **React to events**, **Settings in the backend**.
3. Click **Create extension**.

Elysium CMS writes `extensions/<name>/index.ts` itself from the checked inputs and installs and switches on the extension. During development (`npm run dev`) the server restarts and the new area appears in the menu. At the end of the generated file is a cheat sheet of everything else the API offers.

Because extensions run with full rights, this is tightly limited: only administrators can use it, the server never accepts code from the browser (a draft by the AI stays on the server; the browser only names the version you approve), and existing files are never overwritten. In production it is off until you set `ELYSIUM_ALLOW_SCAFFOLD=true`; there, **Instead of creating: download index.ts** gives you the file for your deployment. In the Docker image creating does not work even with `ELYSIUM_ALLOW_SCAFFOLD=true`: the program files, the extension folder included, belong to another user, and only `/data` is writable. Download `index.ts` instead and build your extension into your own image (see [Running in production](production.md#docker-in-production)).

## A complete example

This extension collects newsletter sign-ups through a public endpoint, stores them as records, sends an email to a configurable address and lists the sign-ups in its own area in the admin. Save it as `extensions/newsletter/index.ts`:

```ts
import { defineExtension } from '@elysium/server/extension';

export default defineExtension({
  name: 'newsletter',
  title: 'Newsletter',
  version: '1.0.0',
  description: 'Collects newsletter sign-ups and lists them in the admin.',
  settings: [{ key: 'notifyEmail', label: 'Notify this address', type: 'text', placeholder: 'team@example.com' }],

  setup(ctx) {
    // Storage: a record type that is managed in this extension's own area
    ctx.registerRecordType({
      key: 'subscriber',
      name: 'Subscriber',
      icon: 'Envelope',
      menu: false, // not listed under "Records"
      delivery: 'pages', // never delivered on its own by the delivery API
      fields: [{ key: 'email', label: 'Email', type: 'text', required: true, maxLength: 200 }],
    });

    const manage = ctx.registerPermission('manage', 'Manage subscribers');

    // Public endpoint: POST /api/ext/newsletter/subscribe  { "email": "…" }
    ctx.routes((app) => {
      app.post('/subscribe', { config: { rateLimit: { max: 5, timeWindow: '1 minute' } } }, async (req, reply) => {
        const email = String((req.body as { email?: unknown } | null)?.email ?? '').trim();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
          return reply.code(422).send({ message: 'Please enter a valid email address.' });
        }
        ctx.content.records.create('subscriber', { email });

        const to = ctx.settings<{ notifyEmail?: string }>().notifyEmail?.trim();
        if (to && ctx.mail.available()) {
          await ctx.mail
            .send({ to, subject: 'New subscriber', text: `${email} signed up for the newsletter.` })
            .catch((err) => ctx.log.warn({ err }, 'Newsletter: notification failed'));
        }
        return { ok: true };
      });
    });

    // Backend area: menu item "Subscribers" for people with the permission above
    ctx.registerBackendModule({
      key: 'subscribers',
      label: 'Subscribers',
      icon: 'Envelope',
      permission: manage,
      view: () => {
        const list = ctx.content.records.list('subscriber');
        return {
          title: 'Subscribers',
          blocks: [
            { type: 'stats', items: [{ label: 'Total', value: list.length }] },
            {
              type: 'table',
              columns: [{ key: 'email', label: 'Email' }],
              rows: list.map((r) => ({ id: r.id, email: String(r.data.email) })),
              rowActions: [{ action: 'remove', label: 'Remove', danger: true, confirm: 'Remove this subscriber?' }],
              empty: 'No sign-ups yet.',
            },
          ],
        };
      },
      actions: {
        remove: ({ row }) => {
          // `row` comes from the browser: only touch entries of this extension
          const entry = ctx.content.records.get(Number(row));
          if (!entry || entry.type !== 'subscriber') throw ctx.reject('This entry no longer exists.');
          ctx.content.records.delete(entry.id);
          return { message: 'Removed.' };
        },
      },
    });
  },
});
```

Notes on the example:

- After a server start, turn it on under **Settings → Extensions → Installed**, then give a role the new permission "Manage subscribers" (key `ext.newsletter.manage`).
- Routes are mounted under `/api/ext/<name>/`, so the endpoint is `POST /api/ext/newsletter/subscribe`. A route without a `preHandler` is public – limit it, as here with `rateLimit`.
- `delivery: 'pages'` keeps the email addresses out of the delivery API: records of this type are not available at `/api/delivery/records/subscriber`, not as a list and not in search.
- The settings field appears as a form under **Installed**. `ctx.settings()` always returns the current values.
- `ctx.reject('…')` shows the message to the person in the admin.

## The extension API

`setup(ctx)` receives the context. Register hooks, routes, types, areas and tasks there – nothing else.

| In code | What it is for |
| --- | --- |
| `settings: [...]` + `ctx.settings()` | A settings form in the admin. Fields are the same as in content types. `secret: true` makes a top-level text field a password field that never leaves the server in plain text; `secretFor: ['via', 'baseUrl']` asks for the secret again when those settings change. Without `secretFor`, any other changed setting asks for it again, unless an administrator saves. |
| `ctx.registerContentType({ key, name, fields })` | A content element defined in code; read-only in the admin |
| `ctx.registerRecordType({ key, name, fields, menu, delivery })` | A record type, for example as storage. `menu: false` hides it from **Records**; `delivery: 'pages'` delivers entries only as references from page elements. |
| `ctx.registerPermission(key, label)` | A permission for roles; returns the full key `ext.<name>.<key>` |
| `ctx.routes((app, { guard, pageAllowed, deliveryAccess }) => …)` | Fastify routes under `/api/ext/<name>/`. `guard('perm')` as `preHandler` requires sign-in and permissions; `pageAllowed(req, pageId)` respects page areas; `deliveryAccess(req)` is `true` when the request could read the delivery API, by the same rules (public delivery, a token the delivery API accepts, or a signed-in user who may view pages) – for public routes that should be open only where delivery is. |
| `ctx.serveFiles('ui')` | Serves `extensions/<name>/ui/…` at `/api/ext/<name>/ui/…` to signed-in users |
| `ctx.registerBackendModule({ key, label, icon, permission, view, actions })` | An area in the admin (see below) |
| `ctx.registerDashboardWidget({ key, title, description, size, permission, view })` | A widget people can add to their overview: stats, text or a table, and an optional link |
| `ctx.registerEditorAction({ key, target, label, hint, input, purpose, run })` | An entry in the page's **Assistant** menu (`target: 'page'`) or on each element (`target: 'element'`). `run({ user, pageId, elementId, input })` returns a message; the editor reloads the page. "Edit pages & content" and the page area are always checked. |
| `ctx.on(event, handler)` | React after something happened |
| `ctx.before(event, handler)` | Check or change something before it is saved, published or deleted |
| `ctx.transform(name, handler)` | Change delivered JSON or an import file |
| `ctx.schedule({ key, label, everyMinutes, run })` | A recurring task |
| `ctx.content` | Read and write content with the same checks as the admin |
| `ctx.mail` | Send email through the email setup |
| `ctx.post(url, body)`, `ctx.get(url)`, `ctx.request(url, options)` | Outgoing requests to addresses set in the admin |
| `ctx.db`, `ctx.log` | The database (interface of better-sqlite3, also with [MySQL and MariaDB](database.md#for-extensions)) and the logger |

### Backend areas

`view()` returns `{ title, description, blocks }` and is rendered in the admin's own design – no frontend code needed. The menu item appears among the extension areas.

| Block | Shows |
| --- | --- |
| `{ type: 'stats', items }` | Key figures |
| `{ type: 'text', text, tone }` | A note; `tone` is `info`, `success` or `warning` |
| `{ type: 'table', columns, rows, rowActions, details, empty, paging }` | A table. Each row needs an `id`. `_to` on a row links the first column to an admin path; `_details` (up to 40 label/value pairs) makes the row open a window with the details. For long lists, `paging: { page, pages }` shows previous/next buttons below the table; `view({ user, listPage })` then gets the page that is open (1 = first), also after an action. |
| `{ type: 'form', action, fields, values, submitLabel }` | A form with the same field types as content types. Values arrive checked against the fields. |
| `{ type: 'actions', items }` | Buttons. An item with `action` calls `actions[action]`; an item with `to` (for example `{ to: '/records/notiz/new', label: 'New note' }`) leads to another place in the admin. Only admin paths are allowed. An optional `row` is passed to the action as `row`, so a button can apply only to what was on screen. |

- **Tabs:** return `tabs: [{ key, label, blocks, badge }]` instead of, or in addition to, `blocks`. The open tab is part of the address (`?tab=<key>`). Leave out tabs a person should not see; with one tab, no tab bar is shown.
- **Actions:** `actions: { name: ({ values, row, user }) => … }`. Return `{ message }` to show a message, or `throw ctx.reject('…')`. `row` comes from the browser – check that it belongs to your extension.
- **Permissions:** `permission` is one permission or a list (any of them is enough). Without it, every signed-in person sees the area; then check inside with `user.can(…)`. `user.pageAllowed(pageId)` checks page areas.
- **Long jobs:** start the work in the background and return at once. With `refresh: 3`, the view reloads quietly every three seconds.
- **Own page:** `ctx.registerBackendModule({ key, label, page: '/ui/index.html' })` together with `ctx.serveFiles('ui')` embeds your own HTML and JavaScript.

### Events and guards

After-events (`ctx.on`): `page:afterCreate`, `page:afterUpdate`, `page:afterPublish`, `page:afterUnpublish`, `page:afterMove`, `page:afterDelete`, `element:afterSave`, `element:afterDelete`, `media:afterUpload`.

Guards (`ctx.before`): `element:beforeSave` and `record:beforeSave` may return changed data; `element:input` receives the data of an element as it was sent, before checking – also for translations and global blocks – and may carry values of removed fields over into today's fields; `page:beforePublish`, `page:beforeDelete`, `record:beforeDelete` and `record:beforeUnpublish` may refuse.

```ts
ctx.before('element:beforeSave', ({ type, data }) => {
  if (type === 'hero' && !data.image) throw ctx.reject('A hero needs an image.');
});
```

- Only `throw ctx.reject('…')` refuses. A programming error in a handler is logged and does not block editors.
- Guards apply to the admin, the [MCP server](mcp.md) and to writes of other extensions through `ctx.content` (for example the AI assistant). `ctx.content` is synchronous, so it cannot wait for an `async` guard and refuses the write. Write guards without `async` if they should also apply there.

### Transforms

| Transform | Changes |
| --- | --- |
| `delivery:page` | Every delivered page, before it goes out as JSON. The second argument tells you whether it is a preview. |
| `delivery:navigation` | The navigation tree |
| `import:bundle` | An export file before it is imported – to bring data of older versions of your extension into today's shape. The result is checked like any import. |

```ts
ctx.transform('delivery:page', (page) => ({ ...page, campaign: 'spring' }));
```

### Content API

`ctx.content` reads and writes with the same checks as the admin, instead of raw SQL. Pass `{ userId }` where you act on behalf of a person.

| Area | Methods |
| --- | --- |
| `pages` | `list`, `get`, `path`, `create`, `update` (title and SEO), `delete` (to the trash) |
| `elements` | `forPage`, `published`, `isPublic`, `create`, `update`, `move`, `delete`, `snapshot`, `restore` |
| `records` | `list`, `get` (working copy), `published`, `create`, `update`, `publish`, `unpublish`, `delete` |
| `media` | `get`, `list`, `folders`, `usage`, `upload` (optionally into a folder such as `{ folder: 'Team/Portraits' }`), `delete` |
| `contentTypes` | `list`, `create`, `delete` |
| `translations` | `languages`, `page`, `elements`, `outdated`, `setPage`, `setElement` |
| `trash` | `restore` |

Writes through `ctx.content` run the guards of other extensions and fire the usual after-events; the writing extension's own handlers are skipped.

### Scheduled tasks

```ts
ctx.schedule({ key: 'cleanup', label: 'Delete old entries', everyMinutes: 24 * 60, run: () => { /* … */ } });
```

A task runs only while the extension is on. Its last run and a **Run now** button are shown under **Installed**.

### Sending email

```ts
if (ctx.mail.available()) {
  await ctx.mail.send({
    to: 'team@example.com',
    subject: 'New request',
    text: 'A new request came in.\n\nName: Bea',
    replyTo: 'bea@example.org',
    lang: ctx.mail.lang('team@example.com'),
    link: { url: ctx.mail.adminUrl('/ext/newsletter/subscribers')!, label: 'Open' },
  });
}
```

- `available()` is true when sending is set up and switched on. Offer features that send mail only then.
- `to` is one address or a list of up to 10; several recipients get one shared email. Blank lines in `text` separate paragraphs; everything is escaped (no HTML). `link` becomes a button (only `http://` and `https://`). `replyTo` is exactly one address.
- `lang(email)` returns the interface language of the account with that address, otherwise the site's default language if it is an interface language, otherwise English. `adminUrl('/path')` returns a link into the admin, or `null` while no address for links is set.
- At most 60 emails per hour per extension. Above that, when sending is off or not set up, during an update's trial run and when the mail server refuses, `send` throws a `MailError` with a readable message.

Setting up email is described in [Email](email.md).

### Outgoing requests

For addresses someone enters in the admin, use `ctx.post`, `ctx.get` or `ctx.request` instead of `fetch`. They do not reach internal addresses in production (unless `ELYSIUM_WEBHOOKS_ALLOW_PRIVATE=true`) and do not follow redirects.

- `ctx.post(url, body)` sends data; objects go as JSON.
- `ctx.get(url)` reads a page, at most 2 MB.
- `ctx.request(url, { method, headers, body, timeoutMs, maxBytes, allowLoopback })` sends a `GET` or `POST` and returns the answer. The timeout is 30 seconds by default and at most 10 minutes; it reads 2 MB by default and at most 10 MB. `allowLoopback` allows a service on the same machine in production, but only when the address literally says `localhost`, `127.x.x.x` or `[::1]`.

## Updates and your own extensions

Updates never replace your own extensions in `extensions/`. If a new version brings an extension with the same folder name as one of yours, the update stops before changing anything and names it. Give your extension a different name (folder and `name`), switch it on again under **Settings → Extensions**, and update again. See [Updating](updating.md).

Until 1.0, an update may change the extension interface; the release notes say when your extensions need an adjustment.

## Webhooks

Webhooks tell another service that something changed – typically your host's build hook after "page published". Elysium CMS has two ways to send them.

### Webhooks under API access

The built-in webhooks live under **Settings → API access**, section **Webhooks**, and need the permission "Change settings". Click **Create webhook**, enter a name and an address, choose the events and save.

Events: page published, unpublished, created, changed (title, slug, properties), moved or deleted; element saved or deleted; file uploaded.

```http
POST https://api.example.com/build-hook
Content-Type: application/json
X-Elysium-Event: page:afterPublish
X-Elysium-Delivery: 5f0c…
X-Elysium-Signature: sha256=<HMAC-SHA256 of the body with the webhook's secret>

{ "event": "page:afterPublish", "sentAt": "2026-12-02T06:48:56.000Z",
  "data": { "page": { "id": 6, "title": "Contact", "slug": "contact", "kind": "page", "status": "published" }, "path": "/contact" } }
```

- Each webhook gets its own **Secret** (starting with `whsec_`). Check the signature on the receiving side:

```js
import { createHmac, timingSafeEqual } from 'node:crypto';

const expected = 'sha256=' + createHmac('sha256', secret).update(rawBody).digest('hex');
const valid = signature.length === expected.length && timingSafeEqual(Buffer.from(signature), Buffer.from(expected));
```

- Delivery runs in the background; saving in the admin does not wait. Each request times out after 10 seconds. Without an answer, or with a 5xx or 429 status, Elysium CMS tries twice more, after 2 and 15 seconds.
- Redirects are not followed – enter the final address. In production, internal addresses are blocked unless `ELYSIUM_WEBHOOKS_ALLOW_PRIVATE=true`.
- **Send test message** sends a `ping` at once. The **Delivery log** shows the last 50 messages per webhook with result and duration.
- A webhook can be switched off without deleting it. Up to 30 webhooks are possible.

### The `webhooks` extension

The bundled `webhooks` extension is a simpler variant with one address in its settings: **Webhook URL**, an optional **Signing secret** (sent as HMAC-SHA256 in `X-Elysium-Signature`) and **Trigger on** – publish, unpublish, every change to pages, delete (publish only, if nothing is chosen). It sends `{ "event": "publish", "page": { "id", "title", "path" }, "sentAt" }` once, without retries; results go to the server log. For several addresses, retries and a delivery log, use the webhooks under **API access**.
