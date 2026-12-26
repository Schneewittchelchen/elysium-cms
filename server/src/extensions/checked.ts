import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { HttpError } from '../lib/errors';
import type { ExtensionContext, ExtensionRouteHelpers } from './sdk';

/**
 * Zusätzlicher Schutz für Extensions, die die KI geschrieben hat – auch für das, was sich am Code nicht erkennen lässt:
 * Was sie dem CMS übergeben (Adressen, Mails, Inhalte), kommt dort ebenfalls nur als reine Daten an: Ein Objekt mit eigenen
 * Methoden könnte bei der Prüfung etwas anderes zeigen als beim Benutzen.
 * Sie bekommen weder die echte Anfrage noch die echte Antwort in die Hand, und was sie zurückgeben, geht als reine
 * Daten (JSON) weiter. Ein Rückgabewert mit eigener Technik (z. B. ein nachgemachter Datenstrom, dem Fastify die rohe
 * Antwort übergäbe) kommt so nie an.
 *
 * Erkannt werden sie an der ersten Zeile. Sie steht im Code selbst, damit sie auch in der heruntergeladenen Datei gilt.
 */
export const CHECKED_MARK = '// elysium:checked';
export const isChecked = (code: string): boolean => code.replace(/^\ufeff/, '').startsWith(CHECKED_MARK); // manche Editoren setzen beim Speichern ein unsichtbares Zeichen davor

export function plain<T>(value: T): T {
  const json = JSON.stringify(value);
  return json === undefined ? (undefined as T) : (JSON.parse(json) as T);
}
/** Eigene Fehlerobjekte könnten Kopfzeilen oder Statuscodes mitbringen – weiter geht nur `ctx.reject(…)` oder die Meldung */
const clean = (err: unknown) => (err instanceof HttpError ? err : new Error(String((err as Error)?.message ?? 'Fehler in der Extension').slice(0, 500)));

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Fn = (...args: any[]) => any;
/** Funktion, deren Ergebnis (auch ein späteres) nur als reine Daten ankommt */
export function plainResult<F extends Fn>(fn: F): F {
  return ((...args: unknown[]) => {
    try {
      const result: unknown = fn(...args);
      if (result instanceof Promise) return result.then(plain, (err: unknown) => Promise.reject(clean(err)));
      return plain(result);
    } catch (err) {
      throw clean(err);
    }
  }) as F;
}
const MAX_PARTS = 5_000;
/** Alle Funktionen einer Anmeldung (view, run, actions …) – auch verschachtelte */
export function plainResults<T>(definition: T): T {
  // Dasselbe Objekt an vielen Stellen vervielfacht sich beim Kopieren – ohne Grenze stünde der Server beim Start
  let left = MAX_PARTS;
  const copy = (value: unknown): unknown => {
    if (typeof value === 'function') return plainResult(value as Fn);
    if (!value || typeof value !== 'object') return value;
    if (--left < 0) throw new Error('Die Angaben der Extension sind zu umfangreich oder verweisen auf sich selbst.');
    if (Array.isArray(value)) return value.map(copy);
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, copy(v)]));
  };
  return copy(definition) as T;
}

type Facade = Pick<FastifyRequest, 'body' | 'query' | 'params'>;
/** Was eine geprüfte Extension statt des Servers bekommt: fünf Methoden, dazu die Helfer */
export function checkedApp(scope: FastifyInstance, helpers: ExtensionRouteHelpers): [FastifyInstance, ExtensionRouteHelpers] {
  const real = new WeakMap<object, FastifyRequest>();
  const behind = (req: unknown): FastifyRequest => {
    const found = real.get(req as object);
    if (!found) throw new Error('Hier fehlt die Anfrage (req).');
    return found;
  };
  const wrap = (handler: Fn) => async (req: FastifyRequest, reply: FastifyReply) => {
    const facade: Facade = { body: req.body, query: req.query, params: req.params };
    real.set(facade, req);
    let sent: { value: unknown } | null = null;
    const answer = {
      code: (status: number) => {
        if (!Number.isInteger(status) || status < 200 || status > 599) throw new Error('Ungültiger Statuscode.');
        reply.code(status);
        return answer;
      },
      status: (status: number) => answer.code(status),
      send: (value: unknown) => {
        sent ??= { value };
        return answer;
      },
    };
    let result: unknown;
    try {
      result = await handler(facade, answer);
    } catch (err) {
      throw clean(err);
    }
    const value = sent ? (sent as { value: unknown }).value : result;
    return reply.type('application/json; charset=utf-8').send(JSON.stringify(value) ?? 'null');
  };
  const app = Object.fromEntries(
    (['get', 'post', 'put', 'patch', 'delete'] as const).map((method) => [
      method,
      (path: string, ...rest: [Fn] | [object, Fn]) => {
        const handler = wrap(rest.at(-1) as Fn);
        scope.route({ ...(rest.length > 1 ? rest[0] : {}), method: method.toUpperCase(), url: path, handler });
      },
    ]),
  );
  return [app as unknown as FastifyInstance, { guard: helpers.guard, pageAllowed: (req, id) => helpers.pageAllowed(behind(req), id), deliveryAccess: (req) => helpers.deliveryAccess(behind(req)) }];
}

/** Funktion, bei der nur reine Daten ankommen. Dateien (Buffer) bleiben, wie sie sind – aber nur echte. */
function plainInput<F extends Fn>(fn: F): F {
  return ((...args: unknown[]) => fn(...args.map((arg) => (Buffer.isBuffer(arg) ? Buffer.from(arg) : plain(arg))))) as F;
}
/** Wie `plainInput`, und zurück kommt eine Kopie – nie etwas, womit das CMS selbst weiterarbeitet */
function copied<F extends Fn>(fn: F): F {
  return plainInput(((...args: unknown[]) => {
    const result: unknown = fn(...args);
    return result instanceof Promise ? result.then((v) => structuredClone(v)) : structuredClone(result);
  }) as F);
}
function plainInputs<T extends object>(api: T): T {
  return Object.fromEntries(
    Object.entries(api).map(([key, value]) => [key, typeof value === 'function' ? copied(value as Fn) : value && typeof value === 'object' ? plainInputs(value as object) : value]),
  ) as T;
}

/** Fürs Protokoll – auch bei `ctx.log.warn({ err }, …)` soll der Grund dastehen */
const logged = (arg: unknown): unknown => {
  if (arg instanceof Error) return clean(arg);
  if (!arg || typeof arg !== 'object' || Array.isArray(arg)) return plain(arg);
  return Object.fromEntries(Object.entries(arg).map(([k, v]) => [k, v instanceof Error ? clean(v) : plain(v)]));
};

/** Der Kontext (ctx) für eine geprüfte Extension */
export function checkedContext(ctx: ExtensionContext): ExtensionContext {
  const { log } = ctx;
  const level = (name: 'info' | 'warn' | 'error' | 'debug') => (...args: unknown[]) => (log[name] as Fn)(...args.map(logged));
  return Object.defineProperties({} as ExtensionContext, {
    ...Object.getOwnPropertyDescriptors(ctx),
    // Die Prüfung am Code lehnt den Zugriff schon ab – hier gibt es sie zusätzlich gar nicht erst
    db: { value: undefined, enumerable: true },
    provideModel: { value: () => { throw new Error('Das ist hier nicht möglich.'); }, enumerable: true },
    log: { value: { info: level('info'), warn: level('warn'), error: level('error'), debug: level('debug') }, enumerable: true },
    // Ereignisse, Einsprüche und Umformungen bekommen Kopien: Was sie daran ändern, wirkt nur über den Rückgabewert
    on: { value: (event: string, handler: Fn) => (ctx.on as Fn)(event, plainInput(handler)), enumerable: true },
    before: { value: (event: string, handler: Fn) => (ctx.before as Fn)(event, plainInput(handler)), enumerable: true },
    transform: { value: (event: string, handler: Fn) => (ctx.transform as Fn)(event, plainInput(handler)), enumerable: true },
    post: { value: plainInput(ctx.post), enumerable: true },
    get: { value: plainInput(ctx.get), enumerable: true },
    // Dienste auf diesem Rechner bleiben für sie gesperrt – die Freigabe könnte das nicht zeigen
    request: { value: plainInput((url: string, options?: object) => ctx.request(url, { ...options, allowLoopback: false })), enumerable: true },
    mail: { value: plainInputs(ctx.mail), enumerable: true },
    content: { get: () => plainInputs(ctx.content), enumerable: true },
  });
}
