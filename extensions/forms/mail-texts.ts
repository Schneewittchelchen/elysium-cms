import type { MailLang } from '@elysium/server/extension';

/** Texte der Mail zu einer Einsendung – in jeder Mail-Sprache. Platzhalter: `{page}` = Titel der Seite mit dem Formular */
type Key = 'subject' | 'intro' | 'open' | 'yes' | 'no';

export const FORM_MAIL_TEXTS: Record<MailLang, Record<Key, string>> = {
  de: { subject: 'Neue Einsendung: {page}', intro: 'Auf der Seite „{page}“ wurde ein Formular abgeschickt:', open: 'Einsendungen ansehen', yes: 'Ja', no: 'Nein' },
  en: { subject: 'New submission: {page}', intro: 'A form was submitted on the page “{page}”:', open: 'View submissions', yes: 'Yes', no: 'No' },
  es: { subject: 'Nuevo envío: {page}', intro: 'Se ha enviado un formulario en la página «{page}»:', open: 'Ver envíos', yes: 'Sí', no: 'No' },
  fr: { subject: 'Nouvel envoi : {page}', intro: 'Un formulaire a été envoyé sur la page « {page} » :', open: 'Voir les envois', yes: 'Oui', no: 'Non' },
  it: { subject: 'Nuovo invio: {page}', intro: 'È stato inviato un modulo nella pagina “{page}”:', open: 'Vedi gli invii', yes: 'Sì', no: 'No' },
  ja: { subject: '新しい送信: {page}', intro: 'ページ「{page}」でフォームが送信されました:', open: '送信内容を見る', yes: 'はい', no: 'いいえ' },
  nl: { subject: 'Nieuwe inzending: {page}', intro: 'Op de pagina ‘{page}’ is een formulier verstuurd:', open: 'Inzendingen bekijken', yes: 'Ja', no: 'Nee' },
  zh: { subject: '新提交：{page}', intro: '页面“{page}”上提交了一份表单：', open: '查看提交内容', yes: '是', no: '否' },
};

/** Text in der Sprache `lang`, Platzhalter in geschweiften Klammern ersetzt */
export function formMailText(lang: MailLang, key: Key, vars: Record<string, string> = {}): string {
  return (FORM_MAIL_TEXTS[lang] ?? FORM_MAIL_TEXTS.en)[key].replace(/\{(\w+)\}/g, (all, name: string) => vars[name] ?? all);
}
