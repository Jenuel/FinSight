'use client';

import { useState, useCallback, useEffect } from 'react';
import { useAppAuth } from '@/lib/auth';
import { FinanceProvider, useFinance } from '@/lib/context';
import { IS_API_MODE, isBrowserStorageMode } from '@/lib/services/data-service';
import { formatMoney } from '@/lib/money';
import { netWorthBase } from '@/lib/ledger';
import { NAV, TabId, headerDate } from '@/lib/design';
import { Brandmark, ConfirmProvider, PathIcon, ToastProvider, WarnIcon, useConfirm } from '@/components/ui/bits';
import { LedgerModalsProvider, useLedgerModals } from '@/components/ledger-modals';
import { AuthPage } from '@/components/pages/auth-page';
import { DashboardPage } from '@/components/pages/dashboard-page';
import { AccountsPage } from '@/components/pages/accounts-page';
import { TransactionsPage } from '@/components/pages/transactions-page';
import { NetWorthPage } from '@/components/pages/net-worth-page';
import { InvestmentsPage } from '@/components/pages/investments-page';
import { AnalyticsPage } from '@/components/pages/analytics-page';
import { DataPage } from '@/components/pages/data-page';
import { ReconcilePage } from '@/components/pages/reconcile-page';
import { FundsPage } from '@/components/pages/funds-page';

export default function Home() {
  const [activeTab, setActiveTab] = useState<TabId>('dashboard');
  const [isLocalLoggedIn, setIsLocalLoggedIn] = useState<boolean | null>(null);
  const [isGuestMode, setIsGuestMode] = useState<boolean>(false);
  const [localUserEmail, setLocalUserEmail] = useState<string>('');
  // The Funds page belongs to the Accounts tab: it opens for one account and
  // closes whenever the tab changes.
  const [fundsFor, setFundsFor] = useState<string | null>(null);
  const goTo = useCallback((tab: TabId) => {
    setFundsFor(null);
    setActiveTab(tab);
  }, []);
  const openFunds = useCallback((accountId: string) => {
    setFundsFor(accountId);
    setActiveTab('accounts');
    window.scrollTo(0, 0);
  }, []);

  const { isLoaded: isClerkLoaded, isSignedIn: isClerkSignedIn, email: clerkEmail, signOut: clerkSignOut } = useAppAuth();

  // Login gating (docs/auth.md). Reading localStorage after
  // mount keeps the server render on the init loader (its ping/pulse motion).
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    const isGuest = localStorage.getItem('finsight-guest-mode') === 'true';
    if (isGuest) {
      setIsGuestMode(true);
      setLocalUserEmail('demo@finsight.com');
    }

    const loggedIn = localStorage.getItem('finsight-logged-in');
    const email = localStorage.getItem('finsight-user-email');
    if (loggedIn === 'true' && email) {
      setIsLocalLoggedIn(true);
      setLocalUserEmail(email);
    } else {
      setIsLocalLoggedIn(false);
    }
  }, []);
  /* eslint-enable react-hooks/set-state-in-effect */

  const isLoggedIn = isGuestMode || (IS_API_MODE ? Boolean(isClerkSignedIn) : Boolean(isLocalLoggedIn));
  const userEmail = isGuestMode
    ? 'demo@finsight.com'
    : IS_API_MODE
      ? clerkEmail
      : localUserEmail;

  const handleLoginSuccess = (email: string) => {
    if (email === 'demo@finsight.com') {
      localStorage.setItem('finsight-guest-mode', 'true');
      setIsGuestMode(true);
    }
    localStorage.setItem('finsight-logged-in', 'true');
    localStorage.setItem('finsight-user-email', email);
    setIsLocalLoggedIn(true);
    setLocalUserEmail(email);
    setActiveTab('dashboard');
  };

  const handleLogout = async () => {
    localStorage.removeItem('finsight-logged-in');
    localStorage.removeItem('finsight-user-email');
    localStorage.removeItem('finsight-guest-mode');
    setIsGuestMode(false);
    setIsLocalLoggedIn(false);
    setLocalUserEmail('');

    if (isClerkSignedIn) {
      await clerkSignOut();
    }
  };

  const initializing = IS_API_MODE ? !isClerkLoaded : isLocalLoggedIn === null;
  if (initializing) {
    // Motion (docs/motion.md): ping ring, pulsing mark, pulsing label.
    return (
      <div className="w-full flex flex-col items-center justify-center gap-4" style={{ minHeight: '100vh', background: 'var(--bg)' }}>
        <div className="relative w-12 h-12 flex items-center justify-center">
          <div className="absolute inset-0 rounded-full border-2 animate-ping opacity-50" style={{ borderColor: 'color-mix(in srgb, var(--acc) 20%, transparent)' }} />
          <div className="w-10 h-10 rounded-xl flex items-center justify-center" style={{ background: 'var(--spine)' }}>
            <span className="animate-pulse"><Brandmark size={22} /></span>
          </div>
        </div>
        <p className="mono mute animate-pulse" style={{ fontSize: 12, fontWeight: 600, letterSpacing: '.14em' }}>
          LOADING FINSIGHT…
        </p>
      </div>
    );
  }

  if (!isLoggedIn) {
    return <ToastProvider><AuthPage onLoginSuccess={handleLoginSuccess} /></ToastProvider>;
  }

  return (
    <FinanceProvider>
      <ToastProvider>
        <ConfirmProvider>
          <LedgerModalsProvider onGoTo={goTo}>
            <AppShell
              activeTab={activeTab}
              onTabChange={goTo}
              fundsFor={fundsFor}
              onOpenFunds={openFunds}
              userEmail={userEmail}
              isGuest={isGuestMode}
              onLogout={handleLogout}
            />
          </LedgerModalsProvider>
        </ConfirmProvider>
      </ToastProvider>
    </FinanceProvider>
  );
}

function AppShell({
  activeTab,
  onTabChange,
  fundsFor,
  onOpenFunds,
  userEmail,
  isGuest,
  onLogout: logout,
}: {
  activeTab: TabId;
  onTabChange: (tab: TabId) => void;
  /** The account whose Funds page is open, if any (inside the Accounts tab). */
  fundsFor: string | null;
  onOpenFunds: (accountId: string) => void;
  userEmail: string;
  isGuest: boolean;
  onLogout: () => void;
}) {
  const { openQuickLog, openNewTransaction, openTransfer } = useLedgerModals();
  const confirm = useConfirm();
  // The design asks before signing out.
  const onLogout = useCallback(() => confirm({
    title: 'Sign out?',
    body: isGuest ? 'The demo workspace stays in this browser until you clear it.' : 'You can sign back in any time.',
    ok: 'Sign out',
    danger: false,
    onYes: logout,
  }), [confirm, isGuest, logout]);
  const title = NAV.find((n) => n.id === activeTab)?.label ?? 'Dashboard';
  const showingFunds = activeTab === 'accounts' && fundsFor !== null;
  // Rendered on the client only (this page is a client component behind auth).
  const [today] = useState(() => headerDate());

  // N opens the quick log from anywhere, except while typing in a field.
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const activeEl = document.activeElement;
      if (
        activeEl?.tagName === 'INPUT' ||
        activeEl?.tagName === 'TEXTAREA' ||
        activeEl?.hasAttribute('contenteditable')
      ) {
        return;
      }
      if (e.key === 'n' || e.key === 'N') {
        e.preventDefault();
        openQuickLog({ viaHotkey: true });
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [openQuickLog]);

  const renderPage = useCallback(() => {
    switch (activeTab) {
      case 'dashboard':
        return <DashboardPage onTabChange={onTabChange} />;
      case 'accounts':
        return fundsFor
          ? <FundsPage accountId={fundsFor} onBack={() => onTabChange('accounts')} />
          : <AccountsPage onOpenFunds={onOpenFunds} />;
      case 'transactions':
        return <TransactionsPage />;
      case 'net-worth':
        return <NetWorthPage />;
      case 'investments':
        return <InvestmentsPage />;
      case 'analytics':
        return <AnalyticsPage />;
      case 'reconcile':
        return <ReconcilePage />;
      case 'data':
        return <DataPage userEmail={userEmail} isGuest={isGuest} onLogout={onLogout} />;
      default:
        return <DashboardPage onTabChange={onTabChange} />;
    }
  }, [activeTab, onTabChange, fundsFor, onOpenFunds, userEmail, isGuest, onLogout]);

  return (
    // animate-fade-in on the app root (docs/motion.md).
    <div className="animate-fade-in" style={{ display: 'flex', flexWrap: 'wrap', minHeight: '100vh' }}>
      <Sidebar activeTab={activeTab} onTabChange={onTabChange} userEmail={userEmail} onLogout={onLogout} />

      <main style={{ flex: '999 1 560px', minWidth: 0, padding: '22px clamp(16px, 3vw, 40px) 64px', display: 'flex', flexDirection: 'column', gap: 22 }}>
        <StorageModeBanner isGuest={isGuest} />

        {/* The Funds page has its own header (account name, back link, actions). */}
        {!showingFunds && (
          <header style={{ display: 'flex', flexWrap: 'wrap', gap: '14px 24px', alignItems: 'flex-end', justifyContent: 'space-between' }}>
            <div className="col" style={{ gap: 2 }}>
              <p className="mono mute" style={{ fontSize: 12.5 }}>{today}</p>
              <h1 className="h" style={{ fontSize: 'clamp(26px, 3vw, 34px)' }}>{title}</h1>
            </div>
            <div className="wrap" style={{ gap: 10 }}>
              <button className="qltrig" onClick={() => openQuickLog()} aria-keyshortcuts="n" title="Quick log (press N)">
                <span className="mono" style={{ fontWeight: 600, color: 'var(--acc)' }}>›</span>
                <span className="mono mute">Quick log</span>
                <kbd className="kbd">N</kbd>
              </button>
              <button className="btn" onClick={() => openNewTransaction()}>
                <PathIcon d="M12 5v14M5 12h14" size={16} strokeWidth={2.4} />
                New transaction
              </button>
              <button className="btn ghost" onClick={() => openTransfer()}>Transfer</button>
            </div>
          </header>
        )}

        {/* Raw logout, not the confirming one: after an expired session the
            way forward is to sign in again, so there is nothing to confirm. */}
        <MainContent renderPage={renderPage} onSignInAgain={logout} />
      </main>
    </div>
  );
}

function Sidebar({
  activeTab,
  onTabChange,
  userEmail,
  onLogout,
}: {
  activeTab: TabId;
  onTabChange: (tab: TabId) => void;
  userEmail: string;
  onLogout: () => void;
}) {
  const { state } = useFinance();
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
  // Net worth in PHP: every account converted by the server at today's rate.
  const { netWorth, missing } = netWorthBase(state.accounts);
  const counts: Partial<Record<TabId, number>> = {
    accounts: state.accounts.length,
    transactions: state.transactions.length,
  };
  const initial = (userEmail || 'U')[0].toUpperCase();

  return (
    <aside className="side">
      <div className="row" style={{ justifyContent: 'space-between', paddingRight: 8 }}>
        <button
          onClick={() => onTabChange('dashboard')}
          aria-label="FinSight, go to Dashboard"
          className="transition-colors hover:text-[#7CE0BC]"
          style={{ display: 'flex', alignItems: 'center', gap: 10, background: 'transparent', border: 0, color: '#FFFFFF', cursor: 'pointer', padding: '0 8px' }}
        >
          <Brandmark size={30} />
          <span className="h brandword" style={{ fontSize: 20 }}>FinSight</span>
        </button>
        {/* Mobile menu toggle: `transition-colors`. Only shown below 821px. */}
        <button
          onClick={() => setIsMobileMenuOpen(!isMobileMenuOpen)}
          className="min-[821px]:hidden p-2 rounded-xl transition-colors hover:bg-white/10"
          style={{ border: 0, background: 'transparent', color: '#fff', cursor: 'pointer' }}
          aria-label="Toggle menu"
          aria-expanded={isMobileMenuOpen}
        >
          <PathIcon d={isMobileMenuOpen ? 'M6 6l12 12M18 6 6 18' : 'M4 7h16M4 12h16M4 17h16'} size={20} />
        </button>
      </div>

      {/* Mobile drawer: `animate-fade-in`; its sign-out keeps `transition-all`. */}
      {isMobileMenuOpen && (
        <div className="min-[821px]:hidden animate-fade-in col" style={{ gap: 10, padding: 14, borderRadius: 14, background: 'var(--spine2)' }}>
          <span style={{ fontSize: 12.5, color: 'var(--side-ink)' }}>Net worth, PHP</span>
          <span className="mono" style={{ fontSize: 19, fontWeight: 600 }}>{formatMoney(netWorth)}</span>
          {missing > 0 && (
            <button onClick={() => { onTabChange('net-worth'); setIsMobileMenuOpen(false); }} style={{ textAlign: 'left', background: 'transparent', border: 0, padding: 0, color: '#F2B36B', font: '500 12.5px var(--font-sans)', cursor: 'pointer' }}>
              {missing} account{missing === 1 ? '' : 's'} need an FX rate
            </button>
          )}
          <div className="row" style={{ justifyContent: 'space-between', borderTop: '1px solid rgba(255,255,255,.12)', paddingTop: 10 }}>
            <span style={{ fontSize: 13, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{userEmail}</span>
            <button onClick={onLogout} className="transition-all hover:bg-white/10" style={{ background: 'transparent', border: '1px solid rgba(255,255,255,.25)', color: '#fff', borderRadius: 8, padding: '6px 12px', font: '600 12.5px var(--font-sans)', cursor: 'pointer' }}>
              Sign out
            </button>
          </div>
        </div>
      )}

      <nav className="navlist" aria-label="Sections" style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
        {NAV.map((item) => {
          const isActive = activeTab === item.id;
          const count = counts[item.id];
          return (
            <button
              key={item.id}
              onClick={() => { onTabChange(item.id); setIsMobileMenuOpen(false); }}
              // Sidebar items `transition-all duration-200`, mobile drawer items `transition-all` (150ms).
              className={`nav group transition-all duration-200 max-[820px]:duration-150 ${isActive ? 'on' : ''}`}
              aria-current={isActive ? 'page' : undefined}
            >
              <span className="tab" />
              <span className="transition-colors" style={{ display: 'flex' }}>
                <PathIcon d={item.icon} size={19} strokeWidth={1.8} />
              </span>
              <span className="grow">{item.label}</span>
              <span className="cnt transition-colors">{count ?? ''}</span>
            </button>
          );
        })}
      </nav>

      <div className="sidefoot" style={{ marginTop: 'auto', paddingRight: 14, display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div style={{ borderRadius: 14, background: 'var(--spine2)', padding: 14, display: 'flex', flexDirection: 'column', gap: 4 }}>
          <span style={{ fontSize: 12.5, color: 'var(--side-ink)' }}>Net worth, PHP</span>
          <span className="mono" style={{ fontSize: 19, fontWeight: 600 }}>{formatMoney(netWorth)}</span>
          {missing > 0 && (
            <button onClick={() => onTabChange('net-worth')} className="hover:underline" style={{ textAlign: 'left', background: 'transparent', border: 0, padding: 0, color: '#F2B36B', font: '500 12.5px var(--font-sans)', cursor: 'pointer' }}>
              {missing} account{missing === 1 ? '' : 's'} need an FX rate
            </button>
          )}
        </div>
        <div className="row" style={{ gap: 10, padding: '0 4px' }}>
          <span style={{ width: 32, height: 32, borderRadius: '50%', background: 'var(--spine2)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 700, fontSize: 13, flex: 'none' }}>{initial}</span>
          <div className="grow" style={{ display: 'flex', flexDirection: 'column' }}>
            <span style={{ fontSize: 13, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{userEmail || 'Demo user'}</span>
            {/* Sign out: `transition-all duration-200`. */}
            <button onClick={onLogout} className="transition-all duration-200 hover:text-white" style={{ textAlign: 'left', background: 'transparent', border: 0, padding: 0, color: 'var(--side-ink)', font: '500 12.5px var(--font-sans)', cursor: 'pointer', textDecoration: 'underline' }}>
              Sign out
            </button>
          </div>
        </div>
      </div>
    </aside>
  );
}

/**
 * Local and guest modes keep everything in this browser's localStorage:
 * clearing site data loses it, and nothing syncs. Say so, every time, so a
 * build deployed in local mode by mistake can't quietly hold real finances.
 */
function StorageModeBanner({ isGuest }: { isGuest: boolean }) {
  if (!isBrowserStorageMode()) return null;
  return (
    <div className="row" role="note" style={{ background: 'var(--warn-bg)', color: 'var(--warn)', borderRadius: 12, padding: '10px 14px', fontSize: 13.5, fontWeight: 500, flexWrap: 'wrap' }}>
      <WarnIcon />
      <span className="grow">
        {isGuest
          ? "Demo workspace. Everything here is sample data saved only in this browser, so don't use it for real finances."
          : "Local mode. Everything here is saved only in this browser and is lost if site data is cleared, so don't use it for real finances."}
      </span>
    </div>
  );
}

function MainContent({ renderPage, onSignInAgain }: { renderPage: () => React.ReactNode; onSignInAgain: () => void }) {
  const { isLoaded, error, errorKind, refreshError, reload } = useFinance();

  if (isLoaded && error) {
    // An expired session can't be fixed by retrying; everything else might be.
    const isAuth = errorKind === 'auth';
    return (
      <div className="card col" role="alert" style={{ alignItems: 'center', gap: 12, padding: '48px 20px', textAlign: 'center' }}>
        <span className="loss"><WarnIcon size={28} /></span>
        <p className="h" style={{ fontSize: 20 }}>
          {isAuth ? 'Please sign in again' : errorKind === 'network' ? "Can't reach FinSight" : 'Could not load your data'}
        </p>
        <p className="mute" style={{ maxWidth: 380 }}>{error}</p>
        {isAuth ? (
          <button onClick={onSignInAgain} className="btn sm">Sign in again</button>
        ) : (
          <button onClick={() => void reload()} className="btn ghost sm">Try again</button>
        )}
      </div>
    );
  }

  if (!isLoaded) {
    // Motion (docs/motion.md): fade-in container, ping ring, spinning tile.
    return (
      <div className="flex flex-col items-center justify-center text-center gap-4 animate-fade-in" role="status" aria-label="Loading your ledger" style={{ minHeight: '50vh' }}>
        <div className="relative w-14 h-14 flex items-center justify-center">
          <div className="absolute inset-0 rounded-2xl border animate-ping opacity-30" style={{ borderColor: 'color-mix(in srgb, var(--acc) 30%, transparent)' }} />
          <div className="w-10 h-10 rounded-xl flex items-center justify-center animate-spin" style={{ background: 'var(--spine)' }}>
            <Brandmark size={22} />
          </div>
        </div>
        <div className="col" style={{ gap: 4 }}>
          <p className="h" style={{ fontSize: 17 }}>Loading your ledger…</p>
          <p className="mono mute" style={{ fontSize: 12.5 }}>Fetching accounts, entries and rates</p>
        </div>
      </div>
    );
  }

  return (
    <>
      {refreshError && (
        // A change was saved but the reload after it failed: say the figures
        // may be out of date rather than show them as current.
        <div className="row" role="alert" style={{ background: 'var(--warn-bg)', color: 'var(--warn)', borderRadius: 12, padding: '10px 14px', fontSize: 13.5, fontWeight: 500, flexWrap: 'wrap', gap: 10 }}>
          <WarnIcon />
          <span className="grow">Your change was saved, but the latest figures couldn&apos;t be loaded. {refreshError}</span>
          <button onClick={() => void reload()} className="btn ghost sm">Reload</button>
        </div>
      )}
      {renderPage()}
    </>
  );
}
