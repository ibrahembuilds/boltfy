import { createContext, useContext, useEffect, useMemo, useRef, useState, ReactNode, useCallback } from "react";
import { User, Session } from "@supabase/supabase-js";
import { supabase } from "@/integrations/supabase/client";
import { checkRateLimit, resetRateLimit, logSecurityEvent, secureStorage } from "@/lib/security";

interface AuthContextType {
  user: User | null;
  session: Session | null;
  loading: boolean;
  signUp: (email: string, password: string, name: string) => Promise<{ error: Error | null; needsConfirmation?: boolean }>;
  signIn: (email: string, password: string) => Promise<{ error: Error | null }>;
  signInWithGoogle: () => Promise<{ error: Error | null }>;
  signOut: () => Promise<void>;
  refreshSession: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

// Session timeout (30 minutes of inactivity)
const SESSION_TIMEOUT = 30 * 60 * 1000;

// When somebody last did something, shared by every open tab. Each tab used to
// count for itself, so a forgotten tab signed you out of the one you were working in.
const ACTIVITY_KEY = "boltfy_last_activity";

function readActivity(): number {
  try {
    return Number(localStorage.getItem(ACTIVITY_KEY)) || 0;
  } catch {
    return 0; // storage blocked: this tab counts for itself
  }
}

function writeActivity(at: number) {
  try {
    localStorage.setItem(ACTIVITY_KEY, String(at));
  } catch {
    /* storage blocked */
  }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(true);
  // Refs, not state: activity changes on every scroll / key press / click, and
  // putting it in state re-rendered the whole app (everything that calls
  // useAuth) on each of those events.
  const lastActivityRef = useRef(Date.now());
  const userRef = useRef<User | null>(null);
  userRef.current = user;

  const endSession = useCallback(async (scope: "local" | "global") => {
    logSecurityEvent({ type: 'login_success', details: { action: 'logout' } });
    secureStorage.clear();
    await supabase.auth.signOut({ scope });
    setUser(null);
    setSession(null);
  }, []);
  const signOut = useCallback(() => endSession("global"), [endSession]);

  // Sign the user out after 30 minutes without interaction
  useEffect(() => {
    const events = ['mousedown', 'keydown', 'scroll', 'touchstart'];
    const markActive = () => {
      const now = Date.now();
      // Scrolling fires dozens of times a second; a write every few seconds is enough.
      if (now - lastActivityRef.current > 5000) writeActivity(now);
      lastActivityRef.current = now;
    };
    events.forEach(event => window.addEventListener(event, markActive, { passive: true }));

    const checkTimeout = setInterval(() => {
      const lastActivity = Math.max(lastActivityRef.current, readActivity());
      if (userRef.current && Date.now() - lastActivity > SESSION_TIMEOUT) {
        logSecurityEvent({ type: 'suspicious_activity', details: { reason: 'session_timeout' } });
        endSession("local"); // this browser only: you may be working on another device
      }
    }, 60000); // Check every minute

    return () => {
      clearInterval(checkTimeout);
      events.forEach(event => window.removeEventListener(event, markActive));
    };
  }, [endSession]);

  useEffect(() => {
    // Get initial session
    supabase.auth.getSession().then(({ data: { session } }) => {
      setSession(session);
      setUser(session?.user ?? null);
      setLoading(false);

      if (session?.user) {
        logSecurityEvent({ type: 'login_success', details: { method: 'session_restore' } });
      }
    });

    // Listen for auth changes
    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, session) => {
      setSession(session);
      setUser(session?.user ?? null);
      setLoading(false);
      lastActivityRef.current = Date.now();
    });

    return () => subscription.unsubscribe();
  }, []);

  const signUp = useCallback(async (email: string, password: string, name: string) => {
    // Rate limiting check
    const rateLimit = checkRateLimit(`signup_${email}`, 3, 300000, 900000); // 3 attempts per 5 min, 15 min block
    if (!rateLimit.allowed) {
      logSecurityEvent({ type: 'rate_limit', details: { action: 'signup' } });
      return {
        error: new Error(`Too many signup attempts. Please try again in ${rateLimit.blockedFor} seconds.`)
      };
    }

    try {
      logSecurityEvent({ type: 'login_attempt', details: { action: 'signup' } });

      const { data, error } = await supabase.auth.signUp({
        email,
        password,
        options: {
          data: {
            full_name: name,
          },
          emailRedirectTo: `${window.location.origin}/login`,
        },
      });

      if (error) {
        logSecurityEvent({ type: 'login_failure', details: { action: 'signup', error: error.message } });
        return { error: error as Error };
      }

      resetRateLimit(`signup_${email}`);
      logSecurityEvent({ type: 'login_success', details: { action: 'signup' } });
      return { error: null, needsConfirmation: !data.session };
    } catch (error) {
      logSecurityEvent({ type: 'login_failure', details: { action: 'signup', error: String(error) } });
      return { error: error as Error };
    }
  }, []);

  const signIn = useCallback(async (email: string, password: string) => {
    // Rate limiting check
    const rateLimit = checkRateLimit(`login_${email}`, 5, 300000, 900000); // 5 attempts per 5 min, 15 min block
    if (!rateLimit.allowed) {
      logSecurityEvent({ type: 'rate_limit', details: { action: 'login' } });
      return {
        error: new Error(`Too many login attempts. Please try again in ${rateLimit.blockedFor} seconds.`)
      };
    }

    try {
      logSecurityEvent({ type: 'login_attempt', details: { action: 'login' } });

      const { error } = await supabase.auth.signInWithPassword({
        email,
        password,
      });

      if (error) {
        logSecurityEvent({ type: 'login_failure', details: { action: 'login', error: error.message } });
        return { error: error as Error };
      }

      resetRateLimit(`login_${email}`);
      lastActivityRef.current = Date.now();
      logSecurityEvent({ type: 'login_success', details: { action: 'login' } });
      return { error: null };
    } catch (error) {
      logSecurityEvent({ type: 'login_failure', details: { action: 'login', error: String(error) } });
      return { error: error as Error };
    }
  }, []);

  const signInWithGoogle = useCallback(async () => {
    try {
      logSecurityEvent({ type: 'login_attempt', details: { action: 'google_login' } });
      const { error } = await supabase.auth.signInWithOAuth({
        provider: 'google',
        options: {
          redirectTo: `${window.location.origin}/login`, // which sends signed-in people on to the app
        }
      });

      if (error) {
        logSecurityEvent({ type: 'login_failure', details: { action: 'google_login', error: error.message } });
        return { error: error as Error };
      }

      return { error: null };
    } catch (error) {
      logSecurityEvent({ type: 'login_failure', details: { action: 'google_login', error: String(error) } });
      return { error: error as Error };
    }
  }, []);

  const refreshSession = useCallback(async () => {
    const { data: { session } } = await supabase.auth.refreshSession();
    setSession(session);
    setUser(session?.user ?? null);
  }, []);

  const value = useMemo(
    () => ({ user, session, loading, signUp, signIn, signInWithGoogle, signOut, refreshSession }),
    [user, session, loading, signUp, signIn, signInWithGoogle, signOut, refreshSession],
  );

  return (
    <AuthContext.Provider value={value}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (context === undefined) {
    throw new Error("useAuth must be used within an AuthProvider");
  }
  return context;
}
