/**
 * @module server/account/pins
 * The `/account` routes for pinned contracts and usage: list, preview, pin, unpin, and the usage by day. Every
 * route needs the signed-in account, and each answer is `no-store`. An account sees and removes only its own pins.
 */
import { Router, type Response } from 'express'
import type { Chain } from 'viem'
import { dailyContractCostMicroDollars } from '../../billing/charge'
import { detectPinStandard, readContractName, ChainUnavailable, findChain } from '../../billing/pin-chain'
import {
  createOwnedPin,
  createStandardCache,
  deleteOwnedPin,
  usageDays,
  utcDayOffset,
  type ContractKey,
  type OwnedContractKey,
  type PinRateLimiter,
  type PinStore,
  type UsageRow,
} from '../../billing/pins'
import type { BillingSettings } from '../../billing/settings'
import type { BillingStore } from '../../billing/store'
import { nextOnError } from '../utils'
import { requireSignedInWallet } from './session-wallet'

/** How long a detected standard is remembered, so previews and the pin after them skip the chain. */
const STANDARD_CACHE_MS = 5 * 60 * 1000
/** The most days the usage answer covers. */
export const MAX_USAGE_DAYS = 90
const DEFAULT_USAGE_DAYS = 30
const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/
const DECIMAL_TEXT = /^\d+$/
/** A chain id as the explorers write it: `eip155-<id>`, or the plain number. */
const CHAIN_TEXT = /^(?:eip155-)?(\d+)$/

/** Storage the pin routes use: the pin store, plus the usage read. */
export type AccountPinsStore = PinStore & {
  listUsageDaily: (walletAddress: string, fromDay: string) => Promise<UsageRow[]>
}

/** What the pin router needs. The chain and standard reads are injected so tests run without a chain. */
export type AccountPinsRouterOptions = {
  getStore: () => Promise<BillingStore>
  getPinStore: () => Promise<AccountPinsStore>
  settings: Pick<BillingSettings, 'slotMonthlyDollars'>
  /** Pin creation: the per-account limit. */
  rateLimiter: PinRateLimiter
  /** Preview: its own per-account limit, so previews do not use up the pin budget. */
  previewRateLimiter: PinRateLimiter
  /** Releases one account's pin; true when that account owned it. */
  releasePin: (key: OwnedContractKey) => Promise<boolean>
  findChain?: (chainId: number) => Promise<Chain | undefined>
  detectStandard?: (chainId: number, address: `0x${string}`) => Promise<string | null>
  /** Reads the contract's name(); a null answer is a contract with no name. */
  detectName?: (chainId: number, address: `0x${string}`) => Promise<string | null>
}

/** The raw values a pin request carries. */
type PinKeyInput = { chainId?: unknown; address?: unknown }

/** A chain id and address read from a request, checked and lower-cased. */
type PinKeyResult = { ok: true; key: ContractKey } | { ok: false; error: string }

/**
 * Reads and checks a chain id and an address. The chain id is a whole number, as a number or as digits. The
 * address is 40 hex digits after `0x`. Both are checked before any chain call.
 *
 * @param input The raw values from the body, the query, or the path.
 * @param findConfiguredChain Looks up a configured chain.
 * @returns The key, or the error code to answer with.
 */
const readPinKey = async (
  input: PinKeyInput,
  findConfiguredChain: (chainId: number) => Promise<Chain | undefined>,
): Promise<PinKeyResult> => {
  const rawChainId = input.chainId
  const match = typeof rawChainId === 'string' ? CHAIN_TEXT.exec(rawChainId) : null
  const chainId = typeof rawChainId === 'number' ? rawChainId : match ? Number(match[1]) : NaN
  if (!Number.isInteger(chainId)) return { ok: false, error: 'invalid-chain-id' }
  if (typeof input.address !== 'string' || !EVM_ADDRESS.test(input.address))
    return { ok: false, error: 'invalid-address' }
  if ((await findConfiguredChain(chainId)) === undefined) return { ok: false, error: 'unknown-chain' }
  return { ok: true, key: { chainId, contract: input.address.toLowerCase() } }
}

/**
 * Builds the `/account` pin and usage router. Mount it at `/account` next to the sign-in router.
 *
 * @param options The stores, settings, rate limiter and the chain seams.
 * @returns An Express router.
 */
export const createAccountPinsRouter = (options: AccountPinsRouterOptions): Router => {
  const router = Router()
  const now = (): Date => new Date()
  const findConfiguredChain = options.findChain ?? findChain
  const readStandard = options.detectStandard ?? detectPinStandard
  const detectStandard = createStandardCache({
    now: () => Date.now(),
    ttlMs: STANDARD_CACHE_MS,
    read: (key) => readStandard(key.chainId, key.contract as `0x${string}`),
  })
  const readName = options.detectName ?? readContractName
  const detectNameCached = createStandardCache({
    now: () => Date.now(),
    ttlMs: STANDARD_CACHE_MS,
    read: (key) => readName(key.chainId, key.contract as `0x${string}`),
  })
  /** The contract's name, or null: a chain that cannot answer must not fail the pin list or a preview. */
  const nameOrNull = (key: ContractKey): Promise<string | null> => detectNameCached(key).catch(() => null)
  const dailyCost = () =>
    dailyContractCostMicroDollars({ slotMonthlyDollars: options.settings.slotMonthlyDollars, now: now() })

  /** Runs a chain read; an unreachable chain answers 503 and anything else is an error. */
  const readStandardOrUnavailable = async (
    res: Response,
    key: ContractKey,
  ): Promise<{ standard: string | null } | null> => {
    try {
      return { standard: await detectStandard(key) }
    } catch (error) {
      if (!(error instanceof ChainUnavailable)) throw error
      res.status(503).set('cache-control', 'no-store').json({ error: 'chain unavailable' })
      return null
    }
  }

  router.get(
    '/pins',
    nextOnError(async (req, res) => {
      const walletAddress = await requireSignedInWallet(options.getStore, req.headers.cookie, res)
      if (walletAddress === null) return
      const pins = await (await options.getPinStore()).listOwnedPins(walletAddress)
      const daily = dailyCost()
      const names = await Promise.all(pins.map(nameOrNull))
      res.set('cache-control', 'no-store').json({
        pins: pins.map((pin, index) => ({
          chainId: pin.chainId,
          address: pin.contract,
          standard: pin.standard,
          name: names[index],
          pinnedAt: pin.pinnedAt.toISOString(),
          itemsStored: pin.itemsStored,
          bytesStored: pin.bytesStored,
          lastInvalidatedAt: null,
          dailyCostMicroDollars: daily,
        })),
      })
    }),
  )

  router.get(
    '/pins/preview',
    nextOnError(async (req, res) => {
      const walletAddress = await requireSignedInWallet(options.getStore, req.headers.cookie, res)
      if (walletAddress === null) return
      if (!options.previewRateLimiter.take(walletAddress)) {
        res.status(429).set('cache-control', 'no-store').set('retry-after', '60').json({ error: 'rate-limited' })
        return
      }
      const key = await readPinKey(req.query as PinKeyInput, findConfiguredChain)
      if (!key.ok) {
        res.status(400).set('cache-control', 'no-store').json({ error: key.error })
        return
      }
      const read = await readStandardOrUnavailable(res, key.key)
      if (read === null) return
      res
        .set('cache-control', 'no-store')
        .json({ standard: read.standard, name: await nameOrNull(key.key), dailyCostMicroDollars: dailyCost() })
    }),
  )

  router.post(
    '/pins',
    nextOnError(async (req, res: Response) => {
      const walletAddress = await requireSignedInWallet(options.getStore, req.headers.cookie, res)
      if (walletAddress === null) return
      if (!options.rateLimiter.take(walletAddress)) {
        res.status(429).set('cache-control', 'no-store').set('retry-after', '60').json({ error: 'rate-limited' })
        return
      }
      const key = await readPinKey((req.body ?? {}) as PinKeyInput, findConfiguredChain)
      if (!key.ok) {
        res.status(400).set('cache-control', 'no-store').json({ error: key.error })
        return
      }
      const store = await options.getPinStore()
      const balanceMicroDollars = await (await options.getStore()).sumLedger({ walletAddress })
      const daily = dailyCost()
      const createdAt = now()
      const attempt = await createOwnedPin({
        store,
        detectStandard: async (candidate) => {
          const read = await readStandardOrUnavailable(res, candidate)
          if (read === null) throw new ChainUnavailable('chain unavailable')
          return read.standard
        },
        key: key.key,
        walletAddress,
        balanceMicroDollars,
        dailyMicroDollars: daily,
        now: createdAt,
      }).catch((error: unknown) => {
        // The 503 has already been sent by the standard read.
        if (error instanceof ChainUnavailable) return null
        throw error
      })
      if (attempt === null) return
      if (attempt.outcome === 'already-pinned') {
        res.status(409).set('cache-control', 'no-store').json({ error: 'already-pinned' })
        return
      }
      if (attempt.outcome === 'insufficient-credit') {
        res.status(409).set('cache-control', 'no-store').json({ error: 'insufficient-credit' })
        return
      }
      if (attempt.outcome === 'not-a-token-contract') {
        res.status(422).set('cache-control', 'no-store').json({ error: 'not-a-token-contract' })
        return
      }
      const pin = (await store.listOwnedPins(walletAddress)).find(
        (candidate) => candidate.chainId === key.key.chainId && candidate.contract === key.key.contract,
      )
      res
        .status(201)
        .set('cache-control', 'no-store')
        .json({
          chainId: key.key.chainId,
          address: key.key.contract,
          standard: attempt.standard,
          name: await nameOrNull(key.key),
          pinnedAt: createdAt.toISOString(),
          itemsStored: pin?.itemsStored ?? 0,
          bytesStored: pin?.bytesStored ?? 0,
          lastInvalidatedAt: null,
          dailyCostMicroDollars: daily,
        })
    }),
  )

  router.delete(
    '/pins/:chainId/:address',
    nextOnError(async (req, res) => {
      const walletAddress = await requireSignedInWallet(options.getStore, req.headers.cookie, res)
      if (walletAddress === null) return
      const key = await readPinKey(req.params as PinKeyInput, findConfiguredChain)
      if (!key.ok) {
        res.status(400).set('cache-control', 'no-store').json({ error: key.error })
        return
      }
      const outcome = await deleteOwnedPin({
        releasePin: options.releasePin,
        key: key.key,
        walletAddress,
      })
      if (outcome === 'not-found') {
        res.status(404).set('cache-control', 'no-store').json({ error: 'not-found' })
        return
      }
      res.status(204).set('cache-control', 'no-store').end()
    }),
  )

  router.get(
    '/usage',
    nextOnError(async (req, res) => {
      const walletAddress = await requireSignedInWallet(options.getStore, req.headers.cookie, res)
      if (walletAddress === null) return
      const rawDays = (req.query as { days?: unknown }).days ?? String(DEFAULT_USAGE_DAYS)
      const days = typeof rawDays === 'string' && DECIMAL_TEXT.test(rawDays) ? Number(rawDays) : NaN
      if (!(days >= 1 && days <= MAX_USAGE_DAYS)) {
        res.status(400).set('cache-control', 'no-store').json({ error: 'days must be from 1 to 90' })
        return
      }
      const moment = now()
      const store = await options.getStore()
      const usage = await (await options.getPinStore()).listUsageDaily(walletAddress, utcDayOffset(moment, days - 1))
      const ledger = await store.listLedgerRows({ walletAddress })
      res.set('cache-control', 'no-store').json({ days: usageDays({ days, now: moment, ledger, usage }) })
    }),
  )

  return router
}
