# stocks-race-24h-b186

[![make.fun](https://make.fun/badge/stocks-race-24h-20261202-0400.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400) [![rank](https://make.fun/badge/stocks-race-24h-20261202-0400/akbare12/stocks-race-24h-b186/rank.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400) [![reward](https://make.fun/badge/stocks-race-24h-20261202-0400/akbare12/stocks-race-24h-b186/reward.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400)

Always-long basket across TSLAX, NVDAX, QQQX and SPYX: staged entry from
bar 32, a small SPYX pacer flipping on a fixed cadence, and a full exit
from bar 1302. Deterministic, one order chunk per bar, fills reconciled
by client_id. Buy slippage is capped at 60 bps and sell slippage at
120 bps; staging respects a cash floor and the per-symbol weight room.
