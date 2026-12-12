import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const examplePath = path.join(repoRoot, '.env.example');

/** Env names `loadConfig` reads via its `env` parameter. */
function loadConfigEnvNames(): string[] {
  const names = new Set<string>();
  const env = new Proxy({} as NodeJS.ProcessEnv, {
    get(_target, prop) {
      if (typeof prop === 'string') names.add(prop);
      return undefined;
    },
    has(_target, prop) {
      if (typeof prop === 'string') names.add(prop);
      return false;
    },
  });
  loadConfig(env);
  return [...names].sort();
}

function parseEnvExample(text: string): { names: string[]; valued: string[] } {
  const names: string[] = [];
  const valued: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    expect(eq, `expected NAME= on line ${JSON.stringify(line)}`).toBeGreaterThan(0);
    const name = trimmed.slice(0, eq);
    const value = trimmed.slice(eq + 1);
    expect(name).toMatch(/^[A-Z][A-Z0-9_]*$/);
    names.push(name);
    if (value !== '') valued.push(trimmed);
  }
  return { names, valued };
}

describe('.env.example', () => {
  it('lists every loadConfig env name and never puts a value after the equals sign', () => {
    const text = readFileSync(examplePath, 'utf8');
    const { names, valued } = parseEnvExample(text);
    expect(valued, `values after equals are forbidden: ${valued.join(', ')}`).toEqual([]);

    const listed = new Set(names);
    const required = loadConfigEnvNames();
    const missing = required.filter((n) => !listed.has(n));
    expect(missing, `loadConfig reads these but .env.example omits them: ${missing.join(', ')}`).toEqual([]);
  });
});
