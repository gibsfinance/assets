/**
 * A stand-in for the x402 facilitator: it accepts every payment and invents the transaction hash. No chain, no money.
 * The payer is the address that signed the payment, so the server still checks the real signature on its side.
 */
import http from 'node:http'

/** A made-up settlement hash. It names no transaction on any chain. */
export const FAKE_TRANSACTION_HASH = `0x${'e2'.repeat(32)}`

const readJson = (req) =>
  new Promise((resolve) => {
    let body = ''
    req.on('data', (chunk) => (body += chunk))
    req.on('end', () => resolve(body ? JSON.parse(body) : {}))
  })

/**
 * Starts the facilitator on a local port.
 *
 * @param {number} port The port to listen on.
 * @returns {Promise<import('node:http').Server>} The listening server.
 */
export const startFakeFacilitator = (port) =>
  new Promise((resolve) => {
    const server = http.createServer(async (req, res) => {
      const body = await readJson(req)
      const send = (status, value) => {
        res.writeHead(status, { 'content-type': 'application/json' })
        res.end(JSON.stringify(value))
      }
      const payer = body?.paymentPayload?.payload?.authorization?.from
      if (req.method === 'GET' && req.url === '/supported')
        return send(200, {
          kinds: [{ x402Version: 2, scheme: 'exact', network: 'eip155:84532' }],
          extensions: [],
          signers: {},
        })
      if (req.method === 'POST' && req.url === '/verify') return send(200, { isValid: true, payer })
      if (req.method === 'POST' && req.url === '/settle')
        return send(200, { success: true, payer, transaction: FAKE_TRANSACTION_HASH, network: 'eip155:84532' })
      return send(404, { error: 'not a facilitator route' })
    })
    server.listen(port, '127.0.0.1', () => resolve(server))
  })
