import { useState, type ReactNode } from 'react'
import { skipToken, useMutation, useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query'
import AddContractForm, { type PinDraft, type PinPreviewState } from '../components/AddContractForm'
import LedgerTable, { type LedgerTableProps } from '../components/LedgerTable'
import OverviewPanel, { type OverviewPanelProps } from '../components/OverviewPanel'
import PinnedContracts, { type PinnedContractsProps } from '../components/PinnedContracts'
import SignInPanel from '../components/SignInPanel'
import TopUpForm from '../components/TopUpForm'
import {
  fetchLedger,
  fetchSession,
  postSignOut,
  requestTopUp,
  WalletMissingError,
  type Ledger,
  type TopUpOutcome,
} from '../account/account-api'
import {
  addPin,
  fetchBillingStatus,
  fetchPinPreview,
  fetchPins,
  fetchUsage,
  removePin,
  type AddPinResult,
  type BillingStatus,
  type Pin,
  type PinPreview,
  type UsageDay,
} from '../account/pins-api'
import { createPaymentFetch, injectedWallet, signInWithWallet, switchWalletChain } from '../account/wallet'
import { describeAccountError } from '../utils/account'
import { pinChainName, pinKey } from '../utils/pins'
import { truncateAddress } from '../utils/formatting'

/** Days of usage the overview chart shows. */
const USAGE_DAYS = 30

/** Ledger rows shown until the person asks for all of them. */
const RECENT_LEDGER_ROWS = 5

/** The sentence under the add form for a refused add. An accepted add shows nothing. */
const addRefusalMessage = (result: AddPinResult | undefined): string | null => {
  if (result?.kind === 'already-pinned') return 'This contract is already pinned on this account.'
  if (result?.kind === 'not-a-token-contract')
    return 'No token standard was detected, so this address cannot be pinned.'
  return null
}

/** The add form's preview, from the preview query and the draft it was asked about. */
const previewState = (draft: PinDraft | null, query: UseQueryResult<PinPreview>): PinPreviewState => {
  if (draft === null) return { status: 'idle' }
  if (query.isError) return { status: 'error' }
  if (query.data === undefined) return { status: 'loading' }
  return { status: 'ready', standard: query.data.standard, dailyCostMicroDollars: query.data.dailyCostMicroDollars }
}

/** The overview's state, from the three queries it reads and the add-credit section. Any failure shows as a failure. */
const overviewState = (
  ledger: UseQueryResult<Ledger | null>,
  pins: UseQueryResult<Pin[]>,
  usage: UseQueryResult<UsageDay[]>,
  topUp: { action: ReactNode; form: ReactNode },
): OverviewPanelProps => {
  if (ledger.isError || pins.isError || usage.isError) return { status: 'error' }
  if (!ledger.data || !pins.data || !usage.data) return { status: 'loading' }
  const dailyCostMicroDollars = pins.data.reduce((total, pin) => total + pin.dailyCostMicroDollars, 0)
  return {
    status: 'ready',
    balanceMicroDollars: ledger.data.balanceMicroDollars,
    dailyCostMicroDollars,
    usageDays: usage.data,
    action: topUp.action,
    topUp: topUp.form,
  }
}

/** The ledger table's state, read from the ledger query. */
const ledgerTableState = (query: UseQueryResult<Ledger | null>): LedgerTableProps => {
  const ledger = query.data
  if (query.isError || ledger === null) return { status: 'error' }
  if (ledger === undefined) return { status: 'loading' }
  return { status: 'ready', rows: ledger.rows }
}

/** The line under the top-up form after a payment settles. */
const topUpNotice = (outcome: TopUpOutcome | undefined): string | null => {
  if (outcome?.kind !== 'paid') return null
  return outcome.credited ? 'Credit added to your account.' : 'This payment was already credited to your account.'
}

/** What the top-up section shows: a check, a failed check, the form, or the notice that billing is off. */
type TopUpSectionProps = {
  billing: UseQueryResult<BillingStatus>
  billingOff: boolean
  networkName: string | null
  pending: boolean
  error: string | null
  notice: string | null
  onSubmit: (dollars: number) => void
}

/** The top-up part of the page. Billing off, from the status or the last payment, replaces the form with a notice. */
function TopUpSection(props: TopUpSectionProps) {
  if (props.billing.isPending) return <p className="text-content-subtle">Checking billing…</p>
  if (props.billing.isError)
    return (
      <p role="alert" className="text-danger-strong">
        Billing status could not be checked.
      </p>
    )
  if (props.billing.data?.enabled === false || props.billingOff) {
    return <p className="text-content-subtle">Billing is not enabled on this server.</p>
  }
  return (
    <TopUpForm
      pending={props.pending}
      error={props.error}
      notice={props.notice}
      networkName={props.networkName}
      onSubmit={props.onSubmit}
    />
  )
}

/** Maps the pinned-contracts query and the removal in progress to the list's props. */
const pinnedState = (
  query: UseQueryResult<Pin[]>,
  removal: { key: string | null; error: string | null; onRemove: (pin: Pin) => void },
): PinnedContractsProps => {
  if (query.isError) return { status: 'error' }
  if (query.data === undefined) return { status: 'loading' }
  return {
    status: 'ready',
    pins: query.data,
    removingKey: removal.key,
    removeError: removal.error,
    onRemove: removal.onRemove,
  }
}

/**
 * The account page. Signed out, it explains gib.show and offers the wallet. Signed in, it reads top to bottom: the
 * balance summary with the add-credit section, the pinned contracts with the add flow, and the ledger.
 */
export default function Account() {
  const queryClient = useQueryClient()
  const [draft, setDraft] = useState<PinDraft | null>(null)
  const [topUpOpen, setTopUpOpen] = useState(false)
  const [addOpen, setAddOpen] = useState(false)
  const [ledgerAll, setLedgerAll] = useState(false)
  const billing = useQuery({ queryKey: ['account', 'billing-status'], queryFn: fetchBillingStatus })
  const session = useQuery({ queryKey: ['account', 'session'], queryFn: fetchSession })
  const signedIn = Boolean(session.data)
  const ledger = useQuery({ queryKey: ['account', 'ledger'], queryFn: fetchLedger, enabled: signedIn })
  const pins = useQuery({ queryKey: ['account', 'pins'], queryFn: fetchPins, enabled: signedIn })
  const usage = useQuery({
    queryKey: ['account', 'usage', USAGE_DAYS],
    queryFn: () => fetchUsage(USAGE_DAYS),
    enabled: signedIn,
  })
  const preview = useQuery({
    queryKey: ['account', 'pin-preview', draft],
    queryFn: draft === null ? skipToken : () => fetchPinPreview(draft.chainId, draft.address),
    enabled: signedIn,
  })
  const refreshAccount = () => queryClient.invalidateQueries({ queryKey: ['account'] })
  const refreshPins = () => queryClient.invalidateQueries({ queryKey: ['account', 'pins'] })

  const signIn = useMutation({ mutationFn: () => signInWithWallet(injectedWallet()), onSuccess: refreshAccount })
  const signOut = useMutation({ mutationFn: postSignOut, onSuccess: refreshAccount })
  const add = useMutation({
    mutationFn: (next: PinDraft) => addPin(next.chainId, next.address),
    onSuccess: (result) => {
      if (result.kind !== 'added') return
      setAddOpen(false)
      // The first day is charged on pin, so the balance changes with the list.
      void refreshPins()
      void refreshAccount()
    },
  })
  const remove = useMutation({
    mutationFn: (target: Pin) => removePin(target.chainId, target.address),
    onSuccess: refreshAccount,
  })
  const topUp = useMutation({
    mutationFn: async (dollars: number) => {
      const ethereum = injectedWallet()
      if (ethereum === undefined) throw new WalletMissingError('no wallet is installed')
      await switchWalletChain(ethereum, billing.data?.network.chainId)
      return requestTopUp(await createPaymentFetch(ethereum, { maxDollars: dollars }), dollars)
    },
    onSuccess: () => {
      // Keep the form open after a payment, so its notice stays on screen.
      setTopUpOpen(true)
      void refreshAccount()
    },
  })

  const addError = add.isError ? describeAccountError(add.error) : addRefusalMessage(add.data)
  const removeError = remove.isError ? describeAccountError(remove.error) : null
  const pinsView = pinnedState(pins, {
    key: remove.isPending && remove.variables ? pinKey(remove.variables) : null,
    error: removeError,
    onRemove: (target) => remove.mutate(target),
  })
  const addView = {
    preview: previewState(draft, preview),
    pending: add.isPending,
    error: addError,
    onDraftChange: setDraft,
    onSubmit: (next: PinDraft) => add.mutate(next),
  }
  const paymentNetworkName = signedIn && billing.data ? pinChainName(billing.data.network.chainId) : undefined
  const addShown = addOpen || pins.data?.length === 0
  const ledgerState = ledgerTableState(ledger)
  const hasMoreLedgerRows = ledgerState.status === 'ready' && ledgerState.rows.length > RECENT_LEDGER_ROWS
  const ledgerView: LedgerTableProps =
    ledgerState.status === 'ready' && !ledgerAll
      ? { status: 'ready', rows: ledgerState.rows.slice(0, RECENT_LEDGER_ROWS) }
      : ledgerState
  const balanceEmpty = ledger.data?.balanceMicroDollars === 0
  const topUpShown = topUpOpen || balanceEmpty
  const topUpForm = topUpShown ? (
    <div className="flex flex-col gap-4">
      <h3 className="font-heading text-lg font-semibold text-content-strong">Top up</h3>
      <TopUpSection
        billing={billing}
        billingOff={topUp.data?.kind === 'billing-off'}
        networkName={paymentNetworkName ?? null}
        pending={topUp.isPending}
        error={topUp.isError ? describeAccountError(topUp.error) : null}
        notice={topUpNotice(topUp.data)}
        onSubmit={(dollars) => topUp.mutate(dollars)}
      />
    </div>
  ) : undefined
  const topUpButton = topUpShown ? undefined : (
    <button
      type="button"
      onClick={() => setTopUpOpen(true)}
      className="rounded-md bg-accent px-4 py-2.5 font-medium text-black hover:bg-accent-strong focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">
      Top up
    </button>
  )

  return (
    <main className="mx-auto flex max-w-6xl flex-col gap-10 px-6 py-10 md:gap-12 md:py-12">
      {session.isPending && <p className="text-content-subtle">Checking your session…</p>}
      {session.isError && (
        <p role="alert" className="text-danger-strong">
          Your session could not be checked. Reload the page to try again.
        </p>
      )}
      {session.isSuccess && !signedIn && (
        <SignInPanel
          pending={signIn.isPending}
          error={signIn.isError ? describeAccountError(signIn.error) : null}
          onSignIn={() => signIn.mutate()}
        />
      )}
      {signedIn && session.data && (
        <>
          <header className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex flex-col gap-1">
              <h1 className="font-heading text-3xl font-semibold text-content-strong">Your account</h1>
              <p className="font-mono text-sm text-content-muted">{truncateAddress(session.data.walletAddress)}</p>
            </div>
            <button
              type="button"
              onClick={() => signOut.mutate()}
              className="rounded-md px-3 py-2 text-sm text-content-control underline-offset-4 hover:underline">
              Sign out
            </button>
          </header>
          <OverviewPanel {...overviewState(ledger, pins, usage, { action: topUpButton, form: topUpForm })} />
          <section className="flex flex-col gap-6" aria-labelledby="pinned-heading">
            <div className="flex flex-wrap items-end justify-between gap-4">
              <h2 id="pinned-heading" className="font-heading text-2xl font-semibold text-content-strong">
                Pinned collections
              </h2>
              {!addShown && (
                <button
                  type="button"
                  onClick={() => setAddOpen(true)}
                  className="rounded-md border border-border-input px-3 py-2 text-content-control transition-colors hover:bg-surface-control focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">
                  + Pin a contract
                </button>
              )}
            </div>
            <PinnedContracts {...pinsView} />
            {addShown && (
              <div className="flex flex-col gap-5">
                <h3 className="font-heading text-lg font-semibold text-content-strong">Pin a contract</h3>
                <AddContractForm {...addView} paymentNetworkName={paymentNetworkName} />
              </div>
            )}
          </section>
          <section className="flex flex-col gap-6" aria-labelledby="ledger-heading">
            <div className="flex flex-wrap items-end justify-between gap-4">
              <h2 id="ledger-heading" className="font-heading text-2xl font-semibold text-content-strong">
                {ledgerAll ? 'All activity' : 'Recent activity'}
              </h2>
              {hasMoreLedgerRows && (
                <button
                  type="button"
                  onClick={() => setLedgerAll((current) => !current)}
                  className="rounded-md px-2 py-1 text-content-control underline-offset-4 hover:underline">
                  {ledgerAll ? 'Show recent only' : 'Show all'}
                </button>
              )}
            </div>
            <LedgerTable {...ledgerView} />
          </section>
        </>
      )}
    </main>
  )
}
