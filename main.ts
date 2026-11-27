// Token Radar (make.fun token-radar-01). Node 22, standard library only.
//
// Reads the sealed snapshot (/input/snapshot.json, or --input <file|dir>), fits the peer-multiple model
// in lib/model.ts, prices every eligible pre-token protocol, writes a farm plan for each (lib/farm.ts),
// and writes:
//   /output/board.json   the ranked board the gate reads
//   /output/data.js      the same board plus the model's calibration, for the dashboard
//   /output/dashboard/   the static page (copied from this repository)
//   /output/screenshots/ the three screenshots (copied)
//   /output/dossier.json written last with the vendored make.fun library
// Every output is a pure function of the snapshot: two runs write the same bytes.
//
// Locally: mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input ../kit-download/token-radar-01-kit/input/snapshot.json

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildRadar } from './lib/radar.ts';
import { parseSnapshot } from './lib/model.ts';
import { buildDossier } from './vendor/makefun-board.ts';

const here = fileURLToPath(new URL('.', import.meta.url));

function arg(name: string, fallback: string): string {
  const at = process.argv.indexOf(`--${name}`);
  if (at >= 0 && at + 1 < process.argv.length) return process.argv[at + 1]!;
  const eq = process.argv.find((a) => a.startsWith(`--${name}=`));
  return eq === undefined ? fallback : eq.slice(name.length + 3);
}

function fail(msg: string): never {
  process.stderr.write(`token radar: ${msg}\n`);
  process.exit(1);
}

const inputArg = arg('input', '/input');
const inputFile = inputArg.endsWith('.json') ? inputArg : join(inputArg, 'snapshot.json');
if (!existsSync(inputFile)) fail(`no snapshot at ${inputFile}`);
const out = arg('output', process.env.MAKEFUN_OUTPUT_DIR ?? '/output');

const snapshot = parseSnapshot(readFileSync(inputFile, 'utf8'));
const { board, data, problems } = buildRadar(snapshot);
if (problems.length > 0) fail(`the board would fail the gate:\n  ${problems.join('\n  ')}`);

mkdirSync(out, { recursive: true });
writeFileSync(join(out, 'board.json'), `${JSON.stringify({ model: data.model_version, as_of: snapshot.as_of, rows: board })}\n`);
writeFileSync(join(out, 'data.js'), `window.RADAR = ${JSON.stringify(data)};\n`);

function copyTree(from: string, to: string): string[] {
  if (!existsSync(from)) return [];
  mkdirSync(to, { recursive: true });
  const copied: string[] = [];
  for (const name of readdirSync(from).sort()) {
    if (name.startsWith('.')) continue;
    const path = join(from, name);
    if (statSync(path).isDirectory()) {
      copied.push(...copyTree(path, join(to, name)).map((n) => `${name}/${n}`));
    } else if (statSync(path).isFile()) {
      copyFileSync(path, join(to, name));
      copied.push(name);
    }
  }
  return copied;
}

const pageFiles = copyTree(join(here, 'dashboard'), join(out, 'dashboard'));
const shots = copyTree(join(here, 'screenshots'), join(out, 'screenshots'));
if (shots.length < 3 || shots.length > 4) fail(`screenshots/ holds ${shots.length} images; hand in 3 or 4`);

writeFileSync(
  join(out, 'dossier.json'),
  buildDossier(out, { text_max_bytes: 65_536, screenshots: { max: 4, max_bytes: 524_288 }, dashboard: { max_files: 400, max_bytes: 4_194_304 } }),
);

process.stdout.write(
  `token radar ${data.model_version}: ${snapshot.protocols.length} protocols, ${data.counts.priced_peers} priced peers, ` +
    `${board.length} ranked (${data.counts.watchlist} watchlist + ${data.counts.early} early), ${data.counts.set_aside} set aside\n` +
    `token radar: wrote board.json, data.js, dashboard/ (${pageFiles.length} files), screenshots/ (${shots.length}), dossier.json to ${out}\n`,
);
