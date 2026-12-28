import type { Meta, StoryObj } from '@storybook/react-vite'
import type { ChainMenuProps } from './ChainMenu'
import ChainMenu from './ChainMenu'
import { PIN_CHAINS } from '../utils/pins'

const meta = {
  title: 'Components/ChainMenu',
  component: ChainMenu,
  args: { chains: PIN_CHAINS, selectedChainId: 8453, onSelect: () => undefined },
} satisfies Meta<ChainMenuProps>

export default meta
type Story = StoryObj<ChainMenuProps>

/** The menu closed, showing the chain picked. */
export const Closed: Story = {}

/** A menu with a single chain on offer. */
export const SingleChain: Story = { args: { chains: PIN_CHAINS.slice(0, 1), selectedChainId: 1 } }

/** A chain identifier this list does not name still reads as a chain. */
export const UnnamedChain: Story = { args: { selectedChainId: 999_999 } }
