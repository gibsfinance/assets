import type { Meta, StoryObj } from '@storybook/react-vite'
import type { LedgerTableProps } from './LedgerTable'
import LedgerTable from './LedgerTable'

const rows = [
  {
    kind: 'top-up',
    amountMicroDollars: 10_000_000,
    chain: 'base',
    transactionHash: '0x9f2c1d7a4b8e3f60a1c2d3e4f5061728394a5b6c7d8e9f00112233445566778899',
    createdAt: '2026-12-26T10:00:00.000Z',
  },
  {
    kind: 'charge',
    amountMicroDollars: -500_000,
    chain: null,
    transactionHash: null,
    createdAt: '2026-12-27T08:30:00.000Z',
  },
]

const meta = {
  title: 'Components/LedgerTable',
  component: LedgerTable,
  args: { status: 'ready', rows },
} satisfies Meta<LedgerTableProps>

export default meta
type Story = StoryObj<LedgerTableProps>

/** Top-ups and charges, newest first. */
export const Ready: Story = {}

/** No rows yet. */
export const Empty: Story = { args: { rows: [] } }

/** The ledger is being read. */
export const Loading: Story = { args: { status: 'loading' } }

/** The ledger could not be read. */
export const Error: Story = { args: { status: 'error' } }

/** A long transaction hash wraps inside its cell. */
export const LongText: Story = {
  args: {
    rows: [
      {
        kind: 'top-up',
        amountMicroDollars: 1_000_000_000,
        chain: 'a-chain-name-that-keeps-going-for-a-while-to-test-the-column-width',
        transactionHash: '0x'.padEnd(66, 'ab'),
        createdAt: '2026-12-26T10:00:00.000Z',
      },
    ],
  },
}
