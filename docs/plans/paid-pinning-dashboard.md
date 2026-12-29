# Paid pinning: dashboard, credits, and x402 top-ups

Status: plan, 2026-12-28. Not built. Prices and the open decisions at the end are the owner's to make.

## What it is for

Item images for any NFT contract are proxied by default and stored only when hot (more than N requests in T
minutes). A customer who wants a contract's items stored and served instantly, whether hot or not, pays for it:
they **pin** the contract. The owner's model: a monthly price buys M contract slots, and more slots cost less
each.

Serving stays public. A pinned contract's images are served to everyone at the same addresses, so a customer's
own users get fast images with no key. An account is needed only to manage pins and pay.

## Pieces

1. **Sign-in with a wallet.** Sign-In with Ethereum (EIP-4361): the dashboard asks the wallet to sign a message
   with a one-time nonce; the server checks it and sets a session cookie. No email, no password. An account is
   a wallet address. A later step can let one account hold several wallets.
2. **Credits.** A prepaid balance in an append-only ledger. Every change is a row: a top-up (with the payment's
   transaction hash and chain), a daily charge, a refund by an admin. The balance is the sum. Nothing is ever
   edited in place, so the history explains every number on the dashboard.
3. **What spends credits.** Each pinned contract costs a daily amount (the monthly slot price divided by days
   in the month), charged by a once-a-day job. Volume pricing is a table of slot counts and daily rates. Each
   slot carries a cap on stored items and bytes; past the cap the contract still serves, but only hot items are
   stored. The cap keeps a contract with millions of items from costing more than it pays.
4. **Top-ups through x402.** `POST /billing/top-up?amount=<dollars>` answers 402 with the payment terms. The
   dashboard's wallet signs the payment, the request is retried with the payment header, the facilitator settles
   it, and the server writes the ledger row. Top-ups are the only paid request: image requests never answer 402,
   because a browser image tag cannot pay and paid answers cannot be cached at the edge.
5. **Running out.** At zero balance a pinned contract stops being pinned after a grace period (suggested 7
   days) and falls back to the hot rule. Its stored items are evicted with the other cold items, never deleted
   at once. The dashboard warns when the balance covers fewer than 7 days.
6. **Dashboard** (in `packages/ui`, the existing React interface): balance and days remaining; a chart of daily
   spend; the pinned contracts, each with its chain, address, detected standard, items stored, bytes, and last
   invalidation; add a contract (chain plus address, standard detected before it is accepted) and remove one;
   top up; the ledger.
7. **Admin.** The pin command the NFT work adds stays, for pins the owner grants by hand, and a ledger refund
   command.

## Payment chains

```
                         Base                         PulseChain
Token                    USDC (native, Circle)        USDC bridged from Ethereum
Signed transfer          yes (EIP-3009)               no (checked on chain 2026-12-28)
Signed approval          yes                          yes (EIP-2612 permit, checked)
Permit2 deployed         yes                          yes (checked)
x402 path                exact, EIP-3009              exact, Permit2
Facilitator              hosted (Coinbase)            self-hosted
```

- Base works with a hosted facilitator: nothing to run, and Coinbase's facilitator needs its own API keys.
- PulseChain needs a facilitator we run, using the Permit2 path, with a funded wallet to pay gas when it
  settles. Bridged USDC on PulseChain is `0x15D38573d2feeb82e7ad5187aB8c1D52810B1f07` (a proxy; its
  implementation has `permit`, `nonces`, and `DOMAIN_SEPARATOR`, and no `transferWithAuthorization`).
- Accepting PLS or HEX is possible through Permit2, but their price moves, so the credit amount must be quoted
  at payment time from a price source. Start with USDC only.

## Tables (one migration after the NFT work's 0030)

- `account` (wallet address, created).
- `account_session` (account, token hash, expires).
- `credit_ledger` (account, amount in micro-dollars as an integer, kind, reference such as a transaction hash
  and chain, created). Unique on chain plus transaction hash, so one payment can never be counted twice.
- `pinned_contract` gains an owning account and the slot it uses (the NFT work adds the table itself).
- `usage_daily` (account, day, contracts pinned, items stored, bytes stored, amount charged).

Every new route goes in `openapi.ts` and the docs, as for any route.

## Phases

```
Phase                                        Depends on          Size
1  Pinning and storage metering              NFT work (now)      in progress
2  Wallet sign-in, ledger, read-only page    1                   ~3 days
3  Add and remove contracts from the page    2                   ~2 days
4  Top-ups on Base through x402              2                   ~2 days
5  Daily charge job, grace, warnings         3, 4                ~2 days
6  PulseChain facilitator (Permit2)          4                   ~3 days
7  Volume pricing table                      5                   ~1 day
```

## Risks

- **Content.** A paying customer can pin a contract whose art is explicit or copied. The terms (`docs/terms.md`)
  need a clause that lets the owner unpin and refund, and an admin command to do it.
- **Payments are final on chain.** A refund is a new transfer from the owner's wallet, recorded in the ledger.
- **Money, tax, and compliance** are outside this plan and the owner's call.
- **A self-hosted facilitator holds a hot wallet** for gas. It holds only gas money, and its key lives in the
  secret store like every other key.

## Decisions for the owner

1. Prices: the monthly slot price, the slot caps (items and bytes), and the volume tiers.
2. Base first (hosted, less to run), then PulseChain: recommended. Or both at once.
3. Grace period when a balance runs out (suggested 7 days).
4. Whether the first customers are signed up by hand (admin pins, invoices) before the dashboard exists.
