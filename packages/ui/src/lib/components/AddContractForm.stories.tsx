import type { Meta, StoryObj } from '@storybook/react-vite'
import type { AddContractFormProps } from './AddContractForm'
import AddContractForm from './AddContractForm'

const meta = {
  title: 'Components/AddContractForm',
  component: AddContractForm,
  args: {
    preview: { status: 'idle' },
    pending: false,
    error: null,
    onDraftChange: () => undefined,
    onSubmit: () => undefined,
  },
  decorators: [
    (Story) => (
      <div className="max-w-2xl">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<AddContractFormProps>

export default meta
type Story = StoryObj<AddContractFormProps>

/** Nothing typed yet. */
export const Idle: Story = {}

/** The typed address is being checked. */
export const Checking: Story = { args: { preview: { status: 'loading' } } }

/** The check failed. The person can try again. */
export const CheckFailed: Story = { args: { preview: { status: 'error' } } }

/** A contract with a standard, shown with its cost before the person confirms. */
export const Ready: Story = {
  args: { preview: { status: 'ready', standard: 'ERC-721', dailyCostMicroDollars: 300_000 } },
}

/** The address is a contract but no token standard was found. Nothing can be pinned. */
export const NotATokenContract: Story = {
  args: { preview: { status: 'ready', standard: null, dailyCostMicroDollars: 0 } },
}

/** The pin is being written. */
export const Pinning: Story = {
  args: { preview: { status: 'ready', standard: 'ERC-1155', dailyCostMicroDollars: 200_000 }, pending: true },
}

/** The server refused the pin, for example because it is already pinned. */
export const Refused: Story = {
  args: {
    preview: { status: 'ready', standard: 'ERC-721', dailyCostMicroDollars: 300_000 },
    error: 'This contract is already pinned on this account.',
  },
}

/** A long refusal wraps under the button. */
export const LongText: Story = {
  args: {
    preview: { status: 'ready', standard: 'ERC-721', dailyCostMicroDollars: 300_000 },
    error:
      'The server could not record the pin, so no credit was spent. Check your connection, then press the button again. If this keeps happening, reload the page first.',
  },
}
