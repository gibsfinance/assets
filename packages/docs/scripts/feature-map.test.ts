import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { describeMissingPaths, missingPaths, pathsNamedIn } from './feature-map.ts'

const packageDirectory = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const repositoryRoot = path.join(packageDirectory, '..', '..')
const pagePath = path.join(packageDirectory, 'src/content/docs/contributing/feature-map.md')

describe('pathsNamedIn', () => {
  it('reads each repository path written in backticks, in order', () => {
    const markdown = 'see `packages/a/b.ts`, then `scripts/c.mjs` and `.github/workflows/test.yml`'
    expect(pathsNamedIn(markdown)).toEqual(['packages/a/b.ts', 'scripts/c.mjs', '.github/workflows/test.yml'])
  })

  it('skips commands, routes, wildcards, and paths outside backticks', () => {
    const markdown = '`yarn smoke` `/image/eip155-1` `packages/*/x.ts` packages/plain.ts `packages/with space.ts`'
    expect(pathsNamedIn(markdown)).toEqual([])
  })
})

describe('missingPaths and describeMissingPaths', () => {
  let root: string

  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'feature-map-'))
    await mkdir(path.join(root, 'packages/a'), { recursive: true })
    await writeFile(path.join(root, 'packages/a/real.ts'), '')
  })

  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  it('finds nothing missing when each named file and directory exists', () => {
    expect(missingPaths('`packages/a/real.ts` `packages/a/`', root)).toEqual([])
  })

  it('names each path that is not in the repository, and only those', () => {
    const markdown = '`packages/a/real.ts` `packages/a/renamed.ts` `scripts/gone/`'
    expect(missingPaths(markdown, root)).toEqual(['packages/a/renamed.ts', 'scripts/gone/'])
  })

  it('returns null when nothing is missing', () => {
    expect(describeMissingPaths([])).toBeNull()
  })

  it('lists each missing path under a count line', () => {
    expect(describeMissingPaths(['packages/a/renamed.ts'])).toBe(
      'The feature map names 1 path(s) that do not exist:\n  packages/a/renamed.ts',
    )
  })
})

describe('the feature map page', () => {
  it('names repository paths, so the check below is not passing on nothing', async () => {
    const markdown = await readFile(pagePath, 'utf8')
    expect(pathsNamedIn(markdown).length).toBeGreaterThan(100)
  })

  it('names only repository paths that exist', async () => {
    const markdown = await readFile(pagePath, 'utf8')
    expect(missingPaths(markdown, repositoryRoot)).toEqual([])
  })
})
