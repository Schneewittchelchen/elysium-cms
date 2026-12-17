import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { changedCoreFiles, extractArchive, type Manifest, readManifest, readPublicKey, sha256File, UpdateError, verifyArchive, verifyManifestSignature, verifyTree } from '../src/core/update-files';

/** Update-Dateien: Prüfsummen, sicheres Entpacken, geänderte Kerndateien. */
const sha256 = (data: string | Buffer) => crypto.createHash('sha256').update(data).digest('hex');

const temps: string[] = [];
const tmp = (prefix = 'elysium-update-') => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  temps.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const write = (file: string, content: string) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
};

/** Ein Tar-Eintrag von Hand (ustar), damit sich auch Einträge bauen lassen, die `tar` selbst nicht erzeugt. */
function tarEntry(name: string, content = '', type = '0', link = '') {
  const header = Buffer.alloc(512);
  const field = (value: string, offset: number, length: number) => header.write(value, offset, length, 'utf8');
  const octal = (value: number, offset: number, length: number) => field(`${value.toString(8).padStart(length - 1, '0')}\0`, offset, length);
  const body = Buffer.from(content);
  field(name, 0, 100);
  octal(type === '5' ? 0o755 : 0o644, 100, 8);
  octal(0, 108, 8);
  octal(0, 116, 8);
  octal(body.length, 124, 12);
  octal(Math.floor(Date.now() / 1000), 136, 12);
  field('        ', 148, 8);
  field(type, 156, 1);
  field(link, 157, 100);
  field('ustar\0', 257, 6);
  field('00', 263, 2);
  let sum = 0;
  for (const byte of header) sum += byte;
  field(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 8);
  const padding = Buffer.alloc((512 - (body.length % 512)) % 512);
  return Buffer.concat([header, body, padding]);
}
const handmadeTarball = (dir: string, entries: Buffer[]) => {
  const file = path.join(dir, 'paket.tar.gz');
  fs.writeFileSync(file, zlib.gzipSync(Buffer.concat([...entries, Buffer.alloc(1024)])));
  return file;
};

describe('Update-Dateien', () => {
  it('readManifest liest ein gültiges Manifest und liefert sonst null', () => {
    const dir = tmp();
    const manifest: Manifest = { version: '1.0.0', createdAt: '2026-12-04T10:00:00.000Z', files: { 'a.txt': sha256('a') } };
    write(path.join(dir, 'manifest.json'), JSON.stringify(manifest));
    write(path.join(dir, 'kaputt.json'), '{ nein');
    write(path.join(dir, 'falsch.json'), JSON.stringify({ version: 1, files: [] }));
    expect(readManifest(path.join(dir, 'manifest.json'))).toEqual(manifest);
    expect(readManifest(path.join(dir, 'kaputt.json'))).toBeNull();
    expect(readManifest(path.join(dir, 'falsch.json'))).toBeNull();
    expect(readManifest(path.join(dir, 'fehlt.json'))).toBeNull();
  });

  it('readManifest liest auch die Prüfsumme des Archivs (archive) – eine unlesbare zählt als fehlend', () => {
    const dir = tmp();
    const base = { version: '1.0.0', createdAt: '2026-12-04T10:00:00.000Z', files: { 'a.txt': sha256('a') } };
    write(path.join(dir, 'mit.json'), JSON.stringify({ ...base, archive: { name: 'elysium-cms-1.0.0.tar.gz', sha256: sha256('x') } }));
    write(path.join(dir, 'kaputt.json'), JSON.stringify({ ...base, archive: { name: 'x', sha256: 'nein' } }));
    expect(readManifest(path.join(dir, 'mit.json'))?.archive).toEqual({ name: 'elysium-cms-1.0.0.tar.gz', sha256: sha256('x') });
    expect(readManifest(path.join(dir, 'kaputt.json'))?.archive).toBeUndefined();
  });

  describe('Signatur des Manifests (Ed25519)', () => {
    // Wegwerf-Schlüssel nur für diesen Test
    const pair = () => {
      const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
      return { pub: publicKey.export({ type: 'spki', format: 'pem' }).toString(), priv: privateKey };
    };
    const sign = (data: Buffer, key: crypto.KeyObject) => `${crypto.sign(null, data, key).toString('base64')}\n`;
    const manifest = Buffer.from(JSON.stringify({ version: '1.0.0', createdAt: 'x', files: {} }));

    it('passende Signatur wird angenommen', () => {
      const { pub, priv } = pair();
      expect(() => verifyManifestSignature(manifest, sign(manifest, priv), pub)).not.toThrow();
    });

    it('verändertes Manifest, fremder Schlüssel, Unsinn oder kein Schlüssel → abgelehnt (signature)', () => {
      const { pub, priv } = pair();
      const other = pair();
      const tampered = Buffer.from(manifest.toString().replace('1.0.0', '6.6.6'));
      const rsa = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey.export({ type: 'spki', format: 'pem' }).toString();
      const cases: [Buffer, string, string | null][] = [
        [tampered, sign(manifest, priv), pub],
        [manifest, sign(manifest, other.priv), pub],
        [manifest, 'kein base64 ###', pub],
        [manifest, '', pub],
        [manifest, sign(manifest, priv), null],
        [manifest, sign(manifest, priv), 'kein Schlüssel'],
        [manifest, sign(manifest, priv), rsa],
      ];
      for (const [data, sig, key] of cases) {
        let error: unknown;
        try {
          verifyManifestSignature(data, sig, key);
        } catch (err) {
          error = err;
        }
        expect(error).toBeInstanceOf(UpdateError);
        expect((error as UpdateError).code).toBe('signature');
      }
    });

    it('readPublicKey: fehlende Datei → null', () => {
      const dir = tmp();
      const { pub } = pair();
      write(path.join(dir, 'key.pub'), pub);
      expect(readPublicKey(path.join(dir, 'key.pub'))).toBe(pub);
      expect(readPublicKey(path.join(dir, 'fehlt.pub'))).toBeNull();
    });
  });

  it('changedCoreFiles meldet geänderte Dateien, nicht den Projektnamen in der package.json und nie die Lock-Datei', async () => {
    const project = tmp();
    const releasePkg = `${JSON.stringify({ name: 'elysium-cms', version: '1.0.0', private: true, scripts: { start: 'x' } }, null, 2)}\n`;
    const manifest: Manifest = {
      version: '1.0.0',
      createdAt: '2026-12-04T10:00:00.000Z',
      files: {
        'package.json': sha256(releasePkg),
        'package-lock.json': sha256('{"lockfileVersion":3}\n'),
        'server/src/index.ts': sha256('export {};\n'),
        'server/src/app.ts': sha256('export const app = 1;\n'),
      },
    };
    write(path.join(project, 'package.json'), `${JSON.stringify({ name: 'meine-website', version: '1.0.0', private: true, scripts: { start: 'x' } }, null, 2)}\n`);
    write(path.join(project, 'package-lock.json'), '{"lockfileVersion":3,"geändert":true}\n');
    write(path.join(project, 'server/src/index.ts'), 'export {};\nconsole.log("eigene Änderung");\n');
    write(path.join(project, 'server/src/app.ts'), 'export const app = 1;\n');

    expect(await changedCoreFiles(project, manifest)).toEqual(['server/src/index.ts']);
    expect(await changedCoreFiles(project, null)).toEqual([]);

    // Eine echte Änderung an der package.json zählt
    write(path.join(project, 'package.json'), `${JSON.stringify({ name: 'meine-website', version: '1.0.0', private: true, scripts: { start: 'y' } }, null, 2)}\n`);
    expect(await changedCoreFiles(project, manifest)).toEqual(['package.json', 'server/src/index.ts']);
  });

  it.skipIf(process.getuid?.() === 0)('changedCoreFiles überspringt Dateien, die sich nicht lesen lassen', async () => {
    const project = tmp();
    write(path.join(project, 'a.txt'), 'original');
    write(path.join(project, 'b.txt'), 'geändert');
    write(path.join(project, 'sub', 'c.txt'), 'original');
    const manifest: Manifest = { version: '1.0.0', createdAt: '2026-12-04T10:00:00.000Z', files: { 'a.txt': sha256('original'), 'b.txt': sha256('original'), 'sub/c.txt': sha256('original') } };
    fs.chmodSync(path.join(project, 'a.txt'), 0o000);
    fs.chmodSync(path.join(project, 'sub'), 0o000);
    try {
      expect(await changedCoreFiles(project, manifest)).toEqual(['b.txt']);
    } finally {
      fs.chmodSync(path.join(project, 'sub'), 0o755);
      fs.chmodSync(path.join(project, 'a.txt'), 0o644);
    }
  });

  it('verifyArchive prüft die Zeile aus der .sha256-Datei', async () => {
    const dir = tmp();
    const file = path.join(dir, 'elysium-cms-1.0.0.tar.gz');
    fs.writeFileSync(file, 'inhalt');
    expect(await sha256File(file)).toBe(sha256('inhalt'));
    await expect(verifyArchive(file, `${sha256('inhalt')}  elysium-cms-1.0.0.tar.gz\n`)).resolves.toBeUndefined();
    for (const line of [`${sha256('anderer inhalt')}  elysium-cms-1.0.0.tar.gz`, '', 'keine Prüfsumme']) {
      const error = await verifyArchive(file, line).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(UpdateError);
      expect((error as UpdateError).code).toBe('checksum');
    }
  });

  it('extractArchive entpackt ein mit tar erzeugtes Archiv und liefert den Wurzelordner', async () => {
    const src = tmp();
    write(path.join(src, 'elysium-cms-1.0.0', 'package.json'), '{}\n');
    write(path.join(src, 'elysium-cms-1.0.0', 'server', 'src', 'index.ts'), 'export {};\n');
    const out = tmp();
    const tarball = path.join(out, 'elysium-cms-1.0.0.tar.gz');
    execFileSync('tar', ['-czf', tarball, '-C', src, 'elysium-cms-1.0.0'], { env: { ...process.env, COPYFILE_DISABLE: '1' } });
    const into = tmp();
    const root = await extractArchive(tarball, into);
    expect(root).toBe(path.join(into, 'elysium-cms-1.0.0'));
    expect(fs.readFileSync(path.join(root, 'server', 'src', 'index.ts'), 'utf8')).toBe('export {};\n');
  });

  it('extractArchive lehnt Einträge außerhalb des Zielordners ab und legt nichts an', async () => {
    const work = tmp();
    const cases: Buffer[][] = [
      [tarEntry('elysium-cms-1.0.0/', '', '5'), tarEntry('../evil', 'böse')],
      [tarEntry('elysium-cms-1.0.0/', '', '5'), tarEntry('elysium-cms-1.0.0/../../evil', 'böse')],
      [tarEntry('elysium-cms-1.0.0/', '', '5'), tarEntry(path.join(work, 'evil'), 'böse')],
      [tarEntry('elysium-cms-1.0.0/', '', '5'), tarEntry('elysium-cms-1.0.0\\..\\..\\evil', 'böse')],
      [tarEntry('elysium-cms-1.0.0/', '', '5'), tarEntry('C:/evil', 'böse')],
      // Verweise könnten aus dem Zielordner hinauszeigen
      [tarEntry('elysium-cms-1.0.0/', '', '5'), tarEntry('elysium-cms-1.0.0/evil', '', '2', '../../evil')],
      [tarEntry('elysium-cms-1.0.0/', '', '5'), tarEntry('elysium-cms-1.0.0/evil', '', '1', '../evil')],
      // mehr als ein Wurzelordner
      [tarEntry('elysium-cms-1.0.0/a.txt', 'a'), tarEntry('anderer/evil', 'böse')],
      // leer
      [],
    ];
    for (const [i, entries] of cases.entries()) {
      const dir = path.join(work, `fall-${i}`);
      const into = path.join(dir, 'ziel');
      fs.mkdirSync(into, { recursive: true });
      const tarball = handmadeTarball(dir, entries);
      const error = await extractArchive(tarball, into).catch((e: unknown) => e);
      expect(error, `Fall ${i}`).toBeInstanceOf(UpdateError);
      expect((error as UpdateError).code, `Fall ${i}`).toBe('checksum');
      expect(fs.readdirSync(into), `Fall ${i}`).toEqual([]);
      expect(fs.readdirSync(dir).sort(), `Fall ${i}`).toEqual(['paket.tar.gz', 'ziel']);
    }
    expect(fs.existsSync(path.join(work, 'evil'))).toBe(false);
  });

  it('verifyTree prüft jede Datei des Manifests', async () => {
    const dir = tmp();
    write(path.join(dir, 'package.json'), '{}\n');
    write(path.join(dir, 'server', 'src', 'index.ts'), 'export {};\n');
    const manifest: Manifest = {
      version: '1.0.0',
      createdAt: '2026-12-04T10:00:00.000Z',
      files: { 'package.json': sha256('{}\n'), 'server/src/index.ts': sha256('export {};\n') },
    };
    await expect(verifyTree(dir, manifest)).resolves.toBeUndefined();

    write(path.join(dir, 'server', 'src', 'index.ts'), 'export const x = 1;\n');
    await expect(verifyTree(dir, manifest)).rejects.toMatchObject({ code: 'checksum', detail: 'server/src/index.ts' });

    fs.rmSync(path.join(dir, 'server', 'src', 'index.ts'));
    await expect(verifyTree(dir, manifest)).rejects.toMatchObject({ code: 'checksum', detail: 'server/src/index.ts' });

    // Pfade aus dem Manifest dürfen nicht aus dem Ordner hinausführen
    await expect(verifyTree(dir, { ...manifest, files: { '../package.json': sha256('{}\n') } })).rejects.toMatchObject({ code: 'checksum' });
  });
});
