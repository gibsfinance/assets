import type { Meta, StoryObj } from '@storybook/react-vite'
import { fn } from 'storybook/test'
import SignInPanel from './SignInPanel'

const meta = {
  title: 'Components/SignInPanel',
  component: SignInPanel,
  args: { pending: false, error: null, onSignIn: fn() },
  decorators: [
    (Story) => (
      <div className="w-[32rem]">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof SignInPanel>

export default meta
type Story = StoryObj<typeof meta>

/** Ready to ask the wallet for a signature. */
export const Default: Story = {}

/** The wallet has been asked and has not answered yet. */
export const Pending: Story = { args: { pending: true } }

/** The last sign-in failed. */
export const Error: Story = {
  args: { error: 'No wallet was found in this browser. Install a wallet, then try again.' },
}

/** A long error wraps inside the panel. */
export const LongText: Story = {
  args: { error: 'Your wallet signature was refused or your session expired. Sign in again. '.repeat(4).trim() },
}
