import fs from 'node:fs';
import path from 'node:path';
import { Writable } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from './helpers';
import { loadConfig, parseTrustProxy, ROOT_DIR } from '../src/config';

/**
 * Betrieb: Was gilt als Produktion, Warnung bei einem Proxy, dem nicht vertraut wird, und die Vorgaben für Docker.
 */
let t: TestApp | undefined;
afterEach(async () => {
  await t?.close();
  t = undefined;
});

const read = (...parts: string[]) => fs.readFileSync(path.join(ROOT_DIR, ...parts), 'utf8');

/** `loadConfig` mit einem bestimmten NODE_ENV (undefined = nicht gesetzt); danach wie vorher */
function configWith(nodeEnv: string | undefined) {
  const saved = { NODE_ENV: process.env.NODE_ENV, ELYSIUM_ALLOW_SCAFFOLD: process.env.ELYSIUM_ALLOW_SCAFFOLD };
  try {
    if (nodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = nodeEnv;
    delete process.env.ELYSIUM_ALLOW_SCAFFOLD;
    return loadConfig();
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

describe('Produktivbetrieb', () => {
  it('nur NODE_ENV=development oder test gilt als Entwicklung – alles andere ist Produktion, auch ohne NODE_ENV', () => {
    for (const nodeEnv of [undefined, '', 'production', 'staging', 'prod', 'Production']) {
      const config = configWith(nodeEnv);
      expect(config.production, `NODE_ENV=${nodeEnv}`).toBe(true);
      // In Produktion kein Grundgerüst für Extensions im Programmordner (außer ausdrücklich freigegeben)
      expect(config.allowScaffold, `NODE_ENV=${nodeEnv}`).toBe(false);
    }
    for (const nodeEnv of ['development', 'test']) {
      const config = configWith(nodeEnv);
      expect(config.production, `NODE_ENV=${nodeEnv}`).toBe(false);
      expect(config.allowScaffold, `NODE_ENV=${nodeEnv}`).toBe(true);
    }
  });

  it('npm run dev läuft ausdrücklich als Entwicklung, npm start als Produktion', () => {
    const scripts = (JSON.parse(read('server', 'package.json')) as { scripts: Record<string, string> }).scripts;
    // Gesetzt in Code (src/dev.ts, src/start.ts) – „NODE_ENV=… befehl“ kennt die Windows-Eingabeaufforderung nicht
    expect(scripts.dev).toMatch(/ src\/dev\.ts$/);
    expect(scripts.start).toMatch(/ src\/start\.ts$/);
    expect(read('server', 'src', 'dev.ts')).toMatch(/^process\.env\.NODE_ENV \?\?= 'development';$/m);
    expect(read('server', 'src', 'start.ts')).toMatch(/^process\.env\.NODE_ENV = 'production';$/m);
  });
});

describe('Proxy, dem nicht vertraut wird', () => {
  function logCapture() {
    const lines: string[] = [];
    const stream = new Writable({
      write(chunk, _encoding, done) {
        lines.push(String(chunk));
        done();
      },
    });
    const warnings = () =>
      lines
        .join('')
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l) as { level: number; msg?: string; peer?: string })
        .filter((e) => e.level === 40);
    return { stream, warnings };
  }

  const visit = (remoteAddress: string, headers: Record<string, string> = {}) => t!.app.inject({ method: 'GET', url: '/api/meta', remoteAddress, headers });
  const notice = async () => {
    const res = await t!.req({ method: 'GET', url: '/api/admin/notices', cookie: t!.token });
    expect(res.statusCode, res.body).toBe(200);
    return res.json() as { proxy: { peer: string; since: string } | null };
  };

  it('meldet X-Forwarded-For von einem lokalen Absender einmal im Protokoll und als Hinweis im Backend', async () => {
    const log = logCapture();
    t = await createTestApp({ config: { trustProxy: false, logLevel: 'warn' }, logStream: log.stream });
    expect((await notice()).proxy).toBeNull();

    // Direkte Aufrufe ohne Proxy-Header: nichts
    await visit('127.0.0.1');
    expect((await notice()).proxy).toBeNull();
    // Header von einer öffentlichen Adresse: kein Proxy von uns, sondern irgendein Client – nichts
    await visit('203.0.113.9', { 'x-forwarded-for': '198.51.100.7' });
    expect((await notice()).proxy).toBeNull();

    // Proxy auf demselben Rechner, aber ELYSIUM_TRUST_PROXY fehlt
    await visit('127.0.0.1', { 'x-forwarded-for': '198.51.100.7' });
    await visit('127.0.0.1', { 'x-forwarded-for': '198.51.100.8' });
    const hint = (await notice()).proxy;
    expect(hint).toMatchObject({ peer: '127.0.0.1' });
    expect(Number.isNaN(Date.parse(hint!.since))).toBe(false);
    const warned = log.warnings().filter((e) => e.msg?.includes('ELYSIUM_TRUST_PROXY'));
    expect(warned).toHaveLength(1);
    expect(warned[0]!.peer).toBe('127.0.0.1');
  });

  it('erkennt auch den Header Forwarded und Proxys im privaten Netz (z. B. Docker)', async () => {
    t = await createTestApp({ config: { trustProxy: false } });
    await visit('172.18.0.1', { forwarded: 'for=198.51.100.7;proto=https' });
    expect((await notice()).proxy).toMatchObject({ peer: '172.18.0.1' });
  });

  it('schweigt, wenn dem Proxy vertraut wird', async () => {
    t = await createTestApp({ config: { trustProxy: parseTrustProxy('loopback') } });
    await visit('127.0.0.1', { 'x-forwarded-for': '198.51.100.7' });
    expect((await notice()).proxy).toBeNull();
  });

  it('den Hinweis sieht nur, wer Einstellungen verwalten darf', async () => {
    t = await createTestApp({ config: { trustProxy: false } });
    const role = await t.req({ method: 'POST', url: '/api/admin/roles', cookie: t.token, payload: { name: 'Nur Seiten ansehen', permissions: ['pages.view'] } });
    expect(role.statusCode, role.body).toBe(200);
    const created = await t.req({
      method: 'POST',
      url: '/api/admin/users',
      cookie: t.token,
      payload: { name: 'Rita', email: 'rita@example.com', password: 'auch-geheim-456', roleIds: [(role.json() as { id: number }).id] },
    });
    expect(created.statusCode, created.body).toBe(200);
    const editor = await t.login('rita@example.com', 'auch-geheim-456');
    expect((await t.req({ method: 'GET', url: '/api/admin/notices', cookie: editor })).statusCode).toBe(403);
  });
});

describe('Docker', () => {
  const compose = read('docker-compose.yml');
  /** Zeilen ohne Kommentare */
  const code = (s: string) =>
    s
      .split('\n')
      .filter((l) => !/^\s*#/.test(l))
      .join('\n');

  it('veröffentlicht den Port nur auf diesem Rechner und ohne zusätzliche Rechte', () => {
    expect(code(compose)).toMatch(/-\s*"127\.0\.0\.1:4000:4000"/);
    expect(code(compose)).not.toMatch(/-\s*"4000:4000"/);
    expect(code(compose)).toMatch(/no-new-privileges:true/);
    expect(code(compose)).toMatch(/cap_drop:\s*\n\s*-\s*ALL/);
  });

  it('Programmdateien gehören im Image nicht dem Benutzer, unter dem der Server läuft – nur /data', () => {
    const dockerfile = code(read('Dockerfile'));
    const runtime = dockerfile.slice(dockerfile.lastIndexOf('\nFROM '));
    expect(runtime).toMatch(/COPY --from=build \/app \/app/);
    expect(runtime).not.toMatch(/--chown=node/);
    expect(runtime).toMatch(/chown node:node \/data/);
    expect(runtime).toMatch(/\nUSER node/);
  });

  it('.dockerignore hält dieselben Dateien draußen wie das Release-Paket', () => {
    const ignored = read('.dockerignore')
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('#'));
    for (const pattern of [
      '**/node_modules',
      'data',
      '**/data.*',
      '**/uploads',
      '**/backups',
      '**/.papierkorb',
      '**/dist',
      '.git',
      '.github',
      '.idea',
      '.vscode',
      '.claude',
      '.superpowers',
      'graphify-out',
      'coverage',
      'packages',
      '**/.DS_Store',
      '**/.mcp.json',
      'site',
      '**/.env',
      '**/.env.*',
      '**/*.sqlite*',
      '**/*.sqlite3*',
      '**/*.db',
      '**/*.db-*',
      '**/*.tgz',
      '**/*.log',
      '**/*.bak',
      '**/*.sql',
      '**/*.dump',
      '**/*.pem',
      '**/*.key',
      '**/*.p12',
      '**/elysium-export*.json',
      '**/id_rsa*',
      '**/id_dsa*',
      '**/id_ecdsa*',
      '**/id_ed25519*',
      'docs/superpowers',
    ]) {
      expect(ignored, pattern).toContain(pattern);
    }
  });

  it('der Workflow veröffentlicht ein Image nur nach bestandenen Tests', () => {
    const yml = read('.github', 'workflows', 'docker.yml');
    const lines = yml.split('\n');
    const job = (name: string) => {
      const start = lines.findIndex((l) => l === `  ${name}:`);
      if (start < 0) return '';
      let end = start + 1;
      while (end < lines.length && !/^ {2}\S/.test(lines[end]!) && !/^\S/.test(lines[end]!)) end++;
      return code(lines.slice(start, end).join('\n'));
    };
    const test = job('test');
    expect(test).toMatch(/npm ci/);
    expect(test).toMatch(/npm test/);
    expect(test).toMatch(/npm run typecheck/);
    expect(test).toMatch(/persist-credentials:\s*false/);
    // Der Test-Job braucht kein Schreibrecht für Pakete
    expect(test).toMatch(/permissions:\s*\n\s+contents:\s*read/);
    expect(test).not.toMatch(/packages:\s*write/);
    const image = job('image');
    expect(image).toMatch(/needs:\s*test/);
    expect(image).toMatch(/packages:\s*write/);
    // Schreibrecht nur im Job, der das Image veröffentlicht – nicht global
    expect(code(yml.slice(0, yml.indexOf('\njobs:')))).not.toMatch(/packages:\s*write/);
  });
});
