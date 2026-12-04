// Vite-Plugin: macht die Texte der Oberfläche übersetzbar (siehe transform.mjs). Läuft vor dem Vue-Plugin, damit
// Vorlage und Skript schon umgeschrieben sind, wenn Vue sie übersetzt.
import path from 'node:path';
import { isTranslatable, transform } from './transform.mjs';

export default function uiLanguages() {
  let i18nModule = '';
  return {
    name: 'elysium-ui-languages',
    enforce: 'pre',
    configResolved(config) {
      i18nModule = path.join(config.root, 'src', 'lib', 'i18n.ts');
    },
    transform(code, id) {
      // Nur die Dateien selbst – Teilanfragen des Vue-Plugins (?vue&type=…) bauen auf der umgeschriebenen Datei auf
      if (id.includes('?') || !isTranslatable(id)) return null;
      const result = transform(code, id, i18nModule);
      return result?.map ? { code: result.code, map: result.map } : null;
    },
  };
}
