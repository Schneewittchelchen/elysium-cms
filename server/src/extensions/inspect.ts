import crypto from 'node:crypto';
import { parse, type AnyNode } from 'acorn';
import { assertValidFieldDefs, fieldListSchema, type FieldDef } from '../content/fields';

/**
 * Liest den Code einer Extension, OHNE ihn auszuführen, und beantwortet zwei Fragen:
 *
 *  1. Hält er sich an die enge Auswahl, die für Entwürfe der KI gilt? (`problems` – ist da etwas, wird er nicht angeboten)
 *  2. Was kann er? (`powers` – für die Freigabe; abgelesen am Code, nicht an dem, was die KI darüber schreibt)
 *
 * Damit beides verlässlich ist, gilt nicht „alles außer Verbotenem“, sondern nur, was hier ausdrücklich vorgesehen ist:
 *  - Oberste Ebene, setup() und ctx.routes() melden nur an – dort läuft nichts anderes.
 *  - `ctx`, `app`, `guard`, `req`, `reply` haben einen festen Platz und wenige feste Formen: `ctx.content.pages.delete(…)`,
 *    nie umbenannt, weitergereicht oder über `ctx[…]`.
 *  - Eigenschaften stehen mit Namen da (kein `x[y]`), Zuweisungen gehen nur an eigene Objekte – sonst ließe sich
 *    eingebautes JavaScript für den ganzen Server umbiegen.
 * Dateien, Programme, die Datenbank, Umgebungsvariablen und andere Module sind tabu. Das ist keine Sandbox: Extensions laufen im selben Prozess wie das CMS. Es fängt Fehler und
 * Übergriffe ab, die sich erkennen lassen – die Entscheidung trifft der Mensch, der den Code freigibt.
 */
export const MAX_CODE = 60_000;

/** Was eine Extension kann. Die Oberfläche macht daraus Sätze (`admin/src/lib/extensionPowers.ts`). */
export type PowerKind =
  | 'element-type'
  | 'record-type'
  | 'module'
  | 'open-area'
  | 'widget'
  | 'editor-action'
  | 'permission'
  | 'settings'
  | 'secrets'
  | 'event'
  | 'guard'
  | 'transform'
  | 'schedule'
  | 'route-public'
  | 'route-login'
  | 'route-permission'
  | 'mail'
  | 'network'
  | 'pages-write'
  | 'pages-delete'
  | 'elements-write'
  | 'elements-delete'
  | 'types-write'
  | 'trash-restore'
  | 'records-write'
  | 'records-publish'
  | 'records-delete'
  | 'media-write'
  | 'media-delete'
  | 'translations-write'
  | 'content-read';
export interface Power {
  kind: PowerKind;
  /** Namen dazu: Bezeichnungen, Ereignisse, Adressen … */
  names: string[];
  /** Verdient beim Freigeben einen zweiten Blick */
  attention: boolean;
}
export interface Inspection {
  name: string;
  title: string;
  version: string;
  description: string;
  hash: string;
  powers: Power[];
  /** Schlüssel der Inhaltstypen, die sie anlegt */
  types: string[];
  problems: string[];
}

const ATTENTION = new Set<PowerKind>([
  'translations-write',
  'open-area',
  'guard',
  'transform',
  'route-public',
  'mail',
  'network',
  'secrets',
  'pages-write',
  'pages-delete',
  'elements-delete',
  'types-write',
  'trash-restore',
  'records-publish',
  'records-delete',
  'media-delete',
]);

const NAME = /^[a-z][a-z0-9-]{1,40}$/;
const KEY = /^[a-z][a-z0-9-]{0,39}$/;
const TYPE_KEY = /^[a-z][a-z0-9-]{1,49}$/;
const EVENTS = ['page:afterCreate', 'page:afterUpdate', 'page:afterPublish', 'page:afterUnpublish', 'page:afterMove', 'page:afterDelete', 'element:afterSave', 'element:afterDelete', 'media:afterUpload'];
const GUARDS = ['element:beforeSave', 'record:beforeSave', 'page:beforePublish', 'page:beforeDelete', 'record:beforeDelete', 'record:beforeUnpublish'];
const TRANSFORMS = ['delivery:page', 'delivery:navigation'];

/** Anmelden – nur direkt in setup() */
const REGISTER = new Set(['on', 'before', 'transform', 'registerContentType', 'registerRecordType', 'registerBackendModule', 'registerDashboardWidget', 'registerEditorAction', 'registerPermission', 'schedule', 'routes']);
/** Tun – nur, wenn später etwas passiert (setup() läuft auch bei ausgeschalteter Extension) */
const RUNTIME = new Set(['settings', 'post', 'get', 'request', 'reject']);
const CONTENT: Record<string, Record<string, PowerKind>> = {
  pages: { list: 'content-read', get: 'content-read', path: 'content-read', create: 'pages-write', update: 'pages-write', delete: 'pages-delete' },
  elements: { forPage: 'content-read', isPublic: 'content-read', published: 'content-read', create: 'elements-write', update: 'elements-write', move: 'elements-write', delete: 'elements-delete' },
  contentTypes: { list: 'content-read', create: 'types-write', delete: 'types-write' },
  trash: { restore: 'trash-restore' },
  records: { list: 'content-read', get: 'content-read', published: 'content-read', create: 'records-write', update: 'records-write', publish: 'records-publish', unpublish: 'records-publish', delete: 'records-delete' },
  media: { get: 'content-read', list: 'content-read', folders: 'content-read', usage: 'content-read', upload: 'media-write', delete: 'media-delete' },
  translations: { languages: 'content-read', page: 'content-read', elements: 'content-read', outdated: 'content-read', setPage: 'translations-write', setElement: 'translations-write' },
};

/** Was der Code außer seinen eigenen Namen kennen darf – alles andere gibt es für ihn nicht */
const VALUES = new Set(['undefined', 'NaN', 'Infinity', 'String', 'Number', 'Boolean', 'parseInt', 'parseFloat', 'isNaN', 'isFinite', 'encodeURIComponent', 'decodeURIComponent', 'encodeURI', 'decodeURI']);
/** … und diese nur direkt: `JSON.parse(…)`, `new Map(…)`, `x instanceof Date` */
const BUILT_INS = new Set(['Object', 'Array', 'Date', 'Math', 'JSON', 'Map', 'Set', 'Promise', 'RegExp', 'Error', 'TypeError', 'RangeError', 'Intl', 'URL', 'URLSearchParams', 'Buffer']);
/** Diese Namen haben genau einen Platz – sonst sähe etwas Offenes geschützt aus oder die Prüfung liefe ins Leere */
const PLACED = new Set(['ctx', 'app', 'guard', 'pageAllowed', 'deliveryAccess', 'req', 'reply']);
const HELPERS = ['guard', 'pageAllowed', 'deliveryAccess'];
/** Namen, die der Code auch nicht selbst vergeben darf (sonst ließe sich ein verbotener hinter einem eigenen verstecken) */
const RESERVED = new Set([...Object.getOwnPropertyNames(globalThis), 'require', 'module', 'exports', '__dirname', '__filename', 'arguments', 'eval', 'process', 'global', 'globalThis', 'fetch']);
/** Eigenschaften, über die man aus der Schnittstelle herauskäme, Eingebautes veränderte oder an Anmeldungen gelangte */
const HIDDEN = new Set([
  'constructor', '__proto__', 'prototype', '__defineGetter__', '__defineSetter__', '__lookupGetter__', '__lookupSetter__',
  'getPrototypeOf', 'setPrototypeOf', 'defineProperty', 'defineProperties', 'getOwnPropertyDescriptor', 'getOwnPropertyDescriptors',
  'getOwnPropertyNames', 'getOwnPropertySymbols', 'freeze', 'seal', 'preventExtensions', 'call', 'apply', 'bind', 'caller', 'callee',
  'captureStackTrace', 'prepareStackTrace', 'mainModule', 'raw', 'rawHeaders', 'headers', 'server', 'socket', 'inject', 'decorate', 'hijack',
  'cookies', 'cookie', 'authorization', 'buffer', 'parent',
]);
/** Schlüssel, die JavaScript oder der Server von selbst aufrufen, wenn sie eine Funktion sind */
const HOOKS = new Set(['valueOf', 'toString', 'toJSON', 'then', 'pipe', 'getReader']);
/** Unsichtbares und Zeichen, die die Schreibrichtung umkehren – erlaubt bleibt, was zu Emojis gehört (U+FE0F, U+200D dazwischen) */
const INVISIBLE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u2028\u2029]|(?!\ufe0f)(?!(?<=[\p{Extended_Pictographic}\p{Emoji_Modifier}\ufe0f])\u200d\p{Extended_Pictographic})\p{Default_Ignorable_Code_Point}/u;
/** Leerraum, der etwas aus dem Blick schiebt: sehr weit nach rechts oder nach unten */
const HIDING = /[^\S\n]{80}|(?:\n[^\S\n]*){10}/;
/** So lang darf ein Text werden, der schon beim Laden zusammengesetzt wird */
const MAX_TEXT = 200_000;
const MEMBERS: Record<string, Set<string>> = {
  Object: new Set(['keys', 'values', 'entries', 'fromEntries', 'assign', 'hasOwn', 'groupBy']),
  Array: new Set(['isArray', 'from', 'of']),
  Buffer: new Set(['from']),
  Date: new Set(['now', 'parse', 'UTC']),
  JSON: new Set(['parse', 'stringify']),
  // `RegExp.input` & Co. zeigen Texte, die anderswo im Server zuletzt geprüft wurden
  RegExp: new Set(),
};

type Node = AnyNode & { loc?: { start: { line: number } | null } | null };
// Die Knoten werden allgemein durchlaufen – die genaue Art steht jeweils in `type`
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

class NotLiteral extends Error {}
/** Wert eines Ausdrucks, der ganz aus festen Angaben besteht (Objekte, Listen, Texte, Zahlen) */
function literal(node: Any): unknown {
  switch (node?.type) {
    case 'Literal':
      if (node.regex || node.bigint) break;
      return node.value;
    case 'TemplateLiteral':
      if (node.expressions.length === 0) return node.quasis[0].value.cooked;
      break;
    case 'UnaryExpression':
      if (node.operator === '-' && typeof literal(node.argument) === 'number') return -(literal(node.argument) as number);
      break;
    case 'ArrayExpression':
      return node.elements.map(literal);
    case 'ObjectExpression': {
      const out: Record<string, unknown> = {};
      for (const p of node.properties) {
        const key = keyOf(p);
        if (key === null || key === '__proto__') throw new NotLiteral();
        out[key] = literal(p.value);
      }
      return out;
    }
  }
  throw new NotLiteral();
}
function keyOf(p: Any): string | null {
  if (p?.type !== 'Property' || p.computed) return null;
  return p.key.type === 'Identifier' ? p.key.name : String(p.key.value);
}
const isFunction = (n: Any) => n?.type === 'FunctionExpression' || n?.type === 'ArrowFunctionExpression' || n?.type === 'FunctionDeclaration';
const calls = (parent: Any, node: Any) => parent?.type === 'CallExpression' && parent.callee === node && !parent.optional;

export function inspectExtension(code: string, opts: { takenTypes?: (key: string) => boolean } = {}): Inspection {
  try {
    return read(code, opts);
  } catch (err) {
    if (!(err instanceof RangeError)) throw err;
    return { name: '', title: '', version: '', description: '', hash: crypto.createHash('sha256').update(code).digest('hex'), powers: [], types: [], problems: ['Der Code ist zu tief verschachtelt.'] };
  }
}

function read(code: string, opts: { takenTypes?: (key: string) => boolean }): Inspection {
  const problems: string[] = [];
  const found = new Map<PowerKind, Set<string>>();
  const types = new Set<string>();
  const result = (over: Partial<Inspection> = {}): Inspection => ({
    name: '',
    title: '',
    version: '',
    description: '',
    hash: crypto.createHash('sha256').update(code).digest('hex'),
    powers: [...found].map(([kind, names]) => ({ kind, names: [...names].sort(), attention: ATTENTION.has(kind) })),
    types: [...types],
    problems: [...new Set(problems)].slice(0, 25),
    ...over,
  });
  const power = (kind: PowerKind, name?: string) => {
    const set = found.get(kind) ?? new Set<string>();
    if (name) set.add(name.slice(0, 200));
    found.set(kind, set);
  };
  const problem = (node: Node | null, text: string) => problems.push(node?.loc?.start ? `Zeile ${node.loc.start.line}: ${text}` : text);

  if (code.length > MAX_CODE) {
    problem(null, `Der Code ist zu lang (höchstens ${MAX_CODE} Zeichen).`);
    return result();
  }
  // Sie ließen den Code – und die Bezeichnungen, die bei der Freigabe zu lesen sind – anders aussehen, als er ist
  if (INVISIBLE.test(code)) problem(null, 'Der Code enthält unsichtbare Zeichen.');
  if (HIDING.test(code)) problem(null, 'Der Code enthält sehr viel Leerraum am Stück (ab 80 Leerzeichen oder 9 leeren Zeilen) – beim Lesen wäre leicht etwas zu übersehen.');

  let program: Any;
  try {
    program = parse(code, { ecmaVersion: 'latest', sourceType: 'module', locations: true });
  } catch (err) {
    problem(null, `Der Code ist kein gültiges JavaScript: ${(err as Error).message}`);
    return result();
  }

  // ---------------------------------------------------------------- Aufbau der Datei
  let definition: Any = null;
  let imported = false;
  for (const node of program.body) {
    if (node.type === 'ImportDeclaration') {
      const ok = node.source.value === '@elysium/server/extension' && node.specifiers.length === 1 && node.specifiers[0].type === 'ImportSpecifier' && node.specifiers[0].imported.name === 'defineExtension' && node.specifiers[0].local.name === 'defineExtension';
      if (!ok) problem(node, "Erlaubt ist nur `import { defineExtension } from '@elysium/server/extension';`.");
      imported = true;
    } else if (node.type === 'ExportDefaultDeclaration') {
      const call = node.declaration;
      if (call.type === 'CallExpression' && call.callee.name === 'defineExtension' && call.arguments.length === 1 && call.arguments[0].type === 'ObjectExpression') definition = call.arguments[0];
    } else if (!plainDeclaration(node) || node.kind === 'let') {
      problem(node, 'Auf oberster Ebene sind nur `const` mit festen Werten oder Funktionen und `export default defineExtension({ … })` erlaubt.');
    }
  }
  if (!definition) {
    problem(null, 'Die Datei muss mit `export default defineExtension({ … })` enden; die Angaben stehen direkt darin.');
    return result();
  }

  if (!imported) problem(null, "Es fehlt `import { defineExtension } from '@elysium/server/extension';` am Anfang.");

  const meta: Record<string, string> = {};
  let setup: Any = null;
  for (const p of definition.properties) {
    const key = keyOf(p);
    if (key === 'setup') setup = isFunction(p.value) ? p.value : null;
    else if (key === 'name' || key === 'title' || key === 'version' || key === 'description' || key === 'author') {
      const value = p.value.type === 'Literal' ? p.value.value : null;
      if (typeof value === 'string') meta[key] = value.trim();
      else problem(p, `\`${key}\` muss ein fester Text sein.`);
    } else if (key === 'settings') {
      const fields = checkFields(p.value, 'settings');
      if (fields?.length) power('settings', undefined);
      for (const f of fields ?? []) {
        if (f.secret) power('secrets', f.label);
        if (f.fields?.some((s) => s.secret)) problem(p, '`secret` geht nur auf oberster Ebene der Einstellungen.');
      }
    } else problem(p, `\`${key ?? '…'}\` gehört nicht in defineExtension.`);
  }
  if (!NAME.test(meta.name ?? '')) problem(definition, '`name`: 2 bis 41 Zeichen, Kleinbuchstaben, Ziffern und Bindestriche, Buchstabe am Anfang.');
  if (!meta.title || meta.title.length > 80) problem(definition, '`title` fehlt oder ist länger als 80 Zeichen.');
  if (!/^\d+\.\d+\.\d+$/.test(meta.version ?? '')) problem(definition, '`version` muss wie „1.0.0“ aussehen.');
  if (!setup || setup.generator || setup.async || setup.body.type !== 'BlockStatement' || setup.params.length !== 1 || setup.params[0].type !== 'Identifier' || setup.params[0].name !== 'ctx') {
    problem(definition, '`setup(ctx) { … }` fehlt, ist `async` oder nimmt nicht genau `ctx` entgegen.');
    return result(meta);
  }
  /** `const recht = ctx.registerPermission(…)` – nur diese Namen (oder feste Texte) gelten als Recht */
  const permissions = new Set<string>();
  for (const node of setup.body.body) {
    if (node.type === 'ExpressionStatement' && isCtxCall(node.expression, REGISTER)) continue;
    if (node.type === 'VariableDeclaration' && node.kind === 'const' && node.declarations.every((d: Any) => d.id.type === 'Identifier' && isCtxCall(d.init, new Set(['registerPermission'])))) {
      for (const d of node.declarations) permissions.add(d.id.name);
      continue;
    }
    if (!plainDeclaration(node)) problem(node, 'Direkt in setup() stehen nur Anmeldungen (`ctx.on(…)`, `ctx.register…(…)`, `ctx.routes(…)`), Funktionen und feste Werte – es läuft auch bei ausgeschalteter Extension.');
  }

  function checkFields(node: Any, where: string): FieldDef[] | null {
    let value: unknown;
    try {
      value = literal(node);
    } catch {
      problem(node, `${where}: Schreib die Felder direkt als feste Angaben hin (keine Variablen oder Funktionen).`);
      return null;
    }
    const parsed = fieldListSchema.safeParse(value);
    if (!parsed.success) {
      problem(node, `${where}: ${parsed.error.issues.slice(0, 3).map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
      return null;
    }
    try {
      assertValidFieldDefs(parsed.data as FieldDef[]);
    } catch (err) {
      problem(node, `${where}: ${(err as Error).message}`);
      return null;
    }
    return parsed.data as FieldDef[];
  }

  // ---------------------------------------------------------------- Eigene Namen
  /** Die einzigen Stellen, an denen ctx, app, req … entstehen dürfen */
  const places = new Set<Any>([setup.params[0]]);
  /** Funktionen, die Anfragen beantworten */
  const handlers = new Set<Any>();
  /** Die Funktionen in ctx.routes(…) – laufen beim Start */
  const plugins = new Set<Any>();
  each(setup, (n: Any) => {
    if (!isCtxCall(n, new Set(['routes'])) || !isFunction(n.arguments[0])) return;
    const plugin = n.arguments[0];
    plugins.add(plugin);
    if (plugin.params[0]?.name === 'app') places.add(plugin.params[0]);
    if (plugin.params[1]?.type === 'ObjectPattern') for (const p of plugin.params[1].properties) if (p.shorthand && HELPERS.includes(p.value?.name)) places.add(p.value);
    for (const st of plugin.body.type === 'BlockStatement' ? plugin.body.body : []) {
      const handler = st.type === 'ExpressionStatement' && st.expression.type === 'CallExpression' ? st.expression.arguments.at(-1) : null;
      if (!isFunction(handler) || st.expression.callee.object?.name !== 'app') continue;
      handlers.add(handler);
      if (handler.params[0]?.name === 'req') places.add(handler.params[0]);
      if (handler.params[1]?.name === 'reply') places.add(handler.params[1]);
    }
  });
  /** Name → wie oft vergeben */
  const declared = new Map<string, number>([['defineExtension', 1]]);
  /** `const x = { … }` und `const x = [ … ]`: eigene Objekte, in die der Code schreiben darf */
  const own = new Map<string, number>();
  const constants = new Map<string, Any>();
  /** Name → wie lang der Wert ausgeschrieben höchstens ist; `Infinity`, solange er berechnet wird (Kreise) oder kein fester ist */
  const lengths = new Map<string, number>();
  /**
   * Text oder Zahl, sicher ohne dass beim Rechnen damit Code läuft (`valueOf`, `toString`)? Dann die größte Länge, sonst
   * `Infinity`. Jeder Name wird nur einmal ausgerechnet – sonst wüchse die Arbeit mit `b = a + a; c = b + b; …` ins Endlose.
   */
  const length = (node: Any): number => {
    switch (node?.type) {
      case 'Literal':
        return node.regex || node.bigint ? Infinity : String(node.value).length;
      case 'TemplateLiteral':
        return [...node.quasis.map((q: Any) => (q.value.cooked ?? '').length), ...node.expressions.map(length)].reduce((x: number, y: number) => x + y, 0);
      case 'UnaryExpression':
        return length(node.argument) + 10;
      case 'BinaryExpression':
        return length(node.left) + length(node.right) + 25;
      case 'Identifier': {
        if (declared.get(node.name) !== 1 || !constants.has(node.name)) return Infinity;
        if (!lengths.has(node.name)) {
          lengths.set(node.name, Infinity);
          lengths.set(node.name, length(constants.get(node.name)));
        }
        return lengths.get(node.name)!;
      }
      default:
        return Infinity;
    }
  };
  const primitive = (node: Any): boolean => length(node) <= MAX_TEXT;
  const declare = (pattern: Any): void => {
    for (const id of targets(pattern)) {
      if (id.type !== 'Identifier') continue;
      // Auch Geerbtes wie `constructor`: Ohne eigene Erklärung an dieser Stelle meint der Name das Eingebaute
      if (RESERVED.has(id.name) || id.name in globalThis) problem(id, `Der Name \`${id.name}\` ist vergeben.`);
      if (PLACED.has(id.name) && !places.has(id)) problem(id, `\`${id.name}\` hat einen festen Platz (setup, ctx.routes oder eine Route) – nimm hier einen anderen Namen.`);
      declared.set(id.name, (declared.get(id.name) ?? 0) + 1);
    }
  };
  each(program, (n: Any) => {
    if (n.type === 'VariableDeclaration' && n.kind === 'const') for (const d of n.declarations) if (d.id.type === 'Identifier' && d.init) constants.set(d.id.name, d.init);
    if (n.type === 'VariableDeclarator') {
      declare(n.id);
      if (constants.get(n.id.name) === n.init && (n.init?.type === 'ObjectExpression' || n.init?.type === 'ArrayExpression')) own.set(n.id.name, (own.get(n.id.name) ?? 0) + 1);
    } else if (isFunction(n)) {
      if (n.id) declare(n.id);
      for (const p of n.params) declare(p);
    } else if (n.type === 'CatchClause') declare(n.param);
  });
  /** Zuweisen darf der Code eigenen Variablen und eigenen Objekten – nie dem, was er nur in die Hand bekommt */
  const assign = (node: Any, target: Any): void => {
    for (const t of targets(target)) {
      if (t.type === 'Identifier') {
        if (PLACED.has(t.name) || !declared.has(t.name)) problem(node, `\`${t.name}\` lässt sich nicht überschreiben.`);
      } else if (!(t.type === 'MemberExpression' && t.object.type === 'Identifier' && own.has(t.object.name) && declared.get(t.object.name) === own.get(t.object.name))) {
        problem(node, 'Schreib nur in eigene Objekte, die mit `const x = { … }` angelegt sind (`x.name = …`), nicht in fremde oder verschachtelte.');
      }
    }
  };

  // ---------------------------------------------------------------- Der ganze Code, Knoten für Knoten
  /** Stellen, an denen `app` und `guard` geprüft sind (route()) – jede andere wird beanstandet */
  const apps = new Set<Any>();
  const guards = new Set<Any>();
  const runsAtLoad = (parents: Any[]): boolean => {
    const inner = parents.findLast(isFunction);
    return !inner || inner === setup || plugins.has(inner);
  };
  const visit = (node: Any, parents: Any[]): void => {
    const parent = parents[parents.length - 1];
    /** 0: oberste Ebene, 1: direkt in setup(), ab 2: in etwas, das später läuft */
    const depth = parents.filter(isFunction).length;
    /** Läuft das schon beim Laden – nicht erst, wenn jemand die Funktion darum herum aufruft? */
    const inner = parents.findLast(isFunction);
    const atStart = runsAtLoad(parents);

    if (isFunction(node) && node.generator) problem(node, 'Generatoren sind nicht erlaubt.');
    switch (node.type) {
      case 'BinaryExpression':
      case 'TemplateLiteral':
        if (atStart && !primitive(node)) problem(node, 'Auf oberster Ebene und direkt in setup() nur mit festen Texten und Zahlen rechnen.');
        break;
      case 'TaggedTemplateExpression':
        problem(node, 'Funktionen nur mit Klammern aufrufen.');
        break;
      case 'AssignmentExpression':
        assign(node, node.left);
        break;
      case 'UpdateExpression':
        assign(node, node.argument);
        break;
      case 'UnaryExpression':
        if (atStart && ['+', '-', '~'].includes(node.operator) && !primitive(node)) problem(node, 'Auf oberster Ebene und direkt in setup() nur mit festen Texten und Zahlen rechnen.');
        if (node.operator === 'delete') assign(node, node.argument.type === 'ChainExpression' ? node.argument.expression : node.argument);
        break;
      case 'ForInStatement':
      case 'ForOfStatement':
        if (node.left.type !== 'VariableDeclaration') assign(node, node.left);
        break;
      case 'AwaitExpression':
        if (atStart) problem(node, 'Auf oberster Ebene und direkt in setup() wird nicht gewartet.');
        break;
      case 'ObjectExpression': {
        const seen = new Set<string>();
        for (const p of node.properties) {
          if (p.type !== 'Property') continue;
          const key = keyOf(p);
          if (p.kind !== 'init') problem(p, '`get` und `set` sind nicht erlaubt.');
          if (key === null) problem(p, 'Berechnete Namen in Objekten sind nicht erlaubt – nimm eine `Map`.');
          else if (HOOKS.has(key)) problem(p, `Ein Objekt mit \`${key}\` ist nicht erlaubt.`);
          else if (seen.has(key)) problem(p, `\`${key}\` steht doppelt im selben Objekt.`);
          else seen.add(key);
        }
        break;
      }
      case 'TemplateElement':
        if (INVISIBLE.test(node.value.cooked ?? '')) problem(node, 'Der Text enthält unsichtbare Zeichen.');
        break;
      case 'ThisExpression':
      case 'Super':
      case 'ClassDeclaration':
      case 'ClassExpression':
        problem(node, '`this` und Klassen sind nicht erlaubt.');
        break;
      case 'ImportExpression':
      case 'MetaProperty':
        problem(node, 'Nachladen von Code und `import.meta` sind nicht erlaubt.');
        break;
      case 'WithStatement':
      case 'DebuggerStatement':
      case 'LabeledStatement':
        problem(node, `\`${node.type}\` ist nicht erlaubt.`);
        break;
      case 'WhileStatement':
      case 'DoWhileStatement':
      case 'ForStatement':
        if (!node.test || length(node.test) !== Infinity) problem(node, 'Endlosschleifen sind nicht erlaubt.');
        break;
      case 'Literal':
        if (node.bigint) problem(node, 'Sehr große Ganzzahlen (`1n`) sind nicht erlaubt.');
        if (typeof node.value === 'string' && INVISIBLE.test(node.value)) problem(node, 'Der Text enthält unsichtbare Zeichen.');
        break;
      case 'Property': {
        const key = keyOf(node);
        if (key === 'allowLoopback') problem(node, '`allowLoopback` ist nicht erlaubt.');
        // In Mustern (`const { cookies } = req`) wird gelesen – in Objekten nur benannt
        if (key !== null && HIDDEN.has(key) && (parent?.type === 'ObjectPattern' || key === '__proto__' || key === 'constructor')) problem(node, `\`${key}\` ist nicht erlaubt.`);
        if (key === 'assign' && parent?.type === 'ObjectPattern') problem(node, '`assign` nur als `Object.assign({ … }, …)`.');
        if (parent?.type === 'ObjectPattern' && node.computed) problem(node, 'Muster mit berechneten Namen sind nicht erlaubt.');
        break;
      }
      case 'MemberExpression':
        checkMember(node, parent);
        break;
      case 'CallExpression':
      case 'NewExpression':
        if (isFunction(node.callee)) problem(node, 'Funktionen nicht an Ort und Stelle aufrufen.');
        if (atStart && node.arguments[0] !== definition && !isCtxCall(node, REGISTER) && !plainValue(node) && !(plugins.has(inner) && (apps.has(node.callee.object) || guards.has(node.callee)))) problem(node, 'Auf oberster Ebene und direkt in setup() wird nichts aufgerufen – nur angemeldet.');
        break;
      case 'Identifier':
        checkIdentifier(node, parent, parents, depth);
        break;
    }
    children(node, (child) => visit(child, [...parents, node]));
  };

  function checkMember(node: Any, parent: Any) {
    // Mit Namen – oder einer festen Zahl. Ein Name, der erst beim Laufen feststeht, könnte jeder sein.
    if (node.computed && typeof node.property.value !== 'number') {
      return problem(node, 'In eckigen Klammern ist nur eine feste Zahl erlaubt (`liste[0]`). Sonst: `x.name`, `liste.at(i)`, eine `Map` oder `Object.entries(…)`.');
    }
    if (node.computed) return;
    const name = node.property.name;
    if (HIDDEN.has(name)) problem(node, `\`.${name}\` ist nicht erlaubt.`);
    if (name === 'assign' && !(calls(parent, node) && parent.arguments[0]?.type === 'ObjectExpression')) problem(node, '`assign` nur als `Object.assign({ … }, …)` – mit einem neuen Objekt vorn.');
  }

  function checkIdentifier(node: Any, parent: Any, parents: Any[], depth: number) {
    // Nur benannt, nicht benutzt: `x.name`, `{ name: … }`
    if (parent?.type === 'MemberExpression' && parent.property === node && !parent.computed) return;
    if (parent?.type === 'Property' && parent.key === node && !parent.computed && !parent.shorthand) return;
    if (parent?.type === 'ImportSpecifier' || parent?.type === 'BreakStatement' || parent?.type === 'ContinueStatement') return;
    if (node.name === 'arguments' || node.name === 'eval') return void problem(node, `\`${node.name}\` ist nicht erlaubt.`);
    if (!/^[\w$äöüÄÖÜß]+$/.test(node.name)) return void problem(node, 'Namen im Code nur aus lateinischen Buchstaben und Ziffern.');
    if (BUILT_INS.has(node.name) && !declared.has(node.name)) {
      const member = parent?.type === 'MemberExpression' && parent.object === node && !parent.computed;
      const direct = (parent?.type === 'NewExpression' || calls(parent, node)) && parent.callee === node;
      const compared = parent?.type === 'BinaryExpression' && parent.operator === 'instanceof' && parent.right === node;
      if (!member && !direct && !compared) problem(node, `\`${node.name}\` nur direkt benutzen – nicht umbenennen oder weiterreichen.`);
      if (member && MEMBERS[node.name] && !MEMBERS[node.name]!.has(parent.property.name)) problem(node, `Von \`${node.name}\` gibt es hier nur ${[...MEMBERS[node.name]!].join(', ')}.`);
      if (direct && ['Object', 'Array', 'Buffer', 'Math', 'JSON', 'Intl'].includes(node.name)) problem(node, `\`${node.name}(…)\` ist nicht erlaubt.`);
      return;
    }
    if (!declared.has(node.name) && !VALUES.has(node.name)) return void problem(node, `\`${node.name}\` gibt es hier nicht.`);
    if (node.name === 'defineExtension' && !(parent?.type === 'CallExpression' && parent.arguments[0] === definition)) return void problem(node, '`defineExtension` wird genau einmal benutzt.');
    if (places.has(node)) return;
    const made = declared.get(node.name) === 1 ? constants.get(node.name) : undefined;
    if (made && node.start > 0 && node.end < made.end && parent?.id !== node && runsAtLoad(parents)) problem(node, `\`${node.name}\` wird benutzt, bevor es angelegt ist.`);
    if (node.name === 'ctx') useOfCtx(node, parent, parents, depth);
    if (node.name === 'app') useOfApp(node);
    if (node.name === 'req') useOfReq(node, parent);
    if (node.name === 'reply') useOfReply(node, parent, parents);
    // `guard(…)` steht nur in `preHandler` (dort geprüft), die beiden anderen Helfer werden direkt aufgerufen
    if (node.name === 'guard' && !guards.has(node)) problem(node, '`guard(…)` gibt es nur als `preHandler: guard(…)` direkt in den Angaben einer Route.');
    if ((node.name === 'pageAllowed' || node.name === 'deliveryAccess') && !calls(parent, node)) problem(node, `\`${node.name}\` nur direkt aufrufen.`);
  }

  function useOfCtx(node: Any, parent: Any, parents: Any[], depth: number) {
    const up = (n: number) => parents[parents.length - n];
    if (parent?.type !== 'MemberExpression' || parent.object !== node || parent.computed || parent.optional) {
      return problem(node, '`ctx` nur direkt benutzen (`ctx.…`) – nicht weiterreichen, umbenennen oder zerlegen.');
    }
    const area: string = parent.property.name;
    if (area === 'name') return;
    if (REGISTER.has(area) || RUNTIME.has(area)) {
      const call = up(2);
      if (!calls(call, parent) || spread(call)) return problem(node, `\`ctx.${area}\` nur direkt aufrufen.`);
      if (REGISTER.has(area)) {
        // Anmelden heißt: eine Anweisung direkt in setup() (bei Rechten auch `const x = ctx.registerPermission(…)`)
        const direct = depth === 1 && up(3)?.type === 'ExpressionStatement' && up(4) === setup.body;
        const kept = depth === 1 && area === 'registerPermission' && up(3)?.type === 'VariableDeclarator' && up(5) === setup.body;
        if (!direct && !kept) return problem(node, `\`ctx.${area}(…)\` steht als eigene Anweisung direkt in setup() – nicht in Schleifen, Bedingungen oder Funktionen.`);
        return registration(area, call);
      }
      if (depth < 2) return problem(node, `\`ctx.${area}\` erst benutzen, wenn etwas passiert (in Ereignissen, Ansichten, Aktionen, Routen, Aufgaben) – setup() läuft auch bei ausgeschalteter Extension.`);
      if (area === 'post' || area === 'get' || area === 'request') {
        const target = call.arguments[0];
        let host = '';
        try {
          host = new URL(String(literal(target))).host;
        } catch {
          // Fester Anfang bis zum ersten „/“ nach dem Rechnernamen: `https://api.beispiel.de/${id}`
          const start = target?.type === 'TemplateLiteral' ? /^https?:\/\/[a-z0-9.-]+(:\d+)?\//.exec(String(target.quasis[0].value.cooked ?? ''))?.[0] : undefined;
          if (start && URL.canParse(start)) host = new URL(start).host;
        }
        power('network', host || '*');
      }
      return;
    }
    if (area === 'log' || area === 'mail' || area === 'content') {
      const method = up(2);
      if (method?.type !== 'MemberExpression' || method.object !== parent || method.computed || method.optional) return problem(node, `\`ctx.${area}\` nur direkt benutzen (\`ctx.${area}.…(…)\`).`);
      const name: string = method.property.name;
      if (area === 'log') {
        if (!['info', 'warn', 'error', 'debug'].includes(name) || !calls(up(3), method)) problem(node, 'Von `ctx.log` gibt es info, warn, error und debug.');
        return;
      }
      if (depth < 2) return problem(node, `\`ctx.${area}\` erst benutzen, wenn etwas passiert – nicht direkt in setup().`);
      if (area === 'mail') {
        if (!['available', 'lang', 'adminUrl', 'send'].includes(name) || !calls(up(3), method)) return problem(node, 'Von `ctx.mail` gibt es available, lang, adminUrl und send.');
        if (name === 'send') power('mail');
        return;
      }
      const action = up(3);
      const kind = Object.hasOwn(CONTENT, name) && action?.type === 'MemberExpression' && action.object === method && !action.computed && !action.optional && calls(up(4), action) && Object.hasOwn(CONTENT[name]!, action.property.name) ? CONTENT[name]![action.property.name] : undefined;
      if (!kind) return problem(node, `\`ctx.content.${name}\` nur direkt aufrufen, und nur, was es dort gibt (${Object.keys(CONTENT[name] ?? CONTENT).join(', ')}).`);
      if (spread(up(4))) return problem(node, 'Werte einzeln übergeben, nicht mit `...`.');
      // `{ publish: true }` veröffentlicht gleich mit – im Zweifel gilt es als veröffentlicht
      if (name === 'records' && (action.property.name === 'create' || action.property.name === 'update')) {
        const o = up(4).arguments[2];
        const publish = o?.type === 'ObjectExpression' && !o.properties.some((p: Any) => p.type !== 'Property') ? o.properties.find((p: Any) => keyOf(p) === 'publish')?.value : o;
        if (publish && publish.value !== false) power('records-publish');
      }
      return power(kind);
    }
    problem(node, area === 'db' ? '`ctx.db` ist nicht erlaubt – eigene Daten liegen in Datensätzen (`registerRecordType` und `ctx.content.records`).' : `\`ctx.${area}\` ist nicht erlaubt.`);
  }

  /** Feste Angabe aus einem Objekt – oder eine Beanstandung */
  function text(object: Any, key: string, where: string): string | null {
    const p = object.properties.find((q: Any) => keyOf(q) === key);
    const value = p?.value.type === 'Literal' && typeof p.value.value === 'string' ? p.value.value.trim() : '';
    if (!value) problem(object, `${where}: \`${key}\` muss ein fester Text sein.`);
    return value || null;
  }

  const keys = new Map<string, Set<string>>();
  function unique(kind: string, key: string | null, pattern: RegExp, node: Any) {
    if (key === null) return;
    if (!pattern.test(key)) problem(node, `Ungültiger Schlüssel „${key}“ (Kleinbuchstaben, Ziffern, Bindestriche).`);
    const seen = keys.get(kind) ?? new Set();
    if (seen.has(key)) problem(node, `Der Schlüssel „${key}“ ist doppelt.`);
    keys.set(kind, seen.add(key));
  }

  function registration(area: string, call: Any) {
    const [first, second] = call.arguments;
    if (area === 'on' || area === 'before' || area === 'transform') {
      const known = area === 'on' ? EVENTS : area === 'before' ? GUARDS : TRANSFORMS;
      const event = first?.type === 'Literal' ? String(first.value) : '';
      if (!known.includes(event)) return problem(call, `ctx.${area}: Möglich sind ${known.join(', ')}.`);
      if (!isFunction(second)) return problem(call, `ctx.${area}: Der zweite Wert ist eine Funktion an Ort und Stelle.`);
      return power(area === 'on' ? 'event' : area === 'before' ? 'guard' : 'transform', event);
    }
    if (area === 'registerPermission') {
      const key = first?.type === 'Literal' ? String(first.value) : null;
      const label = second?.type === 'Literal' ? String(second.value).trim() : '';
      if (key === null || !label) return problem(call, 'ctx.registerPermission: Schlüssel und Bezeichnung sind feste Texte.');
      unique('permission', key, KEY, call);
      return power('permission', label);
    }
    if (area === 'routes') return routes(call, first);
    if (first?.type !== 'ObjectExpression' || first.properties.some((p: Any) => keyOf(p) === null)) return problem(call, `ctx.${area}: Die Angaben stehen als Objekt direkt im Aufruf.`);
    const where = `ctx.${area}`;
    const key = text(first, 'key', where);
    // Beschriftungen gehen an andere weiter – eine Funktion darin brächte sie durcheinander
    for (const p of first.properties) if (['description', 'icon', 'group', 'hint'].includes(keyOf(p)!) && !(p.value.type === 'Literal' && typeof p.value.value === 'string')) problem(p, `${where}: \`${keyOf(p)}\` muss ein fester Text sein.`);
    const needs = (name: string) => {
      if (!first.properties.some((p: Any) => keyOf(p) === name && (isFunction(p.value) || (p.value.type === 'Identifier' && declared.has(p.value.name))))) problem(call, `${where}: \`${name}\` fehlt.`);
    };
    if (area === 'registerContentType' || area === 'registerRecordType') {
      unique('type', key, TYPE_KEY, call);
      if (key) types.add(key);
      if (key && opts.takenTypes?.(key)) problem(call, `Einen Inhaltstyp „${key}“ gibt es schon – nimm einen anderen Schlüssel.`);
      const name = text(first, 'name', where);
      const fields = first.properties.find((p: Any) => keyOf(p) === 'fields');
      if (!fields) problem(call, `${where}: \`fields\` fehlt.`);
      else checkFields(fields.value, where);
      return power(area === 'registerContentType' ? 'element-type' : 'record-type', name ?? undefined);
    }
    unique(area, key, KEY, call);
    if (area === 'registerBackendModule') {
      if (first.properties.some((p: Any) => keyOf(p) === 'page')) problem(call, 'Eigene Seiten (`page`) sind nicht erlaubt – nimm `view` mit Bausteinen.');
      if (!first.properties.some((p: Any) => keyOf(p) === 'view' && isFunction(p.value))) problem(call, `${where}: \`view\` fehlt.`);
      return shown('module', first, text(first, 'label', where));
    }
    if (area === 'registerDashboardWidget') needs('view');
    else needs('run');
    if (area === 'registerDashboardWidget') return shown('widget', first, text(first, 'title', where));
    if (area === 'registerEditorAction' && !['page', 'element'].includes(first.properties.find((p: Any) => keyOf(p) === 'target')?.value.value)) problem(call, `${where}: \`target\` ist 'page' oder 'element'.`);
    if (area === 'registerEditorAction') return shown('editor-action', first, text(first, 'label', where));
    const minutes = first.properties.find((p: Any) => keyOf(p) === 'everyMinutes')?.value;
    if (typeof minutes?.value !== 'number' || minutes.value < 1) problem(call, 'ctx.schedule: `everyMinutes` ist eine feste Zahl ab 1.');
    return power('schedule', text(first, 'label', where) ?? undefined);
  }

  /** Bereich oder Kasten – ohne eigenes Recht sehen ihn alle Angemeldeten, das gehört dazugesagt */
  function shown(kind: PowerKind, object: Any, label: string | null) {
    const permission = object.properties.find((p: Any) => keyOf(p) === 'permission')?.value;
    const list = permission?.type === 'ArrayExpression' ? permission.elements : permission ? [permission] : [];
    if (permission && (!list.length || !list.every(isPermission))) problem(permission, '`permission` ist das Ergebnis von `ctx.registerPermission(…)` oder ein fester Text.');
    if (!permission) power('open-area', label ?? undefined);
    power(kind, label ?? undefined);
  }
  function isPermission(node: Any): boolean {
    if (node?.type === 'Literal') return typeof node.value === 'string' && node.value !== '';
    return node?.type === 'Identifier' && permissions.has(node.name) && declared.get(node.name) === 1;
  }

  function routes(call: Any, plugin: Any) {
    const [app, helpers] = plugin?.params ?? [];
    const fine =
      isFunction(plugin) && !plugin.async && !plugin.generator && plugin.body.type === 'BlockStatement' && plugin.params.length <= 2 && call.arguments.length === 1 && app?.name === 'app' &&
      (!helpers || (helpers.type === 'ObjectPattern' && helpers.properties.every((p: Any) => p.shorthand && p.value.type === 'Identifier' && HELPERS.includes(p.value.name))));
    if (!fine) return problem(call, 'Schreib Routen so: `ctx.routes((app, { guard }) => { … })`.');
    for (const node of plugin.body.body) {
      if (node.type === 'ExpressionStatement' && node.expression.type === 'CallExpression' && node.expression.callee.object?.name === 'app') route(node.expression, helpers);
      else if (!plainDeclaration(node)) problem(node, 'Direkt in ctx.routes stehen nur Routen (`app.get(…);`), Funktionen und feste Werte.');
    }
  }

  function route(call: Any, helpers: Any) {
    const method = call.callee.computed ? '' : call.callee.property?.name;
    if (!['get', 'post', 'put', 'patch', 'delete'].includes(method) || call.optional || call.callee.optional || spread(call)) return; // useOfApp beanstandet es
    apps.add(call.callee.object);
    const args = call.arguments;
    const pathValue = args[0]?.type === 'Literal' ? String(args[0].value) : '';
    if (!/^\/[A-Za-z0-9/_:.-]{0,80}$/.test(pathValue)) return problem(call, 'Der Pfad einer Route ist ein fester Text wie „/anmelden“ oder „/:id“.');
    const options = args.length === 3 ? args[1] : null;
    const handler = args[args.length - 1];
    if (args.length < 2 || args.length > 3 || !isFunction(handler) || (options && options.type !== 'ObjectExpression')) return problem(call, 'Eine Route hat die Form `app.post(Pfad, { … }, Funktion)`.');
    if (handler.params.length > 2 || (handler.params[0] && handler.params[0].name !== 'req') || (handler.params[1] && handler.params[1].name !== 'reply')) problem(handler, 'Die Funktion einer Route nimmt genau `(req, reply)` entgegen.');
    const address = `${method.toUpperCase()} ${pathValue}`;
    unique('route', address, /./, call);
    const option = (key: string) => options?.properties.find((p: Any) => keyOf(p) === key)?.value;
    if (options?.properties.some((p: Any) => !['preHandler', 'config', 'bodyLimit'].includes(keyOf(p) ?? ''))) return problem(call, 'Einstellungen einer Route: `preHandler: guard(…)`, `config: { rateLimit: … }` und `bodyLimit`.');
    const size = option('bodyLimit');
    if (size && !(Number.isInteger(size.value) && size.value > 0 && size.value <= 10 * 1024 * 1024)) problem(size, '`bodyLimit` ist eine feste Zahl bis 10485760.');
    const config = option('config');
    if (config && !brake(config)) problem(config, "`config` enthält nur eine Bremse mit festen Werten, höchstens 600 Anfragen je Minute: `{ rateLimit: { max: 10, timeWindow: '1 minute' } }`.");
    const pre = option('preHandler');
    if (pre) {
      const known = helpers?.properties.some((p: Any) => p.value.name === 'guard');
      if (!known || pre.type !== 'CallExpression' || pre.optional || pre.callee.name !== 'guard' || !pre.arguments.every(isPermission)) {
        return problem(call, '`preHandler` ist genau ein Aufruf von `guard(…)` aus `ctx.routes((app, { guard }) => …)`, mit Rechten aus `ctx.registerPermission(…)` oder festen Texten.');
      }
      guards.add(pre.callee);
      return power(pre.arguments.length ? 'route-permission' : 'route-login', address);
    }
    if (!config) problem(call, `${address} ist ohne Anmeldung erreichbar und braucht eine Bremse: \`config: { rateLimit: { max: 10, timeWindow: '1 minute' } }\` – oder \`preHandler: guard(…)\`.`);
    power('route-public', address);
  }
  function brake(config: Any): boolean {
    try {
      const c = literal(config) as { rateLimit?: { max?: unknown; timeWindow?: unknown } };
      const window = /^([1-9]\d{0,2}) (second|minute|hour|day)s?$/.exec(String(c.rateLimit?.timeWindow));
      if (Object.keys(c).join() !== 'rateLimit' || Object.keys(c.rateLimit!).sort().join() !== 'max,timeWindow' || !window || !Number.isInteger(c.rateLimit!.max)) return false;
      const minutes = Number(window[1]) * { second: 1 / 60, minute: 1, hour: 60, day: 1440 }[window[2]!]!;
      const max = c.rateLimit!.max as number;
      return max >= 1 && max / minutes <= 600;
    } catch {
      return false;
    }
  }

  function useOfApp(node: Any) {
    if (!apps.has(node)) problem(node, '`app` gibt es nur in ctx.routes, und nur als eigene Anweisung `app.get/post/put/patch/delete(Pfad, { … }, Funktion);`.');
  }
  /** Anfrage: nur, was der Absender geschickt hat – nicht, womit er angemeldet ist */
  function useOfReq(node: Any, parent: Any) {
    if (parent?.type === 'CallExpression' && parent.arguments[0] === node && ['pageAllowed', 'deliveryAccess'].includes(parent.callee.name)) return;
    if (parent?.type === 'MemberExpression' && parent.object === node && !parent.computed && ['body', 'query', 'params'].includes(parent.property.name)) return;
    problem(node, 'Von `req` gibt es nur `req.body`, `req.query` und `req.params` (und `pageAllowed(req, id)`, `deliveryAccess(req)`).');
  }
  /** Antwort: `reply.code(422).send({ … })` – Daten, keine Seiten, Weiterleitungen oder Cookies unter der Adresse des Backends */
  function useOfReply(node: Any, parent: Any, parents: Any[]) {
    let i = parents.length - 1;
    let member = parent;
    let object = node;
    for (;;) {
      const call = parents[i - 1];
      const name = member?.type === 'MemberExpression' && member.object === object && !member.computed && !member.optional ? member.property.name : '';
      if (!['code', 'status', 'send'].includes(name) || !calls(call, member) || spread(call)) break;
      const next = parents[i - 2];
      if (next?.type === 'MemberExpression' && next.object === call && name !== 'send') {
        object = call;
        member = next;
        i -= 2;
        continue;
      }
      // Das Ergebnis ist wieder die Antwort: Es darf nur stehen bleiben oder aus der Route selbst zurückgegeben werden
      let j = i - 2;
      let child = call;
      while (parents[j]?.type === 'AwaitExpression' || (parents[j]?.type === 'ConditionalExpression' && parents[j].test !== child)) child = parents[j--];
      if (parents[j]?.type === 'ExpressionStatement') return;
      const around = parents.slice(0, j + 1).filter(isFunction).at(-1);
      if (handlers.has(around) && (parents[j]?.type === 'ReturnStatement' || (parents[j] === around && around.body === child))) return;
      break;
    }
    problem(node, 'Von `reply` gibt es nur `reply.code(…).send({ … })`, als eigene Anweisung oder mit `return` direkt in der Route.');
  }

  visit(program, []);
  if (!found.size) problem(null, 'Die Extension tut nichts.');
  return result(meta);
}

/** Fester Wert, bei dem nichts ausgeführt wird: Texte, Zahlen, Listen, Objekte, Rechnungen damit, `new Map/Set(…)` – oder eine Funktion */
function plainValue(node: Any): boolean {
  switch (node?.type) {
    case 'Literal':
    case 'Identifier':
      return true;
    case 'FunctionExpression':
    case 'ArrowFunctionExpression':
      return true;
    case 'TemplateLiteral':
      return node.expressions.every((e: Any) => e.type === 'Literal' || e.type === 'Identifier');
    case 'UnaryExpression':
      return node.operator !== 'delete' && plainValue(node.argument);
    case 'BinaryExpression':
      return ['+', '-', '*', '/', '%'].includes(node.operator) && plainValue(node.left) && plainValue(node.right);
    case 'ArrayExpression':
      return node.elements.every(plainValue);
    case 'ObjectExpression':
      return node.properties.every((p: Any) => p.type === 'Property' && p.kind === 'init' && !p.computed && plainValue(p.value));
    case 'NewExpression':
      return (node.callee.name === 'Map' || node.callee.name === 'Set') && node.arguments.every(plainValue);
    default:
      return false;
  }
}
/** `const`/`let` mit festen Werten oder eine Funktion */
function plainDeclaration(node: Any): boolean {
  if (node.type === 'FunctionDeclaration') return true;
  return node.type === 'VariableDeclaration' && node.kind !== 'var' && node.declarations.every((d: Any) => d.id.type === 'Identifier' && (d.init === null || plainValue(d.init)));
}
/** `ctx.<name>(…)`, ohne Umwege */
function isCtxCall(node: Any, allowed: Set<string>): boolean {
  const c = node?.type === 'CallExpression' && !node.optional ? node.callee : null;
  return c?.type === 'MemberExpression' && !c.computed && !c.optional && c.object.type === 'Identifier' && c.object.name === 'ctx' && allowed.has(c.property.name);
}
const spread = (call: Any): boolean => call.arguments.some((x: Any) => x.type === 'SpreadElement');
/** Wohin ein Muster schreibt: Namen und Eigenschaften (`[a, b.c] = …`) */
function targets(pattern: Any): Any[] {
  switch (pattern?.type) {
    case 'ObjectPattern':
      return pattern.properties.flatMap((p: Any) => targets(p.type === 'RestElement' ? p.argument : p.value));
    case 'ArrayPattern':
      return pattern.elements.flatMap(targets);
    case 'AssignmentPattern':
      return targets(pattern.left);
    case 'RestElement':
      return targets(pattern.argument);
    default:
      return pattern ? [pattern] : [];
  }
}
function children(node: Any, fn: (child: Any) => void) {
  for (const key of Object.keys(node)) {
    if (key === 'loc') continue;
    const value = node[key];
    if (Array.isArray(value)) {
      for (const v of value) if (v && typeof v.type === 'string') fn(v);
    } else if (value && typeof value.type === 'string') {
      // `{ guard }`: Name und Wert sind derselbe Knoten – einmal genügt
      if (key === 'key' && node.type === 'Property' && node.shorthand) continue;
      fn(value);
    }
  }
}
function each(node: Any, fn: (node: Any) => void) {
  fn(node);
  children(node, (child) => each(child, fn));
}
