import { describe, expect, it } from 'vitest'
import { viemChainById } from './item-chain'
import { solanaItemAddress, solanaMintOfAddress, SOLANA_ITEM_CHAIN_ID } from './solana-item'

const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'

describe('solanaItemAddress', () => {
  it('writes a mint as its 32 bytes in lowercase hex, and the mint reads back from it', () => {
    const address = solanaItemAddress(USDC_MINT)
    expect(address).toMatch(/^0x[0-9a-f]{64}$/)
    expect(solanaMintOfAddress(address as `0x${string}`)).toBe(USDC_MINT)
  })

  it('keeps mints that differ only by case apart, because the hex is lowercase and the text is not', () => {
    const upper = solanaItemAddress('11111111111111111111111111111111')
    const other = solanaItemAddress('11111111111111111111111111111112')
    expect(upper).not.toBe(other)
    expect(upper).toBe(`0x${'00'.repeat(32)}`)
  })

  it('refuses text that is not a 32-byte base58 address, and a long string without decoding it', () => {
    expect(solanaItemAddress('short')).toBeNull()
    expect(solanaItemAddress('0OIl')).toBeNull()
    expect(solanaItemAddress('1'.repeat(45))).toBeNull()
  })

  it('stores Solana items under chain 501, which no viem chain uses, so no EVM read can reach them', () => {
    expect(SOLANA_ITEM_CHAIN_ID).toBe(501)
    expect(viemChainById(501)).toBeUndefined()
  })
})
