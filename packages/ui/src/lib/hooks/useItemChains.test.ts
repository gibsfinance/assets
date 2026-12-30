import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createElement, type ReactNode } from 'react'
import { fetchItemChains, useItemChains } from './useItemChains'
import { PIN_CHAINS } from '../utils/pins'

const mockFetch = vi.fn()
vi.stubGlobal('fetch', mockFetch)

const wrapperWith = (client: QueryClient) => {
  const Wrapper = ({ children }: { children: ReactNode }) => createElement(QueryClientProvider, { client }, children)
  return Wrapper
}

const freshClient = () => new QueryClient({ defaultOptions: { queries: { retry: false } } })

describe('fetchItemChains', () => {
  beforeEach(() => mockFetch.mockReset())

  it('reads the server list and keeps the id and name', async () => {
    mockFetch.mockResolvedValue({
      ok: true,
      json: async () => [
        { id: 1, name: 'Ethereum', testnet: false },
        { id: 11155111, name: 'Sepolia', testnet: true },
      ],
    })
    expect(await fetchItemChains()).toEqual([
      { chainId: 1, name: 'Ethereum' },
      { chainId: 11155111, name: 'Sepolia' },
    ])
    expect(mockFetch.mock.calls[0]?.[0]).toMatch(/\/image\/item-chains$/)
  })

  it('throws when the server refuses, so the query can fall back', async () => {
    mockFetch.mockResolvedValue({ ok: false, status: 503 })
    await expect(fetchItemChains()).rejects.toThrow('/image/item-chains failed with status 503')
  })
})

describe('useItemChains', () => {
  beforeEach(() => mockFetch.mockReset())

  it('offers the short list while the server list loads', async () => {
    mockFetch.mockResolvedValue({ ok: true, json: async () => [{ id: 10, name: 'Optimism', testnet: false }] })
    const { result } = renderHook(() => useItemChains(), { wrapper: wrapperWith(freshClient()) })
    expect(result.current).toBe(PIN_CHAINS)
    await waitFor(() => expect(result.current).not.toBe(PIN_CHAINS))
  })

  it('offers the server list once it has loaded', async () => {
    mockFetch.mockResolvedValue({ ok: true, json: async () => [{ id: 10, name: 'Optimism', testnet: false }] })
    const { result } = renderHook(() => useItemChains(), { wrapper: wrapperWith(freshClient()) })
    await waitFor(() => expect(result.current).toEqual([{ chainId: 10, name: 'Optimism' }]))
  })

  it('keeps the short list when the server list cannot be read', async () => {
    mockFetch.mockResolvedValue({ ok: false, status: 500 })
    const client = freshClient()
    const { result } = renderHook(() => useItemChains(), { wrapper: wrapperWith(client) })
    await waitFor(() => expect(client.getQueryState(['item-chains'])?.status).toBe('error'))
    expect(result.current).toBe(PIN_CHAINS)
  })
})
