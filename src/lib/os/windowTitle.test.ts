import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { syncWindowTitle } from './windowTitle';

const setTitle = vi.hoisted(() => vi.fn(async (_title: string) => {}));
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => ({ setTitle }) }));

// Git may check files out with CRLF line endings, as on Windows CI.
const read = (file: string) => readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
const permissions = (file: string): unknown[] =>
  JSON.parse(read(join(__dirname, '../../../src-tauri/capabilities', file))).permissions;

beforeEach(() => vi.clearAllMocks());

describe('syncWindowTitle', () => {
  it('sets the window title it is given', () => {
    syncWindowTitle('notes.md — Lintel');
    expect(setTitle).toHaveBeenCalledWith('notes.md — Lintel');
  });

  it('logs a failure instead of throwing', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const failure = new Error('denied');
    setTitle.mockRejectedValueOnce(failure);

    expect(() => syncWindowTitle('Lintel')).not.toThrow();
    await vi.waitFor(() => expect(error).toHaveBeenCalledWith(expect.anything(), failure));
    error.mockRestore();
  });
});

describe('set-title permission', () => {
  it('is granted to document windows', () => {
    expect(permissions('default.json')).toContain('core:window:allow-set-title');
  });

  it('is not granted to the Settings window, whose title stays Settings', () => {
    expect(permissions('settings.json')).not.toContain('core:window:allow-set-title');
  });
});
