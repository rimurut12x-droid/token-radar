// Local stand-in for the sealed scorer: the seven gate rows from RULES.txt, run against an output dir.
// Usage: node tools/check.ts <out-dir> <snapshot.json>
// Exits 1 if any row fails. Not shipped to /output; it only checks what main.ts wrote.

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { buildDossier } from '../vendor/makefun-board.ts';

const [outDir, snapPath] = process.argv.slice(2);
if (!outDir || !snapPath) { console.error('usage: node tools/check.ts <out-dir> <snapshot.json>'); process.exit(2); }
const snap = JSON.parse(readFileSync(snapPath, 'utf8'));
const NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;
const results: [string, boolean, string][] = [];
const row = (name: string, ok: boolean, detail: string) => results.push([name, ok, detail]);

function walk(dir: string): string[] {
  return readdirSync(dir).sort().flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

// 1. dashboard_files
{
  const dir = join(outDir, 'dashboard');
  const files = walk(dir);
  const rel = files.map((f) => relative(dir, f));
  const bytes = files.reduce((s, f) => s + statSync(f).size, 0);
  let bad = '';
  if (!rel.includes('index.html')) bad = 'no index.html';
  else if (!rel.some((f) => f.endsWith('.css'))) bad = 'no .css';
  else if (!rel.some((f) => f.endsWith('.js'))) bad = 'no .js';
  else if (files.length > 400 || bytes > 4 * 1024 * 1024) bad = `${files.length} files, ${bytes} bytes`;
  for (const f of rel) {
    if (bad) break;
    if (!f.split('/').every((part) => NAME.test(part))) { bad = `${f}: bad name`; break; }
    const text = readFileSync(join(dir, f), 'utf8');
    const net = /https?:\/\//i;
    if (f.endsWith('.css') && net.test(text)) bad = `${f}: URL in CSS`;
    if (f.endsWith('.html')) {
      for (const m of text.matchAll(/<[a-z][^>]*>/gi)) if (net.test(m[0])) bad = `${f}: URL in an attribute`;
      for (const m of text.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gi)) if (net.test(m[1]!)) bad = `${f}: URL in <style>`;
    }
    if (f.endsWith('.js') || f.endsWith('.html')) {
      const imp = /(?:\bimport\s*(?:[^'"]*from\s*)?|\bexport\s[^'"]*from\s*|\brequire\s*\(\s*|\bimport\s*\(\s*)['"`]https?:/i;
      if (imp.test(text)) bad = `${f}: network import`;
    }
  }
  const src = rel.filter((f) => /\.(html|css|js|json|mjs|svg|md|txt)$/.test(f)).reduce((s, f) => s + statSync(join(dir, f)).size, 0);
  row('dashboard_files', !bad, bad || `${files.length} files, ${bytes} bytes (source ${src} of 65536 for the dossier text)`);
}

// 2-5. board_file, sorted_by_value, coverage, farm_steps
{
  const raw = readFileSync(join(outDir, 'board.json'));
  const doc = JSON.parse(raw.toString('utf8'));
  const rows: any[] = Array.isArray(doc) ? doc : doc.rows;
  const known = new Set(snap.protocols.map((p: any) => p.slug));
  const invented = rows.filter((r) => !known.has(r.slug)).map((r) => r.slug);
  const malformed = rows.filter((r) => typeof r.slug !== 'string' || /\s/.test(r.slug) || !r.name || !Number.isInteger(r.rank) || r.rank < 1 || !Number.isInteger(r.implied_value_usd) || r.implied_value_usd < 1 || r.implied_value_usd > 1e14 || !Array.isArray(r.farm_steps));
  const dupes = rows.length - new Set(rows.map((r) => r.slug)).size;
  row('board_file', rows.length >= 100 && rows.length <= 4000 && !invented.length && !malformed.length && !dupes && raw.length <= 8 * 1024 * 1024,
    `${rows.length} rows, ${raw.length} bytes, ${invented.length} invented, ${malformed.length} malformed, ${dupes} duplicate`);

  const byRank = [...rows].sort((a, b) => a.rank - b.rank);
  const ranksOk = byRank.every((r, i) => r.rank === i + 1);
  const monotone = byRank.every((r, i) => i === 0 || r.implied_value_usd <= byRank[i - 1].implied_value_usd);
  const distinct = new Set(rows.map((r) => r.implied_value_usd)).size;
  row('sorted_by_value', ranksOk && monotone && distinct > 1, `ranks 1..N: ${ranksOk}, non-increasing: ${monotone}, ${distinct} distinct values`);

  const have = new Set(rows.map((r) => r.slug));
  const missing = snap.watchlist.filter((w: string) => !have.has(w));
  row('coverage', missing.length === 0, `${snap.watchlist.length - missing.length}/${snap.watchlist.length} watchlist slugs${missing.length ? ', missing ' + missing.slice(0, 5).join(', ') : ''}`);

  const badSteps = rows.filter((r) => r.farm_steps.length < 3 || r.farm_steps.length > 12 || r.farm_steps.some((s: string) => typeof s !== 'string' || s.trim().length < 20 || s.trim().length > 600));
  const lens = rows.flatMap((r) => r.farm_steps.map((s: string) => s.trim().length));
  row('farm_steps', badSteps.length === 0, `${badSteps.length} bad rows; step lengths ${Math.min(...lens)}..${Math.max(...lens)}`);
}

// 6. screenshots
function imageSize(buf: Buffer): [number, number] | null {
  if (buf.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) {
    if (buf.subarray(buf.length - 8, buf.length - 4).toString('latin1') !== 'IEND') return null;
    return [buf.readUInt32BE(16), buf.readUInt32BE(20)];
  }
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[buf.length - 2] === 0xff && buf[buf.length - 1] === 0xd9) {
    for (let i = 2; i < buf.length - 9;) {
      if (buf[i] !== 0xff) return null;
      const m = buf[i + 1]!;
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return [buf.readUInt16BE(i + 7), buf.readUInt16BE(i + 5)];
      i += 2 + buf.readUInt16BE(i + 2);
    }
  }
  return null;
}
{
  const dir = join(outDir, 'screenshots');
  const names = readdirSync(dir).filter((n) => !n.startsWith('.')).sort();
  let bad = names.length < 3 || names.length > 4 ? `${names.length} images` : '';
  const sizes: string[] = [];
  for (const n of names) {
    const buf = readFileSync(join(dir, n));
    const wh = imageSize(buf);
    sizes.push(`${n} ${wh ? wh.join('x') : '?'} ${Math.round(buf.length / 1024)}KB`);
    if (bad) continue;
    if (!NAME.test(n)) bad = `${n}: bad name`;
    else if (buf.length > 512 * 1024) bad = `${n}: over 512 KiB`;
    else if (!wh) bad = `${n}: not a whole PNG or JPEG`;
    else if (Math.max(...wh) > 1440 || Math.min(...wh) < 800) bad = `${n}: ${wh.join('x')}`;
  }
  row('screenshots', !bad, bad || sizes.join('; '));
}

// 7. dossier_matches
{
  const want = Buffer.from(buildDossier(outDir, { text_max_bytes: 65_536, screenshots: { max: 4, max_bytes: 524_288 }, dashboard: { max_files: 400, max_bytes: 4_194_304 } }));
  const got = readFileSync(join(outDir, 'dossier.json'));
  row('dossier_matches', want.equals(got) && got.length <= 1.5 * 1024 * 1024, `${got.length} bytes, ${want.equals(got) ? 'identical' : 'DIFFERS'}`);
}

for (const [n, ok, d] of results) console.log(`${ok ? 'PASS' : 'FAIL'}  ${n.padEnd(16)} ${d}`);
const valid = results.every((r) => r[1]);
console.log(valid ? 'Valid: 1' : 'Valid: 0');
process.exit(valid ? 0 : 1);
