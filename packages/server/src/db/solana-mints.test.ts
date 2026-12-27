import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createDrizzleHarness, sqlParams } from './__testing__/drizzle-harness'

const harness = createDrizzleHarness()
vi.mock('./drizzle', () => ({ getDrizzle: () => harness.db }))

import { getKnownChainTokens } from './solana-mints'

beforeEach(() => {
  harness.reset()
})

describe('getKnownChainTokens', () => {
  it('returns the tokens another provider lists on the chain, in provided-id order', async () => {
    const row = { providedId: 'MintA', name: 'Alpha', symbol: 'ALP', decimals: 6, networkId: 'network-solana' }
    harness.queueResult([row])

    expect(await getKnownChainTokens('solana-501', 'solana-metadata')).toEqual([row])

    const [query] = harness.queries
    expect(query.root).toBe('selectDistinct')
    expect(query.steps.map((step) => step.method)).toEqual([
      'selectDistinct',
      'from',
      'innerJoin',
      'innerJoin',
      'innerJoin',
      'innerJoin',
      'where',
      'orderBy',
    ])
  })

  it('filters on the chain and leaves out the collector’s own provider', async () => {
    harness.queueResult([])

    await getKnownChainTokens('solana-501', 'solana-metadata')

    const where = harness.queries[0].steps.find((step) => step.method === 'where')
    expect(sqlParams(where?.args[0])).toEqual(['solana-501', 'solana-metadata'])
  })
})
