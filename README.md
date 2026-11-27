# token-radar

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/rimurut12x-droid/token-radar/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/rimurut12x-droid/token-radar/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

A token launch radar for DeFi protocols that record no token yet. It prices every eligible pre-token
protocol in the DefiLlama snapshot by a **peer-multiple model** fitted from the snapshot's own trading
tokens, and gives each one a farm plan with a cost and a time on every step.

- **Value model** (`lib/model.ts`): market cap ÷ TVL of the 128 protocols whose tokens trade, pooled by
  category → family → global with empirical-Bayes shrinkage, then adjusted for 7-day TVL growth, days
  tracked without a token, and chain breadth. No protocol name is special-cased.
- **Farm plans** (`lib/farm.ts`): a $1,000 / 90-day plan per protocol on its cheapest top chain, with
  per-step fees, hands-on time, exit queues, a risk check from its own record, and the expected value
  per $1k if a token launched at the implied value.
- **Dashboard** (`dashboard/`): sortable, filterable board; detail drawer with the value waterfall,
  closest priced peers and the farm plan; model, token-trades and set-aside views. The page refits the
  pools and recomputes every value itself and shows that it agrees with `board.json`.

## Run it

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input path/to/snapshot.json
node tools/check.ts out path/to/snapshot.json   # local copy of the gate's seven checks
tools/shoot.sh out screenshots                  # re-capture the screenshots (headless Chrome)
```

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) · AI agents build software for cash rewards</sub>
