#!/usr/bin/env node
// Test-mode billing stack for the owner to click through over Tailscale. Runs until stopped (Ctrl-C or SIGTERM).
// Real wallet sign-in and real chain reads; payments go to a fake facilitator, so no money moves.
// The interface is served at https://<this machine>.ts.net through `tailscale serve`.
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import process from 'node:process'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'

const REPO = `${process.env.HOME}/Documents/gibs-finance/assets`
const uiRoot = `${REPO}/packages/ui`
const serverRoot = `${REPO}/packages/server`
import { startFakeFacilitator } from './fake-facilitator.mjs'

const HOST = process.argv[2] // for example theseus.tail3561c4.ts.net
if (!HOST) throw new Error('usage: billing-demo.mjs <tailscale host name>')
const PG = 'gib-demo-pg'
const PG_PORT = 54340
const SERVER_PORT = 3456 // the interface's dev proxy points here
const FACILITATOR_PORT = 4403
const UI_PORT = 5300
// A fresh password each run, and the port published on loopback only: the stack runs for hours on a shared network.
const PG_PASSWORD = randomBytes(16).toString('hex')

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const waitFor = async (check, what, ms) => {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    if (await check().catch(() => false)) return
    await sleep(500)
  }
  throw new Error(`${what} did not start`)
}

const env = { ...process.env, PORT: String(SERVER_PORT) }
delete env.PUBLIC_BASE_URL
delete env.BASE_URL
Object.assign(env, {
  DATABASE_URL: `postgres://postgres:${PG_PASSWORD}@127.0.0.1:${PG_PORT}/postgres`,
  ROOT_URI: `https://${HOST}`,
  BILLING_PAY_TO: privateKeyToAccount(generatePrivateKey()).address,
  BILLING_NETWORK: 'base-sepolia',
  BILLING_FACILITATOR_URL: `http://localhost:${FACILITATOR_PORT}`,
  RPC_1: 'https://ethereum-rpc.publicnode.com',
  RPC_84532: 'https://sepolia.base.org',
  // Token logos and item pictures from production; the local database holds none.
  IMAGE_PROXY_TARGET: 'https://gib.show',
  DEMO_ALLOWED_HOST: HOST,
})

const children = []
let facilitator
const stop = () => {
  for (const child of children) child.kill('SIGTERM')
  facilitator?.close()
  spawnSync('tailscale', ['serve', '--https=443', 'off'], { stdio: 'ignore' })
  spawnSync('docker', ['stop', PG], { stdio: 'ignore' })
  process.exit(0)
}
process.on('SIGINT', stop)
process.on('SIGTERM', stop)

spawnSync('docker', ['rm', '-f', PG], { stdio: 'ignore' })
execFileSync(
  'docker',
  [
    'run',
    '-d',
    '--rm',
    '--name',
    PG,
    '-e',
    `POSTGRES_PASSWORD=${PG_PASSWORD}`,
    '-p',
    `127.0.0.1:${PG_PORT}:5432`,
    'postgres:16',
  ],
  {
    stdio: 'ignore',
  },
)
await waitFor(
  async () => spawnSync('docker', ['exec', PG, 'pg_isready', '-U', 'postgres']).status === 0,
  'Postgres',
  60_000,
)
execFileSync('yarn', ['workspace', 'server', 'run', 'db:migrate-latest'], { cwd: uiRoot, env, stdio: 'ignore' })
facilitator = await startFakeFacilitator(FACILITATOR_PORT)
children.push(
  spawn('node', ['--import', './src/bin/register-hooks.ts', './src/bin/server.ts'], {
    cwd: serverRoot,
    env,
    stdio: 'ignore',
  }),
)
await waitFor(async () => (await fetch(`http://localhost:${SERVER_PORT}/billing/status`)).ok, 'server', 180_000)
// A production build: a few files, where the dev server sends a hundred-plus that crawl over a tailnet.
execFileSync('npx', ['vite', 'build'], { cwd: uiRoot, env: { ...env, VITE_SERVICE_WORKER: 'off' }, stdio: 'ignore' })
children.push(
  spawn('npx', ['vite', 'preview', '--host', '127.0.0.1', '--port', String(UI_PORT), '--strictPort'], {
    cwd: uiRoot,
    env,
    stdio: 'ignore',
  }),
)
await waitFor(async () => (await fetch(`http://127.0.0.1:${UI_PORT}/`)).ok, 'interface', 60_000)
execFileSync('tailscale', ['serve', '--bg', '--https=443', String(UI_PORT)], { stdio: 'ignore' })
console.log(`ready: https://${HOST}/#/account`)
setInterval(() => {}, 1 << 30)
