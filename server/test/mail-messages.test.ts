import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { UI_LANGUAGES } from '../src/auth/session';
import { MAIL_KEYS, inviteMail, mailLangOf, resetMail, testMail } from '../src/mail/messages';

const LOCALES = path.join(path.dirname(fileURLToPath(import.meta.url)), '../src/mail/locales');
const placeholders = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort();

const RESET = { to: 'eve@example.com', name: 'Eve', siteName: 'Meine Seite', url: 'https://cms.example.com/admin/reset?token=abc_DEF-123' };
const INVITE = { to: 'eve@example.com', name: 'Eve', siteName: 'Meine Seite', url: 'https://cms.example.com/admin/invite?token=xyz', invitedBy: 'Ada Admin', inactive: false };

describe('Mail-Texte', () => {
  it('every language has every key', () => {
    const files = fs.readdirSync(LOCALES).filter((f) => f.endsWith('.json')).sort();
    expect(files).toEqual(UI_LANGUAGES.filter((l) => l !== 'de').map((l) => `${l}.json`).sort());
    for (const file of files) {
      const dict = JSON.parse(fs.readFileSync(path.join(LOCALES, file), 'utf8')) as Record<string, string>;
      expect(Object.keys(dict).sort(), file).toEqual([...MAIL_KEYS].sort());
      for (const [de, translated] of Object.entries(dict)) {
        expect(translated.trim(), `${file}: ${de}`).not.toBe('');
        expect(placeholders(translated), `${file}: ${de}`).toEqual(placeholders(de));
      }
    }
  });

  it('html escapes names', () => {
    const reset = resetMail({ ...RESET, lang: 'de', name: '<b>Eve</b>', siteName: 'A & B' });
    expect(reset.html).toContain('&lt;b&gt;Eve&lt;/b&gt;');
    expect(reset.html).not.toContain('<b>Eve</b>');
    expect(reset.html).toContain('A &amp; B');
    // Im Klartext bleibt alles, wie es ist
    expect(reset.text).toContain('<b>Eve</b>');

    const invite = inviteMail({ ...INVITE, lang: 'en', invitedBy: '<i>Ada</i>', url: 'https://x.example/admin/invite?token=a&b="c"' });
    expect(invite.html).toContain('&lt;i&gt;Ada&lt;/i&gt;');
    expect(invite.html).not.toContain('<i>Ada</i>');
    expect(invite.html).toContain('href="https://x.example/admin/invite?token=a&amp;b=&quot;c&quot;"');
  });

  it('contains link and lifetime', () => {
    const reset = resetMail({ ...RESET, lang: 'de' });
    expect(reset.to).toBe('eve@example.com');
    expect(reset.subject).toBe('Neues Passwort für Meine Seite');
    expect(reset.text).toContain(RESET.url);
    expect(reset.text).toContain('eine Stunde');
    expect(reset.html).toContain(`href="${RESET.url}"`);
    // Die Adresse steht auch sichtbar unter dem Knopf
    expect(reset.html).toContain(`>${RESET.url}</a>`);

    const invite = inviteMail({ ...INVITE, lang: 'de' });
    expect(invite.subject).toBe('Einladung zu Meine Seite');
    for (const body of [invite.text, invite.html]) {
      expect(body).toContain('7 Tage');
      expect(body).toContain('Ada Admin');
      expect(body).toContain(INVITE.url);
    }
  });

  it('test mail names the link address, escaped in HTML', () => {
    const test = testMail({ lang: 'de', to: 'ada@example.com', siteName: 'Meine Seite', baseUrl: 'https://cms.example.com/a?b=<c>&d' });
    expect(test.text).toContain('Links in Mails führen zu https://cms.example.com/a?b=<c>&d');
    expect(test.html).toContain('Links in Mails führen zu https://cms.example.com/a?b=&lt;c&gt;&amp;d');
    expect(test.html).not.toContain('<c>');
    expect(testMail({ lang: 'fr', to: 'ada@example.com', siteName: 'S', baseUrl: 'https://cms.example.com' }).text).toContain('Les liens dans les e-mails mènent à https://cms.example.com');
    // Ohne Adresse entfällt die Zeile
    expect(testMail({ lang: 'de', to: 'ada@example.com', siteName: 'S', baseUrl: null }).text).not.toContain('Links in Mails');
  });

  it('mentions activation only for inactive accounts', () => {
    const sentence = 'Administrator freigeschaltet';
    expect(inviteMail({ ...INVITE, lang: 'de' }).text).not.toContain(sentence);
    const inactive = inviteMail({ ...INVITE, lang: 'de', inactive: true });
    expect(inactive.text).toContain(sentence);
    expect(inactive.html).toContain(sentence);
  });

  it('uses the language of the person', () => {
    const reset = resetMail({ ...RESET, lang: 'en' });
    expect(reset.subject).toBe('New password for Meine Seite');
    expect(reset.html).toContain('<html lang="en">');
    expect(inviteMail({ ...INVITE, lang: 'fr' }).text).toContain('Ada Admin vous invite à rejoindre Meine Seite.');
    const test = testMail({ lang: 'nl', to: 'ada@example.com', siteName: 'Meine Seite' });
    expect(test.to).toBe('ada@example.com');
    expect(test.subject).toContain('Meine Seite');
    expect(test.subject).not.toBe(testMail({ lang: 'de', to: 'ada@example.com', siteName: 'Meine Seite' }).subject);
  });

  it('keeps placeholders in values literal', () => {
    const reset = resetMail({ ...RESET, lang: 'de', name: 'Eve {site}' });
    expect(reset.text).toContain('Hallo Eve {site},');
    expect(reset.html).toContain('Hallo Eve {site},');
  });

  it('uses German for a key missing in a language file', async () => {
    const en = JSON.parse(fs.readFileSync(path.join(LOCALES, 'en.json'), 'utf8')) as Record<string, string>;
    delete en['Der Link gilt eine Stunde und funktioniert nur einmal.'];
    vi.resetModules();
    vi.doMock('../src/mail/locales/en.json', () => ({ default: en }));
    try {
      const fresh = await import('../src/mail/messages');
      const reset = fresh.resetMail({ ...RESET, lang: 'en' });
      expect(reset.text).toContain('Der Link gilt eine Stunde und funktioniert nur einmal.');
      expect(reset.subject).toBe('New password for Meine Seite');
    } finally {
      vi.doUnmock('../src/mail/locales/en.json');
      vi.resetModules();
    }
  });

  it('falls back to German', () => {
    expect(mailLangOf(null)).toBe('de');
    expect(mailLangOf('xx')).toBe('de');
    expect(mailLangOf('ja')).toBe('ja');
    expect(mailLangOf(null, 'en')).toBe('en');
  });
});
