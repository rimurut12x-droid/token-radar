// Token Radar valuation model ("peer-multiple model", version pm-1).
//
// The question: what would a protocol's token be worth if its on-chain record stayed as it is today?
// The answer is read off the snapshot itself, never from a list of names:
//
//   1. Peers. Every protocol in the snapshot whose token already trades (a market cap above zero) is a
//      priced peer. Its market cap divided by its TVL is what the market pays for a dollar of that
//      protocol's TVL. We take ln(mcap / tvl), clip it to the peers' 5th..95th percentile, and pool it
//      three ways: by category, by category family, and globally.
//   2. Shrinkage. A category with few priced peers borrows from its family, and a family from the
//      global pool (empirical-Bayes style: mean_c = (n_c x mean + K x parent) / (n_c + K)). A category
//      with no priced peer at all takes its family's multiple; a family with none takes the global one.
//   3. Adjustments from the protocol's own record:
//        growth     = 1 + GROWTH_SLOPE x clamp(change_7d, -25, 40) / 100      (null: 1, flagged)
//        durability = 0.5 + 0.5 x (1 - exp(-days_without_token / 270))       (unknown age: median)
//        breadth    = min(1.15, 1 + 0.05 x ln(chain_count))
//   4. implied = tvl x exp(mean_c) x growth x durability x breadth, in whole dollars, with a low..high
//      band from the family's interquartile spread of peer multiples.
//
// The same function scores every row; no slug or name is special-cased anywhere in this repository.

export interface SnapshotProtocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

export const MODEL_VERSION = 'pm-1';

/** Every tunable number of the model, shipped to the page so it recomputes the same values. */
export const MODEL = {
  shrink_k: 6, // pseudo-peers a category or family borrows from its parent pool
  clip_low_q: 0.05, // peer multiples are clipped to this quantile ...
  clip_high_q: 0.95, // ... and this one, so a token-locker outlier cannot dominate a pool
  growth_slope: 0.9,
  growth_floor: -25,
  growth_cap: 40,
  durability_floor: 0.5,
  durability_days: 270,
  breadth_per_ln_chain: 0.05,
  breadth_cap: 1.15,
  band_z: 0.674, // +-0.674 sd = the interquartile band of the family's peer multiples
  airdrop_share: 0.075, // assumed share of supply sent to depositors, for the per-$1k figure only
  ticket_usd: 1000, // the farm plan's reference deposit
  hold_days: 90,
};
export type ModelConstants = typeof MODEL;

/**
 * Category families: which DefiLlama categories do the same economic job. This maps categories,
 * not protocols, so a new protocol in a known category is scored with no code change.
 */
export const FAMILY_OF: Record<string, string> = {
  'Risk Curators': 'vault', 'Onchain Capital Allocator': 'vault', Yield: 'vault', 'Yield Aggregator': 'vault',
  'Basis Trading': 'vault', 'Liquidity Manager': 'vault', 'Options Vault': 'vault', 'Leveraged Farming': 'vault',
  Farm: 'vault', Indexes: 'vault', 'Stablecoin Wrapper': 'vault',
  Lending: 'lending', CDP: 'lending', 'CDP Manager': 'lending', 'Uncollateralized Lending': 'lending',
  'Collateral Markets': 'lending', 'Dual-Token Stablecoin': 'lending', 'Algo-Stables': 'lending',
  Dexs: 'trading', Derivatives: 'trading', 'Prediction Market': 'trading', 'Interest Rate Derivatives': 'trading',
  'OTC Marketplace': 'trading', 'Options': 'trading', 'Perps': 'trading',
  RWA: 'rwa', CeDeFi: 'rwa', Payments: 'rwa', 'Crypto Card Issuer': 'rwa', 'RWA Lending': 'rwa',
  Restaking: 'staking', 'Staking Pool': 'staking', 'Anchor BTC': 'staking', 'Decentralized BTC': 'staking',
  'Governance Incentives': 'staking', Insurance: 'staking', 'Liquid Staking': 'staking',
  'Liquid Restaking': 'staking', 'Restaked BTC': 'staking',
  Chain: 'infra', Privacy: 'infra', Bridge: 'infra', 'Canonical Bridge': 'infra', 'Cross Chain Bridge': 'infra',
  CEX: 'exchange',
};
export const FAMILY_LABEL: Record<string, string> = {
  vault: 'Vaults & curators', lending: 'Lending & CDP', trading: 'DEX & derivatives', rwa: 'RWA & CeDeFi',
  staking: 'Staking & restaking', infra: 'Chains & infra', exchange: 'Exchanges', other: 'Other',
};

export function familyOf(category: string | null): string {
  return (category !== null && FAMILY_OF[category]) || 'other';
}

/** Categories the house's watchlist rule treats as products of a token that already trades. */
const SET_ASIDE_CATEGORIES = new Set(['Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX']);
const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const WRAPPED_WORD = /\b(wrapped|staked|staking)\b/i;
const EXCHANGE_PREFIX = /^(Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)\b/;

export type TokenStatus = 'pre-token' | 'trading' | 'token-recorded';

/** What DefiLlama's record says about a token: priced and trading, recorded with no price, or none. */
export function tokenStatus(p: SnapshotProtocol): TokenStatus {
  if (p.mcap_usd !== null && p.mcap_usd > 0) return 'trading';
  if (p.gecko_id !== null || p.symbol !== null || p.mcap_usd !== null) return 'token-recorded';
  return 'pre-token';
}

/** Why a pre-token protocol is not ranked (the watchlist's own rule, applied below the floor too), or null. */
export function setAsideReason(p: SnapshotProtocol): string | null {
  if (p.category !== null && SET_ASIDE_CATEGORIES.has(p.category)) return `${p.category}: a product of a token that already trades`;
  if (VERSIONED.test(p.name)) return 'Versioned deployment of another protocol';
  if (WRAPPED_WORD.test(p.name)) return 'Wrapped or staked product';
  if (EXCHANGE_PREFIX.test(p.name)) return "An exchange's product";
  return null;
}

const DAY_MS = 86_400_000;
export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

function quantile(sorted: number[], q: number): number {
  if (sorted.length === 0) return 0;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (pos - lo);
}

function round(x: number, digits: number): number {
  const f = 10 ** digits;
  return Math.round(x * f) / f;
}

export interface Pool {
  key: string;
  n: number;
  raw_mean: number; // mean of clipped ln(mcap/tvl) over this pool's own peers (0 when n = 0)
  mean: number; // shrunk toward the parent pool
  sd: number; // shrunk spread
  multiple: number; // exp(mean): dollars of market cap per dollar of TVL
}

export interface Peer {
  slug: string;
  name: string;
  category: string | null;
  family: string;
  symbol: string | null;
  tvl_usd: number;
  mcap_usd: number;
  multiple: number;
}

export interface Calibration {
  clip: [number, number];
  global: Pool;
  families: Record<string, Pool>;
  categories: Record<string, Pool>;
  peers: Peer[];
}

function stats(xs: number[]): { n: number; mean: number; sd: number } {
  const n = xs.length;
  if (n === 0) return { n, mean: 0, sd: 0 };
  const mean = xs.reduce((s, x) => s + x, 0) / n;
  const v = n > 1 ? xs.reduce((s, x) => s + (x - mean) ** 2, 0) / (n - 1) : 0;
  return { n, mean, sd: Math.sqrt(v) };
}

function shrink(key: string, xs: number[], parent: Pool, k: number): Pool {
  const s = stats(xs);
  const mean = (s.n * s.mean + k * parent.mean) / (s.n + k);
  const sd = Math.sqrt((Math.max(s.n - 1, 0) * s.sd ** 2 + k * parent.sd ** 2) / (Math.max(s.n - 1, 0) + k));
  return { key, n: s.n, raw_mean: round(s.mean, 6), mean: round(mean, 6), sd: round(sd, 6), multiple: round(Math.exp(mean), 6) };
}

/** Fit the peer pools from every priced protocol in the snapshot. */
export function calibrate(snapshot: Snapshot, model: ModelConstants = MODEL): Calibration {
  const priced = snapshot.protocols.filter((p) => tokenStatus(p) === 'trading' && p.tvl_usd > 0);
  const logs = priced.map((p) => Math.log(p.mcap_usd! / p.tvl_usd)).sort((a, b) => a - b);
  const lo = quantile(logs, model.clip_low_q);
  const hi = quantile(logs, model.clip_high_q);
  const clipped = (p: SnapshotProtocol): number => Math.min(hi, Math.max(lo, Math.log(p.mcap_usd! / p.tvl_usd)));

  const g = stats(priced.map(clipped));
  const global: Pool = { key: 'global', n: g.n, raw_mean: round(g.mean, 6), mean: round(g.mean, 6), sd: round(g.sd, 6), multiple: round(Math.exp(g.mean), 6) };

  const byFamily = new Map<string, number[]>();
  const byCategory = new Map<string, number[]>();
  for (const p of priced) {
    const f = familyOf(p.category);
    byFamily.set(f, [...(byFamily.get(f) ?? []), clipped(p)]);
    const c = p.category ?? '(none)';
    byCategory.set(c, [...(byCategory.get(c) ?? []), clipped(p)]);
  }
  const families: Record<string, Pool> = {};
  for (const f of Object.keys(FAMILY_LABEL)) families[f] = shrink(f, byFamily.get(f) ?? [], global, model.shrink_k);

  // Every category the snapshot names gets a pool, priced peers or not.
  const categories: Record<string, Pool> = {};
  const names = [...new Set(snapshot.protocols.map((p) => p.category ?? '(none)'))].sort();
  for (const c of names) {
    const parent = families[familyOf(c === '(none)' ? null : c)]!;
    categories[c] = shrink(c, byCategory.get(c) ?? [], parent, model.shrink_k);
  }

  const peers: Peer[] = priced
    .map((p) => ({
      slug: p.slug, name: p.name, category: p.category, family: familyOf(p.category), symbol: p.symbol,
      tvl_usd: p.tvl_usd, mcap_usd: p.mcap_usd!, multiple: round(p.mcap_usd! / p.tvl_usd, 4),
    }))
    .sort((a, b) => b.mcap_usd - a.mcap_usd || cmp(a.slug, b.slug));
  return { clip: [round(lo, 6), round(hi, 6)], global, families, categories, peers };
}

export function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export interface Valuation {
  implied: number;
  low: number;
  high: number;
  pool: string; // the category whose pool priced it
  multiple: number;
  growth_pct: number;
  growth_mult: number;
  age_days: number | null;
  age_used: number;
  durability_mult: number;
  breadth_mult: number;
  flags: string[];
}

/** Score one protocol. `medianAge` stands in for an unknown listing date. */
export function value(p: SnapshotProtocol, asOf: string, cal: Calibration, medianAge: number, model: ModelConstants = MODEL): Valuation {
  const flags: string[] = [];
  const pool = cal.categories[p.category ?? '(none)'] ?? cal.families[familyOf(p.category)]!;
  const fam = cal.families[familyOf(p.category)]!;
  if (pool.n === 0) flags.push(fam.n === 0 ? 'No priced peers in category or family: global multiple' : 'No priced peers in category: family multiple');

  const raw = p.change_7d;
  if (raw === null) flags.push('No 7-day change reported: growth neutral');
  const growthPct = Math.min(model.growth_cap, Math.max(model.growth_floor, raw ?? 0));
  if (raw !== null && raw !== growthPct) flags.push(`7-day change ${raw.toFixed(1)}% clipped to ${growthPct}%`);
  const growthMult = 1 + (model.growth_slope * growthPct) / 100;

  const age = ageDays(asOf, p.listed_at);
  if (age === null) flags.push('Listing date unknown: median age used');
  const ageUsed = age ?? medianAge;
  const durability = model.durability_floor + (1 - model.durability_floor) * (1 - Math.exp(-ageUsed / model.durability_days));

  const breadth = Math.min(model.breadth_cap, 1 + model.breadth_per_ln_chain * Math.log(Math.max(1, p.chains.length)));

  const adj = growthMult * durability * breadth;
  const implied = Math.max(1, Math.round(p.tvl_usd * Math.exp(pool.mean) * adj));
  const low = Math.max(1, Math.round(p.tvl_usd * Math.exp(pool.mean - model.band_z * pool.sd) * adj));
  const high = Math.max(1, Math.round(p.tvl_usd * Math.exp(pool.mean + model.band_z * pool.sd) * adj));
  return {
    implied, low, high, pool: pool.key, multiple: pool.multiple,
    growth_pct: round(growthPct, 4), growth_mult: round(growthMult, 6),
    age_days: age, age_used: ageUsed, durability_mult: round(durability, 6), breadth_mult: round(breadth, 6), flags,
  };
}

export function parseSnapshot(text: string): Snapshot {
  const doc = JSON.parse(text) as Snapshot;
  if (!doc || !Array.isArray(doc.protocols) || !Array.isArray(doc.watchlist) || typeof doc.as_of !== 'string') {
    throw new Error('snapshot: expected as_of, protocols[] and watchlist[]');
  }
  return doc;
}
