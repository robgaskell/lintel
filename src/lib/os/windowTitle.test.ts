import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { syncWindowTitle } from './windowTitle';

const setTitle = vi.hoisted(() => vi.fn(async (_title: string) => {}));
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => ({ setTitle }) }));

// Git may check files out with CRLF line endings, as on Windows CI.
const read = (file: string) => readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
const capabilities = join(__dirname, '../../../src-tauri/capabilities');

// A permission is a plain identifier or an object with one, like opener:allow-open-path.
function permissionIds(file: string): string[] {
  const { permissions } = JSON.parse(read(join(capabilities, file)));
  if (!Array.isArray(permissions)) throw new Error(`${file} has no permissions list`);
  return permissions.map((p: string | { identifier: string }) => (typeof p === 'string' ? p : p.identifier));
}

beforeEach(() => {
  // Each window starts titled Lintel; put back the title the last test left behind.
  syncWindowTitle('Lintel');
  vi.clearAllMocks();
});

describe('syncWindowTitle', () => {
  it('sets the window title it is given', () => {
    syncWindowTitle('notes.md — Lintel');
    expect(setTitle).toHaveBeenCalledWith('notes.md — Lintel');
  });

  it('assumes a new window is already titled Lintel', async () => {
    vi.resetModules();
    const fresh = await import('./windowTitle');
    fresh.syncWindowTitle('Lintel');
    expect(setTitle).not.toHaveBeenCalled();

    fresh.syncWindowTitle('a.md — Lintel');
    expect(setTitle).toHaveBeenCalledWith('a.md — Lintel');
  });

  it('skips a title it has already set, starting from Lintel', () => {
    syncWindowTitle('Lintel');
    expect(setTitle).not.toHaveBeenCalled();

    syncWindowTitle('notes.md — Lintel');
    syncWindowTitle('notes.md — Lintel');
    expect(setTitle).toHaveBeenCalledTimes(1);

    syncWindowTitle('Lintel');
    expect(setTitle).toHaveBeenLastCalledWith('Lintel');
    expect(setTitle).toHaveBeenCalledTimes(2);
  });

  it('logs a failure instead of throwing', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const failure = new Error('denied');
    setTitle.mockRejectedValueOnce(failure);

    expect(() => syncWindowTitle('notes.md — Lintel')).not.toThrow();
    await vi.waitFor(() => expect(error).toHaveBeenCalledWith(expect.anything(), failure));
    error.mockRestore();
  });

  it('tries a title again after setting it failed (Ruling 185)', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    setTitle.mockRejectedValueOnce(new Error('denied'));
    syncWindowTitle('notes.md — Lintel');
    await vi.waitFor(() => expect(error).toHaveBeenCalled());
    error.mockRestore();

    syncWindowTitle('notes.md — Lintel');

    expect(setTitle).toHaveBeenCalledTimes(2);
  });

  it('guard: a quick switch back to the first title is not skipped while the second is being set', () => {
    syncWindowTitle('a.md — Lintel');
    syncWindowTitle('Lintel');

    expect(setTitle).toHaveBeenLastCalledWith('Lintel');
  });
});

describe('set-title permission', () => {
  it('is granted to document windows and the Settings window, and in no other capability file', () => {
    const files = readdirSync(capabilities).filter((f) => f.endsWith('.json'));
    expect(files).toContain('default.json');
    expect(files).toContain('settings.json');
    // The Settings window keeps its own title in the UI language (Ruling 59).
    expect(files.filter((f) => permissionIds(f).includes('core:window:allow-set-title')).sort()).toEqual([
      'default.json',
      'settings.json',
    ]);
  });
});
