/**
 * A JSON-RPC stand-in for the chain the pin reads: `supportsInterface` (ERC-721 only), `name()`, and a revert for
 * everything else. Nothing here touches a network.
 */
import { Buffer } from 'node:buffer'
import http from 'node:http'

/** ABI-encodes a string return value: offset, length, then the padded UTF-8 bytes. */
export const encodeString = (text) => {
  const bytes = Buffer.from(text, 'utf8')
  const padded = bytes.toString('hex').padEnd(Math.ceil(bytes.length / 32) * 64, '0')
  return `0x${(32).toString(16).padStart(64, '0')}${bytes.length.toString(16).padStart(64, '0')}${padded}`
}

const encodeBool = (value) => `0x${(value ? 1 : 0).toString(16).padStart(64, '0')}`

/**
 * Answers one `eth_call`. Returns undefined for a call the stub does not know, which reverts.
 *
 * @param {string} data The call data: a four-byte selector, then the arguments.
 * @returns {string | undefined} The return data, or undefined to revert.
 */
export const answerCall = (data) => {
  const selector = data.slice(0, 10)
  // A real ERC-721 answers true for ERC-165 itself as well as for ERC-721; the standard check asks for ERC-165 first.
  if (selector === '0x01ffc9a7') return encodeBool(['01ffc9a7', '80ac58cd'].includes(data.slice(10, 18)))
  if (selector === '0x06fdde03') return encodeString('Test Collection')
  return undefined
}

const answer = (request) => {
  if (request.method === 'eth_call') {
    const data = request.params[0].data ?? request.params[0].input
    const result = answerCall(data)
    return result === undefined
      ? { jsonrpc: '2.0', id: request.id, error: { code: 3, message: 'execution reverted', data: '0x' } }
      : { jsonrpc: '2.0', id: request.id, result }
  }
  if (request.method === 'eth_chainId') return { jsonrpc: '2.0', id: request.id, result: '0x14a34' }
  if (request.method === 'net_version') return { jsonrpc: '2.0', id: request.id, result: '84532' }
  return { jsonrpc: '2.0', id: request.id, error: { code: -32601, message: `stub does not answer ${request.method}` } }
}

/**
 * Starts the stub on a local port.
 *
 * @param {number} port The port to listen on.
 * @returns {Promise<import('node:http').Server>} The listening server.
 */
export const startRpcStub = (port) =>
  new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      let body = ''
      req.on('data', (chunk) => (body += chunk))
      req.on('end', () => {
        const parsed = JSON.parse(body)
        const reply = Array.isArray(parsed) ? parsed.map(answer) : answer(parsed)
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify(reply))
      })
    })
    server.listen(port, '127.0.0.1', () => resolve(server))
  })
