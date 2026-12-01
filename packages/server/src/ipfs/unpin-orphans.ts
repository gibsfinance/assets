/**
 * @module ipfs/unpin-orphans
 * Unpins published images whose stored file no longer exists, and forgets their rows.
 *
 * An image is an orphan when no `image` row names its digest any more. Each orphan is unpinned
 * first. Its row is deleted only after the unpin succeeds, so a refused unpin (for example a
 * Pinata key without the unpin right) leaves the row, and the next run tries again.
 *
 * A dry run lists the candidates and changes nothing.
 */
import type { PinningClient } from '../image-store/ipfs'
import type { Pacer } from './pacer'
import type { PublishFailure } from './publish-lists'
import type { PublishDatabase } from './publish-repository'

/** What one unpin run did. In a dry run, `candidates` is what a real run would unpin. */
export type UnpinOrphansSummary = {
  dryRun: boolean
  candidates: number
  unpinned: number
  failures: PublishFailure[]
}

/** Options for {@link unpinOrphanedImages}. */
export type UnpinOrphansOptions = {
  dryRun: boolean
  repository: Pick<PublishDatabase, 'orphanedImageObjects' | 'deletePublishedObject'>
  pinning: Pick<PinningClient, 'unpin'>
  pacer: Pacer
}

const errorMessage = (error: unknown): string => (error instanceof Error ? error.message : String(error))

/**
 * Unpins each orphaned image, then forgets its row. Sequential, so the pacer sets the rate.
 *
 * @param options See {@link UnpinOrphansOptions}.
 * @returns The summary. `failures` is empty when every unpin worked.
 */
export async function unpinOrphanedImages(options: UnpinOrphansOptions): Promise<UnpinOrphansSummary> {
  const { repository, pinning, pacer, dryRun } = options
  const orphans = await repository.orphanedImageObjects()
  if (dryRun) return { dryRun, candidates: orphans.length, unpinned: 0, failures: [] }
  const failures: PublishFailure[] = []
  let unpinned = 0
  for (const orphan of orphans) {
    try {
      await pacer.turn()
      await pinning.unpin(orphan.cid)
      await repository.deletePublishedObject(orphan.cid)
      unpinned += 1
    } catch (error) {
      failures.push({ target: orphan.cid, message: errorMessage(error) })
    }
  }
  return { dryRun, candidates: orphans.length, unpinned, failures }
}
