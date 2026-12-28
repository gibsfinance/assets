import { describe, expect, it } from 'vitest'
import { parseFollowedContracts } from './follow-config'

const A = '0x' + 'a'.repeat(40)
const B = '0x' + 'B'.repeat(40)

describe('parseFollowedContracts', () => {
  it('follows nothing when the setting is unset or blank', () => {
    expect(parseFollowedContracts(undefined)).toEqual([])
    expect(parseFollowedContracts('  ')).toEqual([])
  })

  it('reads each entry, with or without the eip155 prefix, lowercases the address, and skips empty entries', () => {
    expect(parseFollowedContracts(`1:${B}, eip155-369:${A},,`)).toEqual([
      { chainId: 1, contract: B.toLowerCase() },
      { chainId: 369, contract: A },
    ])
  })

  it('keeps a repeated contract once, in the order first given', () => {
    expect(parseFollowedContracts(`1:${A},369:${A},1:${A.toUpperCase().replace('0X', '0x')}`)).toEqual([
      { chainId: 1, contract: A },
      { chainId: 369, contract: A },
    ])
  })

  it.each([
    ['a chain id that is not a number', `x:${A}`],
    ['a chain id with a leading zero', `01:${A}`],
    ['chain zero', `0:${A}`],
    ['an address that is too short', '1:0x1234'],
    ['a missing separator', `1${A}`],
  ])('names the setting and the entry for %s', (_label, entry) => {
    expect(() => parseFollowedContracts(`${A.slice(0, 0)}${entry}`)).toThrow(
      `ITEM_FOLLOWED_CONTRACTS: entry "${entry}" is not <chainId>:<address>`,
    )
  })
})
