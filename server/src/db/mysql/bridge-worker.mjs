/**
 * Hält die Verbindung zu MySQL/MariaDB in einem eigenen Thread. Der Server wartet auf jede Antwort (siehe `bridge.ts`) –
 * so bleibt die Datenbank für ihn synchron wie SQLite. Reines JavaScript, damit der Thread ohne tsx startet.
 *
 * Verbindungsabbruch: Es wird sofort und dann jede Sekunde neu verbunden. Eine Abfrage außerhalb einer Transaktion, die
 * nur liest, wird einmal wiederholt. Schreibendes nie: Es könnte schon ausgeführt worden sein.
 */
import { workerData } from 'node:worker_threads';
import mysql from 'mysql2/promise';
import { TypedParameter } from 'mysql2';

const { port, signal, connection } = workerData;
const flag = new Int32Array(signal);

/** @type {import('mysql2/promise').Connection | null} */
let conn = null;
/** Zählt jede neue Verbindung: Eine Transaktion gilt nur auf der, auf der sie begonnen hat */
let session = 0;
let info = null;
let connecting = null;
let failure = null;
let fatal = null;
let lock = null;
let closed = false;

const send = (message) => {
  port.postMessage(message);
  Atomics.add(flag, 0, 1);
  Atomics.notify(flag, 0);
};

const LOST = /^(PROTOCOL_CONNECTION_LOST|PROTOCOL_ENQUEUE_.*|ECONNRESET|EPIPE|ETIMEDOUT|ECONNREFUSED|EHOSTUNREACH|ENETUNREACH|ENOTFOUND|EAI_AGAIN|ECONNABORTED|ER_SERVER_SHUTDOWN|ER_CON_COUNT_ERROR|ER_NORMAL_SHUTDOWN|ER_CONNECTION_KILLED|ER_CLIENT_INTERACTION_TIMEOUT)$/;
const isLost = (err) => LOST.test(err?.code ?? '') || err?.fatal === true || /closed state|Connection lost/i.test(err?.message ?? '');

async function prepareSession(c) {
  const [[v]] = await c.query('SELECT VERSION() AS version, @@max_allowed_packet AS packet');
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
       time_zone = '+00:00', autocommit = 1, foreign_key_checks = 1, group_concat_max_len = 16777216, wait_timeout = 28800,
       innodb_lock_wait_timeout = 20, optimizer_switch = 'derived_merge=off'`,
  );
  await c.query('SET SESSION TRANSACTION ISOLATION LEVEL REPEATABLE READ');
  // Sonst liefert MySQL die nächste freie ID aus einem bis zu 24 Stunden alten Zwischenspeicher
  if (!mariadb) await c.query('SET SESSION information_schema_stats_expiry = 0, cte_max_recursion_depth = 100000');
  return { version: v.version, mariadb, binary, insensitive: mariadb ? 'utf8mb4_uca1400_nopad_as_ci' : 'utf8mb4_0900_as_ci', maxPacket: Number(v.packet) };
}

async function takeLock(c, wait) {
  const [[row]] = await c.query('SELECT GET_LOCK(?, ?) AS ok', [lock, wait]);
  return Number(row.ok) === 1;
}

async function open() {
  const c = await mysql.createConnection({
    ...connection,
    charset: 'utf8mb4',
    connectTimeout: 5000,
    dateStrings: true,
    decimalNumbers: true,
    supportBigNumbers: true,
    enableKeepAlive: true,
    multipleStatements: false,
    maxPreparedStatements: 500,
  });
  try {
    // Ohne Zuhörer beendete ein Abbruch im Leerlauf den ganzen Prozess
    c.on('error', () => drop(c));
    c.connection.on('end', () => drop(c));
    info = await prepareSession(c);
    if (lock && !(await takeLock(c, 15))) {
      fatal = { message: 'Die Datenbank wird inzwischen von einem anderen Elysium CMS benutzt. Bitte nur einen Server je Datenbank starten.', code: 'ELYSIUM_LOCKED' };
      throw Object.assign(new Error(fatal.message), { code: fatal.code });
    }
  } catch (err) {
    c.destroy();
    throw err;
  }
  conn = c;
  session++;
  failure = null;
}

function drop(c) {
  if (conn !== c) return;
  conn = null;
  c.destroy();
  if (!closed) void connect();
}

/** Verbinden – bei einem Fehlschlag im Hintergrund weiter versuchen */
function connect() {
  connecting ??= open()
    .catch((err) => {
      failure = { message: err.message || String(err.code ?? err), code: err.code };
      if (!closed && !fatal) setTimeout(() => !conn && void connect(), 1000);
    })
    .finally(() => (connecting = null));
  return connecting;
}

const bind = (v) => {
  if (typeof v === 'number') return Number.isSafeInteger(v) ? TypedParameter.BIGINT(v) : v;
  if (typeof v === 'bigint') return TypedParameter.BIGINT(v);
  if (ArrayBuffer.isView(v)) return Buffer.from(v.buffer, v.byteOffset, v.byteLength);
  return v;
};

async function run(m) {
  // Ist der Server bekanntermaßen weg, gleich absagen: Jede Anfrage warten zu lassen, hielte alles an
  if (!conn && (!failure || m.op === 'connect')) await connect();
  if (!conn) return { error: { ...(fatal ?? failure ?? { message: 'keine Verbindung' }), lost: true } };
  if (m.tx !== undefined && m.tx !== session) return { error: { message: 'Die Verbindung ist während einer Transaktion abgebrochen.', lost: true } };
  const c = conn;
  try {
    if (m.op === 'connect') return { info, session };
    if (m.op === 'lock') {
      lock = m.name;
      const ok = await takeLock(c, m.wait);
      if (!ok) lock = null;
      return { ok, session };
    }
    const [result] = m.op === 'text' ? await c.query(m.sql) : await c.execute(m.sql, m.params.map(bind));
    if (Array.isArray(result)) return { rows: result, session };
    return { changes: result.affectedRows, insertId: result.insertId, session };
  } catch (err) {
    const lost = isLost(err);
    if (lost) {
      drop(c);
      if (m.retry) return run({ ...m, retry: false });
    }
    // Einen Deadlock löst MySQL auf, indem es die ganze Transaktion verwirft
    return { error: { message: err.sqlMessage ?? err.message, errno: err.errno, code: err.code, lost, rolledBack: err.errno === 1213 } };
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
      await c?.end().catch(() => c.destroy());
      // Den Kanal schließt der Server, nachdem er die Antwort gelesen hat – sonst ginge sie verloren
      send({ id: m.id });
    });
    return;
  }
  queue = queue.then(async () => send({ id: m.id, ...(await run(m)) }));
});
setInterval(() => void conn?.ping().catch(() => {}), 60_000).unref();
