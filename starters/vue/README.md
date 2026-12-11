# Elysium CMS starter for Vue

A complete website on top of [Elysium CMS](https://github.com/Schneewittchelchen/elysium-cms), built with Vue, Vite and Vue Router: every page, the navigation and all content come from the CMS, and editors can change texts right on the page ("Visual editing" in the admin).

```bash
npm install
cp env.example .env     # set the address of your CMS
npm run dev             # http://localhost:5173
```

| Variable | Default | Meaning |
|----------|---------|---------|
| `VITE_ELYSIUM_URL` | `http://localhost:4000` | Where the CMS runs |
| `VITE_ELYSIUM_ENV` | empty | Name of this frontend as entered in the CMS under Settings → Websites (for elements and pages that only appear there) |

Vite builds these values into the site: after changing `.env`, run `npm run build` again.

In the CMS, add the address of this frontend under **Settings → Websites** and take it over into the allowed origins (CORS). Then it shows up under "Visual editing".

## A single page app

This starter renders in the browser only. `npm run build` writes static files to `dist/`; `npm run preview` serves them locally. That has consequences:

- **Every path must serve `index.html`.** Configure your web server accordingly (nginx: `try_files $uri /index.html;`).
- **No HTTP 404 or 503.** Unknown pages show the error page ("Diese Seite gibt es nicht."), and while the CMS cannot be reached every page shows "Etwas ist schiefgelaufen." – but the server answers with status 200 either way. The error page sets `<meta name="robots" content="noindex">` so search engines skip it.
- **Redirects happen in the browser.** Pages moved inside the site get their new address without a reload; redirects to another website use `window.location.replace` – there is no 301/302 status.
- **No `sitemap.xml` and `robots.txt` of their own.** Pass them through from the CMS at your web server (`<cms>/sitemap.xml?frontend=<env>`, `<cms>/robots.txt?frontend=<env>`).
- Search engines and link previews see the content only after JavaScript has run.

When server rendering, real status codes and server redirects matter, use the **Nuxt starter** instead – it renders the same website on the server.

## What is in here

```
src/
  elysium/core.ts               the framework-independent core: load pages, redirects, links, images, rich text,
                                preview, live updates, forms
  types/elysium.ts              TypeScript types of your content types – refresh with `npm run types`
  assets/main.css               the look: colours and fonts at the top in :root, one section per element below
  main.ts                       starts the app, registers the Elysium components, visitor statistics and live updates
  router.ts                     one route for every path; loads the page before every navigation (404, redirects)
  composables/elysium.ts        useElysiumPage(), useElysiumConfig()
  composables/head.ts           useHead(): title, meta tags, language and alternates without a head library
  App.vue                       navigation, language switch, footer
  pages/Page.vue                every page: head tags, breadcrumbs, elements, child pages
  pages/NotFound.vue            the error page: 404, or 503 while the CMS cannot be reached
  components.d.ts               types of the globally registered components
  components/elysium/
    Elements.vue                content type → component (register new types here)
    RichText.vue, Link.vue, Image.vue
    elements/*.vue              one component per content type: Hero, Text, TextImage, Faq, Gallery, Columns, Cta,
                                Formular – and Generic for everything unknown
```

## A new content type

It shows up right away: `Generic.vue` recognises the fields by their content. For a look of its own, open the content type in the CMS (Building blocks → Content types), copy the generated component into `src/components/elysium/elements/` and register it in `Elements.vue` under its key. Then run `npm run types` so the editor knows the new fields.

`ElysiumElements`, `ElysiumRichText`, `ElysiumLink` and `ElysiumImage` are registered globally in `main.ts`, so a component only imports its data type:

```ts
import type { HeroData } from '@/types/elysium';
```

## Types

`npm run types` fetches `GET /api/delivery/types.ts` from the CMS and writes `src/types/elysium.ts`. Run it after every change to your content types. `npm run typecheck` checks the whole project with `vue-tsc`.

## Visual editing

Elements carry `data-elysium-element`, text fields `data-elysium-field`. Inside the admin the page loads the bridge script from the CMS and shows unsaved changes while typing; visitors never load it.
