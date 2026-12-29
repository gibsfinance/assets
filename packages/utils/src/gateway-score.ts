/**
 * @module gateway-score
 * Decides which IPFS gateway to ask first, and when to stop asking one that keeps refusing.
 *
 * A gateway counts a refusal only when it answers 429, 502 or 503, or when a connection fails.
 * A 404 or any other answer is about the file, not the gateway, so it changes nothing. After
 * `GATEWAY_REFUSALS_BEFORE_PAUSE` refusals in a row a gateway moves to the end of the order for `GATEWAY_FIRST_PAUSE_MS`. The pause
 * doubles each time the gateway still refuses after a pause, up to `GATEWAY_LONGEST_PAUSE_MS`. A gateway whose
 * pause has ended gets one trial request: a served answer resets it, and a refusal doubles the pause again.
 *
 * Every function here is pure: the state, the outcome and the clock go in, and a new state or an order comes
 * out. `createGatewayScoreStore` is the one thin shell that holds the state for a process.
 */
import _ from 'lodash'

/** Refusals in a row before a gateway is paused. Three, so one bad moment does not drop a gateway. */
export const GATEWAY_REFUSALS_BEFORE_PAUSE = 3

/** The first pause, in milliseconds: 15 minutes. */
export const GATEWAY_FIRST_PAUSE_MS = 15 * 60 * 1000

/** The longest pause, in milliseconds: 48 hours. */
export const GATEWAY_LONGEST_PAUSE_MS = 48 * 60 * 60 * 1000

/** How much each new sample moves a smoothed value. A fifth gives recent answers most of the weight within about ten. */
const SMOOTHING = 0.2

/**
 * How long a refusal's effect on reliability takes to halve, in milliseconds: one hour. Without it a gateway that
 * was demoted for refusing would never be tried again while another gateway answers, so it could never recover.
 */
const RELIABILITY_HALF_LIFE_MS = 60 * 60 * 1000

/** The response time assumed for a gateway that has not answered yet, so untried gateways keep their configured order. */
const EXPECTED_MS_BEFORE_ANY_ANSWER = 1000

/** The lowest reliability used in a score, so one gateway's score cannot divide by zero. */
const RELIABILITY_FLOOR = 0.05

/** What is known about one gateway. `pausedUntilMs` and `pauseMs` are 0 when the gateway is not paused. */
export type GatewayStats = {
  /** Refusals since the last served answer. */
  refusalsInRow: number
  /** The current pause in milliseconds, or 0. It doubles while the gateway keeps refusing. */
  pauseMs: number
  /** The epoch time in milliseconds when the pause ends, or 0 when there is no pause. */
  pausedUntilMs: number
  /** Smoothed share of counted attempts that were served, from 0 to 1. Starts at 1. Recovers toward 1 with time. */
  reliability: number
  /** The epoch time in milliseconds of the last counted outcome, or 0 when there is none. */
  updatedAtMs: number
  /** Smoothed response time in milliseconds of served answers, or null before the first one. */
  averageMs: number | null
  /** Served answers so far. */
  servedCount: number
  /** Refusals so far. */
  refusedCount: number
}

/** The state of every gateway, keyed by origin (for example `https://ipfs.filebase.io`). */
export type GatewayScores = Readonly<Record<string, GatewayStats>>

/** What one attempt told us about its gateway. `neutral` says nothing about the gateway. */
export type GatewayOutcome = { kind: 'served'; elapsedMs: number } | { kind: 'refused' } | { kind: 'neutral' }

/** One place a request could go: its origin, and whether it is a retired public gateway, which is tried last. */
export type GatewayCandidate = { origin: string; retired: boolean }

/** A gateway with no history: never refused, never answered, so it keeps its configured place. */
export const freshGatewayStats = (): GatewayStats => ({
  refusalsInRow: 0,
  pauseMs: 0,
  pausedUntilMs: 0,
  reliability: 1,
  updatedAtMs: 0,
  averageMs: null,
  servedCount: 0,
  refusedCount: 0,
})

const statsOf = (scores: GatewayScores, origin: string): GatewayStats => scores[origin] ?? freshGatewayStats()

const smooth = (current: number, sample: number) => current + SMOOTHING * (sample - current)

/**
 * Says whether a gateway is inside a pause at the given time.
 *
 * @param scores The state of every gateway.
 * @param origin The gateway's origin.
 * @param nowMs The current epoch time in milliseconds.
 * @returns True while the pause has not ended.
 */
export const isGatewayPaused = (scores: GatewayScores, origin: string, nowMs: number): boolean =>
  statsOf(scores, origin).pausedUntilMs > nowMs

/**
 * Says what an answer tells us about its gateway. Only a served answer, or a refusal the gateway caused, counts.
 *
 * @param response The answer's status, and whether it is a success.
 * @param elapsedMs How long the answer took, in milliseconds.
 * @returns The outcome to record.
 */
export const outcomeOfResponse = (response: { ok: boolean; status: number }, elapsedMs: number): GatewayOutcome => {
  if (response.ok) return { kind: 'served', elapsedMs }
  if (isRefusingStatus(response.status)) return { kind: 'refused' }
  return { kind: 'neutral' }
}

// Only answers about the gateway itself. A gateway answers 403, 500 or 504 for one file it cannot or will not
// serve, so counting those would let a few dead files pause a working gateway for everyone.
const isRefusingStatus = (status: number) => status === 429 || status === 502 || status === 503

/**
 * Says what a failed attempt tells us. A connection failure or a timeout is the gateway's, but a request the caller
 * abandoned is not.
 *
 * @param options.signal The caller's signal. When it has aborted, the failure says nothing about the gateway.
 * @returns The outcome to record.
 */
export const outcomeOfFailure = (options: { signal?: AbortSignal }): GatewayOutcome =>
  options.signal?.aborted ? { kind: 'neutral' } : { kind: 'refused' }

const recordServed = (stats: GatewayStats, elapsedMs: number, nowMs: number): GatewayStats => ({
  ...stats,
  refusalsInRow: 0,
  pauseMs: 0,
  pausedUntilMs: 0,
  reliability: smooth(reliabilityAt(stats, nowMs), 1),
  updatedAtMs: nowMs,
  averageMs: stats.averageMs === null ? elapsedMs : smooth(stats.averageMs, elapsedMs),
  servedCount: stats.servedCount + 1,
})

const recordRefused = (stats: GatewayStats, nowMs: number): GatewayStats => {
  const refusalsInRow = stats.refusalsInRow + 1
  const counted = {
    ...stats,
    refusalsInRow,
    reliability: smooth(reliabilityAt(stats, nowMs), 0),
    updatedAtMs: nowMs,
    refusedCount: stats.refusedCount + 1,
  }
  // An answer to a request sent before the pause began. The pause already applies.
  if (stats.pausedUntilMs > nowMs) return counted
  if (refusalsInRow < GATEWAY_REFUSALS_BEFORE_PAUSE) return counted
  const pauseMs = stats.pauseMs === 0 ? GATEWAY_FIRST_PAUSE_MS : Math.min(stats.pauseMs * 2, GATEWAY_LONGEST_PAUSE_MS)
  return { ...counted, pauseMs, pausedUntilMs: nowMs + pauseMs }
}

/**
 * Adds one attempt's outcome to the state of its gateway.
 *
 * @param scores The state before the attempt.
 * @param origin The gateway the attempt went to.
 * @param outcome What the attempt told us.
 * @param nowMs The epoch time in milliseconds when the outcome was seen.
 * @returns The new state. A neutral outcome returns the same object.
 */
export const recordGatewayOutcome = (
  scores: GatewayScores,
  origin: string,
  outcome: GatewayOutcome,
  nowMs: number,
): GatewayScores => {
  if (outcome.kind === 'neutral') return scores
  const stats = statsOf(scores, origin)
  const next = outcome.kind === 'served' ? recordServed(stats, outcome.elapsedMs, nowMs) : recordRefused(stats, nowMs)
  return { ...scores, [origin]: next }
}

/** Reliability as it stands at `nowMs`: the gap to 1 halves every `RELIABILITY_HALF_LIFE_MS`. */
const reliabilityAt = (stats: GatewayStats, nowMs: number): number => {
  const ageMs = Math.max(0, nowMs - stats.updatedAtMs)
  return 1 - (1 - stats.reliability) * 0.5 ** (ageMs / RELIABILITY_HALF_LIFE_MS)
}

/**
 * The score of a gateway: its response time divided by its reliability at `nowMs`. Lower is better.
 */
const scoreOf = (scores: GatewayScores, origin: string, nowMs: number): number => {
  const stats = statsOf(scores, origin)
  const averageMs = stats.averageMs ?? EXPECTED_MS_BEFORE_ANY_ANSWER
  return averageMs / Math.max(reliabilityAt(stats, nowMs), RELIABILITY_FLOOR)
}

/**
 * Orders the places a request could go, most promising first.
 *
 * Gateways in a pause are skipped. A gateway whose pause has just ended goes first in its group, so it gets its
 * trial request. The configured gateways come before the retired ones, and each group is sorted by score. When every
 * place is paused, only the one whose pause ends first is returned, so the request still goes somewhere.
 *
 * @param scores The state of every gateway.
 * @param candidates The places, in configured order.
 * @param nowMs The current epoch time in milliseconds.
 * @returns The candidates to try, in order. Empty only when there were no candidates.
 */
export const orderGatewayCandidates = <T extends GatewayCandidate>(
  scores: GatewayScores,
  candidates: readonly T[],
  nowMs: number,
): T[] => {
  const available = candidates.filter((candidate) => !isGatewayPaused(scores, candidate.origin, nowMs))
  // A paused gateway is tried last, never dropped: it may be the only one that holds the file.
  const paused = _.sortBy(
    candidates.filter((candidate) => isGatewayPaused(scores, candidate.origin, nowMs)),
    (candidate) => statsOf(scores, candidate.origin).pausedUntilMs,
  )
  const byTrialThenScore = (a: T, b: T) => {
    const aIsTrial = isTrial(scores, a.origin, nowMs)
    const bIsTrial = isTrial(scores, b.origin, nowMs)
    if (aIsTrial !== bIsTrial) return aIsTrial ? -1 : 1
    return scoreOf(scores, a.origin, nowMs) - scoreOf(scores, b.origin, nowMs)
  }
  const configured = available.filter((candidate) => !candidate.retired).sort(byTrialThenScore)
  const retired = available.filter((candidate) => candidate.retired).sort(byTrialThenScore)
  return [...configured, ...retired, ...paused]
}

/** A gateway whose pause has ended and that has not been served since. */
const isTrial = (scores: GatewayScores, origin: string, nowMs: number): boolean => {
  const { pausedUntilMs } = statsOf(scores, origin)
  return pausedUntilMs > 0 && pausedUntilMs <= nowMs
}

/** Every place is paused: return the one whose pause ends first, or nothing when there are no places. */

/** The shell around the pure functions: holds the state for one process and reads the clock. */
export type GatewayScoreStore = {
  /** The current epoch time in milliseconds. */
  now: () => number
  /** The state of every gateway, for saving. */
  snapshot: () => GatewayScores
  /** Replaces the state, for example with the rows loaded at the start of a pass. */
  replace: (scores: GatewayScores) => void
  /** Records one attempt's outcome at the current time. */
  record: (origin: string, outcome: GatewayOutcome) => void
  /** Orders candidates at the current time. */
  order: <T extends GatewayCandidate>(candidates: readonly T[]) => T[]
}

/**
 * Creates a store. The clock is injectable, so a test can step time without waiting.
 *
 * @param options.initial The state to start from. Empty by default.
 * @param options.now The clock. `Date.now` by default.
 */
export const createGatewayScoreStore = (
  options: { initial?: GatewayScores; now?: () => number } = {},
): GatewayScoreStore => {
  const now = options.now ?? Date.now
  let scores: GatewayScores = options.initial ?? {}
  return {
    now,
    snapshot: () => scores,
    replace: (next) => {
      scores = next
    },
    record: (origin, outcome) => {
      scores = recordGatewayOutcome(scores, origin, outcome, now())
    },
    order: (candidates) => orderGatewayCandidates(scores, candidates, now()),
  }
}
