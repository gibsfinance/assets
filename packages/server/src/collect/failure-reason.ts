/**
 * @module collect/failure-reason
 * Names why a provider failed, in a word or two that is safe to publish.
 *
 * `GET /stats/collection` is public, and an error message can carry an RPC address with a key in its
 * path. So only the fixed words below, or an HTTP status number, ever leave this module.
 */
import { BaseError } from 'viem'

/** Why a provider failed. `http 404` carries the status the source answered. */
export type FailureReason = 'rpc' | 'database' | 'timeout' | 'network' | 'invalid response' | 'other' | `http ${number}`

type ErrorLink = { name: string; message: string; code: string }

/** How many causes are followed, so an error that names itself as its cause cannot loop forever. */
const MAX_CAUSES = 8

const causesOf = (error: unknown): unknown[] => {
  const causes: unknown[] = []
  for (let current = error; current && causes.length < MAX_CAUSES; current = (current as { cause?: unknown }).cause) {
    causes.push(current)
  }
  return causes
}

const toLink = (cause: unknown): ErrorLink => {
  const { name, message, code } = cause as Record<string, unknown>
  return { name: String(name), message: String(message ?? cause), code: String(code) }
}

/** A Postgres error code: five characters with at least one digit, which `EPIPE` and `EPERM` do not have. */
const SQLSTATE = /^(?=.*\d)[0-9A-Z]{5}$/
const NETWORK_CODES = /^(ECONN\w+|ENOTFOUND|EAI_AGAIN|EPIPE|EHOSTUNREACH|ENETUNREACH|UND_ERR_SOCKET)$/
/** The forms the collectors use to report a refused request. */
const HTTP_STATUS = /\b(?:answered|HTTP|list:) ([45]\d{2})\b/

/**
 * Classifies an error by its type, code and message, looking through its causes.
 *
 * @param error What the collector threw.
 * @returns One of the fixed reasons. Never any text taken from the error, except an HTTP status number.
 */
export const failureReasonOf = (error: unknown): FailureReason => {
  const causes = causesOf(error)
  // Every viem error is a failed chain read, whatever transport problem sits under it.
  if (causes.some((cause) => cause instanceof BaseError)) return 'rpc'
  const links = causes.map(toLink)
  // Ahead of the message checks, because a failed query's message quotes the query and its values.
  if (links.some((link) => SQLSTATE.test(link.code))) return 'database'
  const status = links.map((link) => HTTP_STATUS.exec(link.message)?.[1]).find(Boolean)
  if (status) return `http ${Number(status)}`
  if (links.some((link) => link.name === 'TimeoutError' || /TIMEOUT|TIMEDOUT/.test(link.code))) return 'timeout'
  if (links.some((link) => NETWORK_CODES.test(link.code))) return 'network'
  if (links.some((link) => link.name === 'SyntaxError' || /^(invalid|unexpected) /i.test(link.message))) {
    return 'invalid response'
  }
  return 'other'
}
