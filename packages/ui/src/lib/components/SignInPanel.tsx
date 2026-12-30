import { useEffect, useState } from 'react'
import { decodePicture } from '../utils/decode-picture'
import { loadPictures } from '../utils/load-pictures'
import {
  beginSwap,
  finishSwap,
  FADE_MS,
  initialTiles,
  startMosaicMotion,
  tileCountFor,
  TILE_COUNT,
  type MosaicMotion,
  type TileLayers,
} from '../utils/mosaic-motion'

/** What the sign-in panel shows: whether the wallet is being asked, and any error from the last try. */
export type SignInPanelProps = {
  pending: boolean
  error: string | null
  onSignIn: () => void
}

/** The origin the mosaic pictures come from. Absolute, so the signed-out page shows the same pictures on any host. */
const IMAGE_ORIGIN = 'https://gib.show'

/** How the grid changes. `wave` sweeps a change left to right every few seconds; `scattered` changes one tile at a time. */
export const MOSAIC_MOTION: MosaicMotion = 'wave'

/** The query that asks the system for less motion. */
const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)'

/**
 * The non-fungible token collections the mosaic shows, all on Ethereum, all square pictures. Moonbirds is left out
 * because its contract publishes no metadata, and Uniswap positions because their tall cards crop to a black square.
 */
const MOSAIC_ADDRESSES = [
  '0xED5AF388653567Af2F388E6224dC7C4b3241C544',
  '0xBd3531dA5CF5857e7CfAA92426877b022e612cf8',
  '0xBC4CA0EdA7647A8aB7C2061c2E118A18a936f13D',
  '0x8a90CAb2b38dba80c64b7734e58Ee1dB38B8992e',
  '0x5Af0D9827E0c53E4799BB226655A1de152A425a5',
] as const

/** The item numbers offered per collection. Only the pictures that decode join the grid. */
const ITEM_NUMBERS = [1, 2, 3, 4] as const

/** Every picture the grid may show, before the browser has checked it. */
const MOSAIC_PICTURES: readonly string[] = MOSAIC_ADDRESSES.flatMap((address) =>
  ITEM_NUMBERS.map((item) => `${IMAGE_ORIGIN}/image/1/${address}/${item}`),
)

/**
 * Whether the page may move on its own. Reduced motion, or a browser with no media query support, keeps the grid still.
 *
 * @returns True when the tiles may change.
 */
export function useMotionAllowed(): boolean {
  const [allowed, setAllowed] = useState(false)
  useEffect(() => {
    const reduced = window.matchMedia?.(REDUCED_MOTION_QUERY)?.matches
    setAllowed(reduced === false)
  }, [])
  return allowed
}

/**
 * Loads the candidate pictures a few at a time and keeps those that decode, in their order. The grid starts as soon as
 * it can be filled, and the rest join the pool when every check has ended.
 *
 * @returns The pictures that loaded. Empty until enough have loaded or every check has ended.
 */
function useLoadedPictures(): readonly string[] {
  const [loaded, setLoaded] = useState<readonly string[]>([])
  useEffect(() => {
    let cancelled = false
    void loadPictures({
      sources: MOSAIC_PICTURES,
      check: decodePicture,
      enough: TILE_COUNT,
      report: setLoaded,
      isCancelled: () => cancelled,
    })
    return () => {
      cancelled = true
    }
  }, [])
  return loaded
}

/**
 * The picture index each tile shows. Each change moves one tile to a picture no other tile shows. Nothing moves unless
 * `animate` is true.
 *
 * @param animate - Whether the grid may move.
 * @param loaded - The pictures that loaded.
 * @returns The picture index of each tile.
 */
function useMosaicTiles(animate: boolean, loaded: readonly string[]): readonly number[] {
  const [tiles, setTiles] = useState<readonly number[]>([])
  useEffect(() => {
    // When more pictures join a full grid, the tiles keep what they show; only the pool the waves draw from grows.
    setTiles((shown) => (shown.length === tileCountFor(loaded.length) ? shown : initialTiles(loaded.length)))
  }, [loaded])
  useEffect(() => {
    if (!animate) return undefined
    return startMosaicMotion({
      motion: MOSAIC_MOTION,
      poolSize: loaded.length,
      tileCount: tileCountFor(loaded.length),
      update: setTiles,
      random: Math.random,
    })
  }, [animate, loaded])
  return tiles
}

/**
 * One tile of the grid. The picture on show stays opaque. A new picture is decoded first; once it decodes, it rises
 * over the shown one, and then it becomes the one on show. A picture that will not decode is skipped.
 *
 * @param props.src - The picture the tile should show.
 */
function MosaicTile({ src }: { src: string }) {
  const [layers, setLayers] = useState<TileLayers>({ shown: src, incoming: null })
  useEffect(() => {
    void decodePicture(src).then((ready) => {
      if (ready) setLayers((current) => beginSwap(current, src))
    })
  }, [src])
  useEffect(() => {
    if (layers.incoming === null) return undefined
    const timer = setTimeout(() => setLayers(finishSwap), FADE_MS)
    return () => clearTimeout(timer)
  }, [layers.incoming])
  return (
    <span className="relative aspect-square overflow-hidden rounded-lg bg-surface-control">
      <TilePicture src={layers.shown} rising={false} />
      {layers.incoming !== null && <TilePicture key={layers.incoming} src={layers.incoming} rising />}
    </span>
  )
}

/**
 * One picture layer of a tile. A picture that fails to load is removed, leaving the tile's plain background.
 *
 * @param props.src - The absolute item-picture address.
 * @param props.rising - Whether this layer is the new picture rising over the shown one.
 */
function TilePicture({ src, rising }: { src: string; rising: boolean }) {
  const [failed, setFailed] = useState(false)
  if (failed) return null
  return (
    <img
      src={src}
      alt=""
      loading="lazy"
      onError={() => setFailed(true)}
      className={`absolute inset-0 size-full object-cover ${rising ? 'animate-[mosaic-rise_450ms_ease-out_both]' : ''}`}
    />
  )
}

/**
 * The first thing a visitor sees: what gib.show is, what pinning buys, then the button that connects a wallet.
 * The grid beside it is real item pictures from the collections. Reduced motion keeps the grid still.
 *
 * @param props - The panel's state and its sign-in handler.
 */
export default function SignInPanel({ pending, error, onSignIn }: SignInPanelProps) {
  const animate = useMotionAllowed()
  const loaded = useLoadedPictures()
  const tiles = useMosaicTiles(animate, loaded)
  return (
    <section className="grid gap-12 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] md:items-center">
      <div className="flex flex-col gap-8">
        <div className="flex flex-col gap-4">
          <h1 className="font-heading text-4xl font-semibold tracking-tight text-content-strong md:text-5xl">
            Keep every item image of your non-fungible token contracts loading at once.
          </h1>
          <p className="max-w-xl text-lg text-content-body">
            gib.show stores the item images of the non-fungible token contracts you pin and serves them at the same
            addresses to everyone. Pinning spends prepaid credit, and nothing else is charged.
          </p>
        </div>
        <div className="flex flex-col gap-3">
          <button
            type="button"
            onClick={onSignIn}
            disabled={pending}
            className="w-fit rounded-md bg-accent px-5 py-3 font-medium text-black transition-colors hover:bg-accent-strong focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:bg-surface-active disabled:text-content-muted">
            {pending ? 'Waiting for your wallet…' : 'Connect wallet and sign in'}
          </button>
          {error !== null && (
            <p role="alert" className="text-danger-strong">
              {error}
            </p>
          )}
        </div>
      </div>
      <div aria-hidden="true" className="overflow-hidden rounded-2xl bg-surface-inset p-3 md:p-4">
        <div className="grid grid-cols-4 gap-2 md:gap-3">
          {Array.from({ length: TILE_COUNT }, (_, tile) => {
            const pictureIndex = tiles[tile]
            if (pictureIndex === undefined)
              return <span key={tile} className="aspect-square rounded-lg bg-surface-control" />
            return <MosaicTile key={tile} src={loaded[pictureIndex]} />
          })}
        </div>
      </div>
    </section>
  )
}
