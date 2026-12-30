import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import type { PinChain } from '../utils/pins'
import { pinChainName } from '../utils/pins'

/** The menu's state: the chains to offer and the one picked. */
export type ChainMenuProps = {
  chains: readonly PinChain[]
  selectedChainId: number
  onSelect: (chainId: number) => void
}

/** A drawn chevron, so the menu button shows it is a menu without a text glyph. */
function Chevron() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      className="size-4 text-content-muted"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round">
      <path d="M4 6l4 4 4-4" />
    </svg>
  )
}

/** A drawn tick that marks the chain picked. */
function Check() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      className="size-4 text-accent-content"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round">
      <path d="M3.5 8.5l3 3 6-7" />
    </svg>
  )
}

/**
 * Moves focus to the next or previous item of a menu, wrapping at either end.
 *
 * @param menu - The menu element that holds the items.
 * @param step - 1 for the next item, -1 for the previous one.
 */
const moveFocus = (menu: HTMLElement, step: number): void => {
  const items = Array.from(menu.querySelectorAll<HTMLElement>('[role="menuitemradio"]'))
  const current = items.indexOf(document.activeElement as HTMLElement)
  const next = (current + step + items.length) % items.length
  items[next]?.focus()
}

/**
 * The chains whose name or id contains the typed text, ignoring case and surrounding spaces. Empty text keeps all.
 *
 * @param chains - The chains on offer.
 * @param query - What the person typed.
 * @returns The chains that match, in their given order.
 */
export const filterChains = (chains: readonly PinChain[], query: string): readonly PinChain[] => {
  const needle = query.trim().toLowerCase()
  if (needle === '') return chains
  return chains.filter((chain) => chain.name.toLowerCase().includes(needle) || String(chain.chainId).includes(needle))
}

/**
 * A chain picker drawn as a menu, since the design rules forbid the native select. It opens on a click, with a filter
 * box that narrows the list by name or id. The arrow keys move between the chains, Enter in the filter picks the first
 * chain shown (and never submits the form it sits in), and Escape closes the menu and returns focus to its button.
 *
 * @param props - The chains, the one picked, and the handler for a new pick.
 */
export default function ChainMenu({ chains, selectedChainId, onSelect }: ChainMenuProps) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const rootRef = useRef<HTMLDivElement>(null)
  const filterRef = useRef<HTMLInputElement>(null)
  const shown = filterChains(chains, query)

  useEffect(() => {
    if (open) filterRef.current?.focus()
  }, [open])

  const closeAndFocusButton = () => {
    setOpen(false)
    setQuery('')
    rootRef.current?.querySelector<HTMLElement>('button')?.focus()
  }

  const pick = (chainId: number) => {
    onSelect(chainId)
    setOpen(false)
    setQuery('')
  }

  const handleMenuKeyDown = (event: KeyboardEvent<HTMLUListElement>) => {
    if (event.key === 'Escape') closeAndFocusButton()
    if (event.key === 'ArrowDown') moveFocus(event.currentTarget, 1)
    if (event.key === 'ArrowUp') moveFocus(event.currentTarget, -1)
  }

  const handleFilterKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Escape') closeAndFocusButton()
    if (event.key === 'ArrowDown') rootRef.current?.querySelector<HTMLElement>('[role="menuitemradio"]')?.focus()
    if (event.key === 'Enter') {
      // The menu sits inside a form, so Enter here must not submit it.
      event.preventDefault()
      if (shown[0]) pick(shown[0].chainId)
    }
  }

  return (
    <div
      ref={rootRef}
      className="relative w-fit"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          setOpen(false)
          setQuery('')
        }
      }}>
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex min-w-40 items-center justify-between gap-3 rounded-md border border-border-input bg-surface-inset px-3 py-2 text-content-strong hover:border-border-input-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">
        {pinChainName(selectedChainId)}
        <Chevron />
      </button>
      {open && (
        <div className="absolute z-10 mt-1 flex min-w-40 flex-col gap-1 rounded-md border border-border-strong bg-surface-overlay p-1 shadow-lg shadow-black/30">
          <input
            ref={filterRef}
            type="search"
            aria-label="Filter chains"
            placeholder="Filter chains"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={handleFilterKeyDown}
            className="rounded border border-border-input bg-surface-inset px-2 py-1 text-content-body placeholder:text-content-muted focus-visible:outline-2 focus-visible:outline-accent"
          />
          <ul
            role="menu"
            aria-label="Chain"
            onKeyDown={handleMenuKeyDown}
            className="flex max-h-72 flex-col gap-0.5 overflow-y-auto">
            {shown.map((chain) => (
              <li key={chain.chainId} role="none">
                <button
                  type="button"
                  role="menuitemradio"
                  aria-checked={chain.chainId === selectedChainId}
                  onClick={() => pick(chain.chainId)}
                  className="flex w-full items-center justify-between gap-6 rounded px-3 py-2 text-left text-content-body hover:bg-surface-control focus-visible:bg-surface-control focus-visible:outline-none aria-checked:text-accent-content">
                  {chain.name}
                  {chain.chainId === selectedChainId && <Check />}
                </button>
              </li>
            ))}
            {shown.length === 0 && (
              <li role="none" className="px-3 py-2 text-content-muted">
                No chain matches
              </li>
            )}
          </ul>
        </div>
      )}
    </div>
  )
}
