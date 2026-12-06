'use client';

import { useCallback, useState } from 'react';

/**
 * Request ids for creates (F-10). A slip makes one id when it opens and sends
 * it as `request_id` with its save. If the connection drops after the server
 * committed, the user's retry carries the same id and the server replays the
 * first response instead of recording a second copy (backend funds/idempotency.py).
 * A new id is made only for a new entry: after a save succeeds, or when the
 * slip opens again.
 */
export function newRequestId(): string {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
    // randomUUID needs a secure context (https or localhost); getRandomValues doesn't.
    const b = crypto.getRandomValues(new Uint8Array(16));
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** The current request id and a function that starts a new one. */
export function useRequestId(): [string, () => void] {
    const [id, setId] = useState(newRequestId);
    const renew = useCallback(() => setId(newRequestId()), []);
    return [id, renew];
}
