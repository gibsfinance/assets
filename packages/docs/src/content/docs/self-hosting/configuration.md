---
title: Configuration
description: Every environment variable the server, the collector and the interface read, with defaults.
sidebar:
  order: 2
---

The server and the collector read their settings from environment variables once, at start-up. Set them in your shell, your container definition or your process manager.

A secret (a key, a token) must be set in the environment only. Never write a secret in a file you commit.

## Server and database

| Variable | Required | Description |
|----------|----------|-------------|
| `DATABASE_URL` | Yes | PostgreSQL connection string. If you set nothing, the server uses a local database on port 5876. |
| `PORT` | No | Server port. The default is `3000`. |
| `CACHE_SECONDS` | No | Lifetime in seconds that the server puts in `cache-control` for images and for answers such as `/networks`, `/stats` and provider lists. The default is `3600`. A value that is not a positive number falls back to the default. |
| `ADMIN_TOKEN` | No | Bearer token that guards moderation endpoints and the `refresh` option. Unset by default. While it is unset, those endpoints answer 401. A secret. |
| `ROOT_URI` | No | The public address of the server. The server uses it to build the `/image/direct/<hash>` addresses that appear as `logoURI` in lists. The default is `http://localhost:3456`. |
| `GITHUB_OAUTH_CLIENT_ID` | No | GitHub OAuth application client identifier, used to publish lists from the studio. |
| `GITHUB_OAUTH_CLIENT_SECRET` | No | GitHub OAuth application client secret. A secret. Without these two settings, `/api/github/token` answers 503. |
| `PUBLIC_BASE_URL` | No | The API address the interface calls. It is read when the interface is built. Empty means the same origin. |
| `VITE_SERVICE_WORKER` | No | Set to `off` when you build the interface to ship a service worker that removes every cache and unregisters itself. See [Front end](/contributing/front-end/). |

## Collection

| Variable | Required | Description |
|----------|----------|-------------|
| `COINGECKO_API_KEY` | No | CoinGecko API key for token list collection. Without it the public host is used, slowly (one request every 12 seconds). |
| `COINGECKO_API_PLAN` | No | `demo` if the key is a free Demo key (sent to the public host in the `x-cg-demo-api-key` header). Any other value, or none, means a Pro key (Pro host, `x-cg-pro-api-key` header). Read by the top-tokens collector only. The full CoinGecko collector sends any key as a Pro key. |
| `COINGECKO_TOP_TOKENS_COUNT` | No | Tokens per chain in the `coingecko-top-tokens` lists. The default is `100`. |
| `COINGECKO_TOP_TOKENS_CHAINS` | No | Comma-separated chain ids that get a `top-tokens-<chain id>` list. The default is 1, 10, 25, 56, 100, 137, 250, 288, 369, 1101, 1284, 1285, 2222, 5000, 8453, 42161, 42220, 43114, 59144, 81457, 534352. A chain you leave out has its list retired on the next run. |
| `COINGECKO_TOP_TOKENS_MARKET_PAGES` | No | Most pages of 250 coins, ranked by market capitalisation, that one run reads. The default is `16`. |
| `COINGECKO_TOP_TOKENS_INTERVAL_MS` | No | Gap between CoinGecko requests in milliseconds. The defaults depend on the plan: 12000 without a key, 700 for Demo, 150 for Pro. |
| `SOLANA_RPC_URL` | No | The Solana JSON-RPC endpoint the `solana-metadata` collector reads mint accounts from. It may carry an API key in its path, so it is never written to a log. The default is `https://api.mainnet-beta.solana.com`, the public endpoint. A paid endpoint works by changing this value alone. An address that is not http or https falls back to the default. |
| `SOLANA_RPC_INTERVAL_MS` | No | Gap between Solana JSON-RPC requests in milliseconds. The default is `250` (four a second), which stays under the public endpoint's limit. A paid endpoint with a higher limit can use a smaller gap. |
| `RPC_8453` | No | Base (chain 8453) read endpoints, comma-separated, tried in order. Used by pin checks and the billing reads. The default is `https://mainnet.base.org`, the public endpoint. |
| `RPC_84532` | No | Base Sepolia (chain 84532) read endpoints, comma-separated, tried in order. Used by pin checks and the billing reads on the test network. The default is `https://sepolia.base.org`, the public endpoint. |
| `VALVE_RPC_KEY` | No | The key for valve.city's keyed RPC proxy. A secret: set it in the environment only (never in the `IMAGE_STORE` JSON), and it is never logged. When it is set, item pictures read each chain through the proxy first, for every chain the proxy serves. The proxy is probed once per chain: a definite answer is kept for three hours, and a transient failure for one minute. The order for each chain is the proxy, then the chain's `RPC_<id>` addresses, then the public default. Private, loopback and non-https public defaults are dropped. The default is unset, so the proxy is not used. |
| `ETHERSCAN_API_KEY` | No | Etherscan API V2 key. A secret, environment only. Unset turns the Etherscan collector off. See [Etherscan collector](/self-hosting/etherscan-collector/) for its other settings. |
| `IMAGE_MAX_AGE_HOURS` | No | How long a downloaded logo counts as fresh before the collector fetches it again, in hours (whole or fractional). The default is `168` (7 days). Lower it for fresher logos and slower runs. |
| `REFRESH_SUBMODULES` | No | `true` makes the collector refresh its artwork repositories at the start of each run. The worker image sets it to `true`. The default is off, because on a development machine those directories may be repositories someone is working in. |
| `SUBMODULES_DIRECTORY` | No | Where the artwork repositories are kept. |

## Runtime limits

These values are whole numbers of at least one. A value that is not a whole number of at least one falls back to the default. The defaults are the values the code used before they could be set, so an unset deployment behaves as it always did. A small host should lower them. Each unit of concurrency is a buffered download plus an image re-encode.

| Variable | Default | Effect |
|----------|---------|--------|
| `COLLECT_PROVIDER_CONCURRENCY` | 4 | Providers collected in parallel. The `--concurrency` option of the collect command overrides it. |
| `IMAGE_FETCH_CONCURRENCY` | 8 | Logos downloaded at once while a list's tokens are stored. |
| `IMAGE_PREWARM_CONCURRENCY` | 8 | Logos downloaded at once while a list is prewarmed. |
| `SHARP_CACHE_MEMORY_MB` | 16 | Size of the `sharp` pixel cache, in megabytes. `sharp` itself would allow 50. |
| `SHARP_CACHE_ITEMS` | 64 | Most operations that `sharp` keeps in its cache. |
| `SHARP_CONCURRENCY` | 1 | Threads that `libvips` may use. Both the server and the collector apply these three limits when they start. |
| `PLATE_RENDER_CONCURRENCY` | `SHARP_CONCURRENCY` | Plated images (`bg`, `contrast`) the server draws at once. Others wait in a line eight times as long, and one caller may hold four places in it; past that the server answers 503 with `Retry-After`. |
| `CLIENT_ADDRESS_HEADER` | none | Name of the request header that carries the real address of the caller, for example `cf-connecting-ip` behind the Cloudflare proxy or a Cloudflare Tunnel. Gib uses it to give each caller its own plate budget. Set it only when the server can be reached through that proxy alone, because a caller that reaches the server directly could write the header itself. With no header named, a connection from a private address (a proxy or a tunnel on your network) names no caller, and only the per-image and whole-service budgets apply. |

## Image storage

| Variable | Default | Effect |
|----------|---------|--------|
| `IMAGE_STORE` | `local` | Which storage holds image bytes: `local`, `s3`, `gcs`, `azure`, `ipfs`, or JSON for `tiered`, `mirrored` or `fallback`. |
| `IMAGE_STORE_DIR` | `<repository root>/image-store` | For `local`: the root of the store. |
| `IMAGE_BYTES_IN_DATABASE` | `true` | Whether new and refreshed images still keep their bytes in the `image.content` column as well as in the store. |

Every store has more settings. They are listed with each store on [Image storage](/self-hosting/image-storage/). `IMAGE_BYTES_IN_DATABASE` is explained on [Moving between stores](/self-hosting/moving-between-stores/#image-bytes-in-the-database).

## Item pictures

These settings bound the stored pictures of NFT items (see [Item pictures](/api-reference/item-images/)). Each is read once at start-up. A value that is not a whole number of at least one falls back to its default.

| Variable | Default | Effect |
|---|---|---|
| `ITEM_HOT_REQUEST_THRESHOLD` | 10 | An item is stored once it is requested more than this many times in the window |
| `ITEM_HOT_WINDOW_MINUTES` | 60 | Length of the request-counting window, in minutes |
| `ITEM_HOT_MAX_ITEMS` | 10000 | Most hot pictures kept; the least recently requested are evicted first |
| `ITEM_HOT_MAX_BYTES` | 2147483648 (2 GB) | Most bytes the hot pictures hold together; eviction also runs on this bound. A picture over it is not stored as hot |
| `ITEM_PINNED_MAX_ITEMS` | 1000000 | Most pinned pictures kept; past it a new pinned picture is served without being stored |

A picture is 8 MB at most, so the item count alone does not bound the disk. Pinned pictures do not count against `ITEM_HOT_MAX_BYTES`.

### Followed contracts

`ITEM_FOLLOWED_CONTRACTS` names contracts this instance pins and keeps current, with no account and no command. Each entry is `<chainId>:<address>`, and entries are separated by commas. The `eip155-` prefix on the chain is also accepted. An entry that does not match stops start-up with one line that names the setting and the entry.

| Variable | Default | Effect |
|---|---|---|
| `ITEM_FOLLOWED_CONTRACTS` | none | Contracts to pin and keep current, for example `1:0xBd3531dA5CF5857e7CfAA92426877b022e612cf8` |
| `ITEM_FOLLOW_PREWARM_PER_PASS` | 500 | Most pictures fetched per collection pass |
| `ITEM_FOLLOW_PREWARM_SECONDS` | 300 | Wall-clock limit of the prewarm step per collection pass, checked before each picture |

```
ITEM_FOLLOWED_CONTRACTS=1:0xBd3531dA5CF5857e7CfAA92426877b022e612cf8
ITEM_FOLLOW_PREWARM_PER_PASS=500
ITEM_FOLLOW_PREWARM_SECONDS=300
```

Each collection pass does two things, in this order:

- Reconcile runs after the invalidation pass. It pins each new contract with the item standard its chain reports, and it removes the pin of a contract you took off the list. It never touches a pin an account or a manual pin made.
- Prewarm runs last, after publishing. It stores up to `ITEM_FOLLOW_PREWARM_PER_PASS` pictures that are not stored yet, and it resumes where the last pass stopped. A contract stops after five unavailable answers in a row, and the whole step stops at `ITEM_FOLLOW_PREWARM_SECONDS`.

The list wins over manual changes. A manual unpin of a configured contract is added back on the next pass. To stop following a contract, remove it from `ITEM_FOLLOWED_CONTRACTS`. If an account pins a contract that the list already pins, the account gets 409 already pinned, as it does for any pinned contract.
