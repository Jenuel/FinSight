import { AccountType, ALL_CATEGORIES } from './types';
import { matchInstitution } from './institutions';

/**
 * Presentation helpers for the passbook redesign: colours, icon paths and
 * label formatting. No money math lives here (that stays in money.ts/ledger.ts).
 */

/** Category colours from the design palette, keyed by ALL_CATEGORIES ids. */
export const CATEGORY_COLORS: Record<string, string> = {
    food: '#0F7A5F',
    transport: '#2A6699',
    utilities: '#6A4FA8',
    entertainment: '#3A4A44',
    healthcare: '#B4517A',
    shopping: '#C2571A',
    subscription: '#4D5FB8',
    travel: '#1E8484',
    'other-expense': '#8C9A94',
    fees: '#8A6F1E',
    Fees: '#8A6F1E',
    Transfer: '#2A6699',
    Trade: '#6A4FA8',
    Investments: '#6A4FA8',
    Dividends: '#2FB38F',
    'Reconciliation Adjustment': '#C2571A',
    Adjustment: '#C2571A',
    salary: '#2FB38F',
    bonus: '#2FB38F',
    freelance: '#2FB38F',
    investment: '#2FB38F',
    'other-income': '#2FB38F',
};

/** Short category labels, as the design prints them. */
const CATEGORY_LABELS: Record<string, string> = {
    food: 'Food',
    transport: 'Transport',
    utilities: 'Utilities',
    entertainment: 'Entertainment',
    healthcare: 'Health',
    shopping: 'Shopping',
    subscription: 'Subscriptions',
    travel: 'Travel',
    'other-expense': 'Other',
    salary: 'Salary',
    bonus: 'Bonus',
    freelance: 'Freelance',
    investment: 'Investment',
    'other-income': 'Other income',
    fees: 'Fees',
    Fees: 'Fees',
    Transfer: 'Transfer',
    Investments: 'Investments',
    Dividends: 'Dividends',
    'Reconciliation Adjustment': 'Adjustment',
    Adjustment: 'Adjustment',
};

export const categoryColor = (id: string) => CATEGORY_COLORS[id] ?? '#8C9A94';
export const categoryName = (id: string) =>
    CATEGORY_LABELS[id] ?? ALL_CATEGORIES.find((c) => c.id === id)?.name ?? (id ? id.charAt(0).toUpperCase() + id.slice(1).replace(/-/g, ' ') : '');

const EXPORT_KEY = 'finsight-last-export';

/** Remember the day of the last export, for the dashboard's backup reminder. */
export function markExported() {
    try { localStorage.setItem(EXPORT_KEY, new Date().toISOString().slice(0, 10)); } catch { /* storage full or blocked */ }
}

/** "Exported today", "Exported 3 Nov" or "No export yet". */
export function lastExportLabel(): string {
    let last: string | null = null;
    try { last = localStorage.getItem(EXPORT_KEY); } catch { /* blocked */ }
    if (!last) return 'No export yet';
    return last === new Date().toISOString().slice(0, 10) ? 'Exported today' : `Exported ${dayLabel(last)}`;
}

/** Cover colours offered in the account slip (design palette). */
export const COVER_COLORS: [string, string][] = [
    ['#0F7A5F', 'Green'],
    ['#2A6699', 'Blue'],
    ['#6A4FA8', 'Violet'],
    ['#B4517A', 'Rose'],
    ['#C2571A', 'Orange'],
    ['#1E8484', 'Teal'],
    ['#8A6F1E', 'Ochre'],
];

/** Stroke icon paths from the design (24x24 viewBox). */
export const ICONS = {
    bank: 'M3 10h18M5 10v8M9.5 10v8M14.5 10v8M19 10v8M3 20h18M12 3 3 8h18z',
    phone: 'M8 2h8a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2zM11 18h2',
    card: 'M3 6h18v12H3zM3 10h18M7 15h3',
    cash: 'M3 7h18v10H3zM12 12m-2.5 0a2.5 2.5 0 1 0 5 0a2.5 2.5 0 1 0 -5 0',
    chart: 'm3 17 6-6 4 4 8-8M15 7h6v6',
    home: 'M3 11 12 4l9 7M5 10v10h14V10M10 20v-6h4v6',
};

export const TYPE_ICON: Record<AccountType, keyof typeof ICONS> = {
    checking: 'bank',
    savings: 'bank',
    ewallet: 'phone',
    cash: 'cash',
    credit: 'card',
    loan: 'card',
    investment: 'chart',
    property: 'home',
    vehicle: 'home',
    other_asset: 'home',
};

export const TYPE_GROUPS: [string, AccountType[]][] = [
    ['Money you can spend', ['checking', 'savings', 'ewallet', 'cash']],
    ['Money you owe', ['credit', 'loan']],
    ['Investments', ['investment']],
    ['Things you own', ['property', 'vehicle', 'other_asset']],
];

export const NAV = [
    { id: 'dashboard', label: 'Dashboard', icon: 'M3 3h7v9H3zM14 3h7v5h-7zM14 12h7v9h-7zM3 16h7v5H3z' },
    { id: 'accounts', label: 'Accounts', icon: 'M3 7h18v13H3zM5 7V4h12v3M16 13.5h.01' },
    { id: 'transactions', label: 'Transactions', icon: 'M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01' },
    { id: 'net-worth', label: 'Net worth', icon: 'M3 20h18M4 16l5-6 4 3 7-8' },
    { id: 'investments', label: 'Investments', icon: 'm3 17 6-6 4 4 8-8M15 7h6v6' },
    { id: 'analytics', label: 'Analytics', icon: 'M5 20V11M11 20V5M17 20v-6M3 20h18' },
    { id: 'reconcile', label: 'Reconcile', icon: 'm9 12 2 2 4-4M12 3l7 3v5c0 5-3 8-7 10-4-2-7-5-7-10V6z' },
    { id: 'data', label: 'Data and settings', icon: 'M12 3v12M7 10l5 5 5-5M4 21h16' },
] as const;

export type TabId = (typeof NAV)[number]['id'];

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "30 Nov" or "30 Nov 2026" from an ISO date or datetime. */
export function dayLabel(iso: string, withYear = false): string {
    const [y, m, d] = iso.slice(0, 10).split('-');
    if (!y || !m || !d) return iso;
    return `${Number(d)} ${MONTHS[Number(m) - 1]}${withYear ? ` ${y}` : ''}`;
}

/** "TUE 1 DEC 2026" for the page header. */
export function headerDate(date = new Date()): string {
    return date
        .toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })
        .replace(/,/g, '')
        .toUpperCase();
}

const ONES = ['', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
const CURRENCY_WORDS: Record<string, [string, string]> = {
    PHP: ['peso', 'pesos'],
    USD: ['dollar', 'dollars'],
    EUR: ['euro', 'euros'],
    JPY: ['yen', 'yen'],
};

function under1000(n: number): string {
    const h = Math.floor(n / 100);
    const r = n % 100;
    const parts: string[] = [];
    if (h) parts.push(`${ONES[h]} hundred`);
    if (r) parts.push(r < 20 ? ONES[r] : TENS[Math.floor(r / 10)] + (r % 10 ? `-${ONES[r % 10]}` : ''));
    return parts.join(' ');
}

/** The amount as written on a cheque: "Two thousand pesos and 50/100". */
export function amountInWords(value: number, currency: string): string {
    if (!(value > 0)) return '—';
    if (value >= 1_000_000_000) return 'over a billion';
    const [one, many] = CURRENCY_WORDS[currency] ?? [currency, currency];
    const whole = Math.floor(value + 1e-9);
    const cents = Math.round((value - whole) * 100);
    const millions = Math.floor(whole / 1_000_000);
    const thousands = Math.floor((whole % 1_000_000) / 1000);
    const rest = whole % 1000;
    let text = whole === 0
        ? 'zero'
        : [millions ? `${under1000(millions)} million` : '', thousands ? `${under1000(thousands)} thousand` : '', under1000(rest)]
            .filter(Boolean)
            .join(' ');
    text = `${text.charAt(0).toUpperCase()}${text.slice(1)} ${whole === 1 ? one : many}`;
    if (currency !== 'JPY') text += ` and ${String(cents).padStart(2, '0')}/100`;
    return text;
}

/** Six-digit slip number from an id (stable for an existing row). */
export function slipSerial(id?: string | null): string {
    if (!id) return 'NEW';
    const digits = id.replace(/\D/g, '');
    return (digits.slice(-6) || id.slice(0, 6)).padStart(6, '0').toUpperCase();
}

/** Account type names as the design prints them ("Credit card", "E-wallet"). */
export const TYPE_LABELS: Record<AccountType, string> = {
    checking: 'Checking',
    savings: 'Savings',
    ewallet: 'E-wallet',
    cash: 'Cash',
    credit: 'Credit card',
    loan: 'Loan',
    investment: 'Investment',
    property: 'Property',
    vehicle: 'Vehicle',
    other_asset: 'Other asset',
};

export type AccountKind = 'cash' | 'liab' | 'inv' | 'asset';

/** The design's four account groups. */
export function accountKind(type: AccountType): AccountKind {
    if (type === 'credit' || type === 'loan') return 'liab';
    if (type === 'investment') return 'inv';
    if (type === 'property' || type === 'vehicle' || type === 'other_asset') return 'asset';
    return 'cash';
}

/** Older icon ids saved by earlier versions, mapped to the design's emblems. */
const ICON_ALIASES: Record<string, keyof typeof ICONS> = {
    savings: 'bank',
    wallet: 'phone',
    ewallet: 'phone',
    credit: 'card',
    investment: 'chart',
    property: 'home',
};

/** Emblem key for an account: its own if it is one of the design's six, else by type. */
export function emblemFor(icon: string | undefined, type: AccountType): keyof typeof ICONS {
    if (icon && icon in ICONS) return icon as keyof typeof ICONS;
    if (icon && ICON_ALIASES[icon]) return ICON_ALIASES[icon];
    return TYPE_ICON[type];
}

/**
 * The design's name-based type suggestion ("Looks like a credit card", ACC-03).
 * Words that name a product ("card", "loan", "savings") win over the
 * institution, so "BPI credit card" is a credit card even though BPI is a bank;
 * a bare institution name ("GCash", "COL Financial") gives its usual type.
 */
export function guessType(name: string): AccountType | null {
    const n = (name || '').toLowerCase();
    if (/wallet|pay\b/.test(n)) return 'ewallet';
    if (/card|credit/.test(n)) return 'credit';
    if (/loan|mortgage/.test(n)) return 'loan';
    if (/condo|house|lot|apartment/.test(n)) return 'property';
    if (/car|motor|vehicle/.test(n)) return 'vehicle';
    if (/broker|invest|stock|etf/.test(n)) return 'investment';
    if (/saving/.test(n)) return 'savings';
    if (/checking|payroll|current/.test(n)) return 'checking';
    return matchInstitution(n)?.type ?? null;
}
