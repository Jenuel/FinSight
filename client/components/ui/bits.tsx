'use client';

import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { Sheet } from './modal';

/** Stroke icon from a design path string. */
export function PathIcon({ d, size = 18, strokeWidth = 2, className, style }: { d: string; size?: number; strokeWidth?: number; className?: string; style?: React.CSSProperties }) {
    return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={className} style={{ flex: 'none', ...style }}>
            <path d={d} />
        </svg>
    );
}

export function Brandmark({ size = 30, ink = '#EDEAE0' }: { size?: number; ink?: string }) {
    return (
        <svg width={size} height={size} viewBox="0 0 64 64" role="img" aria-label="FinSight" style={{ flex: 'none', display: 'block' }}>
            <rect x="12" y="8" width="11" height="48" fill={ink} />
            <rect x="12" y="8" width="40" height="11" fill={ink} />
            <rect x="12" y="27" width="28" height="10" fill={ink} />
            <line x1="44" y1="4" x2="44" y2="60" stroke="#7CE0BC" strokeWidth="3" />
            <line x1="50" y1="4" x2="50" y2="60" stroke="#7CE0BC" strokeWidth="3" />
        </svg>
    );
}

export function WarnIcon({ size = 18 }: { size?: number }) {
    return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true" style={{ flex: 'none' }}>
            <circle cx="12" cy="12" r="9" />
            <path d="M12 8v5M12 16h.01" />
        </svg>
    );
}

export function ErrorNote({ message }: { message: string | null | undefined }) {
    if (!message) return null;
    // frontend/'s ErrorNote and inline error boxes had no motion; neither does this.
    return <p className="err" role="alert">{message}</p>;
}

// ---------- toast (new in the redesign; design motion `toastIn`) ----------

const ToastContext = createContext<(message: string) => void>(() => {});

export function ToastProvider({ children }: { children: React.ReactNode }) {
    const [toast, setToast] = useState<{ id: number; text: string } | null>(null);
    const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

    const say = useCallback((text: string) => {
        if (timer.current) clearTimeout(timer.current);
        setToast({ id: Date.now(), text });
        timer.current = setTimeout(() => setToast(null), 2600);
    }, []);

    useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

    return (
        <ToastContext.Provider value={say}>
            {children}
            {toast && (
                <div
                    key={toast.id}
                    role="status"
                    className="toast"
                    style={{ position: 'fixed', left: '50%', bottom: 26, transform: 'translateX(-50%)', background: 'var(--ink)', color: 'var(--bg)', padding: '12px 18px', borderRadius: 12, fontWeight: 600, zIndex: 60, boxShadow: '0 12px 30px rgba(0,0,0,.25)', maxWidth: 'calc(100vw - 32px)' }}
                >
                    {toast.text}
                </div>
            )}
        </ToastContext.Provider>
    );
}

export const useToast = () => useContext(ToastContext);

/** Run an async action, report its error string, and toast on success. */
export function useAction() {
    const say = useToast();
    const [busy, setBusy] = useState(false);
    const run = useCallback(
        async (action: () => Promise<unknown>, onError: (message: string) => void, success?: string, fallback = 'Something went wrong.') => {
            setBusy(true);
            try {
                await action();
                if (success) say(success);
                return true;
            } catch (err) {
                onError(err instanceof Error ? err.message : fallback);
                return false;
            } finally {
                setBusy(false);
            }
        },
        [say],
    );
    return { run, busy };
}

// ---------- confirm sheet (the design's m.confirm; motion from components/ui/modal.tsx) ----------

interface ConfirmRequest {
    title: string;
    body: string;
    ok: string;
    onYes: () => unknown;
    danger?: boolean;
}

const ConfirmContext = createContext<(req: ConfirmRequest) => void>(() => {});

export function ConfirmProvider({ children }: { children: React.ReactNode }) {
    const [req, setReq] = useState<ConfirmRequest | null>(null);
    const close = useCallback(() => setReq(null), []);
    return (
        <ConfirmContext.Provider value={setReq}>
            {children}
            <Sheet
                open={Boolean(req)}
                onClose={close}
                id="cf-title"
                role="alertdialog"
                closable={false}
                maxWidth={440}
                title={req?.title ?? ''}
                description={req?.body}
                footer={
                    <>
                        <button className="btn ghost" onClick={close}>Cancel</button>
                        <button
                            className={req?.danger === false ? 'btn' : 'btn danger'}
                            onClick={() => { const r = req; setReq(null); void r?.onYes(); }}
                        >
                            {req?.ok}
                        </button>
                    </>
                }
            />
        </ConfirmContext.Provider>
    );
}

/** Ask before a destructive action: confirm({ title, body, ok, onYes }). */
export const useConfirm = () => useContext(ConfirmContext);
