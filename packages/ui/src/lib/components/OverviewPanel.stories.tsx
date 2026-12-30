import type { Meta, StoryObj } from '@storybook/react-vite'
import type { OverviewPanelProps } from './OverviewPanel'
import OverviewPanel from './OverviewPanel'

/** Thirty days of usage that climbs and then drops as the balance is spent. */
const usageDays = Array.from({ length: 30 }, (_, index) => {
  const day = new Date(Date.UTC(2026, 10, 28 + index))
  return {
    day: day.toISOString().slice(0, 10),
    chargedMicroDollars: 300_000 + (index % 5) * 80_000,
    contractsPinned: 3,
    itemsStored: 4_000 + index * 120,
    bytesStored: 90_000_000 + index * 2_000_000,
    balanceMicroDollars: 24_000_000 - index * 480_000,
  }
})

const meta = {
  title: 'Components/OverviewPanel',
  component: OverviewPanel,
  args: {
    status: 'ready',
    balanceMicroDollars: 12_500_000,
    dailyCostMicroDollars: 500_000,
    usageDays,
  },
  decorators: [
    (Story) => (
      <div className="max-w-4xl">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<OverviewPanelProps>

export default meta
type Story = StoryObj<OverviewPanelProps>

/** A healthy balance with several weeks left at the daily cost. */
export const Ready: Story = {}

/** Under seven days left: the warning appears as text. */
export const LowBalance: Story = { args: { balanceMicroDollars: 2_000_000 } }

/** Nothing is pinned, so there is no daily cost and no days left to count. */
export const NoPins: Story = { args: { dailyCostMicroDollars: 0, usageDays: [] } }

/** The balance is still being read. */
export const Loading: Story = { args: { status: 'loading' } }

/** The overview could not be read. */
export const Error: Story = { args: { status: 'error' } }

/** A very large balance and a long run of days still fit the column. */
export const LongText: Story = {
  args: { balanceMicroDollars: 987_654_321_000_000, dailyCostMicroDollars: 1_000_000 },
}

/** A new account: the balance is empty, nothing is pinned, and there is no history to chart. */
export const NewAccount: Story = { args: { balanceMicroDollars: 0, dailyCostMicroDollars: 0, usageDays: [] } }

/** Two days of history: the chart waits for three, and the sentence says so. */
export const EarlyHistory: Story = { args: { usageDays: usageDays.slice(-2) } }
