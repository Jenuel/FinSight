'use client';

import { useState } from 'react';
import { useAppAuth } from '@/lib/auth';
import { IS_API_MODE } from '@/lib/services/data-service';
import { Brandmark } from '@/components/ui/bits';

interface AuthPageProps {
  onLoginSuccess: (email: string) => void;
}

const DEMO_EMAIL = 'demo@finsight.com';

/**
 * Motion (docs/motion.md):
 *   auth card            animate-fade-in-up         (-> the form column)
 *   button spinners      animate-spin
 *   sign in / register   was a .seg toggle (150ms); the design switches with text links
 *                        (.btn link, 200ms), so the toggle's motion is gone
 *   error box (x2)       animate-fade-in            (the design's `shake` on errors is not used)
 *   guest demo link      transition-colors          (-> "Try the demo" button, .btn.nopress)
 *   OTP view             animate-fade-in
 *   back link            transition-colors
 *   inputs / buttons     <Input> transition-all duration-200 (.in), <Button> (.btn)
 * New in the redesign (design motion): passbook illustration (float) and its stamp (slam).
 * Clerk calls arrive through useAppAuth() (lib/auth.tsx).
 */
export function AuthPage({ onLoginSuccess }: AuthPageProps) {
  const [isSignUp, setIsSignUp] = useState(false);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [isLoading, setIsLoading] = useState(false);

  const [pendingVerification, setPendingVerification] = useState(false);
  const [code, setCode] = useState('');
  const [resetting, setResetting] = useState(false);
  /** A note that isn't an error, such as "your password was changed". */
  const [notice, setNotice] = useState('');

  // Clerk resources in API mode; null in local mode, where the form below is not shown.
  const { signIn, signUp } = useAppAuth();

  const handleVerifyOTP = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!signUp) return;

    setError('');
    setIsLoading(true);

    try {
      const { error: verifyError } = await signUp.verifications.verifyEmailCode({ code });
      if (verifyError) {
        setError(verifyError.longMessage || 'Invalid verification code.');
        return;
      }

      if (signUp.status === 'complete') {
        const { error: finalizeError } = await signUp.finalize();
        if (finalizeError) {
          setError(finalizeError.longMessage || 'Failed to finalize sign-up.');
          return;
        }
        onLoginSuccess(email);
      } else {
        setError('Verification failed. Please try again.');
      }
    } catch {
      setError('Something went wrong. Please try again.');
    } finally {
      setIsLoading(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');

    if (!email || !password) {
      setError('Enter your email and password.');
      return;
    }

    if (isSignUp && !name && !pendingVerification) {
      setError('Enter your name.');
      return;
    }

    setIsLoading(true);

    try {
      if (isSignUp) {
        if (!signUp) return;

        const { error: signUpError } = await signUp.password({
          emailAddress: email,
          password,
          firstName: name,
        });

        if (signUpError) {
          setError(signUpError.longMessage || 'Sign-up failed. Please try again.');
          return;
        }

        const { error: sendError } = await signUp.verifications.sendEmailCode();
        if (sendError) {
          setError(sendError.longMessage || 'Failed to send verification email.');
          return;
        }

        setPendingVerification(true);
      } else {
        if (!signIn) return;

        const { error: signInError } = await signIn.password({
          identifier: email,
          password,
        });

        if (signInError) {
          setError(signInError.longMessage || 'Invalid email or password.');
          return;
        }

        if (signIn.status === 'complete') {
          const { error: finalizeError } = await signIn.finalize();
          if (finalizeError) {
            setError(finalizeError.longMessage || 'Failed to start session.');
            return;
          }
          onLoginSuccess(email);
        } else {
          setError('Sign-in could not be completed. Additional steps may be required.');
        }
      }
    } catch {
      setError('Something went wrong. Please try again.');
    } finally {
      setIsLoading(false);
    }
  };

  const handleDemoLogin = () => {
    setIsLoading(true);
    onLoginSuccess(DEMO_EMAIL);
  };

  const spinner = <span className="animate-spin" style={{ width: 16, height: 16, borderRadius: '50%', border: '2px solid currentColor', borderTopColor: 'transparent', display: 'inline-block' }} />;

  const errorBox = error ? <p className="err animate-fade-in" role="alert">{error}</p> : null;

  return (
    <div className="authgrid" style={{ minHeight: '100vh', display: 'grid', gridTemplateColumns: 'minmax(0, 1.1fr) minmax(0, 1fr)', background: 'var(--bg)' }}>
      <div className="authart ruled" style={{ backgroundColor: 'var(--spine)', color: '#FFFFFF', padding: '48px clamp(24px, 5vw, 72px)', display: 'flex', flexDirection: 'column', justifyContent: 'space-between', gap: 40 }}>
        <div className="row" style={{ gap: 10 }}>
          <Brandmark size={34} />
          <span className="h brandword" style={{ fontSize: 22 }}>FinSight</span>
        </div>
        <div className="passbook" aria-hidden="true">
          <div className="row" style={{ justifyContent: 'space-between', borderBottom: '2px solid #1A2420', paddingBottom: 8, marginBottom: 6 }}>
            <span className="mono" style={{ fontSize: 12, fontWeight: 600, letterSpacing: '.08em' }}>PASSBOOK · PAGE 12</span>
            <span className="mono" style={{ fontSize: 12 }}>PHP</span>
          </div>
          <div className="mono" style={{ fontSize: 13, display: 'grid', gridTemplateColumns: '64px minmax(0, 1fr) auto', rowGap: 9, columnGap: 12, paddingTop: 6 }}>
            <span style={{ color: '#5B6560' }}>25 NOV</span><span>Interest</span><span>+1,200.00</span>
            <span style={{ color: '#5B6560' }}>29 NOV</span><span>Coffee</span><span>−180.00</span>
            <span style={{ color: '#5B6560' }}>30 NOV</span><span>Salary</span><span>+85,000.00</span>
            <span style={{ color: '#5B6560' }}>30 NOV</span><span>Rent</span><span>−18,000.00</span>
            <span style={{ color: '#5B6560' }}>30 NOV</span><span>To savings</span><span>−30,000.00</span>
          </div>
          <div className="row mono" style={{ justifyContent: 'space-between', borderTop: '1.5px dashed #9AA39E', marginTop: 12, paddingTop: 10, fontWeight: 600 }}>
            <span>BALANCE</span><span>₱42,318.50</span>
          </div>
          <span className="stamp" style={{ position: 'absolute', right: 22, bottom: 54, color: '#0F7A5F', fontSize: 15, padding: '7px 10px', transform: 'rotate(-9deg)', borderWidth: 2.5, background: 'rgba(247,245,236,.85)' }}>Balanced</span>
        </div>
        <div className="col" style={{ gap: 8, maxWidth: 460 }}>
          <p className="h" style={{ fontSize: 'clamp(28px, 3.2vw, 40px)', lineHeight: 1.08 }}>Every peso, accounted for.</p>
          <p style={{ color: '#B7C8C0', fontSize: 15 }}>Accounts, transfers, ETFs and net worth in one ledger, in PHP and every currency you hold.</p>
        </div>
      </div>

      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '40px 16px' }}>
        <div className="animate-fade-in-up" style={{ width: '100%', maxWidth: 400, display: 'flex', flexDirection: 'column', gap: 18 }}>
          {!IS_API_MODE ? (
            // Local mode: one-click demo.
            <div className="col" style={{ gap: 18 }}>
              <div className="col" style={{ gap: 6 }}>
                <h1 className="h" style={{ fontSize: 30 }}>Open the demo</h1>
                <p className="mute">A pre-filled workspace with accounts, transfers, investments and a year of history. It lives only in this browser.</p>
              </div>
              <button type="button" className="btn" onClick={handleDemoLogin} disabled={isLoading}>
                {isLoading ? <>{spinner} Opening…</> : 'Open the FinSight demo'}
              </button>
              <p className="hint" style={{ textAlign: 'center' }}>Nothing is sent to a server in this mode.</p>
            </div>
          ) : resetting ? (
            <ResetPassword
              initialEmail={email}
              spinner={spinner}
              onDone={onLoginSuccess}
              onBack={(resetEmail, message) => {
                setResetting(false);
                setEmail(resetEmail);
                setPassword('');
                setError('');
                setNotice(message ?? '');
              }}
            />
          ) : !pendingVerification ? (
            <div className="col" style={{ gap: 18 }}>
              <div className="col" style={{ gap: 6 }}>
                <h1 className="h" style={{ fontSize: 30 }}>{isSignUp ? 'Create your account' : 'Sign in'}</h1>
                <p className="mute">{isSignUp ? "We'll email you a 6-digit code to confirm it's you." :'Welcome back. Your ledger is where you left it.'}</p>
              </div>

              <form onSubmit={handleSubmit} className="col" style={{ gap: 18 }}>
                {isSignUp && (
                  <div className="fld">
                    <label htmlFor="su-name">Name</label>
                    <input id="su-name" className="in" type="text" autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} disabled={isLoading} />
                  </div>
                )}
                <div className="fld">
                  <label htmlFor="si-email">Email</label>
                  <input id="si-email" className="in" type="email" autoComplete="email" placeholder={isSignUp ? undefined : 'you@example.com'} value={email} onChange={(e) => setEmail(e.target.value)} disabled={isLoading} />
                </div>
                <div className="fld">
                  {isSignUp ? (
                    <label htmlFor="si-pw">Password</label>
                  ) : (
                    <div className="row" style={{ justifyContent: 'space-between' }}>
                      <label htmlFor="si-pw">Password</label>
                      <button type="button" className="btn link sm" onClick={() => { setError(''); setNotice(''); setResetting(true); }} disabled={isLoading}>Forgot password?</button>
                    </div>
                  )}
                  <input id="si-pw" className="in" type="password" autoComplete={isSignUp ? 'new-password' : 'current-password'} placeholder="At least 8 characters" value={password} onChange={(e) => setPassword(e.target.value)} disabled={isLoading} />
                </div>
                {notice && !error && <p className="hint animate-fade-in" role="status">{notice}</p>}
                {errorBox}
                <button type="submit" className="btn" disabled={isLoading}>
                  {isLoading ? <>{spinner} {isSignUp ? 'Creating…' : 'Signing in…'}</> : isSignUp ? 'Create account' : 'Sign in'}
                </button>
              </form>

              {!isSignUp && (
                <>
                  <div className="row" style={{ gap: 10 }}>
                    <span style={{ flex: 1, height: 1, background: 'var(--line)' }} />
                    <span className="mute" style={{ fontSize: 13 }}>or</span>
                    <span style={{ flex: 1, height: 1, background: 'var(--line)' }} />
                  </div>
                  <button type="button" className="btn ghost nopress transition-colors" onClick={handleDemoLogin}>
                    Try the demo, no sign-up
                  </button>
                </>
              )}
              <p className="mute" style={{ textAlign: 'center' }}>
                {isSignUp ? 'Have an account? ' : 'New here? '}
                <button type="button" className="btn link sm" onClick={() => { setIsSignUp(!isSignUp); setError(''); }}>
                  {isSignUp ? 'Sign in' : 'Create an account'}
                </button>
              </p>
            </div>
          ) : (
            <div className="col animate-fade-in" style={{ gap: 18 }}>
              <div className="col" style={{ gap: 6 }}>
                <h1 className="h" style={{ fontSize: 30 }}>Check your email</h1>
                <p className="mute">Enter the 6-digit code we sent to {email}.</p>
              </div>
              <form onSubmit={handleVerifyOTP} className="col" style={{ gap: 18 }}>
                <div className="fld">
                  <label htmlFor="vf-code">Code</label>
                  <input
                    id="vf-code"
                    className="in mono"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={6}
                    placeholder="000000"
                    value={code}
                    onChange={(e) => setCode(e.target.value)}
                    disabled={isLoading}
                    style={{ fontSize: 26, letterSpacing: '.5em', minHeight: 60, textAlign: 'center' }}
                  />
                </div>
                {errorBox}
                <button type="submit" className="btn" disabled={isLoading || code.length < 6}>
                  {isLoading ? 'Verifying…' : 'Confirm and open FinSight'}
                </button>
                <button
                  type="button"
                  onClick={() => setPendingVerification(false)}
                  className="transition-colors hover:text-[var(--ink)]"
                  style={{ background: 'transparent', border: 0, color: 'var(--mute)', font: '500 13px var(--font-sans)', cursor: 'pointer', padding: 6 }}
                >
                  ← Back to sign up
                </button>
              </form>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * Forgotten password (AUTH-10), with Clerk's email-code reset: send a code to
 * the account's email, check it, set the new password, then start the session.
 * Clerk keeps the sign-in attempt between steps, so a rejected password can be
 * retried without a new code.
 */
function ResetPassword({ initialEmail, spinner, onDone, onBack }: {
  initialEmail: string;
  spinner: React.ReactNode;
  onDone: (email: string) => void;
  /** Back to sign-in, optionally with a note to show there. */
  onBack: (email: string, message?: string) => void;
}) {
  const { signIn } = useAppAuth();
  const [step, setStep] = useState<'email' | 'code'>('email');
  const [email, setEmail] = useState(initialEmail);
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const sendCode = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!signIn || busy) return;
    if (!email.trim()) {
      setError('Enter the email you signed up with.');
      return;
    }
    setError('');
    setBusy(true);
    try {
      const { error: createError } = await signIn.create({ identifier: email.trim() });
      if (createError) {
        setError(createError.longMessage || "We couldn't find an account with that email.");
        return;
      }
      const { error: sendError } = await signIn.resetPasswordEmailCode.sendCode();
      if (sendError) {
        setError(sendError.longMessage || "We couldn't send the reset code. Try again.");
        return;
      }
      setStep('code');
    } catch {
      setError('Something went wrong. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!signIn || busy) return;
    if (code.length < 6) {
      setError('Enter the 6-digit code from the email.');
      return;
    }
    if (password.length < 8) {
      setError('Use at least 8 characters for the new password.');
      return;
    }
    setError('');
    setBusy(true);
    try {
      // Already verified when a previous try was turned down at the password
      // step; the code can't be used twice.
      if (signIn.status !== 'needs_new_password') {
        const { error: verifyError } = await signIn.resetPasswordEmailCode.verifyCode({ code });
        if (verifyError) {
          setError(verifyError.longMessage || 'That code is wrong or has expired.');
          return;
        }
      }
      // Other devices still signed in with the old password are signed out.
      const { error: passwordError } = await signIn.resetPasswordEmailCode.submitPassword({ password, signOutOfOtherSessions: true });
      if (passwordError) {
        setError(passwordError.longMessage || "That password can't be used. Try another.");
        return;
      }
      if (signIn.status === 'complete') {
        const { error: finalizeError } = await signIn.finalize();
        if (finalizeError) {
          setError(finalizeError.longMessage || 'Your password was changed, but the session could not start. Sign in again.');
          return;
        }
        onDone(email.trim());
      } else {
        // For example a second factor is required: the password is changed,
        // but this page has no second-factor step.
        onBack(email.trim(), 'Your password was changed. Sign in with the new one.');
      }
    } catch {
      setError('Something went wrong. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  const errorBox = error ? <p className="err animate-fade-in" role="alert">{error}</p> : null;

  return (
    <div className="col animate-fade-in" style={{ gap: 18 }}>
      <div className="col" style={{ gap: 6 }}>
        <h1 className="h" style={{ fontSize: 30 }}>{step === 'email' ? 'Reset your password' : 'Check your email'}</h1>
        <p className="mute">
          {step === 'email'
            ? "We'll email you a 6-digit code to confirm it's you."
            : `Enter the 6-digit code we sent to ${email.trim()}, then choose a new password.`}
        </p>
      </div>
      {step === 'email' ? (
        <form onSubmit={sendCode} className="col" style={{ gap: 18 }}>
          <div className="fld">
            <label htmlFor="rp-email">Email</label>
            <input id="rp-email" className="in" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} disabled={busy} />
          </div>
          {errorBox}
          <button type="submit" className="btn" disabled={busy}>{busy ? <>{spinner} Sending…</> : 'Send the code'}</button>
        </form>
      ) : (
        <form onSubmit={submit} className="col" style={{ gap: 18 }}>
          <div className="fld">
            <label htmlFor="rp-code">Code</label>
            <input
              id="rp-code"
              className="in mono"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              placeholder="000000"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              disabled={busy}
              style={{ fontSize: 26, letterSpacing: '.5em', minHeight: 60, textAlign: 'center' }}
            />
          </div>
          <div className="fld">
            <label htmlFor="rp-pw">New password</label>
            <input id="rp-pw" className="in" type="password" autoComplete="new-password" placeholder="At least 8 characters" value={password} onChange={(e) => setPassword(e.target.value)} disabled={busy} />
          </div>
          {errorBox}
          <button type="submit" className="btn" disabled={busy}>{busy ? <>{spinner} Saving…</> : 'Save and sign in'}</button>
          <button type="button" className="btn link sm" onClick={() => { setStep('email'); setCode(''); setError(''); }} disabled={busy}>
            Send a new code
          </button>
        </form>
      )}
      <button
        type="button"
        onClick={() => onBack(email.trim())}
        disabled={busy}
        className="transition-colors hover:text-[var(--ink)]"
        style={{ background: 'transparent', border: 0, color: 'var(--mute)', font: '500 13px var(--font-sans)', cursor: 'pointer', padding: 6 }}
      >
        ← Back to sign in
      </button>
    </div>
  );
}
