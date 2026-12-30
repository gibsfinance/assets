/**
 * @module openapi
 * The OpenAPI 3.1 definition for the public API, served at /openapi.json.
 *
 * This document is the single source of truth for endpoint documentation:
 * the UI docs page fetches it and renders one section per tag, one card per
 * operation — updating this file updates the rendered docs with no UI change.
 *
 * Conventions:
 * - `tags` group operations into docs sections; the section anchor id is the
 *   slugified tag name, and tag order here is the table-of-contents order.
 * - `x-example` on every GET operation is a RELATIVE URL exercising the
 *   operation against live data; the docs page prepends its API base and the
 *   smoke tester probes each one. Keep them working.
 * - Chain ids are written in prefixed identifier form (eip155-369); every
 *   endpoint also accepts the bare numeric form.
 */

const CHAIN_ID_PARAM = {
  name: 'chainId',
  in: 'path' as const,
  required: true,
  description:
    'Chain identifier — prefixed form (eip155-369) or bare numeric (369). Chain 0 uses the asset namespace (asset-0). Algorand ARC-25 ids 4160 and 416001 (bare or eip155-) are aliases of algorand-283.',
  schema: { type: 'string' as const, examples: ['eip155-369', '1'] },
}

const ADDRESS_PARAM = {
  name: 'address',
  in: 'path' as const,
  required: true,
  description: 'Token contract address (checksummed or lowercase).',
  schema: { type: 'string' as const, examples: ['0xA1077a294dDE1B09bB078844df40758a5D0f9a27'] },
}

const PROVIDER_KEY_PARAM = {
  name: 'providerKey',
  in: 'path' as const,
  required: true,
  description: 'Provider slug (e.g. pulsex, coingecko, trustwallet; user submissions are prefixed user-).',
  schema: { type: 'string' as const },
}

const LIST_KEY_PARAM = {
  name: 'listKey',
  in: 'path' as const,
  required: true,
  description: "Provider's list slug (e.g. extended).",
  schema: { type: 'string' as const },
}

/**
 * The plate parameters (`bg`, `shape`, `contrast`). Part of RESIZE_PARAMS, because every route that
 * serves an image through the resize pipeline serves them. See `image/plate.ts`.
 */
const PLATE_PARAMS = [
  {
    name: 'bg',
    in: 'query' as const,
    description:
      'Paint a plate of this colour behind the logo: 3, 6 or 8 hex digits without #, the last two of eight being ' +
      'alpha (for example ffffff, f80, 00000080). Any other value answers 400. A vector image stays a vector ' +
      '(image/svg+xml) unless `as` asks for pixels. With `as=svg`, a vector image that has no usable viewBox cannot take a plate as a vector, and the answer is 404 and not a png. A plate drawn to pixels is never wider than 2048 pixels: ' +
      'a larger logo is shrunk to fit. With `contrast` as well, `bg` is the plate colour and ' +
      '`contrast` decides whether the plate appears.',
    schema: {
      type: 'string' as const,
      pattern: '^([0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$',
      examples: ['ffffff'],
    },
  },
  {
    name: 'shape',
    in: 'query' as const,
    description:
      'The outline of the plate. Only used together with `bg` or `contrast`; on its own it is checked and ' +
      'then ignored. Any other value answers 400.',
    schema: { type: 'string' as const, enum: ['circle', 'rounded', 'square'], default: 'circle' },
  },
  {
    name: 'contrast',
    in: 'query' as const,
    description:
      'Say whether your page is `dark` or `light`. Gib looks at what share of the visible pixels of the logo have ' +
      'at least 3:1 contrast with that page, and adds a plate in the opposite tone (light on dark, dark on ' +
      'light) only when that share is under 25 percent, so a logo with some strong parts is left alone. Otherwise the image is served as if the parameter were absent. If the logo cannot be measured, the plain image is sent with cache-control: no-store. Any other value answers 400.',
    schema: { type: 'string' as const, enum: ['dark', 'light'] },
  },
]

const RESIZE_PARAMS = [
  {
    name: 'as',
    in: 'query' as const,
    description:
      'Convert output format. Requesting svg succeeds when the stored image already is one and is served ' +
      'unchanged; against a raster source it returns 404, because a raster image cannot be converted to a ' +
      'vector one. Every other unrecognised value is ignored and the original format is served.',
    schema: { type: 'string' as const, enum: ['webp', 'png', 'jpg', 'jpeg', 'avif'] },
  },
  {
    name: 'format',
    in: 'query' as const,
    deprecated: true,
    description:
      'Deprecated alias for `as`, kept because an earlier version of the published documentation named the ' +
      'output-format parameter `format`. Prefer `as`; when both are present `as` wins.',
    schema: { type: 'string' as const, enum: ['webp', 'png', 'jpg', 'jpeg', 'avif'] },
  },
  {
    name: 'w',
    in: 'query' as const,
    description: 'Resize width in pixels (1-2048), fit inside, never enlarged.',
    schema: { type: 'integer' as const, minimum: 1, maximum: 2048 },
  },
  {
    name: 'h',
    in: 'query' as const,
    description: 'Resize height in pixels (1-2048), fit inside, never enlarged.',
    schema: { type: 'integer' as const, minimum: 1, maximum: 2048 },
  },
  ...PLATE_PARAMS,
]

const MODE_PARAM = {
  name: 'mode',
  in: 'query' as const,
  description: 'mode=link responds 302 to the original source URI instead of serving content.',
  schema: { type: 'string' as const, enum: ['link'] },
}

const IMAGE_FILTER_PARAMS = [
  {
    name: 'only',
    in: 'query' as const,
    description:
      'Filter source images by type before selection. With only=vector the answer is an SVG source or 404, ' +
      'never a raster image. A network has one stored icon, so /image/{chainId}?only=vector answers 404 when ' +
      'that icon is not a vector.',
    schema: { type: 'string' as const, enum: ['vector', 'raster'] },
  },
  {
    name: 'providerKey',
    in: 'query' as const,
    description: 'Comma-separated provider slugs to restrict image sources.',
    schema: { type: 'string' as const },
  },
  {
    name: 'listKey',
    in: 'query' as const,
    description: 'Comma-separated list slugs to restrict image sources.',
    schema: { type: 'string' as const },
  },
  {
    name: 'license',
    in: 'query' as const,
    description:
      'Opt-in licence allowlist, matched case-insensitively (repeatable or comma-separated, e.g. ' +
      '?license=MIT&license=Apache-2.0). When present, only candidates whose EFFECTIVE licence — the ' +
      "list entry's own, verified against where its image actually lives, never a provider's licence by " +
      'default — is in this set are considered, and the best-ranked one among them is served. A ' +
      'licence gib.show has not verified is unknown, not permitted, so it never matches this filter. ' +
      'When no candidate qualifies the response is the ordinary 404 for this route, never an unlicensed image.',
    schema: { type: 'string' as const, examples: ['MIT', 'MIT,Apache-2.0'] },
  },
  MODE_PARAM,
]

const REDIRECT_RESPONSE = {
  '302': { description: 'Redirect to the original source URI (mode=link).' },
}

const EXTENSIONS_PARAM = {
  name: 'extensions',
  in: 'query' as const,
  description: 'Optional token fields to include — comma-separated or repeated.',
  schema: { type: 'string' as const, examples: ['bridgeInfo', 'headerUri', 'bridgeInfo,headerUri'] },
}

const LOGO_ADDRESSES_QUERY_PARAM = {
  name: 'logoAddresses',
  in: 'query' as const,
  description:
    'Where each logo address points. `gib` (default) keeps every gib.show address. `ipfs` gives `ipfs://<cid>` for a token whose winning image has a published IPFS copy; every other token keeps its gib.show address, so `ipfs` never removes a logo.',
  schema: { type: 'string' as const, enum: ['gib', 'ipfs'], default: 'gib' },
}

const CHAIN_ID_QUERY_PARAM = {
  name: 'chainId',
  in: 'query' as const,
  description:
    'Filter tokens to one chain — prefixed form (eip155-369) or bare numeric (369). Algorand ARC-25 ids 4160 and 416001 are aliases of algorand-283.',
  schema: { type: 'string' as const },
}

const DECIMALS_QUERY_PARAM = {
  name: 'decimals',
  in: 'query' as const,
  description: 'Filter by token decimals. Repeatable (decimals=18&decimals=8).',
  schema: { type: 'string' as const },
}

/**
 * The administrative cache-bypass parameter, shared by every endpoint that sits
 * behind a cache the operator may need to rebuild on demand.
 */
const REFRESH_QUERY_PARAM = {
  name: 'refresh',
  in: 'query' as const,
  description:
    'Admin only — rebuild this response instead of serving it from cache. Accepts 1 or true, and requires ' +
    'the admin bearer token; without a valid token the request is rejected with 401 rather than served from cache. ' +
    'Refresh responses are returned with cache-control: no-store so no content delivery network retains them.',
  schema: { type: 'string' as const, examples: ['1', 'true'] },
}

const REFRESH_UNAUTHORIZED_RESPONSE = {
  description: 'refresh was requested without a valid admin bearer token (401 also when ADMIN_TOKEN is unset).',
  content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
}

const IMAGE_RESPONSE = {
  '200': {
    description:
      "Image content. Headers: cache-control (public, max-age=86400 with a seven-day stale-while-revalidate and stale-if-error window; year-long immutable for a raster image at /image/direct/{hash}; a vector image there uses the ordinary lifetime), x-resize (original or variant), x-uri (source when known). Every image response also carries content-security-policy (default-src 'none'; img-src data:; style-src 'unsafe-inline'; sandbox) and x-content-type-options: nosniff, so an image opened directly in a browser cannot run a script. A request that carries plate parameters (bg, shape or contrast) always uses the shorter lifetime, on every route, even when no plate was needed, because its answer depends on how Gib draws plates. When a plate was asked for and could not be produced (the logo cannot be measured or drawn), the plain image is sent with cache-control: no-store.",
    content: {
      'image/*': { schema: { type: 'string' as const, format: 'binary' } },
    },
  },
  '404': {
    description: 'No matching image.',
    content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
  },
  '429': {
    description:
      'Plated images (bg or contrast) are drawn on demand and never stored, so each image has an allowance of 30 per minute, each caller 120 and the whole service 600. A caller is named by its network address, or by the address a trusted proxy reports; behind a proxy that cannot be told apart, only the other two apply. A linked image is not downloaded for a refused request. Retry-After says how long to wait (60 seconds); the answer is never cached.',
    content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
  },
  '503': {
    description:
      'Too many plated images are being drawn at once, or this caller already has four waiting. Retry-After says how long to wait (2 seconds); the answer is never cached. Plain images, resizes, and requests that need no plate are not affected.',
    content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
  },
}

const TOKEN_LIST_RESPONSE = {
  '200': {
    description: 'Uniswap-style token list.',
    content: { 'application/json': { schema: { $ref: '#/components/schemas/TokenList' } } },
  },
  '404': {
    description: 'Unknown provider, list, or order.',
    content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
  },
}

/** Query parameters shared by the sprite manifest, sheet and stylesheet. Each one is read the same way by all three. */
const SPRITE_LIST_PARAMS = [
  PROVIDER_KEY_PARAM,
  LIST_KEY_PARAM,
  {
    name: 'size',
    in: 'query' as const,
    description: 'Cell size in CSS pixels.',
    schema: { type: 'integer' as const, minimum: 16, maximum: 128, default: 32 },
  },
  {
    name: 'cols',
    in: 'query' as const,
    description: 'Grid columns.',
    schema: { type: 'integer' as const, minimum: 5, maximum: 50, default: 25 },
  },
  {
    name: 'limit',
    in: 'query' as const,
    description: 'Maximum tokens. A request with a plate is cut to 500.',
    schema: { type: 'integer' as const, minimum: 1, maximum: 2000, default: 500 },
  },
  {
    name: 'content',
    in: 'query' as const,
    description: 'content=mixed inlines vector images as data addresses instead of placing them on the grid.',
    schema: { type: 'string' as const, enum: ['mixed'] },
  },
  {
    name: 'chainId',
    in: 'query' as const,
    description: 'Filter to one chain.',
    schema: { type: 'string' as const },
  },
  {
    name: 'scale',
    in: 'query' as const,
    description:
      'Sheet pixels per CSS pixel. 2 draws the sheet at twice the resolution for dense screens; positions and sizes stay in CSS pixels. Any value other than 2 means 1.',
    schema: { type: 'integer' as const, enum: [1, 2], default: 1 },
  },
  {
    name: 'gap',
    in: 'query' as const,
    description:
      'Space between cells, in CSS pixels, so neighbouring logos do not touch and a scaled page cannot bleed one into another. Scaled with the sheet. Any value outside 0 to 32 answers 400.',
    schema: { type: 'integer' as const, minimum: 0, maximum: 32, default: 0 },
  },
  ...PLATE_PARAMS,
]

/** The layout version, pinned by the manifest's addresses. A sheet or stylesheet asked for a stale one answers 409. */
const SPRITE_VERSION_PARAM = {
  name: 'v',
  in: 'query' as const,
  description:
    'The layout version the manifest gave (its version field). Optional. When it no longer matches the current layout the answer is 409, so no client pairs one layout with another sheet.',
  schema: { type: 'string' as const, pattern: '^[0-9a-f]{14}$' },
}

export const openapi = {
  openapi: '3.1.0',
  info: {
    title: 'Gib.Show Assets API',
    version: '1.0.0',
    description:
      'Token metadata, token lists, and token/network images across many blockchains. ' +
      'All chain-id inputs accept both the prefixed identifier form (eip155-369) and the bare numeric form (369). ' +
      'Algorand ARC-25 chain ids 4160 (legacy) and 416001 (MainNet), bare or as eip155-4160 / eip155-416001, are aliases of algorand-283. ' +
      'Responses are aggressively cacheable; image and list bodies carry cache-control headers.',
    license: { name: 'MIT' },
  },
  servers: [{ url: 'https://gib.show' }, { url: 'https://staging.gib.show' }],
  tags: [
    { name: 'Token Endpoints', description: 'Token lists, ranked per-chain tokens, and list discovery.' },
    { name: 'Image Endpoints', description: 'Token and network images with conversion, resizing, and sprite sheets.' },
    { name: 'Networks & Stats', description: 'Supported networks and per-chain token counts.' },
    { name: 'Submissions', description: 'Community list and image submissions.' },
    { name: 'Service', description: 'Health, this definition, and integration plumbing.' },
    { name: 'Account', description: 'Wallet sign-in, the session, and the credit ledger.' },
  ],
  paths: {
    '/health': {
      get: {
        tags: ['Service'],
        summary: 'Readiness probe — 200 once migrations and cache warmup finish, 503 while starting',
        'x-example': '/health',
        responses: {
          '200': {
            description: 'Server ready.',
            content: {
              'application/json': {
                schema: { type: 'object', properties: { status: { type: 'string', const: 'ok' } } },
              },
            },
          },
          '503': {
            description: 'Still starting.',
            content: {
              'application/json': {
                schema: { type: 'object', properties: { status: { type: 'string', const: 'starting' } } },
              },
            },
          },
        },
      },
    },
    '/openapi.json': {
      get: {
        tags: ['Service'],
        summary: 'This OpenAPI 3.1 definition — the source the docs page renders from',
        'x-example': '/openapi.json',
        responses: {
          '200': { description: 'The definition.', content: { 'application/json': { schema: { type: 'object' } } } },
        },
      },
    },
    '/llms.txt': {
      get: {
        tags: ['Service'],
        summary: 'A machine-readable index of the public API and guides, per the llmstxt.org convention',
        'x-example': '/llms.txt',
        responses: {
          '200': {
            description: 'Plain-text index with linked sections.',
            content: { 'text/plain': { schema: { type: 'string' } } },
          },
        },
      },
    },
    '/terms': {
      get: {
        tags: ['Service'],
        summary: 'Terms and attribution — the licence/attribution page every image response links back to',
        'x-example': '/terms',
        responses: {
          '200': { description: 'The terms page.', content: { 'text/markdown': { schema: { type: 'string' } } } },
        },
      },
    },
    '/skills/{filename}': {
      get: {
        tags: ['Service'],
        summary: 'A hand-written guide (api-reference.md, list-management.md, self-hosting.md)',
        'x-example': '/skills/api-reference.md',
        parameters: [
          {
            name: 'filename',
            in: 'path',
            required: true,
            description: 'Guide filename, e.g. api-reference.md.',
            schema: { type: 'string' },
          },
        ],
        responses: {
          '200': { description: 'The guide.', content: { 'text/markdown': { schema: { type: 'string' } } } },
          '404': {
            description: 'Unknown filename.',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
          },
        },
      },
    },
    '/docs': {
      get: {
        tags: ['Service'],
        summary: 'Redirects to the hash-routed documentation page in the interface',
        description:
          'The interface uses a hash router, so this plain path is not itself a page — it redirects to /#/docs.',
        'x-example': '/docs',
        responses: { '302': { description: 'Redirect to /#/docs.' } },
      },
    },
    '/studio': {
      get: {
        tags: ['Service'],
        summary: 'Redirects to the hash-routed token list studio in the interface',
        description:
          'The interface uses a hash router, so this plain path is not itself a page — it redirects to /#/studio.',
        'x-example': '/studio',
        responses: { '302': { description: 'Redirect to /#/studio.' } },
      },
    },
    '/networks': {
      get: {
        tags: ['Networks & Stats'],
        summary: 'All supported networks with chain ids and icon hashes',
        'x-example': '/networks',
        parameters: [REFRESH_QUERY_PARAM],
        security: [{}, { adminBearer: [] }],
        responses: {
          '200': {
            description: 'Network array.',
            content: {
              'application/json': { schema: { type: 'array', items: { $ref: '#/components/schemas/Network' } } },
            },
          },
          '401': REFRESH_UNAUTHORIZED_RESPONSE,
        },
      },
    },
    '/stats': {
      get: {
        tags: ['Networks & Stats'],
        summary: 'Per-chain counts of token addresses that have a usable image',
        'x-example': '/stats',
        parameters: [REFRESH_QUERY_PARAM],
        security: [{}, { adminBearer: [] }],
        responses: {
          '200': {
            description: 'Count per chain.',
            content: {
              'application/json': { schema: { type: 'array', items: { $ref: '#/components/schemas/ChainStat' } } },
            },
          },
          '401': REFRESH_UNAUTHORIZED_RESPONSE,
        },
      },
    },
    '/stats/collection': {
      get: {
        tags: ['Networks & Stats'],
        summary: 'Latest collection pass, and whether the next one is overdue',
        'x-example': '/stats/collection',
        responses: {
          '200': {
            description:
              'The latest finished pass. `overdue` is null when the pass recorded no interval. `ipfs.lists` and `ipfs.images` are null (the step did not run), "failed" (the step threw), or the failure count it reported. Error text is never included.',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    startedAt: { type: 'string', format: 'date-time' },
                    endedAt: { type: 'string', format: 'date-time' },
                    intervalSeconds: { type: ['integer', 'null'] },
                    overdue: { type: ['boolean', 'null'] },
                    crashed: { type: 'boolean' },
                    failedProviders: { type: 'array', items: { type: 'string' } },
                    failureReasons: {
                      type: 'object',
                      description:
                        'Why each failed provider failed, by provider key: `rpc`, `database`, `timeout`, `network`, `invalid response`, `other`, or `http` and the status the source answered. A user-submitted list (`user-*`) has no reason here, and neither does a pass recorded before reasons were kept.',
                      additionalProperties: { type: 'string' },
                    },
                    ipfs: {
                      type: 'object',
                      properties: {
                        lists: { oneOf: [{ type: 'null' }, { type: 'string', enum: ['failed'] }, { type: 'integer' }] },
                        images: {
                          oneOf: [{ type: 'null' }, { type: 'string', enum: ['failed'] }, { type: 'integer' }],
                        },
                      },
                    },
                  },
                },
              },
            },
          },
          '404': { description: 'No collection pass has been recorded yet.' },
        },
      },
    },
    '/list/': {
      get: {
        tags: ['Token Endpoints'],
        summary: 'All available token lists',
        'x-example': '/list/',
        parameters: [
          { name: 'key', in: 'query', description: 'Filter by list slug.', schema: { type: 'string' } },
          { name: 'name', in: 'query', description: 'Filter by list name.', schema: { type: 'string' } },
          { name: 'provider_key', in: 'query', description: 'Filter by provider slug.', schema: { type: 'string' } },
          {
            name: 'chain_id',
            in: 'query',
            description: 'Filter by chain — prefixed form (eip155-369) or bare numeric (369).',
            schema: { type: 'string' },
          },
          { name: 'chain_type', in: 'query', description: 'Filter by chain type.', schema: { type: 'string' } },
          {
            name: 'default',
            in: 'query',
            description: 'Filter to default (true) or non-default (false) lists.',
            schema: { type: 'boolean' },
          },
          { name: 'major', in: 'query', description: 'Filter by major version.', schema: { type: 'integer' } },
          { name: 'minor', in: 'query', description: 'Filter by minor version.', schema: { type: 'integer' } },
          { name: 'patch', in: 'query', description: 'Filter by patch version.', schema: { type: 'integer' } },
        ],
        responses: {
          '200': {
            description: 'List metadata array.',
            content: {
              'application/json': { schema: { type: 'array', items: { $ref: '#/components/schemas/ListInfo' } } },
            },
          },
          '400': {
            description:
              'Invalid filter value — default must be true or false, version filters must be integers, values must be non-empty.',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
          },
        },
      },
    },
    '/list/tokens/{chainId}': {
      get: {
        tags: ['Token Endpoints'],
        summary: 'All deduplicated tokens for a chain, ranked by list priority',
        description:
          'Responses carry cache-control: public, max-age=21600, stale-while-revalidate=86400 ' +
          '(6 hours fresh, 24 hours stale); top chains are kept perpetually warm. ' +
          'Each token carries sources[] showing which lists include it.',
        'x-example': '/list/tokens/eip155-369?limit=20',
        parameters: [
          CHAIN_ID_PARAM,
          {
            name: 'limit',
            in: 'query',
            description:
              'Maximum tokens returned, clamped to [1, 100000]. Non-numeric, zero, and negative values fall back to the default.',
            schema: { type: 'integer', minimum: 1, maximum: 100000, default: 50000 },
          },
          {
            name: 'format',
            in: 'query',
            description:
              'Body encoding. Omit for the default body, an array of token objects. `compact` sends each ' +
              'source name once and each token as an array of values, which is about half the size and ' +
              'parses several times faster. It composes with `limit`. Any other value is refused with 400.',
            schema: { type: 'string', enum: ['compact'] },
          },
          {
            name: 'fields',
            in: 'query',
            description:
              'Only with `format=compact`: a comma-separated subset of address,name,symbol,decimals,logoURI,sources. ' +
              '`address` is required. Rows and the echoed `fields` always follow that canonical order, whatever ' +
              'order was requested. The top-level `sources` array is sent only when `sources` is selected. ' +
              'Omit for every field. Dropping `logoURI` roughly halves the raw size. Refused with 400 when used ' +
              'without `format=compact`, when a name is unknown or repeated, or when `address` is missing.',
            schema: { type: 'string', example: 'address,name,symbol,decimals,sources' },
          },
          REFRESH_QUERY_PARAM,
        ],
        security: [{}, { adminBearer: [] }],
        responses: {
          '200': {
            description: 'Ranked tokens with totals. With `format=compact`, the compact encoding instead.',
            content: {
              'application/json': {
                schema: {
                  oneOf: [
                    { $ref: '#/components/schemas/TokensByChain' },
                    { $ref: '#/components/schemas/TokensByChainCompact' },
                  ],
                },
              },
            },
          },
          '400': {
            description:
              'Missing or syntactically invalid chainId — eip155 references must be numeric; chain 0 is asset-0. ' +
              'Also an unknown `format` value, or an invalid `fields` selection.',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
          },
          '401': REFRESH_UNAUTHORIZED_RESPONSE,
        },
      },
    },
    '/list/merged/{order}': {
      get: {
        tags: ['Token Endpoints'],
        summary: 'Merged token list across providers for one chain, using a named ordering',
        'x-example': '/list/merged/default?chainId=eip155-369',
        parameters: [
          {
            name: 'order',
            in: 'path',
            required: true,
            description: 'Named ordering (e.g. default) or an explicit order id.',
            schema: { type: 'string' },
          },
          {
            ...CHAIN_ID_QUERY_PARAM,
            required: true,
            description:
              'Chain to merge tokens for — prefixed form (eip155-369) or bare numeric (369). ' +
              'Required: the merged ordering query cannot complete across every chain at once.',
          },
          DECIMALS_QUERY_PARAM,
        ],
        responses: {
          ...TOKEN_LIST_RESPONSE,
          '400': {
            description: 'Missing chainId query parameter.',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
          },
        },
      },
    },
    '/list/search': {
      get: {
        tags: ['Token Endpoints'],
        summary: 'Search tokens by name, symbol or address across every chain',
        description:
          'Substring match over token name and symbol, plus exact match on address, ranked by how ' +
          'closely the term matches and then by provider ranking. Results are one entry per token, ' +
          'the same shape the chain-scoped endpoints return.\n\n' +
          'The result set is capped, so this reports whether it was cut (`truncated`) rather than a ' +
          'total it cannot know. Narrow the term or pass chainId rather than paging — there is no ' +
          'offset parameter, because a cap plus an offset would silently skip matches.\n\n' +
          'Ranking is always the default ordering; extensions and decimals filters are not accepted.',
        'x-example': '/list/search?q=usdc&chainId=eip155-369',
        parameters: [
          {
            name: 'q',
            in: 'query' as const,
            required: true,
            description: 'Search term. Between 2 and 64 characters; % and _ are matched literally.',
            schema: { type: 'string' as const },
          },
          {
            ...CHAIN_ID_QUERY_PARAM,
            description:
              'Restrict the search to one chain — prefixed form (eip155-369) or bare numeric (369). ' +
              'Narrows the query itself, not just the results.',
          },
          {
            name: 'limit',
            in: 'query' as const,
            description: 'Maximum tokens to return. Defaults to 100, capped at 1000.',
            schema: { type: 'integer' as const },
          },
        ],
        responses: {
          '200': {
            description: 'Matching tokens, best match first.',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/TokenSearch' } } },
          },
          '400': {
            description: 'Missing q, a term outside the 2–64 character range, or an ambiguous chainId.',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
          },
          '401': REFRESH_UNAUTHORIZED_RESPONSE,
        },
      },
    },
    '/account/nonce': {
      get: {
        tags: ['Account'],
        summary: 'Sign-in nonce',
        description:
          'Issues a one-time nonce for a Sign-In with Ethereum message (EIP-4361). The message must name the returned domain and chain, and must be signed before the nonce expires (five minutes). The nonce works once.',
        'x-example': '/account/nonce',
        responses: {
          '200': { description: 'The nonce, its expiry time, and the domain and chain id the message must name.' },
        },
      },
    },
    '/account/sign-in': {
      post: {
        tags: ['Account'],
        summary: 'Sign in with a wallet',
        description:
          'Checks a signed message and sets an HttpOnly, Secure, SameSite=Lax session cookie. The account is created on first sign-in. A refused message is 401 and says nothing about why.',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['message', 'signature'],
                properties: { message: { type: 'string' }, signature: { type: 'string' } },
              },
            },
          },
        },
        responses: {
          '200': { description: 'Signed in. The session cookie is set.' },
          '400': { description: 'The message or the signature is missing.' },
          '401': {
            description:
              'The message was refused: replayed, expired, for another host or chain, or not signed by its address.',
          },
        },
      },
    },
    '/account/session': {
      get: {
        tags: ['Account'],
        summary: 'Current session',
        description: 'The wallet address of the signed-in session, from the session cookie.',
        'x-example': '/account/session',
        responses: {
          '200': { description: 'The signed-in wallet address.' },
          '401': { description: 'No valid session.' },
        },
      },
    },
    '/account/sign-out': {
      post: {
        tags: ['Account'],
        summary: 'Sign out',
        description: 'Deletes the session and clears the session cookie.',
        responses: {
          '200': { description: 'Signed out. The cookie is cleared.' },
        },
      },
    },
    '/account/ledger': {
      get: {
        tags: ['Account'],
        summary: 'Credit ledger',
        'x-example': '/account/ledger',
        description:
          "The signed-in account's credit balance (micro-dollars) and its ledger rows, newest first. Rows are only ever added.",
        responses: {
          '200': { description: 'The balance and the ledger rows.' },
          '401': { description: 'No valid session.' },
        },
      },
    },
    '/billing/status': {
      get: {
        tags: ['Account'],
        summary: 'Billing settings and prices',
        'x-example': '/billing/status',
        description:
          'Public. Whether top-ups are on, the payment network, the price of one credit in dollars, the monthly price of one pinned contract slot, and the slot caps on stored items and bytes. Prices are placeholders until the owner sets them.',
        responses: {
          '200': { description: 'The billing settings the dashboard shows.' },
        },
      },
    },
    '/account/pins': {
      get: {
        tags: ['Account'],
        summary: 'Pinned contracts of the signed-in account',
        'x-example': '/account/pins',
        description:
          "The contracts this account pinned, with what each stores now and its daily cost in micro-dollars. Only the signed-in account sees its pins. name is the contract's name() read when it was pinned, or null when it had none or the chain could not answer then. Listing makes no chain call. lastInvalidatedAt is null until invalidation exists.",
        responses: {
          '200': { description: 'The pins.' },
          '401': { description: 'No valid session.' },
        },
      },
      post: {
        tags: ['Account'],
        summary: 'Pin a token contract',
        'x-example': '/account/pins',
        description:
          'Pins a contract for the signed-in account, so its item images are stored and served at once. The contract must have an item standard (ERC-721, ERC-1155, and so on). Pinning spends credit and never asks for a payment: the account needs credit for at least one day. A contract already pinned by anyone answers 409. Requests are limited to 10 a minute per account.',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { type: 'object', properties: { chainId: { type: 'integer' }, address: { type: 'string' } } },
            },
          },
        },
        responses: {
          '201': { description: 'The pin.' },
          '400': { description: 'The chain id or address is not acceptable, or the chain is not configured.' },
          '401': { description: 'No valid session.' },
          '409': {
            description:
              'Already pinned (already-pinned), or the balance covers less than one day (insufficient-credit).',
          },
          '422': { description: 'The contract has no item standard (not-a-token-contract).' },
          '429': { description: 'Too many pin requests this minute. Retry-After is 60.' },
          '503': { description: 'The chain could not be read. Nothing was pinned.' },
        },
      },
    },
    '/account/pins/preview': {
      get: {
        tags: ['Account'],
        summary: 'Preview a pin before it is made',
        'x-example': '/account/pins/preview?chainId=1&address=0x0000000000000000000000000000000000000000',
        description:
          'The item standard the contract follows (null when none), its name (null when it has none or the chain cannot answer) and the daily cost of a pin. Nothing is pinned.',
        parameters: [
          { name: 'chainId', in: 'query', required: true, schema: { type: 'integer' } },
          { name: 'address', in: 'query', required: true, schema: { type: 'string' } },
        ],
        responses: {
          '200': { description: 'The standard and the daily cost.' },
          '400': { description: 'The chain id or address is not acceptable, or the chain is not configured.' },
          '401': { description: 'No valid session.' },
          '503': { description: 'The chain could not be read.' },
        },
      },
    },
    '/account/pins/{chainId}/{address}': {
      delete: {
        tags: ['Account'],
        summary: 'Unpin a contract',
        'x-example': '/account/pins/eip155-1/0x0000000000000000000000000000000000000000',
        description:
          "Removes the signed-in account's own pin. Its stored items become hot, so the hot rule applies to them. A contract the owner pinned by hand is not found here.",
        parameters: [
          { name: 'chainId', in: 'path', required: true, schema: { type: 'integer' } },
          { name: 'address', in: 'path', required: true, schema: { type: 'string' } },
        ],
        responses: {
          '204': { description: 'Unpinned.' },
          '400': { description: 'The chain id or address is not acceptable.' },
          '401': { description: 'No valid session.' },
          '404': { description: 'This account does not own a pin on that contract.' },
        },
      },
    },
    '/account/usage': {
      get: {
        tags: ['Account'],
        summary: 'Daily usage and balance',
        'x-example': '/account/usage?days=30',
        description:
          'One entry per UTC day, oldest first, for the last `days` days (1 to 90, default 30): the amount charged that day in micro-dollars, the contracts pinned, the items and bytes stored, and the balance at the end of the day.',
        parameters: [
          { name: 'days', in: 'query', required: false, schema: { type: 'integer', minimum: 1, maximum: 90 } },
        ],
        responses: {
          '200': { description: 'The days.' },
          '400': { description: 'days is not a whole number from 1 to 90.' },
          '401': { description: 'No valid session.' },
        },
      },
    },
    '/billing/top-up': {
      post: {
        tags: ['Account'],
        summary: 'Top up account credit through x402',
        'x-example': '/billing/top-up?amount=5',
        description:
          'Adds credit to the signed-in account. Without a payment the answer is 402 with the payment terms (PAYMENT-REQUIRED header). The wallet signs the payment and sends it again in the PAYMENT-SIGNATURE header; the facilitator settles it and one ledger row is written, unless that chain and transaction hash were already credited. The credit goes to the signed-in account, not to the paying wallet. Amounts are whole cents from 1 to 1000 dollars.',
        parameters: [
          {
            name: 'amount',
            in: 'query',
            required: true,
            description: 'Dollars to add, from 1 to 1000, with at most two decimal places.',
            schema: { type: 'string' },
          },
        ],
        responses: {
          '200': { description: 'Payment settled. credited is false when this payment was already credited.' },
          '400': { description: 'The amount is not acceptable.' },
          '401': { description: 'No valid session. Refused before any payment is asked for.' },
          '402': { description: 'Payment required, or the payment was refused or not settled.' },
          '500': { description: 'The route has no price.' },
          '503': { description: 'Billing is off, or the payment service cannot be reached.' },
        },
      },
    },
    '/ipfs/{cid}': {
      get: {
        tags: ['Token Endpoints'],
        summary: 'Content published to IPFS by this server',
        description:
          'Serves bytes this server pinned to IPFS (a token list snapshot). Only content this server published is served; any other content identifier is a 404. The bytes never change for a given identifier, so the response may be kept for a year.',
        'x-example': '/ipfs/bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi',
        parameters: [
          {
            name: 'cid',
            in: 'path',
            required: true,
            description: 'An IPFS content identifier (CIDv1 in base32, or CIDv0).',
            schema: { type: 'string' },
          },
        ],
        responses: {
          '200': { description: 'The published bytes. A list snapshot is application/json.' },
          '400': { description: 'The value is not an IPFS content identifier.' },
          '404': { description: 'This server has not published that content identifier.' },
          '500': { description: 'The stored bytes do not match their digest.' },
        },
      },
    },
    '/list/{providerKey}/{listKey}/ipfs': {
      get: {
        tags: ['Token Endpoints'],
        summary: 'Where a token list can be read on IPFS',
        description:
          'Names the newest pinned IPFS snapshot of a list, its ipfs:// address, public gateway addresses, and the two newest older pinned snapshots (`previous`). The `notice` field names the pinned NOTICE file that lists the source and licence of every published logo, or is null when none is pinned. A list that was never published to IPFS is a 404.',
        'x-example': '/list/pulsex/extended/ipfs',
        parameters: [PROVIDER_KEY_PARAM, LIST_KEY_PARAM],
        responses: {
          '200': { description: 'The IPFS index of the list.' },
          '404': { description: 'The list is not served, or has no pinned IPFS snapshot.' },
        },
      },
    },
    '/list/{providerKey}': {
      get: {
        tags: ['Token Endpoints'],
        summary: "A provider's default token list (listKey omitted)",
        'x-example': '/list/pulsex',
        parameters: [PROVIDER_KEY_PARAM, CHAIN_ID_QUERY_PARAM, DECIMALS_QUERY_PARAM, EXTENSIONS_PARAM],
        responses: TOKEN_LIST_RESPONSE,
      },
    },
    '/list/{providerKey}/{listKey}': {
      get: {
        tags: ['Token Endpoints'],
        summary: 'A specific provider token list',
        description: 'Omitting the listKey segment (/list/{providerKey}) returns the provider default list.',
        'x-example': '/list/pulsex/extended?chainId=eip155-369',
        parameters: [
          PROVIDER_KEY_PARAM,
          LIST_KEY_PARAM,
          CHAIN_ID_QUERY_PARAM,
          DECIMALS_QUERY_PARAM,
          EXTENSIONS_PARAM,
          LOGO_ADDRESSES_QUERY_PARAM,
        ],
        responses: TOKEN_LIST_RESPONSE,
      },
    },
    '/list/{providerKey}/{listKey}/{version}': {
      get: {
        tags: ['Token Endpoints'],
        summary: 'A specific versioned token list',
        'x-example': '/list/pulsex/extended/1.0.0',
        parameters: [
          PROVIDER_KEY_PARAM,
          LIST_KEY_PARAM,
          {
            name: 'version',
            in: 'path',
            required: true,
            description: 'Semantic version (e.g. 1.0.0).',
            schema: { type: 'string' },
          },
          CHAIN_ID_QUERY_PARAM,
          DECIMALS_QUERY_PARAM,
          EXTENSIONS_PARAM,
          LOGO_ADDRESSES_QUERY_PARAM,
        ],
        responses: TOKEN_LIST_RESPONSE,
      },
    },
    '/image/item-chains': {
      get: {
        tags: ['Image Endpoints'],
        summary: 'Chains item pictures can be read on',
        'x-example': '/image/item-chains',
        description:
          'Every chain viem knows, so any EVM chain with an item standard can be read. Chains that valve.city serves come first, in a fixed order; the rest follow by name. Each entry gives the chain id, its name and whether it is a testnet. Nothing is probed per request.',
        responses: {
          '200': {
            description: 'The chains, in order.',
            content: {
              'application/json': {
                schema: {
                  type: 'array',
                  items: {
                    type: 'object',
                    properties: {
                      id: { type: 'integer' },
                      name: { type: 'string' },
                      testnet: { type: 'boolean' },
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
    '/image/{chainId}': {
      get: {
        tags: ['Image Endpoints'],
        summary: 'Network / chain icon',
        description:
          'Resize and format-conversion query parameters work here too. A path extension on this route ' +
          'is a SOURCE filter, not a conversion: /image/eip155-369.png serves only a png source, and ' +
          '/image/eip155-369.webp responds 404 when no webp source exists — the opposite of the token ' +
          '.{ext} route, where the extension converts the output. A bare numeric chainId is resolved ' +
          'against the chain identifiers this service actually stores, so a number one namespace shares ' +
          'with another can still resolve to the populated one. Every success response carries ' +
          'x-resolved-chain, naming the identifier it resolved to in prefixed form (eip155-369), so a ' +
          'caller can tell an exact match from a best guess. Algorand ARC-25 ids (4160, 416001) report algorand-283.',
        'x-example': '/image/eip155-369',
        parameters: [CHAIN_ID_PARAM, MODE_PARAM, IMAGE_FILTER_PARAMS[0], ...RESIZE_PARAMS],
        responses: {
          ...IMAGE_RESPONSE,
          '200': {
            ...IMAGE_RESPONSE['200'],
            description: `${IMAGE_RESPONSE['200'].description} x-resolved-chain (see the operation description).`,
          },
          ...REDIRECT_RESPONSE,
        },
      },
    },
    '/image/{chainId}/{address}/{tokenNumber}': {
      get: {
        tags: ['Image Endpoints'],
        summary: 'Picture of one item of an ERC-721 or ERC-1155 contract',
        description:
          'Reads tokenURI (ERC-721) or uri (ERC-1155) on chain, follows the metadata to its picture, and sends the sanitized picture. Data addresses are decoded in place. The picture is kept for five minutes, not forever, because on-chain art can change. Answers that are not a picture (404) are kept for ten minutes. Rate limited per item and per caller.',
        'x-example': '/image/eip155-1/0xC36442b4a4522E871399CD717aBDD847Ab11FE88/1',
        parameters: [
          CHAIN_ID_PARAM,
          ADDRESS_PARAM,
          {
            name: 'tokenNumber',
            in: 'path',
            required: true,
            description: 'Unsigned 256-bit decimal token number, no sign and no leading zeros.',
            schema: { type: 'string', pattern: '^(0|[1-9][0-9]*)$' },
          },
        ],
        responses: {
          '200': { description: 'The item picture, with its media type.' },
          '400': { description: 'The address or token number is malformed.' },
          '404': {
            description: 'The contract is not an item contract, the token does not exist, or its picture was refused.',
          },
          '429': { description: 'Too many requests for this item or from this caller. Retry after 60 seconds.' },
          '503': { description: 'The chain or the picture could not be read right now. Retry after the time given.' },
        },
      },
    },
    '/image/solana-501/{mint}/item': {
      get: {
        tags: ['Image Endpoints'],
        summary: 'Picture of one Solana NFT, from the metadata of its mint',
        description:
          'Reads the metadata address of the mint (its Token-2022 metadata extension, else its Metaplex metadata account) through SOLANA_RPC_URL, follows the metadata document to its picture, and sends the sanitized picture. A mint is one item, so there is no token number. The picture is kept for five minutes. Answers that are not a picture (404) are kept for ten minutes. Rate limited per item and per caller.',
        'x-example': '/image/solana-501/EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v/item',
        parameters: [
          {
            name: 'mint',
            in: 'path',
            required: true,
            description: 'Base58 mint address, 32 bytes (a Solana token mint).',
            schema: { type: 'string' },
          },
        ],
        responses: {
          '200': { description: 'The item picture, with its media type.' },
          '400': { description: 'The mint is not a 32-byte base58 address.' },
          '404': { description: 'The mint names no metadata, or its picture was refused.' },
          '429': { description: 'Too many requests for this item or from this caller. Retry after 60 seconds.' },
          '503': { description: 'The RPC or the picture could not be read right now. Retry after the time given.' },
        },
      },
    },
    '/image/{chainId}/{address}': {
      get: {
        tags: ['Image Endpoints'],
        summary: 'Token image, priority-ordered by list ranking',
        'x-example': '/image/eip155-369/0xA1077a294dDE1B09bB078844df40758a5D0f9a27?w=64&h=64&as=webp',
        parameters: [CHAIN_ID_PARAM, ADDRESS_PARAM, ...IMAGE_FILTER_PARAMS, ...RESIZE_PARAMS],
        responses: {
          ...IMAGE_RESPONSE,
          ...REDIRECT_RESPONSE,
        },
      },
    },
    '/image/{chainId}/{address}.{ext}': {
      get: {
        tags: ['Image Endpoints'],
        summary: 'Token image converted to a specific format via path extension',
        description:
          'The extension converts the output, equivalent to ?as=. Requesting .svg when the token has ' +
          'no SVG source responds 404; extensions outside the supported set (e.g. .bmp) respond 406.',
        'x-example': '/image/eip155-369/0xA1077a294dDE1B09bB078844df40758a5D0f9a27.webp',
        parameters: [
          CHAIN_ID_PARAM,
          ADDRESS_PARAM,
          {
            name: 'ext',
            in: 'path',
            required: true,
            description: 'Output format. SVG output requires an SVG source.',
            schema: { type: 'string', enum: ['png', 'webp', 'jpg', 'avif', 'svg'] },
          },
          ...PLATE_PARAMS,
        ],
        responses: {
          ...IMAGE_RESPONSE,
          '406': {
            description: 'Unsupported output extension (e.g. .bmp).',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
          },
        },
      },
    },
    '/image/{order}/{chainId}/{address}': {
      get: {
        tags: ['Image Endpoints'],
        summary: 'Token image with an explicit provider ordering',
        description: 'An unknown order name silently falls back to the default ordering.',
        'x-example': '/image/default/eip155-369/0xA1077a294dDE1B09bB078844df40758a5D0f9a27',
        parameters: [
          {
            name: 'order',
            in: 'path',
            required: true,
            description: 'Named ordering (e.g. default) or order id.',
            schema: { type: 'string' },
          },
          CHAIN_ID_PARAM,
          ADDRESS_PARAM,
          ...IMAGE_FILTER_PARAMS,
          ...RESIZE_PARAMS,
        ],
        responses: {
          ...IMAGE_RESPONSE,
          ...REDIRECT_RESPONSE,
        },
      },
    },
    '/image/fallback/{order}/{chainId}/{address}': {
      get: {
        tags: ['Image Endpoints'],
        summary: 'Ordered image lookup that falls back to unordered',
        'x-example': '/image/fallback/default/eip155-369/0xA1077a294dDE1B09bB078844df40758a5D0f9a27',
        parameters: [
          {
            name: 'order',
            in: 'path',
            required: true,
            description: 'Named ordering tried first.',
            schema: { type: 'string' },
          },
          CHAIN_ID_PARAM,
          ADDRESS_PARAM,
          ...IMAGE_FILTER_PARAMS,
          ...RESIZE_PARAMS,
        ],
        responses: {
          ...IMAGE_RESPONSE,
          ...REDIRECT_RESPONSE,
        },
      },
    },
    '/image/direct/{imageHash}': {
      get: {
        tags: ['Image Endpoints'],
        summary: 'Image by content hash — content-addressed access',
        description:
          'The hash in the path names one download, so the response at a given address does not change ' +
          'for a raster image — a resized or transcoded variant of it is equally fixed. Because of ' +
          'that, a raster image here has a year-long cache: cache-control: public, max-age=31536000, ' +
          'immutable, in place of the shorter, configured lifetime every other route serves. A vector ' +
          'image (a stored .svg) gets the ordinary lifetime instead, because the operator command ' +
          '`images resanitize` can rewrite its bytes under the same address when the sanitizer is fixed. ' +
          'Callers making many requests for the same set of images should cache through this route rather ' +
          'than re-fetching by chain and address.',
        'x-example': '/image/direct/048d63e01bc0c7079394113db00275c0001b679cd7b8749d17ee87c2efb32a78',
        parameters: [
          {
            name: 'imageHash',
            in: 'path',
            required: true,
            description:
              'Content hash from list/token logoURI fields. A bare hash serves the stored image; ' +
              'an extension suffix (e.g. {hash}.svg) is a source filter — 404 when the stored ' +
              'image is not of that type.',
            schema: { type: 'string' },
          },
          ...RESIZE_PARAMS,
        ],
        responses: {
          ...IMAGE_RESPONSE,
          '200': {
            ...IMAGE_RESPONSE['200'],
            description: `${IMAGE_RESPONSE['200'].description} cache-control: public, max-age=31536000, immutable for a raster image; the ordinary lifetime for a vector image.`,
          },
        },
      },
    },
    '/image/': {
      get: {
        tags: ['Image Endpoints'],
        summary: 'Batch lookup — first match across repeated i= candidates',
        'x-example': '/image/?i=eip155-369/0xA1077a294dDE1B09bB078844df40758a5D0f9a27',
        parameters: [
          {
            name: 'i',
            in: 'query',
            required: true,
            description:
              'Candidate as chainId/address, optionally chainId/address/{orderId} where the third ' +
              'segment must be a 64-character hex order id — named orders (e.g. default) are ' +
              'rejected with 406. A bare chainId candidate (no address) serves that network icon. ' +
              'Repeatable; first hit wins.',
            schema: { type: 'string' },
          },
          ...IMAGE_FILTER_PARAMS,
          ...RESIZE_PARAMS,
        ],
        responses: {
          ...IMAGE_RESPONSE,
          ...REDIRECT_RESPONSE,
          '406': {
            description: 'Invalid candidate, or a third segment that is not a 64-character hex order id.',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
          },
        },
      },
    },
    '/sprite/{providerKey}/{listKey}': {
      get: {
        tags: ['Image Endpoints'],
        summary: 'Sprite sheet manifest (JSON) for a token list',
        'x-example': '/sprite/pulsex/extended?size=32&cols=10&limit=20',
        parameters: SPRITE_LIST_PARAMS,
        responses: {
          '200': {
            description:
              'Manifest mapping token keys to grid coordinates (or inline data addresses). Its spriteUrl and stylesheetUrl both carry the layout version. Kept five minutes.',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/SpriteManifest' } } },
          },
          '400': {
            description: 'A gap, plate colour, shape or tone that is not valid.',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
          },
          '404': {
            description: 'Unknown provider or list.',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
          },
        },
      },
    },
    '/sprite/{providerKey}/{listKey}/sheet': {
      get: {
        tags: ['Image Endpoints'],
        summary: 'Rendered sprite sheet image (WebP) — same parameters as the manifest',
        'x-example': '/sprite/pulsex/extended/sheet?size=32&cols=10&limit=20',
        parameters: [...SPRITE_LIST_PARAMS, SPRITE_VERSION_PARAM],
        responses: {
          '200': {
            description:
              'WebP sheet with x-sprite-* metadata headers, including x-sprite-version. Kept a day when pinned by v, and five minutes otherwise.',
            content: { 'image/webp': { schema: { type: 'string', format: 'binary' } } },
          },
          '204': { description: 'No raster tokens to render.' },
          '400': {
            description: 'A gap, plate colour, shape or tone that is not valid.',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
          },
          '404': {
            description: 'Unknown provider or list.',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
          },
          '429': {
            description:
              'This caller, or every caller together, has spent the sheet budget for the window. A sheet costs one unit per cell drawn (two for a plated cell), and the budget is spent only when a sheet is actually drawn. Retry-After says when it renews, in seconds, and the answer is never cached.',
            headers: { 'Retry-After': { schema: { type: 'integer' } } },
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
          },
          '503': {
            description:
              'Too many sheets are being drawn at once. Retry-After says how long to wait, in seconds, and the answer is never cached.',
            headers: { 'Retry-After': { schema: { type: 'integer' } } },
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
          },
          '409': {
            description:
              'The layout named by v is no longer current. Read the manifest again. The answer is never a redirect, which would pair one layout with another sheet.',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
          },
        },
      },
    },
    '/sprite/{providerKey}/{listKey}/sheet.css': {
      get: {
        tags: ['Image Endpoints'],
        summary: 'Stylesheet for a token list: one class per token, with its cell position',
        description:
          'Each token has a class `gib-<chain>-<address>` (case kept, uppercase letters escaped as `_` and a letter). ' +
          'Apply it with the scope class `gibsheet-…` the list computes, which the software development kit returns from getSpriteScopeClass. ' +
          'The scope class sets the box and the picture; the token class sets the position, or a vector picture for content=mixed.',
        'x-example': '/sprite/pulsex/extended/sheet.css?size=32&cols=10&limit=20',
        parameters: [...SPRITE_LIST_PARAMS, SPRITE_VERSION_PARAM],
        responses: {
          '200': {
            description: 'A cascading stylesheet (text/css). Marked nosniff.',
            content: { 'text/css': { schema: { type: 'string' } } },
          },
          '400': {
            description: 'A gap, plate colour, shape or tone that is not valid.',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
          },
          '404': {
            description: 'Unknown provider or list.',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
          },
          '409': {
            description: 'The layout named by v is no longer current. Read the manifest again.',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
          },
        },
      },
    },
    '/api/lists/submit': {
      post: {
        tags: ['Submissions'],
        summary: 'Submit a token list URL for inclusion',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['url', 'name', 'submittedBy'],
                properties: {
                  url: { type: 'string', description: 'URL serving a Uniswap-style token list JSON.' },
                  name: { type: 'string' },
                  submittedBy: { type: 'string' },
                  description: { type: 'string' },
                },
              },
            },
          },
        },
        responses: {
          '201': {
            description:
              'Submission accepted (new submissions start pending). Resubmitting an existing URL updates ' +
              'name/description/submittedBy and returns the existing status (it is not reset to pending).',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    id: { type: 'string' },
                    status: { type: 'string' },
                    providerKey: { type: 'string' },
                    listKey: { type: 'string' },
                  },
                },
              },
            },
          },
          '400': {
            description: 'Missing fields, disallowed URL (non-http(s) or private address), or not a token list.',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
          },
        },
      },
    },
    '/api/lists/submissions': {
      get: {
        tags: ['Submissions'],
        summary: 'List submissions, optionally filtered by status',
        'x-example': '/api/lists/submissions?status=approved',
        parameters: [{ name: 'status', in: 'query', description: 'Filter by status.', schema: { type: 'string' } }],
        responses: {
          '200': {
            description: 'Submission array.',
            content: {
              'application/json': { schema: { type: 'array', items: { $ref: '#/components/schemas/Submission' } } },
            },
          },
        },
      },
    },
    '/api/lists/submissions/approved': {
      get: {
        tags: ['Submissions'],
        summary: 'Approved submissions feed for the collector (admin token required)',
        description:
          'Returns approved submissions mapped for the collection pipeline. Side effect: auto-mode image ' +
          'transitions (auto→save/link based on subscriber count and access recency) are persisted to the ' +
          'database during this request.',
        'x-example': '/api/lists/submissions/approved',
        security: [{ adminBearer: [] }],
        responses: {
          '200': {
            description: 'Approved submissions mapped for the collector.',
            content: {
              'application/json': {
                schema: {
                  type: 'array',
                  items: {
                    type: 'object',
                    properties: {
                      url: { type: 'string' },
                      providerKey: { type: 'string' },
                      listKey: { type: 'string' },
                      imageMode: { type: 'string', enum: ['link', 'save'] },
                      lastContentHash: { type: ['string', 'null'] },
                    },
                  },
                },
              },
            },
          },
          '401': {
            description: 'Missing or invalid admin bearer token (401 also when ADMIN_TOKEN is unset).',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
          },
        },
      },
    },
    '/api/lists/submissions/{id}': {
      patch: {
        tags: ['Submissions'],
        summary: 'Update a submission status / image mode (admin token required)',
        security: [{ adminBearer: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  status: { type: 'string', enum: ['pending', 'approved', 'rejected', 'stale'] },
                  imageMode: { type: 'string', enum: ['link', 'save', 'auto'] },
                },
              },
            },
          },
        },
        responses: {
          '200': {
            description: 'Updated submission.',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Submission' } } },
          },
          '400': {
            description: 'No recognized fields to update, or a status/imageMode value outside the allowed enums.',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
          },
          '401': {
            description: 'Missing or invalid admin bearer token (401 also when ADMIN_TOKEN is unset).',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
          },
          '404': {
            description: 'Submission not found.',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
          },
        },
      },
    },
    '/api/images/submit': {
      post: {
        tags: ['Submissions'],
        summary: 'Submit a token image as a base64 data URI (max 512KB)',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['chainId', 'address', 'image', 'submittedBy'],
                properties: {
                  chainId: { type: 'string', description: 'Prefixed or bare chain id.' },
                  address: { type: 'string' },
                  image: { type: 'string', description: 'data:image/...;base64,... (max 512KB)' },
                  submittedBy: { type: 'string' },
                },
              },
            },
          },
        },
        responses: {
          '201': {
            description: 'Stored image.',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: { imageHash: { type: 'string' }, imageUrl: { type: 'string' } },
                },
              },
            },
          },
          '400': {
            description:
              'Missing fields, invalid data URI, decoded image over the 512 KB limit, an unrecognized format, or an image that cannot be cleaned. Gib re-encodes PNG, JPEG, GIF, WebP and AVIF and sanitizes SVG; it refuses any other raster format (APNG, BMP, TIFF, ICO), an undecodable raster and a malformed SVG.',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
          },
          '413': {
            description:
              'Request body exceeds the 1 MB JSON parser limit (the decoded image limit itself is 512 KB; ' +
              'base64 encoding inflates payloads by about a third).',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
          },
        },
      },
    },
    '/api/github/token': {
      post: {
        tags: ['Service'],
        summary: 'GitHub OAuth code-for-token exchange proxy (used by the studio publish flow)',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { type: 'object', required: ['code'], properties: { code: { type: 'string' } } },
            },
          },
        },
        responses: {
          '200': {
            description: 'Access token.',
            content: {
              'application/json': { schema: { type: 'object', properties: { access_token: { type: 'string' } } } },
            },
          },
          '400': {
            description: 'Missing code or exchange rejected.',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
          },
          '502': {
            description:
              'GitHub responded with a non-OK status, or the exchange request to GitHub failed ' +
              '(network error). Details are logged server-side, not returned.',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
          },
          '503': {
            description: 'OAuth not configured on this deployment.',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
          },
        },
      },
    },
  },
  components: {
    schemas: {
      Error: {
        type: 'object',
        properties: { error: { type: 'string' } },
      },
      Token: {
        type: 'object',
        properties: {
          chainId: {
            type: 'integer',
            description:
              'Bare numeric chain id (token-list standard). Ambiguous across namespaces — 501 is ' +
              'both Solana and any eip155 chain numbered 501 — so read chainIdentifier when the ' +
              'namespace matters.',
          },
          chainIdentifier: {
            type: 'string',
            description:
              'Full CAIP-2 identifier the token is stored under (eip155-369, solana-501). Always ' +
              'present on served tokens; it is what disambiguates chainId.',
          },
          address: { type: 'string' },
          name: { type: 'string' },
          symbol: { type: 'string' },
          decimals: { type: 'integer' },
          logoURI: { type: 'string' },
          sources: {
            type: 'array',
            items: { type: 'string' },
            description: 'provider/list keys that include this token, priority order.',
          },
          extensions: { type: 'object', description: 'Present when requested via ?extensions=.' },
        },
      },
      TokenList: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          logoURI: { type: ['string', 'null'], description: 'List logo; null for merged lists.' },
          timestamp: { type: 'string', format: 'date-time' },
          version: {
            type: 'object',
            properties: { major: { type: 'integer' }, minor: { type: 'integer' }, patch: { type: 'integer' } },
          },
          tokens: { type: 'array', items: { $ref: '#/components/schemas/Token' } },
        },
      },
      TokensByChain: {
        type: 'object',
        properties: {
          chainId: { type: 'integer', description: 'Bare numeric chain id.' },
          chainIdentifier: { type: 'string', description: 'Prefixed identifier (eip155-369).' },
          total: { type: 'integer' },
          tokens: { type: 'array', items: { $ref: '#/components/schemas/Token' } },
        },
      },
      TokensByChainCompact: {
        type: 'object',
        description:
          'Compact encoding of TokensByChain (`?format=compact`). Decode row r as an object by pairing ' +
          '`fields[i]` with `r[i]`, then replace each integer in the `sources` value with `sources[index]`. ' +
          'The `fields` array lists only the selected fields (see the `fields` query parameter). ' +
          'Every row shares the response `chainId` and `chainIdentifier`. An empty sources array means the ' +
          'default body has no `sources` property for that token.',
        properties: {
          chainId: { type: 'integer', description: 'Bare numeric chain id, shared by every row.' },
          chainIdentifier: { type: 'string', description: 'Prefixed identifier (eip155-369), shared by every row.' },
          total: { type: 'integer' },
          format: { type: 'string', enum: ['compact'] },
          fields: {
            type: 'array',
            items: { type: 'string' },
            example: ['address', 'name', 'symbol', 'decimals', 'logoURI', 'sources'],
            description:
              'Name of each position in a token row: address (lowercase string), name (string), symbol ' +
              '(string), decimals (integer), logoURI (complete URL, as in the default body), sources ' +
              '(integer indexes into the `sources` array below).',
          },
          sources: {
            type: 'array',
            items: { type: 'string' },
            description:
              'Each distinct source (provider/list) once. Rows refer to entries by index. ' +
              'Absent when `sources` is not among the requested `fields`.',
          },
          tokens: {
            type: 'array',
            items: { type: 'array', items: {}, description: 'Values in the order given by `fields`.' },
          },
        },
      },
      TokenSearch: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'The term as searched, trimmed.' },
          chainIdentifier: {
            type: 'string',
            description: 'Present only when the search was scoped to one chain (eip155-369).',
          },
          truncated: {
            type: 'boolean',
            description:
              'True when more tokens matched than were returned. There is no total: the query stops ' +
              'at the candidate cap, so a count past that point is not known.',
          },
          tokens: { type: 'array', items: { $ref: '#/components/schemas/Token' } },
        },
      },
      ListInfo: {
        type: 'object',
        properties: {
          key: { type: 'string' },
          name: { type: 'string' },
          description: { type: 'string' },
          default: { type: 'boolean' },
          providerKey: { type: 'string' },
          chainId: { type: 'string', description: 'Prefixed identifier (eip155-369).' },
          chainType: { type: 'string', description: 'Chain family (e.g. evm).' },
          major: { type: 'integer' },
          minor: { type: 'integer' },
          patch: { type: 'integer' },
        },
      },
      Network: {
        type: 'object',
        properties: {
          networkId: { type: 'string' },
          type: { type: 'string' },
          chainId: { type: 'string', description: 'Bare chain id as a string.' },
          chainIdentifier: { type: 'string', description: 'Prefixed identifier (eip155-1).' },
          name: {
            type: ['string', 'null'],
            description:
              'Display name from the ethereum-lists registry ("Ethereum Mainnet"). Null when no collector had a name for the chain; clients should fall back to their own map.',
          },
          title: {
            type: ['string', 'null'],
            description:
              'The registry\'s longer prose label ("Ethereum Testnet Sepolia"), on the ~11% of chains that ship one. Not a display field — use name. Provided because the registry publishes no testnet flag, and a testnet named after a codename ("Adiri") states what it is only here.',
          },
          imageHash: { type: ['string', 'null'] },
        },
      },
      ChainStat: {
        type: 'object',
        properties: {
          chainId: { type: 'string', description: 'Bare chain id as a string.' },
          chainIdentifier: { type: 'string' },
          count: { type: 'integer' },
        },
      },
      SpriteManifest: {
        type: 'object',
        properties: {
          spriteUrl: { type: 'string', description: 'Sheet address, pinned to the layout version.' },
          stylesheetUrl: { type: 'string', description: 'Stylesheet address for the same layout.' },
          version: {
            type: 'string',
            description: 'Layout version. Changes when a token moves or the gap or plate changes.',
          },
          scale: { type: 'integer', enum: [1, 2] },
          gap: { type: 'integer', description: 'Space between cells, in CSS pixels.' },
          plate: { type: ['object', 'null'], description: 'The plate behind each cell, or null.' },
          size: { type: 'integer' },
          cols: { type: 'integer' },
          rows: { type: 'integer' },
          rasterCount: { type: 'integer' },
          svgCount: { type: 'integer' },
          count: { type: 'integer' },
          tokens: {
            type: 'object',
            description: 'chainId-address → [col, row] grid coordinates, or an inline SVG data URI when content=mixed.',
          },
        },
      },
      Submission: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          url: { type: 'string' },
          name: { type: 'string' },
          description: { type: 'string' },
          submittedBy: { type: 'string' },
          status: { type: 'string', enum: ['pending', 'approved', 'rejected', 'stale'] },
          providerKey: { type: 'string' },
          listKey: { type: 'string' },
          imageMode: { type: 'string', enum: ['link', 'save', 'auto'] },
          failCount: { type: 'integer' },
          subscriberCount: { type: 'integer' },
          lastFetchedAt: { type: ['string', 'null'], format: 'date-time' },
          createdAt: { type: 'string', format: 'date-time' },
        },
      },
    },
    securitySchemes: {
      adminBearer: {
        type: 'http',
        scheme: 'bearer',
        description: 'Admin token (ADMIN_TOKEN environment variable on the server) for moderation endpoints.',
      },
    },
  },
} as const

export type OpenApiDocument = typeof openapi
