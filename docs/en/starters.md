---
title: Website starters
description: Five ready-made websites for Nuxt, Next.js, React, Vue and Angular that show every page from Elysium CMS and support visual editing.
updated: 2026-12-11
---

## What a starter is

A starter is a complete website that gets all its pages, the navigation and every content element from Elysium CMS. It works with **Visual editing** out of the box, so editors can change texts right on the page. You take it as the starting point for your own website and change its look and components.

The project contains five of them under `starters/`:

| Folder | Built with | Rendered |
|--------|-----------|----------|
| `starters/nuxt` | Nuxt (Vue) | on the server |
| `starters/next` | Next.js (React, App Router) | on the server |
| `starters/react` | React with Vite and React Router | in the browser |
| `starters/vue` | Vue with Vite and Vue Router | in the browser |
| `starters/angular` | Angular | in the browser |

All five show every page, the navigation and every element of a fresh installation. Use Nuxt or Next.js when search engines, link previews or real HTTP status codes matter. The three browser-rendered starters are single page apps; see [What browser-rendered starters cannot do](#what-browser-rendered-starters-cannot-do).

## Get a starter

### With the installer

The installer asks whether it should create a website next to the CMS. Pick a framework, and it:

1. copies the starter into a folder named `<project>-frontend` next to the project (it stops if that folder exists and is not empty),
2. writes a `.env` with the address of this CMS and the environment name `Dev`,
3. gives `npm run dev` a fixed port, so the address stays the same,
4. runs `npm install` in the new folder,
5. adds the website to the CMS as the website "Dev" and sets the framework under **Settings → Websites**.

In an unattended installation, set the starter in the configuration file:

```json
{ "starter": "nuxt" }
```

Possible values are `nuxt`, `next`, `react`, `vue` and `angular`. The [Installation](installation.md) page covers the configuration file.

### By copying it

For an existing installation, copy a starter out of the project:

```bash
cp -r starters/nuxt ../my-website
cd ../my-website
cp env.example .env     # set the address of your CMS
npm install
npm run dev
```

Then add the website's address in the CMS under **Settings → Websites** and choose its **Framework** there. The address is what **Visual editing** loads; the framework decides which [component scaffold](types-and-scaffolds.md) the CMS generates.

If you keep a list under **Allowed origins (CORS)** (in **Settings → Delivery**), add the website's address there too. **Take from websites** copies the addresses over. An empty list allows every origin.

The starters fetch published pages without a token, so **Publicly available** under **Settings → Delivery** has to stay on (the default). When it is off, every page of the website shows the error page instead of its content.

## Configuration

Each starter reads two values from `.env`. Copy `env.example` to `.env` and adjust them:

| Starter | CMS address | Environment name |
|---------|-------------|------------------|
| Nuxt | `NUXT_PUBLIC_ELYSIUM_URL` | `NUXT_PUBLIC_ELYSIUM_ENV` |
| Next.js | `NEXT_PUBLIC_ELYSIUM_URL` | `NEXT_PUBLIC_ELYSIUM_ENV` |
| React | `VITE_ELYSIUM_URL` | `VITE_ELYSIUM_ENV` |
| Vue | `VITE_ELYSIUM_URL` | `VITE_ELYSIUM_ENV` |
| Angular | `NG_APP_ELYSIUM_URL` | `NG_APP_ELYSIUM_ENV` |

- The **CMS address** defaults to `http://localhost:4000`.
- The **environment name** is the name of this website as entered under **Settings → Websites**, for example `Live`, `Staging` or `Dev`. Empty means none. With it, the website also gets pages and elements that are restricted to this environment (see [Fetching content](fetching-content.md#several-websites-and-environments)).

Next.js, React and Vue build both values into the code: after changing `.env`, run `npm run build` again. The Angular starter cannot read environment variables in the browser, so `scripts/env.mjs` runs before `dev`, `build` and `typecheck` and writes the values into `src/app/elysium/env.ts`. A variable set in the shell (for example in CI) wins over the file. After changing `.env`, restart `npm run dev`.

Development ports, unless the installer set its own: Nuxt and Next.js use 3000, React and Vue 5173, Angular 4200.

## What is inside

Every starter has the same parts. Nuxt keeps its source in `app/`, the others in `src/`.

| Part | Where | What it does |
|------|-------|--------------|
| Core | `elysium/core.ts` | The framework-independent core, identical in all five starters |
| Types | `types/elysium.ts` | TypeScript types of your content types, refreshed with `npm run types` |
| Stylesheet | `assets/main.css` | The look: colours and fonts at the top in `:root`, one section per element below |
| Element components | `components/elysium/elements/` (Angular: `app/elysium/elements/`) | One component per content type: Hero, Text, TextImage, Faq, Gallery, Columns, Cta, Formular, and Generic for everything unknown |
| Registry | `Elements.vue`, `Elements.tsx` or `elements.component.ts` | Maps the key of a content type to its component |

The core contains the functions the components call:

- `loadPage` loads a page and tells apart four outcomes: the page, a redirect, "not found" and "CMS not reachable". Redirects to another website are only ever sent to the browser; the server never fetches them.
- `safeUrl` checks addresses from the CMS (only `http(s)`, `mailto:`, `tel:`, paths and anchors).
- `imageAttrs` builds `src`, `srcset`, size and focus point for an `<img>`.
- `richText` turns rich text into a tree of allowed tags. No starter uses `innerHTML`.
- `connectEditor` connects the page to **Visual editing** (see [Visual editing](visual-editing.md)).
- `onLiveChange` reloads the open page when something is published.
- `trackVisits` reports page views for the statistics.
- `submitForm` sends a form to the "Forms" extension (see [Forms](forms.md)).

The README of each starter lists every file and explains the framework-specific parts.

## Add a component for a new content type

A new content type shows up on the website right away: the `Generic` component recognises its fields by their content (the first short text becomes the heading, further texts paragraphs; images, links, lists and nested elements get their place). For a look of its own:

1. In the CMS, open the content type under **Building blocks → Content types** and choose **Component scaffold**.
2. Copy the generated component into the folder the dialog names, for example `app/components/elysium/elements/` for Nuxt.
3. Register it in the registry under the key of the content type, for example `'faq': Faq`.
4. Run `npm run types`, so the editor knows the new fields.

[Types and component scaffolds](types-and-scaffolds.md) shows what the scaffold contains for each framework.

## When the CMS is unreachable

When the CMS cannot be reached, answers with a server error or something else answers in its place (a proxy error page, a maintenance page), the starters never answer "page not found". A 404 would make search engines drop the page, although it still exists.

| Starter | Unknown page | CMS unreachable |
|---------|--------------|-----------------|
| Nuxt | HTTP 404 | HTTP 503 |
| Next.js | HTTP 404 with `noindex` | HTTP 500 ("Etwas ist schiefgelaufen.") |
| React, Vue, Angular | error page, HTTP 200, `noindex` | error page (503), HTTP 200, `noindex` |

## What browser-rendered starters cannot do

The React, Vue and Angular starters load and render every page in the browser. That has consequences:

- **No real 404 or 503.** An unknown page shows the error page, but the server answers with status 200. The error page sets `<meta name="robots" content="noindex">`.
- **Redirects happen in the browser.** Pages moved inside the site get their new address without a reload; redirects to another website use `window.location.replace`. No 301 or 302 reaches search engines.
- **Search engines and link previews** that do not run JavaScript see an empty page.
- **Every path must serve `index.html`.** Configure your web server accordingly, for example `try_files $uri /index.html;` in nginx.
- **`sitemap.xml` and `robots.txt`** come from the CMS. Forward them at your web server to `<CMS>/sitemap.xml?frontend=<env>` and `<CMS>/robots.txt?frontend=<env>`. For a website other than the default one (such as Staging), the forwarding must add a Delivery token as `Authorization: Bearer …`; without it the CMS returns the files of the default website. The React starter's `npm run dev` and `npm run preview` already pass them through.

When any of this matters, use the Nuxt or Next.js starter. The server-rendered starters send redirects as HTTP redirects (Next.js sends 308 instead of 301 and 307 instead of 302) and pass `sitemap.xml` and `robots.txt` through themselves.
