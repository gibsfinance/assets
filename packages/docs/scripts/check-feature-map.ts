// Fails the build when the feature map names a repository path that does not exist.
//
// Usage: node scripts/check-feature-map.ts   (run from packages/docs)
// The logic and its tests are in feature-map.ts.
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describeMissingPaths, missingPaths } from './feature-map.ts'

const packageDirectory = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const repositoryRoot = path.join(packageDirectory, '..', '..')
const pagePath = path.join(packageDirectory, 'src/content/docs/contributing/feature-map.md')

const message = describeMissingPaths(missingPaths(await readFile(pagePath, 'utf8'), repositoryRoot))
if (message) {
  console.error(message)
  process.exit(1)
}
console.log('every repository path in the feature map exists')
