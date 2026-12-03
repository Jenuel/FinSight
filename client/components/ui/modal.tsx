'use client';

import React, { useEffect } from 'react';
import { cn } from '@/lib/utils';

/**
 * Overlay, Esc handling and body scroll lock for every dialog.
 *
 * Motion is copied from frontend/components/ui/modal.tsx and must stay identical:
 *   wrapper  `animate-fade-in`                           (fadeIn .3s cubic-bezier(.16,1,.3,1))
 *   backdrop `transition-opacity`                        (150ms default ease)
 *   dialog   `animate-fade-in-up transition-all duration-200`
 *   close    `transition-all duration-150`               (see CloseButton)
 */
export function ModalShell({
    open,
    onClose,
    children,
    className,
    labelledBy,
    role = 'dialog',
    style,
    modalClassName,
}: {
    open: boolean;
    onClose: () => void;
    children: React.ReactNode;
    className?: string;
    labelledBy?: string;
    role?: 'dialog' | 'alertdialog';
    style?: React.CSSProperties;
    /** Extra class on the overlay (e.g. `qlmodal` for the quick log). */
    modalClassName?: string;
}) {
    useEffect(() => {
        const handleKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape' && open) {
                onClose();
            }
        };
        if (open) {
            document.body.style.overflow = 'hidden';
            window.addEventListener('keydown', handleKeyDown);
        } else {
            document.body.style.overflow = '';
        }
        return () => {
            document.body.style.overflow = '';
            window.removeEventListener('keydown', handleKeyDown);
        };
    }, [open, onClose]);

    if (!open) return null;

    return (
        <div className={cn('modal animate-fade-in', modalClassName)}>
            <div className="modal-scrim transition-opacity" onClick={onClose} aria-hidden="true" />
            <div
                role={role}
                aria-modal="true"
                aria-labelledby={labelledBy}
                className={cn('animate-fade-in-up transition-all duration-200', className)}
                style={style}
            >
                {children}
            </div>
        </div>
    );
}

export function CloseButton({ onClick }: { onClick: () => void }) {
    return (
        <button className="x transition-all duration-150" aria-label="Close" onClick={onClick}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                <path d="M6 6l12 12M18 6 6 18" />
            </svg>
        </button>
    );
}

/** A plain sheet: title, body, footer actions. Replaces frontend/'s <Modal>. */
export function Sheet({
    open,
    onClose,
    title,
    description,
    children,
    footer,
    maxWidth,
    id,
    closable = true,
    role,
}: {
    open: boolean;
    onClose: () => void;
    title: string;
    description?: string;
    children?: React.ReactNode;
    footer?: React.ReactNode;
    maxWidth?: number;
    id: string;
    /** The design's confirm and delete sheets have no close button. */
    closable?: boolean;
    role?: 'dialog' | 'alertdialog';
}) {
    return (
        <ModalShell open={open} onClose={onClose} labelledBy={id} role={role} className="sheet" style={maxWidth ? { maxWidth } : undefined}>
            {closable ? (
                <div className="row" style={{ justifyContent: 'space-between' }}>
                    <h2 id={id} className="h" style={{ fontSize: 21 }}>{title}</h2>
                    <CloseButton onClick={onClose} />
                </div>
            ) : (
                <h2 id={id} className="h" style={{ fontSize: 21 }}>{title}</h2>
            )}
            {description && <p>{description}</p>}
            {children}
            {footer && <div className="wrap" style={{ justifyContent: 'flex-end' }}>{footer}</div>}
        </ModalShell>
    );
}
