// Hard-call scoreboard runner.
//   node --env-file=<path to the private env file> scripts/scoreboard/run.mjs     (records missing Decisions answers, then scores)
//   node scripts/scoreboard/run.mjs --offline                                    (scores from the cached answers only: free, no key)
// It never reads the env file itself: Node loads it. Nothing here prints or writes the key.
import { build } from 'esbuild';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'naadi-scoreboard-'));
const outfile = path.join(tmp, 'main.mjs');
try {
  await build({
    entryPoints: [path.join(here, 'main.ts')],
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    outfile,
    external: ['bufferutil', 'utf-8-validate'],
    banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
    logLevel: 'error',
  });
  // import.meta.dirname must point at this folder, not the temp bundle.
  const src = fs.readFileSync(outfile, 'utf8').replaceAll('import.meta.dirname', JSON.stringify(here));
  fs.writeFileSync(outfile, src);
  await import(pathToFileURL(outfile).href);
} finally {
  // main() sets process.exit(1) on failure; the temp bundle is removed once the process is done with it.
  process.on('exit', () => fs.rmSync(tmp, { recursive: true, force: true }));
}
