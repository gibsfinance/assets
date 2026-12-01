/**
 * @module server/list/ipfs-snapshot
 * The token list that is pinned to IPFS, built so the same rows always give the same bytes.
 *
 * `/list/:p/:l` is a live view. Its body carries `list.updatedAt` and logo addresses on the
 * request's own host, so the same rows can answer with different bytes. A pinned copy has to be
 * the reverse: the sha256 of the bytes names the content, so the same rows must give the same
 * bytes, and a changed row must give different ones.
 *
 * What makes the copy deterministic:
 *  - the rows are sorted by a fixed key before they are normalised, so the winner among duplicate
 *    rows never depends on the order the database returned them;
 *  - the entries are sorted by chain and address, and each entry's `sources` are sorted;
 *  - every object is written with its keys sorted, by {@link canonicalJson};
 *  - the timestamp is the creation time of the list version, which does not move while the version
 *    is current. A new version gets a new creation time, which is the only time it should change;
 *  - logo addresses use the configured public base address (`IPFS_PUBLIC_BASE_URL`), never the
 *    request's host.
 *
 * No filter and no extension is applied: the copy is the whole list.
 */
import * as utils from '../../utils'
import { normalizeTokens } from './utils'

/** One row of a list's tokens, as {@link normalizeTokens} reads it. */
export type SnapshotTokenRow = Parameters<typeof normalizeTokens>[0][number]

/** The list version fields the snapshot names. */
export type SnapshotList = {
  listId: string
  name: string | null
  imageHash: string | null
  ext: string | null
  mode: string | null
  uri: string | null
  /** When this list version was filed. Fixed for the life of the version. */
  createdAt: string
  major: number
  minor: number
  patch: number
}

/** What {@link buildIpfsListSnapshot} needs. */
export type IpfsListSnapshotInput = {
  list: SnapshotList
  tokens: readonly SnapshotTokenRow[]
  /** The public address logos are served from, with no trailing slash. */
  logoBaseUrl: string
}

/** Compares two strings by code unit. `localeCompare` depends on the machine, so it is not used. */
export const compareText = (first: string, second: string): number => {
  if (first === second) return 0
  return first < second ? -1 : 1
}

/**
 * Writes JSON with every object's keys sorted, so the same value always gives the same text.
 * Arrays keep their order: the caller sorts them where order is not meaningful.
 *
 * @param value Any JSON-compatible value.
 * @returns The text, ending in a newline.
 */
export const canonicalJson = (value: unknown): string => `${JSON.stringify(sortKeysDeep(value))}\n`

const sortKeysDeep = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(sortKeysDeep)
  if (value === null || typeof value !== 'object') return value
  const record = value as Record<string, unknown>
  return Object.fromEntries(
    Object.keys(record)
      .sort(compareText)
      .map((key) => [key, sortKeysDeep(record[key])]),
  )
}

const rowKey = (row: SnapshotTokenRow): string =>
  [String(row.chainId), String(row.providedId), String(row.tokenId ?? '')].join('\u0000')

const entryKey = (entry: { chainIdentifier: string; address: string }): string =>
  [entry.chainIdentifier, entry.address].join('\u0000')

/**
 * Builds the bytes of the IPFS copy of one list version.
 *
 * @param input See {@link IpfsListSnapshotInput}.
 * @returns The UTF-8 bytes of the canonical JSON. Hash these for the sha256 that names them.
 */
export const buildIpfsListSnapshot = (input: IpfsListSnapshotInput): Buffer => {
  const { list, tokens, logoBaseUrl } = input
  const orderedRows = [...tokens].sort((first, second) => compareText(rowKey(first), rowKey(second)))
  const entries = normalizeTokens(orderedRows, [], new Set(), { logoBaseUrl })
    .map((entry) => ({ ...entry, sources: entry.sources && [...entry.sources].sort(compareText) }))
    .sort((first, second) => compareText(entryKey(first), entryKey(second)))
  const body = {
    name: list.name || '',
    logoURI: utils.directUri(list as never, logoBaseUrl),
    timestamp: new Date(list.createdAt).toISOString(),
    version: { major: list.major || 0, minor: list.minor || 0, patch: list.patch || 0 },
    tokens: entries,
  }
  return Buffer.from(canonicalJson(body), 'utf8')
}
