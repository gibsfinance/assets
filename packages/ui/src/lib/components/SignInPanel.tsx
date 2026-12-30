import { useEffect, useState } from 'react'

/** What the sign-in panel shows: whether the wallet is being asked, and any error from the last try. */
export type SignInPanelProps = {
  pending: boolean
  error: string | null
  onSignIn: () => void
}

/** The origin the mosaic pictures come from. Absolute, so the signed-out page shows the same pictures on any host. */
const IMAGE_ORIGIN = 'https://gib.show'

/** How long each tile shows one item before it cross-fades to the next. */
const FLIP_MS = 4000

/** Gap between one tile starting its cycle and the next, so the grid changes in a wave rather than all at once. */
const STAGGER_MS = 450

/** The query that asks the system for less motion. */
const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)'

/**
 * The non-fungible token collections the mosaic shows, all on Ethereum. Each serves its first two items as a
 * picture (checked 2026-12-29). Moonbirds is left out: its items answered 404.
 */
const MOSAIC_ADDRESSES = [
  '0xED5AF388653567Af2F388E6224dC7C4b3241C544',
  '0xBd3531dA5CF5857e7CfAA92426877b022e612cf8',
  '0xC36442b4a4522E871399CD717aBDD847Ab11FE88',
  '0xBC4CA0EdA7647A8aB7C2061c2E118A18a936f13D',
  '0x8a90CAb2b38dba80c64b7734e58Ee1dB38B8992e',
  '0x5Af0D9827E0c53E4799BB226655A1de152A425a5',
] as const

/**
 * The picture pair a tile cross-fades between: the first and second item of one collection.
 *
 * @param address - The collection's contract address.
 * @returns The two absolute item-picture addresses.
 */
const pairFor = (address: string): readonly [string, string] => [
  `${IMAGE_ORIGIN}/image/1/${address}/1`,
  `${IMAGE_ORIGIN}/image/1/${address}/2`,
]

/** Twelve tiles, the collections in turn, so no collection forms one block. */
const MOSAIC_TILES = Array.from({ length: 12 }, (_, index) => ({
  pair: pairFor(MOSAIC_ADDRESSES[index % MOSAIC_ADDRESSES.length]),
  delayMs: index * STAGGER_MS,
}))

/**
 * Whether the page may move on its own. Reduced motion, or a browser with no media query support, keeps the grid still.
 *
 * @returns True when the tiles may cycle.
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
 * One picture of a tile. A picture that fails to load is removed, leaving the tile's plain background.
 *
 * @param props.src - The absolute item-picture address.
 * @param props.visible - Whether this picture is the one showing.
 */
function TilePicture({ src, visible }: { src: string; visible: boolean }) {
  const [failed, setFailed] = useState(false)
  if (failed) return null
  return (
    <img
      src={src}
      alt=""
      loading="lazy"
      onError={() => setFailed(true)}
      className={`absolute inset-0 size-full object-cover transition-opacity duration-700 ${visible ? 'opacity-100' : 'opacity-0'}`}
    />
  )
}

/**
 * One tile of the mosaic. When motion is allowed it cross-fades between its two pictures every `FLIP_MS`, after its
 * stagger delay. Otherwise it shows the first picture and never moves.
 *
 * @param props.pair - The two item pictures the tile alternates between.
 * @param props.delayMs - How long to wait before the tile's first change.
 * @param props.animate - Whether the tile may change.
 */
function MosaicTile({
  pair,
  delayMs,
  animate,
}: {
  pair: readonly [string, string]
  delayMs: number
  animate: boolean
}) {
  const [second, setSecond] = useState(false)
  useEffect(() => {
    if (!animate) return undefined
    let interval: ReturnType<typeof setInterval> | undefined
    const start = setTimeout(() => {
      interval = setInterval(() => setSecond((current) => !current), FLIP_MS)
    }, delayMs)
    return () => {
      clearTimeout(start)
      clearInterval(interval)
    }
  }, [animate, delayMs])
  return (
    <span className="relative aspect-square overflow-hidden rounded-lg bg-surface-control">
      <TilePicture src={pair[0]} visible={!second} />
      <TilePicture src={pair[1]} visible={second} />
    </span>
  )
}

/**
 * The first thing a visitor sees: what gib.show is, what pinning buys, then the button that connects a wallet.
 * The mosaic beside it is real item pictures from the collections, each tile changing item in turn, so the grid
 * shows that the images load at once. Reduced motion keeps the grid still.
 *
 * @param props - The panel's state and its sign-in handler.
 */
export default function SignInPanel({ pending, error, onSignIn }: SignInPanelProps) {
  const animate = useMotionAllowed()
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
          {MOSAIC_TILES.map((tile) => (
            <MosaicTile key={tile.pair[0]} pair={tile.pair} delayMs={tile.delayMs} animate={animate} />
          ))}
        </div>
      </div>
    </section>
  )
}
