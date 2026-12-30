import { useState, type FormEvent } from 'react'
import { formatCost } from '../utils/account'
import {
  contractAddressProblem,
  PIN_CHAINS,
  pinChainName,
  pinDraftFrom,
  standardName,
  type PinDraft,
} from '../utils/pins'
import ChainMenu from './ChainMenu'
import { PreviewImage } from './PinnedContracts'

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
  /** The payment network's name. Shown so a person sees that the pin chain and the payment chain are separate. */
  paymentNetworkName?: string
  pending: boolean
  error: string | null
  onDraftChange: (draft: PinDraft | null) => void
  onSubmit: (draft: PinDraft) => void
}

/** The default chain the form starts on. */
const DEFAULT_CHAIN_ID = PIN_CHAINS[0].chainId

/** Token numbers of the sample images the preview card shows. */
const SAMPLE_TOKEN_NUMBERS = [1, 2, 3] as const

/**
 * @param preview - The preview state.
 * @returns Whether a token standard was found, so the contract can be pinned.
 */
const canPin = (preview: PinPreviewState): boolean => preview.status === 'ready' && preview.standard !== null

/**
 * @param preview - The preview state.
 * @returns The button's words: the cost it will spend, or the plain action while nothing is confirmed.
 */
const pinButtonLabel = (preview: PinPreviewState): string =>
  preview.status === 'ready' && preview.standard !== null
    ? `Pin for ${formatCost(preview.dailyCostMicroDollars)} a day`
    : 'Pin contract'

/**
 * The sentence under the preview when there is no card to show: what is happening, or why the contract cannot be
 * pinned.
 *
 * @param props.preview - The preview state.
 */
function PreviewLine({ preview }: { preview: PinPreviewState }) {
  if (preview.status === 'idle')
    return <span className="text-content-muted">Enter a contract address to check it.</span>
  if (preview.status === 'loading') return <span className="text-content-subtle">Checking the contract…</span>
  if (preview.status === 'error')
    return <span className="text-danger-strong">The contract could not be checked. Try again in a moment.</span>
  return <span className="text-danger-strong">No token standard was detected, so this address cannot be pinned.</span>
}

/**
 * The preview card for a valid token contract: its standard, three sample images, and the daily cost. Any other
 * state falls back to one sentence.
 *
 * @param props.preview - The preview state.
 * @param props.draft - The contract typed in, or null while the address is incomplete.
 */
function PreviewPanel({ preview, draft }: { preview: PinPreviewState; draft: PinDraft | null }) {
  if (preview.status !== 'ready' || preview.standard === null || draft === null)
    return <PreviewLine preview={preview} />
  return (
    <div className="flex flex-wrap items-center gap-6 rounded-lg border border-border-subtle bg-surface-inset p-4">
      <div className="flex gap-2" aria-hidden="true">
        {SAMPLE_TOKEN_NUMBERS.map((tokenNumber) => (
          <PreviewImage key={tokenNumber} chainId={draft.chainId} address={draft.address} tokenNumber={tokenNumber} />
        ))}
      </div>
      <dl className="grid gap-x-8 gap-y-3 sm:grid-cols-2">
        <div className="flex flex-col gap-0.5">
          <dt className="whitespace-nowrap text-xs text-content-muted">Token standard</dt>
          <dd className="whitespace-nowrap text-content-strong">{standardName(preview.standard)}</dd>
        </div>
        <div className="flex flex-col gap-0.5">
          <dt className="whitespace-nowrap text-xs text-content-muted">Cost from your credit</dt>
          <dd className="whitespace-nowrap tabular-nums text-content-strong">{`${formatCost(preview.dailyCostMicroDollars)} a day`}</dd>
        </div>
      </dl>
    </div>
  )
}

/**
 * Adds a contract, in one considered step: the chain, the address, then a preview card with the token standard,
 * sample images and the daily cost. The address is checked as it is typed, and the button names the cost it spends
 * from credit. Nothing is pinned until that button is pressed.
 *
 * @param props - The preview, the pin's state, and the handlers.
 */
export default function AddContractForm({
  preview,
  pending,
  error,
  onDraftChange,
  onSubmit,
  paymentNetworkName,
}: AddContractFormProps) {
  const [chainId, setChainId] = useState(DEFAULT_CHAIN_ID)
  const [address, setAddress] = useState('')
  const problem = contractAddressProblem(address)
  const draft = pinDraftFrom(chainId, address)

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (draft !== null && canPin(preview)) onSubmit(draft)
  }

  return (
    <form onSubmit={handleSubmit} className="flex flex-col gap-6">
      <div className="grid gap-5 sm:grid-cols-[auto_minmax(0,1fr)] sm:items-start">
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
          {paymentNetworkName !== undefined && (
            <p className="max-w-xs text-sm text-content-muted">
              The chain is where the contract lives. Payments settle on {paymentNetworkName}, a separate choice.
            </p>
          )}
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
            className={problem === null ? 'text-sm text-content-muted' : 'text-sm text-danger-strong'}>
            {problem ?? `Pinning on ${pinChainName(chainId)}. The address is checked as you type.`}
          </p>
        </div>
      </div>
      <div role="status" aria-live="polite">
        <PreviewPanel preview={preview} draft={draft} />
      </div>
      <div className="flex flex-col gap-3">
        <button
          type="submit"
          disabled={pending || !canPin(preview)}
          className="w-fit rounded-md bg-accent px-5 py-2.5 font-medium text-black transition-colors hover:bg-accent-strong focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:bg-surface-active disabled:text-content-muted">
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
