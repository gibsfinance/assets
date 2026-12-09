import { describe, it, expect } from 'vitest'
import * as fs from 'fs'
import * as path from 'path'
import sharp from 'sharp'
import { detectImageExt } from '../image-format'
import {
  DEXSCREENER_CHAIN_ICON_RECHECK_MS,
  dexscreenerChainIconCacheKey,
  dexscreenerChainIconUrl,
  readChainIcon,
} from './dexscreener-chain-icons'

const fixture = (name: string) => fs.readFileSync(path.join(process.cwd(), 'src', 'harvested', 'dexscreener', name))

describe('dexscreenerChainIconUrl', () => {
  it('addresses the icon by the chain key DexScreener also uses as its chainId', () => {
    expect(dexscreenerChainIconUrl('robinhood')).toBe('https://dd.dexscreener.com/ds-data/chains/robinhood.png')
  })

  it('encodes a key so it cannot change the path it addresses', () => {
    expect(dexscreenerChainIconUrl('a/b?c')).toBe('https://dd.dexscreener.com/ds-data/chains/a%2Fb%3Fc.png')
  })
})

describe('dexscreenerChainIconCacheKey and recheck window', () => {
  it('names the cache entry per chain', () => {
    expect(dexscreenerChainIconCacheKey('monad')).toBe('dexscreener-chain-icon-monad')
  })

  it('is one day', () => {
    expect(DEXSCREENER_CHAIN_ICON_RECHECK_MS).toBe(86_400_000)
  })
})

describe('readChainIcon', () => {
  it('reads the checked-in placeholder as a placeholder, although its raw bytes are a different length', async () => {
    // The raw fixture is 678 bytes; its sanitized form, the one the fingerprint is taken over, is 903.
    // A raw comparison would miss it, so this only passes if the download is cleaned first.
    const raw = fixture('chain-placeholder.png')
    expect(raw.length).not.toBe(903)

    expect(await readChainIcon(raw)).toEqual({ kind: 'placeholder' })
  })

  it('reads the legacy placeholder rendering as a placeholder too', async () => {
    expect(await readChainIcon(fixture('chain-placeholder-legacy.png'))).toEqual({ kind: 'placeholder' })
  })

  it('reads real artwork as an image, cleaned', async () => {
    const real = await sharp({
      create: { width: 64, height: 64, channels: 4, background: { r: 0, g: 128, b: 255, alpha: 1 } },
    })
      .png()
      .toBuffer()

    const reading = await readChainIcon(real)

    expect(reading.kind).toBe('image')
  })

  it('reads a PNG cut off after its header as unusable, because it cannot be cleaned', async () => {
    const real = await sharp({
      create: { width: 8, height: 8, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 1 } },
    })
      .png()
      .toBuffer()
    // The signature and the IHDR chunk are 33 bytes: enough to identify a PNG, and nothing to decode.
    const headerOnly = real.subarray(0, 33)
    expect(await detectImageExt(headerOnly)).toBe('.png')

    expect(await readChainIcon(headerOnly)).toEqual({ kind: 'unusable' })
  })

  it('reads an empty answer and non-image bytes as unusable', async () => {
    expect(await readChainIcon(Buffer.alloc(0))).toEqual({ kind: 'unusable' })
    expect(await readChainIcon(Buffer.from('<html>not an icon</html>'))).toEqual({ kind: 'unusable' })
  })
})
