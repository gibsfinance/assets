---
title: Account and billing
description: Sign in with a wallet, read the session and the credit ledger, and buy account credit through an x402 payment.
sidebar:
  order: 15
---

The `/account` routes sign a person in with a wallet and show their credit. The `/billing/top-up` route sells credit through an x402 payment. Every answer on these routes is `Cache-Control: no-store`. Billing is off unless the operator sets `BILLING_PAY_TO`; see [Billing and account credit](/self-hosting/billing/).

## Sign in

Signing in is two requests. The wallet signs the message the server gives it.

### `GET /account/nonce`

Returns a single-use nonce and the message the wallet must sign. The message names the domain the operator set in `ROOT_URI`.

### `POST /account/sign-in`

Send the signed message and its signature. A correct signature starts a session.

- `400` when `message` or `signature` is missing.
- `401` with `sign-in refused` when the signature, the nonce or the domain does not check out.
- On success, the server sends a `Set-Cookie` header for the session cookie, `gib_session`.

## Session

### `GET /account/session`

Returns `walletAddress`, the signed-in account. With no session it gets `401` with `not signed in`.

### `POST /account/sign-out`

Ends the session on the server and sends a `Set-Cookie` header that clears the cookie.

## Credit ledger

### `GET /account/ledger`

Returns the signed-in account as `walletAddress`, its balance as `balanceMicroDollars`, and its credit rows as `rows`. Each top-up adds one row. A request with no session gets `401` with `not signed in`.

## Buy credit

### `POST /billing/top-up?amount=<dollars>`

`amount` is a number of dollars from `1` to `1000`, with at most two decimal places. For example, `amount=5` buys five dollars of credit, and `amount=5.25` buys five dollars and twenty-five cents. The route checks, in order:

1. Billing is on. Otherwise `503` with `billing is off`.
2. The amount is valid. Otherwise `400`.
3. The caller has a session. Otherwise `401` with `not signed in`, and no payment is asked for.
4. The payment. Otherwise the x402 answer.

The payment flow:

1. Send the request with no payment. The server answers `402` with a `payment-required` header that names the price, the network and the pay-to address.
2. The wallet signs a payment for that price and sends the request again with a `PAYMENT-SIGNATURE` header.
3. The server verifies the payment and settles it through the facilitator. On success it credits the account that is signed in, never the wallet that paid, and answers `200`:

```json
{
  "credited": true,
  "walletAddress": "0x…",
  "amountMicroDollars": 5000000,
  "chain": "eip155:84532",
  "transactionHash": "0x…"
}
```

Amounts are in micro-dollars: one dollar is `1000000`.

Other answers:

- `400` with `payment has no authorization` when the signature header does not decode, or names no payer and nonce.
- `402` with the x402 answer when the payment is refused, or when settlement fails. Nothing is credited.
- `200` with `credited: false` when the same payment is sent again. It is credited once.
- `409` when the payment was made by a different account, or its authorisation expired.
- `500` with `payment settled but the credit is not written yet` when the money moved but the ledger write failed after every retry. The body still carries the transaction hash. Keep it: the operator resolves the row with `start:billing apply`.
- `503` with `payment not made: nothing was charged` when the payment could not be recorded before settlement, so nothing was charged. Also `503` with `payment service unavailable` when the facilitator cannot be reached.
