/**
 * Hält die Verbindung zu MySQL/MariaDB in einem eigenen Thread. Der Server wartet auf jede Antwort (siehe `bridge.ts`) –
 * so bleibt die Datenbank für ihn synchron wie SQLite. Reines JavaScript, damit der Thread ohne tsx startet.
 *
 * Verbindungsabbruch: Es wird sofort und dann jede Sekunde neu verbunden. Eine Abfrage außerhalb einer Transaktion, die
 * nur liest, wird einmal wiederholt. Schreibendes nie: Es könnte schon ausgeführt worden sein.
 *
 * Zwei Regeln, damit nichts hängen bleibt und nichts verspätet geschieht:
 * - Jedes Warten auf den Datenbankserver endet, sobald die Verbindung weg ist (`wait`).
 * - Ausgeführt wird nur, worauf der Server noch wartet (`flag[1]` = Nummer der Nachricht). Hat er aufgegeben, verfällt sie.
 */
import { workerData } from 'node:worker_threads';
import mysql, { TypedParameter } from 'mysql2';

const { port, signal, connection } = workerData;
const flag = new Int32Array(signal);

/** @type {{ raw: import('mysql2').Connection, id: number, since: number, wait: <T>(p: Promise<T>) => Promise<T>, end: (reason: string) => void } | null} */
let conn = null;
/** Die vorige Verbindung: Ihre Sitzung kann auf dem Datenbankserver noch leben und Sperren halten */
let previous = null;
/** Zählt jede neue Verbindung: Eine Transaktion gilt nur auf der, auf der sie begonnen hat */
let session = workerData.session ?? 0;
let info = null;
let connecting = null;
let failure = null;
let lock = workerData.lock ?? null;
let closed = false;
/** Eine Nachricht ist in Arbeit */
let busy = false;

const send = (message) => {
  port.postMessage(message);
  Atomics.add(flag, 0, 1);
  Atomics.notify(flag, 0);
};

const LOST = /^(PROTOCOL_CONNECTION_LOST|PROTOCOL_ENQUEUE_.*|ECONNRESET|EPIPE|ETIMEDOUT|ECONNREFUSED|EHOSTUNREACH|ENETUNREACH|ENOTFOUND|EAI_AGAIN|ECONNABORTED|ER_SERVER_SHUTDOWN|ER_CON_COUNT_ERROR|ER_NORMAL_SHUTDOWN|ER_CONNECTION_KILLED|ER_CLIENT_INTERACTION_TIMEOUT)$/;
const isLost = (err) => LOST.test(err?.code ?? '') || err?.fatal === true || /closed state|Connection lost/i.test(err?.message ?? '');

async function prepareSession(c) {
  const [[v]] = await c.query('SELECT VERSION() AS version, @@max_allowed_packet AS packet, @@lower_case_table_names AS lowercase');
  const mariadb = /mariadb/i.test(v.version);
  const [major = 0, minor = 0, patch = 0] = (/(\d+)\.(\d+)\.(\d+)/.exec(v.version.replace(/^5\.5\.5-/, '')) ?? []).slice(1).map(Number);
  const number = major * 10000 + minor * 100 + patch;
  if (mariadb ? number < 101100 : number < 80023) {
    throw Object.assign(new Error(`Elysium CMS braucht MySQL ab 8.0.23 oder MariaDB ab 10.11 – dieser Server meldet ${v.version}.`), { code: 'ELYSIUM_VERSION' });
  }
  const binary = mariadb ? 'utf8mb4_nopad_bin' : 'utf8mb4_0900_bin';
  await c.query(`SET NAMES utf8mb4 COLLATE ${binary}`);
  await c.query(
    `SET SESSION sql_mode = 'ANSI_QUOTES,PIPES_AS_CONCAT,NO_BACKSLASH_ESCAPES,STRICT_ALL_TABLES,NO_ENGINE_SUBSTITUTION,NO_AUTO_VALUE_ON_ZERO',
       time_zone = '+00:00', autocommit = 1, foreign_key_checks = 1, group_concat_max_len = 16777216, wait_timeout = 90, lock_wait_timeout = 20,
       innodb_lock_wait_timeout = 20, optimizer_switch = 'derived_merge=off'`,
  );
  await c.query('SET SESSION TRANSACTION ISOLATION LEVEL REPEATABLE READ');
  // Sonst liefert MySQL die nächste freie ID aus einem bis zu 24 Stunden alten Zwischenspeicher
  if (!mariadb) await c.query('SET SESSION information_schema_stats_expiry = 0, cte_max_recursion_depth = 100000');
  if (mariadb) await c.query('SET SESSION max_recursive_iterations = 100000');
  return { version: v.version, lowercase: Number(v.lowercase) === 1, mariadb, binary, insensitive: mariadb ? 'utf8mb4_uca1400_nopad_as_ci' : 'utf8mb4_0900_as_ci', maxPacket: Number(v.packet) };
}

async function takeLock(c, wait) {
  const [[row]] = await c.query('SELECT GET_LOCK(?, ?) AS ok', [lock, wait]);
  return Number(row.ok) === 1;
}

/** Sekunden, seit denen der Datenbankserver läuft */
const uptime = async (c) => Number((await c.query("SHOW GLOBAL STATUS LIKE 'Uptime'"))[0][0].Value);

/**
 * Bricht die Verbindung ab, ohne dass der Datenbankserver es merkt (Firewall, Netzwerkfehler), läuft die alte Sitzung dort
 * weiter: Sie hält die Sperre und führt vielleicht noch etwas aus. Nur die eigene wird beendet – nach einem Neustart
 * des Datenbankservers kann dieselbe Nummer einer fremden Verbindung gehören.
 */
async function endPrevious(c) {
  if (!previous) return;
  const { id, since } = previous;
  if ((await uptime(c)) > (Date.now() - since) / 1000 + 5) await c.query(`KILL ${id}`).catch(() => {});
  previous = null;
}

const OPEN_TIMEOUT = 15_000;

async function open() {
  const raw = mysql.createConnection({
    ...connection,
    charset: 'utf8mb4',
    connectTimeout: 5000,
    dateStrings: true,
    decimalNumbers: true,
    supportBigNumbers: true,
    enableKeepAlive: true,
    keepAliveInitialDelay: 10_000,
    multipleStatements: false,
    maxPreparedStatements: 500,
  });
  // mysql2 lässt nach destroy() laufende Abfragen ohne Antwort – deshalb wartet alles auch auf das Ende der Verbindung
  // (kein Promise.race mit einem gemeinsamen Versprechen: Es hielte jede Antwort fest, bis die Verbindung endet)
  let ended = null;
  const waiting = new Set();
  const fail = (err) => {
    ended ??= err;
    for (const reject of waiting) reject(ended);
    waiting.clear();
  };
  const c = {
    raw,
    id: 0,
    since: Date.now(),
    wait: (p) =>
      new Promise((resolve, reject) => {
        if (ended) {
          p.catch(() => {});
          return reject(ended);
        }
        waiting.add(reject);
        p.then(resolve, reject).finally(() => waiting.delete(reject));
      }),
    end(reason) {
      fail(Object.assign(new Error(reason), { code: 'PROTOCOL_CONNECTION_LOST' }));
      raw.destroy();
      raw.stream?.destroy();
    },
  };
  raw.on('error', (err) => drop(c, err.message));
  raw.on('end', () => drop(c));
  raw.stream?.on('close', () => drop(c));
  const timer = setTimeout(() => c.end('Der Datenbankserver antwortet nicht.'), OPEN_TIMEOUT);
  try {
    await c.wait(new Promise((resolve, reject) => raw.connect((err) => (err ? reject(err) : resolve()))));
    const p = raw.promise();
    const session = { query: (...args) => c.wait(p.query(...args)) };
    info = await prepareSession(session);
    c.id = Number((await session.query('SELECT CONNECTION_ID() AS id'))[0][0].id);
    await endPrevious(session);
    if (lock && !(await takeLock(session, 3))) {
      throw Object.assign(new Error('Die Datenbank wird inzwischen von einem anderen Elysium CMS benutzt. Bitte nur einen Server je Datenbank starten.'), { code: 'ELYSIUM_LOCKED' });
    }
  } catch (err) {
    c.end('Verbindung fehlgeschlagen');
    throw err;
  } finally {
    clearTimeout(timer);
  }
  if (closed) return c.end('Die Verbindung ist geschlossen.');
  conn = c;
  session++;
  failure = null;
}

function drop(c, reason = 'Die Verbindung zum Datenbankserver ist abgebrochen.') {
  c.end(reason);
  if (conn !== c) return;
  conn = null;
  previous = { id: c.id, since: c.since };
  if (!closed) void connect();
}

/** Verbinden – bei einem Fehlschlag im Hintergrund weiter versuchen */
function connect() {
  connecting ??= open()
    .catch((err) => {
      failure = { message: clean(err.message || String(err.code ?? err)), code: err.code };
      if (!closed) setTimeout(() => !conn && !closed && void connect(), 1000);
    })
    .finally(() => (connecting = null));
  return connecting;
}

/** Der Datenbankserver nennt in manchen Meldungen den Benutzer – er gehört nicht in Protokolle */
const clean = (message) => String(message).replace(/(for user) '[^']*'@'[^']*'/gi, '$1');

const bind = (v) => {
  if (typeof v === 'number') return Number.isSafeInteger(v) ? TypedParameter.BIGINT(v) : v;
  if (typeof v === 'bigint') return TypedParameter.BIGINT(v);
  if (v === undefined) return null;
  if (ArrayBuffer.isView(v)) return Buffer.from(v.buffer, v.byteOffset, v.byteLength);
  return v;
};

const abandoned = (m) => Atomics.load(flag, 1) !== m.id;
const LATE = { error: { message: 'Es wartet niemand mehr auf die Antwort.', lost: true } };

async function run(m) {
  // Ist der Server bekanntermaßen weg, gleich absagen: Jede Anfrage warten zu lassen, hielte alles an
  if (!conn && (!failure || m.op === 'connect')) await connect();
  // Auf diese Nachricht wartet niemand mehr. Ein verspätetes START TRANSACTION nähme alles Spätere mit in eine
  // Transaktion, von der der Server nichts weiß.
  if (abandoned(m)) return LATE;
  if (!conn) return { error: { ...(failure ?? { message: 'keine Verbindung' }), lost: true } };
  if (m.tx !== undefined && m.tx !== session) return { error: { message: 'Die Verbindung ist währenddessen abgebrochen.', lost: true } };
  const c = conn;
  const p = c.raw.promise();
  try {
    if (m.op === 'connect') return { info, session };
    if (m.op === 'lock') {
      lock = m.name;
      const ok = await takeLock({ query: (...args) => c.wait(p.query(...args)) }, m.wait);
      if (!ok) lock = null;
      return { ok, session };
    }
    const [result] = await c.wait(m.op === 'text' ? p.query(m.sql) : p.execute(m.sql, m.params.map(bind)));
    if (Array.isArray(result)) return { rows: result, session };
    return { changes: result.affectedRows, insertId: result.insertId, session };
  } catch (err) {
    const lost = isLost(err);
    if (lost) {
      drop(c);
      if (m.retry) return run({ ...m, retry: false });
    }
    // Einen Deadlock (1213) löst MySQL auf, indem es die ganze Transaktion verwirft – MariaDB auch, wenn jemand anderes die
    // Zeile seit Beginn geändert hat (1020)
    return { error: { message: clean(err.sqlMessage ?? err.message), errno: err.errno, code: err.code, lost, rolledBack: err.errno === 1213 || err.errno === 1020 } };
  }
}

let queue = Promise.resolve();
port.on('message', (m) => {
  if (m.op === 'abort') {
    // Der Server hat das Warten aufgegeben: Diese Verbindung ist nicht mehr zu gebrauchen
    if (conn) drop(conn);
    return;
  }
  if (m.op === 'close') {
    closed = true;
    queue = queue.then(async () => {
      const c = conn;
      conn = null;
      if (c) await c.wait(c.raw.promise().end()).catch(() => {});
      c?.end('Die Verbindung ist geschlossen.');
      // Den Kanal schließt der Server, nachdem er die Antwort gelesen hat – sonst ginge sie verloren
      send({ id: m.id });
    });
    return;
  }
  queue = queue.then(async () => {
    busy = true;
    const reply = await run(m).catch((err) => ({ error: { message: clean(err?.message ?? err), lost: true } }));
    busy = false;
    send({ id: m.id, ...reply });
  });
});

// Ein Fehler außerhalb einer Abfrage beendet nicht den Thread: Neu verbinden genügt
process.on('uncaughtException', () => conn && drop(conn));
process.on('unhandledRejection', () => conn && drop(conn));

/** Lebenszeichen: hält die Sitzung offen (wait_timeout) und merkt früh, wenn die Verbindung tot ist */
setInterval(() => {
  const c = conn;
  if (!c || busy) return;
  const timer = setTimeout(() => drop(c), 10_000);
  c.wait(c.raw.promise().ping())
    .catch(() => drop(c))
    .finally(() => clearTimeout(timer));
}, 20_000).unref();
