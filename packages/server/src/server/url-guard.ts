/**
 * @module url-guard
 * Server-side request forgery protection for user-supplied URLs the server
 * fetches (token list submissions). Allows only http/https and rejects URLs
 * whose host resolves to private, loopback, link-local, or otherwise
 * non-public addresses (covering cloud metadata endpoints such as
 * 169.254.169.254).
 *
 * `validateOutboundUrl` answers a submitter at once, with a reason. `createOutboundDispatcher` is the
 * wall: it checks the address of every connection as it is opened, so a redirect, or a name that
 * resolves somewhere else later, is refused too. Every request to an address a list chose uses it.
 */
import * as dns from 'node:dns/promises'
import * as dnsCallback from 'node:dns'
import * as net from 'node:net'
import { Agent, buildConnector } from 'undici'

/** True when the URL uses an allowed outbound scheme. */
export const isAllowedScheme = (url: URL): boolean => url.protocol === 'http:' || url.protocol === 'https:'

/** Every range that is not on the public internet. A `BlockList` also matches these inside `::ffff:` addresses. */
const privateRanges = new net.BlockList()
for (const [network, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10], // carrier-grade NAT
  ['127.0.0.0', 8],
  ['169.254.0.0', 16], // link-local and cloud metadata
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15], // benchmarking
  ['224.0.0.0', 3], // multicast, reserved, broadcast
] as const) {
  privateRanges.addSubnet(network, prefix, 'ipv4')
}
for (const [network, prefix] of [
  ['::', 127], // unspecified and loopback
  ['fc00::', 7], // unique-local
  ['fe80::', 10], // link-local
  ['fec0::', 10], // site-local, retired
  ['ff00::', 8], // multicast
] as const) {
  privateRanges.addSubnet(network, prefix, 'ipv6')
}

/** True when the IP address (v4 or v6) must not be fetched from the server. */
export const isPrivateAddress = (address: string): boolean => {
  const family = net.isIP(address)
  if (family === 0) return true // not an IP at all — treat as unsafe
  return privateRanges.check(address, family === 4 ? 'ipv4' : 'ipv6')
}

/** Resolve a hostname to all its addresses; empty array when resolution fails. */
const resolveAddresses = async (hostname: string): Promise<string[]> => {
  try {
    const results = await dns.lookup(hostname, { all: true, verbatim: true })
    return results.map((r) => r.address)
  } catch {
    return []
  }
}

export type OutboundUrlValidation = { ok: true; url: URL } | { ok: false; reason: string }

/**
 * Validate a user-supplied URL before the server fetches it.
 *
 * Checks (in order): URL syntax, http/https scheme, and that every resolved
 * address is public (literal IPs are checked directly via net.isIP; hostnames
 * are resolved through dns.lookup so tricks like `http://localhost` or DNS
 * records pointing at 10.0.0.0/8 are caught at the address level).
 */
export const validateOutboundUrl = async (rawUrl: string): Promise<OutboundUrlValidation> => {
  let url: URL
  try {
    url = new URL(rawUrl)
  } catch {
    return { ok: false, reason: 'Invalid URL' }
  }

  if (!isAllowedScheme(url)) {
    return { ok: false, reason: 'Only http and https URLs are allowed' }
  }

  // URL.hostname wraps IPv6 literals in brackets — strip them for net.isIP
  const hostname = url.hostname.replace(/^\[|\]$/g, '')
  const addresses = net.isIP(hostname) ? [hostname] : await resolveAddresses(hostname)

  if (addresses.length === 0) {
    return { ok: false, reason: 'URL hostname could not be resolved' }
  }
  if (addresses.some(isPrivateAddress)) {
    return { ok: false, reason: 'URL resolves to a private or internal address' }
  }

  return { ok: true, url }
}

const refusal = (hostname: string) => new Error(`refused a connection to a private address: ${hostname}`)

/**
 * Name resolution for a guarded connection. It fails when any answer is private, and the connection is
 * made to the addresses checked here, so the name is never resolved a second time.
 */
export const publicLookup: net.LookupFunction = (hostname, options, callback) => {
  dnsCallback.lookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error) return callback(error, [])
    if (addresses.some(({ address }) => isPrivateAddress(address))) return callback(refusal(hostname), [])
    if (options.all) return callback(null, addresses)
    callback(null, addresses[0].address, addresses[0].family)
  })
}

/** One spelling for an origin. A `URL` leaves out a default port and puts IPv6 in brackets; a connection may not. */
const originOf = ({ protocol, hostname, port }: { protocol: string; hostname: string; port: string }) =>
  [protocol, hostname.replace(/^\[|\]$/g, ''), port || (protocol === 'https:' ? '443' : '80')].join(' ')

/**
 * A `fetch` dispatcher that opens connections to public addresses only.
 *
 * @param options.trustedOrigins Origins the operator configured, such as an IPFS gateway on the local
 *   network. These connect without the check.
 */
export const createOutboundDispatcher = ({ trustedOrigins = [] }: { trustedOrigins?: string[] } = {}): Agent => {
  const trusted = new Set(trustedOrigins.map((origin) => originOf(new URL(origin))))
  const connectAnywhere = buildConnector({})
  const connectPublic = buildConnector({ lookup: publicLookup })
  return new Agent({
    connect: (options, callback) => {
      if (trusted.has(originOf(options))) return connectAnywhere(options, callback)
      // A literal address is never looked up, so it is checked here.
      const literal = options.hostname.replace(/^\[|\]$/g, '')
      if (net.isIP(literal) && isPrivateAddress(literal)) return callback(refusal(literal), null)
      connectPublic(options, callback)
    },
  })
}

const outboundDispatcher = createOutboundDispatcher()

/** `fetch` for one address a stranger chose. It reaches public addresses only, redirects included. */
export const fetchPublic = (input: string | URL, init?: RequestInit): Promise<Response> =>
  fetch(input, { ...init, dispatcher: outboundDispatcher } as RequestInit)
