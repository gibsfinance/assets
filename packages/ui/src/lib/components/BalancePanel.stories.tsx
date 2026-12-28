import type { Meta, StoryObj } from '@storybook/react-vite'
import type { BalancePanelProps } from './BalancePanel'
import BalancePanel from './BalancePanel'

const meta = {
  title: 'Components/BalancePanel',
  component: BalancePanel,
  args: { status: 'ready', balanceMicroDollars: 12_500_000, spentLastDayMicroDollars: 500_000 },
  decorators: [
    (Story) => (
      <div className="w-[32rem]">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<BalancePanelProps>

export default meta
type Story = StoryObj<BalancePanelProps>

/** A balance with spending in the last day, so the days left are shown. */
export const Ready: Story = {}

/** No spending yet: there is no rate, so the days left say so. */
export const NoPinnedContracts: Story = { args: { spentLastDayMicroDollars: 0 } }

/** The balance is being read. */
export const Loading: Story = { args: { status: 'loading' } }

/** The balance could not be read. */
export const Error: Story = { args: { status: 'error' } }

/** A very large balance still fits the panel. */
export const LongText: Story = {
  args: { balanceMicroDollars: 987_654_321_000_000, spentLastDayMicroDollars: 123_456_789_000_000 },
}
