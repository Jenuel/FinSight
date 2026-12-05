'use client';

import { createContext, useCallback, useContext, useMemo } from 'react';
import { useAuth, useClerk, useSignIn, useSignUp, useUser } from '@clerk/nextjs';
import { IS_API_MODE, type TokenGetter } from './services/data-service';

/**
 * The one place the app touches Clerk.
 *
 * Clerk is the login system for API mode: the Django API only accepts requests
 * that carry a Clerk session token. Local demo mode has no accounts and no
 * server, so it must not need Clerk at all. Clerk's hooks only work under
 * <ClerkProvider>, which in turn needs Clerk keys; layout.tsx therefore mounts
 * ClerkProvider only in API mode, and every component reads auth through
 * useAppAuth() instead of calling Clerk hooks directly.
 */
export interface AppAuth {
  /** Clerk has finished loading (always true in local mode). */
  isLoaded: boolean;
  /** Signed in to Clerk (always false in local mode, which has its own login flag). */
  isSignedIn: boolean;
  email: string;
  getToken: TokenGetter;
  signOut: () => Promise<void>;
  /** Clerk sign-in / sign-up resources; null in local mode. */
  signIn: ReturnType<typeof useSignIn>['signIn'] | null;
  signUp: ReturnType<typeof useSignUp>['signUp'] | null;
}

const noToken = async () => null;
const noop = async () => {};

const LOCAL_AUTH: AppAuth = {
  isLoaded: true,
  isSignedIn: false,
  email: '',
  getToken: noToken,
  signOut: noop,
  signIn: null,
  signUp: null,
};

const AuthContext = createContext<AppAuth>(LOCAL_AUTH);

function ClerkAuthBridge({ children }: { children: React.ReactNode }) {
  const { isLoaded, isSignedIn, user } = useUser();
  const { getToken } = useAuth();
  const { signOut } = useClerk();
  const { signIn } = useSignIn();
  const { signUp } = useSignUp();

  const stableGetToken = useCallback<TokenGetter>(
    (options) => getToken(options?.skipCache ? { skipCache: true } : undefined),
    [getToken],
  );
  const stableSignOut = useCallback(async () => { await signOut(); }, [signOut]);

  const value = useMemo<AppAuth>(() => ({
    isLoaded,
    isSignedIn: Boolean(isSignedIn),
    email: user?.primaryEmailAddress?.emailAddress || '',
    getToken: stableGetToken,
    signOut: stableSignOut,
    signIn,
    signUp,
  }), [isLoaded, isSignedIn, user, stableGetToken, stableSignOut, signIn, signUp]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

/** Mount inside <body>. Uses Clerk in API mode, a no-auth stand-in in local mode. */
export function AppAuthProvider({ children }: { children: React.ReactNode }) {
  if (IS_API_MODE) return <ClerkAuthBridge>{children}</ClerkAuthBridge>;
  return <AuthContext.Provider value={LOCAL_AUTH}>{children}</AuthContext.Provider>;
}

export function useAppAuth(): AppAuth {
  return useContext(AuthContext);
}
