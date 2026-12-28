import type { Meta, StoryObj } from '@storybook/react-vite'
import { fn } from 'storybook/test'
import TopUpForm from './TopUpForm'

const meta = {
  title: 'Components/TopUpForm',
  component: TopUpForm,
  args: { pending: false, error: null, notice: null, networkName: 'Base', onSubmit: fn() },
  decorators: [
    (Story) => (
      <div className="w-[32rem]">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof TopUpForm>

export default meta
type Story = StoryObj<typeof meta>

/** Ready for an amount. */
export const Default: Story = {}

/** A payment is waiting on the wallet. */
export const Pending: Story = { args: { pending: true } }

/** The last payment failed. */
export const Error: Story = { args: { error: 'The payment was not completed. No credit was added.' } }

/** The last payment settled. */
export const Notice: Story = { args: { notice: 'Credit added to your account.' } }

/** A long error wraps inside the form. */
export const LongText: Story = {
  args: {
    error: 'The payment was not completed. '.repeat(8).trim(),
    notice: 'This payment was already credited to your account before. '.repeat(4).trim(),
  },
}
