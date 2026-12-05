'use client';

import { useState } from 'react';
import { useFinance } from '@/lib/context';
import { IS_API_MODE } from '@/lib/services/data-service';
import { markExported } from '@/lib/design';

function download(filename: string, type: string, body: BlobPart) {
    const url = URL.createObjectURL(new Blob([body], { type }));
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
}

const csvCell = (v: unknown) => {
    const s = v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** One CSV from a list of records; the header is every key that appears. */
function toCsv(rows: object[]) {
    const keys = Array.from(new Set(rows.flatMap((r) => Object.keys(r))));
    return [keys.join(','), ...rows.map((r) => keys.map((k) => csvCell((r as Record<string, unknown>)[k])).join(','))].join('\n');
}

// ---------- a small store-only zip writer (no compression), for "CSV files in one zip" ----------

const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        t[n] = c >>> 0;
    }
    return t;
})();

function crc32(bytes: Uint8Array) {
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
}

function zip(files: { name: string; text: string }[]): Uint8Array {
    const enc = new TextEncoder();
    const local: Uint8Array[] = [];
    const central: Uint8Array[] = [];
    let offset = 0;
    for (const f of files) {
        const name = enc.encode(f.name);
        const data = enc.encode(f.text);
        const crc = crc32(data);
        const head = new DataView(new ArrayBuffer(30));
        head.setUint32(0, 0x04034b50, true);
        head.setUint16(4, 20, true);
        head.setUint16(6, 0x0800, true); // UTF-8 names
        head.setUint32(14, crc, true);
        head.setUint32(18, data.length, true);
        head.setUint32(22, data.length, true);
        head.setUint16(26, name.length, true);
        local.push(new Uint8Array(head.buffer), name, data);
        const dir = new DataView(new ArrayBuffer(46));
        dir.setUint32(0, 0x02014b50, true);
        dir.setUint16(4, 20, true);
        dir.setUint16(6, 20, true);
        dir.setUint16(8, 0x0800, true);
        dir.setUint32(16, crc, true);
        dir.setUint32(20, data.length, true);
        dir.setUint32(24, data.length, true);
        dir.setUint16(28, name.length, true);
        dir.setUint32(42, offset, true);
        central.push(new Uint8Array(dir.buffer), name);
        offset += 30 + name.length + data.length;
    }
    const dirSize = central.reduce((t, b) => t + b.length, 0);
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true);
    end.setUint16(8, files.length, true);
    end.setUint16(10, files.length, true);
    end.setUint32(12, dirSize, true);
    end.setUint32(16, offset, true);
    const parts = [...local, ...central, new Uint8Array(end.buffer)];
    const out = new Uint8Array(parts.reduce((t, b) => t + b.length, 0));
    let at = 0;
    for (const p of parts) { out.set(p, at); at += p.length; }
    return out;
}

/**
 * Markup follows the design's Data and settings screen. Motion kept from client/:
 *   root                 animate-fade-in
 *   Light / Dark toggle  transition-all duration-200
 *   buttons              .btn (all 200ms, active scale)
 *   theme change itself  body transition-colors duration-200 (app/layout.tsx)
 */
export function DataPage({ userEmail, isGuest, onLogout }: { userEmail: string; isGuest: boolean; onLogout: () => void }) {
    const { state } = useFinance();
    const [done, setDone] = useState('');
    // This page only renders on the client (behind the login gate), so the DOM is available.
    const [isDark, setIsDark] = useState(() => typeof document !== 'undefined' && document.documentElement.classList.contains('dark'));

    const setTheme = (dark: boolean) => {
        setIsDark(dark);
        document.documentElement.classList.toggle('dark', dark);
        localStorage.setItem('finsight-theme', dark ? 'dark' : 'light');
    };

    const tables: [string, string, object[]][] = [
        ['Accounts', 'accounts', state.accounts],
        ['Transactions', 'transactions', state.transactions],
        ['Exchange rates', 'exchange-rates', state.fxRates],
        ['Valuations', 'valuations', state.valuations],
        ['Securities', 'securities', state.securities],
        ['Trades', 'trades', state.investmentTransactions],
        ['Prices', 'prices', state.prices],
        ['Reconciliations', 'reconciliations', state.reconciliations],
    ];
    const stamp = new Date().toISOString().slice(0, 10);

    const exportJson = () => {
        const name = `finsight-${stamp}.json`;
        download(name, 'application/json', JSON.stringify(state, null, 2));
        markExported();
        setDone(`${name} is ready`);
    };

    const exportCsv = () => {
        const name = `finsight-${stamp}.zip`;
        const bytes = zip(tables.map(([, file, rows]) => ({ name: `${file}.csv`, text: toCsv(rows) })));
        download(name, 'application/zip', bytes.buffer as ArrayBuffer);
        markExported();
        setDone(`${tables.length} CSV files are ready in ${name}`);
    };

    return (
        <div className="g2 animate-fade-in" style={{ alignItems: 'start' }}>
            <section className="card col" style={{ gap: 14 }}>
                <div className="col" style={{ gap: 2 }}>
                    <h2 className="h" style={{ fontSize: 18 }}>Export your data</h2>
                    <p className="hint">FinSight holds real money records. Keep a copy somewhere safe.</p>
                </div>
                <div className="col" style={{ gap: 0 }}>
                    {tables.map(([label, , rows]) => (
                        <div key={label} className="lrow"><span className="grow">{label}</span><span className="mono mute">{rows.length}</span></div>
                    ))}
                </div>
                <div className="wrap">
                    <button className="btn" onClick={exportJson}>Download JSON</button>
                    <button className="btn ghost" onClick={exportCsv}>Download CSV files</button>
                </div>
                {done && <p className="pill ok" style={{ alignSelf: 'flex-start' }}>{done}</p>}
            </section>
            <div className="col" style={{ gap: 20 }}>
                <section className="card col" style={{ gap: 12 }}>
                    <h2 className="h" style={{ fontSize: 18 }}>Appearance</h2>
                    <div className="seg" role="group" aria-label="Theme" style={{ alignSelf: 'flex-start' }}>
                        <button className={`transition-all duration-200 ${!isDark ? 'on' : ''}`} aria-pressed={!isDark} onClick={() => setTheme(false)}>Light</button>
                        <button className={`transition-all duration-200 ${isDark ? 'on' : ''}`} aria-pressed={isDark} onClick={() => setTheme(true)}>Dark</button>
                    </div>
                    <p className="hint">Remembered on this device.</p>
                </section>
                <section className="card col" style={{ gap: 12 }}>
                    <h2 className="h" style={{ fontSize: 18 }}>Account</h2>
                    <div className="lrow"><span className="grow">Signed in as</span><span style={{ fontWeight: 600 }}>{userEmail || 'Demo user'}</span></div>
                    <div className="lrow"><span className="grow">Data stored</span><span style={{ fontWeight: 600 }}>{isGuest || !IS_API_MODE ? 'This browser only' : 'FinSight server'}</span></div>
                    <div className="lrow"><span className="grow">Base currency</span><span className="mono" style={{ fontWeight: 600 }}>PHP</span></div>
                    <button className="btn ghost" onClick={onLogout} style={{ alignSelf: 'flex-start' }}>Sign out</button>
                </section>
            </div>
        </div>
    );
}
