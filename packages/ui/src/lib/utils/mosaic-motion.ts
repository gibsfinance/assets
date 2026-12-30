/**
 * @module utils/mosaic-motion
 * Pure rules for the signed-out picture grid: which picture each tile shows, which free picture a tile moves to,
 * how a swap starts and ends, and the timers that move the grid.
 */

/** How the grid changes. `scattered` swaps one random tile at a time; `wave` sweeps a change left to right. */
export type MosaicMotion = 'scattered' | 'wave'

/** A tile's picture on show, and the picture rising over it while a swap runs. The shown picture stays opaque. */
export type TileLayers = { shown: string; incoming: string | null }

/** Tiles in the grid. A pool with fewer pictures than this gives fewer tiles. */
export const TILE_COUNT = 12

/** Time between two random tile changes in `scattered`. */
export const SCATTER_INTERVAL_MS = 1600

/** Tiles per row of the grid. */
export const GRID_COLUMNS = 4

/** Rows of the grid. */
export const GRID_ROWS = 3

/** Delay added for each step of distance a wave travels across the grid. */
export const WAVE_STEP_MS = 110

/** Most random delay added to each tile, so a wave does not look mechanical. */
export const WAVE_JITTER_MS = 40

/** Shortest pause between two waves. */
export const WAVE_PAUSE_MIN_MS = 3500

/** Longest pause between two waves. */
export const WAVE_PAUSE_MAX_MS = 6500

/** The shapes a wave can take: four sides, four corners, a ripple from a random tile, or a random scatter. */
export const WAVE_SHAPES = [
  'left',
  'right',
  'top',
  'bottom',
  'top-left',
  'top-right',
  'bottom-left',
  'bottom-right',
  'ripple',
  'scatter',
] as const

/** One shape a wave can take. */
export type WaveShape = (typeof WAVE_SHAPES)[number]

/** Length of one swap's rise. The stylesheet's `mosaic-rise` animation uses the same 450 ms. */
export const FADE_MS = 450

/**
 * @param poolSize - How many pictures loaded.
 * @returns How many tiles the grid shows.
 */
export const tileCountFor = (poolSize: number): number => Math.min(TILE_COUNT, poolSize)

/**
 * The first picture of each tile, spread across the pool so neighbouring tiles rarely show one collection.
 *
 * @param poolSize - How many pictures loaded.
 * @returns The picture index of each tile, all different.
 */
export const initialTiles = (poolSize: number): readonly number[] => {
  const count = tileCountFor(poolSize)
  return Array.from({ length: count }, (_, tile) => Math.floor((tile * poolSize) / count))
}

/**
 * Puts a picture that no tile shows on one tile. When every picture is on show, nothing changes.
 *
 * @param pictures - The picture index each tile shows.
 * @param tile - The tile that changes.
 * @param poolSize - How many pictures loaded.
 * @param random - Returns a number from 0 up to 1, below 1.
 * @returns The new picture index of every tile.
 */
export const replaceTile = (
  pictures: readonly number[],
  tile: number,
  poolSize: number,
  random: () => number,
): readonly number[] => {
  const onScreen = new Set(pictures)
  const free = Array.from({ length: poolSize }, (_, index) => index).filter((index) => !onScreen.has(index))
  if (free.length === 0) return pictures
  const picture = free[Math.floor(random() * free.length)]
  return pictures.map((current, index) => (index === tile ? picture : current))
}

/**
 * Starts a swap on a tile. A picture already on show, or already rising, starts nothing. The picture is only offered
 * here once it has decoded, so the shown picture is never replaced by a blank.
 *
 * @param layers - The tile's layers.
 * @param src - The picture the tile should show.
 * @returns The tile's layers with the picture rising, or unchanged.
 */
export const beginSwap = (layers: TileLayers, src: string): TileLayers => {
  if (layers.shown === src || layers.incoming === src) return layers
  return { shown: layers.shown, incoming: src }
}

/**
 * Ends a swap once the rise is done: the rising picture becomes the one on show, and the old one goes.
 *
 * @param layers - The tile's layers.
 * @returns The tile's layers with nothing rising.
 */
export const finishSwap = (layers: TileLayers): TileLayers => ({
  shown: layers.incoming ?? layers.shown,
  incoming: null,
})

/** Distance from each shape's edge or corner, as (column, row) in the grid. A tile at distance 0 changes first. */
const EDGE_DISTANCE: Record<Exclude<WaveShape, 'ripple' | 'scatter'>, (column: number, row: number) => number> = {
  left: (column) => column,
  right: (column) => GRID_COLUMNS - 1 - column,
  top: (_column, row) => row,
  bottom: (_column, row) => GRID_ROWS - 1 - row,
  'top-left': (column, row) => column + row,
  'top-right': (column, row) => GRID_COLUMNS - 1 - column + row,
  'bottom-left': (column, row) => column + GRID_ROWS - 1 - row,
  'bottom-right': (column, row) => GRID_COLUMNS - 1 - column + GRID_ROWS - 1 - row,
}

/**
 * Picks the next wave's shape. It is never the shape of the wave before.
 *
 * @param previous - The shape of the last wave, or null before the first.
 * @param random - Returns a number from 0 up to 1, below 1.
 * @returns A shape from `WAVE_SHAPES`, other than `previous`.
 */
export const pickWaveShape = (previous: WaveShape | null, random: () => number): WaveShape => {
  const candidates = WAVE_SHAPES.filter((shape) => shape !== previous)
  return candidates[Math.floor(random() * candidates.length)]
}

/**
 * How far each tile is from the start of a wave, in steps. A scatter gives each tile a random place in the order.
 *
 * @param shape - The wave's shape.
 * @param tileCount - How many tiles the grid has.
 * @param random - Returns a number from 0 up to 1, below 1.
 * @returns The distance of each tile, by tile index.
 */
export const waveDistances = (shape: WaveShape, tileCount: number, random: () => number): readonly number[] => {
  const column = (tile: number) => tile % GRID_COLUMNS
  const row = (tile: number) => Math.floor(tile / GRID_COLUMNS)
  if (shape === 'scatter') {
    const order = Array.from({ length: tileCount }, (_, tile) => tile)
    for (let index = order.length - 1; index > 0; index -= 1) {
      const other = Math.floor(random() * (index + 1))
      ;[order[index], order[other]] = [order[other], order[index]]
    }
    const ranks = Array.from({ length: tileCount }, () => 0)
    order.forEach((tile, rank) => {
      ranks[tile] = rank
    })
    return ranks
  }
  if (shape === 'ripple') {
    const centre = Math.floor(random() * tileCount)
    return Array.from(
      { length: tileCount },
      (_, tile) => Math.abs(column(tile) - column(centre)) + Math.abs(row(tile) - row(centre)),
    )
  }
  return Array.from({ length: tileCount }, (_, tile) => EDGE_DISTANCE[shape](column(tile), row(tile)))
}

/**
 * The random pause before the next wave.
 *
 * @param random - Returns a number from 0 up to 1, below 1.
 * @returns Between `WAVE_PAUSE_MIN_MS` and `WAVE_PAUSE_MAX_MS`.
 */
export const wavePauseMs = (random: () => number): number =>
  WAVE_PAUSE_MIN_MS + random() * (WAVE_PAUSE_MAX_MS - WAVE_PAUSE_MIN_MS)

/** What the grid needs to move itself. */
export type MosaicMotionOptions = {
  motion: MosaicMotion
  /** How many pictures loaded. */
  poolSize: number
  /** How many tiles the grid has. */
  tileCount: number
  /** Changes the picture index of each tile. */
  update: (change: (current: readonly number[]) => readonly number[]) => void
  /** Returns a number from 0 up to 1, below 1. */
  random: () => number
}

/**
 * Starts the grid's timers. In `scattered`, every interval one random tile takes a free picture. In `wave`, each wave
 * takes a random shape and a random pause follows it; each tile takes a free picture when the wave reaches it.
 *
 * @param options - The motion, the pool, the tiles, the update and the random source.
 * @returns A function that stops every timer.
 */
export const startMosaicMotion = (options: MosaicMotionOptions): (() => void) => {
  const { poolSize, tileCount, update, random } = options
  const swap = (tile: number) => update((current) => replaceTile(current, tile, poolSize, random))
  if (options.motion === 'scattered') {
    const timer = setInterval(() => swap(Math.floor(random() * tileCount)), SCATTER_INTERVAL_MS)
    return () => clearInterval(timer)
  }
  let pending: ReturnType<typeof setTimeout>[] = []
  let nextWave: ReturnType<typeof setTimeout> | undefined
  const runWave = (previous: WaveShape | null) => {
    const shape = pickWaveShape(previous, random)
    pending.forEach((timer) => clearTimeout(timer))
    pending = waveDistances(shape, tileCount, random).map((distance, tile) =>
      setTimeout(() => swap(tile), distance * WAVE_STEP_MS + Math.floor(random() * WAVE_JITTER_MS)),
    )
    nextWave = setTimeout(() => runWave(shape), wavePauseMs(random))
  }
  runWave(null)
  return () => {
    clearTimeout(nextWave)
    pending.forEach((timer) => clearTimeout(timer))
  }
}
