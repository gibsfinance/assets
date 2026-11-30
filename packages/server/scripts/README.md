# Operational SQL scripts

Manually-run, one-shot maintenance scripts. Unlike the migrations in `drizzle/`,
these are **not** applied automatically on deploy — an operator runs them by hand,
after reviewing the effect, when a specific cleanup is needed.

## Non-Ethereum-Virtual-Machine faked-network cleanup

Two scripts that remove the stale networks earlier collector runs filed under
fabricated Ethereum-Virtual-Machine chain ids (Solana under `eip155-900`, Tron under
`eip155-1000`, The-Open-Network under a `tvm`-typed `eip155-1`). Increment 2a/3 fixed
the collectors to write the correct coin-type ids (`solana-501`, `tvm-195`, `ton-607`),
leaving those old rows as stale duplicates.

Run in order, on staging first, then production:

1. **Preview (read-only).** Lists exactly what would be deleted and, per network, a
   `reincarnated_token_count` — how many of its tokens already exist under a correct
   (non-`eip155`) network. When that equals `token_count`, deleting the faked network
   loses no unique data.

   ```bash
   psql "$DATABASE_URL" -f scripts/preview-nonevm-faked-networks.sql
   ```

2. **Cleanup (irreversible delete).** Only run once the preview looks right and a full
   collection cycle has re-populated the correct-id rows.

   ```bash
   psql "$DATABASE_URL" -f scripts/cleanup-nonevm-faked-networks.sql
   ```

### Why these are safe

The target is an explicit allow-list of the five reviewed faked networks —
`eip155-900` and `eip155-501000101` (Solana, re-homed to `solana-501`), `eip155-1000`
and `eip155-728126428` (Tron, re-homed to `tvm-195`), and `eip155-4160` (Algorand,
re-homed to `algorand-283`). An earlier version used a broad
"any `eip155-*` network with no `0x`-hex token" predicate, but a staging preview showed it
also matched two chains that are **not** faked duplicates, each excluded for a different
reason:

- **Ontology (`eip155-58`)** — **not** fabricated. `58` is Ontology's genuine
  Ethereum-Virtual-Machine mainnet chain id; it is correctly served as an `eip155` chain
  and must never be deleted.
- **BRC-20/Runes (`eip155-2203`)** — token standards **on** Bitcoin, not a separate
  Layer-1 chain, so there is no coin type to re-home to. Left as-is pending a separate
  decision.

So the scope is narrowed to the reviewed duplicates only. Algorand (`eip155-4160`) was
excluded at first because `algorand-283` was not populated yet, and it stayed that way:
the Trust Wallet collector filed Algorand's assets under `eip155-4160` (the number the chain
registry lists it under) because it had no redirect, so `algorand-283` held no tokens.
The collector now redirects the `algorand` folder to `algorand-283`, and the database refuses
`eip155-4160` outright. The old row is therefore deleted **only once `algorand-283` already
holds every one of its tokens**; until the fixed collector has run, both scripts leave it
alone. Migration `0018_cleanup_algorand_faked_network` applies the same guard once at deploy,
so it does nothing on a database that has not collected yet. Run the preview after the first
collection with the fix and, when `eip155-4160` appears, run the cleanup.

Within the allow-list the `no-hex-token` guard is kept as a second layer: a row is deleted
only if it has **no** token that looks like an Ethereum-Virtual-Machine address (`0x` + 40
hex), so a real Ethereum-Virtual-Machine chain that reused one of these numeric ids (some
tooling assigns Tron the `eip155-728126428` id) is still protected. There is **no**
"has at least one token" guard: after the collectors re-homed their data, `eip155-900`,
`eip155-1000`, and `eip155-728126428` are token-less **husks** — bare network rows that
still advertise an `image_hash`. `eip155-900`'s hash is orphaned (no matching image row),
so `/image/eip155-900` returns a 404 and the icon breaks in the UI. A husk has zero tokens,
so the hex guard is vacuously true for it and it is correctly selected; requiring a token
would strand these husks and their dangling images. The allow-list itself is the safety —
none of the five is a real Ethereum-Virtual-Machine chain, so "real-but-empty" cannot apply.
The cleanup is idempotent: once the allow-listed rows are gone the predicate matches nothing,
so re-running is a no-op.

**Caveat — not-yet-re-homed tokens.** The preview's `token_count` minus
`reincarnated_token_count` is the count of tokens that exist **only** under the faked id
(not yet re-collected under the correct one). Deleting drops those rows until a future
collection re-homes them. Run only when that remainder is an acceptable loss.

### Promoting to an automatic migration

If you later prefer this to run automatically (matching the `0003`/`0004` cleanup
migrations), the two `DELETE` statements can be lifted verbatim into a numbered
`drizzle/000N_*.sql` migration — drop the temp table and `_data_migrations` marker and
keep the predicate. Do that only after the manual runs have confirmed the predicate
selects exactly the intended rows on real data.

## Commit-pinned duplicate images

For about a week the trustwallet, smoldapp and pls369 collectors recorded each
image at the repository's checked-out commit. An image's identity hashes its bytes
together with its address, so every upstream commit stored a new copy of every
file, changed or not. Commit 3b7abe3d switched the collectors to the default
branch, which stops new copies. These scripts remove the copies already made.

1. Preview what would go (reads only):

   ```bash
   psql "$DATABASE_URL" -X -f scripts/preview-commit-pinned-duplicates.sql
   ```

2. Delete it:

   ```bash
   psql "$DATABASE_URL" -X -f scripts/cleanup-commit-pinned-duplicates.sql
   ```

The cleanup deletes only commit-pinned copies that nothing references: no list
entry, network, list or header link. That guard matters, because `list` and
`header_link` cascade on image delete — removing a referenced image would remove
the list. Copies a list entry still uses stay until the next collection moves the
entry onto the branch copy; re-run the cleanup after that to pick them up.

Each batch of 2,000 is its own statement and commits on its own, so the run stays
under the statement time limit and an interrupted run keeps its progress. On
staging on 2026-09-27 it removed 132,741 rows (about 2.9 GB of image content) in
roughly four minutes. The table's disk size does not shrink until a vacuum; the
space is reused by new rows.

## Rehearsal: emptying the database copies of image bytes

`rehearse-clear-database-copies.sh` runs the whole `images clear-database-copies` procedure on a
throwaway database before anyone runs it on staging or production. It starts its own `postgres:16`
container (port 5899, data in memory) and its own image store directory, so the development
database is never touched, and removes both at the end.

It rebuilds the state production is in (rows collected with `IMAGE_BYTES_IN_DATABASE=true`, then
rows collected with it off), then runs `images verify --rehash`, the clear as a dry run and for
real, a plain `VACUUM image`, and checks that:

- no row lost its digest or length;
- every stored image is served byte for byte as before;
- a second clear finds nothing, a later collection writes no bytes to the database, and the
  command refuses to run while `IMAGE_BYTES_IN_DATABASE` is on.

```bash
cd packages/server
scripts/rehearse-clear-database-copies.sh                 # gibs,countries then honeyswap
scripts/rehearse-clear-database-copies.sh gibs,countries pulsex
```

It needs Docker and network access for the remote provider. It exits non-zero at the first
check that fails.
