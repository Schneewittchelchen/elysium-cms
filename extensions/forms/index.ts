import { defineExtension } from '@elysium/server/extension';
import { ELEMENT_TYPE, FORM_TYPE } from './convert';
import { DEFAULT_KEEP_DAYS, FORM_FIELDS, type FormSettings } from './common';
import { createTables } from './tables';
import { registerUpgrade } from './upgrade';
import { registerDelivery } from './delivery';
import { createMail } from './mail';
import { createLimits } from './limits';
import { registerSubmit } from './submit';
import { createSubmissions, registerWidget } from './submissions';
import { registerUsage } from './usage';
import { registerModule } from './module';

/**
 * Formulare: Formulare (Kontakt, Anfrage, Rückruf …) entstehen im Backend unter „Formulare“ – mit Feldern, Text des
 * Knopfs, Meldung nach dem Absenden und auf Wunsch eigenen Empfängern. Auf einer Seite wählt das Element „Formular“
 * eines davon aus; ein Formular kann auf mehreren Seiten stehen. Das Frontend schickt die Eingaben an
 *
 *   POST /api/ext/forms/submit/<ID des Elements>
 *   { "values": ["Max", "max@example.com", "Hallo!"], "website": "", "elapsedMs": 8200 }
 *
 * („website“ ist das unsichtbare Feld und bleibt leer; „elapsedMs“ ist die Zeit vom Anzeigen bis zum Absenden und
 * muss mitkommen – unter 1,5 Sekunden gilt als Automat)
 *
 * und die Einsendungen landen im Backend unter „Formulare“ → „Einsendungen“ – auf Wunsch zusätzlich per Mail an bis zu
 * 5 Adressen. Geprüft wird hier auf dem Server (Pflichtfelder, E-Mail-Form, Längen) – was das Frontend prüft, ist nur
 * Komfort. Gegen Spam: ein unsichtbares Feld, das Menschen leer lassen („website“), eine Mindestzeit zum Ausfüllen und
 * Limits je Absender (je Minute und je Stunde). Gegen eine Flut (auch von vielen Absendern): Limits je Formular und
 * insgesamt je Stunde und höchstens 5000 gespeicherte Einsendungen. Was nach Werbung aussieht (viele Links), wird
 * gespeichert, aber nicht gemailt – und zählt nicht für die Limits je Formular und insgesamt. Dafür hat es einen eigenen,
 * kleinen Vorrat (500): Werbung verdrängt nie echte Einsendungen.
 * Antworten an Besucher: Deutsch, wenn `lang` Deutsch ist (ohne `lang`: die Standardsprache), sonst Englisch.
 *
 * Ausgeliefert wird das Element wie bis Version 1.x: `fields`, `submitLabel` und `success` stehen oben in den Daten des
 * Elements (übernommen aus dem gewählten, veröffentlichten Formular) – Frontends müssen nichts ändern. Daneben steht
 * `form`, das Formular selbst.
 */
export default defineExtension({
  name: 'forms',
  title: 'Formulare',
  version: '2.1.0',
  description: 'Formulare (Kontakt, Anfrage …) im Backend anlegen und mit dem Element „Formular“ auf Seiten einbinden. Einsendungen landen im Backend unter „Formulare“ – mit Spam-Schutz, Aufbewahrungsfrist und optionaler Benachrichtigung.',
  author: 'Elysium CMS',
  settings: [
    {
      key: 'notifyUrl',
      label: 'Bei jeder Einsendung benachrichtigen (Adresse)',
      type: 'text',
      // Geheim: Solche Adressen tragen oft den Schlüssel des Dienstes in sich
      secret: true,
      placeholder: 'https://hooks.example.com/…',
      help: 'Optional: Elysium CMS schickt jede Einsendung als JSON an diese Adresse – z. B. an einen Dienst, der daraus eine E-Mail oder Chat-Nachricht macht.',
    },
    {
      key: 'notifyEmail',
      label: 'Einsendungen per E-Mail an',
      type: 'text',
      placeholder: 'info@example.com, team@example.com',
      help: 'Optional: eine oder mehrere Adressen, durch Komma getrennt (höchstens 5). Gilt für alle Formulare ohne eigene Adressen. Braucht den eingerichteten Mail-Versand (Einstellungen → E-Mail).',
    },
    { key: 'keepDays', label: 'Einsendungen aufbewahren (Tage)', type: 'number', min: 1, max: 3650, placeholder: String(DEFAULT_KEEP_DAYS), help: 'Ältere Einsendungen werden von selbst gelöscht. Ohne Angabe: 180 Tage.' },
    {
      key: 'acceptWithoutToken',
      label: 'Einsendungen ohne API-Token annehmen',
      type: 'boolean',
      help: 'Nur wichtig, wenn die Auslieferung nicht öffentlich ist (Einstellungen → Auslieferung): Dann nehmen Formulare nur Einsendungen an, die mit einem API-Token kommen – etwa über den Server deiner Website. Schicken Besucher direkt aus dem Browser ab, schalte das ein.',
    },
  ],
  setup(ctx) {
    createTables(ctx);
    const settings = () => ctx.settings<FormSettings>();
    const keepDays = () => Math.min(Math.max(Math.round(Number(settings().keepDays) || DEFAULT_KEEP_DAYS), 1), 3650);
    const permission = ctx.registerPermission('view', 'Formular-Einsendungen ansehen und löschen');

    ctx.registerRecordType({
      key: FORM_TYPE,
      name: 'Formular',
      description: 'Ein Formular mit seinen Feldern – auf Seiten eingebunden mit dem Element „Formular“.',
      icon: 'Envelope',
      // Formulare stehen im eigenen Bereich „Formulare“ – nicht zusätzlich unter „Datensätze“
      menu: false,
      // Nach außen nur über Seiten (im Element „Formular“) – keine öffentliche Liste aller Formulare, keine Suche
      delivery: 'pages',
      fields: FORM_FIELDS,
    });
    ctx.registerContentType({
      key: ELEMENT_TYPE,
      name: 'Formular',
      description: 'Kontakt- oder Anfrageformular auf der Seite. Das Formular selbst legst du unter „Formulare“ an – dort stehen auch die Einsendungen.',
      icon: 'Envelope',
      group: 'Marketing',
      fields: [
        { key: 'headline', label: 'Überschrift', type: 'text', maxLength: 120 },
        // bis 0.9: „intro“ als einfacher Text – wird umgestellt und für ältere Websites weiter als Text ausgeliefert
        { key: 'text', label: 'Einleitung', type: 'richtext' },
        { key: 'form', label: 'Formular', type: 'record', recordType: FORM_TYPE, required: true, help: 'Formulare legst du unter „Formulare“ an. Ein Formular kann auf mehreren Seiten stehen.' },
      ],
    });

    const { ensureConverted } = registerUpgrade(ctx);
    const delivery = registerDelivery(ctx, ensureConverted);
    const mail = createMail(ctx, permission, settings);
    const limits = createLimits(ctx);
    registerSubmit(ctx, settings, delivery, mail, limits);

    // Aufbewahrungsfrist: täglich aufräumen (und nie mehr als LIMITS.keep behalten)
    const purge = () => ctx.db.prepare('DELETE FROM ext_forms_submissions WHERE created_at < ?').run(new Date(Date.now() - keepDays() * 86_400_000).toISOString()).changes + limits.trim();
    ctx.schedule({ key: 'aufraeumen', label: 'Alte Einsendungen löschen', everyMinutes: 24 * 60, run: () => void purge() });

    const submissions = createSubmissions(ctx, permission);
    registerWidget(ctx, permission, submissions);
    const { formUsage } = registerUsage(ctx);
    registerModule(ctx, { permission, settings, keepDays, ensureConverted, formUsage, mail, submissions });
  },
});
