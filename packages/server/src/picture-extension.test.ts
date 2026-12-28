import { describe, expect, it } from 'vitest'
import { mediaTypeOfBytes, pictureExtensionOfBytes } from './picture-extension'

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d])
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10])
const GIF = Buffer.from('GIF89a\x01\x00\x01\x00', 'latin1')

describe('pictureExtensionOfBytes', () => {
  it('reads raster formats from their magic numbers', () => {
    expect(pictureExtensionOfBytes(PNG)).toBe('.png')
    expect(pictureExtensionOfBytes(JPEG)).toBe('.jpg')
    expect(pictureExtensionOfBytes(GIF)).toBe('.gif')
  })

  it('reads vector markup that opens with <svg or an XML declaration, after whitespace', () => {
    expect(pictureExtensionOfBytes(Buffer.from('  \n<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBe('.svg')
    expect(pictureExtensionOfBytes(Buffer.from('<?xml version="1.0"?><svg/>'))).toBe('.svg')
  })

  it('returns undefined for bytes that are no supported picture', () => {
    expect(pictureExtensionOfBytes(Buffer.from('BM\x00\x00'))).toBeUndefined()
    expect(pictureExtensionOfBytes(Buffer.from('{"image":"x"}'))).toBeUndefined()
    expect(pictureExtensionOfBytes(Buffer.alloc(0))).toBeUndefined()
  })
})

describe('mediaTypeOfBytes', () => {
  it('names the media type the bytes are, whatever an address said', () => {
    expect(mediaTypeOfBytes(JPEG)).toBe('image/jpeg')
    expect(mediaTypeOfBytes(Buffer.from('<svg/>'))).toBe('image/svg+xml')
    expect(mediaTypeOfBytes(Buffer.from('nope'))).toBeUndefined()
  })
})
