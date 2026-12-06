import {
    Account,
    AccountInput,
    Transaction,
    FinanceState,
    DEFAULT_CATEGORIES,
    TransferInput,
    FxRate,
    Valuation,
    Security,
    Price,
    InvestmentTransaction,
    InvestmentTransactionInput,
    NetWorthSeries,
    NetWorthQuery,
    Holding,
    ReconciliationSession,
    ReconciliationInput,
    StateKey,
    STATE_KEYS,
    TransactionPage,
    TransactionQuery,
    TransactionInput,
    Fund,
    FundInput,
    FundMoveInput,
    FundAllocation,
    FUND_COLORS,
} from '../types';
import { DataService, TokenGetter } from './data-service';
import { parseDecimal, parseMoney, parseMoneyOrNull, toApiDecimal, toApiMoney } from '../money';

// decimal_places of the backend's non-money DecimalFields. Sending more is a 400.
const RATE_PLACES = 8;      // fx.FxRate.rate
const QUANTITY_PLACES = 8;  // investments.InvestmentTransaction.quantity
const UNIT_PRICE_PLACES = 6; // investments.InvestmentTransaction.price, investments.Price.close

/**
 * Why a request failed, so the UI can offer the right way out:
 *   network - the server could not be reached (down, wrong URL, CORS, offline)
 *   auth    - no valid session (signed out, or the token was rejected twice)
 *   http    - the server answered with an error (validation 400, 404, 5xx)
 */
export type ApiErrorKind = 'network' | 'auth' | 'http';


/**
 * `request_id` for a create, when the slip sent one: the server records a
 * repeat with the same id once and replays the first response (F-10).
 */
function withRequestId(id?: string): { request_id?: string } {
    return id ? { request_id: id } : {};
}
export class ApiError extends Error {
    constructor(
        message: string,
        readonly kind: ApiErrorKind,
        /** HTTP status, or null when no response arrived. */
        readonly status: number | null,
    ) {
        super(message);
        this.name = 'ApiError';
    }
}

// Shapes of the JSON the Django API returns. Money arrives as decimal strings;
// every mapper parses it exactly (lib/money) rather than with parseFloat.
type Dec = string;
type DecOrNull = string | null;

interface ApiAccount {
    id: string;
    name: string;
    account_type: Account['type'];
    balance: Dec;
    opening_balance: Dec;
    opened_on: string;
    currency: string;
    classification: Account['classification'];
    valuation_mode: Account['valuationMode'];
    current_value: DecOrNull;
    current_value_base: DecOrNull;
    color: string;
    icon: string;
    created_at: string;
}

interface ApiTransaction {
    id: string;
    account: string;
    transaction_type: Transaction['type'];
    amount: Dec;
    amount_base: DecOrNull;
    category: string;
    description: string | null;
    transaction_date: string;
    entry_type: Transaction['entryType'];
    reconciliation_status: Transaction['reconciliationStatus'];
    is_adjustment: boolean;
    is_backdated: boolean;
    reconciliation_session: string | null;
    transfer_group: string | null;
    transfer_role: Transaction['transferRole'];
}

interface ApiFxRate { id: string; date: string; currency: string; rate: Dec }
interface ApiValuation { id: string; account: string; date: string; value: Dec; note: string }
interface ApiSecurity { id: string; symbol: string; name: string; exchange: string; asset_type: Security['assetType']; currency: string }
interface ApiPrice { id: string; security: string; date: string; close: Dec }
interface ApiInvestmentTransaction {
    id: string; account: string; security: string; date: string; kind: InvestmentTransaction['kind'];
    quantity: Dec; price: Dec; fees: Dec; amount: Dec; cash_account: string | null; cash_amount: DecOrNull;
    cash_transaction: string | null; note: string; created_at: string;
}
interface ApiHolding {
    account: string; account_name: string; security: string; symbol: string; name: string;
    asset_type: Holding['assetType']; currency: string; quantity: Dec; cost: Dec; average_cost: DecOrNull;
    price: DecOrNull; price_date: string | null; price_source: Holding['priceSource'];
    market_value: DecOrNull; market_value_base: DecOrNull; unrealized_gain: DecOrNull;
    realized_gain: Dec; dividends: Dec;
}
interface ApiNetWorth {
    base_currency: string; interval: NetWorthSeries['interval']; from: string; to: string;
    points: { date: string; assets: Dec; liabilities: Dec; net_worth: Dec; complete: boolean }[];
    accounts: {
        id: string; name: string; account_type: Account['type']; classification: Account['classification'];
        valuation_mode: Account['valuationMode']; currency: string; value: DecOrNull; value_base: DecOrNull;
    }[];
    missing_rates: { currency: string; needed_on: string }[];
}

interface ApiReconciliation {
    id: string; account: string; period_start: string; period_end: string | null;
    opening_balance: Dec; expected_balance: DecOrNull; actual_balance: DecOrNull; variance: DecOrNull;
    status: ReconciliationSession['status']; created_at: string; closed_at: string | null;
}

interface ApiFund {
    id: string; account: string; name: string; color: string; balance: Dec;
    status: Fund['status']; sort_order: number; has_history: boolean;
}
interface ApiFundAllocation {
    id: string; account: string; fund: string | null; fund_name: string; fund_color: string | null;
    amount: Dec; balance_after: Dec; kind: FundAllocation['kind']; transaction: string | null;
    group_id: string; seq: number; date: string; particulars: string;
}

// The API stores a fund colour by name ("green"); the UI draws it as hex.
const FUND_HEX = new Map<string, string>(FUND_COLORS.map((c) => [c.key, c.hex]));
const FUND_KEY = new Map<string, string>(FUND_COLORS.map((c) => [c.hex.toLowerCase(), c.key]));
const fundHex = (key: string) => FUND_HEX.get(key) ?? FUND_COLORS[0].hex;
const fundKey = (hex: string) => FUND_KEY.get(hex.toLowerCase()) ?? FUND_COLORS[0].key;

interface ApiPage<T> {
    count: number;
    next: string | null;
    previous: string | null;
    results: T[];
}

interface ApiTransactionPage extends ApiPage<ApiTransaction> {
    totals: { income: Dec; expense: Dec; net: Dec; missing_rates: number };
}

// The API's largest page (`max_limit` in backend/config/pagination.py). An
// unpaged list is refused once it passes 1,000 rows, so every whole-list load
// pages, at this size.
const PAGE_SIZE = 200;
// Pages fetched at once after the first, which gives the row count. Enough to
// load a long ledger quickly without one load taking every gunicorn worker.
const PAGE_CONCURRENCY = 3;

type Payload = Record<string, unknown>;

export class ApiService implements DataService {
    private baseUrl: string;
    private getToken: TokenGetter;

    constructor(getToken: TokenGetter) {
        this.baseUrl = process.env.NEXT_PUBLIC_API_URL || 'http://127.0.0.1:8000/api';
        this.getToken = getToken;
    }

    /**
     * Every API call goes through here: it attaches the Clerk token, retries a
     * 401 once with a fresh token, and turns failures into an ApiError.
     */
    private async request<T>(endpoint: string, options?: RequestInit): Promise<T> {
        let response = await this.send(endpoint, options, false);

        // Clerk hands out short-lived tokens from a cache, so a 401 usually
        // means the cached one expired in flight. The backend rejects a bad
        // token before running the view, so repeating even a POST is safe.
        if (response.status === 401) {
            response = await this.send(endpoint, options, true);
        }
        if (response.status === 401) {
            throw new ApiError('Your session has expired. Sign in again to continue.', 'auth', 401);
        }

        if (!response.ok) {
            let message = '';
            try {
                message = ApiService.readableError(await response.json());
            } catch {
                // Not JSON (e.g. Django's HTML error page on a 500).
            }
            if (!message || response.status >= 500) {
                message = response.status >= 500
                    ? `The FinSight server hit an error (${response.status}). Try again in a moment.`
                    : `Request failed (${response.status} ${response.statusText}).`;
            }
            throw new ApiError(message, 'http', response.status);
        }

        if (response.status === 204) {
            return {} as T;
        }

        return response.json();
    }

    private async send(endpoint: string, options: RequestInit | undefined, freshToken: boolean): Promise<Response> {
        const token = await this.getToken(freshToken ? { skipCache: true } : undefined);
        if (!token) {
            // Every endpoint but /health/ requires a session; don't send a
            // request that can only come back 401.
            throw new ApiError('You are signed out. Sign in again to continue.', 'auth', null);
        }

        const headers: Record<string, string> = {
            Accept: 'application/json',
            ...(options?.headers as Record<string, string>),
            Authorization: `Bearer ${token}`,
        };
        if (options?.body !== undefined) {
            headers['Content-Type'] = 'application/json';
        }

        try {
            return await fetch(`${this.baseUrl}${endpoint}`, { ...options, headers });
        } catch {
            // fetch only rejects when no response arrived: server down, wrong
            // NEXT_PUBLIC_API_URL, a CORS rejection, or the browser is offline.
            throw new ApiError(
                `Can't reach the FinSight server at ${this.baseUrl}. Check that it is running and try again.`,
                'network',
                null,
            );
        }
    }

    /** Turn DRF's {"field": ["msg"]} / {"detail": "msg"} into one readable line. */
    private static readableError(data: unknown): string {
        if (typeof data === 'string') return data;
        if (Array.isArray(data)) return data.map(ApiService.readableError).join(' ');
        if (data && typeof data === 'object') {
            // Fund rule errors are {"detail", "code", ...numbers for the UI}:
            // the detail alone is the readable part.
            if ('detail' in data) return ApiService.readableError((data as { detail: unknown }).detail);
            return Object.entries(data as Record<string, unknown>)
                .map(([key, value]) => {
                    const text = ApiService.readableError(value);
                    return key === 'detail' || key === 'non_field_errors' ? text : `${key}: ${text}`;
                })
                .join(' ');
        }
        return '';
    }

    private post<T>(endpoint: string, body: Payload) {
        return this.request<T>(endpoint, { method: 'POST', body: JSON.stringify(body) });
    }

    private remove(endpoint: string) {
        return this.request<void>(endpoint, { method: 'DELETE' });
    }

    // --- Mappers ---
    // Backend returns snake_case, Frontend expects camelCase

    private mapAccountFromApi = (a: ApiAccount): Account => ({
        id: a.id,
        name: a.name,
        type: a.account_type,
        balance: parseMoney(a.balance),
        openingBalance: parseMoney(a.opening_balance),
        openedOn: a.opened_on,
        currency: a.currency,
        classification: a.classification,
        valuationMode: a.valuation_mode,
        currentValue: parseMoneyOrNull(a.current_value),
        currentValueBase: parseMoneyOrNull(a.current_value_base),
        color: a.color,
        icon: a.icon,
        createdAt: a.created_at,
    });

    // The API treats balance as derived state (it moves only via transactions),
    // and accepts an opening figure once, as `initial_balance`, at creation.
    // Sending `balance` on update is silently ignored by the serializer, so we
    // don't send it at all.
    private mapAccountToApi(account: Partial<Account> | AccountInput, forCreate = false): Payload {
        const payload: Payload = {};
        if (account.name !== undefined) payload.name = account.name;
        if (account.type !== undefined) payload.account_type = account.type;
        if (forCreate && account.balance !== undefined) payload.initial_balance = toApiMoney(account.balance);
        if (account.currency !== undefined) payload.currency = account.currency;
        if (account.openedOn) payload.opened_on = account.openedOn;
        if (account.color !== undefined) payload.color = account.color;
        if (account.icon !== undefined) payload.icon = account.icon;
        return payload;
    }

    private mapTransactionFromApi = (t: ApiTransaction): Transaction => ({
        id: t.id,
        accountId: t.account,
        type: t.transaction_type,
        category: t.category,
        amount: parseMoney(t.amount),
        amountBase: parseMoneyOrNull(t.amount_base),
        description: t.description || '',
        date: t.transaction_date,
        tags: [], // Tags not supported by backend currently
        entryType: t.entry_type,
        reconciliationStatus: t.reconciliation_status,
        isAdjustment: t.is_adjustment,
        isBackdated: t.is_backdated,
        reconciliationSessionId: t.reconciliation_session,
        transferGroup: t.transfer_group,
        transferRole: t.transfer_role,
    });

    private mapTransactionToApi(txn: Partial<Transaction>): Payload {
        const payload: Payload = {};
        if (txn.accountId !== undefined) payload.account = txn.accountId;
        if (txn.type !== undefined) payload.transaction_type = txn.type;
        if (txn.category !== undefined) payload.category = txn.category;
        if (txn.amount !== undefined) payload.amount = toApiMoney(txn.amount);
        if (txn.description !== undefined) payload.description = txn.description;
        if (txn.date !== undefined) payload.transaction_date = txn.date.split('T')[0]; // Django expects YYYY-MM-DD for DateField
        return payload;
    }

    private mapFund = (f: ApiFund): Fund => ({
        id: f.id,
        accountId: f.account,
        name: f.name,
        color: fundHex(f.color),
        balance: parseMoney(f.balance),
        status: f.status,
        sortOrder: f.sort_order,
        hasHistory: f.has_history,
    });

    private mapFundAllocation = (r: ApiFundAllocation): FundAllocation => ({
        id: r.id,
        accountId: r.account,
        fundId: r.fund,
        fundName: r.fund_name,
        fundColor: r.fund_color === null ? null : fundHex(r.fund_color),
        amount: parseMoney(r.amount),
        balanceAfter: parseMoney(r.balance_after),
        kind: r.kind,
        transactionId: r.transaction,
        groupId: r.group_id,
        seq: r.seq,
        date: r.date,
        particulars: r.particulars,
    });

    private mapFxRate = (r: ApiFxRate): FxRate => ({ id: r.id, date: r.date, currency: r.currency, rate: parseDecimal(r.rate) });
    private mapValuation = (v: ApiValuation): Valuation => ({
        id: v.id, accountId: v.account, date: v.date, value: parseMoney(v.value), note: v.note,
    });
    private mapSecurity = (s: ApiSecurity): Security => ({
        id: s.id, symbol: s.symbol, name: s.name, exchange: s.exchange, assetType: s.asset_type, currency: s.currency,
    });
    private mapPrice = (p: ApiPrice): Price => ({ id: p.id, securityId: p.security, date: p.date, close: parseDecimal(p.close) });
    private mapInvestmentTransaction = (t: ApiInvestmentTransaction): InvestmentTransaction => ({
        id: t.id,
        accountId: t.account,
        securityId: t.security,
        date: t.date,
        kind: t.kind,
        quantity: parseDecimal(t.quantity),
        price: parseDecimal(t.price),
        fees: parseMoney(t.fees),
        amount: parseMoney(t.amount),
        cashAccountId: t.cash_account,
        cashAmount: parseMoneyOrNull(t.cash_amount),
        cashTransactionId: t.cash_transaction,
        note: t.note,
        createdAt: t.created_at,
    });
    private mapHolding = (h: ApiHolding): Holding => ({
        accountId: h.account,
        accountName: h.account_name,
        securityId: h.security,
        symbol: h.symbol,
        name: h.name,
        assetType: h.asset_type,
        currency: h.currency,
        quantity: parseDecimal(h.quantity),
        cost: parseMoney(h.cost),
        averageCost: h.average_cost === null ? null : parseDecimal(h.average_cost),
        price: h.price === null ? null : parseDecimal(h.price),
        priceDate: h.price_date,
        priceSource: h.price_source,
        marketValue: parseMoneyOrNull(h.market_value),
        marketValueBase: parseMoneyOrNull(h.market_value_base),
        unrealizedGain: parseMoneyOrNull(h.unrealized_gain),
        realizedGain: parseMoney(h.realized_gain),
        dividends: parseMoney(h.dividends),
    });

    private mapReconciliation = (r: ApiReconciliation): ReconciliationSession => ({
        id: r.id,
        accountId: r.account,
        periodStart: r.period_start,
        periodEnd: r.period_end,
        openingBalance: parseMoney(r.opening_balance),
        expectedBalance: parseMoneyOrNull(r.expected_balance),
        actualBalance: parseMoneyOrNull(r.actual_balance),
        variance: parseMoneyOrNull(r.variance),
        status: r.status,
        createdAt: r.created_at,
        closedAt: r.closed_at,
    });

    // --- Implementation ---

    /**
     * Every row of a list, loaded page by page. `endpoint` may carry its own
     * query string (filters); `extra` adds parameters such as `totals=false`.
     */
    private async fetchAll<T>(endpoint: string, extra: Record<string, string> = {}): Promise<T[]> {
        const pageUrl = (offset: number) => {
            const [path, query = ''] = endpoint.split('?');
            const params = new URLSearchParams(query);
            for (const [key, value] of Object.entries(extra)) params.set(key, value);
            params.set('limit', String(PAGE_SIZE));
            params.set('offset', String(offset));
            return `${path}?${params.toString()}`;
        };

        const first = await this.request<ApiPage<T>>(pageUrl(0));
        const offsets: number[] = [];
        for (let offset = PAGE_SIZE; offset < first.count; offset += PAGE_SIZE) offsets.push(offset);

        const rest: T[][] = new Array(offsets.length);
        let next = 0;
        const worker = async () => {
            while (next < offsets.length) {
                const i = next++;
                rest[i] = (await this.request<ApiPage<T>>(pageUrl(offsets[i]))).results;
            }
        };
        await Promise.all(Array.from({ length: Math.min(PAGE_CONCURRENCY, offsets.length) }, worker));
        return first.results.concat(...rest);
    }

    /** Fetches one list and maps it, keyed by its FinanceState name. */
    private loaders: { [K in StateKey]: () => Promise<FinanceState[K]> } = {
        accounts: async () => (await this.fetchAll<ApiAccount>('/accounts/')).map(this.mapAccountFromApi),
        // Totals are for the transactions page's own paged view; skipping them
        // here saves the server a pass over the whole ledger per page.
        transactions: async () =>
            (await this.fetchAll<ApiTransaction>('/transactions/', { totals: 'false' })).map(this.mapTransactionFromApi),
        fxRates: async () => (await this.fetchAll<ApiFxRate>('/fx-rates/')).map(this.mapFxRate),
        valuations: async () => (await this.fetchAll<ApiValuation>('/valuations/')).map(this.mapValuation),
        securities: async () => (await this.fetchAll<ApiSecurity>('/securities/')).map(this.mapSecurity),
        prices: async () => (await this.fetchAll<ApiPrice>('/prices/')).map(this.mapPrice),
        investmentTransactions: async () =>
            (await this.fetchAll<ApiInvestmentTransaction>('/investment-transactions/')).map(this.mapInvestmentTransaction),
        reconciliations: async () => (await this.fetchAll<ApiReconciliation>('/reconciliations/')).map(this.mapReconciliation),
        funds: async () => (await this.fetchAll<ApiFund>('/funds/')).map(this.mapFund),
    };

    async fetchState(parts: StateKey[] = STATE_KEYS): Promise<Partial<FinanceState>> {
        const keys = Array.from(new Set(parts));
        const lists = await Promise.all(keys.map((key) => this.loaders[key]()));
        const state: Partial<FinanceState> = { categories: DEFAULT_CATEGORIES };
        keys.forEach((key, i) => {
            (state as Record<StateKey, unknown>)[key] = lists[i];
        });
        return state;
    }

    async listTransactions(query: TransactionQuery): Promise<TransactionPage> {
        const params = new URLSearchParams({ limit: String(query.limit), offset: String(query.offset) });
        if (query.search?.trim()) params.set('search', query.search.trim());
        if (query.kind && query.kind !== 'all') {
            params.set('transaction_type', query.kind);
            params.set('cashflow', 'true');
        }
        if (query.accountId) params.set('account', query.accountId);
        if (query.category) params.set('category', query.category);
        const page = await this.request<ApiTransactionPage>(`/transactions/?${params.toString()}`);
        return {
            results: page.results.map(this.mapTransactionFromApi),
            count: page.count,
            totals: {
                income: parseMoney(page.totals.income),
                expense: parseMoney(page.totals.expense),
                net: parseMoney(page.totals.net),
                missingRates: page.totals.missing_rates,
            },
        };
    }

    async createAccount(accountData: AccountInput): Promise<Account> {
        const result = await this.post<ApiAccount>('/accounts/', { ...this.mapAccountToApi(accountData, true), ...withRequestId(accountData.requestId) });
        return this.mapAccountFromApi(result);
    }

    async updateAccount(id: string, updates: Partial<Account>): Promise<Account> {
        const result = await this.request<ApiAccount>(`/accounts/${id}/`, {
            method: 'PATCH',
            body: JSON.stringify(this.mapAccountToApi(updates)),
        });
        return this.mapAccountFromApi(result);
    }

    async deleteAccount(id: string): Promise<void> {
        await this.remove(`/accounts/${id}/`);
    }

    async createTransaction(transactionData: TransactionInput): Promise<Transaction> {
        const payload = this.mapTransactionToApi(transactionData);
        // Only sent when chosen: an account without funds refuses a fund id,
        // and without one the money uses Unassigned.
        if (transactionData.fundSplit) {
            payload.fund_split = transactionData.fundSplit.map((p) => ({ fund: p.fundId, amount: toApiMoney(p.amount) }));
        } else if (transactionData.fundId !== undefined) {
            payload.fund = transactionData.fundId;
        }
        const result = await this.post<ApiTransaction>('/transactions/', { ...payload, ...withRequestId(transactionData.requestId) });
        return this.mapTransactionFromApi(result);
    }

    async updateTransaction(id: string, updates: Partial<Transaction>): Promise<Transaction> {
        const result = await this.request<ApiTransaction>(`/transactions/${id}/`, {
            method: 'PATCH',
            body: JSON.stringify(this.mapTransactionToApi(updates)),
        });
        return this.mapTransactionFromApi(result);
    }

    async deleteTransaction(id: string): Promise<void> {
        await this.remove(`/transactions/${id}/`);
    }

    async createTransfer(t: TransferInput): Promise<void> {
        await this.post('/transfers/', {
            from_account: t.fromAccountId,
            to_account: t.toAccountId,
            amount: toApiMoney(t.amount),
            to_amount: t.toAmount === undefined ? null : toApiMoney(t.toAmount),
            fee: t.fee ? toApiMoney(t.fee) : null,
            date: t.date.slice(0, 10),
            description: t.description ?? '',
            ...withRequestId(t.requestId),
        });
    }

    async deleteTransfer(transferGroup: string): Promise<void> {
        await this.remove(`/transfers/${transferGroup}/`);
    }

    async createFxRate(r: Omit<FxRate, 'id'>): Promise<FxRate> {
        return this.mapFxRate(await this.post<ApiFxRate>('/fx-rates/', { currency: r.currency, date: r.date, rate: toApiDecimal(r.rate, RATE_PLACES) }));
    }

    async deleteFxRate(id: string): Promise<void> {
        await this.remove(`/fx-rates/${id}/`);
    }

    async createValuation(v: Omit<Valuation, 'id'>): Promise<Valuation> {
        return this.mapValuation(await this.post<ApiValuation>('/valuations/', {
            account: v.accountId, date: v.date, value: toApiMoney(v.value), note: v.note ?? '',
        }));
    }

    async deleteValuation(id: string): Promise<void> {
        await this.remove(`/valuations/${id}/`);
    }

    async createSecurity(s: Omit<Security, 'id'>): Promise<Security> {
        return this.mapSecurity(await this.post<ApiSecurity>('/securities/', {
            symbol: s.symbol, name: s.name, exchange: s.exchange, asset_type: s.assetType, currency: s.currency,
        }));
    }

    async deleteSecurity(id: string): Promise<void> {
        await this.remove(`/securities/${id}/`);
    }

    async createPrice(p: Omit<Price, 'id'>): Promise<Price> {
        return this.mapPrice(await this.post<ApiPrice>('/prices/', { security: p.securityId, date: p.date, close: toApiDecimal(p.close, UNIT_PRICE_PLACES) }));
    }

    async deletePrice(id: string): Promise<void> {
        await this.remove(`/prices/${id}/`);
    }

    async createInvestmentTransaction(t: InvestmentTransactionInput): Promise<InvestmentTransaction> {
        return this.mapInvestmentTransaction(await this.post<ApiInvestmentTransaction>('/investment-transactions/', {
            account: t.accountId,
            security: t.securityId,
            date: t.date,
            kind: t.kind,
            quantity: toApiDecimal(t.quantity ?? 0, QUANTITY_PLACES),
            price: toApiDecimal(t.price ?? 0, UNIT_PRICE_PLACES),
            fees: toApiMoney(t.fees ?? 0),
            amount: t.amount === undefined ? null : toApiMoney(t.amount),
            cash_account: t.cashAccountId || null,
            cash_amount: t.cashAmount === undefined || t.cashAmount === null ? null : toApiMoney(t.cashAmount),
            note: t.note ?? '',
            ...withRequestId(t.requestId),
        }));
    }

    async deleteInvestmentTransaction(id: string): Promise<void> {
        await this.remove(`/investment-transactions/${id}/`);
    }

    async createReconciliation(r: ReconciliationInput): Promise<ReconciliationSession> {
        const result = await this.post<ApiReconciliation>('/reconciliations/', {
            account: r.accountId,
            period_start: r.periodStart,
            period_end: r.periodEnd,
        });
        return this.mapReconciliation(result);
    }

    async closeReconciliation(id: string, actualBalance: number): Promise<ReconciliationSession> {
        const result = await this.post<ApiReconciliation>(`/reconciliations/${id}/close/`, { actual_balance: toApiMoney(actualBalance) });
        return this.mapReconciliation(result);
    }

    async reopenReconciliation(id: string): Promise<ReconciliationSession> {
        const result = await this.post<ApiReconciliation>(`/reconciliations/${id}/reopen/`, {});
        return this.mapReconciliation(result);
    }

    async deleteReconciliation(id: string): Promise<void> {
        await this.remove(`/reconciliations/${id}/`);
    }

    async createFund(f: FundInput): Promise<Fund> {
        return this.mapFund(await this.post<ApiFund>('/funds/', {
            account: f.accountId,
            name: f.name,
            color: fundKey(f.color),
            starting_amount: toApiMoney(f.startingAmount),
            ...withRequestId(f.requestId),
        }));
    }

    async moveFunds(m: FundMoveInput): Promise<void> {
        await this.post('/funds/move/', {
            account: m.accountId,
            from_fund: m.fromFundId,
            to_fund: m.toFundId,
            amount: toApiMoney(m.amount),
            note: m.note ?? '',
            ...withRequestId(m.requestId),
        });
    }

    async listFundLedger(accountId: string): Promise<FundAllocation[]> {
        const rows = await this.fetchAll<ApiFundAllocation>(`/fund-allocations/?account=${encodeURIComponent(accountId)}`);
        return rows.map(this.mapFundAllocation);
    }

    async getNetWorthSeries(query: NetWorthQuery = {}): Promise<NetWorthSeries> {
        const params = new URLSearchParams();
        if (query.from) params.set('from', query.from);
        if (query.to) params.set('to', query.to);
        if (query.interval) params.set('interval', query.interval);
        const r = await this.request<ApiNetWorth>(`/net-worth/?${params.toString()}`);
        return {
            baseCurrency: r.base_currency,
            interval: r.interval,
            from: r.from,
            to: r.to,
            points: r.points.map((p) => ({
                date: p.date,
                assets: parseMoney(p.assets),
                liabilities: parseMoney(p.liabilities),
                netWorth: parseMoney(p.net_worth),
                complete: p.complete,
            })),
            accounts: r.accounts.map((a) => ({
                id: a.id,
                name: a.name,
                type: a.account_type,
                classification: a.classification,
                valuationMode: a.valuation_mode,
                currency: a.currency,
                value: parseMoneyOrNull(a.value),
                valueBase: parseMoneyOrNull(a.value_base),
            })),
            missingRates: r.missing_rates.map((m) => ({ currency: m.currency, neededOn: m.needed_on })),
        };
    }

    async getHoldings(date?: string): Promise<Holding[]> {
        const r = await this.request<{ holdings: ApiHolding[] }>(`/holdings/${date ? `?date=${date}` : ''}`);
        return r.holdings.map(this.mapHolding);
    }
}
