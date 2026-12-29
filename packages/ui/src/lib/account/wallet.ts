/**
 * @module account/wallet
 * Signs in with a browser wallet (EIP-1193) and builds a fetch that pays x402 challenges from that wallet.
 * Nothing here sends a transaction: a sign-in is a signed message, and a payment is a signed transfer
 * authorisation that the facilitator settles.
 */
import { createWalletClient, custom, type Address, type EIP1193Provider } from 'viem'
import { createSiweMessage } from 'viem/siwe'
import { wrapFetchWithPayment, x402Client } from '@x402/fetch'
import { ExactEvmScheme } from '@x402/evm'
import { WalletMissingError, fetchSignInNonce, postSignIn, type AccountSession } from './account-api'

/** The typed-data request the x402 exact scheme hands its signer. */
type TypedDataRequest = {
  domain: Record<string, unknown>
  types: Record<string, unknown>
  primaryType: string
  message: Record<string, unknown>
}

/** The text the wallet shows above the sign-in details. */
const SIGN_IN_STATEMENT = 'Sign in to Gib.Show billing.'

/**
 * The wallet a browser has injected, read at the moment of use.
 *
 * @returns The EIP-1193 provider, or undefined when no wallet is installed.
 */
export const injectedWallet = (): EIP1193Provider | undefined => (globalThis as { ethereum?: EIP1193Provider }).ethereum

/**
 * Asks the wallet for its first account.
 *
 * @param ethereum - The wallet's provider.
 * @returns A client bound to that provider, and the account's address.
 */
const connectWallet = async (ethereum: EIP1193Provider) => {
  const walletClient = createWalletClient({ transport: custom(ethereum) })
  const [address] = await walletClient.requestAddresses()
  if (address === undefined) throw new Error('the wallet returned no account')
  return { walletClient, address }
}

/**
 * Signs in: fetches a nonce, has the wallet sign the Sign-In with Ethereum message, and posts it.
 *
 * @param ethereum - The wallet's provider, or undefined when none is installed.
 * @returns The signed-in session.
 */
export const signInWithWallet = async (ethereum: EIP1193Provider | undefined): Promise<AccountSession> => {
  if (ethereum === undefined) throw new WalletMissingError('no wallet is installed')
  const { walletClient, address } = await connectWallet(ethereum)
  const nonce = await fetchSignInNonce()
  const [chainId] = nonce.chainIds
  if (chainId === undefined) throw new Error('the server offered no sign-in chain')
  const message = createSiweMessage({
    address,
    chainId,
    domain: nonce.domain,
    nonce: nonce.nonce,
    uri: globalThis.location.origin,
    version: '1',
    statement: SIGN_IN_STATEMENT,
    issuedAt: new Date(),
  })
  const signature = await walletClient.signMessage({ account: address, message })
  return postSignIn({ message, signature })
}

/**
 * Builds a fetch that answers an x402 challenge by signing an EIP-3009 transfer authorisation with the wallet.
 * The wallet must be on the chain the server asks for; the signature names that chain.
 *
 * @param ethereum - The wallet's provider.
 * @param options.maxDollars - The most a payment may ask for: the amount the person typed. A server that asks for more is refused.
 * @returns A fetch that pays and retries a 402 answer.
 */
export const createPaymentFetch = async (
  ethereum: EIP1193Provider,
  options: { maxDollars: number },
): Promise<typeof fetch> => {
  const { walletClient, address } = await connectWallet(ethereum)
  const signer = {
    address,
    signTypedData: (typedData: TypedDataRequest) =>
      walletClient.signTypedData({ ...typedData, account: address as Address } as never),
  }
  // The library's default cap is $1, below the smallest top-up the page offers larger than that, so the cap is set per payment.
  const client = new x402Client()
    .setSpendControls({ maxAmountPerPayment: `$${options.maxDollars}` })
    .register('eip155:*', new ExactEvmScheme(signer))
  return wrapFetchWithPayment(globalThis.fetch, client)
}

/**
 * Asks the wallet to switch to the chain the payment settles on, so the payment is not signed for the wrong one.
 *
 * @param ethereum - The wallet's provider.
 * @param chainId - The chain to switch to, or undefined when billing does not say which one.
 */
export const switchWalletChain = async (ethereum: EIP1193Provider, chainId: number | undefined): Promise<void> => {
  if (chainId === undefined) return
  await ethereum.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: `0x${chainId.toString(16)}` }] })
}
