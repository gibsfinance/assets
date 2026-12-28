import { useState, type FormEvent } from 'react'
import { parseTopUpDollars, TOP_UP_MAX_DOLLARS, TOP_UP_MIN_DOLLARS } from '../utils/account'

/** What the top-up form shows: whether a payment is waiting, and any error or notice from the last one. */
export type TopUpFormProps = {
  pending: boolean
  error: string | null
  notice: string | null
  onSubmit: (dollars: number) => void
}

/**
 * Takes a dollar amount and hands it to `onSubmit` once it passes the same checks as the server.
 *
 * @param props - The form's state and its submit handler.
 */
export default function TopUpForm({ pending, error, notice, onSubmit }: TopUpFormProps) {
  const [amount, setAmount] = useState('10')
  const [amountRejected, setAmountRejected] = useState(false)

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
    <form onSubmit={handleSubmit} className="flex flex-col gap-3">
      <label htmlFor="top-up-amount" className="text-sm text-content-subtle">
        Amount in dollars (${TOP_UP_MIN_DOLLARS} to ${TOP_UP_MAX_DOLLARS.toLocaleString('en-US')})
      </label>
      <div className="flex gap-2">
        <input
          id="top-up-amount"
          inputMode="decimal"
          value={amount}
          onChange={(event) => setAmount(event.target.value)}
          className="w-32 rounded-md border border-border-input bg-surface-inset px-3 py-2 text-content-strong"
        />
        <button
          type="submit"
          disabled={pending}
          className="rounded-md bg-accent px-4 py-2 font-medium text-black disabled:opacity-60">
          {pending ? 'Waiting for payment…' : 'Top up'}
        </button>
      </div>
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
