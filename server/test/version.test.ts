import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from './helpers';
import { ROOT_DIR } from '../src/config';
import { APP_VERSION, compareVersions, isPrerelease, parseTag } from '../src/lib/version';

/** Version aus der Root-package.json und SemVer-Vergleich für den Update-Assistenten. */
let t: TestApp;
afterEach(async () => {
  await t?.close();
});

describe('Version', () => {
  it('vergleicht nach SemVer 2.0 (Pre-Release, numerische Teile)', () => {
    expect(compareVersions('0.5.0-beta', '0.5.0')).toBe(-1);
    expect(compareVersions('0.6.0-beta', '0.5.0')).toBe(1);
    expect(compareVersions('0.6.0-beta.2', '0.6.0-beta.10')).toBe(-1);
    expect(compareVersions('1.0.0', '1.0.0')).toBe(0);
  });

  it('erkennt Pre-Releases', () => {
    expect(isPrerelease('0.6.0-beta')).toBe(true);
    expect(isPrerelease('1.0.0')).toBe(false);
  });

  it('liest die Version aus einem Tag', () => {
    expect(parseTag('v0.6.0-beta')).toBe('0.6.0-beta');
    expect(parseTag('latest')).toBeNull();
  });

  it('APP_VERSION stammt aus der Root-package.json', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf8')) as { version: string };
    expect(APP_VERSION).toBe(pkg.version);
  });

  it('GET /api/meta liefert APP_VERSION', async () => {
    t = await createTestApp();
    const res = await t.req({ method: 'GET', url: '/api/meta' });
    expect((res.json() as { version: string }).version).toBe(APP_VERSION);
  });
});
