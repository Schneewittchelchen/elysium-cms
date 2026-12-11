# Elysium CMS starter for React

A complete website on top of [Elysium CMS](https://github.com/Schneewittchelchen/elysium-cms): every page, the navigation and all content come from the CMS, and editors can change texts right on the page ("Visual editing" in the admin). A single page app with Vite and React Router.

```bash
npm install
cp env.example .env     # set the address of your CMS
npm run dev             # http://localhost:5173
```

| Variable | Default | Meaning |
|----------|---------|---------|
| `VITE_ELYSIUM_URL` | `http://localhost:4000` | Where the CMS runs |
| `VITE_ELYSIUM_ENV` | empty | Name of this frontend as entered in the CMS under Settings → Websites (for elements and pages that only appear there) |

Vite builds both values into the app: after changing them, run `npm run build` again.

In the CMS, add the address of this frontend under **Settings → Websites** and take it over into the allowed origins (CORS). Then it shows up under "Visual editing".

`npm run build` writes a static site to `dist/`, `npm run preview` serves it on port 4173. Any static web server works if it answers every path with `index.html` (single page app fallback).

## Rendered in the browser

Every page is loaded and rendered in the browser. That has three consequences:

- Redirects from the CMS happen in the browser (`window.location.replace` for other websites, a router redirect for pages of this site), never as an HTTP 301/302.
- A missing page shows the error page, but the response is still HTTP 200 – a single page app cannot send a 404. While the error page is shown, the page carries `<meta name="robots" content="noindex">`. The same goes for the error page shown while the CMS cannot be reached ("Etwas ist schiefgelaufen.").
- Search engines and link previews that do not run JavaScript see an empty page.

When any of this matters – search engines, link previews, real status codes – use the **Next.js starter**: same components, rendered on the server.

`sitemap.xml` and `robots.txt` come from the CMS. `npm run dev` and `npm run preview` pass them through already; on your web server, forward `/sitemap.xml` and `/robots.txt` to `<CMS>/sitemap.xml?frontend=<VITE_ELYSIUM_ENV>` and `<CMS>/robots.txt?frontend=<VITE_ELYSIUM_ENV>`.

## What is in here

```
src/
  elysium/core.ts               the framework-independent core: load pages, redirects, links, images, rich text,
                                preview, live updates, forms
  elysium/config.ts             reads VITE_ELYSIUM_URL and VITE_ELYSIUM_ENV
  elysium/page.tsx              ElysiumPageProvider and useElysiumPage(): loads the page on every navigation
                                (404, redirects), preview, live updates
  elysium/head.ts               title, meta tags, <html lang> and alternate links – no head library
  types/elysium.ts              TypeScript types of your content types – refresh with `npm run types`
  assets/main.css               the look: colours and fonts at the top in :root, one section per element below
  main.tsx                      router with one catch-all route, visitor statistics
  App.tsx                       navigation, language switch, footer
  pages/Page.tsx                every page: head tags, breadcrumbs, elements, child pages
  pages/NotFound.tsx            the error page (404, or 503 while the CMS cannot be reached)
  components/elysium/
    Elements.tsx                content type → component (register new types here)
    RichText.tsx, Link.tsx, Image.tsx
    RouterLink.tsx              the router link – the only file that differs from the Next.js starter
    context.ts                  the current page for components deep down (e.g. the language for forms)
    elements/*.tsx              one component per content type: Hero, Text, TextImage, Faq, Gallery, Columns, Cta,
                                Formular – and Generic for everything unknown
```

## A new content type

It shows up right away: `Generic.tsx` recognises the fields by their content. For a look of its own, open the content type in the CMS (Building blocks → Content types), copy the generated component into `src/components/elysium/elements/` and register it in `Elements.tsx` under its key. Then run `npm run types` so the editor knows the new fields.

An element component is a default export that gets `data`, `fp` (field path prefix) and `attrs`. Spread `attrs` on the outermost node – it carries the anchor (`id`) and the marker for visual editing:

```tsx
import type { HeroData } from '@/types/elysium';
import type { ElysiumElementProps } from '@/components/elysium/Elements';
import { ElysiumLink } from '@/components/elysium/Link';

export default function Hero({ data, fp = '', attrs }: ElysiumElementProps<HeroData>) {
  return (
    <section {...attrs} className="hero">
      <h1 data-elysium-field={`${fp}headline`}>{data.headline}</h1>
      {data.ctaLink && <ElysiumLink link={data.ctaLink} className="btn" />}
    </section>
  );
}
```

## Types

`npm run types` fetches `GET /api/delivery/types.ts` from the CMS and writes `src/types/elysium.ts`. Run it after every change to your content types.

## Visual editing

Elements carry `data-elysium-element`, text fields `data-elysium-field`. Inside the admin the page loads the bridge script from the CMS and shows unsaved changes while typing; visitors never load it.
