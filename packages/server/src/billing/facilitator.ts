/**
 * @module billing/facilitator
 * The HTTP client for the x402 facilitator, which verifies and settles top-up payments. When a bearer value is
 * set, every call to `/supported`, `/verify` and `/settle` carries it in an `Authorization` header. The value is
 * a secret: it is never logged, and it is read from the environment only.
 */
import { HTTPFacilitatorClient, type FacilitatorClient } from '@x402/core/server'

/** The `Authorization` header for one bearer value. A fresh object each call, so no caller can change another's. */
const bearerHeaders = (bearerValue: string): Record<string, string> => ({
  Authorization: `Bearer ${bearerValue}`,
})

/**
 * Builds the facilitator client. With a bearer value, the client's own `createAuthHeaders` option sends it on
 * the three calls that take it. Without one, the client sends no authorisation at all.
 *
 * @param input.url - The facilitator's base address, such as `https://facilitator.valve.city`.
 * @param input.bearerKey - The bearer value, or null to send none.
 * @returns A facilitator client for the payment server.
 */
export const createHttpFacilitator = (input: { url: string; bearerKey: string | null }): FacilitatorClient => {
  if (input.bearerKey === null) return new HTTPFacilitatorClient({ url: input.url }) as FacilitatorClient
  const bearerKey = input.bearerKey
  return new HTTPFacilitatorClient({
    url: input.url,
    createAuthHeaders: async () => ({
      verify: bearerHeaders(bearerKey),
      settle: bearerHeaders(bearerKey),
      supported: bearerHeaders(bearerKey),
    }),
  }) as FacilitatorClient
}
