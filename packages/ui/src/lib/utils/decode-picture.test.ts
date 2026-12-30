import { afterEach, describe, expect, it, vi } from 'vitest'
import { decodePicture } from './decode-picture'

const originalDecode = HTMLImageElement.prototype.decode

afterEach(() => {
  HTMLImageElement.prototype.decode = originalDecode
})

describe('decodePicture', () => {
  it('is true when the picture decodes', async () => {
    HTMLImageElement.prototype.decode = vi.fn().mockResolvedValue(undefined)
    expect(await decodePicture('https://gib.show/image/1/0xabc/1')).toBe(true)
  })

  it('is false when the browser refuses the picture', async () => {
    HTMLImageElement.prototype.decode = vi.fn().mockRejectedValue(new Error('refused'))
    expect(await decodePicture('https://gib.show/image/1/0xabc/1')).toBe(false)
  })
})
