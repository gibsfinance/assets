import { useState, type FormEvent } from 'react'
import { formatDollars } from '../utils/account'
import { contractAddressProblem, PIN_CHAINS, pinChainName, pinDraftFrom, type PinDraft } from '../utils/pins'
import ChainMenu from './ChainMenu'

export type { PinDraft }

/** What the add flow knows about the typed contract. Nothing is pinned until the person confirms. */
export type PinPreviewState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'error' }
  | { status: 'ready'; standard: string | null; dailyCostMicroDollars: number }

/** The add form's state: the preview of the typed contract, the pin in progress, and any refusal. */
export type AddContractFormProps = {
  preview: PinPreviewState
  pending: boolean
  error: string | null
  onDraftChange: (draft: PinDraft | null) => void
  onSubmit: (draft: PinDraft) => void
}

/** The default chain the form starts on. */
const DEFAULT_CHAIN_ID = PIN_CHAINS[0].chainId

/**
 * @param preview - The preview state.
 * @returns Whether a token standard was found, so the contract can be pinned.
 */
const canPin = (preview: PinPreviewState): boolean => preview.status === 'ready' && preview.standard !== null

/**
 * Adds a contract. The address is checked as it is typed, the standard and the daily cost are shown before the
 * person confirms, and the button names the cost it will spend from credit.
 *
 * @param props - The preview, the pin's state, and the handlers.
 */
export default function AddContractForm({ preview, pending, error, onDraftChange, onSubmit }: AddContractFormProps) {
  const [chainId, setChainId] = useState(DEFAULT_CHAIN_ID)
  const [address, setAddress] = useState('')
  const problem = contractAddressProblem(address)
  const draft = pinDraftFrom(chainId, address)

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (draft !== null && canPin(preview)) onSubmit(draft)
  }

  return (
    <form onSubmit={handleSubmit} className="flex flex-col gap-5">
      <div className="grid gap-4 sm:grid-cols-[auto_minmax(0,1fr)] sm:items-start">
        <div className="flex flex-col gap-2">
          <span className="text-sm text-content-muted">Chain</span>
          <ChainMenu
            chains={PIN_CHAINS}
            selectedChainId={chainId}
            onSelect={(nextChainId) => {
              setChainId(nextChainId)
              onDraftChange(pinDraftFrom(nextChainId, address))
            }}
          />
        </div>
        <div className="flex flex-col gap-2">
          <label htmlFor="pin-address" className="text-sm text-content-muted">
            Contract address
          </label>
          <input
            id="pin-address"
            value={address}
            onChange={(event) => {
              setAddress(event.target.value)
              onDraftChange(pinDraftFrom(chainId, event.target.value))
            }}
            spellCheck={false}
            autoComplete="off"
            placeholder="0x…"
            aria-invalid={problem !== null}
            aria-describedby="pin-address-help"
            className="w-full rounded-md border border-border-input bg-surface-inset px-3 py-2 font-mono text-content-strong placeholder:text-content-faint focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent aria-invalid:border-danger"
          />
          <p
            id="pin-address-help"
            role={problem === null ? undefined : 'alert'}
            className={problem === null ? 'text-sm text-content-faint' : 'text-sm text-danger-strong'}>
            {problem ?? `Pinning on ${pinChainName(chainId)}. The address is checked as you type.`}
          </p>
        </div>
      </div>
      <div role="status" aria-live="polite" className="text-sm text-content-body">
        <PreviewLine preview={preview} />
      </div>
      <div className="flex flex-col gap-3">
        <button
          type="submit"
          disabled={pending || !canPin(preview)}
          className="w-fit rounded-md bg-accent px-5 py-2.5 font-medium text-content-inverse transition-colors hover:bg-accent-strong focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-50">
          {pending ? 'Pinning…' : pinButtonLabel(preview)}
        </button>
        {error !== null && (
          <p role="alert" className="text-danger-strong">
            {error}
          </p>
        )}
      </div>
    </form>
  )
}

/**
 * @param preview - The preview state.
 * @returns The button's words: the cost it will spend, or the plain action while nothing is confirmed.
 */
const pinButtonLabel = (preview: PinPreviewState): string =>
  preview.status === 'ready' && preview.standard !== null
    ? `Pin for ${formatDollars(preview.dailyCostMicroDollars)} a day`
    : 'Pin contract'

/**
 * @param props - The preview state.
 * @returns The sentence under the address: what the contract is, or why it cannot be pinned.
 */
function PreviewLine({ preview }: { preview: PinPreviewState }) {
  if (preview.status === 'idle')
    return <span className="text-content-faint">Enter a contract address to check it.</span>
  if (preview.status === 'loading') return <span className="text-content-subtle">Checking the contract…</span>
  if (preview.status === 'error')
    return <span className="text-danger-strong">The contract could not be checked. Try again in a moment.</span>
  if (preview.standard === null)
    return <span className="text-danger-strong">No token standard was detected, so this address cannot be pinned.</span>
  return (
    <span>
      <span className="text-content-strong">{preview.standard}</span>
      <span className="text-content-muted">
        {' '}
        · {formatDollars(preview.dailyCostMicroDollars)} a day from your credit
      </span>
    </span>
  )
}
