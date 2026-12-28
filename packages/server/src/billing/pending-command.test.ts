import { describe, expect, it } from 'vitest'
import { createMemoryBillingStore } from './__testing__/memory-store'
import { runPendingCreditCommand } from './pending-command'
import type { AuthorizationKey, BillingStore } from './store'
import { authorizationStateRequest } from './authorization-state'

const WALLET = '0x00000000000000000000000000000000000000c3'
const TRANSACTION = `0x${'ab'.repeat(32)}`
const KEY: AuthorizationKey = { chain: 'eip155:84532', asset: '0xusdc', payer: '0xpayer', nonce: '0xnonce1' }
const ROW = { ...KEY, walletAddress: WALLET, amountMicroDollars: 5_000_000 }
const NOW = new Date('2026-12-28T00:00:00Z')
const NEVER_USED = async () => false

/** Runs the command and collects what it printed. */
const runWith = async (
  store: BillingStore,
  argv: string[],
  authorizationUsed: (key: AuthorizationKey) => Promise<boolean> = NEVER_USED,
) => {
  const lines: string[] = []
  const exitCode = await runPendingCreditCommand({
    argv,
    store,
    now: NOW,
    authorizationUsed,
    print: (text) => lines.push(text),
  })
  return { exitCode, lines }
}

describe('runPendingCreditCommand', () => {
  it('lists open authorisations and writes nothing', async () => {
    const store = createMemoryBillingStore()
    await store.recordPendingCredit(ROW)
    const { exitCode, lines } = await runWith(store, ['list'])
    expect(exitCode).toBe(0)
    expect(lines[0]).toContain(`pending eip155:84532 no-hash ${KEY.payer} ${WALLET} $5.00`)
    expect(lines.at(-1)).toBe('1 open')
    expect(store.ledger).toHaveLength(0)
  })

  it('dry-runs apply unless --no-dry-run is passed', async () => {
    const store = createMemoryBillingStore()
    await store.recordPendingCredit(ROW)
    await store.markPendingSettled({ key: KEY, transactionHash: TRANSACTION })
    const { exitCode, lines } = await runWith(store, ['apply'])
    expect(exitCode).toBe(0)
    expect(lines.at(-1)).toBe('dry run: nothing written; pass --no-dry-run to apply')
    expect(store.ledger).toHaveLength(0)
  })

  it('applies a settled authorisation once, and a second apply credits nothing', async () => {
    const store = createMemoryBillingStore()
    await store.recordPendingCredit(ROW)
    await store.markPendingSettled({ key: KEY, transactionHash: TRANSACTION })
    const first = await runWith(store, ['apply', '--no-dry-run'])
    expect(first.exitCode).toBe(0)
    expect(first.lines[0]).toMatch(/^credited settled eip155:84532/)
    const second = await runWith(store, ['apply', '--no-dry-run'])
    expect(second.lines).toEqual(['resolved 0'])
    expect(store.ledger).toHaveLength(1)
  })

  it('exits 1 when an authorisation is held for a person', async () => {
    const store = createMemoryBillingStore()
    await store.recordPendingCredit(ROW)
    const { exitCode } = await runWith(store, ['apply', '--no-dry-run'], async () => true)
    expect(exitCode).toBe(1)
  })

  it('prints usage and exits 1 for an unknown command', async () => {
    const { exitCode, lines } = await runWith(createMemoryBillingStore(), ['pay'])
    expect(exitCode).toBe(1)
    expect(lines).toEqual(['usage: billing list | billing apply [--no-dry-run]'])
  })
})

describe('authorizationStateRequest', () => {
  it('asks the token contract about the payer and nonce of the authorisation', () => {
    const request = authorizationStateRequest(KEY)
    expect(request).toMatchObject({
      address: '0xusdc',
      functionName: 'authorizationState',
      args: ['0xpayer', '0xnonce1'],
    })
  })
})
