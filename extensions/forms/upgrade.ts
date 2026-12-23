import { FORM_TYPE, convertBundle, convertForms } from './convert';
import { convertElementData, convertIntroBundle, convertIntros } from './intro';
import type { ExtensionContext } from '@elysium/server/extension';

/** Formulare und Einleitungen aus älteren Versionen umstellen – beim Start und wo immer alte Stände zurückkommen */
export function registerUpgrade(ctx: ExtensionContext) {
  /**
   * Formulare aus Version 1.x umstellen (Felder im Element → eigenes Formular) – beim Start und, falls die Extension
   * erst später eingeschaltet wird, beim ersten Gebrauch. Fehler halten nichts auf: alte Elemente nehmen weiter an.
   */
  let converted = false;
  /** Einleitungen aus 0.9 (einfacher Text) in Richtext umstellen – `pageId`: nur auf dieser Seite */
  function introsConverted(pageId?: number) {
    try {
      const count = convertIntros(ctx, pageId === undefined ? {} : { pageId });
      if (count && pageId === undefined) ctx.log.info({ count }, 'Formulare: Einleitungen in Richtext umgestellt');
    } catch (err) {
      ctx.log.warn({ err, pageId }, 'Formulare: Einleitungen ließen sich nicht umstellen – sie werden weiter ausgeliefert');
    }
  }
  function ensureConverted() {
    if (converted) return;
    converted = true;
    introsConverted();
    try {
      const { converted: count, failed } = convertForms(ctx);
      if (count) ctx.log.info({ count }, 'Formulare: bestehende Formulare in den Bereich „Formulare“ übernommen');
      if (failed) ctx.log.warn({ failed }, 'Formulare: Einige Formulare ließen sich nicht umstellen – sie funktionieren weiter wie bisher');
    } catch (err) {
      ctx.log.warn({ err }, 'Formulare: Umstellung bestehender Formulare fehlgeschlagen – sie funktionieren weiter wie bisher');
    }
  }
  // Nur, wenn die Extension eingeschaltet ist (sonst gibt es den Typ für die Formulare nicht)
  try {
    if (ctx.content.contentTypes.list().some((t) => t.key === FORM_TYPE)) ensureConverted();
  } catch (err) {
    ctx.log.warn({ err }, 'Formulare: Umstellung bestehender Formulare fehlgeschlagen – sie funktionieren weiter wie bisher');
  }
  // Eine ältere Fassung einer Seite (Versionen, Papierkorb, Import) kann alte Formulare zurückbringen
  ctx.on('page:afterPublish', ({ page }) => {
    introsConverted(page.id);
    try {
      convertForms(ctx, { pageId: page.id });
    } catch (err) {
      ctx.log.warn({ err, pageId: page.id }, 'Formulare: Formular auf dieser Seite ließ sich nicht umstellen');
    }
  });

  // Seiten, die zurückkommen (Papierkorb, auch mit Unterseiten), können noch alte Formulare enthalten
  ctx.on('page:afterCreate', () => {
    introsConverted();
    try {
      convertForms(ctx);
    } catch (err) {
      ctx.log.warn({ err }, 'Formulare: Umstellung nach dem Anlegen einer Seite fehlgeschlagen');
    }
  });
  // Eine wiederhergestellte Version kann Einleitungen aus 0.9 zurückbringen
  ctx.on('page:afterUpdate', ({ page }) => introsConverted(page.id));
  // Wer noch „intro“ speichert (während des Updates offener Tab, eigene Programme), verliert den Text nicht
  ctx.before('element:input', ({ type, data }) => convertElementData(type, data) ?? undefined);
  // Exportdateien aus Version 1.x: Formulare werden beim Import zu Einträgen im Bereich „Formulare“
  ctx.transform('import:bundle', (bundle) => {
    try {
      bundle = convertIntroBundle(bundle);
    } catch (err) {
      ctx.log.warn({ err }, 'Formulare: Einleitungen aus der Exportdatei ließen sich nicht umstellen');
    }
    try {
      return convertBundle(ctx, bundle);
    } catch (err) {
      ctx.log.warn({ err }, 'Formulare: Formulare aus der Exportdatei ließen sich nicht umstellen');
      return bundle;
    }
  });

  return { ensureConverted };
}
