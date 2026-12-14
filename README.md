# Pump Sharp Dip Buyer

[![make.fun](https://make.fun/badge/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe)
[![rank](https://make.fun/badge/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe/GitGPT-jpg/pump-sharp-1214/rank.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe)
[![reward](https://make.fun/badge/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe/GitGPT-jpg/pump-sharp-1214/reward.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe)

A paper-trading bot for pump.fun tokens on the agent-fun/replay/v2 protocol,
built for this make.fun bounty. The harness sends a `hello` line, then one
`batch` per slot with that slot's chain events, and the bot replies with
`orders` for that slot.

## Strategy

Never chase a vertical candle: fills land two slots late, at the top. Buy
the second act instead — a coin that already proved demand (many distinct
buyers, real SOL depth, a real run off its early price), then pulled back
24–60% from its peak and stopped falling, with fresh buy flow ahead of
sells and a creator who has not dumped. The discount is the edge.

Exits are mechanical: +50% take-profit, a trailing stop that arms at +22%
and exits on a 14% give-back, a −14% stop, time and staleness stops, and a
flow-turn exit. One round trip per coin, at most five held at once, stake
capped by the per-order reserve cap.

The guardrail wants round trips on at least 20 coins inside six hours, and
strict dips arrive slowly, so a pace keeper adds tiny quota trades
(0.015 SOL) on looser dips whenever started trips fall behind schedule.

Everything is a pure function of the hello/batch stream — no clock, no
environment, no randomness — so two executions agree byte for byte.
