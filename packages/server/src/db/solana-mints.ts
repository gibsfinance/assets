/**
 * @module db/solana-mints
 *
 * The tokens on one chain that gib.show already holds from other providers. The issuer-metadata
 * collector reads only these: it never scans the chain, because anyone can mint for almost nothing.
 */
import { and, asc, eq, ne } from 'drizzle-orm'
import { getDrizzle } from './drizzle'
import * as s from './schema'

/** A token another provider filed, as the issuer-metadata collector needs it. */
export type KnownChainToken = {
  providedId: string
  name: string
  symbol: string
  decimals: number
  networkId: string
}

/**
 * Read the tokens on a chain that at least one list from another provider holds.
 *
 * @param chainId - The chain's CAIP-2 identifier, for example `solana-501`.
 * @param excludedProviderKey - The collector's own provider key, whose lists are left out so its
 *   output never feeds back into its input.
 * @returns Each token once, in order of its provided id, so the same database gives the same list.
 */
export const getKnownChainTokens = async (chainId: string, excludedProviderKey: string): Promise<KnownChainToken[]> => {
  const db = getDrizzle()
  return db
    .selectDistinct({
      providedId: s.token.providedId,
      name: s.token.name,
      symbol: s.token.symbol,
      decimals: s.token.decimals,
      networkId: s.token.networkId,
    })
    .from(s.token)
    .innerJoin(s.network, eq(s.network.networkId, s.token.networkId))
    .innerJoin(s.listToken, eq(s.listToken.tokenId, s.token.tokenId))
    .innerJoin(s.list, eq(s.list.listId, s.listToken.listId))
    .innerJoin(s.provider, eq(s.provider.providerId, s.list.providerId))
    .where(and(eq(s.network.chainId, chainId), ne(s.provider.key, excludedProviderKey)))
    .orderBy(asc(s.token.providedId))
}
