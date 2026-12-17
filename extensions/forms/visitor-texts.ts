/**
 * Antworten an Besucher (POST /submit/:id) – Deutsch für Seiten auf Deutsch, sonst Englisch (wie bei den Mails eine
 * Sprache, die fast jeder liest). Platzhalter: `{max}` = höchste Zahl an Zeichen.
 */
export type VisitorLang = 'de' | 'en';
type Key = 'required' | 'tick' | 'tooLong' | 'email' | 'invalid' | 'empty' | 'notFound' | 'thanks' | 'elapsed' | 'perVisitor' | 'perVisitorHour' | 'flood' | 'tokenRequired';

export const FORM_VISITOR_TEXTS: Record<VisitorLang, Record<Key, string>> = {
  de: {
    required: 'Bitte ausfüllen.',
    tick: 'Bitte ankreuzen.',
    tooLong: 'Höchstens {max} Zeichen.',
    email: 'Das ist keine gültige E-Mail-Adresse.',
    invalid: 'Bitte prüfe deine Angaben.',
    empty: 'Das Formular ist leer.',
    notFound: 'Dieses Formular gibt es nicht (mehr).',
    thanks: 'Vielen Dank! Deine Nachricht ist angekommen.',
    elapsed: 'elapsedMs fehlt: die Zeit in Millisekunden vom Anzeigen bis zum Absenden des Formulars.',
    perVisitor: 'Das waren viele Nachrichten in kurzer Zeit. Bitte warte eine Minute und versuche es dann noch einmal.',
    perVisitorHour: 'Von dir sind in der letzten Stunde schon einige Nachrichten angekommen. Bitte versuche es später noch einmal.',
    flood: 'Gerade kommen sehr viele Nachrichten an. Bitte versuche es in einer Stunde noch einmal.',
    tokenRequired: 'Dieses Formular nimmt gerade keine Einsendungen an.',
  },
  en: {
    required: 'Please fill in this field.',
    tick: 'Please tick this box.',
    tooLong: 'At most {max} characters.',
    email: 'This is not a valid email address.',
    invalid: 'Please check your entries.',
    empty: 'The form is empty.',
    notFound: 'This form is no longer available.',
    thanks: 'Thank you! Your message has arrived.',
    elapsed: 'elapsedMs is missing: the time in milliseconds from showing the form to sending it.',
    perVisitor: 'That was a lot of messages in a short time. Please wait a minute and try again.',
    perVisitorHour: 'We have already received several messages from you in the last hour. Please try again later.',
    flood: 'We are receiving a lot of messages right now. Please try again in an hour.',
    tokenRequired: 'This form is not accepting submissions at the moment.',
  },
};

/** Sprache der Antwort aus der Sprache der Seite („de“, „de-AT“ → Deutsch, alles andere → Englisch) */
export const visitorLang = (lang: string): VisitorLang => (/^de(?:[-_]|$)/i.test(lang.trim()) ? 'de' : 'en');

/** Text in der Sprache `lang`, Platzhalter in geschweiften Klammern ersetzt */
export function visitorText(lang: VisitorLang, key: Key, vars: Record<string, string | number> = {}): string {
  return FORM_VISITOR_TEXTS[lang][key].replace(/\{(\w+)\}/g, (all, name: string) => (vars[name] !== undefined ? String(vars[name]) : all));
}
