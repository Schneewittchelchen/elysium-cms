# Elysium CMS starter for Next.js

A complete website on top of [Elysium CMS](https://github.com/Schneewittchelchen/elysium-cms): every page, the navigation and all content come from the CMS, and editors can change texts right on the page ("Visual editing" in the admin). Next.js with the App Router, rendered on the server.

```bash
npm install
cp env.example .env     # set the address of your CMS
npm run dev             # http://localhost:3000
```

| Variable | Default | Meaning |
|----------|---------|---------|
| `NEXT_PUBLIC_ELYSIUM_URL` | `http://localhost:4000` | Where the CMS runs |
| `NEXT_PUBLIC_ELYSIUM_ENV` | empty | Name of this frontend as entered in the CMS under Settings → Websites (for elements and pages that only appear there) |

Next.js builds both values into server and browser code: after changing them, run `npm run build` again. `npm start` serves the build on port 3000.

In the CMS, add the address of this frontend under **Settings → Websites** and take it over into the allowed origins (CORS). Then it shows up under "Visual editing".

## Rendered on the server

Every request loads its page from the CMS on the server (`cache: 'no-store'`, so published changes show up right away) and sends finished HTML:

- Redirects from the CMS are HTTP redirects; Next.js sends 308 instead of 301 and 307 instead of 302. The query string is kept.
- A missing page answers with HTTP 404 and `noindex`. Next.js builds the body of the error page in the browser.
- While the CMS cannot be reached (restart, maintenance), pages answer with HTTP 500 and "Etwas ist schiefgelaufen." – never with a 404.
- `<html lang>` follows the page: `src/proxy.ts` hands the path to the root layout, which asks the same (cached) page request as the page itself.

## What is in here

```
src/
  elysium/core.ts               the framework-independent core: load pages, redirects, links, images, rich text,
                                preview, live updates, forms
  elysium/config.ts             reads NEXT_PUBLIC_ELYSIUM_URL and NEXT_PUBLIC_ELYSIUM_ENV
  elysium/server.ts             getPage(): one CMS request per page view, shared by layout, metadata and page
  types/elysium.ts              TypeScript types of your content types – refresh with `npm run types`
  assets/main.css               the look: colours and fonts at the top in :root, one section per element below
  proxy.ts                      passes the path to the root layout (for <html lang>)
  app/layout.tsx                <html lang> and <body>
  app/[[...slug]]/page.tsx      every page: loads it (404, redirects), head tags via generateMetadata
  app/not-found.tsx             the error page for missing pages (404)
  app/error.tsx                 the error page while the CMS cannot be reached (500)
  app/sitemap.xml, robots.txt   passed through from the CMS
  components/PageView.tsx       the page in the browser: breadcrumbs, elements, child pages, preview,
                                live updates, visitor statistics
  components/Layout.tsx         navigation, language switch, footer
  components/elysium/
    Elements.tsx                content type → component (register new types here)
    RichText.tsx, Link.tsx, Image.tsx
    RouterLink.tsx              the router link – the only file that differs from the React starter
    context.ts                  the current page for components deep down (e.g. the language for forms)
    elements/*.tsx              one component per content type: Hero, Text, TextImage, Faq, Gallery, Columns, Cta,
                                Formular – and Generic for everything unknown
```

## A new content type

It shows up right away: `Generic.tsx` recognises the fields by their content. For a look of its own, open the content type in the CMS (Building blocks → Content types), copy the generated component into `src/components/elysium/elements/` and register it in `Elements.tsx` under its key. Then run `npm run types` so the editor knows the new fields.

An element component is a default export that gets `data`, `fp` (field path prefix) and `attrs`. Spread `attrs` on the outermost node – it carries the anchor (`id`) and the marker for visual editing. Components with state or effects start with `'use client'`.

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
