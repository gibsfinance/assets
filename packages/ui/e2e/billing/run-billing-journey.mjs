#!/usr/bin/env node
/**
 * Starts the whole billing stack on this machine and runs the billing journey against it: a throwaway Postgres 16
 * container, migrations, the server on plain Node, a fake x402 facilitator, a chain stub, and the interface dev server
 * (started by Playwright). Everything stops when the run ends. Nothing reaches a real chain or moves money.
 */
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { startFakeFacilitator } from './fake-facilitator.mjs'
import { startRpcStub } from './rpc-stub.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const uiRoot = path.resolve(here, '../..')
const serverRoot = path.resolve(uiRoot, '../server')
const PG_CONTAINER = 'gib-e2e-pg'
// BILLING_PG_PORT and BILLING_RPC_PORT move the two ports when a machine already uses them (CI does not need to).
const PG_PORT = Number(process.env.BILLING_PG_PORT) || 54335
const SERVER_PORT = Number(process.env.BILLING_SERVER_PORT) || 3456
const FACILITATOR_PORT = 4402
const RPC_PORT = Number(process.env.BILLING_RPC_PORT) || 8545
const UI_PORT = 5299

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** Waits until a URL answers with any status, or throws after the timeout. */
const waitForHttp = async (url, timeoutMs) => {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      await fetch(url)
      return
    } catch {
      await sleep(500)
    }
  }
  throw new Error(`nothing answered at ${url}`)
}

const waitForPostgres = async () => {
  const deadline = Date.now() + 60_000
  while (Date.now() < deadline) {
    const ready = spawnSync('docker', ['exec', PG_CONTAINER, 'pg_isready', '-U', 'postgres'], { stdio: 'ignore' })
    if (ready.status === 0) return
    await sleep(500)
  }
  throw new Error('Postgres did not start')
}

const main = async () => {
  const env = { ...process.env, PORT: String(SERVER_PORT) }
  delete env.PUBLIC_BASE_URL
  delete env.BASE_URL
  const payTo = privateKeyToAccount(generatePrivateKey()).address
  Object.assign(env, {
    // 127.0.0.1, not localhost: the pg driver takes the first address, and a Docker port map on a Linux runner
    // without IPv6 listens on IPv4 only.
    DATABASE_URL: `postgres://postgres:test@127.0.0.1:${PG_PORT}/postgres`,
    ROOT_URI: `http://localhost:${UI_PORT}`,
    BILLING_PAY_TO: payTo,
    BILLING_NETWORK: 'base-sepolia',
    BILLING_FACILITATOR_URL: `http://localhost:${FACILITATOR_PORT}`,
    RPC_1: `http://localhost:${RPC_PORT}`,
    RPC_84532: `http://localhost:${RPC_PORT}`,
    E2E_PORT: String(UI_PORT),
  })

  spawnSync('docker', ['rm', '-f', PG_CONTAINER], { stdio: 'ignore' })
  execFileSync(
    'docker',
    [
      'run',
      '-d',
      '--rm',
      '--name',
      PG_CONTAINER,
      '-e',
      'POSTGRES_PASSWORD=test',
      '-p',
      `127.0.0.1:${PG_PORT}:5432`,
      'postgres:16',
    ],
    { stdio: 'ignore' },
  )
  const servers = []
  let server
  try {
    await waitForPostgres()
    execFileSync('yarn', ['workspace', 'server', 'run', 'db:migrate-latest'], { cwd: uiRoot, env, stdio: 'inherit' })
    servers.push(await startRpcStub(RPC_PORT), await startFakeFacilitator(FACILITATOR_PORT))
    server = spawn('node', ['--import', './src/bin/register-hooks.ts', './src/bin/server.ts'], {
      cwd: serverRoot,
      env,
      stdio: 'inherit',
    })
    await waitForHttp(`http://localhost:${SERVER_PORT}/billing/status`, 180_000)
    const playwright = ['playwright', 'test', '-c', 'playwright.billing.config.ts']
    // A run that finds no test must fail, not pass as an empty run.
    const listing = spawnSync('yarn', [...playwright, '--list'], { cwd: uiRoot, env, encoding: 'utf8' })
    const testCount = (listing.stdout ?? '')
      .split('\n')
      .filter((line) => line.includes('billing-journey.spec.ts')).length
    if (listing.status !== 0 || testCount === 0) throw new Error('no billing journey test was found')
    // Awaited, not spawnSync: the chain stub and the facilitator run in this process and must answer during the run.
    process.exitCode = await new Promise((resolve) => {
      spawn('yarn', playwright, { cwd: uiRoot, env, stdio: 'inherit' }).on('exit', (code) => resolve(code ?? 1))
    })
  } finally {
    server?.kill('SIGTERM')
    for (const running of servers) running.close()
    spawnSync('docker', ['stop', PG_CONTAINER], { stdio: 'ignore' })
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
})
