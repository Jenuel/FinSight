'use client';

import React from 'react';
import { Pocket, UNASSIGNED } from '@/lib/funds';

/**
 * Fund pieces shared by the Funds page and the transaction dialogs
 * (design: Funds-App.dc.html). Motion: .fxopt carries design motion
 * (new element), see globals.css.
 */

export const cssVars = (vars: Record<string, string>) => vars as React.CSSProperties;

/** A fund name as a coloured chip; Unassigned gets the dashed grey one. */
export function FundChip({ p, children, style }: { p: Pocket; children?: React.ReactNode; style?: React.CSSProperties }) {
    return (
        <span className={p.id === UNASSIGNED ? 'fxfund un' : 'fxfund'} style={{ ...cssVars({ '--c': p.color }), ...style }}>
            {children ?? p.name}
        </span>
    );
}

export interface FundOpt { p: Pocket; on: boolean; sub: string; extra?: string }

/** A radio group of fund tiles. `small` is the compact grid used inside the transaction slip. */
export function FundPick({ label, opts, onPick, small = false }: { label: string; opts: FundOpt[]; onPick: (id: string) => void; small?: boolean }) {
    return (
        <div className={small ? 'fxpick fxpick-sm' : 'fxpick'} role="radiogroup" aria-label={label}>
            {opts.map(({ p, on, sub, extra }) => (
                <button
                    key={p.id}
                    type="button"
                    role="radio"
                    aria-checked={on}
                    className={`fxopt${p.id === UNASSIGNED ? ' un' : ''}${on ? ' on' : ''}${extra ? ` ${extra}` : ''}`}
                    style={cssVars({ '--c': p.color })}
                    onClick={() => onPick(p.id)}
                >
                    <b>{p.name}</b><small>{sub}</small>
                </button>
            ))}
        </div>
    );
}

/** Tiles for spending `amountOut` (0 for money in): funds that can't cover it are marked short. */
export function spendOpts(pockets: Pocket[], selected: string, amountOut: number, money: (n: number) => string): FundOpt[] {
    return pockets.map((p) => {
        const lacks = amountOut > 0 && amountOut > p.balance;
        return { p, on: p.id === selected, sub: lacks ? `Has ${money(p.balance)}` : money(p.balance), extra: lacks ? 'short' : undefined };
    });
}

/** The red "not enough in this fund" box with its one-tap fixes. */
export const FundBlock = React.forwardRef<HTMLDivElement, {
    title: string;
    body: string;
    fixes: { label: string; act: () => void }[];
    icon?: boolean;
}>(function FundBlock({ title, body, fixes, icon = false }, ref) {
    const text = (
        <span className="col" style={{ gap: 2 }}>
            <b>{title}</b>
            <span style={{ fontSize: icon ? 13.5 : 13 }}>{body}</span>
        </span>
    );
    return (
        <div className="fxblock" role="alert" ref={ref}>
            {icon ? (
                <div className="row" style={{ gap: 10, alignItems: 'flex-start' }}>
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="var(--loss)" strokeWidth="2" strokeLinecap="round" aria-hidden="true" style={{ flex: 'none', marginTop: 1 }}>
                        <circle cx="12" cy="12" r="9" /><path d="M12 8v5M12 16h.01" />
                    </svg>
                    {text}
                </div>
            ) : text}
            {fixes.length > 0 && (
                <div className="fxfix">
                    {fixes.map((x) => <button key={x.label} type="button" className="btn sm" onClick={x.act}>{x.label}</button>)}
                </div>
            )}
        </div>
    );
});
