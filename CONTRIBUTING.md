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
- Commit messages in English: a short summary line, e.g. `Media: keep focal point when replacing an image`.

## Releasing

For maintainers. New installations and the update assistant only pick up **published** GitHub releases that carry the release package (`elysium-cms-<version>.tar.gz`, its `.sha256` file, `manifest.json` and its signature `manifest.json.sig`).

**Once: the signing key.** From 0.9 on, installations only install updates whose `manifest.json` is signed with the release key. Create it once, before the first signed release:

```bash
# Private key OUTSIDE the repository (the script refuses paths inside it); public key goes to server/release-signing-key.pub
node scripts/release-key.mjs ~/elysium-release-signing.key
# Store the private key as a repository secret (Settings → Secrets and variables → Actions)
gh secret set ELYSIUM_RELEASE_SIGNING_KEY < ~/elysium-release-signing.key
# Commit the public key – every version ships it and checks the next update with it
git add server/release-signing-key.pub
git commit -m "Release signing key for verified updates"
```

Keep the private key in your password manager and delete the file afterwards. Without the secret, or with a secret that doesn't match the committed public key, the release workflow stops before publishing. If the key is ever lost or leaked, create a new pair, commit the new public key and release a version: installations accept it with the old key, and check every later update with the new one. A leaked key must be replaced at once, since whoever holds it can sign updates.

1. **Bump the version** in the root `package.json` (SemVer, e.g. `0.6.0`, or `0.6.0-beta` for a pre-release). Commit it on `main`.
2. **Tag the commit** with exactly that version, prefixed with `v`, and push the tag:

   ```bash
   git tag v0.6.0
   git push origin v0.6.0
   ```

3. **The workflow builds the package** (`.github/workflows/release.yml`): it stops if tag and `package.json` don't match, runs `npm ci`, `npm test` and `npm run typecheck` (and stops if one fails), builds the admin interface, packs the release with `scripts/build-release.mjs`, signs `manifest.json` with `scripts/sign-release.mjs` and attaches the four files to a **draft** release (marked as pre-release if the version has a suffix like `-beta`). To try the package locally: `node scripts/build-release.mjs out`.

   Building and testing run in a `build` job that can only read the repository (no npm package ever sees a token that can write releases). A separate `sign` job sees the secret `ELYSIUM_RELEASE_SIGNING_KEY`, installs nothing and only runs `scripts/sign-release.mjs`, which also checks the signature against `server/release-signing-key.pub`. A separate `publish` job only downloads the signed files and attaches them. It replaces files only on a **draft**: if the release is already published and has files, the workflow stops instead of overwriting them. Publish a new version to fix a published release. The actions are pinned to commit SHAs; update the SHA together with the version comment.
4. **Write the release notes** in the draft. If updating needs attention from people running Elysium CMS (a changed setting, a removed feature, an extension API change), add a section:

   ```markdown
   ### Breaking changes

   - What changed and what to do about it.
   ```

   The update assistant shows this section and asks for confirmation before updating.

   **First release with the update assistant:** installations of 0.5.x and older don't have it yet and have to update once by hand. Link (or copy) the section *"Installed before the update assistant (≤ 0.5.x)? Update once by hand"* from the README in the release notes.
5. **Publish** the release. From then on the installer installs it, and existing installations see the update (pre-releases only reach installations that run a pre-release or a version below 1.0, and new installations only while there's no stable release).

## License

By contributing, you agree that your contributions are licensed under the [MIT License](LICENSE), like the rest of the project.
