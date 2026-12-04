# Elysium CMS

**A headless CMS for editors who are not developers – and for developers who want a simple API.**

![Visual editing: click a headline on your own website and type](docs/images/visual-editing.gif)

Elysium CMS gives editors a page tree, reusable content elements and a visual editor that works right inside your own website. Your frontend fetches each page as plain JSON:

```
GET https://cms.example.com/page/products   →   the page "Products" as JSON
```

It is built with TypeScript (Fastify, SQLite, Vue 3) and runs as a single Node.js process – no external database, no cloud service required.

### Built with AI in mind

Elysium CMS was designed from the start for a world where people and AI work on content together:

- **AI agents are first-class users.** The built-in MCP server lets Claude, Cursor or your own agent read and edit content – with exactly the permissions of the user who created the token, and every change in the activity log.
- **Content is structured, never HTML soup.** Pages, elements and rich text are plain JSON with typed fields, so models can read and write them reliably.
- **AI where editors need it:** create or revise pages from a plain-language request, fill single elements, translate a page, an element or the whole site – always as a proposal you confirm or undo.
- **Your choice of provider:** Claude Code or Codex on your server (no API key), or Anthropic, OpenAI, Google Gemini or any OpenAI-compatible service. Without AI, everything works just the same.

> **Status: beta – ready for production use.** Elysium CMS is covered by tests, security-hardened and backs itself up daily. It is still young: until 1.0, updates may contain breaking changes, so read the release notes before updating and keep backups.

---

## Features

**Content**
- Page tree with drag & drop, folders, links, scheduling ("online from / until") and per-environment pages (Live, Staging, Dev)
- Content elements you define yourself – text, rich text, images, links, selects, repeaters, nested elements, references to records
- Records (collections such as news, team members, products) with their own delivery endpoints
- Working copy vs. live version: save without publishing, discard, version history and restore
- Templates and global blocks (edit once, update everywhere), publications (publish several pages together, now or on a date), "publish all"
- Media library with folders, alt texts, focal point, on-the-fly image sizes and usage tracking
- Trash, redirects, sitemap and robots.txt, full-text search, quality check (broken links, missing details)

| Visual editing | Page editor with translations |
| --- | --- |
| ![The visual editor shows your real website next to the page tree](docs/images/visual-editor.png) | ![The page editor with AI translation and a live preview of each element](docs/images/page-editor.png) |

**Editing**
- Visual editing: your real website in the editor – click a text and type, add/move/delete elements in place
- Comments and presence ("who else is on this page")
- Multilingual content: translate pages, elements and global blocks; show elements only in certain languages; get notified when the original changed after translating
- Admin interface in eight languages (Deutsch, English, Français, Español, Italiano, Nederlands, 中文, 日本語), chosen per user

**AI (optional)**
- Page assistant: create and revise pages from a plain-language request, import an existing website, fill single elements, translate a page, a single element or the whole site
- Works with Claude Code or Codex on the server (no API key), or with an API key for Anthropic, OpenAI, Google Gemini or any OpenAI-compatible provider (Mistral, OpenRouter, Ollama …)
- Help assistant that answers questions about the backend
- MCP server: let AI agents (Claude, Cursor, your own) read and edit content with the permissions of a user

**Operations**
- Roles and permissions, page areas (restrict a role to parts of the tree), optional 2FA and passkeys
- Cookie-free visitor statistics, webhooks, live updates (Server-Sent Events)
- Automatic daily backups, export/import, CLI for installation and recovery
- Extensions: add content types, routes, backend areas, permissions, scheduled tasks and event hooks in TypeScript

---

## Requirements

- **Node.js 22** or newer
- macOS, Linux or Windows
- No database server – Elysium CMS uses SQLite (a single file in `data/`)

---

## Installation

### Option 1: Installer (recommended)

```bash
npx --allow-git=all github:Schneewittchelchen/elysium-cms my-site
```

`--allow-git=all` is needed because npm 12 and newer only install packages straight from GitHub when you allow it.

The installer asks for the site name, port, frontend URLs (optional), your admin account, whether to add example pages, and which bundled extensions to turn on. It then copies the project into `my-site`, installs dependencies, builds the admin interface, sets up the database and – if you like – starts Elysium CMS and opens it in your browser.

Unattended (CI, servers):

```bash
npx --allow-git=all github:Schneewittchelchen/elysium-cms my-site --config install.json --no-start
```

```json
{
  "site": { "name": "My Website", "frontends": [{ "name": "Live", "url": "https://www.example.com" }] },
  "port": 4000,
  "admin": { "name": "Ada Admin", "email": "ada@example.com", "password": "at-least-10-characters" },
  "demoContent": true,
  "extensions": ["forms"]
}
```

### Option 2: Clone the repository

```bash
git clone https://github.com/Schneewittchelchen/elysium-cms.git
cd elysium-cms
npm install
npm run dev
```

On first start the server console prints a link to the setup wizard (the console messages are in German), for example:

```
  Öffne den Installations-Wizard:
  http://localhost:5173/admin/install?token=Xy3…
```

The token protects the installation – nobody who stumbles upon the URL can make themselves admin. It expires once setup is done. You can also install from the terminal with `npm run cli -- install`.

| Process | URL | Purpose |
| --- | --- | --- |
| Server | http://localhost:4000 | Delivery API and admin API |
| Admin (Vite) | http://localhost:5173/admin/ | Admin interface with hot reload |

To start over, stop the server and delete the `data/` folder.

---

## Using it

Open `http://localhost:4000/admin/` (or `:5173/admin/` during development) and sign in.

The admin interface has built-in documentation for editors and developers (under **Info → Documentation**, in all eight interface languages). A detailed technical reference in German lives in [`docs/referenz.md`](docs/referenz.md).

---

## Connecting your frontend

Every published page is available at `/page` plus its path:

```bash
curl http://localhost:4000/page              # home page
curl http://localhost:4000/page/products     # "Products"
curl http://localhost:4000/page/en/products  # English version
```

The response contains the page with its resolved elements (images with absolute URLs and sizes, links with current paths, rich text as structured JSON – never HTML), breadcrumbs, child pages and the navigation.

| Endpoint | Returns |
| --- | --- |
| `GET /page/<path>` | A page by path |
| `GET /api/delivery/pages/:id` | A page by ID |
| `GET /api/delivery/navigation` | The navigation tree |
| `GET /api/delivery/routes` | Every path in every language – for static site generation |
| `GET /api/delivery/records/:type` | Published records of a collection |
| `GET /api/delivery/redirects` | All redirects |
| `GET /api/delivery/types.ts` | TypeScript types generated from your content types |
| `GET /api/delivery/events` | Live updates (Server-Sent Events) |
| `GET /sitemap.xml`, `GET /robots.txt` | Generated automatically |

Published pages are public by default; you can require a token under **Settings → API access**. Preview tokens also return drafts.

**Optional scripts for your website**

```html
<!-- Visual editing: lets the editor show and edit your real site -->
<script src="https://cms.example.com/bridge.js"></script>
<section data-elysium-element="42">
  <h2 data-elysium-field="headline">…</h2>
</section>

<!-- Live updates: react when a page is published -->
<script src="https://cms.example.com/live.js"></script>

<!-- Cookie-free visitor statistics -->
<script src="https://cms.example.com/visits.js" defer></script>
```

Details for each are in the built-in documentation (**Connect the website** and **Visual editor & preview**).

---

## Running in production

```bash
npm install
npm run build                                   # builds the admin interface
NODE_ENV=production HOST=127.0.0.1 PORT=4000 npm start
```

One process serves everything: the admin at `/admin/`, pages at `/page/…`, the API at `/api/` and uploads at `/uploads/`. Put it behind a reverse proxy with HTTPS (Caddy, nginx, Traefik) and set `ELYSIUM_TRUST_PROXY` so cookies are marked secure and client IPs are detected correctly.

Settings can live in a `.env` file in the project folder; it is loaded on start.

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `4000` | Server port |
| `HOST` | `127.0.0.1` | Bind address (local only by default) |
| `ELYSIUM_PUBLIC_URL` | – | Public URL of the backend, e.g. `https://cms.example.com` – set it in production |
| `ELYSIUM_TRUST_PROXY` | `false` | `true` for proxies on the same machine or private network, or a list of proxy addresses |
| `ELYSIUM_DATA_DIR` | `./data` | Database, uploads and backups |
| `ELYSIUM_EXTENSIONS_DIR` | `./extensions` | Extension folder |
| `ELYSIUM_INSTALL_TOKEN` | random | Fixed token for the setup wizard |
| `ELYSIUM_ALLOW_SCAFFOLD` | dev: on, prod: off | Allow creating extension skeletons from the admin |
| `ELYSIUM_CLAUDE_BIN`, `ELYSIUM_CODEX_BIN` | auto | Path to Claude Code / Codex for the AI features |
| `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY` | – | API keys (alternatively set in the admin under **Settings → AI**) |
| `LOG_LEVEL` | `info` | `debug`, `warn`, … |

**Backups:** Elysium CMS backs itself up daily to `data/backups/` (database and uploads, last 7 kept, each one verified). Copy that folder to another machine regularly – local backups do not protect against a failed server.

```bash
npm run cli -- backup            # back up now, e.g. before an update
npm run cli -- backups           # list backups
npm run cli -- restore <name>    # restore (with the server stopped)
npm run cli -- reset-password    # locked out? reset a password
npm run cli -- help              # all commands
```

---

## Extensions

An extension is a folder in `extensions/` with an `index.ts`:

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

Extensions can add content types, HTTP routes, backend areas with their own records, permissions, settings, dashboard widgets, editor actions and scheduled tasks. New extensions can be scaffolded from the admin (**Settings → Extensions → Create your own**).

Bundled: **forms** (form element with submissions), **webhooks**, **reading-time** (small example) and **ai-pages** (the AI page assistant).

Extensions run with full rights on the server – only install extensions you trust.

---

## Development

```bash
npm run dev         # server and admin with hot reload
npm test            # server tests (Vitest)
npm run typecheck   # TypeScript for server and admin
```

```
server/      Fastify app: content, delivery, auth, extensions, CLI (TypeScript)
admin/       Admin interface (Vue 3, Tailwind CSS 4)
  i18n/      Build step that makes the German UI texts translatable
  src/locales/  Dictionaries for the interface languages
extensions/  Bundled extensions
packages/create-elysium-cms/   The installer
docs/        Detailed reference (German)
```

The admin interface is written in German; a Vite plugin makes its texts translatable at build time. After changing UI texts, `npm run i18n -- --missing` (in `admin/`) lists texts that have no translation yet. Missing translations fall back to German.

---

## Contributing

Issues and pull requests are welcome. Please run `npm test` and `npm run typecheck` before opening a pull request, and keep changes focused.

## Security

Please do not report security issues in public issues – see [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE) © 2026 Nico Pabst. You may use, change and distribute Elysium CMS, also commercially, as long as the license notice – including the link to this repository – is kept. It comes without warranty.

### Name and logo

"Elysium CMS" and the Elysium logo identify the official project. The license covers the code, not the name: if you publish a modified version, give it a different name and logo. Saying that it is *based on Elysium CMS* (with a link to this repository) is welcome.

### Spread the word

Not required, but appreciated: if Elysium CMS powers your website, a small "Built with Elysium CMS" link or a ⭐ on GitHub helps the project grow. And if it saves you time, you can [buy me a coffee](https://buymeacoffee.com/schneewittelchen) ☕

Elysium CMS uses open-source dependencies under their own licenses (MIT, ISC, Apache-2.0, BSD, OFL-1.1 for the bundled fonts, LGPL-3.0 for the image library libvips used by sharp). An overview is shown in the admin under **Info → License**.
