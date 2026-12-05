/**
 * Exact money handling.
 *
 * The API sends money as decimal strings ("1234.56"). JavaScript numbers can't
 * represent most two-decimal values exactly, so adding many of them drifts by
 * fractions of a centavo. Every total in the app therefore goes through
 * integer centavos: parse or round each value to cents, add integers, and
 * convert back once at the end.
 */

/** Every FX rate is quoted against this currency, and net worth is shown in it. */
export const BASE_CURRENCY = 'PHP';

/** Common currencies offered in pickers. Any ISO 4217 code is accepted by the API. */
export const COMMON_CURRENCIES = ['PHP', 'USD', 'EUR', 'JPY', 'SGD', 'HKD', 'GBP', 'AUD', 'CAD'];

/** Parse a decimal string or number to integer cents, rounding half away from zero. */
export function toCents(value: string | number | null | undefined): number {
    if (value === null || value === undefined || value === '') return 0;
    if (typeof value === 'number') {
        if (!Number.isFinite(value)) return 0;
        // Scale via the decimal string to avoid 1.005 * 100 = 100.49999...
        const abs = Math.abs(value);
        const text = String(abs);
        const scaled = text.includes('e') ? abs * 100 : Number(`${text}e2`);
        return Math.sign(value) * Math.round(scaled);
    }
    const s = value.trim().replace(/,/g, '');
    const match = /^([+-])?(\d*)(?:\.(\d*))?$/.exec(s);
    if (!match) return 0;
    const sign = match[1] === '-' ? -1 : 1;
    const whole = match[2] || '0';
    const frac = (match[3] || '').padEnd(3, '0');
    let cents = Number(whole) * 100 + Number(frac.slice(0, 2));
    if (Number(frac[2]) >= 5) cents += 1;
    return sign * cents;
}

export function fromCents(cents: number): number {
    return cents / 100;
}

/** A money value from the API, rounded to exactly two decimals. Null stays null. */
export function parseMoney(value: string | number | null | undefined): number {
    return fromCents(toCents(value));
}

export function parseMoneyOrNull(value: string | number | null | undefined): number | null {
    return value === null || value === undefined || value === '' ? null : parseMoney(value);
}

/** Parse a non-money decimal (a quantity or unit price) without rounding to cents. */
export function parseDecimal(value: string | number | null | undefined): number {
    if (value === null || value === undefined || value === '') return 0;
    const n = typeof value === 'number' ? value : Number(value);
    return Number.isFinite(n) ? n : 0;
}

/**
 * A non-money decimal (FX rate, quantity, unit price) as a plain string with
 * at most `places` decimals, rounded half away from zero. The API's
 * DecimalFields reject extra decimals with a 400, and String(n) can produce
 * exponent notation ("1e-7"), so values are normalised here before sending.
 */
export function toApiDecimal(value: number, places: number): string {
    if (!Number.isFinite(value)) return '0';
    const abs = Math.abs(value);
    const text = String(abs);
    // Scale via the decimal string, as toCents does, to avoid 1.005 * 100 = 100.4999...
    const scaled = Math.round(text.includes('e') ? abs * 10 ** places : Number(`${text}e${places}`));
    if (!Number.isSafeInteger(scaled)) {
        // Too large to scale exactly; toFixed is precise enough at this size.
        return value.toFixed(places).replace(/\.?0+$/, '');
    }
    const digits = String(scaled).padStart(places + 1, '0');
    const whole = digits.slice(0, digits.length - places);
    const frac = digits.slice(digits.length - places).replace(/0+$/, '');
    const sign = value < 0 && scaled !== 0 ? '-' : '';
    return `${sign}${whole}${frac ? `.${frac}` : ''}`;
}

/** Sum money values exactly. */
export function sumMoney(values: Iterable<number | null | undefined>): number {
    let cents = 0;
    for (const v of values) {
        if (v !== null && v !== undefined) cents += toCents(v);
    }
    return fromCents(cents);
}

/** a - b, exactly. */
export function subMoney(a: number, b: number): number {
    return fromCents(toCents(a) - toCents(b));
}

/** Money as a fixed two-decimal string for the API. */
export function toApiMoney(value: number): string {
    const cents = toCents(value);
    const sign = cents < 0 ? '-' : '';
    const abs = Math.abs(cents);
    return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}

const formatters = new Map<string, Intl.NumberFormat>();

function formatterFor(currency: string, compact: boolean): Intl.NumberFormat {
    const key = `${currency}|${compact}`;
    let f = formatters.get(key);
    if (!f) {
        try {
            f = new Intl.NumberFormat('en-PH', {
                style: 'currency',
                currency,
                currencyDisplay: 'narrowSymbol',
                ...(compact
                    ? { notation: 'compact', maximumFractionDigits: 1 }
                    : { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
            });
        } catch {
            // Unknown code: fall back to "XYZ 1,234.56".
            const plain = new Intl.NumberFormat('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
            f = { format: (n: number) => `${currency} ${plain.format(n)}` } as Intl.NumberFormat;
        }
        formatters.set(key, f);
    }
    return f;
}

export interface FormatOptions {
    /** Prefix + for positive values (- is always shown for negatives). */
    signed?: boolean;
    /** Show the absolute value (callers that print their own sign). */
    absolute?: boolean;
    /** Short form for chart axes: ₱1.2M. */
    compact?: boolean;
}

/** Currency symbols the design prints; other codes use Intl's narrow symbol. */
const SYMBOLS: Record<string, string> = { PHP: '₱', USD: '$', JPY: '¥', EUR: '€' };

/** Decimal places shown for a currency (none for yen, as in the design). */
export function currencyDecimals(currency: string = BASE_CURRENCY): number {
    return currency === 'JPY' ? 0 : 2;
}

/**
 * Format an amount in its currency as the design does: ₱1,234.56, $100.00,
 * ¥5,000; negatives use a true minus sign (−₱1,234.56).
 */
export function formatMoney(
    amount: number | null | undefined,
    currency: string = BASE_CURRENCY,
    options: FormatOptions = {},
): string {
    if (amount === null || amount === undefined || Number.isNaN(amount)) return '—';
    const cur = currency || BASE_CURRENCY;
    const value = options.absolute ? Math.abs(amount) : amount;
    if (options.compact) {
        const text = formatterFor(cur, true).format(value);
        return options.signed && value > 0 ? `+${text}` : text.replace('-', '−');
    }
    const dec = currencyDecimals(cur);
    const digits = Math.abs(value).toLocaleString('en-US', { minimumFractionDigits: dec, maximumFractionDigits: dec });
    const sign = value < 0 && Number(digits.replace(/,/g, '')) !== 0 ? '−' : options.signed && value > 0 ? '+' : '';
    return `${sign}${currencySymbol(cur)}${digits}`;
}

/** Just the currency symbol, e.g. ₱ for PHP. */
export function currencySymbol(currency: string = BASE_CURRENCY): string {
    if (SYMBOLS[currency]) return SYMBOLS[currency];
    try {
        const parts = new Intl.NumberFormat('en-PH', {
            style: 'currency',
            currency,
            currencyDisplay: 'narrowSymbol',
        }).formatToParts(0);
        return parts.find((p) => p.type === 'currency')?.value ?? currency;
    } catch {
        return currency;
    }
}

/** Format a quantity of units (shares, fund units) without trailing zeros. */
export function formatQuantity(quantity: number): string {
    return new Intl.NumberFormat('en-PH', { maximumFractionDigits: 8 }).format(quantity);
}

/** Today as YYYY-MM-DD in local time. */
export function todayIso(): string {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
