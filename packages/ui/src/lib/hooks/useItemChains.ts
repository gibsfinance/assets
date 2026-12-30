import { useQuery } from '@tanstack/react-query'
import { getApiUrl } from '../utils'
import { PIN_CHAINS, type PinChain } from '../utils/pins'

/** The item chain list is served once and changes rarely, so it is kept for three hours. */
const ITEM_CHAINS_STALE_MS = 3 * 60 * 60 * 1000

/** One entry of `GET /image/item-chains`, as the server names it. */
type ItemChainResponse = { id: number; name: string; testnet: boolean }

/**
 * Fetch the chains item pictures can be read on, valve-served ones first.
 *
 * @returns The chains, in the order the server gives them.
 */
export async function fetchItemChains(): Promise<PinChain[]> {
  const path = '/image/item-chains'
  const response = await fetch(getApiUrl(path))
  if (!response.ok) throw new Error(`Request to ${path} failed with status ${response.status}`)
  const chains = (await response.json()) as ItemChainResponse[]
  return chains.map(({ id, name }) => ({ chainId: id, name }))
}

/**
 * The chains a contract can be pinned on. It shows the short list (`PIN_CHAINS`) while the server's list loads,
 * and keeps showing it if the list cannot be read.
 *
 * @returns The chains to offer, never empty.
 */
export function useItemChains(): readonly PinChain[] {
  const query = useQuery({ queryKey: ['item-chains'], queryFn: fetchItemChains, staleTime: ITEM_CHAINS_STALE_MS })
  return query.data ?? PIN_CHAINS
}
