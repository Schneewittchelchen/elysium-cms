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
    expect(scripts.dev).toMatch(/^NODE_ENV=development /);
    expect(scripts.start).toMatch(/^NODE_ENV=production /);
  });
});
