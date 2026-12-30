# Gib.Show — Project Instructions

## Quick Reference

```bash
# Server tests (vitest)
yarn workspace server run vitest run
yarn workspace server run vitest run --coverage

# UI tests (vitest + jsdom)
yarn workspace ui run test

# Coverage — CI gates on this, and a passing test run does NOT imply a passing
# coverage run. Run the coverage variant for any workspace you touched before
# calling the change done.
#   Every workspace — 100% on all four metrics, and the floors are set there.
#     A single untested line fails the build while every test still passes.
#     Actuals: server 7513 statements / 3700 branches / 1398 functions / 6720
#     lines over 3311 tests; ui 2746/1633/714/2394 over 1845 tests; @gibs/sdk
#     92 tests, @gibs/utils 95, @gibs/react 41, docs 29 (79/41/16/67).
#   There is no margin under the interface floors any more. The old ones sat
#     ~0.2 below measured because this workspace used to report slightly lower
#     on the CI runner than locally. At 100 there is nothing left to absorb, so
#     a runner that measures lower is reporting a test that depends on its
#     environment — worth a red build.
#   A new gap has three honest answers: write a test that fails when the
#     behaviour breaks, delete the code if nothing can reach it, or report it
#     with evidence. Never lower a floor to make a run pass, and never fabricate
#     a state the application cannot produce just to execute a line.
#   Run one workspace's coverage at a time. Two runs in the same workspace share
#     its coverage/ directory and overwrite each other, and the loser reports
#     zeros for files that are fully covered — which reads as a regression.
yarn workspace @gibs/sdk run vitest run --coverage
yarn workspace @gibs/utils run vitest run --coverage
yarn workspace @gibs/react run vitest run --coverage
yarn workspace ui run vitest run --coverage

# Storybook for the interface components — see "Storybook" below
yarn workspace ui storybook          # dev server on port 6006
yarn workspace ui run build:storybook   # static files into packages/ui/storybook-static

# Documentation site (Starlight) — see "Documentation Site" below
yarn workspace docs dev              # dev server with live reload
yarn workspace docs build            # static site into packages/docs/dist
yarn workspace docs run vitest run --coverage   # the build scripts, at 100%

# Interface user journeys (Playwright): find a token, copy code, share a link, import a list.
# Runs this interface against the staging API; CI runs it in the browser-test job.
yarn workspace ui run test:journeys
BASE_URL=https://gib.show yarn workspace ui run test:journeys   # a deployed interface

# Lint — each workspace runs its own, from its own directory. CI runs both.
cd packages/server && yarn lint
cd packages/ui && yarn lint

# Typecheck (from root) — TypeScript 7, through the runner. A bare `tsc` is
# TypeScript 6; see "Two TypeScript versions" below.
node scripts/tsc7.mjs --noEmit -p tsconfig.json

# Build
yarn run build

# Dev
cd packages/server && yarn dev     # server
cd packages/ui && yarn dev         # frontend

# Smoke test a deployed instance — every documented endpoint, plus the inputs
# that should be refused. Exits non-zero on any failure, so it can gate a deploy.
# Defaults to staging; pass a target to check production.
yarn smoke                         # staging
yarn smoke:production              # gib.show
#   Each request carries a random query parameter on purpose. Image responses
#   cache at the edge for a day, so a plain request after a deploy can be
#   answered by a copy made before it — which looks like missing response
#   headers rather than a stale body. `link` and `x-license` are set
#   unconditionally by attributionHeaders, so if either is absent the response
#   did not come from that code at all: suspect the cache before the code.
```

## Running on Plain Node, and Runtime Settings

Production runs `node --import ./src/bin/register-hooks.ts ./src/bin/server.ts` (and `collect.ts`)
from `packages/server`, not `yarn run server`. Node strips the types itself; the preload
(`src/runtime/node-hooks.ts`) finds the file behind an extensionless import and compiles the one
`.tsx` file with esbuild. Measured at idle in a Linux container, the server tree went from about
410 MB (yarn, tsx launcher, server, esbuild service) to about 250 MB. `yarn start:server` and
`yarn start:collect` run the same thing; `yarn server` and `yarn collect` still use tsx.
- Source must stay strippable. `packages/server/tsconfig.json` sets `verbatimModuleSyntax` and
  `erasableSyntaxOnly`, so a type-only import needs `import type` / `type X`, and enums,
  namespaces and constructor parameter properties are errors. A JSON import needs
  `with { type: 'json' }`.
- The collector still loads esbuild because the terminal view is JSX. Making that import lazy in
  the server would save about 35 MB more.

Settings read once at start-up (`config.ts`). A value that is not a whole number of at least one
falls back to the default.

| Variable | Default | Effect |
|---|---|---|
| `COLLECT_PROVIDER_CONCURRENCY` | 4 | providers collected in parallel (`--concurrency` overrides) |
| `IMAGE_FETCH_CONCURRENCY` | 8 | logos downloaded at once while a list's tokens are stored |
| `IMAGE_PREWARM_CONCURRENCY` | 8 | logos downloaded at once while a list is prewarmed |
| `SHARP_CACHE_MEMORY_MB` | 16 | sharp pixel cache size (`applySharpLimits`, both processes) |
| `SHARP_CACHE_ITEMS` | 64 | most operations sharp keeps cached |
| `SHARP_CONCURRENCY` | 1 | threads libvips may use |
| `PLATE_RENDER_CONCURRENCY` | `SHARP_CONCURRENCY` | plated images drawn at once; a line of 8 times that waits (4 places per caller), past it 503 + `Retry-After` |
| `SPRITE_RENDER_CONCURRENCY` | `1` | sprite sheets drawn at once; a line of 8 times that waits (2 places per caller), past it 503 + `Retry-After` |
| `CLIENT_ADDRESS_HEADER` | none | header that carries the real client address (`cf-connecting-ip` behind Cloudflare); read only when named, never trusted by default (`image/client-address.ts`) |
| `IMAGE_STORE` | `local` | which storage holds image bytes: `local`, `s3`, `gcs`, `azure`, `ipfs`, or JSON for `tiered` / `mirrored` / `fallback` (see "Image Store" below) |
| `IMAGE_STORE_DIR` | `<repository root>/image-store` | `local`: root of the content-addressed image store |
| `IMAGE_STORE_S3_PRESET` | `aws` | `s3`: `aws`, `r2`, `hetzner`, `b2`, `wasabi`, `spaces`, `minio` or `custom` |
| `IMAGE_STORE_S3_BUCKET` | required | `s3`: bucket name |
| `IMAGE_STORE_S3_REGION` | preset's (`aws` `us-east-1`, `r2` `auto`, `hetzner` `fsn1`, `wasabi` `us-east-1`, `spaces` `nyc3`; `b2` has none) | `s3`: region the requests are signed for |
| `IMAGE_STORE_S3_ENDPOINT` | preset's | `s3`: endpoint address; required for `minio` and `custom` |
| `IMAGE_STORE_S3_ACCOUNT_ID` | — | `s3` with `r2`: Cloudflare account id, part of the endpoint |
| `IMAGE_STORE_S3_ADDRESSING` | preset's | `s3`: `path` or `virtual` (bucket in the host name) |
| `IMAGE_STORE_S3_PREFIX` | none | `s3`: text before every key, to share a bucket |
| `IMAGE_STORE_S3_ACCESS_KEY_ID`, `IMAGE_STORE_S3_SECRET_ACCESS_KEY` | required (secret) | `s3`: keys; environment only |
| `IMAGE_STORE_S3_SESSION_TOKEN` | none (secret) | `s3`: for temporary credentials |
| `IMAGE_STORE_GCS_BUCKET` | required | `gcs`: bucket name |
| `IMAGE_STORE_GCS_CREDENTIALS_JSON` | (secret) | `gcs`: the service-account key file's text. One of this or the file setting is required unless an endpoint is set |
| `IMAGE_STORE_GCS_CREDENTIALS_FILE` | — | `gcs`: path to the service-account key file |
| `IMAGE_STORE_GCS_ENDPOINT` | `https://storage.googleapis.com` | `gcs`: set to aim at an emulator (then no credentials are needed) |
| `IMAGE_STORE_GCS_PREFIX` | none | `gcs`: text before every key |
| `IMAGE_STORE_AZURE_ACCOUNT`, `IMAGE_STORE_AZURE_CONTAINER` | required | `azure`: storage account and container |
| `IMAGE_STORE_AZURE_ACCOUNT_KEY` / `IMAGE_STORE_AZURE_SAS_TOKEN` | exactly one (secret) | `azure`: Shared Key, or a shared access signature with read, write, create, delete and list rights |
| `IMAGE_STORE_AZURE_ENDPOINT` | `https://<account>.blob.core.windows.net` | `azure`: set for an emulator (its address includes the account) |
| `IMAGE_STORE_AZURE_PREFIX` | none | `azure`: text before every key |
| `IMAGE_STORE_IPFS_PROVIDER` | required | `ipfs`: `kubo` (any Kubo JSON-RPC node), `filebase` or `pinata` |
| `IMAGE_STORE_IPFS_API_URL` | provider's (`filebase`, `pinata`); required for `kubo` | `ipfs`: pinning API address |
| `IMAGE_STORE_IPFS_GATEWAYS` | provider's; required for `kubo` | `ipfs`: comma-separated gateway addresses ending where the CID goes (`…/ipfs/`), tried in order |
| `IMAGE_STORE_IPFS_API_TOKEN` | required for `filebase`, `pinata` (secret) | `ipfs`: bearer token |
| `VALVE_RPC_KEY` | none (secret) | item pictures on any EVM chain: the valve.city keyed RPC proxy key. When set, a chain's first read address is `https://one.valve.city/rpc/<key>/evm/<id>` if the proxy answers `eth_chainId` for that chain (probed on first use, remembered 3 hours); then `RPC_<id>`, then viem's public address. Environment only, never logged (`item-image/item-chain.ts`) |
| `DOCS_HOSTNAMES` | empty (off) | comma-separated host names that get the documentation site instead of the application (see "Documentation Site") |
| `SOLANA_RPC_URL` | `https://api.mainnet-beta.solana.com` | `solana-metadata`: JSON-RPC address that reads mint accounts; may carry a key, so never logged; an address that is not http or https falls back to the default |
| `SOLANA_RPC_INTERVAL_MS` | `250` | `solana-metadata`: gap between JSON-RPC requests, in milliseconds |
| `RPC_8453` | `https://mainnet.base.org` | Base (chain 8453) read endpoints, comma-separated, tried in order. Used by pin checks and the billing reads |
| `RPC_84532` | `https://sepolia.base.org` | Base Sepolia (chain 84532) read endpoints, comma-separated, tried in order. Used by pin checks and the billing reads on the test network |
| `ITEM_FOLLOWED_CONTRACTS` | none | Contracts pinned and kept current without an account: `<chainId>:<address>`, comma-separated. A bad entry stops start-up with one line (`item-image/follow-config.ts`) |
| `ITEM_FOLLOW_PREWARM_PER_PASS` | 500 | `item-image`: most item pictures fetched per collection pass by the follow prewarm |
| `ITEM_FOLLOW_PREWARM_SECONDS` | 300 | `item-image`: wall-clock limit of the prewarm step per collection pass, checked before each picture |
| `BILLING_PAY_TO` | unset (billing off) | billing: EVM address that receives top-ups; setting it turns billing on (`billing/settings.ts`) |
| `BILLING_NETWORK` | `base-sepolia` | billing: `base-sepolia`, `base`, `ethereum`, `polygon`, `arbitrum`, `world-sepolia`, `world` or `monad` (name or CAIP-2 id; USD Coin, EIP-3009); PulseChain and BNB Chain refused for now; any other value stops start-up |
| `BILLING_FACILITATOR_URL` | `https://x402.org/facilitator` on `base-sepolia`, none elsewhere | billing: x402 facilitator; required on every other network when billing is on (examples: `https://facilitator-testnet.valve.city`, `https://facilitator.valve.city`) |
| `BILLING_FACILITATOR_KEY` | none (secret) | billing: bearer value sent to the facilitator on `/supported`, `/verify` and `/settle`; environment only, never logged |
| `BILLING_RPC_URL` | none | billing: chain address for `start:billing apply`, which reads whether an authorisation was used |
| `BILLING_DOLLARS_PER_CREDIT`, `BILLING_SLOT_MONTHLY_DOLLARS`, `BILLING_SLOT_ITEM_CAP`, `BILLING_SLOT_BYTE_CAP` | `1`, `10`, `10000`, `1073741824` | billing: PLACEHOLDER prices and caps until the owner sets them; nothing charges from them yet |

Every setting except a secret can instead be written in the `IMAGE_STORE` JSON; a secret is read from the environment
only and the JSON form refuses it. The docs site page `packages/docs/src/content/docs/self-hosting/` has the full reference with examples.

## Image Store (`packages/server/src/image-store/`)
Content-addressed blob storage. `getImageStore()` returns a `BlobStore` (`put`, `get`, `stat`, `delete`, `list`);
`hashBytes()` is the sha256 of the stored bytes. Which store it is comes from `IMAGE_STORE`, parsed by
`store-config.ts`; `initializeImageStore()` builds it at start-up in the server and collector, so a missing or
invalid setting stops the process with one line that names the setting (and never a secret's value).
- **Adapters.** `local.ts` (files: `<root>/sha256/<first two hex>/<64 hex>`, no extension; a write goes to
  `<root>/tmp/`, is flushed, renamed into place, and its shard directory is flushed; building it sweeps temporary
  files older than an hour). `s3.ts` + `sigv4.ts` (one S3 implementation and a small Signature Version 4 signer, with
  provider presets as data in `S3_PRESETS`; chosen over the AWS software development kit, which adds about twenty
  megabytes for the same six requests). `gcs.ts` (native JSON API with service-account sign-in, no S3 interoperability
  keys). `azure.ts` (Shared Key or SAS). `ipfs.ts` + `cid-index.ts` (pinning through a Kubo JSON-RPC or Pinata, reads
  through gateways whose bytes are hashed; the `image_store_cid` table maps sha256 to CID and answers `stat` and `list`).
  The remote adapters share `object-blob-store.ts`: keys are `[prefix]sha256/<2 hex>/<64 hex>`, `put` of a stored blob
  renews its age with a server-side copy (or metadata change) and sends no bytes, `list` follows paging.
- **Composites** (`composite.ts`), built only from other stores so they nest: `tiered` (bounded local cache by recency,
  read-through and write-through), `mirrored` (writes to all, reads from the first that answers, `list` is the union),
  `fallback` (reads a second store it never writes, lists or deletes from, so `images gc` here cannot touch it).
- **Rules every adapter keeps** (`__testing__/blob-store-contract.ts` runs them against all of them): a malformed
  digest throws `TypeError` before storage is touched; `get` and `stat` answer null and `delete` false for a missing
  blob, and only a real "not found" answer counts as missing (a 403 is an error); `stat` and `list` give a
  `modifiedAtMs` that a repeated `put` moves forward.
- **Tests.** Unit tests inject `fetch`, the clock and the file system, so the coverage run needs no Docker. The
  emulator suites (`*.emulator.test.ts`) run the same contract against real servers in Docker: MinIO
  (`cgr.dev/chainguard/minio`), Azurite, fake-gcs-server and Kubo. Run them with
  `yarn workspace server run test:emulators` (sets `IMAGE_STORE_EMULATORS=1`); they are skipped otherwise. Known
  emulator limit: fake-gcs-server does not move `updated` on a metadata PATCH, so its renewal test is skipped
  there and covered against the unit fake.
- S3 `HEAD` gives whole seconds and a listing gives milliseconds; the adapter truncates the listing so both agree.

## Architecture

### ORM: Drizzle (migrated from Knex March 2026)
- Schema: `packages/server/src/db/schema.ts` — 18 tables with custom `bytea`/`citext` types
- Client: `packages/server/src/db/drizzle.ts` — uses `casing: 'snake_case'`
- Migrations: `packages/server/drizzle/` — 17 migrations (`0000`–`0016`), the baseline plus
  hand-written follow-ups, generally using `IF NOT EXISTS` guards
- Snapshots are aligned again: `0015_realign_snapshot_with_applied_migrations` closed the
  drift that had `drizzle/meta/` stopping at `0010` while migrations ran to `0014`.
  `db:migrate-generate` now reports "No schema changes, nothing to migrate" against a clean
  tree — treat any other answer as a signal that `schema.ts` and the migrations have parted
  company, and read what it emits before committing it.
- When a migration has to be hand-written (guards `drizzle-kit` will not emit — `0016` wraps
  a `CREATE EXTENSION` that a restricted database may refuse), still declare the change in
  `schema.ts`, run `generate`, then keep the generated snapshot under the hand-written
  migration's number and delete the generated `.sql`. That is what keeps the two aligned.
- Old Knex files: moved to `_backup/knex/` (gitignored)

### Primary Keys and the Plain Postgres Image
- The database runs on the plain `postgres:16` image (`docker-compose.yml`, with
  `PGDATA=/var/lib/postgresql/data/pgdata16`). There is no custom database image.
- Every primary key is `keccak256` of its natural key, built by a `BEFORE INSERT` trigger
  (`gcid_*` functions). The `keccak256(text)` they call is pure PL/pgSQL, defined in
  `0021_keccak256_in_plpgsql`. It used to be PL/Python with `safe-pysha3`, which is why the
  database once needed its own image; 0021 also drops the `plpython3u` extension.
- The output is fixed: Keccak-256 (not NIST SHA-3) of the UTF-8 text, lowercase hex, no `0x`,
  NULL hashed as the empty string. Stored rows reference each other by these ids, so never
  change it. `packages/server/test/keccak256.test.ts` pins it to values recorded from the
  PL/Python function and to viem's `keccak256`, which the application uses for the same ids.
- It costs about 1 millisecond per hash (PL/Python was about 0.03). Each insert into a table
  with one of these triggers pays it once, upserts that conflict included. Do not add a
  second hash per row without a reason.
- `0000` no longer creates the extension or the function; a fresh database gets the function
  from 0021 and no earlier migration inserts a row. Drizzle skips applied migrations by their
  timestamp in `_journal.json`, not by file hash, so editing 0000 did not disturb existing databases.

### First Paint and the Service Worker
Return visitors paint from cache; the build removes the two blocking requests.
- The built `index.html` carries its stylesheet inline (`src/prerender/inline-stylesheet.ts`, run by
  the `inline-stylesheet` plugin in `vite.config.ts`). Font urls are rewritten to `./assets/...`. The
  build fails if the stylesheet link is missing. The hashed `.css` file is still emitted, unused.
- `/sw.js` is the service worker (`src/sw/`). Decisions are pure functions in `worker-logic.ts`; the
  event wiring in `worker.ts` takes fakes in tests; `sw.ts` only attaches it to the scope. It answers
  navigations to `/` from cache and refreshes in the background, serves `/assets/*` cache first, and
  never touches the API, other origins, or non-GET requests. A returning visitor can see the previous
  version once after a deploy. Bump `CACHE_VERSION` in `worker-logic.ts` to discard every cache.
- The server sends `sw.js` with `no-cache` (`static-headers.ts`). Never hash its name or cache it.
- Registration happens after `load`, in production builds only (`src/sw/register.ts`, called by `main.tsx`).
- **Kill switch:** build with `VITE_SERVICE_WORKER=off` (set it as an environment variable in the
  deploy and redeploy). The build then ships a `/sw.js` that deletes every cache and unregisters
  itself, and the page stops registering a worker. Browsers pick it up on their next update check,
  which they make on each navigation and at least daily. Remove the variable to turn the worker back on.
- **Edge cache for the page:** two Cloudflare cache rules (zone `gib.show`, phase
  `http_request_cache_settings`) hold the edge rules. The page rule ("page: cache index.html at the
  edge for 60s") keeps `/` and `/index.html` on `gib.show` and `staging.gib.show` at the edge for 60
  seconds. Browsers still get the origin's `no-cache`. A deploy reaches first-time visitors within a
  minute, with no purge. The page arrives in about 30-50 ms on a warm connection instead of about
  120 ms. The content rule ("content") covers `/image`, `/list`, `/token`, `/sprite`, `/stats` and
  `/networks`. It follows the origin's lifetimes, except that it keeps 404 answers for one hour:
  without that, Cloudflare kept them about 3 minutes despite the origin's `max-age=86400`, and one
  client polling a few imageless addresses sent about 3,000 requests a day to the server.
  Edit the rules through the Cloudflare API, not by hand. Then export them from `packages/docs`:
  `CLOUDFLARE_ZONE_ID=<zone> CLOUDFLARE_API_TOKEN=<token> node scripts/export-edge-cache-rules.ts`.
  That rewrites `packages/docs/src/data/edge-cache-rules.json` and the table on the caching page
  (`packages/docs/src/content/docs/api-reference/caching.md`); commit both. Add `--check` to compare
  the live rules with the committed file. It exits 1 and names each difference. The script lives at
  `packages/docs/scripts/export-edge-cache-rules.ts`.
- The non-home route loader (`src/prerender/route-loader.ts`) is one module of markup and style, so
  swapping the artwork is a one-file change. A test holds its byte size under a budget.

### Vendored Artwork Repositories and the Images
Four collectors (`trustwallet`, `smoldapp`, `pls369`, `ethereum-lists`) read repositories from `submodules/` on disk.
- `src/submodule-refresh.ts` owns how they get there: depth 1, `--filter=blob:none`, and a sparse checkout of only
  the directories a collector walks (`sparsePaths`). If a collector starts reading another directory, add it there.
- The collector refreshes the repositories its providers read at the start of every run
  (`bin/collect.ts`), when `REFRESH_SUBMODULES=true`. The worker image sets it. A repository that cannot be
  fetched keeps the copy already on disk. Off by default, because on a development machine these directories are
  git submodules somebody may be working in. `SUBMODULES_DIRECTORY` moves the directory (`paths.ts`).
- `Dockerfile.worker` bakes a first copy with `scripts/refresh-submodules.mjs`, which runs the same module under
  Node's own type stripping. That is why `submodule-refresh.ts` has no run-time relative imports. Pass
  `--build-arg SUBMODULES_SNAPSHOT=<anything new>` to get a copy newer than the cached layer.
- Both images install with `yarn workspaces focus server --production`, in a stage that holds only the
  package manifests. Both run TypeScript from source, so the server image builds only `packages/ui`
  (the typecheck job gates the rest) and the worker image builds nothing.

### Image Serving Pipeline
- `?as=webp` — output format conversion (sharp resize pipeline)
- `?only=vector` — source type filter (filter by extension before selection)
- Path extension `.webp` on address — same as `?as=webp`
- Priority: `listEntryPreferenceSql()` in `db/index.ts` — image tier (stored usable image, then a usable image on a
  link-only host such as DeBank, then none; the host set is `LINK_ONLY_HOSTS`), ranking/1000, format, version DESC,
  default, key. One rule for the by-address image (`applyOrder`), the chain lists and search, so a
  `logoURI` names the image `/image/:chainId/:address` serves. `applyOrder` adds one term after
  usable image: a current list version beats a superseded one (the lists read current versions only).
- Plates: `?bg=<hex>`, `?shape=circle|rounded|square`, `?contrast=dark|light` put a shape behind a logo
  (`image/plate.ts`, wired into `maybeResize`, so every image route has them). `parseResizeParams` validates
  them (400) and a plate request alone makes `params` non-null. `contrast` draws the logo at 64 px and measures,
  for each page tone, the alpha-weighted share of visible pixels with at least `PLATE_CONTRAST_THRESHOLD` (3:1)
  contrast; it plates only when that share is under `PLATE_VISIBLE_SHARE_THRESHOLD` (0.25). A share, not a mean:
  a mean gave the Ethereum logo a plate on white. The two shares are remembered in memory, keyed by `image:<imageHash>`
  for stored bytes and `bytes:<sha256>` for a link-mode body fetched this request; concurrent requests share one
  measurement and a source that cannot be decoded is remembered for 60 s (logged once) and answered as the plain
  request would be, never 500. A vector is measured at about 64 px (`openForMeasurement`), not at its declared size.
  Plated output is NOT stored in `image_variant` (its key has no plate field and the colour is free text, so storing
  would let a caller fill the table) and so needs no migration. Because it is drawn per request it is limited: a
  plate budget (`createRateLimiter`, 30 per image, 120 per caller and 600 total a minute, answer 429 + `Retry-After: 60`)
  spent only when a plate is actually drawn (`canSpend` looks without spending, so a link-mode request is refused before
  its download), and `concurrency-gate.ts` (`PLATE_RENDER_CONCURRENCY`, line of 8 per slot, 4 places per caller, then
  503 + `Retry-After: 2`). The gate wraps only the draw, after the budget check; measurements, no-plate answers and vector
  wrapping never queue. A caller is `clientAddressOf` (`client-address.ts`): the header named by `CLIENT_ADDRESS_HEADER`
  when set, else the connection's address, and null (global budget only) when that is private or loopback, which is a
  tunnel or proxy whose callers cannot be told apart. IPv6 is cut to its first 64 bits. Behind Cloudflare Tunnel the
  deploy must set `CLIENT_ADDRESS_HEADER=cf-connecting-ip` for the per-caller budget to apply. Both refusals are `no-store` JSON written in `maybeResize`, not thrown (the error funnel
  turns 5xx into a generic 500). A drawn plate never passes `MAX_DIM` (2048) a side; a larger raster shrinks. A request
  with plate parameters is always `mutable`, including on `/image/direct/<hash>` and when `contrast` finds no plate is
  needed (`cachePolicyForOriginal`, used by `respondWithImage` in `handlers.ts`, so every route agrees): its answer depends
  on code constants, so the year-long immutable lifetime is not honest. A plate that was asked for and cannot be produced
  (cannot be measured or drawn, or a link-mode image cannot be read) sends the plain image, or the redirect, `no-store`;
  chosen over 503 because a logo that shows without its plate is better than a broken image, and `no-store` stops a
  cache keeping that answer. `as=svg` with a plate on a vector with no usable `viewBox` is 404, as `as=svg` on a raster is. A vector with a `viewBox` and no `as` stays svg (plate plus the
  original nested) only when `wrapSvgWithPlate` is sure of valid markup (quote-aware root tag; a DOCTYPE, a non-UTF-8
  declaration, or markup outside comments around the root sends it to sharp instead); anything else goes through sharp.
  `hasUsableViewBox` reads the attribute named exactly `viewBox` (not `data-viewBox`, not text inside another value).
- Link-mode images (a row with no stored bytes) are read by `remote-image.ts` for every resize and plate: body capped at
  512 KB (streamed, dropped as it passes the cap). The fetch gate (`REMOTE_IMAGE_CONCURRENCY`, 4 fetches at once) covers
  only the network call and the body: a file waiting for a sanitizer worker holds no fetch slot. The number of files in
  progress as a whole is `REMOTE_IMAGE_PLACES` (8), so the fetch line cannot fill; the gate has no separate queue limit. Each download has its own window
  of `REMOTE_IMAGE_TIMEOUT_MS` (5 s) from the moment it starts, and that window alone governs the network call and the
  body. The request's arrival deadline (also 5 s, from arrival) only decides the caller's answer; a file nobody waits for
  is dropped from the line before it starts. One fetch per address is in flight at a time: requests for that address join
  it (`inFlight`), so a slow or silent host cannot be made to serve many parallel downloads. A successful answer is always
  kept, even when every request that waited for it was shed.
  - Charged (`refuse`, remembered 60 s): a download whose window ended without an answer, after queueing or not; a
    non-success answer; an oversized or empty body; a file the sanitizer refused (`ImageRejectedError`, which includes a
    raster over `MAX_INPUT_PIXELS`); a file whose sanitizing ran out of its budget (`cut-off`); a worker that ran out of
    its heap, or stopped, or crashed while it was running this file after it had reported ready. Only those: any other
    error from the sanitizer is shed (see below).
  - Shed (`REMOTE_IMAGE_SHED`, nothing charged, the next request tries again): a request whose deadline passed in line; a
    sanitizing job that expired because no request wanted the file when a worker was granted, or because it was shed by
    the sanitizer queue (see below); and any sanitizer infrastructure failure (`unavailable`): a worker that could not be
    started (its factory threw, for example `ERR_WORKER_INVALID_EXEC_ARGV`), a worker whose code failed to load, a worker
    that did not report ready within `READY_TIMEOUT_MS` (10 s; a start takes about 0.4 s on an idle machine and up to several seconds under load, and it is stopped), a closed pool, and a third worker while
    two stopped ones are still alive. Failures before ready are never charged, because the file was never run. Infrastructure
    failures are logged once per distinct message to the failure log.
  - A download still running when its requests are shed keeps its gate slot until its window ends (it is not aborted,
    because that would leave a silent host never charged).
  The sanitizer queue is bounded by places. Before a file is downloaded its request reserves one place
  (`sanitizer.reserve()`, see `sanitizer-pool.ts`). A place is held for a file in progress: being downloaded, waiting for a
  worker, or being cleaned. At most `REMOTE_IMAGE_PLACES` (8) are held at once, and a
  request that finds none is shed at once with no download and no fetch. A place is held while the file is downloaded,
  waits for a worker and is cleaned, and it is released on every path that does not clean the file: a failed or refused
  download, a shed download, and a finished cleaning (`release` is idempotent). A file that waits longer than
  `SANITIZER_QUEUE_MAX_WAIT_MS` (5 s) for a worker is shed as `expired-in-queue`, nothing is charged, and its fetched bytes
  are dropped: they were never cleaned, so they are never served or kept, and the next request fetches again. A job that is
  already running is not aborted when its waiters leave; its budget bounds it, and its result is kept.
  Sanitizing runs in `server/image/sanitizer-pool.ts` on one worker thread (`SANITIZER_POOL_SIZE` = 1), started on first
  use, running one job at a time, with `--import register-hooks.ts` and a 256 MB heap limit. The sanitizing budget
  (`SANITIZE_TIMEOUT_MS`, 5 s) starts when a worker is granted to the file and the worker has reported ready (its code
  loaded), so neither the wait for a worker nor the worker's start-up is charged to the file. A worker that ends a job
  stopped (cut off, or failed) holds its slot until it has exited or `TERMINATE_GRACE_MS` (500 ms) has passed, whichever
  comes first, so a slow exit does not hold the pool. While one stopped worker is still alive a second may start, and a
  third is refused as unavailable: the pool never has more than `SANITIZER_POOL_SIZE` + 1 threads.
  Memory limits and decode cost: `untrusted-input.ts` holds `MAX_INPUT_PIXELS` (25,000,000, about 5000 by 5000). Every sharp
  call on bytes from outside spreads `UNTRUSTED_INPUT` into its options: the raster sanitizer, the resize and measurement
  openers (including the SVG density path), and the sprite rasteriser. sharp reads the header first, so a palette PNG that
  claims 16383 by 16383 pixels is refused before any pixel is decoded (a 255 KB file of that size decoded for about six
  seconds before the cap). The same cap bounds the total of every picture one vector document embeds (a budget per
  document, spent only by pictures that are kept), so many small-looking embeds cannot exceed it in sum. Images that a server
  composes itself (plates, the sprite sheet) are not untrusted. Idle shutdown: a worker with no job for `SANITIZER_IDLE_MS` (60 s) is terminated, so the memory exists
  only while remote files are being cleaned; the next job starts a fresh worker. A job takes its worker's idle stop away,
  and the idle timer never stops a worker that is running a job. `close()` answers every waiting job and every later job
  unavailable, and stops the workers.
  Memory, measured on the development machine with the sanitizer and the loader loaded in a plain script: 131 MB with no
  worker, 163 MB with one (about 33 MB per worker), 207 MB with two (about 38 MB each). The 250 MB figure in the deployment
  notes is the owner's measurement of the whole server and was not re-measured here. A worker's start-up pauses the main
  thread for a few hundred milliseconds (measured: a worker's first reply takes about 360 ms with the production hooks,
  and about 19 ms without them), so a remote load that finds no worker waiting pays that once; after an idle stop, or after
  a worker is stopped for a file, the next remote load pays it again. `sanitize` in the loader options runs in-process with
  no budget and is a test seam only. Kept 60 s by address in a cache bounded to 200 entries and 32 MB, a failure remembered
  60 s. Plain-node check: `sanitizer-pool.plain-node.test.ts` runs `server/image/__testing__/pool-load-check.ts` under
  `node --import ./src/bin/register-hooks.ts`; the longest main-thread pause with two 360 KB logos is about 18 ms with one
  worker (the in-process path blocked the loop for the whole load).
  librsvg does not fetch external references (an `<image href>` to a local server or `file:` drew nothing and made no
  request), so a remote vector cannot make the server fetch more. `load` answers `REMOTE_IMAGE_SHED` (a full line, or a deadline passed in line) apart from `null` (a bad image):
  `sprite.ts` sends a sheet with a cell lost to `REMOTE_IMAGE_SHED` as `no-store`, not for `CACHE_SECONDS`.
- Image security headers: every response that carries image bytes (`sendImage`, `sendVariant`, so plated output
  too, and the sprite sheet) sets `Content-Security-Policy: default-src 'none'; img-src data:; style-src
  'unsafe-inline'; sandbox` and `X-Content-Type-Options: nosniff` through `setImageSecurityHeaders` in
  `image/headers.ts`. Redirects and JSON errors do not carry them, nor does the docs host or the interface. Stored
  Stored vector images pass `sanitizeImage`, so this is the second wall. The vector sanitizer (`svg-sanitize.ts`) reads
  the file with `@xmldom/xmldom` (pinned, MIT licence, no dependencies of its own), keeps only a list of vector image
  elements in the vector image namespace, removes `on*` attributes, checks every `href` and `src` under any prefix
  (decoded the way a browser reads it), replaces a data address with `#` unless it is an embedded picture that passes the check below, cleans `@import`, `url()` (also an unterminated one) and the functions that take a bare-string address (`image-set(`, `image(`, `cross-fade(`, `element(`, with their `-webkit-` forms; the whole declaration is dropped) in styles and in every attribute value
  (after style sheet escapes are read, so `\75rl(` is caught), removes `xml:base` everywhere, and writes a cleaned copy
  into a new document (`copyChildren` / `copyElement`). The copy is linear: xmldom re-indexes a parent's children on
  every removal and `setAttributeNS` scans the whole attribute list on every write, so the walk never removes a node and
  writes attributes with `createAttributeNS` and `setAttributeNode`. The parser runs with `locator: false` (positions
  are not read, and recording them cost about half the parse). There is no pattern matching on markup. A document that is not well formed, uses an entity, or does not start with a vector image
  root throws `SvgRejectedError`; `insertImage` then logs it and returns null, so nothing is stored
  (`POST /api/images/submit` answers 400). Rasters follow the same rule (`sanitizeRaster` in `sanitize.ts`): PNG, JPEG,
  GIF, WebP and AVIF are re-encoded (GIF and WebP with `animated: true`, so their frames survive; sharp reads only the first
  frame otherwise); a format with no re-encoder (`.apng`, `.bmp`, `.tif`, `.ico`, `.heic`, `.jxl`) or a file sharp cannot decode
  throws `ImageRejectedError` (the base of `SvgRejectedError`) and nothing is stored. Sharp cannot write an animated PNG,
  so APNG is refused, not flattened. A style element's text or a `style` attribute over `MAX_STYLE_TEXT_LENGTH` (256 KiB), or a document over
  `MAX_ATTRIBUTES` (200,000), is rejected. Embedded pictures: a data address in an `image` link, or any address whose
  label is an image type, is kept only when its base64 text is well formed, its bytes are a Portable Network Graphics,
  JPEG, GIF, WebP or AVIF file by their magic numbers (`svg-raster-embed.ts`), and its header states a size that the
  document's budget can pay (`cleanedEmbeddedRaster` in `svg-sanitize.ts`; the budget starts at `MAX_INPUT_PIXELS` per
  document and a refused picture costs nothing). The size comes from the header, never from the label, and nothing is
  decoded. A picture whose label is wrong (`img/png`) is rewritten to the type its bytes are, as a browser would sniff
  it; a label that is not an image type is read only on an `image` element, and anywhere else it is blanked. A
  correctly labelled picture is kept as written. AVIF is always refused, because its size sits in item tables this
  check does not read. Non-base64 addresses are blanked. A nested vector address (`data:image/svg+xml`) is blanked: the
  document inside it is neither cleaned nor measured, so a 12000 by 12000 picture one level down drew for about a
  second before this rule. Nothing is ever relabelled to a vector type. The renderer does not decode a `url()` data address in a style declaration (a 12000
  by 12000 embed in a fill drew nothing and took about 2 ms), so only `href`/`src` carry pictures. Other attribute values (path data) get no length cap, only the remote-load
  check. An animation (`animate`, `set` and the rest) is removed when it targets `href`, `src`, `base` or an `on*` attribute,
  or when a `to`, `from`, `by` or `values` value would change under the style cleaning. The vector
  changes were checked on the 4,441 files of the smoldapp sample: the copy walk gives byte-identical output for every
  file, against the previous in-place walk and against the sanitizer before the review round. The 3 files of 3 to 4 MB
  (about 97,000 attributes apiece) are kept by the 200,000 cap. The collector reads that artwork from disk, so no download
  cap applies to it. Measured with the copy walk, on one element on the development machine: 199,990 kept attributes
  take about 2.0 to 2.7 seconds, and 199,990 dropped ones about 0.9 to 1.2 seconds (most of it the parse); 150,000
  siblings to remove take about 1.5 seconds. Before the copy walk, 25,000 handler attributes took 8.6 seconds.
  The collector's `insertImage` also sanitizes on its own thread; that is left in place because the collector is a
  batch process with no deadline.
  A new route that sends image bytes must call `setImageSecurityHeaders`.
- `RANKING_SPACING = 1000` in `sync-order.ts` — groups sub-lists under providers
- **Sprites** (`server/image/sprite.ts`, `packages/sdk/src/sprite-layout.ts`): a list's logos on one sheet. The manifest
  (`/sprite/:p/:l`), the sheet (`…/sheet`) and the cascading stylesheet (`…/sheet.css`) all read one layout. The layout
  module is the single source for the token class names, the scope class, the layout version and the stylesheet text.
  The server imports it from the SDK's source (its `exports` point there in the repository); `publish-exports.mjs`
  rewrites the subpath to `dist` at publish. Tokens are placed in list order (`list_token_order_id`, then chain,
  address, entry id), never by image format, so the limit cuts the same rows for every endpoint. Vectors under
  `content=mixed` take no cell. The version hashes the settings and every placement, and a request that pins a stale
  `v=` answers 409, never a redirect. Plates and gaps use the single-image plate rules; a plated sheet is cut to 500
  tokens. The sheet is capped at 16,383 pixels a side and 25 million in all.
  Drawing is bounded like single plates: a sheet is charged in cells (1 unit a cell, 2 a plated cell) against a per-caller
  budget (3000 a minute) and a global one (20000 a minute), spent only when the sheet is drawn, and drawn through its own
  gate (`sprite-budget.ts`, 1 at a time). A refusal is `no-store` 429 or 503 with `Retry-After`. The manifest and
  stylesheet draw nothing but a string of vector pictures, and inline at most 4 MiB of them. Lifetimes: manifest,
  stylesheet and unpinned sheet 5 minutes (`SPRITE_INDEX_SECONDS`); a sheet pinned by `v=` a day
  (`SPRITE_VERSIONED_SHEET_SECONDS`), because the version names its layout.

### Image Bytes: the Store
Image bytes live in a content-addressed store (`packages/server/src/image-store/`, directory `IMAGE_STORE_DIR`,
layout `sha256/<2 hex>/<64 hex>`), not only in `image.content`. The server and the collector must share that
directory.
- `image_hash` is unchanged: it is the primary key and the public `/image/direct/<hash>` address, derived from the
  downloaded bytes, the source address and the extension. It is NOT a hash of the bytes served. `image.content_sha256`
  is (sanitized bytes, the file's name) and `image.byte_size` is their length. Link-only rows: length 0, no digest, no file.
- Write order: `insertImage` writes the file BEFORE the row, which may sit in a long transaction. A rollback leaves an
  orphan file (`images gc` removes it); a row never points to a missing file. `put` renews the age of a file it reuses.
- Read path: queries select `CASE WHEN content_sha256 IS NULL THEN content END` (`db/image-columns.ts`); routes call
  `withImageBytes` / `loadImageBytes` (`image-store/image-bytes.ts`), which take the bytes from the row when it has no
  digest and from the file otherwise. A missing file is logged and falls to the ordinary redirect / 404 branches. Never
  select `image.content` directly, and keep `res.contentType(ext).send(buffer)` so the ETag and 304s stay identical.
- `IMAGE_BYTES_IN_DATABASE` (default true) decides whether the database copy is still written. Turn it off only after
  `images export` and `images verify` have passed. A trigger from migration 0022 clears a digest that stops matching
  its bytes, which covers the previous release writing `content` during a rolling deploy.
- Operator command (`src/bin/images.ts`, `yarn workspace server run start:images <command>`): `export` (resumable, copies
  rows into the store), `verify [--rehash]` (exits 1 on any problem), `import` (rollback: bytes back into `content`),
  `gc` (dry run unless `--no-dry-run`; keeps files younger than `--grace-days`, default 7), `clear-database-copies [--no-dry-run] [--batch-size N] [--sleep-ms N]` (empties the `content` copy of each row whose store file checks out; a dry run unless `--no-dry-run`; refuses to run while `IMAGE_BYTES_IN_DATABASE` is true; exits 1 when a file is missing or wrong), `copy --from <spec>
  --to <spec> [--concurrency N]` (moves every blob between any two stores; resumable, since a blob the destination
  holds with the same length is skipped; each blob is hashed after reading and a mismatch is reported, never written;
  exits 1 on any problem), `resanitize [--no-dry-run] [--batch-size N] [--sleep-ms N] [--changed-list <path>]` (runs the
  current vector sanitizer over stored `.svg` and `.svg+xml` rows (`legacyExtensionRows` counts the second; `servableExt`
  serves both as `image/svg+xml`, and the extension is not renamed because it is part of the `image_hash` key); the summary's
  `rewrittenHashes` and the `--changed-list` file name every rewritten row, so an operator can purge exactly
  `/image/direct/<hash>` at the edge. `/image/direct/<hash>` is `immutable` for a year only for non-vector rows
  (`directRoutePolicy`); a vector row gets the ordinary lifetime because this command rewrites its bytes under the same address; dry run by default; a changed row also loses its `image_variant` rows in the same transaction (`variantsDeleted`; a dry run counts them, an unchanged or skipped row keeps its variants) and gets a new file in the store and a new
  `content_sha256` and `byte_size`, plus a new `content` if it kept a database copy, while `image_hash` stays and the old
  file stays for `images gc`; safe to repeat because the sanitizer is idempotent; a refused row or a missing file is
  reported and makes it exit 1). `<spec>` is a kind name or the `IMAGE_STORE` JSON. All of these go through the
  `BlobStore` interface, so they work on whatever `IMAGE_STORE` names; `gc` deletes only through `delete`.
- The `content` column stays. No migration drops it. Production runs with bytes off, so new rows have no copy in `content`. Older rows keep a duplicate copy there that nothing reads. `images clear-database-copies --no-dry-run` empties those duplicates, and then a plain `VACUUM image` (never `VACUUM FULL`, which locks the table every image lookup reads) lets Postgres reuse the space.

### Addresses a List Chose
A list is free to name any address, so nothing it names is fetched with a bare `fetch`. The collectors' `fetch`
(`src/fetch.ts`), the link-mode image loader and the submission probe all connect through
`createOutboundDispatcher` (`server/url-guard.ts`), which refuses a private address as each connection opens,
redirects included. The operator's IPFS gateways (`IPFS`) are exempt, by origin. `fetchImage` reads a local path only
inside `submodules/` and `src/harvested/`. `undici` stays at 8 because the server runs Node 26, whose own
`fetch` is undici 8; move both together. Node is pinned to 26.15.1 or later (CVE-2026-143945).

### Lists That Change Membership (jupiter)
- `list_token` rows are only ever added, so a token leaves a list only when the list moves to a new
  version. `collect/jupiter.ts` files a new version (patch + 1, `list-membership.ts`) when a feed's
  members differ from the published version, and none when they match. Superseded versions stay for
  the by-address image route.
- A list the run no longer produces (tag below `MIN_LIST_SIZE`, retired tag) gets one empty published
  version. `getLists` serves the newest published version even when empty, and never an unpublished
  one beside a published sibling.
- `pruneSupersededListVersions` (`db/list-versions.ts`) trims versions older than the newest three,
  but never a row that is the only imaged row for its token.
- A feed that fails or answers empty leaves its list alone.

### Top Tokens per Chain (coingecko-top-tokens)
Provider `coingecko-top-tokens`, one list per chain, `top-tokens-<chain id>` (for example
`/list/coingecko-top-tokens/top-tokens-56`). It is a provider of its own, not more lists under
`coingecko`: the full collector keeps its bare-chain-id lists, its unranked order and its ranking
slots, and a separate key lets this one fail, be ranked and be switched off alone. It sits directly
below `coingecko` in `collectable-order.ts`; both serve CoinGecko's own artwork, so it decides no
contested token.
- Sources: `/asset_platforms` (chain id to platform id, through `chain_identifier`), `/coins/list?include_platform=true`
  (address by platform), `/coins/markets?order=market_cap_desc&per_page=250` (rank, name, symbol, logo) and
  `/token_lists/{platform}/all.json` (decimals). A token is a coin with a valid contract address on the chain, in market
  capitalisation order. Native coins have no contract address and never appear. A token missing from the token list is
  stored with decimals 0, the value the full collector uses; an existing token row is never overwritten.
- Market pages are read until every chain has enough tokens, the pages end, or `COINGECKO_TOP_TOKENS_MARKET_PAGES`
  is reached. If a page fails, a chain that already has its full count is filed and every other chain keeps its list.
- Requests per run: 2, plus at most `COINGECKO_TOP_TOKENS_MARKET_PAGES` market pages, plus one token list per chain. With the
  defaults that is at most 39. `coingecko-client.ts` spaces them (12 s keyless, 700 ms Demo, 150 ms Pro, under 5 to 15,
  100 and plan-dependent calls a minute), waits `retry-after` (else 60 s) on a 429, and waits 5 s longer per retry on a
  5xx or dropped connection, up to 5 retries. Every attempt counts against CoinGecko's limit, so it takes its turn first.
- Membership versioning is Jupiter's (`versioned-lists.ts`, shared): same members reuse the version, a change files the next
  one, a chain that fails or answers nothing leaves its list alone, a chain dropped from `COINGECKO_TOP_TOKENS_CHAINS` is
  retired to one empty version, and images go through `fetchImageAndStoreForToken`.
- Settings: `COINGECKO_API_KEY`, `COINGECKO_API_PLAN` (`demo` or Pro, default Pro), `COINGECKO_TOP_TOKENS_COUNT`,
  `_CHAINS`, `_MARKET_PAGES`, `_INTERVAL_MS` (see `packages/docs/src/content/docs/self-hosting/`). The full `coingecko` collector still sends
  any key to the Pro host as a query parameter, which CoinGecko documents for Pro keys only; this collector follows the
  documented Demo and Pro forms.
- Plan: CoinGecko's pages do not state a plan requirement for these endpoints; the Demo documentation lists all four.

### Solana issuer metadata (solana-metadata)
Provider `solana-metadata`, one list, `issuer-metadata` on chain `solana-501`. It stores the logo each Solana token's
issuer names in the token's own metadata. It never scans the chain: it reads only the Solana tokens another provider
already holds (`getKnownChainTokens` in `db/solana-mints.ts`, which leaves out this provider's own lists), sorted by mint.
- Each mint is read with one `getMultipleAccounts` call, `jsonParsed`, up to 100 a call. A Token-2022 mint names its
  metadata address in its `tokenMetadata` extension. A mint without a non-empty address there is looked up in its Metaplex
  metadata account (the program-derived address for `"metadata"`, the program id and the mint). That record must be a
  metadata account for this mint. Empty means no image, silently.
- The metadata document is fetched with `fetchJSON` (`db/fetch-json.ts`), so it goes through `../fetch`: the IPFS gateway
  rewrite and the private-address guard. `image` in the document is the logo address; only http, https or ipfs addresses
  are kept. Image storage goes through `fetchImageAndStoreForToken`, so sanitizing, the image store and attribution apply.
- Failures: a document that cannot be read, or a logo the pipeline refuses, is logged once and skipped. A failed JSON-RPC call
  (after retries) throws, which fails the provider for that pass.
- Membership is versioned like Jupiter's (`resolveListVersion`, `publishWalkedList`): the list's members are the mints that
  name a logo. The list is published only when at least one logo was stored.
- Rank: between `ethereum-lists` and the icon sets, below every curated list and aggregator. `chainlist` stays last.
  The rank is a judgement, since this art is the issuer's own but unreviewed.
- Settings: `SOLANA_RPC_URL`, `SOLANA_RPC_INTERVAL_MS` (see the settings table above). The public endpoint is the default.
- Checked against mainnet on 2026-12-27 (read only): 22 mints (the 20 newest Jupiter tokens, PayPal USD, USDC) gave 21 logos,
  all 21 Token-2022 mints. Eight classic SPL mints gave five logos through the Metaplex path. Logo hosts were ipfs.io (15),
  and one each of turbo-gateway, axiom-cdn, gmgn.ai, a DigitalOcean Spaces host, pbs.twimg.com and HubSpot.

### Etherscan collector (API V2)
The old `etherscan` collector scraped explorer pages with a headless browser and was removed. The current
`collect/etherscan.ts` uses the documented Etherscan API V2 under the same provider key `etherscan`, so existing
rows and `/list/etherscan/top-tokens` stay valid (that list is frozen and empty).
- Etherscan has no endpoint that ranks tokens (docs.etherscan.io/endpoint-overview). The collector fetches
  `tokeninfo` for tokens that other providers' lists already rank (`getTopTokenAddresses`, `ETHERSCAN_SOURCE_LISTS`). The default reads the `coingecko-top-tokens` lists
  (`top-tokens-<chain id>`, above) first, then routescan's `top-tokens*` lists; a token both name keeps its earlier place.
  The provider key and list key prefix are constants in `coingecko-top-tokens-settings.ts`, which Etherscan imports.
- `tokeninfo` is API Pro (Standard plan and up), 2 calls per second on every plan; the free plan covers only some
  chains. Nothing assumes what the key may do: discovery runs a probe (`etherscan-capability.ts`), once per run, and
  the collector uses only chain and endpoint pairs that answered `ok`. Others get one log line each, are not
  failures, and are not retried. A free key therefore collects nothing and logs why.
- A refusal in the middle of a chain stops that chain and leaves its published list as it was. Lists are
  `top-tokens-<chainId>`, versioned by membership through `versioned-lists.ts` (shared with Jupiter and `coingecko-top-tokens`).
- `etherscan-response.ts` classifies answers from their text (status 0 with the reason in `message` or `result`);
  tests use the exact refusal strings in `__testing__/etherscan-fixtures.ts`. Add a new refusal there first.
- Operator command: `yarn workspace server run start:etherscan check` prints what the key can use (never the key)
  and exits 1 when no chain can be collected.
- Rank: just below `arbitrum`, below every curated list and aggregator. A precaution, not a measurement; revisit
  once a key that can call `tokeninfo` has produced data.
- The `image` field is the logo. Only an absolute address is kept; a relative one is dropped because its host is
  unknown per chain. This is unverified against live data (no key that can call `tokeninfo` has been available).

### Token List Ordering
- `applyOrder()` in `db/index.ts` — CTE with dense_rank window function
- `dedupe` flag: true = WHERE rank=1 (image endpoints), false = all rows (token lists)
- `sorted` flag: true = ORDER BY ranking (tokensByChain), false = no sort (merged)

### Token Search
`GET /list/search?q=` — `searchTokens()` in `db/index.ts`, handler in `list/handlers.ts`.
- Two stages. The first reads `token`, scores each match by relevance tier and by how many
  list entries carry it, and cuts to the candidate limit. The second resolves the winning
  list entry for the survivors only.
- Both scores must stay in the first stage. Anything applied after the cut is sorting
  whatever the cut kept, which is the bug that made "usdc" answer with a bridged token on
  an obscure chain while USD Coin was never a candidate.
- Final order: relevance tier, then popularity, then provider ranking. Ranking is last of
  the three because it orders providers, not tokens.
- Migration `0016` adds the pg_trgm indexes the substring predicate needs. Without them the
  query falls back to a full scan of `token` — correct, roughly seven times slower, and the
  handler neither tests for them nor changes behaviour.
- The route registers **before** `/:providerKey`, which would otherwise swallow it.

### Documentation Site (`packages/docs`)
A Starlight (Astro) site: guides, a generated endpoint reference, and contributor notes. Production is
`docs.gib.show`, staging is `docs-staging.gib.show`. Run it with `yarn workspace docs dev`.
- **Pages.** Content lives in `packages/docs/src/content/docs/`: `index.mdx` (splash), then one directory per
  sidebar group, in this order: `getting-started/`, `api-reference/`, `list-management/`, `self-hosting/`,
  `contributing/`, `design/`. Groups fill themselves from their directory. `design/` holds the design language
  (`design-language.mdx`, with `src/components/SwatchGrid.astro` for colour swatches); it is not one of the
  directories joined into the guide files, so it may use MDX components freely. Naming: "Gib" is the software,
  "gib.show" is the public instance. Every page needs `title`, `description` and
  `sidebar: { order: N }` in its frontmatter. The sidebar then adds the generated endpoint reference.
- **Endpoint reference** (`/reference/`). `scripts/generate-openapi.ts` writes `generated/openapi.json` from
  `packages/server/src/server/openapi.ts` on every build and dev start, and `starlight-openapi` renders it. The file is
  not committed, so the reference cannot drift from the code. Adding a route to `openapi.ts` (which CI already
  demands) is all it takes to document it.
- **One source for the old markdown URLs.** `/skills/api-reference.md`, `/skills/list-management.md` and
  `/skills/self-hosting.md` (linked from `/llms.txt`) are not separate documents. After `astro build`,
  `scripts/generate-guides.ts` joins each content directory in sidebar order into one file under
  `packages/docs/dist/skills/`: frontmatter removed, the page title as a `##` heading, page headings one level
  lower, MDX-only syntax removed (see `scripts/guides.ts` for exactly what a page may contain). `docs.ts` serves
  only the generated file; a guide that has not been built answers the ordinary 404. Edit the pages, never the
  output. `docs/terms.md` and `/terms`
  are separate and unchanged.
- **Serving.** No separate container. `server/docs-site.ts` serves `packages/docs/dist` when the request's host
  name is in `DOCS_HOSTNAMES`. On those hosts it answers every request (the site, or the site's own 404 page), so
  the API does not answer there; on every other host it passes the request on, so the site does not answer on
  `gib.show`. `_astro/*` is cached for a year as immutable; HTML is `no-cache`. The setting is matched against the
  `Host` header, so a proxy in front must pass the original host name through. The `Dockerfile` builds the site in its
  own stage and copies only `dist` into the runtime image. Set `DOCS_SITE_URL` at build time for staging
  (`https://docs-staging.gib.show`); it feeds the sitemap, canonical links and the absolute links in the joined guides.
- **No native `<select>`: menus only** (owner rule, written up in `design/design-language`).
  - Starlight's theme picker is a `<select>`, so `astro.config.mjs` overrides `ThemeSelect` with
    `src/components/ThemeMenu.astro`: a menu button (WAI-ARIA menu button pattern) that keeps Starlight's behaviour
    (`starlight-theme` in `localStorage`, `data-theme` on `<html>`, auto follows the system live; Starlight's inline
    `ThemeProvider` script still prevents the flash). `starlight-openapi` draws two more selects in the endpoint
    reference (media type and code sample pickers). Its imports are relative, so `src/lib/openapi-menu-redirect.ts`
    is a Vite plugin that answers them with `src/components/openapi/ContentMenu.astro` and `SnippetMenu.astro`.
    All three menus share `src/lib/menu-controller.ts` (behaviour) and `src/styles/menu.css` (look). When
    `starlight-openapi` is upgraded, check those two components still match the plugin's contract.
  - Docs enforcement: `yarn build` runs `scripts/check-no-select.ts` after `astro build`; it fails and names every
    built HTML file that contains a `<select` element (logic and tests in `scripts/no-native-select.ts`).
  - Interface enforcement: `packages/ui/eslint.config.js` forbids the JSX `select` element
    (`no-restricted-syntax`), so `cd packages/ui && yarn lint` fails on one.
- **Home page hero.** The logos beside the title are `hero.image.html` in `index.mdx` (plain markup, CSS 3D
  animation in `src/styles/hero-logos.css`, no script): a tilted disc with the Gib coin fixed at its centre and
  seven logo slots riding two rings. The fixed disc and coin are the frame of reference; the owner rejected a
  whole-cloud sway with nothing still ("a mobile with no frame of reference"). Each slot holds three logos and swaps
  to the next one three quarters into a lap, when it is behind the coin. Moving layers are zero-size points, because
  full-size 3D layers that cross render a visible box edge in Chrome; for the same reason the coin floats wholly
  above the disc. Sizes are `cqi` units, so the scene scales with Starlight's column. Logos load lazily from
  `https://gib.show/image/...` (production, because staging may lack data); use vector or at least 256 px sources so
  none look blurry. `aria-hidden`; under `prefers-reduced-motion` the animations are paused, not removed, so the
  slots stay spread round the rings; hidden below 50rem where Starlight stacks the hero. Check each URL answers 200
  before changing the set.
- **Checks.** `yarn workspace docs run check` (types for the scripts and content configuration), `yarn lint` from the
  package, and the `docs` CI job builds the whole site. The build scripts are the only testable code; they sit at
  100% like every other workspace (that now includes `src/lib/`, whose DOM tests use `// @vitest-environment jsdom`).
  `packages/docs` is outside the root `tsconfig.json`.

### Storybook (`packages/ui`)
A catalog of the reusable interface components, published inside the documentation site at `/storybook/`
(docs page: `packages/docs/src/content/docs/design/storybook.md`).
- **Where things live.** Stories sit beside their component as `<Component>.stories.tsx`. `.storybook/main.ts` reuses
  the interface's `vite.config.ts` and removes its three build-only plugins by name (`prerender-home`,
  `inline-stylesheet`, `service-worker`); a new build-only plugin there must be added to that list. `.storybook/preview.tsx`
  wraps every story in the query client, theme, settings and Studio providers, and the toolbar **Theme** item sets the
  `dark` class through the real `ThemeProvider`. Fixtures and the `fetch` stand-in are in `src/lib/storybook/`; a story
  lists the paths it needs under the `mockApi` parameter and every other path answers 404, so no story reaches a network.
- **The rule.** Every new reusable component gets a story in the same change, with the empty, loading, error and
  long-text states where they apply. Stories must not use the native `select` element.
- **Coverage.** `*.stories.{ts,tsx}` and `src/lib/storybook/**` are excluded from the `ui` coverage include, because they
  are documentation, not application code. `src/lib/storybook/stories.test.tsx` renders every story in jsdom, so a
  component change that breaks a story fails the ordinary test run. Lint and the typecheck still cover stories and `.storybook/`.
- **Publishing.** `yarn workspace docs build` runs `build:storybook` (in `ui`) and `scripts/copy-storybook.ts`, which
  copies `packages/ui/storybook-static` to `packages/docs/dist/storybook`. The `Dockerfile` docs stage copies
  `packages/ui` for that; the runtime image is unchanged. `docs-site.ts` serves `/storybook/` like any other docs path;
  `storybook/assets/*` (hashed) is immutable and HTML is `no-cache`. Storybook's built `.html` files hold no `<select`, but
  the manager's JavaScript bundles under `dist/storybook/sb-*` mention it, so any check of the built site for native
  selects must scan HTML only or skip `dist/storybook/`.

### Design Tokens (colour)
**Name a colour by its role, never by its value.** `--color-cyan-500` is wrong (under another theme it may not be
cyan); `--color-accent-secondary` is right. A name never holds a hue, a mode word (`light`, `dark`) or a scale number.
- `packages/ui/src/app.css` defines each role as `--ui-<role>`: light value on `:root`, dark value under `.dark`.
  `@theme inline` exposes `--color-<role>`, so `text-content-muted` or `bg-surface-raised` follows the theme with no
  `dark:` variant. A role with no `.dark` entry is the same in both themes. Values name Tailwind's palette
  (`var(--color-gray-900)`) on purpose: it keeps alpha mixing at run time, which kept every pixel identical.
- Components never use a raw palette class (`text-gray-400`, `bg-red-50`). The `design/no-raw-palette-classes` lint rule
  (`packages/ui/eslint-rules/design-tokens.js`) fails on one, and `src/design-tokens.test.ts` fails on a token name with a
  hue, mode word or scale number. `white`, `black`, `transparent` stay allowed for fills that never change with the theme.
- A role ending in a number (`content-muted-2`) is a near duplicate kept so no colour changed. Folding them is a
  deliberate visual change, not a refactor.
- The design language page of the docs site builds its role tables from `app.css`, so there is no second list to update.

### UI Utils Pattern
Pure functions extracted from components live in `packages/ui/src/lib/utils/`:
- `formatting.ts` — formatBytes, detectImageFormat, buildImageUrlWithSize, truncateAddress, generateRepoName
- `token-search.ts` — searchTokens, scoreTokenMatch, SEARCH_RELEVANCE, getPopularChains, countResults, isCacheHit, parsePathParams (the local filter over an already-loaded chain; the cross-chain search is `hooks/useTokenSearch.ts`)
- `code-output.ts` — shadowToCSS, shapeToCSS, buildImageUrl, buildNetworkUrl
- `list-order.ts` — isDefaultOrder, reorderArray, DEFAULT_PROVIDERS
- `dedup-tokens.ts` — deduplicateTokens, mergeTokenIntoMap

Components import from these — do not re-inline logic that's been extracted.

## CI

Workflow: `.github/workflows/test.yml` — 10 job definitions (lint, typecheck, build, docs, unit-test,
vitest, coverage, browser-test, billing-journey, integration-test). `vitest` and `coverage` are matrices over the
six workspaces and `typecheck` is a matrix over two configurations, so a run reports 21 jobs.
`billing-journey` runs `yarn workspace ui run test:billing-journey` on the runner: Postgres 16 in a Docker container
on 127.0.0.1:54335, the server, a chain stub and a fake facilitator, with the interface dev server started by
Playwright. It is independent of staging. When it fails, the job uploads `billing-journey-failure` (screenshots and
the Playwright HTML report, kept 14 days).
`coverage` fails independently of `vitest`: every test can pass while a threshold breach turns
the run red.

Adding a route means adding it to `openapi.ts` in the same change. `openapi-coverage.test.ts`
scans every router module for its registrations and fails on any path the definition does not
describe, naming the route and the file it came from. It reads the source rather than the
Express router because Express 5 discards mount paths and `image/index.ts` registers via
`router.use`, so a stack walk would find no image endpoint and report success. A new
`router.use` in `routes.ts` also fails it until it is added to that file's `MOUNTS`.

Only `packages/server` and `packages/ui` are type-checked by the `typecheck` job, and `packages/docs` by its own
`docs` job (`yarn workspace docs run check`). Nothing type-checks the other three
workspaces, and `yarn workspace ui run build` is a bare `vite build`, which strips types without
reading them — so the `typecheck` job is the only thing standing between a type error and
master.

### Two TypeScript versions
`typescript` is 6.x and `@typescript/native` (root only) is TypeScript 7. typescript-eslint
loads the classic JavaScript compiler API, which TypeScript 7 does not ship, and its peer range
stops below 6.1 — so lint and the editor run on 6 while every typecheck and build runs 7
through `scripts/tsc7.mjs`. Both packages name their binary `tsc`, and the bare `tsc` link
belongs to 6, so callers go through the runner: the workspace `build` scripts, the CI
`typecheck` and `publish-sdk` steps, and both `Dockerfile` and `Dockerfile.worker` copy the runner
in before building — a new image that runs `yarn run build` must do the same.
A type error that only 7 reports reaches the typecheck, not the editor.

The usual alias trick (`"typescript": "npm:@typescript/typescript6@…"`) fails under Yarn:
its built-in compatibility patch attaches to any dependency named `typescript` and breaks on
that package's different file layout. When typescript-eslint supports TypeScript 7, move
`typescript` to 7, delete `@typescript/native` and the runner, and point callers back at `tsc`.

- `docker-compose.ci.yml` overrides `shm_size: 16g` → `256m` for CI runners
- Integration test: docker compose up postgres + migrate + server, then `yarn run test`
- Lint runs per workspace via `yarn lint` (prettier + eslint), from that
  workspace's directory. The `lint` job runs `packages/server` and `packages/ui`
  as separate steps so a failure names which one broke. The interface was left
  out for a long time and drifted to 187 findings, more than half of them about
  `coverage/` and `dist/` — generated output nobody had told the linter to skip.
- ESLint config: `packages/server/eslint.config.js` (flat config; `packages/ui` has its own) —
  `argsIgnorePattern: '^_'`. Both packages migrated off `.eslintrc` some time ago. The project
  now runs eslint 10, moved up from eslint 9 in 2026-09. Eslint 10 needs Node version 20.19 or
  higher, Node version 22.13 or higher, or Node version 24 or higher; our Node version 26
  satisfies this. Three new rules joined `eslint:recommended` in this release. Two of them,
  `no-useless-assignment` and `preserve-caught-error`, found real issues in
  `packages/server/src/collect/` and `packages/server/src/server/list/handlers.ts` — dead
  variable initializers, and two thrown errors that dropped their original cause. Both are
  fixed in the source, not suppressed. The third new rule, `no-unassigned-vars`, found nothing.
  Changed JSX reference tracking did not surface new findings in `ui` for this codebase.
  `typescript-eslint` moved to a version whose peer range includes eslint 10.

## Conventions

- Server tests: `*.test.ts` alongside source in `packages/server/src/`
- UI tests: `*.test.ts(x)` alongside source; use vitest config from `packages/ui/vitest.config.ts` (jsdom env)
- Vitest runs — NOT mocha. The `node --test` runner in CI is for legacy sync-order/db-batch tests only.
- Never run UI tests from root without workspace — they need the jsdom environment from `packages/ui/vitest.config.ts`

## Key Files

| File | Purpose |
|------|---------|
| `packages/server/src/db/index.ts` | All DB query functions (43+), `applyOrder` CTE |
| `packages/server/src/db/schema.ts` | Drizzle table definitions |
| `packages/server/src/db/sync-order.ts` | Provider ranking computation, startup sync |
| `packages/server/src/server/image/handlers.ts` | Image API routes, format validation |
| `packages/server/src/server/image/resize.ts` | Sharp resize pipeline, variant caching |
| `packages/server/src/server/list/handlers.ts` | Token list API routes |
| `packages/server/src/server/list/utils.ts` | normalizeTokens, tokenFilters |
| `packages/server/src/server/submissions.ts` | List submission CRUD + auto mode |
| `packages/server/src/collect/collectables.ts` | Provider registry, order = priority |
| `packages/ui/src/lib/components/StudioBrowser.tsx` | Token browser with virtualizer |
| `packages/ui/src/lib/contexts/StudioContext.tsx` | Studio state (appearance, badge, code) |

## IPFS publishing

Each served token list, each stored raster logo and one NOTICE file can be published to IPFS, pinned through Pinata, and served back from this server. Vector images are never published.

- **Deterministic copy.** `server/list/ipfs-snapshot.ts` builds the bytes. Rows and entries are sorted, keys are sorted at every depth (`canonicalJson`), the `timestamp` is `list.createdAt` (fixed for a version), and logos use `IPFS_PUBLIC_BASE_URL`, never the request host. The same rows give the same bytes, so the same sha256 and no new upload. `/list/:p/:l` output is unchanged; the base address defaults to `config.rootURI`.
- **Pinning.** `pinFileToIPFS` with `cidVersion: 1` and `pinataMetadata.name` (`gib list <provider>/<list> <sha256 prefix>`) sends the exact bytes. Pinata groups are not used. The publisher paces requests with `ipfs/pacer.ts` (`IPFS_PUBLISH_REQUESTS_PER_MINUTE`, default 120), and `sendWithRetry` honours `Retry-After` on a 429.
- **Tables.** `ipfs_published (cid pk, sha256, kind, byte_size, published_at)` maps a CID to the bytes it names. `list_ipfs_snapshot (list_id, sha256, cid, published_at, unpinned_at)` records which snapshot of which list is pinned; unique on `(list_id, sha256)`. Migration `0025_ipfs_publish`. `image_store_cid` is unchanged and belongs to the image-store adapter.
- **Bytes in the image store.** A snapshot's bytes go into the image store under their sha256, so `/ipfs/:cid` serves them from our own store and re-hashes them. The `images gc` keep-set reads `ipfs_published.sha256` as well as `image.content_sha256`, in both the scan and the check before a delete. Removing that second read would let gc delete a served copy.
- **No automatic unpinning.** The publisher never unpins a list snapshot or a notice, so older snapshots stay pinned. `GET /list/:p/:l/ipfs` lists only the two newest older snapshots, in `previous`. The `unpinned_at` column is set only on rows that an older retention rule unpinned, and its reads stay.
- **Command.** `yarn workspace server run start:ipfs publish-lists [--no-dry-run] [--concurrency n] [--provider k] [--list k]`. Dry run is the default. The token is `IPFS_PUBLISH_PINATA_TOKEN`, from the environment only. Exit 1 on any failed step, after the run finishes. `bin/ipfs.ts` is only wiring; the logic is `ipfs/publish-command.ts` and `ipfs/publish-lists.ts`.
- **Routes.** `GET /ipfs/:cid` (in `routes.ts`) serves only published CIDs; the CID shape is checked before any lookup, and the image security headers go on every answer. `GET /list/:p/:l/ipfs` (in `list/index.ts`, ahead of the versioned route) returns the index. Both are in `openapi.ts`, and `openapi-coverage.test.ts` counts them.
- **Caching.** The Cloudflare content cache rule must include `/ipfs/*` (done on the live zone; keep `packages/docs/src/data/edge-cache-rules.json` in step).
- **Images.** `ipfs publish-images [--no-dry-run] [--limit n]` (`ipfs/publish-images.ts`) pages `listIpfsEligibleImages`, skips digests already recorded with kind `image`, re-hashes the stored bytes (a mismatch is a failure and nothing is pinned), pins them with `pinFileToIPFS` and records the CID with its media type (`ipfs_published.content_type`, migration `0026`). A run that stops halfway resumes, because recorded images are skipped. `--limit` caps uploads per run.
- **Notice.** Each images run also builds the NOTICE (`server/image/ipfs-notice.ts`) over every published image's attribution (`listImageAttribution`, one list row per digest). If its digest is new it is pinned (kind `notice`, `text/plain`), older notices stay pinned. `currentNotice` returns the newest notice row by `published_at` (CID as tie-break), and that appears as `notice: { cid, uri }` in `GET /list/:p/:l/ipfs`.
- **`logoAddresses=ipfs`.** `ipfs/published-image-cids.ts` answers the digest-to-CID lookup from `ipfs_published` (kind `image`) in one query. A logo without a published copy keeps its gib.show address.
- **Orphans.** `ipfs unpin-orphans [--no-dry-run]` (`ipfs/unpin-orphans.ts`, manual only) unpins published images no stored image names, and forgets a row only after its unpin succeeds.
- **After each collection pass.** `ipfs/after-collection.ts`, called from `bin/collect.ts` after `collect.main` succeeds, runs publish-lists then publish-images (not dry runs) when `IPFS_PUBLISH_PINATA_TOKEN` is set. It logs one line when the token is absent, and never throws. The real publishers are wiring in `bin/ipfs-publishers.ts`. Production collects every 6 hours, so publishing follows at that rate.
- **Pin names and the file check.** Pinata reads a `/` in a pin name as a folder. `ipfs/pin-name.ts` (`sanitizePinName`) turns each `/` into `:`, for lists, images and the notice alike. `assertPinataAnswerIsFile` (`image-store/ipfs.ts`) requires a one-block file (at most 262,144 bytes) to come back with `rawCidFromSha256` (`ipfs/cid.ts`) of its digest, and records nothing otherwise.
- **Shared Pinata account.** Staging and production share one account, and staging's key may not unpin. Nothing unpins automatically, so both environments do the same work and neither removes the other's pins. Only the manual `ipfs unpin-orphans --no-dry-run` unpins; a refused unpin (HTTP 403) is a failure that names the right, and keeps the row pinned. See `packages/docs/src/content/docs/self-hosting/ipfs.md`.
- **One run at a time.** Every pinning or unpinning run holds the Postgres session advisory lock `4781961273708451737` (`ipfs/publish-lock.ts`, one dedicated connection); a manual run that finds it held exits 3 with `{ skipped: "locked" }`, a collection pass logs and skips, and dry runs take no lock.

## IPFS gateway scoring

Every fetch of an `ipfs:` address, and of an address on a retired public gateway, tries the configured gateways in
an order that learns from the answers (`packages/utils/src/gateway-score.ts`, the shared fetch in `fetch.ts`).
- **What counts.** A served answer (its time feeds an average), and a gateway refusal: HTTP 429, 403, any 5xx, or a
  connection failure or timeout. A 404 or any other answer is about the file, so it changes nothing. A request the caller
  abandoned changes nothing either.
- **Order.** Gateways in a pause are skipped. A gateway whose pause has just ended gets its trial first in its group.
  Configured gateways come before retired hosts, and each group is sorted by score: response time divided by reliability.
  Reliability is a smoothed served share that recovers toward 1 with a one-hour half-life, so a demoted gateway is tried
  again. When every gateway is paused, only the one whose pause ends first is tried.
- **Pauses.** Three refusals in a row pause a gateway for 15 minutes. A refusal after the pause ends doubles it, up to 48
  hours. A served answer resets the gateway. The three-refusal limit keeps one bad moment from dropping a gateway.
- **Persistence.** The collector loads the `ipfs_gateway_score` table at the start of a pass (`bin/collect.ts`, after
  migrations) and saves it at the end. The server process uses the same in-memory scorer for its own shared fetch, but
  it does not load or save the table: its traffic is small, and the collector is the heavy user. A failed load or save is
  logged and the pass carries on.
- **Retired hosts** and the private-address guard keep their existing behaviour. The scorer only changes the order and
  the skipping.
- **Tests.** Scoring is pure and tested without timers or a database. The fetch tests pass their own store with a fake
  clock. `db/gateway-scores.ts` maps rows and runs the two queries through the drizzle harness.

## Billing

Account credit bought with x402 payments. Operator guide: `packages/docs/src/content/docs/self-hosting/billing.md`; API
guide: `packages/docs/src/content/docs/api-reference/account-and-billing.md`.
- **Code.** `billing/` (settings, sign-in, top-up, the store and its Postgres adapter, pending-credit writes) and
  `server/account` and `server/billing` (the routes). `bin/billing.ts` is the operator command (`start:billing list|apply`).
- **Off by default.** `BILLING_PAY_TO` unset: the sign-in routes work and `/billing/top-up` answers 503.
- **Order matters.** A payment is written as `pending` before it settles, and a settled payment is credited in its own
  step. A crash between the two leaves a row that `start:billing apply` resolves. Never credit before the row is settled.
- **Tests.** The Postgres adapter runs only when `BILLING_TEST_DATABASE_URL` is set, and then applies every migration
  first (`billing/postgres-store.database.test.ts`). Without it the suite skips those tests.
- **Later.** Smart-account wallets are not recognised yet; prices and caps are placeholders; the daily slot charge is not built.

## NFT item images
- Route: `GET /image/:chainId/:address/:tokenNumber` (`server/image/item-handlers.ts`); the collection picture is `GET /image/:chainId/:address`. Logic is in `src/item-image/`. Standards, data documents and the caching rules are on the docs page `api-reference/item-images`.
- Storage: `item-store.ts` keeps hot pictures (bounded by `ITEM_HOT_MAX_ITEMS` and `ITEM_HOT_MAX_BYTES`, least recently requested evicted first) and pinned contracts (never evicted). `last_requested_at` is written at most once per `ITEM_TOUCH_INTERVAL_MS`, so eviction order is exact to that window.
- Invalidation: `invalidation-pass.ts`, run by `bin/collect.ts` after collection, reads ERC-4906 and ERC-1155 `URI` logs for stored contracts from `item_event_progress` (migration 0033). It never fails the pass. Event decoding is pure in `invalidation-events.ts`.
- ERC-404 is detected only when `decimals()` and token 1 (`ownerOf` or `tokenURI`) both answer; `decimals()` alone also matches an ERC-20.
- Animated rasters: sharp counts all frames against its limit, so animated GIF and WebP read their frame size first and then decode under `MAX_ANIMATED_INPUT_PIXELS` (32 million), while each frame keeps `MAX_INPUT_PIXELS`.
- Followed contracts (`ITEM_FOLLOWED_CONTRACTS`, `follow-config.ts`, `follow.ts`, `follow-pass.ts`): reconcile runs after invalidation in `bin/collect.ts` and pins each configured contract with `from_configuration` set (migration 0037). It removes only those configuration pins that are no longer listed, and it never touches an account or manual pin. Prewarm runs last, after publishing: it walks each contract's token list from a cursor in `item_follow_progress`, within `ITEM_FOLLOW_PREWARM_PER_PASS` pictures and `ITEM_FOLLOW_PREWARM_SECONDS`, and stops a contract after five `unavailable` answers in a row. The list wins: a manual unpin of a configured contract is re-added next pass. Operator view: `start:item-store list` shows the source of each pin.
