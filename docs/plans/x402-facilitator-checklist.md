# x402 facilitator for valve: implementation checklist

Status: plan, 2026-12-28. Owner: valve (valve.city). First customer: gib.show.

The owner's direction: valve runs its own facilitator. Payments go to valve's addresses, because valve is the
facilitator. It covers every chain Coinbase's facilitator covers and every chain valve serves. Coinbase's hosted
facilitator is the stopgap until valve's is live. This file is the to-do list valve works from.

Sources used:

- The installed x402 packages in gib.show (`@x402/core`, `@x402/evm`, `@x402/extensions`, version 2.35.0). These
  hold the exact request and answer shapes and a ready-made facilitator, `ExactEvmScheme` in
  `@x402/evm/exact/facilitator`.
- Coinbase Developer Platform documentation, "CDP Facilitator" page (`/x402/seller/facilitator`). It gives the
  networks, the pricing, and the screening.
- Read-only calls to public chain endpoints on 2026-12-28. No keys and no writes.
- For valve's chains: the `valve-city` skill, which lists Ethereum 1, PulseChain 369, PulseChain testnet 943,
  Base 8453, and BNB Chain 56 (named BSC there). That skill says only 1, 369, and 943 are confirmed through the
  proxy. Base and BNB Chain are listed but not confirmed.

## 1. What a facilitator is, and why valve runs it

A site that wants payment answers a request with HTTP 402 and a list of what it accepts: chain, token, amount,
and receiving address. The buyer's wallet signs a transfer for that amount. The wallet does not send a
transaction. It only signs. The site passes the signature to a facilitator, which does two jobs:

- **Verify.** Check that the signature is real. Check that it pays the right amount, to the right address, in the
  right token, on the right chain, inside its time window. Check that the payer has the balance and that the
  signature has not been used.
- **Settle.** Send the transaction that moves the money, pay its gas, wait until it is mined, and report the
  transaction hash.

The money never passes through the facilitator. In the `exact` scheme it moves straight from the payer to the
receiving address named in the signature. The facilitator only holds gas money.

Why valve:

- **No fee is taken from the payment.** In `exact`, the signed amount goes to the receiving address in full.
  The facilitator cannot take a cut on chain.
- **Valve pays the gas.** Each settlement is one transaction from valve's fee wallet on that chain. On Base this
  costs a fraction of a cent. On Ethereum it can cost dollars.
- **Valve can charge sites later.** Coinbase charges $0.001 per settled transaction after 1,000 free a month. It
  bills that separately, outside the payment. Valve can do the same per site, through its API keys.
- **Chains Coinbase does not serve.** Coinbase serves no PulseChain, Ethereum, or BNB Chain. Valve already runs
  nodes for PulseChain and Ethereum.
- **Valve owns its endpoints.** Settlement reads and writes go through valve's own chain endpoints, with no
  outside rate limits.

## 2. Chains and tokens (checked on chain 2026-12-28)

Columns: `3009` means the token has Ethereum Improvement Proposal 3009 (EIP-3009) `transferWithAuthorization`,
proved by a successful call to `authorizationState(0x0, 0x0)`. `2612` means the token has the signed approval
`permit` (EIP-2612), proved by a successful call to `nonces(0x0)`. `Permit2` means code is present at the
Uniswap Permit2 address `0x000000000022D473030F116dDEE9F6B43aC78BA3`. `exact proxy` means code is present at
x402's `x402ExactPermit2Proxy`, `0x402085c248EeA27D92E8b30b2C58ed07f9E20001`. `upto proxy` means code is present
at `x402UptoPermit2Proxy`, `0x4020A4f3b7b90ccA423B9fabCc0CE57C6C240002`. `Who` means C for Coinbase's facilitator
and V for valve's endpoints.

```
Chain            Id      USD Coin contract                            Dec  3009  2612  Method   Permit2  exact proxy  upto proxy  Gas   Who
Base             8453    0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913   6    yes   yes   3009     yes      yes          yes         ETH   C V*
Base Sepolia     84532   0x036CbD53842c5426634e7929541eC2318f3dCF7e   6    yes   yes   3009     yes      yes          yes         ETH   C
Ethereum         1       0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48   6    yes   yes   3009     yes      yes          yes         ETH   V
PulseChain       369     0x15D38573d2feeb82e7ad5187aB8c1D52810B1f07   6    no    yes   Permit2  yes      yes          NO          PLS   V
PulseChain test  943     none found (see notes)                       -    -     -     Permit2  yes      yes          NO          tPLS  V
BNB Chain        56      0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d   18   no    no    Permit2  yes      yes          yes         BNB   V*
Polygon          137     0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359   6    yes   yes   3009     yes      yes          yes         POL   C
Arbitrum         42161   0xaf88d065e77c8cC2239327C5EDb3A432268e5831   6    yes   yes   3009     yes      yes          yes         ETH   C
Monad            143     0x754704Bc059F8C67012fEd69BC8A327a5aafb603   6    yes   yes   3009     yes      yes          yes         MON   C
World Chain      480     0x79A02482A880bCE3F13e09Da970dC34db4CD24d1   6    yes   yes   3009     yes      yes          yes         ETH   C
World Sepolia    4801    0x66145f38cBAC35Ca6F1Dfb4914dF98F1614aeA88   6    yes   yes   3009     yes      yes          yes         ETH   C
Solana           mainnet EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v 6    n/a   n/a   Solana   n/a      n/a          n/a         SOL   C
Solana devnet    devnet  4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU 6    n/a   n/a   Solana   n/a      n/a          n/a         SOL   C

* listed in the valve-city skill, but not confirmed through valve's proxy.
```

Each chain's id was confirmed from the endpoint (`eth_chainId`) before the reads.

Notes:

- **Signing domain (EIP-712 name and version).** A signature only verifies when the facilitator uses the token's
  exact domain. Base, Ethereum, Polygon, and Arbitrum use name `USD Coin` and version `2`. Base Sepolia, Monad,
  and World use name `USDC` and version `2`. These are read from the tokens and match the x402 default table.
  PulseChain uses name `USD Coin from Ethereum` and version `1`. This was proved by recomputing
  `DOMAIN_SEPARATOR` for chain 369. BNB Chain's token has no `DOMAIN_SEPARATOR`. Its symbol is `USDC` and its name
  is `USD Coin`.
- **PulseChain fork copies are a trap.** On 369 and 943, `0xA0b86991…eB48` answers to every check: 6 decimals,
  EIP-3009, and permit. It is the copy of Ethereum's USD Coin that PulseChain's fork duplicated, and it is not
  backed. The only PulseChain USD Coin to accept is the bridged `0x15D3…1f07`. Every chain needs a strict token
  allowlist (section 3.2), not "anything named USDC".
- **PulseChain testnet 943 has no usable USD Coin.** The bridged mainnet token is absent there (no code). The
  explorer search found only the fork copy and look-alikes. For the Permit2 test, valve deploys its own test
  token with `permit` (for example OpenZeppelin `ERC20Permit`, 6 decimals) on 943.
- **The upto proxy is missing on PulseChain 369 and 943.** The deterministic deployer
  `0x4e59b44847b379578588920cA78FbF26c0B4956C` exists on both. So the same bytecode and salt should land at the
  same address. This is unverified until valve tries it. It is needed only for `upto`.
- **The exact proxy bytecode is identical** on Base, Ethereum, and PulseChain (same hash). Permit2 bytecode
  differs on Base because Permit2 stores its chain id at deployment. That is expected.
- **BNB Chain's token is Binance's pegged token, with 18 decimals and no permit.** A buyer must first approve
  Permit2 in a transaction of their own, which needs BNB for gas, or valve must support the
  `erc20ApprovalGasSponsoring` extension. The extension is named in the library, but its behaviour was not read.
  The token is issued by Binance, not Circle, so whether to accept it is an owner decision (section 4).
- **Not checked:** Solana beyond the mint's decimals and owner program (the standard token program). Base and BNB
  Chain through valve's own proxy. Coinbase's `/supported` answer, which needs a Coinbase key. Network ids beyond
  those listed.

## 3. Checklist

### 3.1 Service endpoints and schemes

The protocol is three HTTP endpoints. gib.show's client (`HTTPFacilitatorClient`) calls them at
`<BILLING_FACILITATOR_URL>/verify`, `/settle`, and `/supported`.

- [ ] `GET /supported` answers `{ kinds: [{ x402Version: 2, scheme, network, extra? }], extensions: [...], signers: { "eip155:*": [fee wallet addresses] } }`.
      Network names use the Chain Agnostic Improvement Proposal 2 (CAIP-2) form, for example `eip155:369`. List
      only what valve can settle right now. Drop a chain whose fee wallet is empty.
- [ ] `POST /verify` takes `{ x402Version, paymentPayload, paymentRequirements }` and answers
      `{ isValid, invalidReason?, invalidMessage?, payer? }`. It never sends a transaction.
- [ ] `POST /settle` takes the same body and answers
      `{ success, errorReason?, errorMessage?, payer?, transaction, network, amount? }`.
      `transaction` is the hash.
- [ ] Use the library's error codes (`invalid_exact_evm_nonce_already_used`, `permit2_deadline_expired`, and so
      on), so sites built on the x402 libraries can read them.
- [ ] **`exact` with EIP-3009** (Base, Ethereum, the Coinbase chains). Payload:
      `{ signature, authorization: { from, to, value, validAfter, validBefore, nonce } }`.
      Settle calls `transferWithAuthorization` on the token.
- [ ] **`exact` with Permit2** (PulseChain, BNB Chain, any token without EIP-3009). Payload:
      `{ signature, permit2Authorization: { from, permitted: { token, amount }, spender, nonce, deadline, witness: { to, validAfter } } }`.
      `spender` must be the exact proxy. Settle calls the proxy, which calls Permit2 `permitWitnessTransferFrom`
      and sends the money to `witness.to`.
- [ ] **EIP-2612 gas sponsoring** (`eip2612GasSponsoring` extension). A first-time PulseChain buyer has not
      approved Permit2. The wallet also signs a `permit` for Permit2, and valve settles with the proxy's
      `settleWithPermit`. Without this, every new PulseChain buyer needs PLS for a separate approval. Required
      for PulseChain.
- [ ] **`upto`** (later). The buyer signs a maximum, and the site settles the amount actually used. The Permit2
      witness adds `facilitator`, and only that address can settle. Settle takes the real amount, which must not
      exceed the maximum. The answer's `amount` holds the settled amount. Deploy the upto proxy on PulseChain
      first.
- [ ] Decide whether to build on the library or write it. Recommendation: wrap `x402Facilitator` with
      `ExactEvmScheme` (`@x402/evm/exact/facilitator`) and pin its version. It already does every check below,
      and its `pendingSettlementStore` handles settle retries. Give it a shared store (Postgres or Redis) when
      valve runs more than one copy.
- [ ] Smart-contract wallets: `eip6492AllowedFactories` defaults to empty (off). Keep it off at launch.

### 3.2 Signature verification rules

Verification runs on `/verify`, and again inside `/settle` with fresh chain state.

- [ ] `paymentPayload.accepted` equals `paymentRequirements` field by field: scheme, network, asset, amount,
      payTo, and maxTimeoutSeconds.
- [ ] Network is one valve settles, and matches the chain the signature was made for. The EIP-712 domain
      `chainId` must equal the network's id.
- [ ] Token allowlist per chain. The asset must be exactly the contract in section 2. Refuse fork copies and
      look-alikes.
- [ ] Domain name and version come from valve's allowlist, never from the request's `extra`. A mismatch is
      `invalid_exact_evm_token_name_mismatch` or `invalid_exact_evm_token_version_mismatch`.
- [ ] Amount: the signed value (EIP-3009 `value`, Permit2 `permitted.amount`) equals the required amount exactly.
      Use whole token units as strings, never floating point. Mind 6 against 18 decimals.
- [ ] Receiving address: EIP-3009 `to`, or Permit2 `witness.to`, equals `payTo`. `payTo` must be one of the
      receiving addresses registered for the calling site (section 3.6). Refuse any other.
- [ ] Time window: `validAfter` is at or before now. `validBefore` (Permit2: `deadline`) is after now plus a margin
      long enough to mine, for example 30 seconds on Base and 60 on PulseChain and Ethereum. Refuse windows longer
      than `maxTimeoutSeconds` allows.
- [ ] Signature recovers to `from`, and is canonical (low `s`).
- [ ] Replay: EIP-3009 `authorizationState(from, nonce)` is false. Permit2: the nonce bit is unset in
      `nonceBitmap(from, nonce >> 8)`. Also keep a record of every nonce valve has accepted (section 3.3).
- [ ] Balance: `balanceOf(from)` is at least the amount. Permit2: the payer's allowance to Permit2 covers it, or
      a valid EIP-2612 permit comes with the payload.
- [ ] Simulate the settlement call (`eth_call`) before sending. Set `simulateInSettle: true`.
- [ ] Sanctions screen on `from` and `payTo`, if valve decides to screen (section 3.8).

### 3.3 Settlement

- [ ] Idempotency key: chain, token, `from`, and nonce. Write a row `pending` before sending. A second `/settle`
      for the same key returns the first result, or waits for it. It never sends twice.
- [ ] Send through valve's own endpoint for the chain, from that chain's fee wallet. Manage the account nonce
      locally, one sender queue per wallet, so parallel settles do not collide.
- [ ] Wait for the receipt. Check `status` is 1 and that the token's `Transfer` log pays `payTo` the amount
      (`invalid_exact_evm_transfer_event_mismatch` otherwise). Then answer `success`.
- [ ] Reorg depth. Answer `/settle` on the first receipt. Run a reconciler that marks a settlement final only at
      the chain's `finalized` block tag (about 13 minutes on Ethereum and on PulseChain's own beacon chain;
      minutes on Base once its batch is on Ethereum). If a settled transaction drops out, alert. Do not resend
      automatically, because the signature's time window may have passed.
- [ ] Retries: a send error before broadcast may retry within the time window. After broadcast, never sign a
      second transaction with a new nonce. Only replace the same nonce (fee bump).
- [ ] Stuck transactions: if not mined in N blocks (for example 3 on Base, 6 on PulseChain), resend the same
      nonce with fees raised at least 12.5 percent. Stop at a fee ceiling per chain. If `validBefore` passes
      first, the payment fails. Report it, and leave the nonce unused so the site can ask again.
- [ ] Gas ceiling per chain. Refuse to settle when the gas cost exceeds a set share of the payment. This matters
      on Ethereum, where gas can exceed a small payment.
- [ ] Answer `/settle` within the site's timeout. gib.show records the payment `pending` first, so a late answer
      is recoverable.

### 3.4 Fee wallet key management

- [ ] One fee wallet per chain, so a leak or drain on one chain cannot touch another. The same address on
      several chains is simpler, but shares one key. Decide.
- [ ] Keys live in 1Password, or better in a signer service (a key management service or a separate signer
      process). The facilitator process asks to sign and never holds the raw key. Follow the valve secret rules:
      `op://` references that fail closed, never printed.
- [ ] Hold only gas money: a few days of expected settlements. Revenue never lands in a fee wallet.
- [ ] Low-balance alert per chain at about two days of gas. Auto top-up from a treasury wallet at about one day,
      capped per day. A wallet below its floor drops out of `/supported`.
- [ ] Rotation plan: a new wallet goes into `signers` first, the old one drains, then it is removed.

### 3.5 Receiving addresses (valve-owned)

- [ ] One valve-owned receiving address per chain, held cold (hardware wallet or multi-signature). It is never
      a fee wallet.
- [ ] A site names it as `payTo`. Valve checks `payTo` against that site's registered list.
- [ ] Each address must be able to receive the token. Check it is not a contract that rejects it.
- [ ] Sweeping to the treasury and paying sites their share (if sites are not valve-owned): see section 4.

### 3.6 Authentication and rate limits for calling sites

- [ ] An API key per site, sent as `Authorization: Bearer <key>`. gib.show's client can send it through
      `createAuthHeaders`, which returns headers per path (`verify`, `settle`, `supported`). gib.show does not do
      this today (section 5).
- [ ] Store keys hashed. Allow two live keys per site for rotation.
- [ ] Per-site settings: allowed chains, allowed `payTo` addresses, a maximum amount per payment, and a daily cap.
- [ ] Rate limits per key: verify is cheap, settle spends gas. For example 20 settles a second and 100 verifies a
      second per site at first. Answer 429 with `Retry-After`. The client reads it.
- [ ] Decide whether `/supported` stays public. Coinbase requires a key. Public is harmless.

### 3.7 Monitoring and alerts

- [ ] Metrics per chain and per site: verify counts by result, settle counts by result, settle latency, gas
      spent, and fee wallet balance.
- [ ] Alerts: fee wallet low, settle failure rate over a threshold, a transaction stuck past its bump ceiling, a
      settled transaction lost to a reorg, an endpoint unreachable, and the signer unreachable.
- [ ] Wire into valve's existing Prometheus and Alertmanager. Add a probe that checks `/supported` and the
      Base Sepolia test flow end to end, so "up" means "can settle".
- [ ] Log every settle with site, chain, payer, amount, and hash. Never log keys or full API keys.

### 3.8 Sanctions screening (decision needed)

- [ ] Coinbase screens every payment against the Office of Foreign Assets Control list and its own transaction
      risk checks, and declines matches. Valve does nothing yet. Choose one:
      - screen payer and `payTo` against the Office of Foreign Assets Control list of sanctioned addresses
        (free, published, refreshed daily),
      - buy a screening service (cost per check),
      - or screen nothing, and accept the legal risk for valve and its sites.
- [ ] Whatever is chosen, log the decision and the list version used for each payment.

### 3.9 Accounting

- [ ] Ledger per site: payments settled, amount, chain, hash, gas spent in native coin and in dollars at the
      time.
- [ ] Per-site fee, if valve charges one: count settled transactions per month and bill outside the payment, as
      Coinbase does.
- [ ] If payments land in valve's address for a site that is not valve: track what valve owes each site, and
      pay it out on a schedule.
- [ ] Daily reconciliation: sum of settled payments per chain equals the receiving address's inflow from the
      token's `Transfer` logs.

### 3.10 Testnets and test plan

- [ ] Base Sepolia (84532): EIP-3009 path. Use the Base Sepolia USD Coin from Circle's faucet. Run gib.show's
      top-up against valve's facilitator.
- [ ] PulseChain testnet (943): Permit2 path. Deploy a test token with `permit`. Confirm the exact proxy at
      `0x4020…0001` works (code is present). Test a first-time buyer with EIP-2612 gas sponsoring, and a returning
      buyer with an existing Permit2 allowance.
- [ ] Cases for each path: valid payment; wrong amount; wrong `payTo`; wrong token (the fork copy on 943); expired
      `validBefore`; `validAfter` in the future; reused nonce; payer without balance; two `/settle` calls at once
      for one nonce (exactly one transaction); a settle that gets stuck and is fee-bumped; fee wallet empty (chain
      leaves `/supported`); a wrong API key (401); over the rate limit (429).
- [ ] Run the same suite against Coinbase's facilitator on Base Sepolia, to prove valve's answers match in shape.

### 3.11 Rollout order

1. [ ] Base Sepolia, then Base, with EIP-3009. Simplest path, and Coinbase is a fallback.
2. [ ] PulseChain testnet 943, then PulseChain 369, with Permit2 and EIP-2612 gas sponsoring. This is the chain
       only valve can serve.
3. [ ] Ethereum 1 (EIP-3009). Add the gas ceiling first.
4. [ ] BNB Chain 56 (Permit2, no permit), only if the owner accepts Binance's token.
5. [ ] Polygon, Arbitrum, Monad, and World (EIP-3009), if valve adds endpoints for them.
6. [ ] Solana, a separate implementation (`@x402/svm`), last.
7. [ ] `upto`, after the upto proxy is on PulseChain.

## 4. Open decisions for the owner

```
Decision                         Options                               Cost                    Risk
Who receives payments            valve address / each site's own       none                    valve address: valve holds other sites' money (money transmitter questions)
Sanctions screening              OFAC list / paid service / none       free / per check / none none: legal exposure; list: misses risky but unlisted
Fee to sites                     none / $0.001 per settle / %          lost revenue / billing  none: gas on Ethereum unpaid
BNB Chain token                  accept Binance-Peg / skip             none                    not Circle-issued; 18 decimals; buyer needs approval gas
Fee wallet layout                one per chain / one shared address    more keys / one key     shared: one leak drains every chain
Key custody                      1Password / signer service            low / build effort      1Password: key sits in the process memory
Ethereum mainnet                 support / skip                        gas per settle ($)      a small payment can cost more gas than it is worth
Coinbase as fallback             keep keys / drop                      Coinbase account        dropped: Base outage has no backup
Library or own code              wrap @x402/evm / write                low / weeks             wrap: follows upstream releases; own: new bugs
```

- "OFAC" in the table is the Office of Foreign Assets Control.
- Recommendations: valve receives for gib.show only (both are the owner's). Decide before onboarding outside
  sites. Screen against the free list. Charge no fee at first. Skip BNB Chain until asked. Use one wallet per
  chain with a signer service. Wrap the library. Keep Coinbase on Base until valve's Base path has run cleanly
  for a month.

## 5. What gib.show already has, and how it switches

Already in gib.show (`packages/server/src/billing/`, docs `self-hosting/billing.md`):

- `BILLING_FACILITATOR_URL` names the facilitator. The default on `base-sepolia` is `https://x402.org/facilitator`.
  It is required on `base`.
- `BILLING_NETWORK` accepts only `base-sepolia` (84532) and `base` (8453). Any other value stops the server.
- `BILLING_PAY_TO` is the receiving address, so it becomes valve's Base address.
- The top-up route (`top-up.ts`) registers `ExactEvmScheme` from `@x402/evm/exact/server`, with a dollar price.
  The library turns that into the default asset for the network.
- A payment is recorded `pending` before settlement. `start:billing apply` resolves leftovers by reading
  `authorizationState` (EIP-3009 only).

Switch steps:

- [ ] **Base, no code change:** set `BILLING_FACILITATOR_URL=https://<valve facilitator>` and
      `BILLING_PAY_TO=<valve Base address>`. This works only while valve's facilitator needs no API key.
- [ ] **API key:** add `BILLING_FACILITATOR_API_KEY` (environment only, secret) and pass `createAuthHeaders`
      to `HTTPFacilitatorClient` in `server/billing/index.ts`, returning a bearer header for `verify`, `settle`,
      and `supported`. Small change, with a test.
- [ ] **Coinbase stopgap:** Coinbase's facilitator needs signed Coinbase Developer Platform API keys
      (`createCdpFacilitatorClient`), not a plain URL. If gib.show goes live on Base before valve, add that
      client as a second option.
- [ ] **PulseChain:** add `pulsechain` (369) and `pulsechain-testnet` (943) to `BILLING_NETWORK`. Give the route
      an explicit price for those networks: asset `0x15D3…1f07`, amount in 6-decimal units, and `extra`
      `{ name: "USD Coin from Ethereum", version: "1", assetTransferMethod: "permit2", supportsEip2612: true }`.
      The library's default asset table has no PulseChain entry, so a dollar price fails there.
- [ ] **Reconciliation for Permit2:** `start:billing apply` must read Permit2 `nonceBitmap(owner, wordPos)` for
      Permit2 payments, not `authorizationState`.
- [ ] **More than one network at once** (later): list several entries in `accepts`, so a buyer picks Base or
      PulseChain.
