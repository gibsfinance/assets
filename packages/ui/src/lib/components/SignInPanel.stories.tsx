import type { Meta, StoryObj } from '@storybook/react-vite'
import type { SignInPanelProps } from './SignInPanel'
import SignInPanel from './SignInPanel'

const meta = {
  title: 'Components/SignInPanel',
  component: SignInPanel,
  args: { pending: false, error: null, onSignIn: () => undefined },
} satisfies Meta<SignInPanelProps>

export default meta
type Story = StoryObj<SignInPanelProps>

/** The first screen a visitor sees, before any wallet is connected. */
export const Default: Story = {}

/** The wallet has been asked to sign and has not answered yet. */
export const Waiting: Story = { args: { pending: true } }

/** The last try was refused. The sentence says what to do next. */
export const Refused: Story = {
  args: { error: 'Your wallet signature was refused or your session expired. Sign in again.' },
}

/** A long refusal still wraps inside the column. */
export const LongText: Story = {
  args: {
    error:
      'No wallet was found in this browser, or the wallet is on a network this server does not accept sign-in from. Install or switch to a supported wallet, then try again from this page.',
  },
}
