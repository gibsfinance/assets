import { useState } from 'react'
import type { Pin } from '../account/pins-api'
import { getApiUrl } from '../utils'
import { formatBytes, truncateAddress } from '../utils/formatting'
import { formatCost } from '../utils/account'
import { pinChainName, pinKey, standardName } from '../utils/pins'
import CopyButton from './CopyButton'

/** The pinned-contracts list's state: loading, failed, or the pins with the removal in progress. */
export type PinnedContractsProps =
  | { status: 'loading' }
  | { status: 'error' }
  | {
      status: 'ready'
      pins: readonly Pin[]
      removingKey: string | null
      removeError: string | null
      onRemove: (pin: Pin) => void
    }

/** Token numbers whose images preview each pin. Their images are fetched from the same route the public uses. */
const PREVIEW_TOKEN_NUMBERS = [1, 2, 3] as const

/** One item image of a contract. A failed load shows a plain tile, never a broken-image icon. */
export function PreviewImage({
  chainId,
  address,
  tokenNumber,
}: {
  chainId: number
  address: string
  tokenNumber: number
}) {
  const [failed, setFailed] = useState(false)
  if (failed) return <span aria-hidden="true" className="size-14 rounded-lg bg-surface-control" />
  return (
    <img
      src={getApiUrl(`/image/${chainId}/${address}/${tokenNumber}`)}
      alt=""
      loading="lazy"
      onError={() => setFailed(true)}
      className="size-14 rounded-lg bg-surface-control object-cover"
    />
  )
}

/** One figure in a pin's details. The label and the figure never wrap. */
function Stat({ label, children }: { label: string; children: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <dt className="whitespace-nowrap text-xs text-content-muted">{label}</dt>
      <dd className="whitespace-nowrap tabular-nums text-content-body">{children}</dd>
    </div>
  )
}

/**
 * The part of a pin a person opens on purpose: its address, standard, stored figures, and removal. Removing takes
 * two steps: a quiet link names what happens, then the confirmation does it.
 *
 * @param props - The pin, whether its removal is running, and the handler for the second step.
 */
function PinDetails({ pin, removing, onRemove }: { pin: Pin; removing: boolean; onRemove: () => void }) {
  const [confirming, setConfirming] = useState(false)
  const short = truncateAddress(pin.address)
  return (
    <div className="flex flex-col gap-4 pt-3">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        {pin.name !== null && <span className="font-mono">{short}</span>}
        <CopyButton variant="icon" text={pin.address} label="Copy address" />
        <span>{pin.standard === null ? 'Standard not recorded' : standardName(pin.standard)}</span>
      </div>
      <dl className="grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-4">
        <Stat label="Items stored">{pin.itemsStored.toLocaleString('en-US')}</Stat>
        <Stat label="Bytes stored">{formatBytes(pin.bytesStored)}</Stat>
        <Stat label="Last invalidated">
          {pin.lastInvalidatedAt === null ? 'Never' : new Date(pin.lastInvalidatedAt).toLocaleDateString()}
        </Stat>
      </dl>
      {confirming ? (
        <div className="flex flex-wrap items-center gap-3">
          <p className="mr-auto text-content-body">
            Stop pinning {short}? Its images go back to the usual rule: stored only while they are hot.
          </p>
          <button
            type="button"
            disabled={removing}
            onClick={onRemove}
            className="rounded-md bg-danger px-3 py-2 font-medium text-content-inverse hover:bg-danger-hover disabled:opacity-60">
            {removing ? 'Stopping…' : 'Stop pinning'}
          </button>
          <button
            type="button"
            disabled={removing}
            onClick={() => setConfirming(false)}
            className="rounded-md px-3 py-2 text-content-control hover:bg-surface-control">
            Keep pinning
          </button>
        </div>
      ) : (
        <div>
          <button
            type="button"
            onClick={() => setConfirming(true)}
            className="rounded-md px-2 py-1 text-content-muted underline-offset-4 hover:text-danger hover:underline">
            Remove
          </button>
        </div>
      )}
    </div>
  )
}

/**
 * One pinned contract, at a glance: its item pictures, name, chain and cost a day. Its address, stored figures and
 * removal sit behind a details disclosure.
 *
 * @param props - The pin, whether its removal is running, and the handler for the second step.
 */
function PinRow({ pin, removing, onRemove }: { pin: Pin; removing: boolean; onRemove: () => void }) {
  return (
    <li className="flex flex-col py-5">
      <div className="flex items-center gap-4">
        <div className="flex shrink-0 gap-2" aria-hidden="true">
          {PREVIEW_TOKEN_NUMBERS.map((tokenNumber) => (
            <PreviewImage key={tokenNumber} chainId={pin.chainId} address={pin.address} tokenNumber={tokenNumber} />
          ))}
        </div>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span
            className={
              pin.name === null
                ? 'min-w-0 truncate font-mono text-content-strong'
                : 'min-w-0 truncate font-medium text-content-strong'
            }>
            {pin.name ?? truncateAddress(pin.address)}
          </span>
          <span className="text-sm text-content-muted">{pinChainName(pin.chainId)}</span>
        </div>
        <span className="whitespace-nowrap font-medium tabular-nums text-content-body">
          {`${formatCost(pin.dailyCostMicroDollars)} a day`}
        </span>
      </div>
      <details className="group text-sm text-content-muted">
        <summary className="mt-3 w-fit cursor-pointer list-none rounded-md hover:text-content-body">Details</summary>
        <PinDetails pin={pin} removing={removing} onRemove={onRemove} />
      </details>
    </li>
  )
}

/**
 * The account's pinned contracts. Each row shows its item pictures, name, chain and cost a day.
 *
 * @param props - The list's state and the handler that removes a pin.
 */
export default function PinnedContracts(props: PinnedContractsProps) {
  if (props.status === 'loading') return <p className="text-content-subtle">Loading your pinned contracts…</p>
  if (props.status === 'error')
    return (
      <p role="alert" className="text-danger-strong">
        Your pinned contracts could not be loaded. Reload the page to try again.
      </p>
    )
  if (props.pins.length === 0) return <p className="text-content-muted">No contracts pinned yet.</p>
  return (
    <div className="flex flex-col gap-4">
      <ul className="flex flex-col divide-y divide-border-subtle">
        {props.pins.map((pin) => (
          <PinRow
            key={pinKey(pin)}
            pin={pin}
            removing={props.removingKey === pinKey(pin)}
            onRemove={() => props.onRemove(pin)}
          />
        ))}
      </ul>
      {props.removeError !== null && (
        <p role="alert" className="text-danger-strong">
          {props.removeError}
        </p>
      )}
    </div>
  )
}
