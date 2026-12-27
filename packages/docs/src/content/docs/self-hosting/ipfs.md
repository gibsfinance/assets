---
title: IPFS copies of token lists
description: Publish each served token list to IPFS through Pinata, serve the pinned copies from this server, and read them from any IPFS gateway.
sidebar:
  order: 10
---

This server can publish a copy of each token list to IPFS. The copy is pinned through Pinata, and this server also serves the bytes at `/ipfs/<cid>`. Anyone can then read the list from IPFS, from this server, or from a public gateway.

## What is published

- **Token lists only.** Each list that has a served version gets a snapshot. Vector images and raster images are not published yet. Their logo addresses keep pointing at this server.
- **The same content, the same bytes.** The snapshot is built from the rows of the served version. The same rows always give the same bytes, so the same content is never uploaded twice. The top-level `timestamp` is the time the list version was created. It does not change while the version stays the same.
- **Logo addresses use a fixed public address.** Logos point at `IPFS_PUBLIC_BASE_URL`, not at the host that answered the request.
- **Not the `/list` response.** `/list/:providerKey/:listKey` is unchanged. Its `timestamp` is the last update time, and its logo addresses follow the request host.

## Where to read a list

After a run, each list has an index at `/list/<providerKey>/<listKey>/ipfs`. It names the newest pinned snapshot:

```json
{
  "cid": "bafybei...",
  "sha256": "9f2c...",
  "uri": "ipfs://bafybei...",
  "gateways": [
    "https://gib.show/ipfs/bafybei...",
    "https://ipfs.filebase.io/ipfs/bafybei...",
    "https://gateway.pinata.cloud/ipfs/bafybei..."
  ],
  "publishedAt": "2026-11-30T12:00:00.000Z",
  "previous": [{ "cid": "bafybei...", "publishedAt": "2026-11-29T12:00:00.000Z" }]
}
```

A list that was never published answers 404. You can read a snapshot by its CID in three ways:

- `ipfs://<cid>` in an IPFS client.
- `https://ipfs.filebase.io/ipfs/<cid>`, or another public gateway that serves servers. `ipfs.io` and `dweb.link` now refuse requests from servers with HTTP 429, and they serve browsers only through a service worker.
- `https://gib.show/ipfs/<cid>`, which serves only content this server published. Any other CID answers 404. A CID that is not well formed answers 400.

Each response from `/ipfs/<cid>` is immutable. It carries a one-year cache lifetime and an `ETag` equal to the CID.

## Publish the lists

The command is `start:ipfs`. It runs `publish-lists`:

```sh
yarn workspace server run start:ipfs publish-lists
yarn workspace server run start:ipfs publish-lists --no-dry-run
yarn workspace server run start:ipfs publish-lists --no-dry-run --provider <providerKey> --list <listKey>
```

- **Dry run is the default.** Without `--no-dry-run` nothing is pinned or stored. The summary shows what a real run would do.
- `--concurrency <n>` sets how many lists are handled at once. The default is 1. The request rate is set by `IPFS_PUBLISH_REQUESTS_PER_MINUTE`, not by this number.
- `--provider` and `--list` limit the run to one provider, or to one list.
- The summary prints as JSON. It lists the lists considered, the lists already published, the new snapshots, and any failures.
- The exit code is 0 when every step worked. It is 1 when a pin or a setting failed, after the rest of the run finished. It is 2 for a bad command line.

A run that needs Pinata stops with one line that names the missing setting, when `IPFS_PUBLISH_PINATA_TOKEN` is not set.

## Settings

| Setting | Default | Meaning |
| --- | --- | --- |
| `IPFS_PUBLIC_BASE_URL` | `https://gib.show` | The address logos and gateway addresses are built on. |
| `IPFS_PUBLISH_PINATA_TOKEN` | none | The Pinata bearer token. Set it only in the environment. It is never logged. Required for `--no-dry-run`. |
| `IPFS_PUBLISH_PINATA_API_URL` | `https://api.pinata.cloud` | The Pinata API address. |
| `IPFS_PUBLISH_REQUESTS_PER_MINUTE` | `120` | The most pinning requests the publisher sends in a minute. |

A value that is not a whole number of at least one falls back to its default.

## Pinata limits and retry

Pinata's paid plan allows 250 requests a minute. The default of 120 leaves room for retries and for a second process. When Pinata answers 429, the request waits for the `Retry-After` time, or for a growing backoff when that header is missing, and then tries again.

## Older snapshots

The publisher never unpins a snapshot. Every snapshot of a list stays pinned, so older versions stay available on IPFS. The list IPFS index names the newest snapshot, and its `previous` field lists only the two newest older ones. The index does not list the rest, but they stay pinned and readable by CID.

Older rows from an earlier release may show an unpinned time. The server does not serve those rows in the index. Their bytes stay in this server's image store, so `/ipfs/<cid>` still answers for them.

## Images and the notice

Stored raster logos (PNG, JPEG, GIF, WebP and AVIF) are published to IPFS too. Vector images are never published. Each image is pinned as its own file, and `/ipfs/<cid>` sends it with the media type it was stored under.

Run the commands from `packages/server` with `yarn workspace server run start:ipfs <command>`. Each one is a dry run unless you add `--no-dry-run`, and each prints a JSON summary.

- `publish-images [--no-dry-run] [--limit <n>]` pins the images that are not on IPFS yet. A run that stops halfway continues where it left off. `--limit` caps the uploads in one run, which is useful for a first trial.
- `unpin-orphans [--no-dry-run]` unpins published images that no stored image uses any more. A row is forgotten only after its unpin succeeds. This command is the only thing that unpins. Run it by hand.

Each `publish-images` run also publishes a NOTICE file. It lists each source of the published logos, with its licence, licence text, copyright line and artwork repository. When the notice text changes, the new notice is pinned. Older notices stay pinned too. The list IPFS index names the newest one as `notice: { cid, uri }`, or `null` when none is pinned.

## Preferring IPFS addresses for logos

`/list/:providerKey/:listKey` and `/list/:providerKey/:listKey/:version` take `logoAddresses`:

- `gib` (default) gives every logo its gib.show address.
- `ipfs` gives `ipfs://<cid>` for a token whose winning image has a published copy. Any other token keeps its gib.show address, so the option never removes a logo.

## Publishing after each collection pass

When `IPFS_PUBLISH_PINATA_TOKEN` is set, the collector publishes at the end of every collection pass: the served token lists first, then the stored images and the notice. Without the token, the pass logs one line and publishes nothing. A publishing failure is logged and never stops the collector. Production collects every 6 hours, so publishing follows at the same rate.

## One publishing run at a time

Every run that pins or unpins takes one Postgres advisory lock for its whole length. That covers `ipfs publish-lists`, `ipfs publish-images` and `ipfs unpin-orphans` without `--no-dry-run`, and the pass after each collection. The lock is a session lock on a connection of its own, so Postgres frees it when the run ends or its process dies. A manual command that finds the lock taken exits with code 3, prints `another IPFS publishing run is in progress` to the error output, and prints `{"skipped": "locked"}`. A collection pass logs one line and skips publishing. Nothing waits for the lock, and a dry run takes none, because it changes nothing.

## Pin names and the file check

Pinata treats a `/` in a pin name as a folder path and wraps the file in a directory. So every pin name is sent with each `/` changed to `:`. After each add, the publisher checks the answer. A file of at most 262,144 bytes is one block, so its content identifier must equal the raw identifier of its sha256. If it does not, the add fails with a message that names both identifiers, and nothing is recorded. Larger files are chunked, so their answer is accepted as it is.

## Environments that share one Pinata account

Pinata stores one copy of a file, and identical files share one pin. If two environments, such as staging and production, use one Pinata account, an unpin from one of them can remove content the other still serves.

So the publisher never unpins on its own. Staging and production do the same work, and neither removes the other's pins. Only the manual `unpin-orphans` command unpins. Run it with `--no-dry-run` only where the key has the unpin right. Pinata refuses an unpin with HTTP 403 when the key lacks that right. The publisher reports that refusal as a failure for the content identifier, names the missing right, and keeps the record, so the content stays marked as pinned.
