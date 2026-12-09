import type { MailLang } from '@elysium/server/extension';

/**
 * Texte der Mail zu einer Einsendung – in jeder Mail-Sprache. Platzhalter: `{page}` = Titel der Seite mit dem Formular,
 * `{form}` = Name des Formulars
 */
type Key = 'subject' | 'intro' | 'open' | 'yes' | 'no';

export const FORM_MAIL_TEXTS: Record<MailLang, Record<Key, string>> = {
  de: { subject: 'Neue Einsendung: {form} – {page}', intro: 'Auf der Seite „{page}“ wurde das Formular „{form}“ abgeschickt:', open: 'Einsendungen ansehen', yes: 'Ja', no: 'Nein' },
  en: { subject: 'New submission: {form} – {page}', intro: 'The form “{form}” was submitted on the page “{page}”:', open: 'View submissions', yes: 'Yes', no: 'No' },
  es: { subject: 'Nuevo envío: {form} – {page}', intro: 'Se ha enviado el formulario «{form}» en la página «{page}»:', open: 'Ver envíos', yes: 'Sí', no: 'No' },
  fr: { subject: 'Nouvel envoi : {form} – {page}', intro: 'Le formulaire « {form} » a été envoyé sur la page « {page} » :', open: 'Voir les envois', yes: 'Oui', no: 'Non' },
  it: { subject: 'Nuovo invio: {form} – {page}', intro: 'Il modulo “{form}” è stato inviato nella pagina “{page}”:', open: 'Vedi gli invii', yes: 'Sì', no: 'No' },
  ja: { subject: '新しい送信: {form} – {page}', intro: 'ページ「{page}」でフォーム「{form}」が送信されました:', open: '送信内容を見る', yes: 'はい', no: 'いいえ' },
  nl: { subject: 'Nieuwe inzending: {form} – {page}', intro: 'Het formulier ‘{form}’ is verstuurd op de pagina ‘{page}’:', open: 'Inzendingen bekijken', yes: 'Ja', no: 'Nee' },
  zh: { subject: '新提交：{form} – {page}', intro: '页面“{page}”上提交了表单“{form}”：', open: '查看提交内容', yes: '是', no: '否' },
};

/** Text in der Sprache `lang`, Platzhalter in geschweiften Klammern ersetzt */
export function formMailText(lang: MailLang, key: Key, vars: Record<string, string> = {}): string {
  return (FORM_MAIL_TEXTS[lang] ?? FORM_MAIL_TEXTS.en)[key].replace(/\{(\w+)\}/g, (all, name: string) => vars[name] ?? all);
}
