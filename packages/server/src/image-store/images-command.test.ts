import { mkdtempSync, readFileSync } from 'node:fs'
import * as fileSystem from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { VerifySummary } from './backfill'
import { hashBytes } from './hash'
import { createLocalBlobStore } from './local'
import { runImagesCommand, type ImagesOperations } from './images-command'

vi.mock('./backfill', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./backfill')>()),
  exportImages: vi.fn(async () => ({ examined: 0, exported: 0, empty: 0, skipped: 0, bytes: 0 })),
  verifyImages: vi.fn(async () => ({ ok: true })),
  importImages: vi.fn(async () => ({ examined: 0, restored: 0, missingFiles: 0, skipped: 0 })),
}))
vi.mock('./resanitize', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./resanitize')>()),
  resanitizeImages: vi.fn(async () => ({ ok: true, dryRun: true })),
}))
vi.mock('./clear-database-copies', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./clear-database-copies')>()),
  clearDatabaseCopies: vi.fn(async () => ({ ok: true, dryRun: true })),
}))
vi.mock('./garbage-collection', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./garbage-collection')>()),
  collectGarbage: vi.fn(async () => ({ dryRun: true })),
}))

const okVerify = { ok: true } as unknown as VerifySummary
const okCopy = {
  scanned: 2,
  copied: 2,
  skippedExisting: 0,
  corrupt: 0,
  missing: 0,
  failed: 0,
  bytesCopied: 9,
  errors: [],
  ok: true,
}

const okClear = {
  dryRun: true,
  examined: 2,
  cleared: 0,
  bytesCleared: 0,
  wouldClear: 2,
  bytesWouldClear: 9,
  skipped: 0,
  missingFiles: 0,
  wrongFiles: 0,
  notExported: 0,
  examples: { missingFiles: [] as string[], wrongFiles: [] as string[] },
  ok: true,
}

const okResanitize = {
  dryRun: true,
  examined: 3,
  unchanged: 1,
  changed: 2,
  rewritten: 0,
  variantsDeleted: 0,
  skipped: 0,
  rejected: 0,
  missingFiles: 0,
  legacyExtensionRows: 0,
  rewrittenHashes: [] as string[],
  rejectedExamples: [],
  ok: true,
}

const setup = () => {
  const printed: string[] = []
  const errors: string[] = []
  const operations: ImagesOperations = {
    exportImages: vi.fn(async () => ({ examined: 3, exported: 2, empty: 1, skipped: 0, bytes: 10 })),
    verifyImages: vi.fn(async () => okVerify),
    importImages: vi.fn(async () => ({ examined: 4, restored: 4, missingFiles: 0, skipped: 0 })),
    collectGarbage: vi.fn(async () => ({
      dryRun: true,
      scanned: 0,
      referenced: 0,
      tooRecent: 0,
      unreferenced: 0,
      deleted: 0,
      unreferencedBytes: 0,
    })),
    copyImages: vi.fn(async () => okCopy),
    resanitizeImages: vi.fn(async () => okResanitize),
    clearDatabaseCopies: vi.fn(async () => okClear),
  }
  const output = { print: (text: string) => printed.push(text), printError: (text: string) => errors.push(text) }
  return { operations, output, printed, errors }
}

describe('runImagesCommand', () => {
  it('runs export with its defaults and prints the summary as JSON', async () => {
    const { operations, output, printed } = setup()

    const exitCode = await runImagesCommand(['export'], { operations, output })

    expect(exitCode).toBe(0)
    expect(operations.exportImages).toHaveBeenCalledWith({ batchSize: 50, sleepMs: 0 })
    expect(JSON.parse(printed[0])).toEqual({ examined: 3, exported: 2, empty: 1, skipped: 0, bytes: 10 })
  })

  it('passes the batch size and the pause through to export and to import', async () => {
    const { operations, output } = setup()

    await runImagesCommand(['export', '--batch-size', '10', '--sleep-ms', '200'], { operations, output })
    await runImagesCommand(['import', '--batch-size', '5', '--sleep-ms', '30'], { operations, output })

    expect(operations.exportImages).toHaveBeenCalledWith({ batchSize: 10, sleepMs: 200 })
    expect(operations.importImages).toHaveBeenCalledWith({ batchSize: 5, sleepMs: 30 })
  })

  it('runs import and prints its summary', async () => {
    const { operations, output, printed } = setup()

    expect(await runImagesCommand(['import'], { operations, output })).toBe(0)
    expect(JSON.parse(printed[0])).toMatchObject({ restored: 4 })
  })

  it('exits 0 when verify is ok and 1 when it is not, printing the summary either way', async () => {
    const good = setup()
    expect(await runImagesCommand(['verify'], good)).toBe(0)
    expect(good.operations.verifyImages).toHaveBeenCalledWith({ rehash: false })

    const bad = setup()
    bad.operations.verifyImages = vi.fn(
      async () => ({ ok: false, missingFiles: ['a'.repeat(64)] }) as unknown as VerifySummary,
    )
    expect(await runImagesCommand(['verify', '--rehash'], bad)).toBe(1)
    expect(bad.operations.verifyImages).toHaveBeenCalledWith({ rehash: true })
    expect(JSON.parse(bad.printed[0])).toMatchObject({ ok: false })
  })

  it('makes gc a dry run with a seven-day grace period unless told otherwise', async () => {
    const { operations, output } = setup()

    await runImagesCommand(['gc'], { operations, output })

    expect(operations.collectGarbage).toHaveBeenCalledWith({ dryRun: true, gracePeriodMs: 7 * 24 * 60 * 60 * 1000 })
  })

  it('accepts --dry-run, deletes only with --no-dry-run, and takes the grace period in days', async () => {
    const { operations, output } = setup()

    await runImagesCommand(['gc', '--dry-run'], { operations, output })
    await runImagesCommand(['gc', '--no-dry-run', '--grace-days', '2'], { operations, output })

    expect(operations.collectGarbage).toHaveBeenNthCalledWith(1, { dryRun: true, gracePeriodMs: 7 * 86_400_000 })
    expect(operations.collectGarbage).toHaveBeenNthCalledWith(2, { dryRun: false, gracePeriodMs: 2 * 86_400_000 })
  })

  it.each([[[]], [['nonsense']], [['export', '--no-such-option']]])(
    'prints the problem and exits 1 for arguments %j, running nothing',
    async (args) => {
      const { operations, output, errors } = setup()

      expect(await runImagesCommand(args, { operations, output })).toBe(1)

      expect(errors.length).toBeGreaterThan(0)
      expect(operations.exportImages).not.toHaveBeenCalled()
      expect(operations.collectGarbage).not.toHaveBeenCalled()
    },
  )

  it('prints the message and exits 1 when an operation throws', async () => {
    const { operations, output, errors } = setup()
    operations.exportImages = vi.fn(async () => {
      throw new Error('connection refused')
    })

    expect(await runImagesCommand(['export'], { operations, output })).toBe(1)
    expect(errors).toContain('connection refused')
  })

  it('prints a thrown value that is not an error as text', async () => {
    const { operations, output, errors } = setup()
    operations.exportImages = vi.fn(async () => {
      throw 'plain text'
    })

    expect(await runImagesCommand(['export'], { operations, output })).toBe(1)
    expect(errors).toContain('plain text')
  })

  it('passes both store specs and the concurrency to copy, and prints its summary', async () => {
    const { operations, output, printed } = setup()

    const exitCode = await runImagesCommand(
      ['copy', '--from', 'local', '--to', '{"type":"s3"}', '--concurrency', '8'],
      {
        operations,
        output,
      },
    )

    expect(exitCode).toBe(0)
    expect(operations.copyImages).toHaveBeenCalledWith({ from: 'local', to: '{"type":"s3"}', concurrency: 8 })
    expect(JSON.parse(printed[0])).toMatchObject({ copied: 2 })
  })

  it('defaults copy to four at once, and exits 1 when it reports a problem', async () => {
    const { operations, output } = setup()
    operations.copyImages = vi.fn(async () => ({ ...okCopy, corrupt: 1, ok: false }))

    expect(await runImagesCommand(['copy', '--from', 'a', '--to', 'b'], { operations, output })).toBe(1)
    expect(operations.copyImages).toHaveBeenCalledWith({ from: 'a', to: 'b', concurrency: 4 })
  })

  it('makes resanitize a dry run unless told otherwise, and prints the summary', async () => {
    const { operations, output, printed } = setup()

    expect(await runImagesCommand(['resanitize'], { operations, output })).toBe(0)

    expect(operations.resanitizeImages).toHaveBeenCalledWith({ dryRun: true, batchSize: 50, sleepMs: 0 })
    expect(JSON.parse(printed[0])).toMatchObject({ examined: 3, changed: 2 })
  })

  it('rewrites with resanitize only for --no-dry-run, passing the batch options, and exits 1 when it is not ok', async () => {
    const { operations, output } = setup()
    operations.resanitizeImages = vi.fn(async () => ({ ...okResanitize, dryRun: false, rejected: 1, ok: false }))

    const exitCode = await runImagesCommand(['resanitize', '--no-dry-run', '--batch-size', '5', '--sleep-ms', '20'], {
      operations,
      output,
    })

    expect(exitCode).toBe(1)
    expect(operations.resanitizeImages).toHaveBeenCalledWith({ dryRun: false, batchSize: 5, sleepMs: 20 })
  })

  it('writes the hash of each rewritten row to --changed-list as it is rewritten', async () => {
    const { operations, output } = setup()
    operations.resanitizeImages = vi.fn(async (options) => {
      options.onRewritten?.('hash-one')
      options.onRewritten?.('hash-two')
      return { ...okResanitize, dryRun: false, rewritten: 2, rewrittenHashes: ['hash-one', 'hash-two'] }
    })
    const lines: [string, string][] = []

    await runImagesCommand(['resanitize', '--no-dry-run', '--changed-list', '/tmp/changed.txt'], {
      operations,
      output,
      appendLine: (path, line) => lines.push([path, line]),
    })

    expect(lines).toEqual([
      ['/tmp/changed.txt', 'hash-one'],
      ['/tmp/changed.txt', 'hash-two'],
    ])
  })

  it('appends a line to a real file by default', async () => {
    const { operations, output } = setup()
    const file = path.join(mkdtempSync(path.join(os.tmpdir(), 'changed-list-')), 'changed.txt')
    operations.resanitizeImages = vi.fn(async (options) => {
      options.onRewritten?.('hash-a')
      options.onRewritten?.('hash-b')
      return okResanitize
    })

    await runImagesCommand(['resanitize', '--changed-list', file], { operations, output })

    expect(readFileSync(file, 'utf8')).toBe('hash-a\nhash-b\n')
  })

  it('passes no callback without --changed-list', async () => {
    const { operations, output } = setup()
    await runImagesCommand(['resanitize'], { operations, output })
    expect(vi.mocked(operations.resanitizeImages).mock.calls[0][0]).not.toHaveProperty('onRewritten')
  })

  it('refuses copy without both stores named', async () => {
    const { operations, output, errors } = setup()

    expect(await runImagesCommand(['copy', '--from', 'local'], { operations, output })).toBe(1)
    expect(errors.length).toBeGreaterThan(0)
    expect(operations.copyImages).not.toHaveBeenCalled()
  })

  it('copies between two stores built from JSON specs when no operations are passed', async () => {
    const source = await fileSystem.mkdtemp(path.join(os.tmpdir(), 'images-copy-from-'))
    const destination = await fileSystem.mkdtemp(path.join(os.tmpdir(), 'images-copy-to-'))
    const bytes = Buffer.from('moved by the real command')
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    await createLocalBlobStore({ root: source }).put(bytes)

    const exitCode = await runImagesCommand([
      'copy',
      '--from',
      JSON.stringify({ type: 'local', dir: source }),
      '--to',
      JSON.stringify({ type: 'local', dir: destination }),
    ])

    expect(exitCode).toBe(0)
    expect(await createLocalBlobStore({ root: destination }).get(hashBytes(bytes))).toEqual(bytes)
    log.mockRestore()
    await fileSystem.rm(source, { recursive: true, force: true })
    await fileSystem.rm(destination, { recursive: true, force: true })
  })

  it('prints a configuration mistake in a copy spec and exits 1', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)

    expect(await runImagesCommand(['copy', '--from', 'floppy', '--to', 'local'])).toBe(1)

    expect(error).toHaveBeenCalledWith(expect.stringContaining('unknown store type "floppy"'))
    error.mockRestore()
  })

  it('runs the real operations and prints to the console when none are passed', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)

    expect(await runImagesCommand(['export'])).toBe(0)
    expect(await runImagesCommand(['verify'])).toBe(0)
    expect(await runImagesCommand(['import'])).toBe(0)
    expect(await runImagesCommand(['gc'])).toBe(0)
    expect(await runImagesCommand(['resanitize'])).toBe(0)
    expect(await runImagesCommand(['clear-database-copies'])).toBe(0)
    expect(await runImagesCommand(['nonsense'])).toBe(1)

    expect(log).toHaveBeenCalledTimes(6)
    expect(error).toHaveBeenCalled()
    log.mockRestore()
    error.mockRestore()
  })
})

describe('runImagesCommand clear-database-copies', () => {
  it('is a dry run by default, and prints the summary', async () => {
    const { operations, output, printed } = setup()

    expect(await runImagesCommand(['clear-database-copies'], { operations, output })).toBe(0)

    expect(operations.clearDatabaseCopies).toHaveBeenCalledWith({ dryRun: true, batchSize: 50, sleepMs: 0 })
    expect(JSON.parse(printed[0])).toMatchObject({ dryRun: true, wouldClear: 2 })
  })

  it('clears only with --no-dry-run, and passes the batch size and pause through', async () => {
    const { operations, output } = setup()

    expect(
      await runImagesCommand(['clear-database-copies', '--no-dry-run', '--batch-size', '5', '--sleep-ms', '40'], {
        operations,
        output,
      }),
    ).toBe(0)

    expect(operations.clearDatabaseCopies).toHaveBeenCalledWith({ dryRun: false, batchSize: 5, sleepMs: 40 })
  })

  it('exits 1 when a file is missing or wrong, printing the summary', async () => {
    const { operations, output, printed } = setup()
    operations.clearDatabaseCopies = vi.fn(async () => ({ ...okClear, missingFiles: 1, ok: false }))

    expect(await runImagesCommand(['clear-database-copies'], { operations, output })).toBe(1)
    expect(JSON.parse(printed[0])).toMatchObject({ ok: false, missingFiles: 1 })
  })

  it('prints the refusal and exits 1 when the operation throws', async () => {
    const { operations, output, errors } = setup()
    operations.clearDatabaseCopies = vi.fn(async () => {
      throw new Error('Refusing to clear database copies')
    })

    expect(await runImagesCommand(['clear-database-copies', '--no-dry-run'], { operations, output })).toBe(1)
    expect(errors).toEqual(['Refusing to clear database copies'])
  })
})
