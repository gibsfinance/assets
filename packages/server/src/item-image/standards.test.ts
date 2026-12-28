import { describe, expect, it } from 'vitest'
import { detectItemStandard, INTERFACE_IDS } from './standards'

/** A contract that answers true only for the listed ids. */
const contractSupporting =
  (...ids: string[]) =>
  async (id: string) =>
    ids.includes(id)

describe('detectItemStandard', () => {
  it('detects ERC-721 when the contract is ERC-165 and answers the 721 id', async () => {
    const result = await detectItemStandard(contractSupporting(INTERFACE_IDS.erc165, INTERFACE_IDS.erc721))
    expect(result).toBe('erc721')
  })

  it('detects ERC-1155 when the 721 id is absent', async () => {
    const result = await detectItemStandard(contractSupporting(INTERFACE_IDS.erc165, INTERFACE_IDS.erc1155))
    expect(result).toBe('erc1155')
  })

  it('detects nothing without ERC-165 support', async () => {
    expect(await detectItemStandard(contractSupporting(INTERFACE_IDS.erc721))).toBeNull()
  })

  it('detects nothing when the contract answers true to the invalid id', async () => {
    const everything = async () => true
    expect(await detectItemStandard(everything)).toBeNull()
  })

  it('detects nothing when ERC-165 is present but neither item interface is', async () => {
    expect(await detectItemStandard(contractSupporting(INTERFACE_IDS.erc165))).toBeNull()
  })

  it('asks the ids in the EIP order and stops at the first match', async () => {
    const asked: string[] = []
    const recording = async (id: string) => {
      asked.push(id)
      return id === INTERFACE_IDS.erc165 || id === INTERFACE_IDS.erc721
    }
    await detectItemStandard(recording)
    expect(asked).toEqual([INTERFACE_IDS.erc165, INTERFACE_IDS.invalid, INTERFACE_IDS.erc721])
  })
})
