import { describe, expect, it } from 'vitest'
import { detectItemStandard, INTERFACE_IDS, type StandardProbes } from './standards'

/** A contract that answers true only for the listed ids. */
const contractSupporting =
  (...ids: string[]) =>
  async (id: string) =>
    ids.includes(id)

/** Probes for a contract with the listed ids, a `decimals()` answer and an answer for token 1. */
const probesFor = (ids: string[], decimals = false, tokenOne = false): StandardProbes => ({
  supportsInterface: contractSupporting(...ids),
  hasDecimals: async () => decimals,
  hasTokenOneBehaviour: async () => tokenOne,
})

describe('detectItemStandard', () => {
  it('detects ERC-721 when the contract is ERC-165 and answers the 721 id', async () => {
    const result = await detectItemStandard(probesFor([INTERFACE_IDS.erc165, INTERFACE_IDS.erc721]))
    expect(result).toBe('erc721')
  })

  it('detects ERC-1155 when the 721 id is absent', async () => {
    const result = await detectItemStandard(probesFor([INTERFACE_IDS.erc165, INTERFACE_IDS.erc1155]))
    expect(result).toBe('erc1155')
  })

  it('detects ERC-3525 by its core id', async () => {
    expect(await detectItemStandard(probesFor([INTERFACE_IDS.erc165, INTERFACE_IDS.erc3525]))).toBe('erc3525')
  })

  it('detects ERC-6909 by its core id', async () => {
    expect(await detectItemStandard(probesFor([INTERFACE_IDS.erc165, INTERFACE_IDS.erc6909]))).toBe('erc6909')
  })

  it('detects ERC-404 when there is no ERC-165, the contract answers decimals and answers for token 1 like ERC-721', async () => {
    expect(await detectItemStandard(probesFor([], true, true))).toBe('erc404')
  })

  it('does not call a plain ERC-20 ERC-404: decimals alone, with no token-one answer, is not enough', async () => {
    expect(await detectItemStandard(probesFor([], true, false))).toBeNull()
  })

  it('detects ERC-721 without ERC-165 when token 1 answers and there are no decimals', async () => {
    expect(await detectItemStandard(probesFor([], false, true))).toBe('erc721')
  })

  it('detects ERC-721 when ERC-165 declares no item interface and token 1 answers, as Aavegotchi does', async () => {
    expect(await detectItemStandard(probesFor([INTERFACE_IDS.erc165], false, true))).toBe('erc721')
  })

  it('does not call an ERC-20 ERC-721 when ERC-165 declares no item interface and decimals answers', async () => {
    expect(await detectItemStandard(probesFor([INTERFACE_IDS.erc165], true, true))).toBeNull()
  })

  it('does not call a contract ERC-721 when token 1 does not answer, whatever ERC-165 says', async () => {
    expect(await detectItemStandard(probesFor([INTERFACE_IDS.erc165], false, false))).toBeNull()
  })

  it('detects nothing without ERC-165 support and without decimals', async () => {
    expect(await detectItemStandard(probesFor([INTERFACE_IDS.erc721]))).toBeNull()
  })

  it('detects nothing when the contract answers true to the invalid id', async () => {
    const everything = {
      supportsInterface: async () => true,
      hasDecimals: async () => true,
      hasTokenOneBehaviour: async () => false,
    }
    expect(await detectItemStandard(everything)).toBeNull()
  })

  it('detects nothing when ERC-165 is present but no item interface is', async () => {
    expect(await detectItemStandard(probesFor([INTERFACE_IDS.erc165], true))).toBeNull()
  })

  it('asks the ids in the EIP order and stops at the first match', async () => {
    const asked: string[] = []
    const recording = async (id: string) => {
      asked.push(id)
      return id === INTERFACE_IDS.erc165 || id === INTERFACE_IDS.erc721
    }
    await detectItemStandard({
      supportsInterface: recording,
      hasDecimals: async () => false,
      hasTokenOneBehaviour: async () => false,
    })
    expect(asked).toEqual([INTERFACE_IDS.erc165, INTERFACE_IDS.invalid, INTERFACE_IDS.erc721])
  })

  it('does not ask decimals when ERC-165 answers', async () => {
    let asked = false
    const probes: StandardProbes = {
      supportsInterface: contractSupporting(INTERFACE_IDS.erc165, INTERFACE_IDS.erc721),
      hasDecimals: async () => {
        asked = true
        return true
      },
      hasTokenOneBehaviour: async () => false,
    }
    await detectItemStandard(probes)
    expect(asked).toBe(false)
  })
})
