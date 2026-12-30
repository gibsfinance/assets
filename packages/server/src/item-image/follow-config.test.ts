import { describe, expect, it, vi } from 'vitest'
import { parseFollowedContracts, readFollowedContracts } from './follow-config'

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

describe('readFollowedContracts', () => {
  it('returns the parsed contracts and reports nothing for a valid setting', () => {
    const report = vi.fn()
    const exit = vi.fn()
    expect(readFollowedContracts(`1:${A}`, { report, exit })).toEqual([{ chainId: 1, contract: A }])
    expect(report).not.toHaveBeenCalled()
    expect(exit).not.toHaveBeenCalled()
  })

  it('prints one line naming the setting and the entry, then ends with status 1', () => {
    const report = vi.fn()
    const exit = vi.fn()
    expect(readFollowedContracts(`1:${A},oops`, { report, exit })).toEqual([])
    expect(report).toHaveBeenCalledWith('ITEM_FOLLOWED_CONTRACTS: entry "oops" is not <chainId>:<address>')
    expect(exit).toHaveBeenCalledWith(1)
  })
})

describe('readFollowedContracts defaults', () => {
  it('writes the message to standard error and ends with status 1 when no options are given', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never)
    expect(readFollowedContracts('oops')).toEqual([])
    expect(error).toHaveBeenCalledWith('ITEM_FOLLOWED_CONTRACTS: entry "oops" is not <chainId>:<address>')
    expect(exit).toHaveBeenCalledWith(1)
    error.mockRestore()
    exit.mockRestore()
  })
})
