import { afterEach, describe, expect, it, vi } from 'vitest';

/** Abmelden im Backend: Was die abgemeldete Person kopiert hat, sieht die nächste an diesem Browser nicht */

/** Speicher wie localStorage (im Test ohne Browser) */
function memoryStore() {
  const data = new Map<string, string>();
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, String(v)),
    removeItem: (k: string) => void data.delete(k),
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe('Abmelden (Oberfläche)', () => {
  it('leert die Zwischenablage für Elemente, auch im Speicher des Browsers', async () => {
    const store = memoryStore();
    vi.stubGlobal('localStorage', store);
    const { clipboard, copyElements, forgetClipboard } = await import('../../admin/src/lib/clipboard');
    copyElements([{ id: 7, type: 'hero', label: 'Hero · Vertrauliche Ankündigung', pageId: 3 }]);
    expect(store.getItem('elysium:clipboard')).toContain('Vertrauliche Ankündigung');
    forgetClipboard();
    expect(clipboard.items).toEqual([]);
    expect(store.getItem('elysium:clipboard')).toBeNull();
  });

  it('klappt auch ohne Speicher im Browser (privater Modus)', async () => {
    vi.stubGlobal('localStorage', {
      getItem: () => null,
      setItem: () => {
        throw new Error('voll');
      },
      removeItem: () => {
        throw new Error('gesperrt');
      },
    });
    const { clipboard, copyElements, forgetClipboard } = await import('../../admin/src/lib/clipboard');
    copyElements([{ id: 1, type: 'text', label: 'Text', pageId: 1 }]);
    expect(() => forgetClipboard()).not.toThrow();
    expect(clipboard.items).toEqual([]);
  });
});
