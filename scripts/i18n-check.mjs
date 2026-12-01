#!/usr/bin/env node
/**
 * Checks the Turkish dictionary against the dashboard source:
 *  - every string passed to t('…') (and labels that reach t() indirectly) has a translation,
 *  - every translation keeps the same {placeholders} as its English source.
 * Exits with 1 when something is missing or broken. Unused translations are reported only.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'apps', 'web', 'src');

function files(dir) {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    return statSync(full).isDirectory() ? files(full) : /\.(ts|tsx)$/.test(name) && name !== 'tr.ts' ? [full] : [];
  });
}

/** Reads a JS string literal starting right after its opening quote. */
function literal(src, start, quote) {
  let out = '';
  for (let i = start; i < src.length; i++) {
    const c = src[i];
    if (c === '\\') {
      out += src[++i];
      continue;
    }
    if (c === quote) return out;
    out += c;
  }
  throw new Error('Unterminated string literal');
}

const used = new Set();
for (const file of files(root)) {
  const src = readFileSync(file, 'utf8');
  for (const m of src.matchAll(/(?<![\w$.])t\(\s*(['"])/g)) used.add(literal(src, m.index + m[0].length, m[1]));
}
// Labels stored in data structures and translated where they are rendered.
const read = (rel) => readFileSync(path.join(root, rel), 'utf8');
for (const m of read('nav.ts').matchAll(/label: '([^']+)'/g)) used.add(m[1]);
const general = read('pages/general.tsx');
const labels = general.slice(general.indexOf('const PERMISSION_LABELS'), general.indexOf('const humanize'));
for (const m of labels.matchAll(/: '([^']+)'/g)) used.add(m[1]);
for (const m of general.matchAll(/\{ label: '([^']+)', prefix/g)) used.add(m[1]);
for (const m of read('pages/builder.tsx').matchAll(/\{ label: '([^']+)', match/g)) used.add(m[1]);
// Restore limitations come from the server (apps/server/src/modules/backups.ts).
for (const s of ['Messages, members and message history cannot be restored.', 'Recreated channels and roles get new IDs.', 'Nothing is deleted by a restore.']) used.add(s);

const tr = new Map();
for (const line of read('lib/tr.ts').split('\n')) {
  const m = /^ {2}(".*"): (".*"),$/.exec(line);
  if (m) tr.set(JSON.parse(m[1]), JSON.parse(m[2]));
}

const placeholders = (s) => (s.match(/\{[A-Za-z.]+\}/g) ?? []).sort().join(' ');
const missing = [...used].filter((s) => !tr.has(s)).sort();
const broken = [...tr].filter(([en, t]) => placeholders(en) !== placeholders(t));
const unused = [...tr.keys()].filter((s) => !used.has(s));

for (const s of missing) console.log(`missing: ${JSON.stringify(s)}`);
for (const [en, t] of broken) console.log(`placeholders differ: ${JSON.stringify(en)} → ${JSON.stringify(t)}`);
if (unused.length) console.log(`(info) ${unused.length} unused translation(s): ${unused.slice(0, 10).map((s) => JSON.stringify(s)).join(', ')}${unused.length > 10 ? ', …' : ''}`);
console.log(`${used.size} strings in use, ${tr.size} translations, ${missing.length} missing, ${broken.length} broken.`);
process.exit(missing.length || broken.length ? 1 : 0);
