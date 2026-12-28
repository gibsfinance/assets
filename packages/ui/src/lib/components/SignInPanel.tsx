import { useState } from 'react'
import { getApiUrl } from '../utils'

/** What the sign-in panel shows: whether the wallet is being asked, and any error from the last try. */
export type SignInPanelProps = {
  pending: boolean
  error: string | null
  onSignIn: () => void
}

/** The three things a person gets from pinning, in the order they decide. */
const PROMISES = [
  { title: 'Pin a contract.', body: 'Its item images are stored, so they load at once for everyone, hot or not.' },
  {
    title: 'Top up with USD Coin (USDC).',
    body: 'Payment runs through x402 and adds credit to your balance. Images never ask for payment.',
  },
  {
    title: 'Sign in without a password.',
    body: 'Your wallet signs a message to prove the address is yours. It sends no transaction.',
  },
] as const

/**
 * The token logos the mosaic shows. They are gib.show's own answers, so the first screen is the product showing
 * itself: well-known tokens, each served from its own chain at its own address.
 */
const MOSAIC_PATHS = [
  '/image/1/0xdAC17F958D2ee523a2206206994597C13D831ec7',
  '/image/8453/0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
  '/image/1/0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2',
  '/image/1/0x6B175474E89094C44Da98b954EedeAC495271d0F',
  '/image/1/0x1f9840a85d5aF5bf1D1762F925BDADdC4201F984',
  '/image/10/0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85',
  '/image/1/0x514910771AF9Ca656af840dff83E8264EcF986CA',
  '/image/1/0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599',
  '/image/1/0x95aD61b0a150d79219dCF64E1E6Cc01f0B64C4cE',
  '/image/1/0x7D1AfA7B718fb893dB30A3aBc0Cfc608AaCfeBB0',
  '/image/1/0x7Fc66500c84A76Ad7e9c93437bFc5Ac33E2DDaE9',
  '/image/1/0x6982508145454Ce325dDbE47a25d4ec3d2311933',
  '/image/10/0x4200000000000000000000000000000000000042',
  '/image/42161/0x912CE59144191C1204E64559FE8253a0e49E6548',
  '/image/369/0xA1077a294dDE1B09bB078844df40758a5D0f9a27',
  '/image/1/0xc944E90C64B2c07662A292be6244BDf05Cda44a7',
] as const

/**
 * One tile of the mosaic. A tile whose image does not load shows its plain placeholder, never a broken icon.
 *
 * @param props.path - The gib.show image route the tile shows.
 */
function MosaicTile({ path }: { path: string }) {
  const [failed, setFailed] = useState(false)
  return (
    <span className="aspect-square overflow-hidden rounded-lg bg-surface-control">
      {!failed && (
        <img
          src={getApiUrl(path)}
          alt=""
          loading="lazy"
          onError={() => setFailed(true)}
          className="size-full object-cover"
        />
      )}
    </span>
  )
}

/**
 * The first thing a visitor sees: what gib.show is, what pinning buys, then the button that connects a wallet.
 * The mosaic beside it is real gib.show artwork, drifting slowly. Reduced motion keeps it still.
 *
 * @param props - The panel's state and its sign-in handler.
 */
export default function SignInPanel({ pending, error, onSignIn }: SignInPanelProps) {
  return (
    <section className="grid gap-12 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] md:items-center">
      <div className="flex flex-col gap-8">
        <div className="flex flex-col gap-4">
          <h1 className="font-heading text-4xl font-semibold tracking-tight text-content-strong md:text-5xl">
            Keep every item image of your NFT contracts loading at once.
          </h1>
          <p className="max-w-xl text-lg text-content-body">
            gib.show stores the item images of the NFT contracts you pin and serves them at the same addresses to
            everyone. Pinning spends prepaid credit, and nothing else is charged.
          </p>
        </div>
        <ul className="flex flex-col divide-y divide-border-subtle border-y border-border-subtle">
          {PROMISES.map((promise) => (
            <li key={promise.title} className="flex flex-col gap-1 py-4">
              <span className="font-medium text-content-strong">{promise.title}</span>
              <span className="text-content-muted">{promise.body}</span>
            </li>
          ))}
        </ul>
        <div className="flex flex-col gap-3">
          <button
            type="button"
            onClick={onSignIn}
            disabled={pending}
            className="w-fit rounded-md bg-accent px-5 py-3 font-medium text-black transition-colors hover:bg-accent-strong focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:bg-surface-active disabled:text-content-muted">
            {pending ? 'Waiting for your wallet…' : 'Connect wallet and sign in'}
          </button>
          {error !== null && (
            <p role="alert" className="text-danger-strong">
              {error}
            </p>
          )}
        </div>
      </div>
      <div aria-hidden="true" className="overflow-hidden rounded-2xl bg-surface-inset p-3 md:p-4">
        <div className="grid grid-cols-4 gap-2 motion-safe:animate-[mosaic-drift_24s_ease-in-out_infinite_alternate] md:gap-3">
          {MOSAIC_PATHS.map((path) => (
            <MosaicTile key={path} path={path} />
          ))}
        </div>
      </div>
    </section>
  )
}
