import { describe, expect, it } from 'vitest'
import {
  DEFAULT_PINATA_API_URL,
  DEFAULT_PUBLIC_BASE_URL,
  DEFAULT_PUBLISH_REQUESTS_PER_MINUTE,
  IpfsSettingError,
  readIpfsSettings,
  requirePinataToken,
} from './settings'

describe('readIpfsSettings', () => {
  it('applies the defaults when nothing is set', () => {
    expect(readIpfsSettings({})).toEqual({
      publicBaseUrl: DEFAULT_PUBLIC_BASE_URL,
      pinataApiUrl: DEFAULT_PINATA_API_URL,
      pinataToken: null,
      requestsPerMinute: DEFAULT_PUBLISH_REQUESTS_PER_MINUTE,
    })
  })

  it('reads each setting and removes trailing slashes from addresses', () => {
    const settings = readIpfsSettings({
      IPFS_PUBLIC_BASE_URL: 'https://staging.example.test//',
      IPFS_PUBLISH_PINATA_API_URL: 'https://pinata.example.test/',
      IPFS_PUBLISH_PINATA_TOKEN: '  secret-token  ',
      IPFS_PUBLISH_REQUESTS_PER_MINUTE: '60',
    })
    expect(settings).toEqual({
      publicBaseUrl: 'https://staging.example.test',
      pinataApiUrl: 'https://pinata.example.test',
      pinataToken: 'secret-token',
      requestsPerMinute: 60,
    })
  })

  it('treats blank text as unset', () => {
    const settings = readIpfsSettings({ IPFS_PUBLIC_BASE_URL: '   ', IPFS_PUBLISH_PINATA_TOKEN: '' })
    expect(settings.publicBaseUrl).toBe(DEFAULT_PUBLIC_BASE_URL)
    expect(settings.pinataToken).toBeNull()
  })

  it('falls back to the default rate for a value that is not a whole number of at least one', () => {
    for (const value of ['0', '-4', '2.5', 'many', '   ']) {
      expect(readIpfsSettings({ IPFS_PUBLISH_REQUESTS_PER_MINUTE: value }).requestsPerMinute).toBe(
        DEFAULT_PUBLISH_REQUESTS_PER_MINUTE,
      )
    }
  })
})

describe('requirePinataToken', () => {
  it('returns the token when it is set', () => {
    expect(requirePinataToken(readIpfsSettings({ IPFS_PUBLISH_PINATA_TOKEN: 'secret' }))).toBe('secret')
  })

  it('throws one error that names the missing setting, and never a value', () => {
    let thrown: unknown
    try {
      requirePinataToken(readIpfsSettings({}))
    } catch (error) {
      thrown = error
    }
    expect(thrown).toBeInstanceOf(IpfsSettingError)
    expect((thrown as IpfsSettingError).setting).toBe('IPFS_PUBLISH_PINATA_TOKEN')
    expect((thrown as Error).message).toContain('IPFS_PUBLISH_PINATA_TOKEN is not set')
  })
})
