import { useState, type KeyboardEvent } from 'react'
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
 * A chain picker drawn as a menu, since the design rules forbid the native select. It opens on a click, moves with
 * the arrow keys, closes on Escape or after a choice, and returns focus to its button.
 *
 * @param props - The chains, the one picked, and the handler for a new pick.
 */
export default function ChainMenu({ chains, selectedChainId, onSelect }: ChainMenuProps) {
  const [open, setOpen] = useState(false)

  const handleMenuKeyDown = (event: KeyboardEvent<HTMLUListElement>) => {
    if (event.key === 'Escape') {
      setOpen(false)
      event.currentTarget.parentElement?.querySelector<HTMLElement>('button')?.focus()
      return
    }
    if (event.key === 'ArrowDown') moveFocus(event.currentTarget, 1)
    if (event.key === 'ArrowUp') moveFocus(event.currentTarget, -1)
  }

  return (
    <div
      className="relative w-fit"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOpen(false)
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
        <ul
          role="menu"
          aria-label="Chain"
          onKeyDown={handleMenuKeyDown}
          className="absolute z-10 mt-1 flex min-w-40 flex-col gap-0.5 rounded-md border border-border-strong bg-surface-overlay p-1 shadow-lg shadow-black/30">
          {chains.map((chain) => (
            <li key={chain.chainId} role="none">
              <button
                type="button"
                role="menuitemradio"
                aria-checked={chain.chainId === selectedChainId}
                onClick={() => {
                  onSelect(chain.chainId)
                  setOpen(false)
                }}
                className="flex w-full items-center justify-between gap-6 rounded px-3 py-2 text-left text-content-body hover:bg-surface-control focus-visible:bg-surface-control focus-visible:outline-none aria-checked:text-accent-content">
                {chain.name}
                {chain.chainId === selectedChainId && <Check />}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
