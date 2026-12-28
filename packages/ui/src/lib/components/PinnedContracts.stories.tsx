import type { Meta, StoryObj } from '@storybook/react-vite'
import type { Pin } from '../account/pins-api'
import type { PinnedContractsProps } from './PinnedContracts'
import PinnedContracts from './PinnedContracts'

const pins: Pin[] = [
  {
    chainId: 1,
    address: '0xBC4CA0EdA7647A8aB7C2061c2E118A18a936f13D',
    standard: 'ERC-721',
    pinnedAt: '2026-12-01T10:00:00Z',
    itemsStored: 10_000,
    bytesStored: 1_250_000_000,
    lastInvalidatedAt: '2026-12-20T08:00:00Z',
    dailyCostMicroDollars: 300_000,
  },
  {
    chainId: 8453,
    address: '0x7e6E0F1d8C54D2F9a6c8B0E5f2d1C3A4B5e6F708',
    standard: 'ERC-1155',
    pinnedAt: '2026-12-10T10:00:00Z',
    itemsStored: 42,
    bytesStored: 2_400_000,
    lastInvalidatedAt: null,
    dailyCostMicroDollars: 200_000,
  },
]

type ReadyProps = Extract<PinnedContractsProps, { status: 'ready' }>

const ready = (overrides: Partial<ReadyProps> = {}): ReadyProps => ({
  status: 'ready',
  pins,
  removingKey: null,
  removeError: null,
  onRemove: () => undefined,
  ...overrides,
})

const meta = {
  title: 'Components/PinnedContracts',
  component: PinnedContracts,
  args: ready(),
  decorators: [
    (Story) => (
      <div className="max-w-5xl">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<PinnedContractsProps>

export default meta
type Story = StoryObj<PinnedContractsProps>

/** Two pinned contracts, one invalidated and one never invalidated. */
export const Ready: Story = {}

/** No contract is pinned yet. */
export const Empty: Story = { args: ready({ pins: [] }) }

/** The first pin is being removed. */
export const Removing: Story = { args: ready({ removingKey: '1:0xBC4CA0EdA7647A8aB7C2061c2E118A18a936f13D' }) }

/** A removal was refused. */
export const RemoveFailed: Story = { args: ready({ removeError: 'Your session expired. Sign in again.' }) }

/** The list is still being read. */
export const Loading: Story = { args: { status: 'loading' } }

/** The list could not be read. */
export const Error: Story = { args: { status: 'error' } }

/** Long counts and large byte totals keep their columns. */
export const LongText: Story = {
  args: ready({
    pins: [
      { ...pins[0], itemsStored: 987_654_321, bytesStored: 987_654_321_000, standard: 'ERC-721 (with extensions)' },
    ],
  }),
}
