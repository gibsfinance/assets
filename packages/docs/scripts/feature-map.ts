// Finds the repository paths the feature map names that are not in the repository, so a rename cannot orphan the map.
//
// Only backtick spans that start with a top-level repository directory count. Spans with spaces, wildcards, or
// placeholders are not paths, so they are skipped.
import { existsSync } from 'node:fs'
import path from 'node:path'

const REPOSITORY_PATH = /`((?:packages|scripts|\.github)\/[^\s`*<>?]+)`/g

/** Every repository path that the markdown names in backticks, in order of appearance. */
export const pathsNamedIn = (markdown: string): string[] =>
  Array.from(markdown.matchAll(REPOSITORY_PATH), (match) => match[1])

/** The named paths that do not exist under `repositoryRoot`, an absolute directory. */
export const missingPaths = (markdown: string, repositoryRoot: string): string[] =>
  pathsNamedIn(markdown).filter((named) => !existsSync(path.join(repositoryRoot, named)))

/** A message that names each missing path, or null when every named path exists. */
export const describeMissingPaths = (missing: string[]): string | null => {
  if (missing.length === 0) return null
  const lines = missing.map((missingPath) => `  ${missingPath}`)
  return [`The feature map names ${missing.length} path(s) that do not exist:`, ...lines].join('\n')
}
