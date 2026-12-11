import fs from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
// @ts-expect-error – reines Node-Skript ohne Typen
import { buildFiles, inline, loadNav, outdated, parseSource, renderMarkdown, SITE_DIR, SITE_URL, slugify } from '../../scripts/build-site-docs.mjs';

/** Dokumentation der Website: englisches Markdown unter docs/en → statische Seiten unter site/docs */
const render = (md: string, link?: (href: string) => string) => (renderMarkdown(md, link) as { html: string; headings: { id: string; text: string }[] });

describe('Doku der Website: Markdown', () => {
  it('reicht HTML aus den Quellen nie durch', () => {
    const { html } = render('Ein <script>alert(1)</script> und <b onclick="x()">fett</b> & mehr.\n\n## Titel <img src=x onerror=alert(1)>\n\n| A | B |\n| --- | --- |\n| <i>x</i> | `<td>` |\n\n```html\n<script>alert(2)</script>\n```\n');
    expect(html).not.toMatch(/<script|<b |<i>|<img src=x|onerror=alert\(1\)>/);
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).toContain('<code>&lt;td&gt;</code>');
    expect(html).toContain('&lt;script&gt;alert(2)&lt;/script&gt;</code></pre>');
  });

  it('lässt in Links nur harmlose Adressen zu', () => {
    expect(inline('[a](javascript:alert(1))')).toContain('href="#"');
    expect(inline('[a](data:text/html,x)')).toContain('href="#"');
    expect(inline('[a](https://example.org/x?y=1)')).toBe('<a href="https://example.org/x?y=1" rel="noopener">a</a>');
    expect(inline('[Docker](installation.md#docker)', (href: string) => `../${href.replace('.md', '/')}`)).toBe('<a href="../installation/#docker">Docker</a>');
    expect(inline('[x](" onmouseover="alert(1))')).not.toContain('onmouseover="alert');
  });

  it('kennt Überschriften, Listen, Tabellen, Code und Hinweise', () => {
    const { html, headings } = render(
      [
        '## Fetching `content`',
        '',
        'Ein Absatz mit **fett**, *kursiv* und `code`,',
        'der über zwei Zeilen geht.',
        '',
        '- eins',
        '- zwei',
        '  - zwei-a',
        '- drei',
        '',
        '1. erstens',
        '2. zweitens',
        '   mit Fortsetzung',
        '',
        '| Variable | Default |',
        '| --- | --- |',
        '| `PORT` | `4000` |',
        '| a \\| b | c |',
        '',
        '> **Warning:** Vorsicht',
        '> auf zwei Zeilen.',
        '',
        '```bash',
        'npm start',
        '```',
        '',
        '### Unterpunkt',
        '## Fetching content',
      ].join('\n'),
    );
    expect(html).toContain('<h2 id="fetching-content">Fetching <code>content</code><a class="anchor" href="#fetching-content"');
    // Gleiche Überschrift ein zweites Mal: eigene Sprungmarke
    expect(html).toContain('<h2 id="fetching-content-2">');
    expect(headings).toEqual([{ id: 'fetching-content', text: 'Fetching content' }, { id: 'fetching-content-2', text: 'Fetching content' }]);
    expect(html).toContain('<p>Ein Absatz mit <strong>fett</strong>, <em>kursiv</em> und <code>code</code>, der über zwei Zeilen geht.</p>');
    expect(html).toContain('<ul><li>eins</li><li>zwei<ul><li>zwei-a</li></ul></li><li>drei</li></ul>');
    expect(html).toContain('<ol><li>erstens</li><li>zweitens mit Fortsetzung</li></ol>');
    expect(html).toContain('<th>Variable</th><th>Default</th>');
    expect(html).toContain('<td><code>PORT</code></td><td><code>4000</code></td>');
    expect(html).toContain('<td>a | b</td><td>c</td>');
    expect(html).toContain('<aside class="callout warning"><strong>Warning</strong><p>Vorsicht auf zwei Zeilen.</p></aside>');
    expect(html).toContain('<pre data-lang="bash"><code>npm start</code></pre>');
    expect(html).toContain('<h3 id="unterpunkt">');
    // Sternchen in Code und in Pfaden bleiben, was sie sind
    expect(inline('`a * b * c` und starters/*/README.md')).toBe('<code>a * b * c</code> und starters/*/README.md');
    expect(slugify('What you get – and `why`?')).toBe('what-you-get-and-why');
  });

  it('liest die Kopfzeilen einer Seite', () => {
    expect(parseSource('---\ntitle: Quick start\ndescription: "In five minutes: install it."\nupdated: 2026-12-11\n---\n\n## Los\n')).toEqual({
      meta: { title: 'Quick start', description: 'In five minutes: install it.', updated: '2026-12-11' },
      body: '\n## Los\n',
    });
  });
});

describe('Doku der Website: Seiten', () => {
  let nav: { groups: { title: string; pages: string[] }[]; pages: { slug: string; title: string; description: string; body: string; index: boolean }[] };
  let files: Map<string, string>;
  beforeAll(() => {
    nav = loadNav();
    files = buildFiles();
  });

  it('ist auf dem Stand der Quellen', () => {
    // Neu bauen mit: node scripts/build-site-docs.mjs
    expect(outdated()).toEqual([]);
  });

  it('hat für jede Seite Titel und eine Beschreibung, die in ein Suchergebnis passt', () => {
    expect(nav.pages.length).toBeGreaterThan(15);
    expect(nav.pages[0]).toMatchObject({ slug: 'introduction', index: true });
    for (const page of nav.pages) {
      expect(page.title.length, page.slug).toBeLessThanOrEqual(40);
      expect(page.description.length, `${page.slug}: ${page.description}`).toBeLessThanOrEqual(160);
      expect(page.description.length, page.slug).toBeGreaterThan(40);
      // Die Überschrift der Seite kommt aus den Kopfzeilen – im Text beginnen Abschnitte bei ##
      // (Kommentarzeilen in Code-Blöcken sind keine Überschriften)
      expect(page.body.replace(/^```[\s\S]*?^```/gm, ''), page.slug).not.toMatch(/^# /m);
    }
    expect(new Set(nav.pages.map((p) => p.title)).size).toBe(nav.pages.length);
  });

  it('verweist nur auf Seiten, Sprungmarken und Dateien, die es gibt', () => {
    const anchors = new Map<string, Set<string>>();
    for (const [rel, html] of files) if (rel.endsWith('index.html')) anchors.set(rel, new Set([...html.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]!)));
    for (const [rel, html] of files) {
      if (!rel.endsWith('index.html')) continue;
      for (const [, href] of html.matchAll(/ (?:href|src)="([^"]+)"/g)) {
        if (/^(https?:|mailto:|data:)/.test(href!)) continue;
        const [target, hash] = href!.split('#');
        const resolved = target ? path.posix.normalize(path.posix.join(path.posix.dirname(rel), target)) : rel;
        const file = resolved.endsWith('/') || resolved === '.' ? path.posix.join(resolved, 'index.html') : resolved;
        const exists = files.has(file) || fs.existsSync(path.join(SITE_DIR, file));
        expect(exists, `${rel} → ${href}`).toBe(true);
        if (hash && anchors.has(file)) expect(anchors.get(file)!.has(hash), `${rel} → ${href}`).toBe(true);
      }
    }
  });

  it('steht in der Sitemap und in den Dateien für Sprachmodelle', () => {
    const sitemap = files.get('sitemap.xml')!;
    expect(sitemap).toContain(`<loc>${SITE_URL}</loc>`);
    for (const page of nav.pages) expect(sitemap, page.slug).toContain(`<loc>${SITE_URL}docs/${page.index ? '' : `${page.slug}/`}</loc>`);
    const llms = files.get('llms.txt')!;
    expect(llms.startsWith('# Elysium CMS\n\n> ')).toBe(true);
    for (const page of nav.pages) expect(llms, page.slug).toContain(`](${SITE_URL}docs/${page.index ? '' : `${page.slug}/`}): ${page.description}`);
    const full = files.get('llms-full.txt')!;
    for (const page of nav.pages) expect(full, page.slug).toContain(`# ${page.title}\n\nSource: ${SITE_URL}docs/`);
    // In den Textdateien führen Verweise auf die Website, nicht auf Dateinamen
    expect(`${llms}${full}`).not.toMatch(/\]\([\w-]+\.md[#)]/);
    // Im Repo liegt dieselbe Kurzfassung neben der README – dort führen die Verweise auf die Markdown-Dateien, die es gibt
    const repo = files.get('../llms.txt')!;
    expect(repo.startsWith('# Elysium CMS\n\n> ')).toBe(true);
    const targets = [...repo.matchAll(/\]\((docs\/[\w/.-]+\.md)(#[\w-]*)?\)/g)].map((m) => m[1]!);
    expect(targets.length).toBeGreaterThan(nav.pages.length);
    for (const target of targets) expect(fs.existsSync(path.join(SITE_DIR, '..', target)), target).toBe(true);
  });

  it('erwähnt nirgends, womit an Elysium CMS gearbeitet wird', () => {
    for (const page of nav.pages) expect(page.body, page.slug).not.toMatch(/\b(Claude Code|Copilot|Cursor|ChatGPT)\b.*\b(built|written|developed|generated) (with|by)\b|\b(built|written|developed|generated) (with|by) (AI|an AI|Claude|ChatGPT|Copilot)\b/i);
  });
});
