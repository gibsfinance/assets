---
title: Billing and account credit
description: Turn on paid top-ups for account credit, choose the network and the wallet that receives payments, and resolve payments that did not finish.
sidebar:
  order: 11
---

Billing lets a person sign in with a wallet and buy account credit. The payment goes through the x402 protocol: the server asks for a payment, the wallet signs it, and a facilitator settles it on chain. This page covers the settings, the operator command, and what a self-hosted instance does and does not do yet.

Billing is off by default. Nothing is charged, and the sign-in routes still work.

## Turn billing on

Set one variable to turn billing on:

| Variable | Default | Effect |
|---|---|---|
| `BILLING_PAY_TO` | unset (billing off) | EVM address that receives top-ups. Must be a valid address, or the server stops at start-up and names the setting. |

With `BILLING_PAY_TO` unset, the `/account` routes still sign people in, and `/billing/top-up` answers `503`.

## Network and facilitator

| Variable | Default | Effect |
|---|---|---|
| `BILLING_NETWORK` | `base-sepolia` | The network a top-up is paid on, by name or CAIP-2 id: `base-sepolia` (`eip155:84532`, a test network, no real money), `base` (8453), `ethereum` (1), `polygon` (137), `arbitrum` (42161), `world-sepolia` (4801), `world` (480) and `monad` (143). Each pays in USD Coin with EIP-3009. PulseChain (369 and 943) and BNB Chain (56) are refused for now: they need Permit2 and a strict token list. Any other value stops the server. |
| `BILLING_FACILITATOR_URL` | `https://x402.org/facilitator` on `base-sepolia`; none elsewhere | Facilitator that verifies and settles payments. Required on every other network when billing is on. Examples, not defaults: `https://facilitator-testnet.valve.city` (valve's sandbox) and `https://facilitator.valve.city` (valve's production). The first top-up request reads the facilitator's `/supported` route. |
| `BILLING_FACILITATOR_KEY` | none (secret) | Bearer value sent as `Authorization: Bearer` on every `/supported`, `/verify` and `/settle` call. Environment only, never logged. Valve issues one key per site; valve's facilitator runs in shadow mode now and will enforce the key later. |
| `BILLING_RPC_URL` | none | Chain address the `start:billing apply` command reads from. It must be a node for the `BILLING_NETWORK` chain. Needed only by that command. |
| `ROOT_URI` | `http://localhost:3456` | Public address. Its host name is the domain a sign-in message must name. |

The sign-in routes accept wallets on Ethereum (1), Base (8453), Base Sepolia (84532), PulseChain (369), Polygon (137), Arbitrum (42161), World (480), World Sepolia (4801) and Monad (143). Every network a top-up can be paid on is in that list. A top-up is paid on the chain that `BILLING_NETWORK` names.

## Prices and limits (placeholders)

The values below are placeholders. The owner has not set real prices or caps, and nothing charges from them yet: the daily charge is a later phase.

| Variable | Default | Effect |
|---|---|---|
| `BILLING_DOLLARS_PER_CREDIT` | `1` | Dollars of account credit per credit. PLACEHOLDER. |
| `BILLING_SLOT_MONTHLY_DOLLARS` | `10` | Dollars a month for one pinned contract slot. PLACEHOLDER. |
| `BILLING_SLOT_ITEM_CAP` | `10000` | Most items one slot stores. PLACEHOLDER. |
| `BILLING_SLOT_BYTE_CAP` | `1073741824` (1 GiB) | Most bytes one slot stores. PLACEHOLDER. |
| `BILLING_GRACE_DAYS` | `7` | Days an account may stay at or below zero credit before its pinned contracts are released. Stored items then fall back to the hot rule; nothing is deleted at once. |

A value that is not a positive number falls back to its default. The two caps must be whole numbers.

## Database

Billing stores its accounts, sessions, ledger and pending payments in Postgres. The migrations that create them are `0031_billing_accounts` and `0032_pending_credit`. The migrations run with the other migrations at start-up.

## Operator command: list and apply open payments

A payment is written as `pending` before it settles, so a crash in the middle leaves a record. The `start:billing` command shows those records and resolves them:

```bash
cd packages/server
yarn start:billing list
yarn start:billing apply                 # dry run: prints what it would do
yarn start:billing apply --no-dry-run    # credits settled payments and expires unused ones
```

- `list` shows every open authorisation.
- `apply` credits each `settled` payment to the account it was made for. It expires each `pending` payment the chain never used. A `pending` payment the chain did use is held, with its transaction hash, for a person to check.
- `apply` is a dry run unless you pass `--no-dry-run`, because it moves credit onto accounts.
- Running `apply` again changes nothing for rows already credited or expired.

The command needs `BILLING_RPC_URL` to ask the token contract whether an authorisation was used.

## What is left

- **Smart-account wallets.** A payment from a smart-contract wallet is not yet recognised. Only externally owned wallets can sign in and top up.
- **Prices.** Replace the placeholder prices and caps with the owner's values before a public launch.
- **Daily charge.** Slot rent is not charged yet.
