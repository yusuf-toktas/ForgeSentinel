// Production bundle: one ESM file with workspace code (@forge/shared) inlined and npm
// dependencies kept external (installed in the image with `npm ci --omit=dev`).
import { build } from 'esbuild';
import { readFileSync } from 'node:fs';

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));
const external = Object.keys(pkg.dependencies).filter((name) => !name.startsWith('@forge/'));

await build({
  entryPoints: ['src/index.ts'],
  outfile: 'dist/index.js',
  bundle: true,
  platform: 'node',
  target: 'node24',
  format: 'esm',
  sourcemap: true,
  external,
  legalComments: 'linked',
  logLevel: 'info',
});
