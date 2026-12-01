/**
 * @module ipfs/serve
 * `GET /ipfs/:cid`: serves content this server published, and nothing else.
 *
 * The CID is looked up first, so an unknown CID is a 404 and never reaches the store. The bytes come
 * from the image store under their sha256, and are hashed again before they are sent: a store that
 * returns other bytes is an error, not an answer. Every answer carries the image security headers,
 * because the bytes are untrusted text that a browser must not run as a page.
 *
 * The media type is the one recorded when the object was published, or the one its kind implies.
 * A vector type is refused with a 404 even if a row names one: vector images are never published, and
 * an SVG served from this origin is a script risk.
 *
 * Only the block form is not offered. A CID from `pinFileToIPFS` is a UnixFS wrapper, not the raw
 * block, so the `Accept: application/vnd.ipld.raw` header is ignored.
 */
import type { RequestHandler, Response } from 'express'
import { isContentIdentifier } from './cid'
import { hashBytes } from '../image-store/hash'
import type { BlobStore } from '../image-store/types'
import { log } from '../logger'
import { setImageSecurityHeaders } from '../server/image/headers'
import type { PublishedObject } from './publish-repository'
import { LIST_SNAPSHOT_KIND, NOTICE_CONTENT_TYPE, NOTICE_KIND } from './published-kinds'

/** A published CID never changes what it names, so browsers and edge caches may keep it for a year. */
export const IMMUTABLE_CACHE_CONTROL = 'public, max-age=31536000, immutable'

const FALLBACK_CONTENT_TYPE = 'application/octet-stream'

const CONTENT_TYPE_BY_KIND: Readonly<Record<string, string>> = {
  [LIST_SNAPSHOT_KIND]: 'application/json; charset=utf-8',
  [NOTICE_KIND]: NOTICE_CONTENT_TYPE,
}

/** Media types that are vector images, which this route never sends. */
const isVectorContentType = (contentType: string): boolean => contentType.toLowerCase().startsWith('image/svg')

/**
 * The type a published object is sent as. A recorded type wins; otherwise its kind decides, and an
 * unknown kind is sent as opaque bytes.
 *
 * @param published The stored row's kind and recorded media type.
 */
export const contentTypeFor = (published: Pick<PublishedObject, 'kind' | 'contentType'>): string =>
  published.contentType ?? CONTENT_TYPE_BY_KIND[published.kind] ?? FALLBACK_CONTENT_TYPE

/** Options for {@link createIpfsObjectHandler}. */
export type IpfsObjectRouteOptions = {
  findPublishedObject: (cid: string) => Promise<PublishedObject | null>
  /** Returns the store the bytes live in. Asked once per request, so a store is opened only when a CID is served. */
  getStore: () => Pick<BlobStore, 'get'>
}

/** Sends a JSON answer that a cache must not keep. */
const answerJson = (response: Response, status: number, body: { error: string }): void => {
  response.status(status).set('cache-control', 'no-store').json(body)
}

/**
 * Builds the `/ipfs/:cid` handler.
 *
 * @param options See {@link IpfsObjectRouteOptions}.
 * @returns An Express handler. Errors it throws go to the error funnel.
 */
export function createIpfsObjectHandler(options: IpfsObjectRouteOptions): RequestHandler {
  return async (request, response) => {
    setImageSecurityHeaders(response)
    const cid = String(request.params.cid)
    if (!isContentIdentifier(cid)) {
      answerJson(response, 400, { error: 'not an IPFS content identifier' })
      return
    }
    const published = await options.findPublishedObject(cid)
    if (published === null || isVectorContentType(contentTypeFor(published))) {
      answerJson(response, 404, { error: 'this server has not published that content identifier' })
      return
    }
    const bytes = await options.getStore().get(published.sha256)
    if (bytes === null) {
      log('ipfs: the stored bytes of a published content identifier are missing')
      answerJson(response, 404, { error: 'the stored bytes for this content are missing' })
      return
    }
    if (hashBytes(bytes) !== published.sha256) {
      log('ipfs: the stored bytes of a published content identifier do not match their digest')
      answerJson(response, 500, { error: 'the stored bytes do not match their digest' })
      return
    }
    response
      .status(200)
      .set({
        'content-type': contentTypeFor(published),
        'cache-control': IMMUTABLE_CACHE_CONTROL,
        etag: `"${cid}"`,
      })
      .send(bytes)
  }
}
