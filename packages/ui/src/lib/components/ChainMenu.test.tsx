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

describe('ChainMenu filter', () => {
  it('narrows the chains by name and by id, ignoring case', () => {
    renderMenu()
    fireEvent.click(trigger())
    fireEvent.change(screen.getByRole('searchbox', { name: 'Filter chains' }), { target: { value: ' BAS ' } })
    expect(screen.getAllByRole('menuitemradio').map((item) => item.textContent)).toEqual(['Base', 'Base Sepolia'])
    fireEvent.change(screen.getByRole('searchbox', { name: 'Filter chains' }), { target: { value: '369' } })
    expect(screen.getAllByRole('menuitemradio').map((item) => item.textContent)).toEqual(['PulseChain'])
  })

  it('says so when nothing matches, and Enter does not pick or submit', () => {
    const onSelect = vi.fn()
    renderMenu(onSelect)
    fireEvent.click(trigger())
    const filter = screen.getByRole('searchbox', { name: 'Filter chains' })
    fireEvent.change(filter, { target: { value: 'zzz' } })
    expect(screen.getByText('No chain matches')).toBeTruthy()
    expect(fireEvent.keyDown(filter, { key: 'Enter' })).toBe(false)
    expect(onSelect).not.toHaveBeenCalled()
  })

  it('picks the first chain shown on Enter, and closes', () => {
    const onSelect = vi.fn()
    renderMenu(onSelect)
    fireEvent.click(trigger())
    const filter = screen.getByRole('searchbox', { name: 'Filter chains' })
    fireEvent.change(filter, { target: { value: 'ethe' } })
    fireEvent.keyDown(filter, { key: 'Enter' })
    expect(onSelect).toHaveBeenCalledWith(1)
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('moves from the filter to the first chain on ArrowDown', () => {
    renderMenu()
    fireEvent.click(trigger())
    fireEvent.keyDown(screen.getByRole('searchbox', { name: 'Filter chains' }), { key: 'ArrowDown' })
    expect(document.activeElement).toBe(screen.getAllByRole('menuitemradio')[0])
  })

  it('closes from the filter on Escape and returns focus to the trigger', () => {
    renderMenu()
    fireEvent.click(trigger())
    fireEvent.keyDown(screen.getByRole('searchbox', { name: 'Filter chains' }), { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()
    expect(document.activeElement).toBe(trigger())
  })

  it('ignores other keys in the filter and keeps the menu open', () => {
    renderMenu()
    fireEvent.click(trigger())
    fireEvent.keyDown(screen.getByRole('searchbox', { name: 'Filter chains' }), { key: 'a' })
    expect(screen.getByRole('menu')).toBeTruthy()
  })

  it('clears the filter when the menu closes by a blur outside', () => {
    renderMenu()
    fireEvent.click(trigger())
    fireEvent.change(screen.getByRole('searchbox', { name: 'Filter chains' }), { target: { value: 'base' } })
    fireEvent.blur(screen.getByRole('searchbox', { name: 'Filter chains' }), { relatedTarget: document.body })
    fireEvent.click(trigger())
    expect((screen.getByRole('searchbox', { name: 'Filter chains' }) as HTMLInputElement).value).toBe('')
  })
})
