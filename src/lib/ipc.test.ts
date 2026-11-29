import { beforeEach, describe, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  claimPath,
  FILE_CHANGED,
  FILE_REMOVED,
  popupMenu,
  WATCH_FAILED,
  windowAt,
  writeTextFile,
} from './ipc';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => null) }));

beforeEach(() => vi.clearAllMocks());

describe('claimPath', () => {
  it('lets Rust reveal the doc in its owner by default', async () => {
    await claimPath('/notes/a.md');
    expect(invoke).toHaveBeenCalledWith('claim_path', { path: '/notes/a.md' });
  });

  it('asks Rust not to reveal it when told so (Ruling 322)', async () => {
    await claimPath('/notes/a.md', { reveal: false });
    expect(invoke).toHaveBeenCalledWith('claim_path', { path: '/notes/a.md', reveal: false });
  });
});

describe('windowAt', () => {
  it('asks Rust for the window under the point', async () => {
    await windowAt(1500.5, 300);
    expect(invoke).toHaveBeenCalledWith('window_at', { x: 1500.5, y: 300 });
  });
});

describe('popupMenu', () => {
  it('asks Rust to show the menu at a point in CSS pixels', async () => {
    await popupMenu(7, { x: 30.5, y: 40 });
    expect(invoke).toHaveBeenCalledWith('popup_menu', { rid: 7, x: 30.5, y: 40 });
  });

  it('sends no point when the menu opens at the mouse', async () => {
    await popupMenu(7);
    expect(invoke).toHaveBeenCalledWith('popup_menu', { rid: 7, x: null, y: null });
  });

  it('resolves only once Rust answers, after the menu has closed', async () => {
    let close: (value: unknown) => void = () => {};
    vi.mocked(invoke).mockImplementationOnce(() => new Promise((resolve) => (close = resolve)));
    let closed = false;
    const shown = popupMenu(7).then(() => (closed = true));

    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(closed).toBe(false);
    close(null);
    await shown;
    expect(closed).toBe(true);
  });

  // Tauri's Menu.popup holds a lock that hangs Windows when a menu call lands meanwhile.
  it('is the only way the app opens a menu (v0.2 Ruling 56)', () => {
    const sources = (readdirSync('src', { recursive: true }) as string[])
      .filter((file) => /\.(ts|js|svelte)$/.test(file) && !/\.test\.ts$/.test(file))
      .filter((file) => !file.split(/[\\/]/).includes('test'));
    expect(sources).toContain(join('lib', 'ipc.ts'));
    // Menu.popup by name or by index, or its command invoked directly.
    const calls = ['.popup(', "['popup']", '["popup"]', 'plugin:menu|popup'];
    const callers = sources.filter((file) => {
      const text = readFileSync(join('src', file), 'utf8');
      return calls.some((call) => text.includes(call));
    });
    expect(callers).toEqual([]);
  });
});

describe('writeTextFile', () => {
  // Ruling 357: Rust compares the disk with this hash before it writes.
  it('hands the expected hash to Rust as expectedHash', async () => {
    await writeTextFile('/notes/a.md', 'mine\n', 'h0');
    expect(invoke).toHaveBeenCalledWith('write_text_file', {
      path: '/notes/a.md',
      text: 'mine\n',
      expectedHash: 'h0',
    });
  });

  it('sends null when there is nothing to compare', async () => {
    await writeTextFile('/notes/a.md', 'mine\n');
    expect(invoke).toHaveBeenCalledWith('write_text_file', {
      path: '/notes/a.md',
      text: 'mine\n',
      expectedHash: null,
    });
  });
});

// Ruling 359: a renamed event on either side would leave the window deaf to it.
describe('event names', () => {
  it('match the names Rust sends from watch.rs', () => {
    const rust = readFileSync('src-tauri/src/watch.rs', 'utf8');
    for (const [name, value] of Object.entries({ FILE_CHANGED, FILE_REMOVED, WATCH_FAILED })) {
      expect(rust).toContain(`pub const ${name}: &str = "${value}";`);
    }
  });
});
