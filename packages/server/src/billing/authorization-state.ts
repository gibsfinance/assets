/**
 * @module billing/authorization-state
 * The read the admin command makes on the token contract: has an EIP-3009 authorisation been used. A used
 * authorisation settled on chain; one never used did not, so its pending row can be expired.
 */
import type { AuthorizationKey } from './store'

/** The one function of the EIP-3009 token interface this module reads. */
export const AUTHORIZATION_STATE_ABI = [
  {
    type: 'function',
    name: 'authorizationState',
    stateMutability: 'view',
    inputs: [
      { name: 'authorizer', type: 'address' },
      { name: 'nonce', type: 'bytes32' },
    ],
    outputs: [{ name: '', type: 'bool' }],
  },
] as const

/**
 * The contract read that asks whether an authorisation was used. Pass it to a viem public client.
 *
 * @param key - The authorisation: its token contract is the asset, its signer the payer.
 * @returns The `readContract` request for `authorizationState(payer, nonce)`.
 */
export const authorizationStateRequest = (key: AuthorizationKey) => ({
  address: key.asset as `0x${string}`,
  abi: AUTHORIZATION_STATE_ABI,
  functionName: 'authorizationState' as const,
  args: [key.payer as `0x${string}`, key.nonce as `0x${string}`] as const,
})
