import * as path from 'node:path'
import { fileURLToPath } from 'node:url'
import { readLimit } from './src/runtime/read-limit'
import { readSwitch } from './src/runtime/read-switch'
import { readHostnames } from './src/runtime/read-hostnames'
import { readEtherscanSettings } from './src/collect/etherscan-settings'
import { readBillingSettings } from './src/billing/settings'
import { readFollowedContracts } from './src/item-image/follow-config'

const database = {
  url: process.env.DATABASE_URL || 'postgres://gibassets:password@localhost:5876/gibassets',
  name: process.env.PGDATABASE || 'gibassets',
  user: process.env.POSTGRES_USER || 'gibassets',
  schema: 'public',
  ssl: false,
}
const rootURI = process.env.ROOT_URI || 'http://localhost:3456'

/**
 * Bearer token guarding admin endpoints (submission moderation and the
 * approved-submissions feed). Unset by default — admin endpoints respond
 * 401 until ADMIN_TOKEN is configured.
 */
const adminToken = process.env.ADMIN_TOKEN
let cacheSeconds = process.env.CACHE_SECONDS
if (!+(cacheSeconds as string)) {
  cacheSeconds = `${60 * 60}`
}

/**
 * How long a previously-fetched token/network logo is treated as fresh before it
 * is re-downloaded, in milliseconds. Controlled by the IMAGE_MAX_AGE_HOURS
 * environment variable (whole or fractional hours).
 *
 * The collect worker runs every 6 hours, so the previous hardcoded 6-hour window
 * sat exactly on the cron boundary — nearly every logo was re-fetched on every
 * run, which dominated collection time. Defaulting to 7 days means each run
 * reuses existing logos and only downloads images for genuinely new tokens, while
 * a changed logo still refreshes within a week. Lower it (e.g.
 * IMAGE_MAX_AGE_HOURS=24) for fresher logos at the cost of slower runs, or raise
 * it for faster runs.
 */
const imageMaxAgeHours = +(process.env.IMAGE_MAX_AGE_HOURS as string) || 24 * 7
const imageMaxAgeMs = imageMaxAgeHours * 60 * 60 * 1000

/**
 * How much work the collector does at once. Every value is a whole number of at least one;
 * anything else falls back to the default (see `readLimit`). The defaults are the values
 * the code used before they were settable, so an unset deployment behaves as it always did.
 * A small host lowers them: each unit is a buffered download plus an image re-encode.
 *
 *   COLLECT_PROVIDER_CONCURRENCY  providers collected in parallel          (default 4)
 *   IMAGE_FETCH_CONCURRENCY       logos downloaded at once while a list's
 *                                 tokens are stored                         (default 8)
 *   IMAGE_PREWARM_CONCURRENCY     logos downloaded at once while a list is
 *                                 prewarmed                                 (default 8)
 *
 * `--concurrency` on the collect command still overrides the provider setting.
 */
const concurrency = {
  providers: readLimit(process.env.COLLECT_PROVIDER_CONCURRENCY, 4),
  imageFetches: readLimit(process.env.IMAGE_FETCH_CONCURRENCY, 8),
  imagePrewarm: readLimit(process.env.IMAGE_PREWARM_CONCURRENCY, 8),
}

/**
 * Bounds for sharp, the image library, applied once at start-up by both processes
 * (see `applySharpLimits`). Its own defaults let the cache grow to 50 MB, keep 100
 * files open and run one thread per core, which a small host cannot afford.
 *
 *   SHARP_CACHE_MEMORY_MB  pixel cache size in megabytes   (default 16)
 *   SHARP_CACHE_ITEMS      most operations kept in cache   (default 64)
 *   SHARP_CONCURRENCY      threads libvips may use         (default 1)
 *
 * The file cache is always off: nothing here reads the same file twice.
 */
const sharp = {
  cacheMemoryMegabytes: readLimit(process.env.SHARP_CACHE_MEMORY_MB, 16),
  cacheItems: readLimit(process.env.SHARP_CACHE_ITEMS, 64),
  concurrency: readLimit(process.env.SHARP_CONCURRENCY, 1),
}

/**
 * How many plated images (`?bg=`, `?contrast=`) the server draws at once. A plate is drawn on
 * demand and never stored, so this is what keeps a burst of different colours from taking every
 * thread and all the memory. Others wait in a line eight times this long; past that the server
 * answers 503 with `Retry-After`. Defaults to `SHARP_CONCURRENCY`, since each draw is a sharp job.
 *
 *   PLATE_RENDER_CONCURRENCY  plates drawn at once   (default: SHARP_CONCURRENCY, 1)
 */
const plateRenders = {
  concurrency: readLimit(process.env.PLATE_RENDER_CONCURRENCY, sharp.concurrency),
}

/**
 * Sprite sheets drawn at once (SPRITE_RENDER_CONCURRENCY, default 1). A sheet holds its slot for seconds, so the
 * default is one: a second sheet waits in a short line, and past that the caller is told to try again.
 */
const spriteRenders = {
  concurrency: readLimit(process.env.SPRITE_RENDER_CONCURRENCY, 1),
}

/**
 * Directory that holds the content-addressed image store (see `image-store/`).
 * Set IMAGE_STORE_DIR to move it, for example onto a volume that outlives the
 * container. The default sits in the repository root and is ignored by git.
 */
const imageStoreDirectory = process.env.IMAGE_STORE_DIR
  ? path.resolve(process.env.IMAGE_STORE_DIR)
  : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'image-store')

/**
 * Which kind of storage holds the image store: `local` (the default), `s3`, `gcs`, `azure`, `ipfs`,
 * or JSON describing a `tiered`, `mirrored` or `fallback` combination. The text is only read
 * here; `image-store/store-config.ts` parses it and reads each kind's own settings, so a mistake
 * is reported at start-up by name. See the self-hosting pages in `packages/docs/src/content/docs/self-hosting/` for every setting.
 */
const imageStore = process.env.IMAGE_STORE?.trim() || 'local'

/**
 * Whether new and refreshed images still keep their bytes in the `image.content` column, as
 * well as in the image store. Controlled by IMAGE_BYTES_IN_DATABASE (default true).
 *
 * The store is always written. This switch only decides whether the database copy is written
 * too. It stays true until `images export` has filled the store from the existing rows and
 * `images verify` has passed, because the previous release reads the column and a rollback
 * to it needs the bytes there. Set it to false to stop writing bytes into the database; rows
 * written afterwards carry a NULL `content`, and every reader goes through the store.
 */
const imageBytesInDatabase = readSwitch(process.env.IMAGE_BYTES_IN_DATABASE, true)

/**
 * Settings for the Etherscan collector (see `collect/etherscan-settings.ts` for each variable).
 * The API key is a secret: set it in the environment only, and never log this object.
 */
const etherscan = readEtherscanSettings(process.env)

/**
 * Host names that get the documentation site instead of the application, for example
 * `docs.gib.show` (comma-separated). Empty, the default, leaves the site off. A request whose
 * host name is listed gets the built site from `packages/docs/dist` and nothing else; every
 * other host gets the application. See `server/docs-site.ts`.
 */
const docsHostnames = readHostnames(process.env.DOCS_HOSTNAMES)

/**
 * Billing settings (wallet sign-in, credits, x402 top-ups). See `src/billing/settings.ts`. The price
 * values are placeholders until the owner sets them. Read once, so a bad value stops start-up by name.
 */
const billing = readBillingSettings(process.env)

/**
 * Lower-case name of the request header that carries the real client address, for example
 * `cf-connecting-ip` behind the Cloudflare proxy or tunnel (CLIENT_ADDRESS_HEADER). Empty, the
 * default, trusts no header. Set it only when the server can be reached through that proxy alone:
 * a client that reaches the server directly could write the header itself. See
 * `server/image/client-address.ts`.
 */
const clientAddressHeader = process.env.CLIENT_ADDRESS_HEADER?.trim().toLowerCase() || undefined

/**
 * Key for valve.city's keyed RPC proxy (VALVE_RPC_KEY). Environment only. Never log it, and never put it in an error
 * message: RPC addresses that carry it are kept out of every log line (`item-image/item-chain.ts`).
 */
const valveRpcKey = process.env.VALVE_RPC_KEY?.trim() || undefined

/**
 * Item picture storage (`item-image/item-store.ts`). An item's picture is stored once its item was asked for more
 * than `itemHotRequestThreshold` times within `itemHotWindowMinutes`. Hot storage keeps `itemHotMaxItems` pictures and
 * `itemHotMaxBytes` bytes, and evicts the least recently requested while either is passed. A pinned contract's pictures are stored on first request and never
 * evicted, up to `itemPinnedMaxItems`.
 */
const itemHotRequestThreshold = readLimit(process.env.ITEM_HOT_REQUEST_THRESHOLD, 10)
const itemHotWindowMinutes = readLimit(process.env.ITEM_HOT_WINDOW_MINUTES, 60)
const itemHotMaxItems = readLimit(process.env.ITEM_HOT_MAX_ITEMS, 10_000)
// 2 GB. An item picture can be 8 MB, so the item count alone does not bound the disk: 10,000 large pictures could fill it.
// Pinned pictures do not count against this bound.
const itemHotMaxBytes = readLimit(process.env.ITEM_HOT_MAX_BYTES, 2 * 1024 * 1024 * 1024)
const itemPinnedMaxItems = readLimit(process.env.ITEM_PINNED_MAX_ITEMS, 1_000_000)
// Contracts followed without an account (`item-image/follow.ts`), and the most item pictures prewarmed per pass.
const itemFollowedContracts = readFollowedContracts(process.env.ITEM_FOLLOWED_CONTRACTS)
const itemFollowPrewarmPerPass = readLimit(process.env.ITEM_FOLLOW_PREWARM_PER_PASS, 500)
const itemFollowPrewarmSeconds = readLimit(process.env.ITEM_FOLLOW_PREWARM_SECONDS, 300)

Error.stackTraceLimit = Infinity

export default {
  database,
  rootURI,
  cacheSeconds,
  adminToken,
  imageMaxAgeMs,
  concurrency,
  sharp,
  plateRenders,
  spriteRenders,
  imageStoreDirectory,
  imageStore,
  imageBytesInDatabase,
  etherscan,
  docsHostnames,
  clientAddressHeader,
  valveRpcKey,
  billing,
  itemHotRequestThreshold,
  itemHotWindowMinutes,
  itemHotMaxItems,
  itemHotMaxBytes,
  itemPinnedMaxItems,
  itemFollowedContracts,
  itemFollowPrewarmPerPass,
  itemFollowPrewarmSeconds,
}
