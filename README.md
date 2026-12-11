# Elysium CMS

[![Release](https://img.shields.io/github/v/release/Schneewittchelchen/elysium-cms?include_prereleases&label=release)](https://github.com/Schneewittchelchen/elysium-cms/releases)
[![Tests](https://img.shields.io/github/actions/workflow/status/Schneewittchelchen/elysium-cms/tests.yml?branch=main&label=tests)](https://github.com/Schneewittchelchen/elysium-cms/actions/workflows/tests.yml)
[![License: MIT](https://img.shields.io/github/license/Schneewittchelchen/elysium-cms)](LICENSE)
[![Docs](https://img.shields.io/badge/docs-read-12a150)](https://schneewittchelchen.github.io/elysium-cms/docs/)
[![Docker](https://img.shields.io/badge/docker-ghcr.io-2496ED?logo=docker&logoColor=white)](https://github.com/Schneewittchelchen/elysium-cms/pkgs/container/elysium-cms)
[![Roadmap](https://img.shields.io/badge/roadmap-what's%20next-8250df)](https://github.com/users/Schneewittchelchen/projects/1)

**The headless CMS where editors work right on the real website.** Open source, self-hosted, one Node.js process with SQLite.

![Visual editing: click a headline on your own website and type](docs/images/visual-editing.gif)

Elysium CMS gives editors a page tree and a visual editor that runs inside your own website: they click a headline and type. Developers get every page as plain JSON and build the site with the framework they like – or start from a ready-made website for Nuxt, Next.js, React, Vue or Angular.

```bash
npx --allow-git=all github:Schneewittchelchen/elysium-cms my-site
```

**[Documentation](https://schneewittchelchen.github.io/elysium-cms/docs/)** · [Quick start](https://schneewittchelchen.github.io/elysium-cms/docs/quick-start/) · [All features](https://schneewittchelchen.github.io/elysium-cms/docs/features/) · [Website](https://schneewittchelchen.github.io/elysium-cms/) · [Roadmap](https://github.com/users/Schneewittchelchen/projects/1)

## Why Elysium CMS

- **Editors see the website, not a form.** Texts are changed where they are read, images swapped where they are seen, new sections added where they belong. The layout stays yours: editors can only use the content elements you defined.
- **One process, one folder.** Node.js and SQLite. No database server, no cloud service, no price per editor. MIT licensed.
- **A small API.** `GET /page/<path>` returns a page with its elements and the navigation. Images come with sizes, links with current paths, rich text as structured JSON – never HTML. TypeScript types are generated from your content types.
- **Start from a working website.** Starters for Nuxt, Next.js, React, Vue and Angular show every page and element of a fresh installation and work with visual editing out of the box. For each new content type, the admin generates a component in your framework.
- **It looks after itself.** One-click updates try the new version on a copy of your data and switch back if anything goes wrong. Backups run daily and are verified.
- **AI if you want it.** An assistant drafts pages, fills elements and translates the site – always as a proposal you confirm. AI agents connect through the built-in MCP server with exactly one user's rights. Without AI, everything works the same.

| Visual editing | Page editor with translations |
| --- | --- |
| ![The visual editor shows your real website next to the page tree](docs/images/visual-editor.png) | ![The page editor with AI translation and a live preview of each element](docs/images/page-editor.png) |

## Quick start

You need [Node.js](https://nodejs.org) 22 or newer.

```bash
npx --allow-git=all github:Schneewittchelchen/elysium-cms my-site
```

The installer asks for a site name, your admin account and whether to add a ready-made website and example pages. Then:

```bash
cd my-site && npm start            # the CMS: http://localhost:4000/admin/
cd my-site-frontend && npm run dev # the website, if you chose a starter
```

Open **Visual editing** in the admin, click a headline on your website and type. Every published page is also available as JSON:

```bash
curl http://localhost:4000/page
```

Prefer Docker? `docker compose up -d` with the [`docker-compose.yml`](docker-compose.yml) from this repository. Details for all three ways – installer, Docker, from source – are in the [installation guide](https://schneewittchelchen.github.io/elysium-cms/docs/installation/).

## What is inside

- **Content:** page tree, content elements you define yourself, records (collections), templates and global blocks, media library with focal point and on-the-fly image sizes
- **Publishing:** working copy next to the live version, version history, scheduled publishing, publishing several pages together, trash, redirects
- **Multilingual:** translated pages, addresses and navigation, with a hint when the original has changed
- **Team:** roles from single permissions, page areas, two-factor sign-in, passkeys, invitations and password reset by email, an admin interface in eight languages
- **For developers:** delivery API, generated TypeScript types, website starters, live updates, search, sitemap, extensions in TypeScript, forms and webhooks included
- **AI:** page assistant with the provider of your choice, MCP server for agents – optional
- **Operations:** one-click updates with automatic rollback, daily verified backups, Docker image, cookie-free visitor statistics

The [features page](https://schneewittchelchen.github.io/elysium-cms/docs/features/) lists everything.

## Documentation

| | |
| --- | --- |
| [Introduction](https://schneewittchelchen.github.io/elysium-cms/docs/) | What Elysium CMS is and how it fits together |
| [Installation](https://schneewittchelchen.github.io/elysium-cms/docs/installation/) | Installer, Docker, from source |
| [Website starters](https://schneewittchelchen.github.io/elysium-cms/docs/starters/) | Nuxt, Next.js, React, Vue, Angular |
| [Fetching content](https://schneewittchelchen.github.io/elysium-cms/docs/fetching-content/) | The delivery API for your website |
| [Visual editing](https://schneewittchelchen.github.io/elysium-cms/docs/visual-editing/) | Connect your website to the editor |
| [Extensions](https://schneewittchelchen.github.io/elysium-cms/docs/extensions/) | Add content types, routes and backend areas |
| [Running in production](https://schneewittchelchen.github.io/elysium-cms/docs/production/) | Reverse proxy, email, backups, updates |
| [Reference](https://schneewittchelchen.github.io/elysium-cms/docs/delivery-api/) | Endpoints, CLI, environment variables |

The same pages are in this repository under [`docs/en/`](docs/en/); [`llms.txt`](llms.txt) is a short summary with links to every page, written for language models. The admin has built-in documentation for editors and developers (under **Info → Documentation**, in all eight interface languages), and a detailed technical reference in German is in [`docs/referenz.md`](docs/referenz.md).

## Status

**Beta – ready for production use.** Elysium CMS is covered by tests, security-hardened and backs itself up daily. Updates migrate your data automatically and switch back on their own if anything goes wrong. Until 1.0, an update may change the API or the extension interface – the release notes say when your website or your own extensions need an adjustment.

## Development

```bash
git clone https://github.com/Schneewittchelchen/elysium-cms.git
cd elysium-cms
npm install
npm run dev         # server and admin with hot reload
npm test            # server tests (Vitest)
npm run typecheck   # TypeScript for server and admin
```

```
server/      Fastify app: content, delivery, auth, extensions, CLI (TypeScript)
admin/       Admin interface (Vue 3, Tailwind CSS 4)
extensions/  Bundled extensions
starters/    Website starters (shared core in starters/_shared)
packages/create-elysium-cms/   The installer
docs/en/     Documentation (the source of the website's docs)
site/        The website
```

The admin interface is written in German; a Vite plugin makes its texts translatable at build time. After changing UI texts, `npm run i18n -- --missing` (in `admin/`) lists texts that have no translation yet. After changing `docs/en/`, run `node scripts/build-site-docs.mjs`.

## Contributing

Issues and pull requests are welcome. Please run `npm test` and `npm run typecheck` before opening a pull request, and keep changes focused.

Questions, ideas or something you built with Elysium CMS? Head over to [Discussions](https://github.com/Schneewittchelchen/elysium-cms/discussions) – ask in **Q&A**, suggest features in **Ideas**, show your site in **Show and tell**. What's planned is on the [roadmap](https://github.com/users/Schneewittchelchen/projects/1).

## Security

Please do not report security issues in public issues – see [SECURITY.md](SECURITY.md). What is built in is described on the [security page](https://schneewittchelchen.github.io/elysium-cms/docs/security/).

## License

[MIT](LICENSE) © 2026 Nico Pabst. You may use, change and distribute Elysium CMS, also commercially, as long as the license notice – including the link to this repository – is kept. It comes without warranty.

### Name and logo

"Elysium CMS" and the Elysium logo identify the official project. The license covers the code, not the name: if you publish a modified version, give it a different name and logo. Saying that it is *based on Elysium CMS* (with a link to this repository) is welcome.

### Spread the word

Not required, but appreciated: if Elysium CMS powers your website, a small "Built with Elysium CMS" link or a ⭐ on GitHub helps the project grow. And if it saves you time, you can [buy me a coffee](https://buymeacoffee.com/schneewittelchen) ☕

Elysium CMS uses open-source dependencies under their own licenses (MIT, ISC, Apache-2.0, BSD, OFL-1.1 for the bundled fonts, LGPL-3.0 for the image library libvips used by sharp). An overview is shown in the admin under **Info → License**.
