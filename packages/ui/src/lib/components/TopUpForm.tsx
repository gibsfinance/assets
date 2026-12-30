import { useState, type FormEvent } from 'react'
import { parseTopUpDollars, TOP_UP_MAX_DOLLARS, TOP_UP_MIN_DOLLARS } from '../utils/account'

/** The amounts one tap fills in. The field takes any amount in range as well. */
const PRESET_DOLLARS = [5, 10, 25, 50] as const

/** What the top-up form shows: whether a payment is waiting, and any error or notice from the last one. */
export type TopUpFormProps = {
  pending: boolean
  error: string | null
  notice: string | null
  /** The name of the network the payment settles on, or null while billing does not say. */
  networkName: string | null
  onSubmit: (dollars: number) => void
}

/**
 * Takes a dollar amount, from a preset or typed in, and hands it to `onSubmit` once it passes the same checks as the
 * server. Three steps show what happens next: the wallet asks, the payment settles, and the credit arrives.
 *
 * @param props - The form's state and its submit handler.
 */
export default function TopUpForm({ pending, error, notice, networkName, onSubmit }: TopUpFormProps) {
  const [amount, setAmount] = useState('10')
  const [amountRejected, setAmountRejected] = useState(false)
  const settlementNetwork = networkName ?? 'the payment network'

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const dollars = parseTopUpDollars(amount)
    if (dollars === null) {
      setAmountRejected(true)
      return
    }
    setAmountRejected(false)
    onSubmit(dollars)
  }

  return (
    <form onSubmit={handleSubmit} className="flex flex-col gap-6">
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap gap-2" role="group" aria-label="Preset amounts">
          {PRESET_DOLLARS.map((preset) => (
            <button
              key={preset}
              type="button"
              aria-pressed={amount === String(preset)}
              onClick={() => {
                setAmount(String(preset))
                setAmountRejected(false)
              }}
              className="rounded-md border border-border-input px-4 py-2 tabular-nums text-content-control transition-colors hover:bg-surface-control aria-pressed:border-accent-content aria-pressed:bg-surface-control aria-pressed:text-content-strong">
              ${preset}
            </button>
          ))}
        </div>
        <label htmlFor="top-up-amount" className="text-sm text-content-muted">
          Or another amount, ${TOP_UP_MIN_DOLLARS} to ${TOP_UP_MAX_DOLLARS.toLocaleString('en-US')}
        </label>
        <div className="flex flex-wrap gap-2">
          <input
            id="top-up-amount"
            inputMode="decimal"
            value={amount}
            onChange={(event) => setAmount(event.target.value)}
            className="w-32 rounded-md border border-border-input bg-surface-inset px-3 py-2 tabular-nums text-content-strong"
          />
          <button
            type="submit"
            disabled={pending}
            className="rounded-md bg-accent px-5 py-2 font-medium whitespace-nowrap text-black transition-colors hover:bg-accent-strong disabled:bg-surface-active disabled:text-content-muted">
            {pending ? 'Waiting for your wallet…' : 'Top up'}
          </button>
        </div>
      </div>
      <ol className="flex list-decimal flex-col gap-2 pl-5 text-sm text-content-muted marker:text-content-subtle">
        <li>Confirm the payment in your wallet.</li>
        <li>The payment settles on {settlementNetwork}.</li>
        <li>The credit appears in your balance.</li>
      </ol>
      {amountRejected && (
        <p role="alert" className="text-danger-strong">
          Enter whole cents from ${TOP_UP_MIN_DOLLARS} to ${TOP_UP_MAX_DOLLARS.toLocaleString('en-US')}, such as 10 or
          2.50.
        </p>
      )}
      {error !== null && (
        <p role="alert" className="text-danger-strong">
          {error}
        </p>
      )}
      {notice !== null && (
        <p role="status" className="text-success-strong">
          {notice}
        </p>
      )}
    </form>
  )
}
