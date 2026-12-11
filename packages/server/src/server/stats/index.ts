import { cacheResult } from '@gibs/utils'
import { Router } from 'express'
import { nextOnError } from '../utils'
import { authorizedRefresh, REFRESH_CACHE_CONTROL, type RefreshQuery } from '../cache-refresh'
import config from '../../../config'
import { fromCAIP2 } from '../../chain-id'
import * as db from '../../db'
import { latestCollectPass } from '../../db/collect-pass'
import { collectionStatusOf } from '../../collect/pass-record'

export const router = Router() as Router

type Result = {
  chainId: string
  count: number
}

/**
 * Returns token counts per chain for the network selector.
 * Uses a lightweight COUNT(DISTINCT) query instead of loading all tokens.
 */
export const getStats = cacheResult<Result[]>(async () => {
  return db.getTokenCountsByChain()
})

/**
 * The latest collection pass, and whether the next one is overdue. Served `no-store` because it is a
 * reading of the moment. 404 until a pass has been recorded.
 */
router.get(
  '/collection',
  nextOnError(async (_req, res) => {
    res.set('cache-control', 'no-store')
    const pass = await latestCollectPass()
    if (!pass) {
      res.status(404).send({ message: 'No collection pass has been recorded yet.' })
      return
    }
    res.send(collectionStatusOf(pass, new Date()))
  }),
)

router.get(
  '/',
  nextOnError<unknown, unknown, unknown, RefreshQuery>(async (req, res) => {
    const refreshAuthorized = authorizedRefresh(req)
    if (refreshAuthorized) getStats.reset()
    const counts = await getStats()
    res.set('cache-control', refreshAuthorized ? REFRESH_CACHE_CONTROL : `public, max-age=${config.cacheSeconds}`)
    // chainId = bare number for backwards compat, chainIdentifier = CAIP-2
    res.send(
      counts.map((r) => ({
        chainId: fromCAIP2(r.chainId),
        chainIdentifier: r.chainId,
        count: r.count,
      })),
    )
  }),
)
