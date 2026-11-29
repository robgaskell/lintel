import { describe, expect, it } from 'vitest';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { TAURI_UTILS_VERSION, unknownWindowOptions, WINDOW_CONFIG_KEYS } from './tauriWindowConfig';

// Git may check files out with CRLF line endings, as on Windows CI.
const read = (file: string) => readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
const lock = read(join(__dirname, '../../src-tauri/Cargo.lock'));

// The tauri-utils source cargo has unpacked, if this machine has built the app.
function configSource(): string | null {
  const registry = join(process.env.CARGO_HOME ?? join(homedir(), '.cargo'), 'registry', 'src');
  if (!existsSync(registry)) return null;
  for (const index of readdirSync(registry)) {
    const file = join(registry, index, `tauri-utils-${TAURI_UTILS_VERSION}`, 'src', 'config.rs');
    if (existsSync(file)) return read(file);
  }
  return null;
}

const camel = (snake: string) => snake.replace(/_(\w)/g, (_, c: string) => c.toUpperCase());

describe('the window option keys Tauri accepts (Ruling 59)', () => {
  it('come from the tauri-utils in Cargo.lock', () => {
    expect(lock).toContain(`name = "tauri-utils"\nversion = "${TAURI_UTILS_VERSION}"`);
  });

  const source = configSource();
  it.skipIf(source === null)("match WindowConfig's fields, which refuse any other key", () => {
    const lines = source!.split('\n');
    const start = lines.findIndex((line) => line.startsWith('pub struct WindowConfig'));
    expect(lines[start - 1]).toBe('#[serde(rename_all = "camelCase", deny_unknown_fields)]');
    const end = lines.findIndex((line, i) => i > start && line.startsWith('}'));
    const fields = lines
      .slice(start + 1, end)
      .map((line) => /^\s*pub (\w+):/.exec(line)?.[1])
      .filter((name): name is string => name !== undefined);
    expect(WINDOW_CONFIG_KEYS).toEqual(fields.map(camel));
  });

  it('names the keys outside them', () => {
    expect(unknownWindowOptions({ url: '/', backgroundColor: '#fff', physical: true })).toEqual(['physical']);
  });
});
