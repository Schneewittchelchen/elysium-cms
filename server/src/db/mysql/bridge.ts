import { MessageChannel, receiveMessageOnPort, Worker, type MessagePort } from 'node:worker_threads';
import type { ConnectionOptions } from 'mysql2';

export interface ServerInfo {
  version: string;
  mariadb: boolean;
  /** Sortierung, die wie SQLite Byte für Byte vergleicht */
  binary: string;
  /** Sortierung ohne Groß-/Kleinschreibung (für LIKE) */
  insensitive: string;
  maxPacket: number;
  /** Der Server speichert Tabellennamen klein (lower_case_table_names = 1) */
  lowercase: boolean;
}

export interface Reply {
  id: number;
  rows?: Record<string, unknown>[];
  changes?: number;
  /** Zuletzt vergebene ID (LAST_INSERT_ID) */
  insertId?: number;
  session?: number;
  info?: ServerInfo;
  ok?: boolean;
  error?: { message: string; errno?: number; code?: string; lost?: boolean; rolledBack?: boolean };
}

/** Die Datenbank ist gerade nicht erreichbar – der Server antwortet darauf mit 503 */
export class DatabaseUnavailable extends Error {
  readonly code = 'DATABASE_UNAVAILABLE';
  constructor(
    reason: string,
    readonly reasonCode?: string,
  ) {
    super(`Die Datenbank ist nicht erreichbar: ${reason}`);
    this.name = 'DatabaseUnavailable';
  }
}

const QUERY_TIMEOUT = 30_000;

/** Synchrone Verbindung: schickt eine Nachricht an den Thread und wartet, bis die Antwort da ist */
export class Bridge {
  private readonly worker: Worker;
  private readonly port: MessagePort;
  /** [0] zählt die Antworten, [1] ist die Nummer der Nachricht, auf die gerade gewartet wird */
  private readonly flag: Int32Array;
  private next = 1;
  private ended = false;

  constructor(connection: ConnectionOptions) {
    const signal = new SharedArrayBuffer(8);
    this.flag = new Int32Array(signal);
    const { port1, port2 } = new MessageChannel();
    this.port = port1;
    this.worker = new Worker(new URL('./bridge-worker.mjs', import.meta.url), {
      workerData: { port: port2, signal, connection },
      transferList: [port2],
      // Ohne die Startparameter des Servers (tsx, --inspect …)
      execArgv: [],
    });
    this.worker.on('error', () => (this.ended = true));
    // Hält den Prozess nicht am Leben
    this.worker.unref();
    this.port.unref();
  }

  call(message: Record<string, unknown>, timeout = QUERY_TIMEOUT): Reply {
    if (this.ended) throw new DatabaseUnavailable('Die Verbindung ist geschlossen.');
    const id = this.next++;
    const until = performance.now() + timeout;
    Atomics.store(this.flag, 1, id);
    this.port.postMessage({ ...message, id });
    for (;;) {
      const seen = Atomics.load(this.flag, 0);
      const got = receiveMessageOnPort(this.port) as { message: Reply } | undefined;
      if (got) {
        // Antwort auf eine Nachricht, auf die niemand mehr wartet
        if (got.message.id !== id) continue;
        return got.message;
      }
      const left = until - performance.now();
      if (left <= 0) {
        Atomics.store(this.flag, 1, 0);
        this.port.postMessage({ op: 'abort' });
        return { id, error: { message: `keine Antwort in ${Math.round(timeout / 1000)} Sekunden`, lost: true } };
      }
      Atomics.wait(this.flag, 0, seen, left);
    }
  }

  close() {
    if (this.ended) return;
    try {
      this.call({ op: 'close' }, 3000);
    } finally {
      this.ended = true;
      this.port.close();
      void this.worker.terminate();
    }
  }
}
