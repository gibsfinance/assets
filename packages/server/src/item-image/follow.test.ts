import { describe, expect, it, vi } from 'vitest'
import type { ContractRead, ContractReadOutcome, ContractReader } from './chain-reader'
import {
  prewarmFollowedContracts,
  reconcileFollowedContracts,
  type FollowDependencies,
  type FollowedPin,
  type FollowStorage,
} from './follow'
import type { FollowedContract } from './follow-config'
import type { ItemImageAnswer } from './item-image'
import type { ItemStandard } from './standards'

const CHAIN = 1
const A = `0x${'a'.repeat(40)}` as const
const B = `0x${'b'.repeat(40)}` as const
const C = `0x${'c'.repeat(40)}` as const
const key = (target: FollowedContract) => `${target.chainId}:${target.contract}`
const ok = (value: unknown): ContractReadOutcome => ({ ok: true, value })
const refused: ContractReadOutcome = { ok: false, reason: 'reverted' }
const image: ItemImageAnswer = { kind: 'image', mediaType: 'image/png', bytes: Buffer.from('p') }

/** Limits with no wall-clock bound, for a budget of `budget` pictures. */
const limits = (budget: number) => ({ budget, deadline: Number.POSITIVE_INFINITY, now: () => 0 })

/** A storage held in memory. Pins, cursors and stored items are plain maps, so a test reads them back. */
function memoryStorage(initialPins: Record<string, FollowedPin & { contract: string }> = {}) {
  const pins = new Map<string, FollowedPin & FollowedContract>(
    Object.entries(initialPins).map(([pinKey, pin]) => [pinKey, { ...pin, chainId: CHAIN }]),
  )
  const cursors = new Map<string, bigint>()
  const stored = new Set<string>()
  const storage: FollowStorage = {
    pinFor: async (target) => pins.get(key(target)),
    insertConfiguredPin: vi.fn(async (target) => {
      pins.set(key(target), {
        fromConfiguration: true,
        standard: target.standard,
        chainId: target.chainId,
        contract: target.contract,
      })
    }),
    configuredContracts: async () =>
      [...pins.values()].filter((pin) => pin.fromConfiguration).map(({ chainId, contract }) => ({ chainId, contract })),
    isItemStored: async (target, tokenNumber) => stored.has(`${key(target)}:${tokenNumber}`),
    readCursor: async (target) => cursors.get(key(target)) ?? 0n,
    writeCursor: vi.fn(async (target, cursor) => {
      cursors.set(key(target), cursor)
    }),
    forgetCursor: vi.fn(async () => undefined),
  }
  return { storage, pins, cursors, stored }
}

/** A chain's answers to the contract questions the rules ask, keyed by function. */
function chainWith(answers: {
  interfaces?: readonly string[]
  total?: bigint
  uris?: readonly bigint[]
  tokens?: readonly bigint[]
}): ContractReader {
  return async (request: ContractRead) => {
    const [argument] = request.args
    if (request.functionName === 'supportsInterface') return ok((answers.interfaces ?? []).includes(argument as string))
    if (request.functionName === 'totalSupply') return answers.total === undefined ? refused : ok(answers.total)
    if (request.functionName === 'tokenURI')
      return (answers.uris ?? []).includes(argument as bigint) ? ok('u') : refused
    const token = (answers.tokens ?? [])[Number(argument)]
    return token === undefined ? refused : ok(token)
  }
}

/** Fills the printf-style placeholders the rules log with, in order. */
const fill = (message: string, values: unknown[]): string => {
  const rest = [...values]
  return message.replace(/%[ds]/g, () => String(rest.shift()))
}

/** Dependencies with a memory storage, a chain, and an answer that always gives a picture. */
function dependencies(
  storage: FollowStorage,
  reader: ContractReader,
  extra: Partial<FollowDependencies> = {},
): FollowDependencies & { offered: string[]; answered: bigint[]; logs: string[] } {
  const offered: string[] = []
  const answered: bigint[] = []
  const logs: string[] = []
  return {
    storage,
    readerFor: async () => reader,
    detect: async () => 'erc721' as ItemStandard,
    unpin: vi.fn(async () => 0),
    answer: async (_chainId, request) => {
      answered.push(request.tokenNumber ?? -1n)
      return image
    },
    offer: async (request) => {
      offered.push(`${request.tokenNumber}`)
    },
    log: (message, ...values) => logs.push(fill(message, values)),
    ...extra,
    offered,
    answered,
    logs,
  }
}

describe('reconcileFollowedContracts', () => {
  it('pins a new contract with the standard it was detected as', async () => {
    const { storage, pins } = memoryStorage()
    const deps = dependencies(storage, chainWith({}))
    const result = await reconcileFollowedContracts([{ chainId: CHAIN, contract: A }], deps)
    expect(result).toEqual({ added: 1, removed: 0 })
    expect(pins.get(`${CHAIN}:${A}`)).toMatchObject({ fromConfiguration: true, standard: 'erc721' })
  })

  it('logs and skips a contract that follows no standard, and keeps going past a chain that cannot answer', async () => {
    const { storage, pins } = memoryStorage()
    const deps = dependencies(storage, chainWith({}), {
      detect: async (target) => {
        if (target.contract === A) return null
        if (target.contract === B) throw new Error('chain down')
        return 'erc1155'
      },
    })
    const result = await reconcileFollowedContracts(
      [
        { chainId: CHAIN, contract: A },
        { chainId: CHAIN, contract: B },
        { chainId: CHAIN, contract: C },
      ],
      deps,
    )
    expect(result).toEqual({ added: 1, removed: 0 })
    expect([...pins.keys()]).toEqual([`${CHAIN}:${C}`])
    expect(deps.logs).toEqual([
      `item follow: ${CHAIN}:${A} follows no item standard, skipped`,
      `item follow: ${CHAIN}:${B} could not be read, retried next pass`,
    ])
  })

  it('leaves a manual pin and an account pin alone, and detects nothing for them', async () => {
    const { storage } = memoryStorage({
      [`${CHAIN}:${A}`]: { contract: A, fromConfiguration: false, standard: null },
      [`${CHAIN}:${B}`]: { contract: B, fromConfiguration: false, standard: 'erc721' },
    })
    const detect = vi.fn(async () => 'erc721' as ItemStandard)
    const deps = dependencies(storage, chainWith({}), { detect })
    const result = await reconcileFollowedContracts(
      [
        { chainId: CHAIN, contract: A },
        { chainId: CHAIN, contract: B },
      ],
      deps,
    )
    expect(result).toEqual({ added: 0, removed: 0 })
    expect(detect).not.toHaveBeenCalled()
    expect(deps.unpin).not.toHaveBeenCalled()
  })

  it('removes only the configuration pins that are no longer configured', async () => {
    const { storage } = memoryStorage({
      [`${CHAIN}:${A}`]: { contract: A, fromConfiguration: true, standard: 'erc721' },
      [`${CHAIN}:${B}`]: { contract: B, fromConfiguration: false, standard: null },
    })
    const deps = dependencies(storage, chainWith({}))
    const result = await reconcileFollowedContracts([], deps)
    expect(result).toEqual({ added: 0, removed: 1 })
    expect(deps.unpin).toHaveBeenCalledTimes(1)
    expect(deps.unpin).toHaveBeenCalledWith({ chainId: CHAIN, contract: A })
  })
})

describe('prewarmFollowedContracts', () => {
  const target = { chainId: CHAIN, contract: A }

  it('prewarms nothing for a contract with no pin', async () => {
    const { storage } = memoryStorage()
    const deps = dependencies(storage, chainWith({ total: 3n }))
    expect(await prewarmFollowedContracts([target], limits(5), deps)).toBe(0)
    expect(deps.answered).toEqual([])
  })

  it('detects the standard when the pin has none, and logs when there is none', async () => {
    const { storage } = memoryStorage({ [`${CHAIN}:${A}`]: { contract: A, fromConfiguration: false, standard: null } })
    const deps = dependencies(storage, chainWith({ total: 3n, tokens: [7n, 8n, 9n], interfaces: ['0x780e9d63'] }), {
      detect: async () => null,
    })
    expect(await prewarmFollowedContracts([target], limits(5), deps)).toBe(0)
    expect(deps.logs).toEqual([`item follow: ${CHAIN}:${A} not prewarmed, follows no item standard`])
  })

  it('logs and skips a contract whose standard is not prewarmed', async () => {
    const { storage } = memoryStorage({
      [`${CHAIN}:${A}`]: { contract: A, fromConfiguration: true, standard: 'erc1155' },
    })
    const deps = dependencies(storage, chainWith({}))
    expect(await prewarmFollowedContracts([target], limits(5), deps)).toBe(0)
    expect(deps.logs).toEqual([`item follow: ${CHAIN}:${A} not prewarmed, standard erc1155 is not prewarmed`])
  })

  it('does nothing for a contract with no tokens, and writes no cursor', async () => {
    const { storage, cursors } = memoryStorage({
      [`${CHAIN}:${A}`]: { contract: A, fromConfiguration: true, standard: 'erc721' },
    })
    const deps = dependencies(storage, chainWith({ total: 0n, interfaces: ['0x780e9d63'] }))
    expect(await prewarmFollowedContracts([target], limits(5), deps)).toBe(0)
    expect(cursors.size).toBe(0)
  })

  it('walks an enumerable contract by index, skips stored items, and wraps to the start', async () => {
    const { storage, pins, stored, cursors } = memoryStorage({
      [`${CHAIN}:${A}`]: { contract: A, fromConfiguration: true, standard: 'erc721' },
    })
    stored.add(`${CHAIN}:${A}:20`)
    expect(pins.size).toBe(1)
    const deps = dependencies(storage, chainWith({ total: 3n, interfaces: ['0x780e9d63'], tokens: [10n, 20n, 30n] }))
    expect(await prewarmFollowedContracts([target], limits(2), deps)).toBe(2)
    expect(deps.answered).toEqual([10n, 30n])
    expect(deps.offered).toEqual(['10', '30'])
    expect(cursors.get(`${CHAIN}:${A}`)).toBe(0n)
  })

  it('resumes a range where the last pass stopped, and keeps the cursor at a refused index', async () => {
    const { storage, stored, cursors } = memoryStorage({
      [`${CHAIN}:${A}`]: { contract: A, fromConfiguration: true, standard: 'erc721' },
    })
    cursors.set(`${CHAIN}:${A}`, 3n)
    stored.add(`${CHAIN}:${A}:4`)
    const deps = dependencies(storage, chainWith({ total: 5n, uris: [1n] }))
    expect(await prewarmFollowedContracts([target], limits(2), deps)).toBe(2)
    expect(deps.answered).toEqual([5n, 1n])
    expect(cursors.get(`${CHAIN}:${A}`)).toBe(1n)
  })

  it('stops a contract at an index the chain refuses, keeping that index for the next pass', async () => {
    const { storage, cursors } = memoryStorage({
      [`${CHAIN}:${A}`]: { contract: A, fromConfiguration: true, standard: 'erc721' },
    })
    const deps = dependencies(storage, chainWith({ total: 3n, interfaces: ['0x780e9d63'], tokens: [] }))
    expect(await prewarmFollowedContracts([target], limits(5), deps)).toBe(0)
    expect(cursors.get(`${CHAIN}:${A}`)).toBe(0n)
  })

  it('stops a scan after the scan factor when the contract is mostly stored, so a pass has a bound', async () => {
    const { storage, stored, cursors } = memoryStorage({
      [`${CHAIN}:${A}`]: { contract: A, fromConfiguration: true, standard: 'erc721' },
    })
    const tokens = Array.from({ length: 100 }, (_unused, index) => BigInt(index))
    for (const token of tokens) stored.add(`${CHAIN}:${A}:${token}`)
    const deps = dependencies(storage, chainWith({ total: 100n, interfaces: ['0x780e9d63'], tokens }))
    expect(await prewarmFollowedContracts([target], limits(1), deps)).toBe(0)
    expect(cursors.get(`${CHAIN}:${A}`)).toBe(10n)
  })

  it('does not offer a picture the answer did not give, but still counts the fetch', async () => {
    const { storage } = memoryStorage({
      [`${CHAIN}:${A}`]: { contract: A, fromConfiguration: true, standard: 'erc721' },
    })
    const deps = dependencies(storage, chainWith({ total: 1n, uris: [0n] }), {
      answer: async () => ({ kind: 'not-found', reason: 'no metadata' }),
    })
    expect(await prewarmFollowedContracts([target], limits(5), deps)).toBe(1)
    expect(deps.offered).toEqual([])
  })

  it('shares the budget across contracts, and logs a contract that fails without stopping the rest', async () => {
    const { storage, pins } = memoryStorage({
      [`${CHAIN}:${A}`]: { contract: A, fromConfiguration: true, standard: 'erc721' },
      [`${CHAIN}:${B}`]: { contract: B, fromConfiguration: true, standard: 'erc721' },
    })
    expect(pins.size).toBe(2)
    const deps = dependencies(storage, chainWith({ total: 2n, uris: [0n, 1n] }), {
      readerFor: async (chainId) => {
        if (chainId === 2) throw new Error('no such chain')
        return chainWith({ total: 2n, uris: [0n, 1n] })
      },
    })
    const other = { chainId: 2, contract: B }
    const pinned = memoryStorage({ [`2:${B}`]: { contract: B, fromConfiguration: true, standard: 'erc721' } })
    expect(await prewarmFollowedContracts([other], limits(5), { ...deps, storage: pinned.storage })).toBe(0)
    expect(deps.logs).toEqual([`item follow: 2:${B} prewarm failed, progress kept`])
    expect(await prewarmFollowedContracts([target, { chainId: CHAIN, contract: B }], limits(1), deps)).toBe(1)
  })
})

describe('prewarmFollowedContracts limits', () => {
  const target = { chainId: CHAIN, contract: A }
  const pinnedA = { [`${CHAIN}:${A}`]: { contract: A, fromConfiguration: true, standard: 'erc721' as const } }
  const threeTokens = chainWith({ total: 3n, uris: [0n, 1n, 2n] })

  it('keeps the spend of a fetch that throws, so the next contract gets only the rest of the budget', async () => {
    const { storage } = memoryStorage({
      ...pinnedA,
      [`${CHAIN}:${B}`]: { contract: B, fromConfiguration: true, standard: 'erc721' },
    })
    let calls = 0
    const deps = dependencies(storage, threeTokens, {
      answer: async () => {
        calls += 1
        if (calls === 1) throw new Error('chain went away')
        return image
      },
    })
    const fetched = await prewarmFollowedContracts([target, { chainId: CHAIN, contract: B }], limits(2), deps)
    expect(fetched).toBe(2)
    expect(calls).toBe(2)
    expect(deps.logs).toEqual([`item follow: ${CHAIN}:${A} prewarm failed, progress kept`])
  })

  it('stops before the next item once the deadline has passed, and keeps the cursor where it stopped', async () => {
    const { storage, cursors } = memoryStorage(pinnedA)
    let clock = 0
    const deps = dependencies(storage, threeTokens, {
      answer: async () => {
        clock += 1
        return image
      },
    })
    const fetched = await prewarmFollowedContracts([target], { budget: 50, deadline: 2, now: () => clock }, deps)
    expect(fetched).toBe(2)
    expect(cursors.get(`${CHAIN}:${A}`)).toBe(2n)
  })

  it('stops a contract after five unavailable answers in a row, and keeps the cursor where it stopped', async () => {
    const { storage, cursors } = memoryStorage(pinnedA)
    const tenTokens = chainWith({ total: 10n, uris: [0n, 1n, 2n, 3n, 4n, 5n, 6n, 7n, 8n, 9n] })
    const deps = dependencies(storage, tenTokens, {
      answer: async () => ({ kind: 'unavailable' }),
    })
    expect(await prewarmFollowedContracts([target], limits(50), deps)).toBe(5)
    expect(cursors.get(`${CHAIN}:${A}`)).toBe(5n)
  })

  it('resets the unavailable run on an answer that is not unavailable', async () => {
    const { storage } = memoryStorage(pinnedA)
    const tenTokens = chainWith({ total: 10n, uris: [0n, 1n, 2n, 3n, 4n, 5n, 6n, 7n, 8n, 9n] })
    const answers: ItemImageAnswer[] = [
      { kind: 'unavailable' },
      { kind: 'unavailable' },
      { kind: 'unavailable' },
      { kind: 'unavailable' },
      image,
      { kind: 'unavailable' },
      { kind: 'unavailable' },
      { kind: 'unavailable' },
      { kind: 'unavailable' },
      { kind: 'unavailable' },
    ]
    const deps = dependencies(storage, tenTokens, { answer: async () => answers.shift() ?? image })
    expect(await prewarmFollowedContracts([target], limits(50), deps)).toBe(10)
  })
})

describe('prewarmFollowedContracts failures', () => {
  const target = { chainId: CHAIN, contract: A }
  const pinnedA = { [`${CHAIN}:${A}`]: { contract: A, fromConfiguration: true, standard: 'erc721' as const } }

  it('logs a contract whose chain cannot answer, and does not stop the pass', async () => {
    const { storage } = memoryStorage(pinnedA)
    const unavailable: ContractReader = async () => ({ ok: false, reason: 'unavailable' })
    const deps = dependencies(storage, unavailable)
    expect(await prewarmFollowedContracts([target], limits(5), deps)).toBe(0)
    expect(deps.logs).toEqual([`item follow: ${CHAIN}:${A} prewarm failed, progress kept`])
  })

  it('logs and skips a contract whose total supply the chain refuses', async () => {
    const { storage } = memoryStorage(pinnedA)
    const deps = dependencies(storage, chainWith({ interfaces: ['0x780e9d63'] }))
    expect(await prewarmFollowedContracts([target], limits(5), deps)).toBe(0)
    expect(deps.answered).toEqual([])
    expect(deps.logs[0]).toContain('not prewarmed')
  })

  it('logs and skips a pin with no standard when detection finds none', async () => {
    const { storage } = memoryStorage({ [`${CHAIN}:${A}`]: { contract: A, fromConfiguration: true, standard: null } })
    const deps = dependencies(storage, chainWith({ total: 2n, uris: [0n, 1n] }), { detect: async () => null })
    expect(await prewarmFollowedContracts([target], limits(5), deps)).toBe(0)
    expect(deps.logs).toEqual([`item follow: ${CHAIN}:${A} not prewarmed, follows no item standard`])
  })
})
