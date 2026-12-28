import type { Meta, StoryObj } from '@storybook/react-vite'
import type { Pin } from '../account/pins-api'
import type { PinnedContractsProps } from './PinnedContracts'
import PinnedContracts from './PinnedContracts'

const pins: Pin[] = [
  {
    chainId: 1,
    address: '0xED5AF388653567Af2F388E6224dC7C4b3241C544',
    name: 'Azuki',
    standard: 'ERC-721',
    pinnedAt: '2026-12-01T10:00:00Z',
    itemsStored: 10_000,
    bytesStored: 1_250_000_000,
    lastInvalidatedAt: '2026-12-20T08:00:00Z',
    dailyCostMicroDollars: 380_000,
  },
  {
    chainId: 1,
    address: '0xBd3531dA5CF5857e7CfAA92426877b022e312139',
    name: 'Pudgy Penguins',
    standard: 'ERC-721',
    pinnedAt: '2026-12-10T10:00:00Z',
    itemsStored: 8_420,
    bytesStored: 2_400_000_000,
    lastInvalidatedAt: null,
    dailyCostMicroDollars: 210_000,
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

/** Two named contracts, one invalidated and one never invalidated. */
export const Ready: Story = {}

/** No contract is pinned yet. */
export const Empty: Story = { args: ready({ pins: [] }) }

/** The first pin is being removed. */
export const Removing: Story = { args: ready({ removingKey: '1:0xED5AF388653567Af2F388E6224dC7C4b3241C544' }) }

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
