import { ipfs } from './args/ipfs'
import { fetch as ipfsFetch } from '@gibs/utils/fetch'
import { createOutboundDispatcher } from './server/url-guard'

/** use these ipfs origins when fetching ipfs:// content */
const ipfsDomains = ipfs().ipfs

/**
 * Lists name the addresses fetched here, so only public ones are reached. The operator's own IPFS
 * gateways are exempt, because one may sit on the local network.
 */
const dispatcher = createOutboundDispatcher({ trustedOrigins: ipfsDomains.map((domain) => new URL(domain).origin) })

/** add a user agent to bypass some server side blocking */
const userAgent =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/139.0.0.0 Safari/537.36'

/** fetch ipfs content just like fetch */
const iterativeIpfsCompatableFetch = async (url: string | URL, options?: Parameters<typeof fetch>[1]) => {
  const opts = {
    dispatcher,
    ...(options ?? {}),
    headers: {
      'User-Agent': userAgent,
      ...(options?.headers ?? {}),
    },
  }
  return await ipfsFetch(url, opts, ipfsDomains)
}

export { iterativeIpfsCompatableFetch as fetch }
