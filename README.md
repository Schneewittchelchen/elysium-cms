# Elysium CMS

[![Release](https://img.shields.io/github/v/release/Schneewittchelchen/elysium-cms?include_prereleases&label=release)](https://github.com/Schneewittchelchen/elysium-cms/releases)
[![Tests](https://img.shields.io/github/actions/workflow/status/Schneewittchelchen/elysium-cms/tests.yml?branch=main&label=tests)](https://github.com/Schneewittchelchen/elysium-cms/actions/workflows/tests.yml)
[![License: MIT](https://img.shields.io/github/license/Schneewittchelchen/elysium-cms)](LICENSE)
[![Docker](https://img.shields.io/badge/docker-ghcr.io-2496ED?logo=docker&logoColor=white)](https://github.com/Schneewittchelchen/elysium-cms/pkgs/container/elysium-cms)
[![Roadmap](https://img.shields.io/badge/roadmap-what's%20next-8250df)](https://github.com/users/Schneewittchelchen/projects/1)

**A headless CMS with AI built in – for editors who are not developers, and for developers who want a simple API.**

![Visual editing: click a headline on your own website and type](docs/images/visual-editing.gif)

Elysium CMS gives editors a page tree, reusable content elements and a visual editor that works right inside your own website – plus an AI assistant that drafts pages, fills elements, draws illustrations and translates the whole site, always as a proposal you confirm. Your frontend fetches each page as plain JSON:

```
GET https://cms.example.com/page/products   →   the page "Products" as JSON
```

It is built with TypeScript (Fastify, SQLite, Vue 3) and runs as a single Node.js process – no external database, no cloud service required.

### Built with AI in mind

Elysium CMS was designed from the start for a world where people and AI work on content together:

- **AI works for editors, not around them.** The assistant proposes, you decide: every change is shown as a plan or a draft first, and every step can be undone.
- **AI has exactly your rights.** It can only touch what the person using it may touch – the same roles and page areas apply, and every change lands in the activity log.
- **AI agents are first-class users.** The built-in MCP server lets Claude, Cursor or your own agent read and edit content through the same checks as the admin.
- **Content is structured, never HTML soup.** Pages, elements and rich text are plain JSON with typed fields, so models can read and write them reliably.
- **Your choice of provider:** Claude Code or Codex on your server (no API key), or Anthropic, OpenAI, Google Gemini or any OpenAI-compatible service (Mistral, OpenRouter, Ollama …). Without AI, everything works just the same.

What the AI can do is listed under [Features → AI](#features).

> **Status: beta – ready for production use.** Elysium CMS is covered by tests, security-hardened and backs itself up daily. Updates migrate your data automatically and switch back on their own if anything goes wrong. Until 1.0, an update may change the API or the extension interface – the release notes say when your frontend or own extensions need an adjustment.

---

## Features

**Content**
- Page tree with drag & drop, folders, links, scheduling ("online from / until") and per-environment pages (Live, Staging, Dev)
- Content elements you define yourself – text, rich text, images, links, selects, repeaters, nested elements, references to records
- Records (collections such as news, team members, products) with their own delivery endpoints
- Working copy vs. live version: save without publishing, discard, version history and restore
- Templates and global blocks (edit once, update everywhere), publications (publish several pages together, now or on a date; while a date is set, only people who may publish can change the pages and records in it), "publish all"
- Media library with folders, alt texts, focal point, on-the-fly image sizes and usage tracking; location data (GPS in EXIF and XMP) is removed from uploaded JPG, PNG, WebP and AVIF photos without re-encoding (images uploaded before 0.6.1 can be cleaned with `npm run cli -- strip-locations`)
- Trash, redirects, sitemap and robots.txt, full-text search, quality check (broken links, missing details)

| Visual editing | Page editor with translations |
| --- | --- |
| ![The visual editor shows your real website next to the page tree](docs/images/visual-editor.png) | ![The page editor with AI translation and a live preview of each element](docs/images/page-editor.png) |

**Editing**
- Visual editing: your real website in the editor – click a text and type, add/move/delete elements in place
- Comments and presence ("who else is on this page")
- Multilingual content: translate pages, elements and global blocks; show elements only in certain languages; get notified when the original changed after translating
- Admin interface in eight languages (Deutsch, English, Français, Español, Italiano, Nederlands, 中文, 日本語), chosen per user
- Guided tours for new users: a short walkthrough of the admin on the dashboard, and each area (pages, visual editing, building blocks, records, media, users) offers its own tour on the first visit – optional, switched off per user under **My account**

**AI** (optional – turn it on under **Settings → AI**)
- **Page assistant:** describe what you need in your own words ("a spring sale page with a hero, three product tiles and an FAQ, in English and German") – it plans the pages and elements, writes the texts and asks before it applies anything; it also revises existing pages
- **Take over an existing website:** give it an address and it rebuilds the pages and their content in Elysium
- **Right on the element:** *Fill with AI* writes a block's texts from a short brief or rewrites what's there – in the page editor and directly in the visual editor, in a small window where you clicked
- **Illustrations:** draws matching vector illustrations with alt texts and puts them into the media library and image fields
- **SEO:** fills in missing SEO titles and descriptions
- **Translation:** a single element, a whole page (including title, address and SEO) or the entire site in one go – only missing or outdated translations if you like; Elysium notices when the original changed after translating
- **Help assistant:** answers questions about the backend in plain language, with links to the right chapter of the built-in docs
- **MCP server for AI agents:** 27 tools for pages, elements, records, media and translations – Claude, Cursor or your own agent work with the permissions of the user who created the token
- **Providers:** requests to AI providers go through the same guard as webhooks (no redirects, no internal addresses in production); a local model is reached with an address that literally says `localhost`, e.g. `http://localhost:11434/v1`. A saved API key is only sent to the provider and address it was entered for

**Operations**
- Password reset and invitations by email: "Forgot password?" on the sign-in page, invite people instead of passing on a password, send someone a reset link from the user list – through a sending service (Resend, Brevo, Mailjet: paste one key) or any SMTP provider, set up under **Settings → Email** ([details](#email))
- Roles and permissions, page areas (restrict a role to parts of the tree; templates saved by area-restricted users and unpublished global blocks from other areas stay hidden – templates by users without an area restriction are shared with everyone, as before; area-restricted users' templates from before 0.6.1 are only visible to their creator and unrestricted users), optional 2FA and passkeys
- Cookie-free visitor statistics, webhooks, live updates (Server-Sent Events)
- One-click updates under **Settings → Update**: each release is verified, tried on a copy of your data and backed up first – if the new version doesn't come up, the previous one is back automatically
- Automatic daily backups, export/import, CLI for installation and recovery
- Extensions: add content types, routes, backend areas, permissions, scheduled tasks and event hooks in TypeScript

---

## Requirements

- **Node.js 22** or newer – or **Docker**
- macOS, Linux or Windows
- No database server – Elysium CMS uses SQLite (a single file in `data/`)

---

## Installation

### Option 1: Installer (recommended)

```bash
npx --allow-git=all github:Schneewittchelchen/elysium-cms my-site
```

`--allow-git=all` is needed because npm 12 and newer only install packages straight from GitHub when you allow it.

The installer asks for the site name, port, whether to add a ready-made website (see [Website starters](#website-starters)), frontend URLs (optional), your admin account, whether to add example pages, and which bundled extensions to turn on. It then downloads the latest released version, checks it against its checksum, unpacks it into `my-site`, installs dependencies, sets up the database and – if you like – starts Elysium CMS and opens it in your browser. The release package comes with the admin interface already built and with a list of its files (`.elysium/manifest.json`), which the update assistant uses later.

If no release package can be downloaded (offline, GitHub's rate limit, or no release published yet), the installer says so and offers to install the version it was delivered with instead (unattended: it does so automatically, with a warning). That works the same; only the first update can't tell whether program files were changed by hand. `--from-source` skips the download and installs the delivered version right away (for development).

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
  "extensions": ["forms"],
  "starter": "nuxt"
}
```

`starter` is optional: `nuxt`, `next`, `react`, `vue` or `angular` adds a ready-made website in `my-site-frontend`.

### Option 2: Docker

```bash
curl -O https://raw.githubusercontent.com/Schneewittchelchen/elysium-cms/main/docker-compose.yml
docker compose up -d
docker compose logs elysium    # shows the link to the setup wizard
```

The image (`ghcr.io/schneewittchelchen/elysium-cms`, for amd64 and arm64 – Raspberry Pi and most NAS included) runs Elysium CMS as an unprivileged user and keeps the database, uploads and backups in the volume `elysium-data` (`/data` in the container). Open the link from the logs, create your admin account, done. Set `ELYSIUM_PUBLIC_URL` in `docker-compose.yml` to the address people use to reach the CMS.

Without Compose:

```bash
docker run -d --name elysium -p 4000:4000 -v elysium-data:/data \
  -e ELYSIUM_PUBLIC_URL=http://localhost:4000 ghcr.io/schneewittchelchen/elysium-cms:latest
```

To build the image yourself from a clone: `docker build -t elysium-cms .`

### Option 3: Clone the repository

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

Unsaved changes in an editor are not lost without asking: closing or reloading the tab makes the browser ask first, and if your sign-in expires meanwhile, the page stays as it is and offers to sign in again in a new tab, so you can come back and save.

The admin interface has built-in documentation for editors and developers (under **Info → Documentation**, in all eight interface languages). A detailed technical reference in German lives in [`docs/referenz.md`](docs/referenz.md).

---

## Website starters

You don't have to start your website from an empty folder. Elysium CMS comes with five starters that show every page, the navigation and all content elements of a fresh installation – and work with visual editing out of the box:

| Starter | Built with | Rendering |
| --- | --- | --- |
| `nuxt` | Nuxt (Vue) | on the server |
| `next` | Next.js (React) | on the server |
| `react` | React + Vite | in the browser |
| `vue` | Vue + Vite | in the browser |
| `angular` | Angular | in the browser |

**With the installer:** pick one when it asks. It lands in a folder next to your project (`my-site-frontend`), already pointed at your CMS and registered there as the frontend "Dev". `npm run dev` in that folder starts it.

**Later, or for an existing installation:** the starters are in your project under `starters/`. Copy one out, set the address of your CMS and start it:

```bash
cp -r starters/nuxt ../my-site-frontend
cd ../my-site-frontend
cp env.example .env     # set the address of your CMS
npm install
npm run dev
```

Then add its address in the admin under **Settings → Websites** and choose the framework there.

All five share the same framework-independent core (`elysium/core.ts`: loading pages, redirects, safe links, images, rich text without `innerHTML`, preview, live updates, forms), the same stylesheet and the TypeScript types of your content types (`npm run types` refreshes them). What differs is only the framework around it.

**A component for every content type:** under **Building blocks → Content types**, "Component scaffold" gives you a ready-made component for a content type in your framework, with all fields connected and marked for visual editing. Copy it into the starter and style it.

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
| `GET /api/delivery/events` | Live updates (Server-Sent Events; `pageId`/`path` are `null` for pages visitors can't see yet) |
| `GET /sitemap.xml`, `GET /robots.txt` | Generated automatically |

Published pages are public by default; you can require a token under **Settings → API access**. Preview tokens also return drafts.

Creating a token asks for your current password. A user's **Agent and Preview tokens are revoked** when they change their password or set a new one through a link from an email, when an admin sets a new password for them (or `npm run cli -- reset-password` runs), and when their sign-in protection is reset (user list or `npm run cli -- reset-2fa`), and when they turn on the authenticator app or remove a passkey. A website that shows drafts then needs a new Preview token. Delivery tokens stay, so your website keeps working – revoke them by hand if you suspect misuse. Administrators see and revoke all tokens; other users with "Manage API tokens" only their own.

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

## Where to run it

- **Your website** (Nuxt, Next, Astro, …) can live anywhere – including Vercel, Netlify or Cloudflare Pages. It only fetches JSON from Elysium CMS.
- **Elysium CMS itself** needs a process that keeps running and a disk that keeps its files (the SQLite database and uploads). That rules out serverless platforms such as Vercel or Netlify Functions, but leaves plenty:
  - a small VPS (e.g. Hetzner, DigitalOcean) or your own server – with the installer or Docker,
  - a NAS (Synology, Unraid, QNAP) or a home server – with Docker,
  - platforms that run containers with a persistent volume: Railway, Fly.io, Render (with a disk), Coolify, Dokku.

## Running in production

```bash
npm install
npm run build                                   # builds the admin interface
HOST=127.0.0.1 PORT=4000 npm start
```

`npm start` runs Elysium CMS under a small launcher (`server/launcher.mjs`, no dependencies): it starts the server in production mode, passes Ctrl+C and stop signals on, and restarts it when asked. One-click updates in the admin need it – the launcher swaps the files after the server has stopped, checks that the new version comes up and switches back to the previous version (files and database) if it does not. So start Elysium CMS with `npm start`, also in a service manager. To update from the terminal, stop the server and run `npm run cli -- update`: it runs the same steps (download, verify, trial run, backup) and prepares the update; the next `npm start` swaps the files, checks the new version and switches back if it does not come up. A systemd example:

```ini
# /etc/systemd/system/elysium.service
[Unit]
Description=Elysium CMS
After=network.target

[Service]
WorkingDirectory=/srv/elysium
ExecStart=/usr/bin/npm start
Restart=on-failure
User=elysium

[Install]
WantedBy=multi-user.target
```

With pm2: `pm2 start npm --name elysium -- start`.

One process serves everything: the admin at `/admin/`, pages at `/page/…`, the API at `/api/` and uploads at `/uploads/`. Put it behind a reverse proxy with HTTPS (Caddy, nginx, Traefik) and set `ELYSIUM_TRUST_PROXY` so cookies are marked secure and client IPs are detected correctly. Make sure the port is then reachable only through the proxy (keep `HOST=127.0.0.1`, or publish the Docker port as `127.0.0.1:4000:4000`): whoever reaches it directly from a trusted address could otherwise claim any client IP and get around the sign-in limits.

Settings can live in a `.env` file in the project folder; it is loaded on start.

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `4000` | Server port |
| `HOST` | `127.0.0.1` | Bind address (local only by default) |
| `ELYSIUM_PUBLIC_URL` | – | Public URL of the backend, e.g. `https://cms.example.com` – used for media URLs, links in emails and the setup link in the log; set it in production |
| `ELYSIUM_TRUST_PROXY` | `false` | `true` for proxies on the same machine or private network, or a list of proxy addresses |
| `ELYSIUM_DATA_DIR` | `./data` | Database, uploads and backups |
| `ELYSIUM_EXTENSIONS_DIR` | `./extensions` | Extension folder |
| `ELYSIUM_INSTALL_TOKEN` | random | Fixed token for the setup wizard |
| `ELYSIUM_ALLOW_SCAFFOLD` | dev: on, prod: off | Allow creating extension skeletons from the admin |
| `ELYSIUM_CLAUDE_BIN`, `ELYSIUM_CODEX_BIN` | auto | Path to Claude Code / Codex for the AI features (on Windows `claude.exe` and the npm starter `claude.cmd` are found automatically) |
| `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY` | – | API keys (alternatively set in the admin under **Settings → AI**) |
| `ELYSIUM_SMTP_HOST` | – | Outgoing mail server for password reset and invitations. Once set, all mail server values come from the environment (see [Email](#email)) |
| `ELYSIUM_SMTP_PORT` | `587` (`465` with `tls`, `25` with `none`) | Mail server port |
| `ELYSIUM_SMTP_SECURE` | `tls` on port 465, otherwise `starttls` | `starttls`, `tls` or `none` – `none` only for a mail server on the same machine or Docker network |
| `ELYSIUM_SMTP_USER` | – | User name at the mail server (leave out if it needs no sign-in) |
| `ELYSIUM_SMTP_PASSWORD` | – | Password at the mail server |
| `ELYSIUM_MAIL_FROM` | – | Sender, e.g. `cms@example.com` or `Elysium <cms@example.com>` – required with `ELYSIUM_SMTP_HOST` |
| `ELYSIUM_UPDATE_CHECK` | `true` | `false` turns off looking for new versions (no requests to GitHub) |
| `ELYSIUM_UPDATE_FEED` | – | Testing only: read releases from this JSON file instead of GitHub, to try the update assistant. Takes effect only with `NODE_ENV=test` or `NODE_ENV=development` (e.g. `NODE_ENV=development npm run dev`); the installer then prints a warning |
| `LOG_LEVEL` | `info` | `debug`, `warn`, … |

**Backups:** Elysium CMS backs itself up daily to `data/backups/` (database and uploads, last 7 kept, each one verified). An uploaded file that is already missing on disk does not block backups: it is recorded in the backup's `backup.json`, logged as a warning and named in the admin's backup list. If the whole uploads folder or a larger share of it is missing, the backup fails instead, and the newest backup that still holds a file missing from later ones is never pruned. Copy that folder to another machine regularly – local backups do not protect against a failed server.

```bash
npm run cli -- backup            # back up now, e.g. before an update
npm run cli -- backups           # list backups
npm run cli -- restore <name>    # restore (refuses while the server answers; signs everyone out)
npm run cli -- update --check    # is there a new version?
npm run cli -- update            # prepare an update (server stopped; --yes skips the question), then npm start
npm run cli -- update --rollback # prepare going back to the previous version, then npm start
npm run cli -- reset-password    # locked out? reset a password (a deactivated account stays deactivated unless --activate)
npm run cli -- help              # all commands
```

### Email

Elysium CMS sends email for **Forgot password?** on the sign-in page and for **invitations** – a new user gets a link and chooses their own password, so you never have to pass one on. Admins can also send someone a reset link from the user list (menu ⋯). With the **forms** extension, form submissions can be sent by email as well. Without email set up (or with sending switched off), everything works as before: no "Forgot password?" link, new users are created with a password, and submissions are only in the admin.

Set it up under **Settings → Email**. The easiest way is a sending service: choose **Resend**, **Brevo** or **Mailjet**, paste its key and set the sender address – server, port and encryption are filled in for you. All three have a free plan that is usually enough for a CMS; you confirm your domain with the service once, and the tab shows the steps. If you already have a mail server, choose **Your own mail server** and enter server (SMTP), port, encryption, user name and password – any provider with SMTP works, for example Google Workspace, Microsoft 365, Mailgun or Postmark (Gmail and Google Workspace usually need an app password). The **address for links** in emails is suggested for you, and **Send me a test email** checks everything. To try it locally, [Mailpit](https://mailpit.axllent.org) catches every mail (port `1025`, encryption "None (local only)"). The **Send emails** switch on the same tab turns all sending off without losing the settings – for example on a staging copy with real accounts; links already sent keep working, and the test email still goes out.

Or set it with environment variables (Docker, `.env`):

```bash
ELYSIUM_SMTP_HOST=smtp.example.com
ELYSIUM_SMTP_PORT=587
ELYSIUM_SMTP_SECURE=starttls          # starttls, tls or none
ELYSIUM_SMTP_USER=cms@example.com
ELYSIUM_SMTP_PASSWORD=…
ELYSIUM_MAIL_FROM="Elysium <cms@example.com>"
```

- **All or nothing:** once `ELYSIUM_SMTP_HOST` is set, every mail server value and the sender come from the environment; the admin shows them read-only (never the password).
- **Links in emails** point to `ELYSIUM_PUBLIC_URL`, otherwise to the address saved under **Settings → Email** – never to the address of the incoming request. If it says `localhost`, the links only work on the server itself; the tab warns you. The Docker example sets `http://localhost:4000`, so change it before sending mail.
- **Encryption:** STARTTLS (usually port 587) or TLS (usually 465). Unencrypted only to a local mail server: `localhost`, `127.0.0.1`, `::1` or a name without a dot, such as a Docker service called `mailpit`.
- **Links:** a reset link is valid for 1 hour, an invitation for 7 days; each works once, and only the newest one of each kind counts. Setting a password ends all of that person's sessions. The authenticator app is still asked for at the next sign-in, and accounts with a passkey confirm the reset with it.

Flows, limits and API details are in the [reference](docs/referenz.md#e-mail) (German).

### Updating

- **In the admin (one click):** when a new version is out, **Settings** gets a dot in the sidebar. Under **Settings → Update** you see what's new and click **Update now**: Elysium CMS downloads and verifies the release, starts it in a trial run against a copy of your database, makes a backup and restarts. If the new version doesn't come up, the previous one (files and database) is back automatically; **Back to …** returns to the previous version by hand.
- **Requirements:** start Elysium CMS with `npm start` (it runs the launcher – also in systemd or pm2) and let it write to its project folder. Elysium CMS looks for new versions on GitHub at most once a day, without sending anything about your installation; `ELYSIUM_UPDATE_CHECK=false` turns that off.
- **In the terminal:** stop the server, run `npm run cli -- update`, then `npm start` – the launcher swaps the files and checks the new version.
- **Docker:** the admin still tells you when a new version is out. Update with `docker compose pull && docker compose up -d` – content, uploads and backups stay in the volume, and migrations run on start (the database is backed up before each one). Tools like Watchtower can do this automatically.
- **Git checkout of the Elysium CMS source:** `git pull` and `npm install`. An installation you put under Git yourself (for example to version your own extensions) is not a checkout: it updates with one click like any other – commit the changed program files afterwards.
- **Program files changed by hand** (the update page lists them) are replaced by the new version. The old versions then sit in `data/updates/previous/` – but only until the next update, which empties that folder. Copy them somewhere else if you want to keep them.
- **Admin tabs that were already open** reload once by themselves on the next page change after an update (with a short notice), so they use the new interface.
- **Your own extensions** in `extensions/` are never replaced. If a new version brings an extension with the same folder name as one of yours, the update stops before changing anything and names the extension. Give your extension a different name (its folder and the `name` inside it), then update again – it then counts as a new extension, so switch it on again under **Settings → Extensions**.

#### Installed before the update assistant (≤ 0.5.x)? Update once by hand

Older installations don't have the launcher yet, so the first update to a version with the update assistant is done by hand. After that, updates work as described above.

1. **Back up:** `npm run cli -- backup`.
2. **Stop the server** (Ctrl+C, or `systemctl stop …` / `pm2 stop …`).
3. **Download** `elysium-cms-<version>.tar.gz` and `manifest.json` from the [release](https://github.com/Schneewittchelchen/elysium-cms/releases) (optionally check the archive against the `.sha256` file).
4. **Unpack over the project**, keeping `data/`, `.env` and your own extensions. For example: `tar -xzf elysium-cms-<version>.tar.gz --strip-components=1 -C /path/to/your/site`. The package contains neither `data/` nor `.env`; only extensions with the same name as a bundled one are overwritten. Files that no longer exist in the new version are not removed – that does no harm.
5. **Install the dependencies:** `npm ci --omit=dev` in the project folder.
6. **Let the installation know its program files:** copy `manifest.json` to `.elysium/manifest.json` (create the folder). That way the update assistant can tell later which program files were changed by hand.
7. **Start with the launcher:** the new `package.json` already runs it as `npm start` (`"start": "node server/launcher.mjs"`). If you start Elysium CMS in systemd or pm2 with a different command, change it to `npm start`. The new `package.json` is named `elysium-cms`; put your own name back in if you like.
8. **`npm start`** – then check **Settings → Update** in the admin.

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

Bundled: **forms** (forms managed in their own admin area, placed on pages with the form element, submissions in the admin), **webhooks**, **reading-time** (small example) and **ai-pages** (the AI page assistant).

Writes through `ctx.content` run the `…:beforeSave` / `page:beforeDelete` / `record:beforeDelete` / `record:beforeUnpublish` guards of other extensions and fire the usual after-events, just like the REST API (the writing extension's own handlers are skipped). Because that API is synchronous, a guard that answers asynchronously cannot be awaited there and the write is refused – write guards without `async` if they should also apply to the AI assistant.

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

Questions, ideas or something you built with Elysium CMS? Head over to [Discussions](https://github.com/Schneewittchelchen/elysium-cms/discussions) – ask in **Q&A**, suggest features in **Ideas**, show your site in **Show and tell**. What's planned is on the [roadmap](https://github.com/users/Schneewittchelchen/projects/1).

## Security

Please do not report security issues in public issues – see [SECURITY.md](SECURITY.md).

Sign-in protection pauses a sender (an IPv4 address or IPv6 /64; after 20 failures the whole IPv6 /48) for 15 minutes per account instead of locking the account; only failures from at least 10 different networks lock it for everyone. Known limit: when many customers of a provider share one IPv6 /48, someone in that /48 can pause password sign-in to an account for the others in the same /48 for 15 minutes. Passkey sign-in and other connections keep working, and an admin can lift the pause in the user list.

## License

[MIT](LICENSE) © 2026 Nico Pabst. You may use, change and distribute Elysium CMS, also commercially, as long as the license notice – including the link to this repository – is kept. It comes without warranty.

### Name and logo

"Elysium CMS" and the Elysium logo identify the official project. The license covers the code, not the name: if you publish a modified version, give it a different name and logo. Saying that it is *based on Elysium CMS* (with a link to this repository) is welcome.

### Spread the word

Not required, but appreciated: if Elysium CMS powers your website, a small "Built with Elysium CMS" link or a ⭐ on GitHub helps the project grow. And if it saves you time, you can [buy me a coffee](https://buymeacoffee.com/schneewittelchen) ☕

Elysium CMS uses open-source dependencies under their own licenses (MIT, ISC, Apache-2.0, BSD, OFL-1.1 for the bundled fonts, LGPL-3.0 for the image library libvips used by sharp). An overview is shown in the admin under **Info → License**.
