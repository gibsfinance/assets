import { useMutation, useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query'
import BalancePanel, { type BalancePanelProps } from '../components/BalancePanel'
import LedgerTable, { type LedgerTableProps } from '../components/LedgerTable'
import SignInPanel from '../components/SignInPanel'
import TopUpForm from '../components/TopUpForm'
import {
  fetchLedger,
  fetchSession,
  postSignOut,
  probeBillingEnabled,
  requestTopUp,
  WalletMissingError,
  type Ledger,
  type TopUpOutcome,
} from '../account/account-api'
import { createPaymentFetch, injectedWallet, signInWithWallet } from '../account/wallet'
import { describeAccountError, spentLastDayMicroDollars } from '../utils/account'

/** The balance panel's state, read from the ledger query. */
const balancePanelState = (query: UseQueryResult<Ledger | null>): BalancePanelProps => {
  const ledger = query.data
  if (query.isError || ledger === null) return { status: 'error' }
  if (ledger === undefined) return { status: 'loading' }
  return {
    status: 'ready',
    balanceMicroDollars: ledger.balanceMicroDollars,
    spentLastDayMicroDollars: spentLastDayMicroDollars(ledger.rows, Date.now()),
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
  billing: UseQueryResult<boolean>
  billingOff: boolean
  pending: boolean
  error: string | null
  notice: string | null
  onSubmit: (dollars: number) => void
}

/** The top-up part of the page. Billing off, from either check, replaces the form with a notice. */
function TopUpSection(props: TopUpSectionProps) {
  if (props.billing.isPending) return <p className="text-content-subtle">Checking billing…</p>
  if (props.billing.isError)
    return (
      <p role="alert" className="text-danger-strong">
        Billing status could not be checked.
      </p>
    )
  if (props.billing.data === false || props.billingOff) {
    return <p className="text-content-subtle">Billing is not enabled on this server.</p>
  }
  return <TopUpForm pending={props.pending} error={props.error} notice={props.notice} onSubmit={props.onSubmit} />
}

/**
 * The account page: sign in with a wallet, then the balance, a top-up, and the ledger.
 * Billing off hides the top-up form and says so.
 */
export default function Account() {
  const queryClient = useQueryClient()
  const billing = useQuery({ queryKey: ['account', 'billing-enabled'], queryFn: probeBillingEnabled })
  const session = useQuery({ queryKey: ['account', 'session'], queryFn: fetchSession })
  const signedIn = Boolean(session.data)
  const ledger = useQuery({ queryKey: ['account', 'ledger'], queryFn: fetchLedger, enabled: signedIn })
  const refreshAccount = () => queryClient.invalidateQueries({ queryKey: ['account'] })

  const signIn = useMutation({ mutationFn: () => signInWithWallet(injectedWallet()), onSuccess: refreshAccount })
  const signOut = useMutation({ mutationFn: postSignOut, onSuccess: refreshAccount })
  const topUp = useMutation({
    mutationFn: async (dollars: number) => {
      const ethereum = injectedWallet()
      if (ethereum === undefined) throw new WalletMissingError('no wallet is installed')
      return requestTopUp(await createPaymentFetch(ethereum), dollars)
    },
    onSuccess: refreshAccount,
  })

  return (
    <main className="mx-auto flex max-w-4xl flex-col gap-8 p-6">
      <h1 className="text-2xl font-semibold text-content-strong">Billing</h1>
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
      {signedIn && (
        <>
          <section className="flex items-center justify-between gap-4">
            <p className="font-mono text-sm text-content-body">Signed in as {session.data?.walletAddress}</p>
            <button type="button" onClick={() => signOut.mutate()} className="text-sm text-accent-content underline">
              Sign out
            </button>
          </section>
          <BalancePanel {...balancePanelState(ledger)} />
          <TopUpSection
            billing={billing}
            billingOff={topUp.data?.kind === 'billing-off'}
            pending={topUp.isPending}
            error={topUp.isError ? describeAccountError(topUp.error) : null}
            notice={topUpNotice(topUp.data)}
            onSubmit={(dollars) => topUp.mutate(dollars)}
          />
          <LedgerTable {...ledgerTableState(ledger)} />
        </>
      )}
    </main>
  )
}
