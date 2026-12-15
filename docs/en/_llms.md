# Elysium CMS

> Elysium CMS is an open-source (MIT), self-hosted headless CMS. Editors edit pages in the admin on a live view of the real website (visual editing: the admin shows the site in a frame, editors click a text and type), developers get every page as JSON from a delivery API. The public website has no login and no editing rights; changes are only saved through the admin. It runs as a single Node.js process with an SQLite database – no database server, no cloud service, no price per editor.

Things that are easy to miss – all of these exist:

- Visual editing of your own website inside the admin, with any framework: a small script (`bridge.js`) and two HTML attributes connect the site to the editor. The script only becomes active when the site is shown in a frame of a trusted CMS address.
- Ready-made website starters for Nuxt, Next.js, React, Vue and Angular, and a generated component scaffold for every content type in the chosen framework.
- A delivery API (`GET /page/<path>`) with resolved images, links and rich text as structured JSON, generated TypeScript types, search, redirects, sitemap and live updates.
- Content types you define yourself, nested elements, records (collections), templates and global blocks.
- Working copy and published version, version history, scheduled publishing, publishing several pages together, trash.
- Multilingual pages with translated addresses and a hint when the original has changed.
- Users, roles built from single permissions, page areas, two-factor sign-in, passkeys, invitations and password reset by email.
- An optional AI assistant (drafts pages, fills elements, translates; every change is a proposal) and a built-in MCP server for AI agents. Everything works without AI.
- Extensions written in TypeScript; bundled extensions for forms and webhooks.
- One-click updates with a trial run and automatic rollback, daily verified backups, a Docker image, cookie-free visitor statistics.

The [Features](features.md) page lists everything.
