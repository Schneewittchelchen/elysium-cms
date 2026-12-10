import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance, InjectOptions, LightMyRequestResponse } from 'fastify';
import { buildApp, type BuildOptions } from '../src/app';
import { loadConfig, ROOT_DIR } from '../src/config';
import { setPasswordCost } from '../src/lib/crypto';
import { SESSION_COOKIE } from '../src/auth/session';

setPasswordCost({ N: 1024, r: 8, p: 1 });

export const ADMIN = { name: 'Ada Admin', email: 'ada@example.com', password: 'sehr-geheim-123' };

export interface TestApp {
  app: FastifyInstance;
  ctx: Awaited<ReturnType<typeof buildApp>>['ctx'];
  token: string;
  /** Gesendete Mails (nur mit `mail: 'capture'`) */
  mails: { from: string; to: string; subject: string; text: string; html: string; replyTo?: string }[];
  /** Request mit CSRF-Header und optionalem Session-Cookie */
  req(opts: InjectOptions & { cookie?: string }): Promise<LightMyRequestResponse>;
  login(email: string, password: string): Promise<string>;
  close(): Promise<void>;
}

export async function createTestApp(
  opts: {
    install?: boolean;
    demo?: boolean;
    realExtensions?: boolean;
    config?: Partial<ReturnType<typeof loadConfig>>;
    /** Mails nicht senden, sondern in `mails` sammeln */
    mail?: 'capture';
  } & BuildOptions = {},
): Promise<TestApp> {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'elysium-test-'));
  const config = loadConfig({
    dataDir,
    dbFile: path.join(dataDir, 'test.sqlite'),
    uploadsDir: path.join(dataDir, 'uploads'),
    extensionsDir: opts.realExtensions ? path.join(ROOT_DIR, 'extensions') : path.join(dataDir, 'no-extensions'),
    installToken: 'test-install-token',
    logLevel: 'silent',
    // SMTP-Werte aus der Umgebung des Rechners gelten in Tests nie – sonst gingen echte Mails raus
    smtp: undefined,
    ...opts.config,
  });
  const mails: TestApp['mails'] = [];
  const { app, ctx } = await buildApp(config, {
    // Log nur, wenn ein Test es mitlesen will
    logger: !!opts.logStream,
    logStream: opts.logStream,
    extensions: opts.extensions,
    fetchReleases: opts.fetchReleases,
    installedVersion: opts.installedVersion,
    // Ein Test beendet nie den Test-Prozess: Neustart-Wunsch des Update-Ablaufs ins Leere
    updateRunner: { exit: () => {}, ...opts.updateRunner },
    mailTransport: opts.mail === 'capture' ? () => ({ sendMail: async (m) => void mails.push(m) }) : opts.mailTransport,
  });
  await app.ready();

  const req: TestApp['req'] = ({ cookie, headers, ...rest }) =>
    app.inject({
      ...rest,
      headers: { 'x-requested-with': 'elysium', ...(cookie ? { cookie: `${SESSION_COOKIE}=${cookie}` } : {}), ...headers },
    });

  const login = async (email: string, password: string) => {
    const res = await req({ method: 'POST', url: '/api/auth/login', payload: { email, password } });
    if (res.statusCode !== 200) throw new Error(`Login fehlgeschlagen: ${res.body}`);
    return res.cookies.find((c) => c.name === SESSION_COOKIE)!.value;
  };

  let token = '';
  if (opts.install !== false) {
    const res = await req({
      method: 'POST',
      url: '/api/install',
      payload: { token: 'test-install-token', site: { name: 'Testseite' }, admin: ADMIN, demoContent: opts.demo ?? false },
    });
    if (res.statusCode !== 200) throw new Error(`Installation fehlgeschlagen: ${res.body}`);
    token = res.cookies.find((c) => c.name === SESSION_COOKIE)!.value;
  }

  return {
    app,
    ctx,
    token,
    mails,
    req,
    login,
    close: async () => {
      await app.close();
      fs.rmSync(dataDir, { recursive: true, force: true });
    },
  };
}
