---
title: Item pictures
description: The picture of one NFT item, or of its collection, through GET /image/:chainId/:address/:tokenNumber, and how Gib stores and refreshes it.
sidebar:
  order: 50
---

`GET /image/:chainId/:address/:tokenNumber` returns the picture of one token, such as an NFT. `GET /image/:chainId/:address` (with no token number) returns the collection picture when the address has no token logo.

## Standards

Gib reads the contract's own answers and picks the first standard that fits:

- **ERC-721** (`tokenURI`), found through ERC-165.
- **ERC-1155** (`uri`, with the `{id}` placeholder filled in), found through ERC-165.
- **ERC-3525** and **ERC-6909**, found through ERC-165.
- **ERC-404**, for a contract that does not answer ERC-165. It must answer `decimals()` and must also answer `ownerOf(1)` or `tokenURI(1)`. A plain ERC-20 answers `decimals()` only, so it is not treated as ERC-404. A contract whose token 1 is not minted yet is not detected.

Collection pictures come from the contract's `contractURI`.

## Metadata

The token document can be an HTTP or HTTPS address, an IPFS address (read through the gateways), or a `data:` address. Both `data:application/json` (base64 or plain text) and an embedded `data:image/...` picture are supported. A picture is sanitized before it is stored or sent, the same as a token logo.

## Caching

A picture is sent with `Cache-Control: public, max-age=300`. A change made by the contract reaches callers within about five minutes, and sooner when the collector invalidates stored pictures (see below). Answers that are not a picture are not cached for long: a not-found answer is `no-store`.

## Stored pictures

Gib keeps two kinds of stored picture. Both are kept in the image store, and a stored picture is served without asking the chain or the metadata again.

- **Hot.** An item requested more than `ITEM_HOT_REQUEST_THRESHOLD` times in `ITEM_HOT_WINDOW_MINUTES` is stored. Hot storage is bounded by `ITEM_HOT_MAX_ITEMS` and `ITEM_HOT_MAX_BYTES`. The least recently requested picture is evicted first. The last request time is written at most once every five minutes per item.
- **Pinned.** Every item of a pinned contract is stored on its first request and never evicted. An operator pins a contract with the `item-store` command (`pin`, `unpin`, `list`).

Settings are listed in [Configuration](/self-hosting/configuration/#item-pictures).

## Invalidation

The collector reads the event logs of each chain that has stored items, for those contracts only, once per collection pass. It forgets a stored picture when one of these events names it:

- ERC-4906 `MetadataUpdate(uint256)`, which names one token.
- ERC-4906 `BatchMetadataUpdate(uint256,uint256)`, which names a range. A range over 1000 tokens forgets every stored item of the contract.
- ERC-1155 `URI(string,uint256)`, which names the token in its indexed second topic.

The first pass for a chain starts at the head, so no history is read. Each pass reads at most 10,000 blocks per chain, in ranges of 1000 blocks. A failed read keeps the progress of the last range read in full, and the next pass continues from there.
