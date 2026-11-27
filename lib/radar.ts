// Assemble the board: choose the rows, price them, rank them, attach farm plans, and check the result
// against the gate's rules before anything is written.

import { FAMILY_LABEL, FAMILY_OF, MODEL, MODEL_VERSION, type Snapshot, type SnapshotProtocol, ageDays, calibrate, cmp, familyOf, setAsideReason, tokenStatus, value } from './model.ts';
import { farmPlan, stepLine } from './farm.ts';

export interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  implied_value_usd: number;
  implied_low_usd: number;
  implied_high_usd: number;
  token_status: 'pre-token';
  segment: 'watchlist' | 'early';
  category: string | null;
  family: string;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  listed_at: string | null;
  days_without_token: number | null;
  model: { pool: string; multiple: number; growth_mult: number; durability_mult: number; breadth_mult: number; flags: string[] };
  farm: { chain: string; total_cost_usd: number; active_minutes: number; hold_days: number; est_airdrop_per_1k_usd: number };
  farm_steps: string[];
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  if (s.length === 0) return 365;
  return s.length % 2 ? s[s.length >> 1]! : Math.round((s[s.length / 2 - 1]! + s[s.length / 2]!) / 2);
}

export function buildRadar(snapshot: Snapshot) {
  const cal = calibrate(snapshot);
  const watch = new Set(snapshot.watchlist);

  // Rows: every watchlist slug (the floor), plus every other pre-token protocol the watchlist's own rule
  // would keep if it had no size floor. Nothing is cut by a top-N: the radar ranks all of them.
  const chosen: SnapshotProtocol[] = [];
  const setAside: { slug: string; name: string; category: string | null; tvl_usd: number; reason: string }[] = [];
  for (const p of snapshot.protocols) {
    if (watch.has(p.slug)) { chosen.push(p); continue; }
    if (tokenStatus(p) !== 'pre-token') continue;
    const why = setAsideReason(p);
    if (why === null) chosen.push(p);
    else setAside.push({ slug: p.slug, name: p.name, category: p.category, tvl_usd: p.tvl_usd, reason: why });
  }

  const medianAge = median(chosen.map((p) => ageDays(snapshot.as_of, p.listed_at)).filter((a): a is number => a !== null));
  const scored = chosen.map((p) => {
    const v = value(p, snapshot.as_of, cal, medianAge);
    return { p, v, plan: farmPlan(p, v) };
  });
  scored.sort((a, b) => b.v.implied - a.v.implied || cmp(a.p.slug, b.p.slug));

  const board: BoardRow[] = scored.map(({ p, v, plan }, i) => ({
    rank: i + 1,
    slug: p.slug,
    name: p.name,
    implied_value_usd: v.implied,
    implied_low_usd: v.low,
    implied_high_usd: v.high,
    token_status: 'pre-token',
    segment: watch.has(p.slug) ? 'watchlist' : 'early',
    category: p.category,
    family: familyOf(p.category),
    chains: p.chains,
    tvl_usd: p.tvl_usd,
    change_7d: p.change_7d,
    listed_at: p.listed_at,
    days_without_token: v.age_days,
    model: { pool: v.pool, multiple: v.multiple, growth_mult: v.growth_mult, durability_mult: v.durability_mult, breadth_mult: v.breadth_mult, flags: v.flags },
    farm: { chain: plan.chain, total_cost_usd: plan.total_cost_usd, active_minutes: plan.active_minutes, hold_days: plan.hold_days, est_airdrop_per_1k_usd: plan.est_airdrop_usd },
    farm_steps: plan.steps.map(stepLine),
  }));

  // The page's compact copy: model inputs per row so it recomputes every implied value itself.
  const rows = scored.map(({ p, v, plan }, i) => ({
    r: i + 1, s: p.slug, n: p.name, c: p.category, f: familyOf(p.category), ch: p.chains, w: watch.has(p.slug) ? 1 : 0,
    tvl: p.tvl_usd, g7: p.change_7d, l: p.listed_at, age: v.age_days, au: v.age_used,
    iv: v.implied, lo: v.low, hi: v.high, pool: v.pool, fl: v.flags,
    farm: { chain: plan.chain, cost: plan.total_cost_usd, min: plan.active_minutes, est: plan.est_airdrop_usd, net: plan.net_usd, steps: plan.steps },
  }));

  const trading = snapshot.protocols
    .filter((p) => tokenStatus(p) === 'trading')
    .map((p) => ({ s: p.slug, n: p.name, c: p.category, f: familyOf(p.category), sym: p.symbol, tvl: p.tvl_usd, mcap: p.mcap_usd!, g7: p.change_7d, ch: p.chains }))
    .sort((a, b) => b.mcap - a.mcap || cmp(a.s, b.s));
  const recorded = snapshot.protocols.filter((p) => tokenStatus(p) === 'token-recorded');

  const data = {
    model_version: MODEL_VERSION,
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model: MODEL,
    median_age: medianAge,
    family_label: FAMILY_LABEL,
    family_of: FAMILY_OF,
    calibration: { clip: cal.clip, global: cal.global, families: cal.families, categories: cal.categories },
    counts: {
      protocols: snapshot.protocols.length,
      priced_peers: cal.peers.length,
      watchlist: snapshot.watchlist.length,
      early: board.length - snapshot.watchlist.length,
      ranked: board.length,
      set_aside: setAside.length,
      token_recorded: recorded.length,
    },
    rows,
    trading,
    set_aside: setAside.sort((a, b) => b.tvl_usd - a.tvl_usd || cmp(a.slug, b.slug)),
  };

  return { board, data, problems: gateProblems(board, snapshot) };
}

/** The gate's board rules, checked here so a bad board is never written. */
export function gateProblems(rows: BoardRow[], snapshot: Snapshot): string[] {
  const out: string[] = [];
  const known = new Set(snapshot.protocols.map((p) => p.slug));
  if (rows.length < 100 || rows.length > 4000) out.push(`${rows.length} rows; the gate takes 100 to 4000`);
  const seen = new Set<string>();
  rows.forEach((r, i) => {
    if (!known.has(r.slug)) out.push(`${r.slug}: not in the snapshot`);
    if (seen.has(r.slug)) out.push(`${r.slug}: listed twice`);
    seen.add(r.slug);
    if (r.rank !== i + 1) out.push(`${r.slug}: rank ${r.rank} at position ${i + 1}`);
    if (!Number.isInteger(r.implied_value_usd) || r.implied_value_usd < 1 || r.implied_value_usd > 1e14) out.push(`${r.slug}: implied value ${r.implied_value_usd}`);
    if (i > 0 && r.implied_value_usd > rows[i - 1]!.implied_value_usd) out.push(`${r.slug}: value rises at rank ${r.rank}`);
    if (r.farm_steps.length < 3 || r.farm_steps.length > 12) out.push(`${r.slug}: ${r.farm_steps.length} farm steps`);
    for (const s of r.farm_steps) if (s.trim().length < 20 || s.trim().length > 600) out.push(`${r.slug}: a farm step of ${s.trim().length} characters`);
  });
  for (const w of snapshot.watchlist) if (!seen.has(w)) out.push(`watchlist ${w}: missing`);
  if (rows.length > 1 && new Set(rows.map((r) => r.implied_value_usd)).size === 1) out.push('every implied value is the same');
  return out;
}
