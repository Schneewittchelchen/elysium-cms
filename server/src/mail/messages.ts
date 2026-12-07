import type { OutgoingMail } from '../core/mail';
import { UI_LANGUAGES } from '../auth/session';
import en from './locales/en.json' with { type: 'json' };
import es from './locales/es.json' with { type: 'json' };
import fr from './locales/fr.json' with { type: 'json' };
import it from './locales/it.json' with { type: 'json' };
import ja from './locales/ja.json' with { type: 'json' };
import nl from './locales/nl.json' with { type: 'json' };
import zh from './locales/zh.json' with { type: 'json' };

/** Sprache einer Mail – dieselben Sprachen wie die Oberfläche */
export type MailLang = (typeof UI_LANGUAGES)[number];

/**
 * Mail-Texte. Deutsch ist der Schlüssel, wie in der Oberfläche; die Übersetzungen stehen in
 * `locales/<sprache>.json`. Platzhalter in geschweiften Klammern werden beim Bauen ersetzt.
 */
const T = {
  hello: 'Hallo {name},',
  helloPlain: 'Hallo,',
  linkFallback: 'Falls der Knopf nicht funktioniert, kopiere diesen Link in deinen Browser:',
  resetSubject: 'Neues Passwort für {site}',
  resetIntro: 'für dein Konto bei {site} wurde ein neues Passwort angefordert. Über diesen Link legst du es fest:',
  resetButton: 'Neues Passwort festlegen',
  resetLifetime: 'Der Link gilt eine Stunde und funktioniert nur einmal.',
  resetIgnore: 'Wenn du kein neues Passwort angefordert hast, kannst du diese Mail einfach ignorieren. Dein bisheriges Passwort bleibt gültig.',
  inviteSubject: 'Einladung zu {site}',
  inviteIntro: '{invitedBy} hat dich zu {site} eingeladen. Über diesen Link legst du dein Passwort fest:',
  inviteButton: 'Einladung annehmen',
  inviteLifetime: 'Der Link gilt 7 Tage.',
  inviteInactive: 'Dein Konto muss noch von einem Administrator freigeschaltet werden. Danach kannst du dich anmelden.',
  inviteIgnore: 'Wenn du mit dieser Einladung nichts anfangen kannst, ignoriere diese Mail einfach.',
  testSubject: 'Test-Mail von {site}',
  testBody: 'der Mail-Versand von {site} funktioniert. Diese Test-Mail kannst du einfach löschen.',
  testLinks: 'Links in Mails führen zu {url}',
} as const;

/** Alle deutschen Schlüssel – jede Sprachdatei muss genau diese enthalten (geprüft im Test) */
export const MAIL_KEYS: readonly string[] = Object.values(T);

const DICTS: Partial<Record<MailLang, Record<string, string>>> = { en, es, fr, it, ja, nl, zh };

/** Sprache aus `users.ui_language` – unbekannt oder leer: die Ersatzsprache (Standard Deutsch) */
export function mailLangOf(uiLanguage: string | null, fallback: MailLang = 'de'): MailLang {
  return (UI_LANGUAGES as readonly string[]).includes(uiLanguage ?? '') ? (uiLanguage as MailLang) : fallback;
}

type Vars = Record<string, string>;

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/** Übersetzt und ersetzt Platzhalter in einem Durchgang – ein Name mit „{site}“ bleibt so, wie er ist */
function fill(template: string, vars: Vars, esc: (s: string) => string): string {
  return esc(template).replace(/\{(\w+)\}/g, (m, key: string) => (Object.hasOwn(vars, key) ? esc(vars[key]) : m));
}

function translator(lang: MailLang) {
  const dict = DICTS[lang] ?? {};
  const tr = (de: string) => dict[de] || de;
  return {
    text: (de: string, vars: Vars = {}) => fill(tr(de), vars, (s) => s),
    html: (de: string, vars: Vars = {}) => fill(tr(de), vars, escapeHtml),
  };
}

interface Body {
  lang: MailLang;
  subject: string;
  /** Absätze vor dem Link (schon übersetzt, Klartext und HTML) */
  before: { text: string; html: string }[];
  link?: { url: string; button: string; fallback: string };
  after: { text: string; html: string }[];
}

const P = 'margin:0 0 16px';

/** Klartext und schlichtes HTML: ein Knopf, darunter die Adresse – keine Bilder, nichts von außen */
function render(to: string, b: Body): OutgoingMail {
  const text = [...b.before.map((p) => p.text), ...(b.link ? [b.link.url] : []), ...b.after.map((p) => p.text)].join('\n\n');
  const para = (html: string) => `<p style="${P}">${html}</p>`;
  const link = b.link
    ? [
        `<p style="margin:0 0 24px"><a href="${escapeHtml(b.link.url)}" style="display:inline-block;padding:10px 18px;background:#1c1917;color:#ffffff;text-decoration:none;border-radius:6px;font-weight:600">${b.link.button}</a></p>`,
        `<p style="${P};font-size:13px;color:#57534e">${b.link.fallback}<br><a href="${escapeHtml(b.link.url)}" style="color:#57534e;word-break:break-all">${escapeHtml(b.link.url)}</a></p>`,
      ]
    : [];
  const html = [
    '<!DOCTYPE html>',
    `<html lang="${b.lang}">`,
    `<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(b.subject)}</title></head>`,
    '<body style="margin:0;padding:24px;background:#f5f5f4;color:#1c1917;font-family:-apple-system,BlinkMacSystemFont,\'Segoe UI\',Roboto,Helvetica,Arial,sans-serif;font-size:15px;line-height:1.5">',
    '<div style="max-width:520px;margin:0 auto;padding:28px;background:#ffffff;border-radius:8px">',
    ...b.before.map((p) => para(p.html)),
    ...link,
    ...b.after.map((p) => para(p.html)),
    '</div>',
    '</body>',
    '</html>',
  ].join('\n');
  return { to, subject: b.subject, text, html };
}

/** Beide Fassungen eines Absatzes */
function both(t: ReturnType<typeof translator>, de: string, vars: Vars = {}) {
  return { text: t.text(de, vars), html: t.html(de, vars) };
}

/** „Passwort vergessen“: Link `<basis>/admin/reset?token=…`, gültig eine Stunde */
export function resetMail(p: { lang: MailLang; to: string; name: string; siteName: string; url: string }): OutgoingMail {
  const t = translator(p.lang);
  const vars = { name: p.name, site: p.siteName };
  return render(p.to, {
    lang: p.lang,
    subject: t.text(T.resetSubject, vars),
    before: [both(t, T.hello, vars), both(t, T.resetIntro, vars)],
    link: { url: p.url, button: t.html(T.resetButton), fallback: t.html(T.linkFallback) },
    after: [both(t, T.resetLifetime), both(t, T.resetIgnore)],
  });
}

/** Einladung: Link `<basis>/admin/invite?token=…`, gültig 7 Tage; bei deaktivierten Konten mit Hinweis auf die Freischaltung */
export function inviteMail(p: {
  lang: MailLang;
  to: string;
  name: string;
  siteName: string;
  url: string;
  invitedBy: string;
  inactive: boolean;
}): OutgoingMail {
  const t = translator(p.lang);
  const vars = { name: p.name, site: p.siteName, invitedBy: p.invitedBy };
  return render(p.to, {
    lang: p.lang,
    subject: t.text(T.inviteSubject, vars),
    before: [both(t, T.hello, vars), both(t, T.inviteIntro, vars)],
    link: { url: p.url, button: t.html(T.inviteButton), fallback: t.html(T.linkFallback) },
    after: [both(t, T.inviteLifetime), ...(p.inactive ? [both(t, T.inviteInactive)] : []), both(t, T.inviteIgnore)],
  });
}

/** Test-Mail aus den Einstellungen – nennt die Adresse, zu der Links in Mails führen (fehlt sie, entfällt die Zeile) */
export function testMail(p: { lang: MailLang; to: string; siteName: string; baseUrl?: string | null }): OutgoingMail {
  const t = translator(p.lang);
  const vars = { site: p.siteName };
  return render(p.to, {
    lang: p.lang,
    subject: t.text(T.testSubject, vars),
    before: [both(t, T.helloPlain), both(t, T.testBody, vars), ...(p.baseUrl ? [both(t, T.testLinks, { url: p.baseUrl })] : [])],
    after: [],
  });
}

/**
 * Mail einer Extension (`ctx.mail.send`) im selben Layout: Leerzeilen trennen Absätze, einfache Zeilenumbrüche
 * bleiben welche; alles wird maskiert, der Link wird zum Knopf (Beschriftung von der Extension, Hinweis darunter übersetzt)
 */
export function extensionMail(p: { lang: MailLang; to: string; subject: string; text: string; link?: { url: string; label: string } }): OutgoingMail {
  const t = translator(p.lang);
  const paragraphs = p.text
    .replace(/\r\n?/g, '\n')
    .split(/\n[ \t]*\n/)
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => ({ text: s, html: escapeHtml(s).replace(/\n/g, '<br>') }));
  return render(p.to, {
    lang: p.lang,
    subject: p.subject,
    before: paragraphs,
    ...(p.link ? { link: { url: p.link.url, button: escapeHtml(p.link.label), fallback: t.html(T.linkFallback) } } : {}),
    after: [],
  });
}
