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
  if (failed) return <span aria-hidden="true" className="size-14 rounded-md bg-surface-control" />
  return (
    <img
      src={getApiUrl(`/image/${chainId}/${address}/${tokenNumber}`)}
      alt=""
      loading="lazy"
      onError={() => setFailed(true)}
      className="size-14 rounded-md bg-surface-control object-cover"
    />
  )
}

/** One figure in a pin's row. The label and the figure never wrap. */
function Stat({ label, children }: { label: string; children: string }) {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="whitespace-nowrap text-xs text-content-muted">{label}</dt>
      <dd className="whitespace-nowrap tabular-nums text-content-body">{children}</dd>
    </div>
  )
}

/**
 * One pinned contract. Removing it takes two steps: the first names what happens, the second does it.
 *
 * @param props - The pin, whether its removal is running, and the handler for the second step.
 */
function PinRow({ pin, removing, onRemove }: { pin: Pin; removing: boolean; onRemove: () => void }) {
  const [confirming, setConfirming] = useState(false)
  const short = truncateAddress(pin.address)
  return (
    <li className="flex flex-col gap-5 py-6 lg:flex-row lg:items-center lg:gap-8">
      <div className="flex gap-2" aria-hidden="true">
        {PREVIEW_TOKEN_NUMBERS.map((tokenNumber) => (
          <PreviewImage key={tokenNumber} chainId={pin.chainId} address={pin.address} tokenNumber={tokenNumber} />
        ))}
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="text-sm text-content-muted">{pinChainName(pin.chainId)}</span>
        <div className="flex items-center gap-2">
          <span
            className={
              pin.name === null ? 'font-mono text-content-strong' : 'truncate font-medium text-content-strong'
            }>
            {pin.name ?? short}
          </span>
          <CopyButton variant="icon" text={pin.address} label="Copy address" />
        </div>
        {pin.name !== null && <span className="font-mono text-sm text-content-muted">{short}</span>}
        <span className="text-sm text-content-muted">
          {pin.standard === null ? 'Standard not recorded' : standardName(pin.standard)}
        </span>
      </div>
      <dl className="grid flex-1 grid-cols-2 gap-x-8 gap-y-4 text-sm sm:grid-cols-4">
        <Stat label="Items stored">{pin.itemsStored.toLocaleString('en-US')}</Stat>
        <Stat label="Bytes stored">{formatBytes(pin.bytesStored)}</Stat>
        <Stat label="Last invalidated">
          {pin.lastInvalidatedAt === null ? 'Never' : new Date(pin.lastInvalidatedAt).toLocaleDateString()}
        </Stat>
        <Stat label="Cost">{`${formatCost(pin.dailyCostMicroDollars)} a day`}</Stat>
      </dl>
      {confirming ? (
        <div className="flex flex-col gap-3 lg:w-64">
          <p className="text-sm text-content-body">
            Stop pinning {short}? Its images go back to the usual rule: stored only while they are hot.
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={removing}
              onClick={onRemove}
              className="rounded-md bg-danger px-3 py-2 text-sm font-medium text-content-inverse hover:bg-danger-hover disabled:opacity-60">
              {removing ? 'Stopping…' : 'Stop pinning'}
            </button>
            <button
              type="button"
              disabled={removing}
              onClick={() => setConfirming(false)}
              className="rounded-md border border-border-input px-3 py-2 text-sm text-content-control hover:bg-surface-control">
              Keep pinning
            </button>
          </div>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => setConfirming(true)}
          className="w-fit rounded-md px-3 py-2 text-sm text-content-control underline-offset-4 hover:text-danger hover:underline">
          Remove
        </button>
      )}
    </li>
  )
}

/**
 * The account's pinned contracts. Each row shows what the pin stores and costs, and a few of its item images.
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
  if (props.pins.length === 0)
    return <p className="text-content-subtle">No contracts pinned yet. Pin one below to store its item images.</p>
  return (
    <div className="flex flex-col gap-4">
      <ul className="flex flex-col divide-y divide-border-subtle border-y border-border-subtle">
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
