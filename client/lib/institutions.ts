import { AccountType } from './types';
import type { ICONS } from './design';

/**
 * Banks, e-wallets and brokers a FinSight user in the Philippines is likely to
 * hold an account with (ACC-02), and name matching for the type suggestion
 * (ACC-03).
 *
 * Colours come from the design's cover palette (COVER_COLORS), not from the
 * institutions' brand colours: the slip only offers palette colours, and a
 * preset should leave the form in a state the user could have picked by hand.
 */
export interface Institution {
    name: string;
    type: AccountType;
    color: string;
    icon: keyof typeof ICONS;
    /** Lower-case names people type for it, matched as whole words. */
    aliases: string[];
}

const GREEN = '#0F7A5F';
const BLUE = '#2A6699';
const VIOLET = '#6A4FA8';
const ROSE = '#B4517A';
const ORANGE = '#C2571A';
const TEAL = '#1E8484';
const OCHRE = '#8A6F1E';

const bank = (name: string, color: string, aliases: string[]): Institution => ({ name, type: 'savings', color, icon: 'bank', aliases });
const wallet = (name: string, color: string, aliases: string[]): Institution => ({ name, type: 'ewallet', color, icon: 'phone', aliases });
const broker = (name: string, color: string, aliases: string[]): Institution => ({ name, type: 'investment', color, icon: 'chart', aliases });

export const INSTITUTIONS: Institution[] = [
    // Banks (a savings account is the most common first account; the user can change the type)
    bank('BDO', BLUE, ['bdo', 'banco de oro']),
    bank('BPI', ORANGE, ['bpi', 'bank of the philippine islands']),
    bank('Metrobank', BLUE, ['metrobank', 'metro bank']),
    bank('Landbank', GREEN, ['landbank', 'land bank', 'lbp']),
    bank('PNB', BLUE, ['pnb', 'philippine national bank']),
    bank('Security Bank', TEAL, ['security bank', 'secbank']),
    bank('UnionBank', ORANGE, ['unionbank', 'union bank']),
    bank('RCBC', BLUE, ['rcbc']),
    bank('China Bank', ORANGE, ['china bank', 'chinabank']),
    bank('EastWest', VIOLET, ['eastwest', 'east west']),
    bank('PSBank', BLUE, ['psbank', 'ps bank']),
    bank('AUB', ORANGE, ['aub', 'asia united bank']),
    bank('Maybank', OCHRE, ['maybank']),
    // Digital banks
    bank('GoTyme Bank', TEAL, ['gotyme', 'go tyme']),
    bank('Maya Savings', GREEN, ['maya savings', 'maya bank']),
    bank('CIMB Bank', ROSE, ['cimb']),
    bank('Tonik', VIOLET, ['tonik']),
    bank('SeaBank', ORANGE, ['seabank', 'sea bank']),
    bank('UNO Digital Bank', VIOLET, ['uno digital', 'uno bank']),
    // E-wallets
    wallet('GCash', BLUE, ['gcash', 'g-cash']),
    wallet('Maya', GREEN, ['maya', 'paymaya']),
    wallet('ShopeePay', ORANGE, ['shopeepay', 'shopee pay']),
    wallet('GrabPay', GREEN, ['grabpay', 'grab pay']),
    wallet('Coins.ph', BLUE, ['coins.ph', 'coinsph']),
    // Brokers
    broker('COL Financial', TEAL, ['col financial']),
    broker('First Metro Securities', BLUE, ['first metro', 'firstmetrosec', 'fmetro']),
    broker('BDO Nomura', BLUE, ['bdo nomura']),
    broker('BPI Trade', ORANGE, ['bpi trade']),
];

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Longest alias first, so "Maya Savings" wins over "Maya" and "BDO Nomura" over "BDO". */
const MATCHERS = INSTITUTIONS
    .flatMap((inst) => inst.aliases.map((alias) => ({ inst, alias, re: new RegExp(`(^|[^a-z0-9])${escape(alias)}($|[^a-z0-9])`) })))
    .sort((a, b) => b.alias.length - a.alias.length);

/** The institution an account name refers to ("BDO payroll" → BDO), or null. */
export function matchInstitution(name: string): Institution | null {
    const n = (name || '').toLowerCase();
    if (!n.trim()) return null;
    return MATCHERS.find((m) => m.re.test(n))?.inst ?? null;
}

/** Institutions whose name or alias starts with what was typed, for the preset picker. */
export function searchInstitutions(query: string, limit = 6): Institution[] {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    return INSTITUTIONS.filter((inst) => inst.name.toLowerCase().startsWith(q) || inst.aliases.some((a) => a.startsWith(q))).slice(0, limit);
}
