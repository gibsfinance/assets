import { describe, expect, it } from 'vitest'
import {
  contractAddressProblem,
  formatDayCount,
  isLowBalance,
  pinChainName,
  transactionExplorerUrl,
  standardName,
} from './pins'

describe('pinChainName', () => {
  it('names a listed chain and falls back to its identifier', () => {
    expect(pinChainName(8453)).toBe('Base')
    expect(pinChainName(999)).toBe('Chain 999')
  })
})

describe('contractAddressProblem', () => {
  it('says nothing while the field is empty or the address is valid', () => {
    expect(contractAddressProblem('   ')).toBeNull()
    expect(contractAddressProblem(`0x${'a'.repeat(40)}`)).toBeNull()
    expect(contractAddressProblem(` 0x${'A'.repeat(40)} `)).toBeNull()
  })
  it('names a length or prefix problem', () => {
    expect(contractAddressProblem('0x1234')).toMatch(/42 characters/)
    expect(contractAddressProblem(`1x${'a'.repeat(40)}`)).toMatch(/42 characters/)
  })
  it('names a character problem when the length is right', () => {
    expect(contractAddressProblem(`0x${'g'.repeat(40)}`)).toMatch(/digits 0 to 9/)
  })
})

describe('isLowBalance', () => {
  it('warns under seven days and never when nothing is spent', () => {
    expect(isLowBalance(6.9)).toBe(true)
    expect(isLowBalance(7)).toBe(false)
    expect(isLowBalance(null)).toBe(false)
  })
})

describe('formatDayCount', () => {
  it('uses the singular for one day', () => {
    expect(formatDayCount(1)).toBe('1 day')
    expect(formatDayCount(12)).toBe('12 days')
  })
})

describe('transactionExplorerUrl', () => {
  it('links the transaction on a known chain, and has no link for an unknown chain', () => {
    expect(transactionExplorerUrl(8453, '0xabc')).toBe('https://basescan.org/tx/0xabc')
    expect(transactionExplorerUrl(999, '0xabc')).toBeNull()
  })
})

describe('standardName', () => {
  it('writes a known standard the way a person reads it', () => {
    expect(standardName('erc721')).toBe('ERC-721')
    expect(standardName('erc1155')).toBe('ERC-1155')
  })

  it('shows an unlisted standard as it came, so none is hidden', () => {
    expect(standardName('erc9999')).toBe('erc9999')
  })
})
