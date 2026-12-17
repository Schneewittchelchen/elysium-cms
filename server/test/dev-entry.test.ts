import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

/**
 * `npm run dev` und die anderen Skripte müssen auch unter Windows starten: Die Eingabeaufforderung kennt kein
 * „NODE_ENV=development befehl“. Die Umgebung setzt deshalb ein kleiner Einstieg in Code (src/dev.ts, src/start.ts).
 */
const SERVER = path.resolve(import.meta.dirname, '..');
const ROOT = path.resolve(SERVER, '..');
let dir = '';
afterEach(() => {
  if (dir) fs.rmSync(dir, { recursive: true, force: true });
  dir = '';
});

describe('Start-Skripte', () => {
  it('kein Skript setzt Umgebungsvariablen in der Schreibweise der Unix-Shell', () => {
    for (const file of ['package.json', 'server/package.json', 'admin/package.json']) {
      const scripts = (JSON.parse(fs.readFileSync(path.join(ROOT, file), 'utf8')) as { scripts?: Record<string, string> }).scripts ?? {};
      for (const [name, command] of Object.entries(scripts)) expect(command, `${file}: ${name}`).not.toMatch(/(^|&&\s*|\s)[A-Z_][A-Z0-9_]*=\S*\s/);
    }
    const server = JSON.parse(fs.readFileSync(path.join(SERVER, 'package.json'), 'utf8')) as { scripts: Record<string, string> };
    expect(server.scripts.dev).toMatch(/src\/dev\.ts$/);
    expect(server.scripts.start).toMatch(/src\/start\.ts$/);
  });

  it('der Entwicklungs-Einstieg startet den Server im Entwicklungsmodus – auch ohne NODE_ENV', async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'elysium-dev-'));
    const env: NodeJS.ProcessEnv = { ...process.env, ELYSIUM_DATA_DIR: dir, HOST: '127.0.0.1', PORT: '4737' };
    delete env.NODE_ENV;
    const child = spawn(process.execPath, ['--import', 'tsx', 'src/dev.ts'], { cwd: SERVER, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    try {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`Kein Start nach 20 s:\n${out}`)), 20_000);
        const read = (chunk: Buffer) => {
          out += chunk.toString();
          if (/Elysium CMS (ist noch nicht installiert|läuft)/.test(out) && /\/admin\//.test(out)) {
            clearTimeout(timer);
            resolve();
          }
        };
        child.stdout.on('data', read);
        child.stderr.on('data', read);
        child.on('exit', (code) => {
          clearTimeout(timer);
          reject(new Error(`Server beendet (${code}):\n${out}`));
        });
      });
    } finally {
      child.kill();
    }
    // Im Entwicklungsmodus zeigt der Server auf den Entwicklungs-Server des Backends, nicht auf sich selbst
    expect(out).toContain('http://localhost:5173/admin/');
  }, 30_000);
});
