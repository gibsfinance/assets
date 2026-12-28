/** What the sign-in panel shows: whether the wallet is being asked, and any error from the last try. */
export type SignInPanelProps = {
  pending: boolean
  error: string | null
  onSignIn: () => void
}

/**
 * Asks the person to sign in with a browser wallet. The wallet signs a message, so this costs nothing.
 *
 * @param props - The panel's state and its sign-in handler.
 */
export default function SignInPanel({ pending, error, onSignIn }: SignInPanelProps) {
  return (
    <section className="flex flex-col gap-3">
      <h2 className="text-lg font-semibold text-content-strong">Sign in with your wallet</h2>
      <p className="text-content-subtle">
        Your wallet signs a message to prove the address is yours. It sends no transaction and costs nothing.
      </p>
      <button
        type="button"
        onClick={onSignIn}
        disabled={pending}
        className="w-fit rounded-md bg-accent px-4 py-2 font-medium text-black disabled:opacity-60">
        {pending ? 'Waiting for your wallet…' : 'Sign in with wallet'}
      </button>
      {error !== null && (
        <p role="alert" className="text-danger-strong">
          {error}
        </p>
      )}
    </section>
  )
}
