---
title: Feature map
description: Every user-visible feature of gib.show, where its code lives, which automated checks prove it, and how to check it by hand on a deployed instance.
sidebar:
  order: 12
---

Use this page to validate a change. Find the feature area your change touches, run its automated checks, then do its manual check on a deployed instance. The examples use `https://gib.show` (production). For staging, use `https://staging.gib.show`.

Every repository path in backticks on this page is checked by `yarn workspace docs run check`, which the `docs` job in continuous integration runs. A rename that leaves this map pointing at a missing file fails that job. (The Docker image build does not run it, because the image holds only part of the repository.)

Two commands cover most areas:

- `yarn smoke` (root) checks the deployed endpoints. Use `yarn smoke:production` for `https://gib.show`.
- `yarn workspace ui run test:journeys` drives the interface through user journeys. Set `BASE_URL=https://gib.show` to run them against a deployed interface.

Each area lists:

- **Users see:** what a visitor or account holder gets.
- **Code:** where the feature lives.
- **Automated checks:** the test files, the smoke probes, and the journey tests that prove it.
- **Manual check:** one step on a deployed instance, with the expected answer.
- **Screenshot:** the billing journey or visual regression step, when one exists.

## 1. Token logo images by address

- **Users see:** a logo for a token at `/image/:chainId/:address`. A file type comes from the extension (`.webp`) or `?as=webp`. `?width=` resizes. `?only=vector` keeps vector files only.
- **Code:** `packages/server/src/server/image/handlers.ts`, `packages/server/src/server/image/resize.ts`, `packages/server/src/server/image/index.ts`, `packages/server/src/server/image/headers.ts`.
- **Automated checks:** `packages/server/src/server/image/handlers.test.ts`, `packages/server/src/server/image/resize.test.ts`, `packages/server/src/server/image/resize.svg.test.ts`, `packages/server/src/server/image/handlers.express.test.ts`, `packages/server/src/image-format.test.ts`, `packages/server/test/canonical-image.test.ts`. Smoke: `scripts/smoke-test.mjs` probes "token image", "extension form", "query conversion", "resize", "vector only", "ordered image", "fallback route", and "unknown token".
- **Manual check:** open `https://gib.show/image/eip155-1/0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48?width=32`. Expect an image type (`image/...`), and the response carries `link` and `x-license` headers. Open the same address with `.webp` added after the address. Expect `image/webp`.
- **Screenshot:** none.

## 2. Plates behind a logo

- **Users see:** a coloured disc or rounded shape behind a logo, set with `?bg=ffffff&shape=circle` (or `shape=rounded`). `?contrast=dark` adds a plate only when the logo would not show on the page tone.
- **Code:** `packages/server/src/server/image/plate.ts`, `packages/server/src/server/image/concurrency-gate.ts`, `packages/server/src/server/image/rate-limit.ts`, `packages/server/src/server/image/client-address.ts`.
- **Automated checks:** `packages/server/src/server/image/plate.test.ts`, `packages/server/src/server/image/resize.plate.test.ts`, `packages/server/src/server/image/resize.plate-hardening.test.ts`, `packages/server/src/server/image/rate-limit.test.ts`, `packages/server/src/server/image/rate-limit.cost.test.ts`, `packages/server/src/server/image/concurrency-gate.test.ts`, `packages/server/src/server/image/client-address.test.ts`. Smoke: "plated vector", "plated pixels", "contrast", "plated lifetime", and "malformed plate colour" (expects 400).
- **Manual check:** open `https://gib.show/image/eip155-1?bg=ffffff&shape=rounded`. Expect an `image/svg+xml` answer whose body includes `fill="#ffffff"`. Open `https://gib.show/image/eip155-1?bg=not-a-colour`. Expect 400.
- **Screenshot:** none.

## 3. Sprite sheets

- **Users see:** one image holding a list's logos, plus a manifest of where each logo sits and a style sheet that places them.
- **Code:** `packages/server/src/server/image/sprite.ts`, `packages/server/src/server/image/sprite-budget.ts`, `packages/sdk/src/sprite-layout.ts`, `packages/react/src/sprite-icon.tsx`.
- **Automated checks:** `packages/server/src/server/image/sprite.test.ts`, `packages/server/src/server/image/sprite-budget.test.ts`, `packages/server/src/server/openapi-sprite.test.ts`, `packages/server/test/sprite-list-version.test.ts`, `packages/server/test/sprite-chain-filter.test.ts`, `packages/sdk/src/sprite-layout.test.ts`, `packages/sdk/src/sprite.test.ts`, `packages/react/src/sprite-icon.test.tsx`. Smoke: "sprite manifest", "sprite plated sheet", "sprite bad gap", "sprite stale layout", "sprite stylesheet", and "sprite sheet at the manifest version".
- **Manual check:** open `https://gib.show/sprite/piteas/exchange?size=32&cols=10&limit=20`. Expect a JSON manifest that names a sheet and a style sheet.
- **Screenshot:** none.

## 4. Link-mode logos and sanitizing

- **Users see:** a logo for a token that a list names by web address only (no stored file). The server fetches it, checks it, and stores it. An unsafe vector file is cleaned, or refused. A visitor sees the logo or none.
- **Code:** `packages/server/src/server/image/remote-image.ts`, `packages/server/src/server/image/sanitizer-pool.ts`, `packages/server/src/server/image/sanitize-job.ts`, `packages/server/src/sanitize.ts`, `packages/server/src/svg-sanitize.ts`, `packages/server/src/svg-raster-embed.ts`, `packages/server/src/untrusted-input.ts`.
- **Automated checks:** `packages/server/src/server/image/remote-image.test.ts`, `packages/server/src/server/image/remote-image.vector-cap.test.ts`, `packages/server/src/server/image/sanitizer-pool.test.ts`, `packages/server/src/server/image/sanitizer-pool.plain-node.test.ts`, `packages/server/src/server/image/sanitize-job.test.ts`, `packages/server/src/sanitize.test.ts`, `packages/server/src/svg-sanitize.test.ts`, `packages/server/src/svg-sanitize.raster-embed.test.ts`, `packages/server/src/svg-raster-embed.test.ts`, `packages/server/src/untrusted-input.test.ts`. Smoke: none.
- **Manual check:** run `curl -sI https://gib.show/image/eip155-1/0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48`. Expect the headers `Content-Security-Policy: default-src 'none'; img-src data:; style-src 'unsafe-inline'; sandbox` and `X-Content-Type-Options: nosniff` on the image answer.
- **Screenshot:** none.

## 5. Token lists

- **Users see:** a JSON token list for each provider and list, for example `/list/coingecko-top-tokens/top-tokens-56`. The list index is at `/list`.
- **Code:** `packages/server/src/server/list/index.ts`, `packages/server/src/server/list/handlers.ts`, `packages/server/src/server/list/utils.ts`, `packages/server/src/db/index.ts` (the `applyOrder` query), `packages/server/src/db/sync-order.ts`, `packages/server/src/collect/collectable-order.ts`.
- **Automated checks:** `packages/server/src/server/list/handlers.test.ts`, `packages/server/src/server/list/index.test.ts`, `packages/server/src/server/list/ranking.test.ts`, `packages/server/src/server/list/logo-addresses.test.ts`, `packages/server/src/db/index.order.test.ts`, `packages/server/src/db/sync-order.test.ts`, `packages/server/test/list.test.ts`, `packages/server/test/tokens-by-chain.test.ts`. Smoke: `packages/server/src/bin/smoke.ts` probes `/list` and `/list/tokens/<chain>` (run with `yarn workspace server run smoke`); `scripts/smoke-test.mjs` reads a list and its sprite.
- **Manual check:** open `https://gib.show/list`. Expect 200 and JSON. Open `https://gib.show/list/coingecko-top-tokens/top-tokens-56`. Expect a non-empty token list.
- **Screenshot:** none.

## 6. Token search

- **Users see:** a search across chains at `/list/search?q=`. A common name such as `usdc` returns USD Coin among the answers, and no bridged token on an obscure chain comes first. An empty query is refused.
- **Code:** `packages/server/src/db/search.ts`, `packages/server/src/db/index.ts` (the `searchTokens` function), `packages/server/drizzle/`, `packages/ui/src/lib/hooks/useTokenSearch.ts`, `packages/ui/src/lib/utils/token-search.ts`, `packages/ui/src/lib/components/TokenSearch.tsx`.
- **Automated checks:** `packages/server/src/db/search.test.ts`, `packages/server/src/db/index.token.test.ts`, `packages/ui/src/lib/utils/token-search.test.ts`, `packages/ui/src/lib/hooks/useTokenSearch.test.ts`, `packages/ui/src/lib/components/TokenSearch.test.tsx`. Smoke: "search" (`/list/search?q=usdc`) and "empty search" (expects 400). Journey: `packages/ui/e2e/user-journeys.spec.ts`, test "find a token by network and search".
- **Manual check:** open `https://gib.show/list/search?q=usdc`. Expect 200 and JSON that includes USD Coin. Open `https://gib.show/list/search?q=`. Expect 400.
- **Screenshot:** none.

## 7. List management and submissions

- **Users see:** in the Studio, an editor that imports a published list, edits its tokens, and uploads an image. The server takes list and image submissions.
- **Code:** `packages/server/src/server/submissions.ts`, `packages/server/src/server/image-submit.ts`, `packages/ui/src/lib/components/ListEditor.tsx`, `packages/ui/src/lib/contexts/ListEditorContext.tsx`, `packages/ui/src/lib/utils/token-list-import.ts`, `packages/ui/src/lib/hooks/useLocalLists.ts`, `packages/ui/src/lib/components/ImageUpload.tsx`.
- **Automated checks:** `packages/server/src/server/submissions.test.ts`, `packages/server/src/server/image-submit.test.ts`, `packages/ui/src/lib/components/ListEditor.test.tsx`, `packages/ui/src/lib/contexts/ListEditorContext.test.tsx`, `packages/ui/src/lib/utils/token-list-import.test.ts`, `packages/ui/src/lib/hooks/useLocalLists.test.ts`, `packages/ui/src/lib/components/ImageUpload.test.tsx`. Journey: `packages/ui/e2e/user-journeys.spec.ts`, test "import a published list into the editor". Smoke: none.
- **Manual check:** open `https://gib.show/#/studio`, open the list editor, and import a published list by its name. Expect its tokens in the editor. Send an image that is not a valid image to `/api/images/submit`. Expect 400.
- **Screenshot:** none.

## 8. Studio interface

- **Users see:** at `/#/studio`, a token browser by network, a configurator for the badge and code, and a copy button. A shared link restores the chosen token.
- **Code:** `packages/ui/src/lib/pages/Studio.tsx`, `packages/ui/src/lib/pages/load-studio.ts`, `packages/ui/src/lib/components/StudioBrowser.tsx`, `packages/ui/src/lib/contexts/StudioContext.tsx`, `packages/ui/src/lib/components/StudioConfigurator.tsx`, `packages/ui/src/lib/components/BadgeConfigurator.tsx`, `packages/ui/src/lib/components/CodeOutput.tsx`, `packages/ui/src/lib/utils/code-output.ts`.
- **Automated checks:** `packages/ui/src/lib/pages/Studio.test.tsx`, `packages/ui/src/lib/components/StudioBrowser.test.tsx`, `packages/ui/src/lib/components/StudioConfigurator.test.tsx`, `packages/ui/src/lib/components/BadgeConfigurator.test.tsx`, `packages/ui/src/lib/contexts/StudioContext.test.tsx`, `packages/ui/src/lib/components/CodeOutput.test.tsx`, `packages/ui/src/lib/components/CodeOutput.browser.test.tsx`, `packages/ui/src/lib/utils/code-output.test.ts`. Journey: `packages/ui/e2e/user-journeys.spec.ts`, tests "find a token by network and search", "a shared link restores its token", and "copied code and address name the chosen token". Visual regression: `packages/ui/e2e/visual-regression.spec.ts`.
- **Manual check:** open `https://gib.show/#/studio?chain=eip155-1&token=0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48`. Expect USD Coin selected. Press the copy button. Expect the copied code to name USD Coin.
- **Screenshot:** visual regression snapshots in `packages/ui/e2e/snapshots/`, for example `Studio-page-light-mode---empty-state`.

## 9. NFT item images

- **Users see:** a picture of one item at `/image/:chainId/:address/:tokenNumber`, and a picture of the collection at `/image/:chainId/:address`. The server reads the standard (ERC-721, ERC-1155, or ERC-404) and the item's metadata.
- **Code:** `packages/server/src/server/image/item-handlers.ts`, `packages/server/src/item-image/solana-item.ts`, `packages/server/src/collect/solana-metadata-image.ts`, `packages/server/src/item-image/standards.ts`, `packages/server/src/item-image/known-collections.ts`, `packages/server/src/item-image/item-store.ts`, `packages/server/src/item-image/invalidation-pass.ts`, `packages/server/src/item-image/invalidation-events.ts`, `packages/server/src/item-image/follow.ts`, `packages/server/src/item-image/follow-pass.ts`, `packages/server/src/item-image/follow-config.ts`, `packages/server/src/item-image/follow-storage.ts`, `packages/server/src/bin/item-store.ts`.
- **Automated checks:** `packages/server/src/server/image/item-handlers.test.ts`, `packages/server/src/item-image/standards.test.ts`, `packages/server/src/item-image/known-collections.test.ts`, `packages/server/src/item-image/item-image.test.ts`, `packages/server/src/item-image/item-metadata.test.ts`, `packages/server/src/item-image/token-number.test.ts`, `packages/server/src/item-image/picture-format.test.ts`, `packages/server/src/item-image/item-store.test.ts`, `packages/server/src/item-image/item-store.database.test.ts`, `packages/server/src/item-image/item-store-command.test.ts`, `packages/server/src/item-image/invalidation-pass.test.ts`, `packages/server/src/item-image/invalidation-events.test.ts`, `packages/server/src/item-image/follow.test.ts`, `packages/server/src/item-image/follow-pass.test.ts`, `packages/server/src/item-image/follow-config.test.ts`, `packages/server/src/item-image/follow-storage.test.ts`, `packages/server/src/item-image/follow-storage.database.test.ts`, `packages/server/src/item-image/solana-item.test.ts`. Smoke: none. Journey: none.
- **Manual check:** pick an item in a collection on a configured chain. Open `https://gib.show/image/<chainId>/<collection>/<tokenNumber>`. Expect a picture (`image/...`). For an item that does not exist, expect a not-found answer. On the server, run `yarn workspace server run start:item-store list`. Expect each pin with its source, and a configured contract marked as such.
- **Screenshot:** none.

## 10. Account dashboard and sign-in

- **Users see:** at `/#/account`, a sign-in panel when signed out. Once signed in, a dashboard with the balance, pinned contracts, and the ledger.
- **Code:** `packages/ui/src/lib/pages/Account.tsx`, `packages/ui/src/lib/components/SignInPanel.tsx`, `packages/ui/src/lib/components/OverviewPanel.tsx`, `packages/ui/src/lib/account/wallet.ts`, `packages/ui/src/lib/account/account-api.ts`, `packages/server/src/billing/sign-in.ts`, `packages/server/src/server/account/index.ts`, `packages/server/src/server/account/session-wallet.ts`.
- **Automated checks:** `packages/ui/src/lib/pages/Account.test.tsx`, `packages/ui/src/lib/components/SignInPanel.test.tsx`, `packages/ui/src/lib/components/OverviewPanel.test.tsx`, `packages/ui/src/lib/account/wallet.test.ts`, `packages/ui/src/lib/account/wallet-switch.test.ts`, `packages/ui/src/lib/account/account-api.test.ts`, `packages/server/src/billing/sign-in.test.ts`, `packages/server/src/server/account/index.test.ts`. Journey: `packages/ui/e2e/billing/billing-journey.spec.ts`, steps 01 to 02 and 07 to 08.
- **Manual check:** open `https://gib.show/#/account` signed out. Expect the sign-in panel and no balance. Signing in needs a wallet you control.
- **Screenshot:** `01-signed-out`, `02-signed-in`, `07-dashboard`, `08-dashboard-390`, written to the billing journey's screenshot folder, which the journey creates on each run.

## 11. Top-up with x402 payments

- **Users see:** a top-up form on the Account page. The visitor picks a network and an amount, then pays with x402. The balance rises once the payment settles.
- **Code:** `packages/server/src/billing/top-up.ts`, `packages/server/src/billing/facilitator.ts`, `packages/server/src/billing/pending-credit.ts`, `packages/server/src/billing/postgres-store.ts`, `packages/server/src/billing/settings.ts`, `packages/server/src/server/billing/index.ts`, `packages/ui/src/lib/components/TopUpForm.tsx`.
- **Automated checks:** `packages/server/src/billing/top-up.test.ts`, `packages/server/src/billing/facilitator.test.ts`, `packages/server/src/billing/pending-credit.test.ts`, `packages/server/src/billing/postgres-store.test.ts`, `packages/server/src/billing/postgres-store.database.test.ts`, `packages/server/src/server/billing/index.test.ts`, `packages/server/src/server/billing/payments.test.ts`, `packages/ui/src/lib/components/TopUpForm.test.tsx`. Journey: `packages/ui/e2e/billing/billing-journey.spec.ts`, step 03. The journey uses a fake facilitator. Smoke: none.
- **Manual check:** with billing off (no `BILLING_PAY_TO` set), `/billing/top-up` answers 503. With billing on, open `https://gib.show/#/account` and expect the top-up form.
- **Screenshot:** `03-top-up`.

## 12. Pinned contracts and contract preview

- **Users see:** the visitor enters a contract address. The preview shows the standard (for example ERC-721) and enables a "Pin for ... a day" button. Pinning adds the contract to the pinned list and takes one first-day charge.
- **Code:** `packages/server/src/billing/pins.ts`, `packages/server/src/billing/pin-store.ts`, `packages/server/src/billing/pin-chain.ts`, `packages/server/src/server/account/pins.ts`, `packages/ui/src/lib/components/PinnedContracts.tsx`, `packages/ui/src/lib/components/AddContractForm.tsx`, `packages/ui/src/lib/account/pins-api.ts`, `packages/ui/src/lib/utils/pins.ts`.
- **Automated checks:** `packages/server/src/billing/pins.test.ts`, `packages/server/src/billing/pin-store.test.ts`, `packages/server/src/billing/pin-store.database.test.ts`, `packages/server/src/billing/pin-chain.test.ts`, `packages/server/src/server/account/pins.test.ts`, `packages/ui/src/lib/components/PinnedContracts.test.tsx`, `packages/ui/src/lib/components/AddContractForm.test.tsx`, `packages/ui/src/lib/account/pins-api.test.ts`, `packages/ui/src/lib/utils/pins.test.ts`. Journey: `packages/ui/e2e/billing/billing-journey.spec.ts`, steps 04 and 05. The journey runs against a chain stub on a test network. Smoke: none.
- **Manual check:** signed in at `https://gib.show/#/account`, enter a collection contract address on a test network. Expect its standard and an enabled "Pin for ... a day" button.
- **Screenshot:** `04-preview`, `05-pinned`.

## 13. Daily charge and ledger

- **Users see:** each pinned contract charges one day's cost from the balance. The ledger lists each charge and the balance. Running the daily job again on the same day charges nothing.
- **Code:** `packages/server/src/billing/daily-charge.ts`, `packages/server/src/billing/charge.ts`, `packages/server/src/billing/pending-command.ts`, `packages/server/src/bin/billing.ts`, `packages/ui/src/lib/components/LedgerTable.tsx`, `packages/ui/src/lib/components/SpendChart.tsx`, `packages/ui/src/lib/utils/spend-chart.ts`.
- **Automated checks:** `packages/server/src/billing/daily-charge.test.ts`, `packages/server/src/billing/charge.test.ts`, `packages/server/src/billing/pending-command.test.ts`, `packages/ui/src/lib/components/LedgerTable.test.tsx`, `packages/ui/src/lib/components/SpendChart.test.tsx`, `packages/ui/src/lib/utils/spend-chart.test.ts`. Journey: `packages/ui/e2e/billing/billing-journey.spec.ts`, step 06. The step runs the daily charge job and expects "daily charge: 0 account(s) charged". Smoke: none.
- **Manual check:** on the Account page, after a pin, expect one charge row in the ledger with the balance reduced by the pin's daily cost. On the server, run `yarn workspace server run start:billing list`. Expect the pending items, and no changes.
- **Screenshot:** `06-daily-charge-again`, `07-dashboard`.

## 14. Networks, billing settings, and the facilitator

- **Users see:** network menus on the top-up form and the pin preview. The chain list is at `/networks`.
- **Code:** `packages/server/src/billing/settings.ts`, `packages/server/src/billing/facilitator.ts`, `packages/server/src/server/networks/index.ts`, `packages/ui/src/lib/components/NetworkSelect.tsx`, `packages/ui/src/lib/components/ChainMenu.tsx`.
- **Automated checks:** `packages/server/src/billing/settings.test.ts`, `packages/server/src/billing/facilitator.test.ts`, `packages/server/src/server/networks/index.test.ts`, `packages/server/test/networks.test.ts`, `packages/ui/src/lib/components/NetworkSelect.test.tsx`, `packages/ui/src/lib/components/ChainMenu.test.tsx`. Smoke: "networks" and "json lacks image headers" on `/networks`.
- **Manual check:** open `https://gib.show/networks`. Expect 200 and JSON. The facilitator key is never shown on any page. Check its setting on the server only.
- **Screenshot:** none.

## 15. IPFS publishing

- **Users see:** a token list and its logos can be read from the InterPlanetary File System by content identifier at `/ipfs/:cid`. The index at `/list/:provider/:list/ipfs` names the newest pinned snapshot and the notice.
- **Code:** `packages/server/src/ipfs/publish-lists.ts`, `packages/server/src/ipfs/publish-images.ts`, `packages/server/src/ipfs/publish-command.ts`, `packages/server/src/ipfs/after-collection.ts`, `packages/server/src/ipfs/publish-lock.ts`, `packages/server/src/ipfs/pin-name.ts`, `packages/server/src/ipfs/cid.ts`, `packages/server/src/ipfs/pacer.ts`, `packages/server/src/ipfs/serve.ts`, `packages/server/src/ipfs/unpin-orphans.ts`, `packages/server/src/server/list/ipfs-snapshot.ts`, `packages/server/src/server/image/ipfs-notice.ts`, `packages/server/src/image-store/ipfs.ts`, `packages/server/src/bin/ipfs.ts`.
- **Automated checks:** `packages/server/src/ipfs/after-collection.test.ts`, `packages/server/src/ipfs/cid.test.ts`, `packages/server/src/ipfs/pacer.test.ts`, `packages/server/src/ipfs/pin-name.test.ts`, `packages/server/src/ipfs/publish-command.test.ts`, `packages/server/src/ipfs/publish-images.test.ts`, `packages/server/src/ipfs/publish-lists.test.ts`, `packages/server/src/ipfs/publish-lock.test.ts`, `packages/server/src/ipfs/publish-lock-postgres.test.ts`, `packages/server/src/ipfs/publish-notice.test.ts`, `packages/server/src/ipfs/publish-repository.test.ts`, `packages/server/src/ipfs/published-image-cids.test.ts`, `packages/server/src/ipfs/serve.test.ts`, `packages/server/src/ipfs/settings.test.ts`, `packages/server/src/ipfs/unpin-orphans.test.ts`, `packages/server/src/server/list/ipfs-snapshot.test.ts`, `packages/server/src/server/list/ipfs-index.test.ts`, `packages/server/src/server/image/ipfs-notice.test.ts`, `packages/server/src/image-store/ipfs.test.ts`, `packages/server/test/ipfs-publish-lock.test.ts`. Smoke: "ipfs snapshot digest" in `scripts/smoke-test.mjs` reads `/list/coingecko-top-tokens/top-tokens-1/ipfs`, then `/ipfs/<cid>`.
- **Manual check:** open `https://gib.show/list/coingecko-top-tokens/top-tokens-1/ipfs`. Expect JSON with a `cid`. Open `https://gib.show/ipfs/<that cid>`. Expect 200.
- **Screenshot:** none.

## 16. IPFS gateway scoring

- **Users see:** nothing directly. Fetches of InterPlanetary File System content try the fastest working gateway first, and a failing gateway rests for a while.
- **Code:** `packages/utils/src/gateway-score.ts`, `packages/utils/src/fetch.ts`, `packages/server/src/db/gateway-scores.ts`, `packages/server/src/bin/collect.ts`.
- **Automated checks:** `packages/utils/src/gateway-score.test.ts`, `packages/utils/src/fetch.test.ts`, `packages/utils/src/fetch-gateway-window.test.ts`, `packages/server/src/db/gateway-scores.test.ts`. Smoke: none.
- **Manual check:** none on the live site. On the server, read the `ipfs_gateway_score` table. Expect one row for each configured gateway.
- **Screenshot:** none.

## 17. Collectors

Each collector reads one source and files a list. Each has unit tests with recorded responses. Collection runs on the server with `yarn workspace server run start:collect`. For any list, open `https://gib.show/list/<provider>/<list>` and expect a non-empty token list.

- **coingecko-top-tokens:** ranks the top tokens for each chain. Code: `packages/server/src/collect/coingecko-top-tokens.ts`. Tests: `packages/server/src/collect/coingecko-top-tokens.test.ts`, `packages/server/src/collect/coingecko-client.test.ts`, `packages/server/src/collect/coingecko-top-tokens-select.test.ts`, `packages/server/src/collect/coingecko-top-tokens-settings.test.ts`. Manual: `https://gib.show/list/coingecko-top-tokens/top-tokens-56`.
- **coingecko:** the full collector, with unranked lists. Code: `packages/server/src/collect/coingecko.ts`. Tests: `packages/server/src/collect/coingecko.test.ts`, `packages/server/src/collect/coingecko-platforms.test.ts`.
- **solana-metadata:** stores the logo each Solana issuer names. Code: `packages/server/src/collect/solana-metadata.ts`. Tests: `packages/server/src/collect/solana-metadata.test.ts`, `packages/server/src/collect/solana-metadata-parse.test.ts`, `packages/server/src/collect/solana-metadata-image.test.ts`, `packages/server/src/collect/solana-metadata-settings.test.ts`, `packages/server/src/collect/solana-rpc.test.ts`. Manual: `https://gib.show/list/solana-metadata/issuer-metadata`.
- **etherscan:** token details from the Etherscan API, for tokens other lists already rank. Code: `packages/server/src/collect/etherscan.ts`. Tests: `packages/server/src/collect/etherscan.test.ts`, `packages/server/src/collect/etherscan-client.test.ts`, `packages/server/src/collect/etherscan-capability.test.ts`, `packages/server/src/collect/etherscan-response.test.ts`, `packages/server/src/collect/etherscan-command.test.ts`. Manual: `yarn workspace server run start:etherscan check` prints what the key can use.
- **jupiter:** Solana tokens from the Jupiter feed. Code: `packages/server/src/collect/jupiter.ts`. Tests: `packages/server/src/collect/jupiter.test.ts`, `packages/server/src/collect/jupiter-parse.test.ts`, `packages/server/src/collect/list-membership.test.ts`.
- **ethereum-lists:** the vendored Ethereum token lists. Code: `packages/server/src/collect/ethereum-lists.ts`. Test: `packages/server/src/collect/ethereum-lists.test.ts`.
- **trustwallet:** artwork from the Trust Wallet repository. Code: `packages/server/src/collect/trustwallet.ts`. Tests: `packages/server/src/collect/trustwallet.test.ts`, `packages/server/src/collect/trustwallet-network-args.test.ts`.
- **smoldapp:** artwork from the Smoldapp repository. Code: `packages/server/src/collect/smoldapp.ts`. Test: `packages/server/src/collect/smoldapp.test.ts`.
- **pls369:** tokens on PulseChain. Code: `packages/server/src/collect/pls369.ts`. Test: `packages/server/src/collect/pls369.test.ts`.
- **Order and runner:** the pass order is in `packages/server/src/collect/collectable-order.ts` (tests: `packages/server/src/collect/collectable-order.test.ts`). The entry point is `packages/server/src/bin/collect.ts`.

Screenshot: none. Automated checks for collectors run only as unit tests. Smoke: none.

## 18. Image store adapters and operator commands

- **Users see:** nothing directly. Image bytes sit in a local directory, an S3-style bucket, Google Cloud Storage, Azure Blob Storage, IPFS, or a mix of them.
- **Code:** `packages/server/src/image-store/store-config.ts`, `packages/server/src/image-store/local.ts`, `packages/server/src/image-store/s3.ts`, `packages/server/src/image-store/sigv4.ts`, `packages/server/src/image-store/gcs.ts`, `packages/server/src/image-store/azure.ts`, `packages/server/src/image-store/ipfs.ts`, `packages/server/src/image-store/composite.ts`, `packages/server/src/image-store/object-blob-store.ts`, `packages/server/src/image-store/cid-index.ts`, `packages/server/src/image-store/image-bytes.ts`, `packages/server/src/image-store/copy.ts`, `packages/server/src/image-store/resanitize.ts`, `packages/server/src/image-store/garbage-collection.ts`, `packages/server/src/bin/images.ts`.
- **Automated checks:** unit tests in `packages/server/src/image-store/` (for example `packages/server/src/image-store/index.test.ts`, `packages/server/src/image-store/local.contract.test.ts`, `packages/server/src/image-store/composite.test.ts`, `packages/server/src/image-store/copy.test.ts`, `packages/server/src/image-store/garbage-collection.test.ts`, `packages/server/src/image-store/resanitize.test.ts`, `packages/server/src/image-store/images-command.test.ts`). The shared rules run from `packages/server/src/image-store/__testing__/blob-store-contract.ts`. Emulator suites (`packages/server/src/image-store/s3.emulator.test.ts`, `packages/server/src/image-store/gcs.emulator.test.ts`, `packages/server/src/image-store/azure.emulator.test.ts`, `packages/server/src/image-store/ipfs.emulator.test.ts`) run with `yarn workspace server run test:emulators`. Smoke: none directly.
- **Manual check:** on a server with the store configured, run `yarn workspace server run start:images verify`. Expect exit 0 and no problems listed.
- **Screenshot:** none.

## 19. Documentation site

- **Users see:** the guides at `https://docs.gib.show`, the endpoint reference at `/reference/`, and the joined guide files at `/skills/`.
- **Code:** `packages/docs/astro.config.mjs`, `packages/docs/scripts/generate-guides.ts`, `packages/docs/scripts/guides.ts`, `packages/docs/scripts/generate-openapi.ts`, `packages/docs/scripts/check-no-select.ts`, `packages/docs/scripts/no-native-select.ts`, `packages/server/src/server/docs-site.ts`, `packages/server/src/server/docs.ts`.
- **Automated checks:** `packages/docs/scripts/guides.test.ts`, `packages/docs/scripts/no-native-select.test.ts`, `packages/docs/scripts/write-json.test.ts`, `packages/docs/scripts/storybook-copy.test.ts`, `packages/server/src/server/docs-site.test.ts`, `packages/server/src/server/docs.test.ts`, `packages/server/src/server/openapi-coverage.test.ts`. The continuous integration `docs` job runs `yarn workspace docs run build`. Smoke: none.
- **Manual check:** open `https://docs.gib.show/`. Expect the home page. Open `https://docs.gib.show/skills/api-reference.md`. Expect 200 and a text file of the joined API guide.
- **Screenshot:** none for the documentation site. The interface's own docs page has `packages/ui/e2e/snapshots/Docs-page-light-mode`.

## 20. Storybook

- **Users see:** a catalogue of the interface components at `https://docs.gib.show/storybook/`, with a Theme toolbar item.
- **Code:** `packages/ui/.storybook/main.ts`, `packages/ui/.storybook/preview.tsx`, `packages/ui/src/lib/storybook/`, `packages/docs/scripts/storybook-copy.ts`. Stories sit beside their components, for example `packages/ui/src/lib/components/TopUpForm.stories.tsx`.
- **Automated checks:** `packages/ui/src/lib/storybook/stories.test.tsx` renders every story. `packages/ui/src/lib/storybook/mock-api.test.ts` covers the fake interface. `packages/docs/scripts/storybook-copy.test.ts` covers the copy. The continuous integration `docs` job checks that `dist/storybook/index.html` and `iframe.html` exist.
- **Manual check:** open `https://docs.gib.show/storybook/`. Expect the component list. Switch the Theme item to dark. Expect the components to follow.
- **Screenshot:** none.

## 21. Edge caching

- **Users see:** nothing directly. Pages load faster, and 404 answers stay at the edge for an hour.
- **Code:** `packages/docs/src/data/edge-cache-rules.json`, `packages/docs/scripts/edge-cache-rules.ts`, `packages/docs/scripts/edge-cache-rules-api.ts`, `packages/docs/scripts/edge-cache-page.ts`, `packages/docs/scripts/export-edge-cache-rules.ts`, `packages/docs/src/content/docs/api-reference/caching.md`.
- **Automated checks:** `packages/docs/scripts/edge-cache-rules.test.ts`, `packages/docs/scripts/edge-cache-rules-api.test.ts`, `packages/docs/scripts/edge-cache-page.test.ts`. The live rules are not compared in continuous integration.
- **Manual check:** with a Cloudflare zone ID and an API token in the environment (never printed), run `node packages/docs/scripts/export-edge-cache-rules.ts --check`. Expect exit 0. Exit 1 names each difference.
- **Screenshot:** none.

## 22. Service worker and first paint

- **Users see:** a returning visitor loads the home page from cache while the newest copy loads in the background.
- **Code:** `packages/ui/src/sw/sw.ts`, `packages/ui/src/sw/worker.ts`, `packages/ui/src/sw/worker-logic.ts`, `packages/ui/src/sw/register.ts`, `packages/ui/src/sw/preload-recovery.ts`, `packages/ui/src/sw/kill-worker.ts`, `packages/ui/src/prerender/inline-stylesheet.ts`.
- **Automated checks:** `packages/ui/src/sw/sw.test.ts`, `packages/ui/src/sw/worker.test.ts`, `packages/ui/src/sw/worker-logic.test.ts`, `packages/ui/src/sw/register.test.ts`, `packages/ui/src/sw/preload-recovery.test.ts`, `packages/ui/src/prerender/inline-stylesheet.test.ts`, `packages/ui/src/prerender/pre-paint.test.ts`. Smoke: none.
- **Manual check:** open `https://gib.show/` in a browser, then open the Application panel. Expect a registered worker at `/sw.js`. Open `https://gib.show/sw.js`. Expect the answer to carry `no-cache`.
- **Screenshot:** none.

## 23. Deploy smoke check

- **Users see:** nothing. It gates a deploy.
- **Code:** `scripts/smoke-test.mjs` (root `yarn smoke`), `packages/server/src/bin/smoke.ts` (`yarn workspace server run smoke`).
- **Automated checks:** the smoke check is itself the check. Each probe carries a random query parameter, so a cached copy cannot pass.
- **Manual check:** run `yarn smoke:production`. Expect every probe to pass and the exit code to be 0.
- **Screenshot:** none.

## Gaps

These features have no automated check that runs in continuous integration, or no check at all:

- Item images: no smoke probe, no journey, no screenshot.
- Solana NFT pictures: the metadata path is unit tested with fixed responses. A live read of the Mad Lads collection mint confirmed the Metaplex record, but no check runs in continuous integration.
- Solana collections: pinning a whole collection is not built. Listing a collection's items needs the Metaplex digital asset API, which plain Solana RPC lacks, and valve has not confirmed that its proxy serves Solana.
- Billing: the journey runs only on a local stack. No smoke probe covers billing, and no test pays on a live chain.
- Daily slot charge: not built. The prices are placeholders, and nothing charges from them yet.
- Image store emulators: run only by hand, not in continuous integration.
- Edge cache rules: the `--check` comparison runs only by hand, and needs a Cloudflare token.
- Service worker: no browser test for offline use or for updates.
- Collectors: unit tests with recorded responses only. No live collector run, and the Etherscan key is not available.
- Gateway scoring: unit tests only. No live gateway check.
- IPFS pinning: not tested against the live pinning service. Pinning needs a secret token.
- Link-mode logos and vector sanitizing: unit tests only. No smoke probe.
- Sprite sheets in the interface: no screenshot.
- Token search and the documentation site: no screenshot.
