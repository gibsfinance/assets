import { describe, expect, it } from 'vitest'
import { createUnavailableLog } from './unavailable-log'

describe('createUnavailableLog', () => {
  it('writes each reason once per window, and each distinct reason on its own', () => {
    let time = 0
    const lines: string[] = []
    const report = createUnavailableLog({ now: () => time, write: (line) => lines.push(line), windowMs: 60_000 })
    report('picture shed')
    report('picture shed')
    report('metadata request failed')
    expect(lines).toEqual([
      'item picture unavailable: picture shed',
      'item picture unavailable: metadata request failed',
    ])
    time = 59_999
    report('picture shed')
    expect(lines).toHaveLength(2)
    time = 60_000
    report('picture shed')
    expect(lines).toHaveLength(3)
  })
})
