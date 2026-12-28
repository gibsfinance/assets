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

/** Tiles that stand in for stored item images while the page loads. They carry no data and are hidden from readers. */
const TILE_TONES = [
  'bg-accent',
  'bg-accent-secondary',
  'bg-surface-control',
  'bg-accent-soft',
  'bg-surface-active',
  'bg-accent-secondary',
  'bg-surface-control',
  'bg-accent',
  'bg-surface-active',
  'bg-accent-soft',
  'bg-surface-control',
  'bg-accent-secondary',
] as const

/**
 * The first thing a visitor sees: what gib.show is, what pinning buys, then the button that connects a wallet.
 *
 * @param props - The panel's state and its sign-in handler.
 */
export default function SignInPanel({ pending, error, onSignIn }: SignInPanelProps) {
  return (
    <section className="grid gap-10 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] md:items-center">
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
            className="w-fit rounded-md bg-accent px-5 py-3 font-medium text-content-inverse transition-colors hover:bg-accent-strong focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-60">
            {pending ? 'Waiting for your wallet…' : 'Connect wallet and sign in'}
          </button>
          {error !== null && (
            <p role="alert" className="text-danger-strong">
              {error}
            </p>
          )}
        </div>
      </div>
      <div aria-hidden="true" className="grid grid-cols-4 gap-2 md:gap-3">
        {TILE_TONES.map((tone, index) => (
          <span
            key={index}
            style={{ animationDelay: `${index * 90}ms` }}
            className={`aspect-square rounded-lg ${tone} opacity-80 motion-safe:animate-[tile-in_700ms_ease-out_both]`}
          />
        ))}
      </div>
    </section>
  )
}
