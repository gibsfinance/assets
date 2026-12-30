import { fireEvent, render, screen, cleanup } from '@testing-library/react'
import { describe, expect, it, vi, afterEach } from 'vitest'
import ChainMenu from './ChainMenu'
import { PIN_CHAINS } from '../utils/pins'

const renderMenu = (onSelect = vi.fn()) =>
  render(<ChainMenu chains={PIN_CHAINS} selectedChainId={8453} onSelect={onSelect} />)

const trigger = () => document.querySelector('[aria-haspopup="menu"]') as HTMLElement

afterEach(cleanup)

describe('ChainMenu', () => {
  it('opens, marks the chain picked, and reports a new pick then closes', () => {
    const onSelect = vi.fn()
    renderMenu(onSelect)
    const toggle = trigger()
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(toggle)
    expect(screen.getByRole('menuitemradio', { name: 'Base' }).getAttribute('aria-checked')).toBe('true')
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Ethereum' }))
    expect(onSelect).toHaveBeenCalledWith(1)
    expect(screen.queryByRole('menu')).toBeNull()
  })
  it('closes on Escape and returns focus to the trigger', () => {
    renderMenu()
    fireEvent.click(trigger())
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()
    expect(document.activeElement).toBe(trigger())
  })
  it('moves focus with the arrow keys and wraps at either end', () => {
    renderMenu()
    fireEvent.click(trigger())
    const items = screen.getAllByRole('menuitemradio')
    items[0].focus()
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'ArrowDown' })
    expect(document.activeElement).toBe(items[1])
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'ArrowUp' })
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'ArrowUp' })
    expect(document.activeElement).toBe(items[items.length - 1])
  })
  it('ignores keys that do not move the menu', () => {
    renderMenu()
    fireEvent.click(trigger())
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'a' })
    expect(screen.getByRole('menu')).toBeTruthy()
  })
  it('closes when focus leaves the menu, and stays open when it moves within', () => {
    renderMenu()
    fireEvent.click(trigger())
    const menuItem = screen.getByRole('menuitemradio', { name: 'Base' })
    fireEvent.focusOut(menuItem.closest('ul') as HTMLElement, { relatedTarget: menuItem })
    expect(screen.getByRole('menu')).toBeTruthy()
    fireEvent.focusOut(menuItem.closest('ul') as HTMLElement, { relatedTarget: document.body })
    expect(screen.queryByRole('menu')).toBeNull()
  })
  it('names a chain outside the list by its identifier', () => {
    render(<ChainMenu chains={PIN_CHAINS} selectedChainId={999} onSelect={() => undefined} />)
    expect(screen.getByRole('button', { name: 'Chain 999' })).toBeTruthy()
  })
})
