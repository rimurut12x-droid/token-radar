// Farm plans: concrete steps, each with what it costs and how long it takes.
//
// Costs are built from a per-chain fee table (typical USD per transaction and confirmation time), the
// plan's reference deposit (MODEL.ticket_usd) and holding period (MODEL.hold_days). The plan picks the
// protocol's cheapest listed chain to farm on, so the same template costs $0.05 on Base and $5 on
// Ethereum. The last step prices the upside from the model: the reader's share of today's TVL times the
// assumed depositor allocation of the implied value. None of it predicts whether a token is issued.

import { MODEL, type ModelConstants, type SnapshotProtocol, type Valuation, familyOf } from './model.ts';

/** Typical fee per transaction in USD and minutes to settle, by chain. Unlisted chains use DEFAULT_CHAIN. */
export const CHAIN_FEES: Record<string, { tx: number; min: number; native: string }> = {
  Ethereum: { tx: 3.0, min: 1, native: 'ETH' }, Bitcoin: { tx: 2.0, min: 40, native: 'BTC' },
  Arbitrum: { tx: 0.05, min: 1, native: 'ETH' }, Base: { tx: 0.03, min: 1, native: 'ETH' },
  Optimism: { tx: 0.04, min: 1, native: 'ETH' }, Binance: { tx: 0.08, min: 1, native: 'BNB' },
  Solana: { tx: 0.01, min: 1, native: 'SOL' }, Avalanche: { tx: 0.05, min: 1, native: 'AVAX' },
  Polygon: { tx: 0.02, min: 1, native: 'POL' }, 'Hyperliquid L1': { tx: 0.02, min: 1, native: 'HYPE' },
  Monad: { tx: 0.02, min: 1, native: 'MON' }, Tron: { tx: 1.5, min: 1, native: 'TRX' },
  Linea: { tx: 0.05, min: 1, native: 'ETH' }, Plasma: { tx: 0.01, min: 1, native: 'XPL' },
  Sonic: { tx: 0.02, min: 1, native: 'S' }, Sui: { tx: 0.01, min: 1, native: 'SUI' },
  Ripple: { tx: 0.01, min: 1, native: 'XRP' }, Mantle: { tx: 0.03, min: 1, native: 'MNT' },
  Scroll: { tx: 0.05, min: 1, native: 'ETH' }, Berachain: { tx: 0.02, min: 1, native: 'BERA' },
  xDai: { tx: 0.01, min: 1, native: 'xDAI' }, 'zkSync Era': { tx: 0.05, min: 1, native: 'ETH' },
  Cardano: { tx: 0.25, min: 2, native: 'ADA' }, Unichain: { tx: 0.03, min: 1, native: 'ETH' },
  TON: { tx: 0.03, min: 1, native: 'TON' }, Sei: { tx: 0.02, min: 1, native: 'SEI' },
  Stellar: { tx: 0.01, min: 1, native: 'XLM' }, Aptos: { tx: 0.01, min: 1, native: 'APT' },
  Ink: { tx: 0.03, min: 1, native: 'ETH' }, Algorand: { tx: 0.01, min: 1, native: 'ALGO' },
  Bittensor: { tx: 0.05, min: 1, native: 'TAO' }, Katana: { tx: 0.03, min: 1, native: 'ETH' },
};
const DEFAULT_CHAIN = { tx: 0.2, min: 2, native: 'the native gas token' };

export interface FarmStep {
  text: string;
  cost_usd: number;
  minutes: number;
}

export interface FarmPlan {
  chain: string;
  steps: FarmStep[];
  total_cost_usd: number;
  active_minutes: number;
  hold_days: number;
  ticket_usd: number;
  share_of_tvl: number;
  est_airdrop_usd: number; // per ticket, if a token launched at the implied value
  net_usd: number;
}

function fee(chain: string) {
  return CHAIN_FEES[chain] ?? DEFAULT_CHAIN;
}

/**
 * The chain to farm on: the cheapest of the protocol's top three chains. DefiLlama lists a protocol's
 * chains by TVL, so this stays where the protocol's deposits (and so its points) actually are.
 */
export function farmChain(p: SnapshotProtocol): string {
  if (p.chains.length === 0) return 'Ethereum';
  let best = p.chains[0]!;
  for (const c of p.chains.slice(0, 3)) if (fee(c).tx < fee(best).tx) best = c;
  return best;
}

function money(x: number): string {
  if (x >= 1_000_000_000) return `$${(x / 1e9).toFixed(2)}B`;
  if (x >= 1_000_000) return `$${(x / 1e6).toFixed(1)}M`;
  if (x >= 10_000) return `$${Math.round(x / 1000)}K`;
  if (x >= 100) return `$${Math.round(x).toLocaleString('en-US')}`;
  if (x >= 1) return `$${x.toFixed(2)}`;
  if (x === 0) return '$0';
  if (x < 0.01) return '<$0.01';
  return `$${x.toFixed(2)}`;
}
function dur(min: number): string {
  if (min >= 1440) return `${Math.round(min / 1440)} days`;
  if (min >= 60) return `${Math.round(min / 6) / 10} h`;
  return `${Math.max(1, Math.round(min))} min`;
}

/** One line of board.json's farm_steps: the action, then its cost and its time. */
export function stepLine(s: FarmStep): string {
  return `${s.text} Cost ~${money(s.cost_usd)}; time ~${dur(s.minutes)}.`;
}

const ACTIONS: Record<string, { asset: string; deposit: string; keep: string; exit: string; queue: number }> = {
  vault: {
    asset: 'USDC',
    deposit: 'deposit {T} USDC into its largest stablecoin vault on {C} (approve + deposit, 2 transactions); prefer the vault with the most TVL, not the highest APY',
    keep: 'keep the vault shares in the same wallet; the vault yield covers the opportunity cost of the capital',
    exit: 'redeem the vault shares; curated vaults can queue withdrawals for up to a day when utilisation is high',
    queue: 1440,
  },
  lending: {
    asset: 'USDC',
    deposit: 'supply {T} USDC on {C} (approve + supply), then borrow 25% of it in a stable asset and re-supply it, keeping the health factor above 2 (3 more transactions)',
    keep: 'check the health factor weekly; a supply-and-borrow position usually earns points on both sides',
    exit: 'repay the loan, then withdraw the supplied USDC (approve + repay + withdraw, 3 transactions)',
    queue: 0,
  },
  trading: {
    asset: 'USDC',
    deposit: 'split {T} USDC: provide liquidity in its deepest stable or blue-chip pool on {C} with 80%, and keep 20% to trade (approve + add liquidity, 2 transactions)',
    keep: 'make 4 small trades a month of about $100 each so the wallet shows activity as well as liquidity; budget 0.1% of volume in trading fees',
    exit: 'remove the liquidity and swap back to USDC (2 transactions); expect up to 0.3% in fees and price impact',
    queue: 0,
  },
  rwa: {
    asset: 'USDC',
    deposit: 'complete its onboarding (many RWA issuers ask for KYC, typically a day), then subscribe {T} USDC to its main fund or token on {C} (approve + subscribe, 2 transactions)',
    keep: 'hold the fund token; it accrues the underlying yield, and some issuers only count holders who stay through a month end',
    exit: 'redeem to USDC; RWA redemptions usually settle in 1 to 3 business days',
    queue: 2880,
  },
  staking: {
    asset: 'the staked asset',
    deposit: 'stake or restake {T} worth of the asset it accepts on {C} (approve + stake, 2 transactions); choose the default operator or pool',
    keep: 'leave the stake in place; delegate or opt in to any points programme the dashboard shows',
    exit: 'unstake; restaking and staking pools commonly hold an unbonding period of about 7 days',
    queue: 10080,
  },
  infra: {
    asset: 'USDC',
    deposit: 'bridge {T} USDC to {C} with its canonical bridge, then use it across 2 or 3 of its native apps (a swap, a deposit, a stake; about 5 transactions)',
    keep: 'make at least one transaction a week on {C}; chains reward sustained activity more than one large deposit',
    exit: 'bridge the funds back; a canonical bridge can take minutes to days depending on its proof window',
    queue: 60,
  },
  other: {
    asset: 'USDC',
    deposit: 'deposit {T} USDC into its main product on {C} (approve + deposit, 2 transactions)',
    keep: 'keep the position open and check the app monthly for a points or rewards page',
    exit: 'withdraw the position (1 to 2 transactions)',
    queue: 0,
  },
};
ACTIONS.exchange = ACTIONS.other!;

/** The farm plan for one protocol, its costs and times worked out. */
export function farmPlan(p: SnapshotProtocol, v: Valuation, model: ModelConstants = MODEL): FarmPlan {
  const chain = farmChain(p);
  const f = fee(chain);
  const fam = familyOf(p.category);
  const a = ACTIONS[fam]!;
  const T = model.ticket_usd.toLocaleString('en-US');
  // Function replacers: a '$' in the replacement must never be read as a capture-group pattern.
  const fill = (s: string) => s.replaceAll('{T}', () => `$${T}`).replaceAll('{C}', () => chain);
  const depositTx = fam === 'lending' ? 5 : fam === 'infra' ? 5 : 2;
  const exitTx = fam === 'lending' ? 3 : 2;
  const onEth = chain === 'Ethereum';
  const bridgeCost = onEth ? 0 : f.tx + 0.5;

  const steps: FarmStep[] = [];
  steps.push({
    text: onEth
      ? `Fund a wallet on Ethereum: withdraw ${T} ${a.asset} plus about $20 of ETH for gas from an exchange to a fresh self-custody wallet.`
      : `Fund a wallet on ${chain}: withdraw ${T} ${a.asset} from an exchange straight to ${chain} if it supports it, otherwise bridge it, and keep $2 of ${f.native} for gas.`,
    cost_usd: onEth ? 3 : bridgeCost,
    minutes: 10 + f.min,
  });
  steps.push({
    text: `Open ${p.name} from the link on its DefiLlama page (check the domain), connect the wallet and confirm the app lists ${chain}.`,
    cost_usd: 0,
    minutes: 5,
  });
  steps.push({ text: `Deposit: ${fill(a.deposit).replace(/^deposit /, '')}.`, cost_usd: depositTx * f.tx + (fam === 'trading' ? 0.4 : 0), minutes: (fam === 'rwa' ? 1440 : 0) + depositTx * (f.min + 1) + 5 });
  steps.push({
    text: `Hold for ${model.hold_days} days: ${fill(a.keep)}.`,
    cost_usd: fam === 'trading' ? 12 * 100 * 0.001 + 12 * f.tx : fam === 'infra' ? 13 * f.tx : fam === 'lending' ? 0 : 0,
    minutes: Math.round(model.hold_days / 7) * 5,
  });

  // Risk check from the protocol's own record: the 7-day TVL change and its age without a token.
  const c7 = p.change_7d;
  const age = v.age_days;
  const riskBits: string[] = [];
  if (c7 !== null && c7 <= -10) riskBits.push(`TVL fell ${Math.abs(c7).toFixed(1)}% in 7 days, so read its latest announcements for an incident or a programme ending before you deposit`);
  else if (c7 !== null && c7 >= 15) riskBits.push(`TVL grew ${c7.toFixed(1)}% in 7 days, so a points campaign may be running; check its terms and deadline`);
  if (age !== null && age < 120) riskBits.push(`it has been tracked for only ${age} days, so cap the deposit at what you can lose to a young contract`);
  if (age !== null && age > 900) riskBits.push(`it has run ${Math.round(age / 365)} years with no token recorded, so a token may never come; farm only for the base yield plus the option`);
  if (riskBits.length === 0) riskBits.push('confirm the contracts are audited and set a wallet alert for withdrawals larger than 10% of TVL');
  steps.push({ text: `Risk check before and during the hold: ${riskBits.join('; ')}.`, cost_usd: 0, minutes: 15 });

  steps.push({ text: `Exit when you are done: ${fill(a.exit)}.`, cost_usd: exitTx * f.tx + (fam === 'trading' ? model.ticket_usd * 0.003 : 0), minutes: a.queue + exitTx * (f.min + 1) });

  const share = model.ticket_usd / Math.max(1, p.tvl_usd);
  const est = v.implied * model.airdrop_share * share;
  const total = steps.reduce((s, x) => s + x.cost_usd, 0);
  steps.push({
    text: `Value check: ${money(model.ticket_usd)} is ${(share * 100).toPrecision(2)}% of its ${money(p.tvl_usd)} TVL; if a token launched at the implied ${money(v.implied)} and ${model.airdrop_share * 100}% went to depositors pro rata, that is ~${money(est)} against ~${money(total)} of fees, so ${est > total * 3 ? 'the plan clears its costs by a wide margin' : est > total ? 'it clears its costs, though not by much' : 'it does not clear its costs at this size: raise the deposit or skip'}.`,
    cost_usd: 0,
    minutes: 2,
  });

  return {
    chain,
    steps,
    total_cost_usd: Math.round(total * 100) / 100,
    active_minutes: steps.reduce((s, x) => s + x.minutes, 0),
    hold_days: model.hold_days,
    ticket_usd: model.ticket_usd,
    share_of_tvl: share,
    est_airdrop_usd: Math.round(est * 100) / 100,
    net_usd: Math.round((est - total) * 100) / 100,
  };
}
