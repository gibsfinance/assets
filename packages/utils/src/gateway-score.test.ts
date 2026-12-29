import { describe, expect, it } from 'vitest'
import {
  createGatewayScoreStore,
  freshGatewayStats,
  GATEWAY_FIRST_PAUSE_MS,
  GATEWAY_LONGEST_PAUSE_MS,
  GATEWAY_REFUSALS_BEFORE_PAUSE,
  isGatewayPaused,
  orderGatewayCandidates,
  outcomeOfFailure,
  outcomeOfResponse,
  recordGatewayOutcome,
  type GatewayScores,
} from './gateway-score'

const NOW = 1_800_000_000_000
const FILEBASE = 'https://ipfs.filebase.io'
const PINATA = 'https://gateway.pinata.cloud'
const RETIRED = 'https://ipfs.io'

const refuse = (scores: GatewayScores, origin: string, nowMs: number) =>
  recordGatewayOutcome(scores, origin, { kind: 'refused' }, nowMs)

const serve = (scores: GatewayScores, origin: string, elapsedMs: number, nowMs: number) =>
  recordGatewayOutcome(scores, origin, { kind: 'served', elapsedMs }, nowMs)

const refuseTimes = (scores: GatewayScores, origin: string, times: number, nowMs: number) =>
  Array.from({ length: times }).reduce<GatewayScores>((state) => refuse(state, origin, nowMs), scores)

describe('outcomeOfResponse', () => {
  it('counts a successful answer as served, with its time', () => {
    expect(outcomeOfResponse({ ok: true, status: 200 }, 250)).toEqual({ kind: 'served', elapsedMs: 250 })
  })

  it.each([429, 502, 503])('counts %i as a refusal by the gateway', (status) => {
    expect(outcomeOfResponse({ ok: false, status }, 10)).toEqual({ kind: 'refused' })
  })

  it.each([404, 400, 410, 403, 500, 504])('counts %i as about the file, not the gateway', (status) => {
    expect(outcomeOfResponse({ ok: false, status }, 10)).toEqual({ kind: 'neutral' })
  })
})

describe('outcomeOfFailure', () => {
  it('counts a connection failure or timeout as a refusal', () => {
    expect(outcomeOfFailure({})).toEqual({ kind: 'refused' })
  })

  it('counts a request the caller abandoned as neutral', () => {
    const controller = new AbortController()
    controller.abort()
    expect(outcomeOfFailure({ signal: controller.signal })).toEqual({ kind: 'neutral' })
  })

  it('counts a failure while the caller is still waiting as a refusal', () => {
    expect(outcomeOfFailure({ signal: new AbortController().signal })).toEqual({ kind: 'refused' })
  })
})

describe('recordGatewayOutcome', () => {
  it('returns the same state for a neutral outcome, so a 404 never changes a gateway', () => {
    const scores: GatewayScores = {}
    expect(recordGatewayOutcome(scores, FILEBASE, { kind: 'neutral' }, NOW)).toBe(scores)
  })

  it('never pauses a gateway that only answers 404', () => {
    let scores: GatewayScores = {}
    for (let attempt = 0; attempt < 10; attempt += 1) {
      scores = recordGatewayOutcome(scores, FILEBASE, outcomeOfResponse({ ok: false, status: 404 }, 1), NOW)
    }
    expect(isGatewayPaused(scores, FILEBASE, NOW)).toBe(false)
    expect(scores).toEqual({})
  })

  it('counts a served answer, its time, and keeps reliability at 1', () => {
    const scores = serve({}, FILEBASE, 100, NOW)
    expect(scores[FILEBASE]).toMatchObject({ servedCount: 1, refusedCount: 0, averageMs: 100, reliability: 1 })
  })

  it('smooths the response time over served answers', () => {
    const scores = serve(serve({}, FILEBASE, 100, NOW), FILEBASE, 200, NOW)
    expect(scores[FILEBASE]?.averageMs).toBeCloseTo(120)
  })

  it('lowers reliability on each refusal', () => {
    const scores = refuse({}, FILEBASE, NOW)
    expect(scores[FILEBASE]).toMatchObject({ refusalsInRow: 1, refusedCount: 1, reliability: 0.8 })
  })

  it('does not pause a gateway before the refusals in a row reach the limit', () => {
    const scores = refuseTimes({}, FILEBASE, GATEWAY_REFUSALS_BEFORE_PAUSE - 1, NOW)
    expect(isGatewayPaused(scores, FILEBASE, NOW)).toBe(false)
    expect(scores[FILEBASE]?.pausedUntilMs).toBe(0)
  })

  it('pauses a gateway for 15 minutes at the refusal limit', () => {
    const scores = refuseTimes({}, FILEBASE, GATEWAY_REFUSALS_BEFORE_PAUSE, NOW)
    expect(scores[FILEBASE]).toMatchObject({
      pauseMs: GATEWAY_FIRST_PAUSE_MS,
      pausedUntilMs: NOW + GATEWAY_FIRST_PAUSE_MS,
    })
    expect(isGatewayPaused(scores, FILEBASE, NOW + GATEWAY_FIRST_PAUSE_MS - 1)).toBe(true)
    expect(isGatewayPaused(scores, FILEBASE, NOW + GATEWAY_FIRST_PAUSE_MS)).toBe(false)
  })

  it('does not double the pause for an answer to a request sent before the pause began', () => {
    const paused = refuseTimes({}, FILEBASE, GATEWAY_REFUSALS_BEFORE_PAUSE, NOW)
    const late = refuse(paused, FILEBASE, NOW + 1)
    expect(late[FILEBASE]).toMatchObject({
      pauseMs: GATEWAY_FIRST_PAUSE_MS,
      refusedCount: GATEWAY_REFUSALS_BEFORE_PAUSE + 1,
    })
    expect(late[FILEBASE]?.pausedUntilMs).toBe(NOW + GATEWAY_FIRST_PAUSE_MS)
  })

  it('doubles the pause when the trial request after a pause is refused', () => {
    const paused = refuseTimes({}, FILEBASE, GATEWAY_REFUSALS_BEFORE_PAUSE, NOW)
    const afterTrial = refuse(paused, FILEBASE, NOW + GATEWAY_FIRST_PAUSE_MS)
    expect(afterTrial[FILEBASE]?.pauseMs).toBe(GATEWAY_FIRST_PAUSE_MS * 2)
    expect(afterTrial[FILEBASE]?.pausedUntilMs).toBe(NOW + GATEWAY_FIRST_PAUSE_MS + GATEWAY_FIRST_PAUSE_MS * 2)
  })

  it('stops doubling the pause at 48 hours', () => {
    let scores = refuseTimes({}, FILEBASE, GATEWAY_REFUSALS_BEFORE_PAUSE, NOW)
    let nowMs = NOW
    for (let trial = 0; trial < 20; trial += 1) {
      nowMs = scores[FILEBASE]?.pausedUntilMs ?? nowMs
      scores = refuse(scores, FILEBASE, nowMs)
    }
    expect(scores[FILEBASE]?.pauseMs).toBe(GATEWAY_LONGEST_PAUSE_MS)
  })

  it('resets everything when a served answer follows a pause', () => {
    const paused = refuseTimes({}, FILEBASE, GATEWAY_REFUSALS_BEFORE_PAUSE, NOW)
    const recovered = serve(paused, FILEBASE, 300, NOW + GATEWAY_FIRST_PAUSE_MS)
    expect(recovered[FILEBASE]).toMatchObject({ refusalsInRow: 0, pauseMs: 0, pausedUntilMs: 0, servedCount: 1 })
    expect(isGatewayPaused(recovered, FILEBASE, NOW + GATEWAY_FIRST_PAUSE_MS)).toBe(false)
  })

  it('starts the first pause again after a recovery', () => {
    const recovered = serve(refuseTimes({}, FILEBASE, GATEWAY_REFUSALS_BEFORE_PAUSE, NOW), FILEBASE, 1, NOW)
    const again = refuseTimes(recovered, FILEBASE, GATEWAY_REFUSALS_BEFORE_PAUSE, NOW)
    expect(again[FILEBASE]?.pauseMs).toBe(GATEWAY_FIRST_PAUSE_MS)
  })
})

describe('orderGatewayCandidates', () => {
  const configuredFilebase = { origin: FILEBASE, retired: false }
  const configuredPinata = { origin: PINATA, retired: false }
  const retiredHost = { origin: RETIRED, retired: true }

  it('ranks a demoted gateway higher again as its refusals age', () => {
    const hour = 60 * 60 * 1000
    const scores = refuse(refuse(serve({}, FILEBASE, 10, NOW), FILEBASE, NOW), FILEBASE, NOW)
    const fastest = serve({}, PINATA, 12, NOW)
    const combined = { ...scores, [PINATA]: fastest[PINATA]! }
    const candidates = [configuredFilebase, configuredPinata]
    expect(orderGatewayCandidates(combined, candidates, NOW).map((c) => c.origin)).toEqual([PINATA, FILEBASE])
    expect(orderGatewayCandidates(combined, candidates, NOW + 3 * hour).map((c) => c.origin)).toEqual([
      FILEBASE,
      PINATA,
    ])
  })

  it('keeps the configured order for gateways with no history', () => {
    const ordered = orderGatewayCandidates({}, [configuredFilebase, configuredPinata], NOW)
    expect(ordered.map((candidate) => candidate.origin)).toEqual([FILEBASE, PINATA])
  })

  it('tries the faster reliable gateway first', () => {
    const scores = serve(serve({}, FILEBASE, 300, NOW), PINATA, 4000, NOW)
    const ordered = orderGatewayCandidates(scores, [configuredPinata, configuredFilebase], NOW)
    expect(ordered.map((candidate) => candidate.origin)).toEqual([FILEBASE, PINATA])
  })

  it('tries a gateway that has been refusing after the reliable ones', () => {
    const scores = refuse(serve({}, FILEBASE, 300, NOW), PINATA, NOW)
    const ordered = orderGatewayCandidates(scores, [configuredPinata, configuredFilebase], NOW)
    expect(ordered[0]?.origin).toBe(FILEBASE)
  })

  it('tries retired hosts last, even when they answer faster', () => {
    const scores = serve({}, RETIRED, 10, NOW)
    const ordered = orderGatewayCandidates(scores, [retiredHost, configuredPinata, configuredFilebase], NOW)
    expect(ordered.map((candidate) => candidate.origin)).toEqual([PINATA, FILEBASE, RETIRED])
  })

  it('moves a gateway inside its pause behind every other, retired hosts included', () => {
    const scores = refuseTimes({}, FILEBASE, GATEWAY_REFUSALS_BEFORE_PAUSE, NOW)
    const ordered = orderGatewayCandidates(scores, [configuredFilebase, configuredPinata, retiredHost], NOW)
    expect(ordered.map((candidate) => candidate.origin)).toEqual([PINATA, RETIRED, FILEBASE])
  })

  it('gives a gateway whose pause has just ended its trial first in its group', () => {
    const scores = serve(refuseTimes({}, FILEBASE, GATEWAY_REFUSALS_BEFORE_PAUSE, NOW), PINATA, 10, NOW)
    const trialTime = NOW + GATEWAY_FIRST_PAUSE_MS
    const ordered = orderGatewayCandidates(scores, [configuredPinata, configuredFilebase], trialTime)
    expect(ordered.map((candidate) => candidate.origin)).toEqual([FILEBASE, PINATA])
  })

  it('sorts a trial after a served gateway when both are in the same group', () => {
    const trialTime = NOW + GATEWAY_FIRST_PAUSE_MS
    const scores = serve(
      serve(refuseTimes({}, FILEBASE, GATEWAY_REFUSALS_BEFORE_PAUSE, NOW), PINATA, 10, NOW),
      RETIRED,
      10,
      NOW,
    )
    const ordered = orderGatewayCandidates(scores, [configuredFilebase, configuredPinata, retiredHost], trialTime)
    expect(ordered.map((candidate) => candidate.origin)).toEqual([FILEBASE, PINATA, RETIRED])
  })

  it('keeps paused gateways at the end, the soonest to end first, so a file only they hold is still reached', () => {
    const filebaseState = refuseTimes({}, FILEBASE, GATEWAY_REFUSALS_BEFORE_PAUSE, NOW)
    // Pinata's pause starts later, so it ends later than Filebase's.
    const scores = refuseTimes(filebaseState, PINATA, GATEWAY_REFUSALS_BEFORE_PAUSE, NOW + 5 * 60 * 1000)
    const ordered = orderGatewayCandidates(scores, [configuredPinata, configuredFilebase, retiredHost], NOW)
    expect(ordered.map((candidate) => candidate.origin)).toEqual([RETIRED, FILEBASE, PINATA])
  })

  it('returns nothing when there are no candidates', () => {
    expect(orderGatewayCandidates({}, [], NOW)).toEqual([])
  })
})

describe('createGatewayScoreStore', () => {
  it('records outcomes at the injected time and orders with them', () => {
    let nowMs = NOW
    const store = createGatewayScoreStore({ now: () => nowMs })
    for (let attempt = 0; attempt < GATEWAY_REFUSALS_BEFORE_PAUSE; attempt += 1) {
      store.record(FILEBASE, { kind: 'refused' })
    }
    expect(
      store
        .order([
          { origin: FILEBASE, retired: false },
          { origin: PINATA, retired: false },
        ])
        .map((c) => c.origin),
    ).toEqual([PINATA, FILEBASE])
    nowMs += GATEWAY_FIRST_PAUSE_MS
    expect(
      store
        .order([
          { origin: FILEBASE, retired: false },
          { origin: PINATA, retired: false },
        ])
        .map((c) => c.origin),
    ).toEqual([FILEBASE, PINATA])
  })

  it('starts from the given state and replaces it on request', () => {
    const initial = serve({}, FILEBASE, 50, NOW)
    const store = createGatewayScoreStore({ initial })
    expect(store.snapshot()).toBe(initial)
    store.replace({})
    expect(store.snapshot()).toEqual({})
  })

  it('reads the wall clock when no clock is given', () => {
    const store = createGatewayScoreStore()
    expect(store.now()).toBeGreaterThan(0)
    expect(store.snapshot()).toEqual({})
  })

  it('keeps the fresh stats shape that a new gateway starts with', () => {
    expect(freshGatewayStats()).toEqual({
      refusalsInRow: 0,
      pauseMs: 0,
      pausedUntilMs: 0,
      reliability: 1,
      updatedAtMs: 0,
      averageMs: null,
      servedCount: 0,
      refusedCount: 0,
    })
  })
})
