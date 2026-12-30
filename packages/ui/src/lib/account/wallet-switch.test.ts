import { describe, expect, it, vi } from 'vitest'
import type { EIP1193Provider } from 'viem'
import { switchWalletChain } from './wallet'

/** A wallet whose requests are recorded, so the test can read the chain it was asked to switch to. */
const recordingWallet = () => {
  const request = vi.fn(() => Promise.resolve(null))
  return { wallet: { request } as unknown as EIP1193Provider, request }
}

describe('switchWalletChain', () => {
  it('asks the wallet to switch to the chain, in hexadecimal', async () => {
    const { wallet, request } = recordingWallet()
    await switchWalletChain(wallet, 8453)
    expect(request).toHaveBeenCalledWith({ method: 'wallet_switchEthereumChain', params: [{ chainId: '0x2105' }] })
  })

  it('asks nothing when billing does not say which chain', async () => {
    const { wallet, request } = recordingWallet()
    await switchWalletChain(wallet, undefined)
    expect(request).not.toHaveBeenCalled()
  })

  it('passes a refusal from the wallet on to the caller', async () => {
    const wallet = { request: vi.fn(() => Promise.reject(new Error('refused'))) } as unknown as EIP1193Provider
    await expect(switchWalletChain(wallet, 1)).rejects.toThrow('refused')
  })
})
