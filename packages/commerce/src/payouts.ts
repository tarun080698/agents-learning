import type { PayoutAccountStatus, PayoutsView, PayoutView, ProviderMode } from "@trip/protocol";
import { modeFor, PAYOUT, payoutsEnabled, providerKey, type Env } from "./config";
import { CommerceError, iso, isoOrNull, isUuid, jsonb, num, shortId, type Db, type Sql } from "./db";
import { formatMoney } from "./money";
import { notify } from "./notify";
import { ProviderError, stripeApi, type Fetch } from "./providers";
import { appendEntry } from "./wallet";

/*
 * Creator payouts (Phase 3, behind PAYOUTS=1). A creator connects a payout account (Stripe Connect Express, or a mock
 * one), then moves confirmed cash creator credit to it. Demo credit is never paid out. Each payout takes the amount out
 * of the wallet in the same transaction that records it (wallet entry 'payout:<id>'), so the same credit cannot be
 * paid twice; a payout that fails or is sent back puts it back ('payout:<id>:returned').
 */

export interface AccountState {
  status: PayoutAccountStatus;
  payoutsEnabled: boolean;
  detailsSubmitted: boolean;
  requirements: string[];
  disabledReason: string | null;
}

export interface PayoutProvider {
  readonly name: "mock" | "stripe";
  readonly mode: ProviderMode;
  createAccount(a: { userId: string; email: string | null; country: string }): Promise<{ accountRef: string; state: AccountState }>;
  onboardingLink(a: { accountRef: string; refreshUrl: string; returnUrl: string }): Promise<{ url: string }>;
  account(a: { accountRef: string }): Promise<AccountState>;
  transfer(a: { accountRef: string; amountMinor: number; currency: string; payoutId: string }): Promise<{ transferRef: string }>;
}

/** Mock: the account is ready at once and transfers succeed (MOCK_PAYOUT_FAIL=1 makes them fail). No network. */
export function mockPayoutProvider(env: Env = process.env): PayoutProvider {
  const ready: AccountState = { status: "active", payoutsEnabled: true, detailsSubmitted: true, requirements: [], disabledReason: null };
  return {
    name: "mock",
    mode: "mock",
    async createAccount() { return { accountRef: `acct_mock_${shortId(9)}`, state: ready }; },
    async onboardingLink({ returnUrl }) { return { url: returnUrl }; },
    async account() { return ready; },
    async transfer() {
      if (env.MOCK_PAYOUT_FAIL === "1") throw new ProviderError("declined", "The test payout was refused (MOCK_PAYOUT_FAIL).");
      return { transferRef: `tr_mock_${shortId(9)}` };
    },
  };
}

export interface StripeAccount {
  id: string; payouts_enabled?: boolean; details_submitted?: boolean; capabilities?: { transfers?: string };
  requirements?: { currently_due?: string[] | null; past_due?: string[] | null; disabled_reason?: string | null } | null;
}

/** What a Stripe account object says about payouts. */
export function stripeAccountState(a: StripeAccount): AccountState {
  const requirements = [...new Set([...(a.requirements?.past_due ?? []), ...(a.requirements?.currently_due ?? [])])];
  const disabledReason = a.requirements?.disabled_reason ?? null;
  const transfers = a.capabilities?.transfers;
  const payoutsEnabled = !!a.payouts_enabled && (transfers == null || transfers === "active");
  const detailsSubmitted = !!a.details_submitted;
  const status: PayoutAccountStatus = disabledReason?.startsWith("rejected") ? "disabled"
    : payoutsEnabled ? "active"
    : !detailsSubmitted ? "pending"
    : "restricted";
  return { status, payoutsEnabled, detailsSubmitted, requirements, disabledReason };
}

/** Stripe Connect Express (test mode with an sk_test_ key). The platform pays creators with transfers to their account. */
export function stripePayoutProvider(o: { key: string; mode: Exclude<ProviderMode, "mock">; fetch?: Fetch }): PayoutProvider {
  const api = stripeApi({ key: o.key, fetch: o.fetch });
  return {
    name: "stripe",
    mode: o.mode,
    async createAccount({ userId, email, country }) {
      const a = await api.post<StripeAccount>("/accounts", {
        type: "express",
        country,
        business_type: "individual",
        "capabilities[transfers][requested]": "true",
        "metadata[user_id]": userId,
        ...(email ? { email } : {}),
      }, `payout_account:${userId}`);
      return { accountRef: a.id, state: stripeAccountState(a) };
    },
    async onboardingLink({ accountRef, refreshUrl, returnUrl }) {
      const l = await api.post<{ url: string }>("/account_links", { account: accountRef, type: "account_onboarding", refresh_url: refreshUrl, return_url: returnUrl });
      return { url: l.url };
    },
    async account({ accountRef }) {
      return stripeAccountState(await api.get<StripeAccount>(`/accounts/${encodeURIComponent(accountRef)}`));
    },
    async transfer({ accountRef, amountMinor, currency, payoutId }) {
      const t = await api.post<{ id: string }>("/transfers", {
        amount: String(amountMinor),
        currency: currency.toLowerCase(),
        destination: accountRef,
        description: "Trip Studio creator earnings",
        transfer_group: `payout_${payoutId}`,
        "metadata[payout_id]": payoutId,
      }, `payout:${payoutId}`);
      return { transferRef: t.id };
    },
  };
}

export interface PayoutDeps { db: Db; env?: Env; fetch?: Fetch; now?: () => Date; provider?: PayoutProvider }
const envOf = (d: { env?: Env }): Env => d.env ?? process.env;

export function payoutProvider(d: { env?: Env; fetch?: Fetch; provider?: PayoutProvider }): PayoutProvider {
  if (d.provider) return d.provider;
  const env = envOf(d);
  const mode = modeFor("stripe", env);
  if (mode === "mock") return mockPayoutProvider(env);
  return stripePayoutProvider({ key: providerKey("stripe", mode, env), mode, fetch: d.fetch });
}

const requireOn = (env: Env): void => {
  if (!payoutsEnabled(env)) throw new CommerceError("payouts_off", "Payouts are not open yet.", 403);
};

/**
 * Cash creator credit that can be paid out, in the payout currency: confirmed creator shares ('creator', never
 * demo), less their reversals and what was already paid out. Demo credit is not counted, ever.
 */
export async function payoutBalance(db: Sql, userId: string, currency: string = PAYOUT.currency): Promise<number> {
  if (!isUuid(userId)) return 0;
  const [r] = await db<{ s: string | null }[]>`
    select sum(amount_minor) as s from wallet_entries
    where user_id = ${userId} and demo = false and currency = ${currency}
      and (kind in ('creator', 'payout') or (kind = 'adjustment' and commission_id is not null))`;
  return Math.max(0, num(r?.s));
}

interface AccountRow { user_id: string; provider: "mock" | "stripe"; mode: ProviderMode; account_ref: string; status: PayoutAccountStatus; payouts_enabled: boolean; details_submitted: boolean; requirements: string[] }
interface PayoutRow { id: string; user_id: string | null; amount_minor: string; currency: string; status: PayoutView["status"]; failure: string | null; created_at: Date; paid_at: Date | null; account_ref: string; idem_key: string; transfer_ref: string | null; provider: "mock" | "stripe"; mode: ProviderMode }

const payoutView = (r: PayoutRow): PayoutView => ({
  id: r.id, amount: { minor: num(r.amount_minor), currency: r.currency }, status: r.status, failure: r.failure, createdAt: iso(r.created_at), paidAt: isoOrNull(r.paid_at),
});

async function accountOf(db: Sql, userId: string): Promise<AccountRow | null> {
  if (!isUuid(userId)) return null;
  const [a] = await db<AccountRow[]>`select user_id, provider, mode, account_ref, status, payouts_enabled, details_submitted, requirements from payout_accounts where user_id = ${userId}`;
  return a ?? null;
}

/** Why a payout of `amount` cannot be requested now, or null when it can. */
function refusal(account: AccountRow | null, available: number, amount: number): { code: string; message: string } | null {
  if (!account) return { code: "no_account", message: "Connect a payout account first." };
  if (account.status !== "active" || !account.payouts_enabled) return { code: "account_not_ready", message: "Your payout account is not ready yet: finish the steps Stripe asks for." };
  if (available <= 0) return { code: "nothing_to_pay", message: "There is no confirmed credit to pay out yet. Demo credit can't be paid out." };
  if (amount > available) return { code: "insufficient", message: `You can pay out up to ${formatMoney(available, PAYOUT.currency)}.` };
  if (amount < PAYOUT.minMinor) return { code: "below_minimum", message: `Payouts start at ${formatMoney(PAYOUT.minMinor, PAYOUT.currency)}.` };
  return null;
}

export async function payoutsView(deps: PayoutDeps, userId: string): Promise<PayoutsView> {
  const { db } = deps;
  const env = envOf(deps);
  const mode = modeFor("stripe", env);
  const provider: "mock" | "stripe" = mode === "mock" ? "mock" : "stripe";
  const minimum = { minor: PAYOUT.minMinor, currency: PAYOUT.currency };
  if (!payoutsEnabled(env)) {
    return { enabled: false, mode, provider, account: null, available: { minor: 0, currency: PAYOUT.currency }, minimum, canRequest: false, reason: "Payouts are not open yet.", payouts: [] };
  }
  const account = await accountOf(db, userId);
  const available = await payoutBalance(db, userId);
  const rows = isUuid(userId) ? await db<PayoutRow[]>`select * from payouts where user_id = ${userId} order by created_at desc limit 20` : [];
  const why = refusal(account, available, available);
  return {
    enabled: true, mode, provider,
    account: account ? { status: account.status, payoutsEnabled: account.payouts_enabled, detailsSubmitted: account.details_submitted, requirements: Array.isArray(account.requirements) ? account.requirements : [] } : null,
    available: { minor: available, currency: PAYOUT.currency }, minimum, canRequest: why == null, reason: why?.message ?? null, payouts: rows.map(payoutView),
  };
}

async function saveAccount(db: Sql, userId: string, p: PayoutProvider, accountRef: string, s: AccountState): Promise<void> {
  await db`
    insert into payout_accounts (user_id, provider, mode, account_ref, status, payouts_enabled, details_submitted, requirements, disabled_reason, country, currency)
    values (${userId}, ${p.name}, ${p.mode}, ${accountRef}, ${s.status}, ${s.payoutsEnabled}, ${s.detailsSubmitted}, ${jsonb(db, s.requirements)}, ${s.disabledReason}, ${PAYOUT.country}, ${PAYOUT.currency})
    on conflict (user_id) do update set provider = excluded.provider, mode = excluded.mode, account_ref = excluded.account_ref, status = excluded.status,
      payouts_enabled = excluded.payouts_enabled, details_submitted = excluded.details_submitted, requirements = excluded.requirements,
      disabled_reason = excluded.disabled_reason, updated_at = now()`;
}

/**
 * Starts (or continues) onboarding: creates the payout account if there is none (or it belongs to another mode), and
 * returns the link to Stripe's onboarding. Mock: the account is ready at once and the link is the return URL.
 */
export async function startOnboarding(deps: PayoutDeps, a: { userId: string; email?: string | null; refreshUrl: string; returnUrl: string }): Promise<{ url: string }> {
  const env = envOf(deps);
  requireOn(env);
  if (!isUuid(a.userId)) throw new CommerceError("not_found", "Sign in to continue.", 404);
  const p = payoutProvider(deps);
  let account = await accountOf(deps.db, a.userId);
  if (!account || account.provider !== p.name || account.mode !== p.mode) {
    const created = await p.createAccount({ userId: a.userId, email: a.email ?? null, country: PAYOUT.country });
    await saveAccount(deps.db, a.userId, p, created.accountRef, created.state);
    account = await accountOf(deps.db, a.userId);
  }
  return p.onboardingLink({ accountRef: account!.account_ref, refreshUrl: a.refreshUrl, returnUrl: a.returnUrl });
}

/** Re-reads the account from the provider (after onboarding returns, or on demand). */
export async function refreshAccount(deps: PayoutDeps, userId: string): Promise<PayoutsView> {
  const env = envOf(deps);
  requireOn(env);
  const account = await accountOf(deps.db, userId);
  if (account) {
    const p = payoutProvider(deps);
    if (account.provider === p.name && account.mode === p.mode) await saveAccount(deps.db, userId, p, account.account_ref, await p.account({ accountRef: account.account_ref }));
  }
  return payoutsView(deps, userId);
}

/** Stripe `account.updated` (Connect): the account's status changed. */
export async function onAccountUpdated(db: Sql, account: StripeAccount): Promise<boolean> {
  const s = stripeAccountState(account);
  const [row] = await db<{ user_id: string; was: PayoutAccountStatus }[]>`
    update payout_accounts p set status = ${s.status}, payouts_enabled = ${s.payoutsEnabled}, details_submitted = ${s.detailsSubmitted},
      requirements = ${jsonb(db, s.requirements)}, disabled_reason = ${s.disabledReason}, updated_at = now()
    from (select user_id, status as was from payout_accounts where account_ref = ${account.id}) old
    where p.user_id = old.user_id returning p.user_id, old.was`;
  if (row && row.was !== "active" && s.status === "active") {
    await notify(db, { userId: row.user_id, kind: "payout", text: "Your payout account is ready: you can pay out confirmed credit from your wallet.", href: "/wallet", data: { status: "account_active" } });
  }
  return !!row;
}

/**
 * Pays out confirmed cash creator credit (all of it, or `amountMinor`). At least PAYOUT.minMinor. Idempotent with
 * `idempotencyKey`: the same key returns the same payout. A refused transfer puts the amount back; a provider that did
 * not answer leaves the payout 'processing', and the next try (or the worker) sends it again under the same key.
 */
export async function requestPayout(deps: PayoutDeps, a: { userId: string; amountMinor?: number; idempotencyKey?: string }): Promise<PayoutView> {
  const { db } = deps;
  const env = envOf(deps);
  requireOn(env);
  if (!isUuid(a.userId)) throw new CommerceError("not_found", "Sign in to continue.", 404);
  if (a.amountMinor != null && (!Number.isInteger(a.amountMinor) || a.amountMinor <= 0)) throw new CommerceError("bad_amount", "The amount must be a whole number of cents.");
  const p = payoutProvider(deps);
  const idemKey = `${a.userId}:${a.idempotencyKey ?? shortId(12)}`;

  const row = await db.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(hashtext(${`payout:${a.userId}`}))`;
    const [existing] = await tx<PayoutRow[]>`select * from payouts where idem_key = ${idemKey}`;
    if (existing) return existing;
    const account = await accountOf(tx, a.userId);
    const available = await payoutBalance(tx, a.userId);
    const amount = a.amountMinor ?? available;
    const why = refusal(account, available, amount);
    if (why) throw new CommerceError(why.code, why.message, 409);
    if (account!.provider !== p.name || account!.mode !== p.mode) throw new CommerceError("account_not_ready", "Your payout account was set up in another mode: connect it again.", 409);
    const [created] = await tx<PayoutRow[]>`
      insert into payouts (user_id, provider, mode, account_ref, amount_minor, currency, status, idem_key)
      values (${a.userId}, ${p.name}, ${p.mode}, ${account!.account_ref}, ${amount}, ${PAYOUT.currency}, 'processing', ${idemKey})
      returning *`;
    await appendEntry(tx, {
      userId: a.userId, kind: "payout", amountMinor: -amount, currency: PAYOUT.currency, demo: false,
      idemKey: `payout:${created!.id}`, note: `Payout to your ${p.name === "mock" ? "test " : ""}payout account`,
    });
    return created!;
  });
  if (row.status !== "processing" || row.transfer_ref) return payoutView(row);
  return payoutView(await sendTransfer(db, p, row));
}

async function sendTransfer(db: Db, p: PayoutProvider, row: PayoutRow): Promise<PayoutRow> {
  const amount = num(row.amount_minor);
  try {
    const t = await p.transfer({ accountRef: row.account_ref, amountMinor: amount, currency: row.currency, payoutId: row.id });
    const [paid] = await db<PayoutRow[]>`
      update payouts set status = 'paid', transfer_ref = ${t.transferRef}, failure = null, paid_at = now(), updated_at = now()
      where id = ${row.id} and status = 'processing' returning *`;
    if (paid?.user_id) {
      await notify(db, {
        userId: paid.user_id, kind: "payout", text: `${formatMoney(amount, row.currency)} is on its way to your ${p.name === "mock" ? "test " : ""}payout account.`, href: "/wallet",
        data: { payoutId: row.id, amountMinor: amount, currency: row.currency, status: "paid" },
      });
    }
    return paid ?? row;
  } catch (err) {
    const message = err instanceof ProviderError ? err.message : "The payout could not be sent.";
    if (err instanceof ProviderError && err.retryable) {
      const [kept] = await db<PayoutRow[]>`update payouts set failure = ${message}, updated_at = now() where id = ${row.id} returning *`;
      return kept ?? row;
    }
    return (await returnPayout(db, row.id, "failed", message)) ?? row;
  }
}

/** A payout that failed or was sent back: mark it and put the amount back in the wallet (once). */
async function returnPayout(db: Db, payoutId: string, status: "failed" | "returned", failure: string): Promise<PayoutRow | null> {
  return db.begin(async (tx) => {
    const [r] = await tx<PayoutRow[]>`
      update payouts set status = ${status}, failure = ${failure.slice(0, 300)}, updated_at = now()
      where id = ${payoutId} and status in ('processing', 'paid') returning *`;
    if (!r) return null;
    if (r.user_id) {
      await appendEntry(tx, {
        userId: r.user_id, kind: "payout", amountMinor: num(r.amount_minor), currency: r.currency, demo: false,
        idemKey: `payout:${r.id}:returned`, note: status === "failed" ? "Payout failed: the amount is back in your balance" : "Payout returned: the amount is back in your balance",
      });
      await notify(tx, {
        userId: r.user_id, kind: "payout", text: `Your ${formatMoney(num(r.amount_minor), r.currency)} payout ${status === "failed" ? "did not go through" : "was sent back"}. The amount is back in your balance.`, href: "/wallet",
        data: { payoutId: r.id, status },
      });
    }
    return r;
  });
}

/** Stripe `transfer.reversed`: the transfer was taken back in full, so the payout is returned. */
export async function onTransferReversed(db: Db, transfer: { id: string; amount?: number; amount_reversed?: number; metadata?: Record<string, string> }): Promise<boolean> {
  if ((transfer.amount_reversed ?? 0) < (transfer.amount ?? 0)) return false;
  const [r] = await db<{ id: string }[]>`select id from payouts where transfer_ref = ${transfer.id} or id::text = ${transfer.metadata?.payout_id ?? ""}`;
  if (!r) return false;
  return (await returnPayout(db, r.id, "returned", "The transfer was reversed.")) != null;
}

/** Worker: sends again the payouts whose provider did not answer (same idempotency key, so never twice). */
export async function retryPayouts(deps: PayoutDeps, o: { olderThanMinutes?: number; limit?: number } = {}): Promise<number> {
  if (!payoutsEnabled(envOf(deps))) return 0;
  const before = new Date((deps.now ?? (() => new Date()))().getTime() - (o.olderThanMinutes ?? 10) * 60_000);
  const rows = await deps.db<PayoutRow[]>`
    select * from payouts where status = 'processing' and transfer_ref is null and updated_at < ${before} order by created_at limit ${o.limit ?? 20}`;
  let n = 0;
  const p = payoutProvider(deps);
  for (const r of rows) {
    if (r.provider !== p.name || r.mode !== p.mode) continue;
    if ((await sendTransfer(deps.db, p, r)).status !== "processing") n += 1;
  }
  return n;
}
