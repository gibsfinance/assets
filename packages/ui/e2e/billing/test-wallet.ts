import type { Page } from '@playwright/test'
import type { Hex, PrivateKeyAccount } from 'viem'

/** Base Sepolia, the network `BILLING_NETWORK` names in the journey. */
const BASE_SEPOLIA_CHAIN_HEX = '0x14a34'

type TypedDataRequest = {
  domain: Record<string, unknown>
  types: Record<string, unknown>
  primaryType: string
  message: Record<string, unknown>
}

/**
 * Answers one wallet request with the test account. Signatures are real: the server verifies them.
 *
 * @param account The account that signs.
 * @param method The EIP-1193 method.
 * @param params The method's parameters.
 * @returns The method's result.
 */
const answer = (account: PrivateKeyAccount, method: string, params: unknown[]): Promise<unknown> | unknown => {
  switch (method) {
    case 'eth_requestAccounts':
    case 'eth_accounts':
      return [account.address]
    case 'eth_chainId':
      return BASE_SEPOLIA_CHAIN_HEX
    case 'wallet_switchEthereumChain':
      return null
    case 'personal_sign':
      return account.signMessage({ message: { raw: params[0] as Hex } })
    case 'eth_signTypedData_v4': {
      const typed = JSON.parse(params[1] as string) as TypedDataRequest
      // viem derives the domain itself, so the EIP712Domain entry must not appear among the types.
      const types = Object.fromEntries(Object.entries(typed.types).filter(([name]) => name !== 'EIP712Domain'))
      return account.signTypedData({
        domain: typed.domain,
        types,
        primaryType: typed.primaryType,
        message: typed.message,
      } as never)
    }
    default:
      throw new Error(`the test wallet does not answer ${method}`)
  }
}

/**
 * Puts a `window.ethereum` in the page, answered by the test account. Nothing else is injected.
 *
 * @param page The page to inject into; call before the first navigation.
 * @param account The account the wallet signs with.
 */
export const installTestWallet = async (page: Page, account: PrivateKeyAccount): Promise<void> => {
  await page.exposeFunction('gibTestWalletRequest', (method: string, params: unknown[]) =>
    answer(account, method, params),
  )
  await page.addInitScript(() => {
    const wallet = {
      isGibTestWallet: true,
      request: ({ method, params }: { method: string; params?: unknown[] }) =>
        (
          window as unknown as { gibTestWalletRequest: (m: string, p: unknown[]) => Promise<unknown> }
        ).gibTestWalletRequest(method, params ?? []),
      on: () => undefined,
      removeListener: () => undefined,
    }
    ;(window as unknown as { ethereum: unknown }).ethereum = wallet
  })
}
