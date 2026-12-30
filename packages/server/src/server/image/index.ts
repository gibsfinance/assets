import { Router } from 'express'
import * as handlers from './handlers'
import { getItemChains, getItemImage, getSolanaItemImage } from './item-handlers'
import { nextOnError } from '../utils'

export const router = Router() as Router

// Registered first: the prefix routes below would otherwise take a four-part address, and `/:chainId` would take this one.
router.get('/item-chains', nextOnError(getItemChains))
router.get('/solana-501/:mint/item', nextOnError(getSolanaItemImage))
router.get('/:chainId/:address/:tokenNumber', nextOnError(getItemImage))
router.use('/direct/:imageHash', nextOnError(handlers.getImageByHash))
router.use('/fallback/:order/:chainId/:address', nextOnError(handlers.getImageAndFallback))
router.use('/:order/:chainId/:address', nextOnError(handlers.getImage(true)))
router.use('/:chainId/:address', nextOnError(handlers.getImage(false, getItemImage)))
// best guess routes
router.use('/:chainId', nextOnError(handlers.bestGuessNetworkImageFromOnOnChainInfo))
router.use('/', nextOnError(handlers.tryMultiple))
