import type { Meta, StoryObj } from '@storybook/react-vite'
import type { SpendChartProps } from './SpendChart'
import SpendChart from './SpendChart'

const days = Array.from({ length: 30 }, (_, index) => ({
  day: new Date(Date.UTC(2026, 10, 28 + index)).toISOString().slice(0, 10),
  chargedMicroDollars: 200_000 + ((index * 37) % 9) * 60_000,
  contractsPinned: 2,
  itemsStored: 500,
  bytesStored: 1_000_000,
  balanceMicroDollars: 20_000_000 - index * 400_000,
}))

const meta = {
  title: 'Components/SpendChart',
  component: SpendChart,
  args: { days },
  decorators: [
    (Story) => (
      <div className="max-w-3xl">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<SpendChartProps>

export default meta
type Story = StoryObj<SpendChartProps>

/** Thirty days of spend bars with the balance line. */
export const Ready: Story = {}

/** No usage yet. */
export const Empty: Story = { args: { days: [] } }

/** A single day draws one bar and a single point. */
export const SingleDay: Story = { args: { days: days.slice(0, 1) } }
