import { describe, expect, it } from 'vitest'
import { parseDataUri } from './data-uri'

const CAP = { maxBytes: 1024 }

describe('parseDataUri', () => {
  it('decodes base64 and keeps the media type', () => {
    const payload = Buffer.from('<svg/>').toString('base64')
    const result = parseDataUri(`data:image/svg+xml;base64,${payload}`, CAP)
    expect(result).toEqual({ mediaType: 'image/svg+xml', bytes: Buffer.from('<svg/>') })
  })

  it('reads base64 text with white space in it and a missing padding character', () => {
    const result = parseDataUri('data:image/png;base64,aGVs\nbG8', CAP)
    expect(result).toEqual({ mediaType: 'image/png', bytes: Buffer.from('hello') })
  })

  it('refuses base64 with characters outside the alphabet or a length no encoder produces', () => {
    expect(parseDataUri('data:image/png;base64,@@@@', CAP)).toBe('malformed')
    expect(parseDataUri('data:image/png;base64,AAAAA', CAP)).toBe('malformed')
  })

  it('decodes percent-encoded text, including bytes written as escapes', () => {
    const result = parseDataUri('data:image/svg+xml,%3Csvg%3E%20%C3%A9%25', CAP)
    expect(result).toEqual({ mediaType: 'image/svg+xml', bytes: Buffer.from('<svg> é%') })
  })

  it('keeps a percent sign that is not followed by two hex digits', () => {
    expect(parseDataUri('data:text/plain,100%', CAP)).toEqual({ mediaType: 'text/plain', bytes: Buffer.from('100%') })
  })

  it('defaults the media type to text/plain and lowercases a declared one', () => {
    expect(parseDataUri('data:,hi', CAP)).toEqual({ mediaType: 'text/plain', bytes: Buffer.from('hi') })
    expect(parseDataUri('data:IMAGE/PNG;charset=x,hi', CAP)).toEqual({
      mediaType: 'image/png',
      bytes: Buffer.from('hi'),
    })
  })

  it('refuses an address that is not a data address or has no comma', () => {
    expect(parseDataUri('https://example.com/a.png', CAP)).toBe('malformed')
    expect(parseDataUri('data:image/png;base64', CAP)).toBe('malformed')
  })

  it('refuses a payload over the byte cap, and text too long to be under it', () => {
    const big = Buffer.alloc(CAP.maxBytes + 1).toString('base64')
    expect(parseDataUri(`data:image/png;base64,${big}`, CAP)).toBe('too-large')
    expect(parseDataUri(`data:text/plain,${'a'.repeat(CAP.maxBytes * 4 + 100)}`, CAP)).toBe('too-large')
  })

  it('accepts a payload exactly at the cap', () => {
    const payload = Buffer.alloc(CAP.maxBytes, 1).toString('base64')
    const result = parseDataUri(`data:image/png;base64,${payload}`, CAP)
    expect(typeof result === 'object' && result.bytes.length).toBe(CAP.maxBytes)
  })
})
