/**
 * @module collect/solana-metadata-image
 *
 * Follows each Solana mint to its issuer's logo. The mint's Token-2022 metadata extension names a
 * metadata document; a mint without one is looked up in its Metaplex metadata account. The
 * document's `image` field is the logo address.
 *
 * Every metadata address is chosen by the token's issuer, so the document is fetched through the
 * project's fetch, which rewrites retired IPFS gateways and refuses private addresses. The
 * issuer's host also decides the size and the speed of the answer, so a document is read only up
 * to `METADATA_DOCUMENT_MAX_BYTES`, within `METADATA_DOCUMENT_TIMEOUT_MS`. A mint whose document cannot be read is logged once and skipped; only a failed RPC
 * call throws, because that fails the whole pass.
 */
import { failureLog, limitBy } from '@gibs/utils'

import { redactUrl } from '../db/fetch-json'
import { fetch } from '../fetch'
import { readCapped } from '../read-capped'
import { solanaMetadataProviderKey } from './solana-metadata-settings'
import {
  type RawAccount,
  decodeBase58,
  fetchableAddress,
  imageAddressFromMetadata,
  metaplexMetadataAddress,
  metaplexMetadataUri,
  token2022MetadataUri,
} from './solana-metadata-parse'
import type { SolanaRpc } from './solana-rpc'

/** Metadata documents read at once. A slow issuer host then holds back only its own mints. */
export const METADATA_DOCUMENT_CONCURRENCY = 4

/** Longest base58 text of a 32-byte address, so a huge string is never decoded. */
const MAX_MINT_LENGTH = 44

/** Largest metadata document read. A real one is well under 2 KB; the PayPal USD document is about 300 bytes. */
export const METADATA_DOCUMENT_MAX_BYTES = 64 * 1024

/** Longest wait for one metadata document, body included. */
export const METADATA_DOCUMENT_TIMEOUT_MS = 10_000

/**
 * Read one issuer's metadata document, within the size and time limits.
 *
 * @param address - The document's address.
 * @param signal - Stops the read.
 * @param timeoutMs - Longest wait, body included.
 * @returns The parsed document.
 */
const readMetadataDocument = async (address: string, signal: AbortSignal, timeoutMs: number): Promise<unknown> => {
  const response = await fetch(address, { signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) })
  if (!response.ok) throw new Error(`answered ${response.status}`)
  const body = await readCapped(response, METADATA_DOCUMENT_MAX_BYTES)
  if (!body) throw new Error(`document is empty or over ${METADATA_DOCUMENT_MAX_BYTES} bytes`)
  return JSON.parse(body.toString('utf8'))
}

/** A mint and the logo address its issuer names. */
export type IssuerImage = { mint: string; imageAddress: string }

/**
 * The bytes of a base64-encoded account record.
 *
 * @returns The bytes, or `null` for a missing account or one that is not base64.
 */
const recordBytes = (account: RawAccount | undefined): Uint8Array | null => {
  const data = account?.data
  if (!Array.isArray(data) || typeof data[0] !== 'string') return null
  return new Uint8Array(Buffer.from(data[0], 'base64'))
}

/**
 * The metadata address of each mint: its Token-2022 extension where it has one, otherwise its
 * Metaplex record. Mints with neither are left out.
 */
export const metadataAddressesByMint = async (
  listedMints: string[],
  rpc: SolanaRpc,
  signal: AbortSignal,
): Promise<Map<string, string>> => {
  // Other providers' lists name these mints. One malformed entry would fail the whole JSON-RPC call,
  // and with it the pass, so only well-formed 32-byte addresses are sent.
  const mints = listedMints.filter((mint) => mint.length <= MAX_MINT_LENGTH && decodeBase58(mint)?.length === 32)
  const refused = listedMints.length - mints.length
  if (refused) failureLog('provider=%o skipped %o malformed mint addresses', solanaMetadataProviderKey, refused)
  const mintAccounts = await rpc.getMultipleAccounts(mints, 'jsonParsed', signal)
  const addresses = new Map<string, string>()
  const metaplexLookups: { mint: string; metadataAddress: string }[] = []
  mints.forEach((mint, index) => {
    const uri = fetchableAddress(token2022MetadataUri(mintAccounts[index]))
    if (uri) {
      addresses.set(mint, uri)
      return
    }
    // Every mint here passed the 32-byte check above, so it always has a Metaplex address.
    metaplexLookups.push({ mint, metadataAddress: metaplexMetadataAddress(mint) as string })
  })
  const records = await rpc.getMultipleAccounts(
    metaplexLookups.map((lookup) => lookup.metadataAddress),
    'base64',
    signal,
  )
  metaplexLookups.forEach(({ mint }, index) => {
    const bytes = recordBytes(records[index])
    const uri = bytes ? fetchableAddress(metaplexMetadataUri(bytes, mint)) : null
    if (uri) addresses.set(mint, uri)
  })
  return addresses
}

/**
 * The logo address each mint's issuer names, for every mint that names one.
 *
 * @param mints - The base58 mints to read.
 * @param rpc - The JSON-RPC client. A failed call throws.
 * @param signal - Stops the reads.
 * @param documentTimeoutMs - Longest wait for one metadata document.
 * @returns The mints with a logo address, in the order of `mints`. A mint whose metadata cannot
 *   be read is logged and left out.
 */
export const resolveIssuerImages = async ({
  mints,
  rpc,
  signal,
  documentTimeoutMs = METADATA_DOCUMENT_TIMEOUT_MS,
}: {
  mints: string[]
  rpc: SolanaRpc
  signal: AbortSignal
  documentTimeoutMs?: number
}): Promise<IssuerImage[]> => {
  const addresses = await metadataAddressesByMint(mints, rpc, signal)
  const limit = limitBy<[string, string]>('solana-metadata-document', METADATA_DOCUMENT_CONCURRENCY)
  const resolved = await limit.map([...addresses], async ([mint, metadataUri]) => {
    try {
      const document = await readMetadataDocument(metadataUri, signal, documentTimeoutMs)
      const imageAddress = imageAddressFromMetadata(document)
      return imageAddress ? { mint, imageAddress } : null
    } catch (error) {
      failureLog(
        'provider=%o mint=%o metadata=%o failed: %o',
        solanaMetadataProviderKey,
        mint,
        redactUrl(metadataUri),
        (error as Error).message,
      )
      return null
    }
  })
  return resolved.filter((entry): entry is IssuerImage => entry !== null)
}
