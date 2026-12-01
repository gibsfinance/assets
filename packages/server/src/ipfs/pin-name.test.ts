import { describe, expect, it } from 'vitest'
import { sanitizePinName } from './pin-name'

describe('sanitizePinName', () => {
  it('turns every slash into a colon, so no folder path is implied', () => {
    expect(sanitizePinName('gib list pulsex/extended c51d')).toBe('gib list pulsex:extended c51d')
    expect(sanitizePinName('a/b/c')).toBe('a:b:c')
  })

  it('leaves a name with no slash as it is', () => {
    expect(sanitizePinName('gib notice 0123.txt')).toBe('gib notice 0123.txt')
  })
})
