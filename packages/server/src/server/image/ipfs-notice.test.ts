import { describe, expect, it } from 'vitest'
import { hashBytes } from '../../image-store/hash'
import { attributionHeaders } from './attribution'
import { buildIpfsNotice, renderIpfsNotice, type NoticeSource } from './ipfs-notice'

const TRUSTWALLET: NoticeSource = {
  sourceKey: 'trustwallet',
  name: 'Trust Wallet',
  license: 'MIT',
  licenseUrl: 'https://github.com/trustwallet/assets/blob/master/LICENSE',
  attribution: 'Copyright (c) 2019-2023 Trust Wallet - MIT',
  artworkUrl: 'https://github.com/trustwallet/assets',
  fileCount: 2,
}

const UNKNOWN: NoticeSource = {
  sourceKey: 'unknown',
  name: 'unknown source',
  license: 'unknown',
  licenseUrl: null,
  attribution: null,
  artworkUrl: null,
  fileCount: 1,
}

describe('renderIpfsNotice', () => {
  it('prints a source with its licence, copyright, artwork repository and file count', () => {
    const text = renderIpfsNotice([TRUSTWALLET])

    expect(text).toContain('- Trust Wallet [key: trustwallet]\n')
    expect(text).toContain('    Licence: MIT\n')
    expect(text).toContain(`    Licence text: ${TRUSTWALLET.licenseUrl}\n`)
    expect(text).toContain('    Copyright: Copyright (c) 2019-2023 Trust Wallet - MIT\n')
    expect(text).toContain('    Artwork repository: https://github.com/trustwallet/assets\n')
    expect(text).toContain('    Files from this source: 2\n')
  })

  it('says plainly that an unknown licence must not be assumed', () => {
    const text = renderIpfsNotice([UNKNOWN])

    expect(text).toContain('    Licence: unknown (no licence could be verified; do not assume one)\n')
    expect(text).toContain('- unknown source [key: unknown]\n')
  })

  it('marks every missing field as not stated, and a source with no artwork as having none', () => {
    const text = renderIpfsNotice([UNKNOWN])

    expect(text).toContain('    Licence text: not stated\n')
    expect(text).toContain('    Copyright: not stated\n')
    expect(text).toContain('    Artwork repository: none (this source hosts no artwork of its own)\n')
  })

  it('names a source by its key when it has no display name', () => {
    const text = renderIpfsNotice([{ ...TRUSTWALLET, name: null, sourceKey: 'anon' }])

    expect(text).toContain('- anon [key: anon]\n')
  })

  it('prints sources in the order given, after the same header, each followed by a blank line', () => {
    const first = renderIpfsNotice([TRUSTWALLET, UNKNOWN])
    const second = renderIpfsNotice([UNKNOWN, TRUSTWALLET])

    expect(first.indexOf('trustwallet')).toBeLessThan(first.indexOf('unknown source'))
    expect(second.indexOf('unknown source')).toBeLessThan(second.indexOf('trustwallet'))
    expect(first.startsWith('Gib token logo notice\n')).toBe(true)
    expect(first.endsWith('    Files from this source: 1\n\n')).toBe(true)
  })

  it('states the trademark and no-endorsement points in the header', () => {
    const text = renderIpfsNotice([])

    expect(text).toContain('Trademarks in each logo belong to their owners.')
    expect(text).toContain('Gib publishes each file unchanged.')
    expect(text.endsWith('Sources, in key order:\n\n')).toBe(true)
  })
})

describe('buildIpfsNotice', () => {
  const trustwalletImage = {
    providerKey: 'trustwallet',
    uri: 'https://raw.githubusercontent.com/trustwallet/assets/master/blockchains/ethereum/logo.png',
  }
  const smoldappImage = {
    providerKey: 'smoldapp',
    uri: 'https://raw.githubusercontent.com/SmolDapp/tokenAssets/main/tokens/1/0x0.png',
  }
  const unknownImage = { providerKey: 'no-such-provider', uri: null }

  it('attributes each image through the source the image routes resolve, counting images per source', () => {
    const notice = buildIpfsNotice([trustwalletImage, smoldappImage, trustwalletImage])
    const text = notice.bytes.toString('utf8')

    expect(text).toContain('- Trust Wallet [key: trustwallet]\n')
    expect(text).toContain('    Files from this source: 2\n')
    expect(text).toContain('- Smol [key: smoldapp]\n')
    expect(text).toContain('    Files from this source: 1\n')
  })

  it('lists an image from a source with no verified licence under unknown', () => {
    const text = buildIpfsNotice([unknownImage]).bytes.toString('utf8')

    expect(text).toContain('- unknown source [key: unknown]\n')
    expect(text).toContain('    Licence: unknown (no licence could be verified; do not assume one)\n')
  })

  it('gives the same bytes and digest for the same images in any order', () => {
    const forward = buildIpfsNotice([trustwalletImage, smoldappImage, unknownImage])
    const backward = buildIpfsNotice([unknownImage, smoldappImage, trustwalletImage])

    expect(backward.bytes.equals(forward.bytes)).toBe(true)
    expect(backward.sha256).toBe(forward.sha256)
  })

  it('returns the sha256 of exactly the bytes it returns', () => {
    const notice = buildIpfsNotice([trustwalletImage])

    expect(notice.sha256).toBe(hashBytes(notice.bytes))
    expect(notice.sha256).toMatch(/^[0-9a-f]{64}$/)
  })

  it('still builds a notice when nothing is published, with no sources listed', () => {
    const notice = buildIpfsNotice([])

    expect(notice.bytes.toString('utf8')).not.toMatch(/\[key: /)
    expect(notice.sha256).toBe(hashBytes(notice.bytes))
  })

  it('names the same licence and copyright as the image headers for a list-level licence override', () => {
    const listImage = {
      providerKey: 'example-list',
      uri: 'https://example.com/logos/token.png',
      entryLicense: 'CC0-1.0',
      listLicense: 'CC0-1.0',
      listLicenseUrl: 'https://example.com/licence',
      listAttribution: 'Example list contributors',
    }
    const headers = attributionHeaders(listImage)
    const text = buildIpfsNotice([listImage]).bytes.toString('utf8')

    expect(headers['x-license']).toBe('CC0-1.0')
    expect(text).toContain('    Licence: CC0-1.0\n')
    expect(text).toContain(`    Licence text: ${headers['x-license-url']}\n`)
    expect(text).toContain(`    Copyright: ${headers['x-attribution']}\n`)
  })

  it('changes its digest when the set of sources changes', () => {
    expect(buildIpfsNotice([trustwalletImage]).sha256).not.toBe(buildIpfsNotice([smoldappImage]).sha256)
  })
})
