# Contributing to Elysium CMS

Thanks for your interest in improving Elysium CMS! Bug reports, ideas, documentation fixes and code are all welcome.

## Before you start

- **Found a bug or have an idea?** Open an [issue](../../issues/new/choose) first, so we can agree on the approach before you invest time.
- **Found a security problem?** Please do **not** open a public issue – follow [SECURITY.md](SECURITY.md) instead.
- **Small fixes** (typos, docs, obvious bugs) can go straight to a pull request.

Please follow our [Code of Conduct](CODE_OF_CONDUCT.md) in all project spaces.

## Setting up

Requirements: **Node.js 22** or newer and Git.

```bash
git clone https://github.com/Schneewittchelchen/elysium-cms.git
cd elysium-cms
npm install
npm run dev
```

The server prints a link to the setup wizard on first start. The admin interface runs at http://localhost:5173/admin/ with hot reload, the API at http://localhost:4000.

To start over with an empty installation, stop the server and delete the `data/` folder.

## Making changes

1. Create a branch from `main`.
2. Make your change and keep it focused – one topic per pull request.
3. Add or update tests for server behaviour (`server/test/`).
4. Run the checks:

   ```bash
   npm test            # server tests (Vitest)
   npm run typecheck   # TypeScript for server and admin
   ```

5. Open a pull request and describe **what** changed and **why**.

### Project layout

```
server/                    Fastify app: content, delivery API, auth, extensions, CLI
admin/                     Admin interface (Vue 3, Tailwind CSS 4)
  i18n/                    Build step that makes the German UI texts translatable
  src/locales/             Dictionaries for the interface languages
extensions/                Bundled extensions (forms, webhooks, reading-time, ai-pages)
packages/create-elysium-cms/  The installer
docs/                      Detailed reference (German)
```

### Interface texts and translations

The admin interface is written in **German** in the source code. A Vite plugin makes these texts translatable at build time, and the dictionaries in `admin/src/locales/` hold the translations (English, French, Spanish, Italian, Dutch, Chinese, Japanese).

- Write new UI texts in German, in plain words that editors without IT knowledge understand.
- After changing UI texts, list the missing translations:

  ```bash
  cd admin
  npm run i18n -- --missing
  ```

  Add translations where you can. Missing entries fall back to German, so nothing breaks if a translation is left out.
- Don't compare visible texts in code (e.g. `if (label === 'Speichern')`) – use IDs instead, because texts are translated.

### Code style

- TypeScript everywhere; keep types strict.
- Match the style of the surrounding code (formatting, naming, comments).
- Prefer small, readable functions over clever ones.
- Commit messages: a short summary line in German or English, e.g. `Media: keep focal point when replacing an image`.

## License

By contributing, you agree that your contributions are licensed under the [MIT License](LICENSE), like the rest of the project.
