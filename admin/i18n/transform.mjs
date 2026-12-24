// Oberflächensprache: macht die deutschen Texte der Oberfläche beim Bauen übersetzbar – ohne dass sie im Quelltext
// von Hand markiert werden müssen. Der deutsche Text bleibt der Schlüssel; steht er im Wörterbuch der gewählten
// Sprache (src/locales/<kürzel>.json), erscheint die Übersetzung, sonst der deutsche Text.
//
// Was umgeschrieben wird:
//   Vorlage  – fester Text zwischen Tags, feste Beschriftungs-Attribute (title, label, placeholder …) und Texte in Ausdrücken
//   Skript   – Texte in Zeichenketten und Vorlagen-Zeichenketten (`… ${x} …` wird zu „… {0} …“ mit Werten)
// Was bleibt: Kennungen, Klassen, Pfade, Typen, Importe – erkannt an der Schreibweise (siehe `isText`).
//
// Benutzt vom Vite-Plugin (plugin.mjs) und vom Sammler der Schlüssel (scripts/i18n-extract.mjs).
import path from 'node:path';
import { parse as parseSfc } from '@vue/compiler-sfc';
import { parse as parseProgram, parseExpression } from '@babel/parser';
import MagicString from 'magic-string';

/** Feste Attribute, die Beschriftungen tragen (an HTML-Elementen und an eigenen Komponenten) */
const TEXT_ATTRS = new Set([
  'title', 'placeholder', 'label', 'description', 'aria-label', 'alt', 'hint', 'text', 'subtitle', 'lead', 'eyebrow',
  'confirm-label', 'submit-label', 'root-label', 'empty', 'empty-text', 'help', 'caption', 'heading', 'tooltip', 'summary', 'message', 'note',
]);
/** Elemente, deren Inhalt wörtlich bleibt */
const LITERAL_TAGS = new Set(['code', 'pre', 'kbd', 'samp', 'script', 'style', 'textarea']);
/** Aufrufe, deren Zeichenketten Kennungen sind (Rechte, Ereignisse, Speicher-Schlüssel …) */
const ID_CALLS = new Set([
  'can', 'guard', 'emit', 'defineEmits', 'inject', 'provide', 'storage', 'require', 'typeIcon', 'querySelector', 'querySelectorAll', 'getAttribute',
  'setAttribute', 'removeAttribute', 'hasAttribute', 'addEventListener', 'removeEventListener', 'matchMedia', 'closest', 'matches', 'getItem', 'setItem',
  'removeItem', 'createElement', 'getElementById', 'execCommand', 'RegExp', 'URL', 'URLSearchParams', 'Symbol', 'localeCompare', 'toLocaleDateString',
  'toLocaleTimeString', 'toLocaleString', 'DateTimeFormat', 'NumberFormat', 'RelativeTimeFormat', 'DisplayNames', 'PluralRules', 'Collator',
  // Vergleiche mit Daten (Rollennamen, Tasten, Dateiarten) dürfen nicht von der Sprache der Oberfläche abhängen
  'includes', 'startsWith', 'endsWith', 'indexOf',
]);
/** Das Gebietsschema für Datum und Zahlen folgt der Sprache der Oberfläche */
const GERMAN_LOCALE = 'de-DE';
/** Schon von Hand übersetzt: nur der Schlüssel wird gesammelt */
const T_CALLS = new Set(['t', '__t', '$t']);

const squash = (s) => s.replace(/\s+/g, ' ').trim();

/**
 * Deutsche Wörter ohne Großbuchstaben und Umlaut – an der Schreibweise nicht von Kennungen zu unterscheiden, deshalb
 * hier aufgezählt. Wer ein neues kleingeschriebenes Wort in einer Zeichenkette zeigt, trägt es hier ein (oder ruft t() selbst auf).
 */
const GERMAN_WORDS = new Set([
  'abgelaufen', 'aktiviert', 'alle', 'atz', 'ausgeschaltet', 'automatisch', 'bearbeiten', 'deaktiviert', 'fehlgeschlagen', 'geht online', 'gerade eben',
  'keine', 'klein', 'liegen', 'liegt', 'mehr', 'mittel', 'nie', 'noch leer', 'noch nicht genutzt', 'noch nichts gesendet', 'noch nie', 'noch nirgends',
  'KI', 'und', 'von', 'verwenden', 'verwendet', 'weniger', 'werden', 'wird', 'wird aktualisiert', 'zugestellt', 'zuklappen',
]);

/** Ist das ein Text für Menschen – und keine Kennung, Klasse, Adresse? (für Zeichenketten in Ausdrücken und Skripten) */
export function isText(raw) {
  const s = squash(raw);
  if (GERMAN_WORDS.has(s)) return true;
  if (s.length < 2 || !/[A-Za-zÄÖÜäöüß]{2}/.test(s)) return false;
  // Großbuchstaben nur in eckigen Klammern (bg-[#FFF]) zählen nicht
  const plain = s.replace(/\[[^\]]*\]/g, '');
  if (!/[A-ZÄÖÜäöüß]/.test(plain)) return false; // nur Kleinbuchstaben ohne Umlaut: Kennungen, Klassen, Schlüssel
  if (!/[a-zäöüß]/.test(plain)) return false; // nur Großbuchstaben: Konstanten (GET, POST)
  if (/^(https?:|\/|\.\.?\/|@|#|data:|mailto:|blob:)/.test(s)) return false; // Adressen und Pfade
  if (/^[a-z]{2,3}(-[A-Z]{2})?$/.test(s)) return false; // de-DE
  if (!/\s/.test(s)) {
    if (/^[a-z$_][\w$.:\-/]*$/.test(s)) return false; // camelCase, update:modelValue, pfad.artig
    if (/^[A-Z][A-Za-z0-9]*[a-z][A-Z][A-Za-z0-9]*$/.test(s)) return false; // PascalCase mit Binnen-Großbuchstaben (ArrowUp, PhSparkle)
    if (/^[\w.-]+\/[\w.+-]+$/.test(s)) return false; // image/png
    if (/^[A-Za-z0-9+/=_-]{24,}$/.test(s)) return false; // Schlüssel, Kodiertes
    // HTTP-Kopfzeilen – nur echte, sonst fielen Wörter wie „Content-Elemente“ heraus
    if (/^(Content-(Type|Length|Disposition|Encoding|Language|Security-Policy)|X-[\w-]+|Accept(-[A-Z][a-z]+)*|Cache-Control|If-[\w-]+|Set-Cookie)$/.test(s)) return false;
  }
  return true;
}
/** Fester Text in der Vorlage: alles mit mindestens zwei Buchstaben */
const isTemplateText = (raw) => /[A-Za-zÄÖÜäöüß]{2}/.test(raw);

const jsQuote = (s) => `'${s.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, '\\n')}'`;

/**
 * Umschließt die Texte eines geparsten Ausdrucks/Programms mit dem Übersetzungsaufruf.
 * `offset`: wo der geparste Abschnitt in der Datei beginnt; `inAttr`: in einem Attribut (keine doppelten Anführungszeichen).
 */
function wrapStrings(ast, s, offset, fn, keys, inAttr) {
  let changed = false;
  // `idsOnly`: in Aufrufen, deren Zeichenketten Kennungen sind – dort wird nur das Gebietsschema ersetzt
  const visit = (node, parent, key, idsOnly = false) => {
    if (!node || typeof node.type !== 'string') return;
    if (node.type === 'StringLiteral' && node.value === GERMAN_LOCALE) {
      s.overwrite(offset + node.start, offset + node.end, `${fn}.locale`);
      changed = true;
      return;
    }
    // Typen, Importe und Ähnliches: nichts für Menschen
    if (node.type.startsWith('TS') && node.type !== 'TSAsExpression' && node.type !== 'TSSatisfiesExpression' && node.type !== 'TSNonNullExpression') return;
    if (node.type === 'ImportDeclaration' || node.type === 'ExportAllDeclaration' || node.type === 'ImportExpression') return;
    if (node.type === 'ExportNamedDeclaration' && node.source) return;
    if (node.type === 'TaggedTemplateExpression') return;
    if (node.type === 'CallExpression' || node.type === 'NewExpression' || node.type === 'OptionalCallExpression') {
      const callee = node.callee;
      const name = callee.type === 'Identifier' ? callee.name : callee.type === 'MemberExpression' || callee.type === 'OptionalMemberExpression' ? (callee.property?.name ?? '') : '';
      if (T_CALLS.has(name)) {
        const first = node.arguments[0];
        if (first?.type === 'StringLiteral') keys.add(first.value);
        else if (first) visit(first, node, 'arguments');
        for (const arg of node.arguments.slice(1)) visit(arg, node, 'arguments');
        return;
      }
      if (ID_CALLS.has(name)) {
        visit(callee, node, 'callee', idsOnly);
        for (const arg of node.arguments) visit(arg, node, 'arguments', true);
        return;
      }
    }
    // Vergleiche: Was mit Daten verglichen wird, bleibt wörtlich (sichtbare Texte vergleicht der Code nicht)
    const compared = (parent?.type === 'BinaryExpression' && ['===', '!==', '==', '!='].includes(parent.operator)) || (parent?.type === 'SwitchCase' && key === 'test');
    if (node.type === 'StringLiteral') {
      if (idsOnly || compared) return;
      const isKey = (parent?.type === 'ObjectProperty' || parent?.type === 'ObjectMethod' || parent?.type === 'ClassProperty' || parent?.type === 'ClassMethod') && key === 'key' && !parent.computed;
      const isMember = (parent?.type === 'MemberExpression' || parent?.type === 'OptionalMemberExpression') && key === 'property';
      if (isKey || isMember || !isText(node.value)) return;
      // Der Schlüssel ist der Text, wie er dasteht (Leerzeichen am Rand gehören dazu: „ und “)
      keys.add(node.value);
      s.appendLeft(offset + node.start, `${fn}(`);
      s.appendRight(offset + node.end, ')');
      changed = true;
      return;
    }
    if (node.type === 'TemplateLiteral' && (idsOnly || compared)) {
      for (const exp of node.expressions) visit(exp, node, 'expressions', idsOnly);
      return;
    }
    if (node.type === 'TemplateLiteral') {
      const cooked = node.quasis.map((q) => q.value.cooked ?? q.value.raw);
      const joined = cooked.join(' ');
      if (isText(joined) && cooked.every((c) => c != null)) {
        const text = cooked.map((c, i) => (i < node.expressions.length ? `${c}{${i}}` : c)).join('');
        if (!(inAttr && text.includes('"'))) {
          keys.add(text);
          changed = true;
          if (!node.expressions.length) {
            s.overwrite(offset + node.start, offset + node.end, `${fn}(${jsQuote(text)})`);
            return;
          }
          // Stückweise ersetzen – die eingebetteten Ausdrücke bleiben stehen (und werden selbst weiter umgeschrieben)
          const first = node.expressions[0];
          const last = node.expressions[node.expressions.length - 1];
          s.overwrite(offset + node.start, offset + first.start, `${fn}(${jsQuote(text)}, [`);
          for (let i = 0; i < node.expressions.length - 1; i++) s.overwrite(offset + node.expressions[i].end, offset + node.expressions[i + 1].start, ', ');
          s.overwrite(offset + last.end, offset + node.end, '])');
        }
      }
      for (const exp of node.expressions) visit(exp, node, 'expressions');
      return;
    }
    for (const k of Object.keys(node)) {
      if (k === 'loc' || k === 'start' || k === 'end' || k === 'leadingComments' || k === 'trailingComments' || k === 'innerComments' || k === 'extra') continue;
      const child = node[k];
      if (Array.isArray(child)) for (const c of child) visit(c, node, k, idsOnly);
      else if (child && typeof child === 'object') visit(child, node, k, idsOnly);
    }
  };
  visit(ast, null, '');
  return changed;
}

const BABEL = { sourceType: 'module', plugins: ['typescript'], errorRecovery: false };

/** Skript (ganze .ts-Datei oder der Inhalt eines <script>-Blocks) */
function transformScript(code, s, offset, keys) {
  let ast;
  try {
    ast = parseProgram(code, BABEL);
  } catch {
    return false;
  }
  return wrapStrings(ast.program, s, offset, '__t', keys, false);
}

/** Ausdruck aus der Vorlage (auch mehrere Anweisungen bei @click) */
function transformExpression(code, s, offset, keys, inAttr) {
  if (!/['"`]/.test(code)) return;
  let ast;
  try {
    ast = parseExpression(code, BABEL);
  } catch {
    try {
      ast = parseProgram(code, BABEL).program;
    } catch {
      return;
    }
  }
  wrapStrings(ast, s, offset, '$t', keys, inAttr);
}

function transformTemplate(node, source, s, keys, literal = false) {
  for (const child of node.children ?? []) {
    if (child.type === 2 /* Text */) {
      if (literal || !isTemplateText(child.content)) continue;
      const { start, end } = child.loc;
      const raw = source.slice(start.offset, end.offset);
      // Nur schlichter Text – bei Zeichen-Kürzeln (&amp;) stimmt der Quelltext nicht mit dem Inhalt überein, dann den Inhalt nehmen
      const text = squash(raw.includes('&') ? child.content : raw);
      if (!text || text.includes('{{') || text.includes('}}')) continue;
      const lead = raw.length - raw.trimStart().length;
      const trail = raw.length - raw.trimEnd().length;
      keys.add(text);
      s.overwrite(start.offset + lead, end.offset - trail, `{{ $t(${JSON.stringify(text)}) }}`);
    } else if (child.type === 5 /* {{ Ausdruck }} */) {
      const exp = child.content;
      if (exp?.loc && source.slice(exp.loc.start.offset, exp.loc.end.offset) === exp.content) transformExpression(exp.content, s, exp.loc.start.offset, keys, false);
    } else if (child.type === 1 /* Element */) {
      const off = literal || LITERAL_TAGS.has(child.tag) || child.props.some((p) => (p.type === 6 && (p.name === 'translate' || p.name === 'data-no-i18n')) || (p.type === 7 && p.name === 'pre'));
      // Beim Textfeld bleibt nur der Inhalt wörtlich – Platzhalter und Beschriftung sind Texte wie überall
      const attrs = !off || (child.tag === 'textarea' && !literal && !child.props.some((p) => (p.type === 6 && (p.name === 'translate' || p.name === 'data-no-i18n')) || (p.type === 7 && p.name === 'pre')));
      if (attrs) {
        for (const prop of child.props) {
          if (prop.type === 6 /* festes Attribut */) {
            const value = prop.value?.content;
            if (!TEXT_ATTRS.has(prop.name) || !value || !isTemplateText(value)) continue;
            // input value / option value sind Daten, keine Beschriftung
            const text = squash(value);
            if (text.includes('"')) continue;
            keys.add(text);
            s.overwrite(prop.loc.start.offset, prop.loc.end.offset, `:${prop.name}="$t(${jsQuote(text)})"`);
          } else if (prop.type === 7 /* Direktive */) {
            const exp = prop.exp;
            if (!exp?.loc || !exp.content || prop.name === 'for' || prop.name === 'slot' || prop.name === 'model') continue;
            const arg = prop.arg?.content;
            if (prop.name === 'bind' && (arg === 'class' || arg === 'style' || arg === 'key' || arg === 'ref' || arg === 'is')) continue;
            if (source.slice(exp.loc.start.offset, exp.loc.end.offset) !== exp.content) continue;
            transformExpression(exp.content, s, exp.loc.start.offset, keys, true);
          }
        }
      }
      transformTemplate(child, source, s, keys, off);
    }
  }
}

/** Welche Dateien übersetzbar gemacht werden */
export function isTranslatable(id) {
  const file = id.split('?')[0].replace(/\\/g, '/');
  if (!file.includes('/admin/src/')) return false;
  if (file.includes('/src/locales/') || file.endsWith('/lib/i18n.ts') || file.endsWith('.d.ts')) return false;
  return file.endsWith('.vue') || file.endsWith('.ts');
}

/**
 * Schreibt eine Datei um. Gibt den neuen Quelltext, die Zuordnung zum alten und die gefundenen Schlüssel zurück –
 * oder null, wenn es nichts zu tun gab.
 */
export function transform(code, id, i18nModule) {
  const file = id.split('?')[0];
  const s = new MagicString(code);
  const keys = new Set();
  const importLine = () => {
    let rel = path.relative(path.dirname(file), i18nModule).replace(/\\/g, '/').replace(/\.ts$/, '');
    if (!rel.startsWith('.')) rel = `./${rel}`;
    return `import { t as __t } from '${rel}';\n`;
  };

  if (file.endsWith('.ts')) {
    if (transformScript(code, s, 0, keys)) s.prepend(importLine());
  } else {
    const { descriptor, errors } = parseSfc(code, { filename: file, sourceMap: false, ignoreEmpty: false });
    if (errors.length) return null;
    let imported = false;
    for (const block of [descriptor.scriptSetup, descriptor.script]) {
      if (!block || block.src) continue;
      if (transformScript(block.content, s, block.loc.start.offset, keys) && !imported) {
        s.appendLeft(block.loc.start.offset, `\n${importLine()}`);
        imported = true;
      }
    }
    if (descriptor.template?.ast && !descriptor.template.src) transformTemplate(descriptor.template.ast, code, s, keys);
  }
  if (!s.hasChanged()) return keys.size ? { code, map: null, keys } : null;
  return { code: s.toString(), map: s.generateMap({ hires: true, source: file }), keys };
}
