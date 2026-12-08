"use client";

import React, { createContext, useContext, useEffect, useState, useCallback, useRef } from "react";
import { supabase } from "@/lib/supabase";
import { SessionManagementService } from "@/lib/sessionManagementService";
import { auditLogger } from "@/lib/auditLogger";
import { ToastAction } from "@/components/ui/toast";
import { toast } from "@/components/ui/use-toast";
import { DEMO_ACCOUNT_EMAILS, DEMO_DATA_ACCESS_AVAILABLE } from "@/lib/demoAccounts";
import { authenticatedFetch, isAuthenticationRequiredError } from "@/lib/authenticatedFetch";
import { savePendingPushCleanup } from "@/lib/pendingPushCleanup";

export type UserRole = "admin" | "analyst" | "viewer";

export interface User {
  id: string;
  email: string;
  full_name?: string;
  role: UserRole;
  mfa_enabled?: boolean;
  last_activity?: string;
  session_timeout?: number;
  session_id: string;
  authMethod: "demo" | "supabase";
}

interface AuthContextType {
  user: User | null;
  loading: boolean;
  signIn: (email: string, password: string) => Promise<void>;
  signOut: (options?: { mfaPending?: boolean }) => Promise<boolean>;
  getPendingSignIn: () => User | null;
  completeSignIn: (pending: User | null) => Promise<void>;
  hasPermission: (requiredRole: UserRole) => boolean;
  canAccess: (resource: string, action: string) => boolean;
  refreshUser: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

const roleHierarchy: Record<UserRole, number> = {
  viewer: 1,
  analyst: 2,
  admin: 3,
};

const permissions: Record<UserRole, Record<string, string[]>> = {
  viewer: {
    vulnerabilities: ["read"],
    endpoints: ["read"],
    reports: ["read"],
    triage: ["read"],
    audit_logs: [],
  },
  analyst: {
    vulnerabilities: ["read", "update"],
    endpoints: ["read", "update"],
    reports: ["read", "create", "export"],
    triage: ["read", "create", "update"],
    audit_logs: ["read"],
  },
  admin: {
    vulnerabilities: ["read", "create", "update", "delete"],
    endpoints: ["read", "create", "update", "delete"],
    reports: ["read", "create", "update", "delete", "export"],
    triage: ["read", "create", "update", "delete"],
    audit_logs: ["read", "create", "update", "delete"],
    users: ["read", "create", "update", "delete"],
    system: ["read", "create", "update", "delete"],
  },
};

function logAuthenticationEvent(
  action: string,
  email: string,
  status: "success" | "failure",
  actor?: { id: string; email: string },
) {
  void auditLogger.log(
    action,
    "authentication",
    { account_email: email },
    {
      severity: status === "failure" ? "high" : "low",
      status,
      metadata: {
        action_category: "authentication",
        security_relevant: true,
      },
      actorUserId: actor?.id,
      actorUserEmail: actor?.email,
    },
  );
}

function persistUser(key: "demo_user" | "user", user: User) {
  const { mfa_enabled: _mfaEnabled, ...persistedUser } = user;
  localStorage.setItem(key, JSON.stringify(persistedUser));
}

async function getLoginProfile(): Promise<{
  id: string;
  email: string;
  role: UserRole;
  full_name?: string;
  mfa_enabled: boolean;
  last_activity?: string;
} | null> {
  const { data, error } = await supabase.rpc("current_login_profile");
  if (error) throw error;
  const profile: unknown = data;
  if (profile === null) return null;
  if (
    typeof profile !== "object" || Array.isArray(profile) ||
    !("id" in profile) || typeof profile.id !== "string" ||
    !("email" in profile) || typeof profile.email !== "string" ||
    !("role" in profile) ||
    (profile.role !== "admin" && profile.role !== "analyst" && profile.role !== "viewer")
  ) throw new Error("Invalid user profile.");
  return {
    id: profile.id,
    email: profile.email,
    role: profile.role,
    full_name: "full_name" in profile && typeof profile.full_name === "string" ? profile.full_name : undefined,
    mfa_enabled: "mfa_enabled" in profile && profile.mfa_enabled === true,
    last_activity: "last_activity" in profile && typeof profile.last_activity === "string" ? profile.last_activity : undefined,
  };
}

async function clearBrowserPushForAccountSwitch(owner?: string) {
  if (!("serviceWorker" in navigator)) return;
  const registration = await navigator.serviceWorker.getRegistration();
  const subscription = await registration?.pushManager.getSubscription();
  if (subscription) {
    let cleanupError: unknown;
    try {
      if (owner) savePendingPushCleanup(owner, subscription.endpoint);
    } catch (error) {
      cleanupError = error;
      console.error("Unable to retain pending notification cleanup:", error);
    }
    if (!await subscription.unsubscribe()) throw new Error("Unable to disconnect browser notifications before switching accounts.");
    window.dispatchEvent(new Event("komra:push-unsubscribed"));
    if (cleanupError) throw new Error("Browser notifications were disconnected, but server cleanup could not be retained. Contact an administrator.");
  }
}

/** Provides authenticated user state and restores the correct session flow. */
export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const signOutRef = useRef<() => Promise<boolean>>(async () => false);
  const pendingLoginRef = useRef<User | null>(null);

  /** Refreshes profile data while preserving the authentication source and session. */
  const refreshUserFromDB = useCallback(async (userId: string, sessionUser: User) => {
    try {
      const { data, error } = await supabase
        .from("users")
        .select("id, email, full_name, role, mfa_enabled, last_activity")
        .eq("id", userId)
        .single();

      if (!error && data) {
        const updatedUser = {
          ...data,
          session_timeout: getSessionTimeoutByRole(data.role as UserRole),
          session_id: sessionUser.session_id,
          authMethod: sessionUser.authMethod,
        };
        setUser(updatedUser);
        const storageKey = updatedUser.authMethod === "demo" ? "demo_user" : "user";
        persistUser(storageKey, updatedUser);
        if (updatedUser.authMethod === "supabase") {
          localStorage.removeItem("demo_user");
        }
      }
    } catch (error) {
      console.error("Error refreshing user data:", error);
    }
  }, []);

  // Real-time session monitoring only (no polling)
  useEffect(() => {
    if (!user?.session_id) return;

    console.log(
      "Setting up real-time session monitoring for session:",
      user.session_id,
    );

    // Set up real-time subscription
    const channel = supabase
      .channel(`session-${user.session_id}`)
      .on(
        "postgres_changes",
        {
          event: "UPDATE",
          schema: "public",
          table: "auth_sessions",
          filter: `id=eq.${user.session_id}`,
        },
        (payload) => {
          console.log("Real-time session update detected:", payload);
          const newSession = payload.new as any;

          // If session is terminated, log out immediately
          if (!newSession.is_active) {
            console.log("Session terminated by admin, logging out...");
            void signOutRef.current();
          }
        },
      )
      .subscribe((status) => {
        console.log("Real-time subscription status:", status);
      });

    return () => {
      console.log("Cleaning up session monitoring");
      supabase.removeChannel(channel);
    };
  }, [user?.session_id]);

  useEffect(() => {
    let isMounted = true;
    /** Restores a cached user only after verifying the corresponding session. */
    const restoreUser = async () => {
      const demoUser = localStorage.getItem("demo_user");
      const storedUser = demoUser ?? localStorage.getItem("user");
      if (storedUser) {
        let cachedUser: User;
        try {
          cachedUser = JSON.parse(storedUser) as User;
        } catch (error) {
          console.error("Error parsing saved user:", error);
          localStorage.removeItem("demo_user");
          localStorage.removeItem("user");
          if (isMounted) setLoading(false);
          return;
        }

        const authMethod = demoUser ? "demo" : "supabase";
        let profile: {
          id: string;
          email: string;
          full_name?: string | null;
          role: UserRole;
          mfa_enabled?: boolean;
          last_activity?: string;
        };
        if (authMethod === "demo") {
          const response = await fetch("/api/auth/demo-session", {
            method: "GET",
            credentials: "same-origin",
            cache: "no-store",
          });
          if (response.status === 401) {
            localStorage.removeItem("demo_user");
            localStorage.removeItem("user");
            if (isMounted) setLoading(false);
            return;
          }
          if (!response.ok) throw new Error("Unable to verify the demo session.");
          const result = await response.json() as { user: typeof profile };
          if (!result.user?.id || !result.user.email || !roleHierarchy[result.user.role]) {
            throw new Error("Invalid demo session response.");
          }
          profile = result.user;
        } else {
          const { data: { user: authUser }, error: authError } = await supabase.auth.getUser();
          if (authError && authError.name !== "AuthSessionMissingError" &&
              authError.status !== 401 && authError.status !== 403) {
            throw authError;
          }
          if (authError || !authUser) {
            localStorage.removeItem("user");
            if (isMounted) setLoading(false);
            return;
          }
          const data = await getLoginProfile();
          if (!data) {
            localStorage.removeItem("user");
            if (isMounted) setLoading(false);
            return;
          }
          profile = data;
        }
        const restoredUser: User = {
          ...profile,
          full_name: profile.full_name ?? undefined,
          session_timeout: getSessionTimeoutByRole(profile.role),
          session_id: cachedUser.id === profile.id ? cachedUser.session_id || "" : "",
          authMethod,
        };
        const pendingUserId = sessionStorage.getItem("pending_login_user");
        if (restoredUser.authMethod === "supabase" && pendingUserId === restoredUser.id) {
          pendingLoginRef.current = restoredUser;
        } else if (pendingUserId) {
          sessionStorage.removeItem("pending_login_user");
        }
        if (isMounted) setUser(restoredUser);

        const storageKey = restoredUser.authMethod === "demo" ? "demo_user" : "user";
        persistUser(storageKey, restoredUser);
        if (restoredUser.authMethod === "supabase") {
          localStorage.removeItem("demo_user");
        }
      }

      if (isMounted) setLoading(false);
    };
    void restoreUser().catch((error) => {
      console.warn("Unable to restore the saved user session:", error);
      if (isMounted) toast({
        title: "Unable to restore your session",
        description: "Please sign in again. If the problem continues, try again later.",
        variant: "destructive",
      });
      if (isMounted) setLoading(false);
    });
    return () => {
      isMounted = false;
    };
  }, [refreshUserFromDB]);

  const refreshUser = async () => {
    if (user?.id) {
      await refreshUserFromDB(user.id, user);
    }
  };

  /** Signs in through the demo application session or Supabase Auth. */
  const signIn = async (email: string, password: string) => {
    // Check if it's a demo user
    if (DEMO_ACCOUNT_EMAILS.has(email)) {
      if (!DEMO_DATA_ACCESS_AVAILABLE) {
        throw new Error("Demo access is temporarily unavailable until organization isolation is verified.");
      }
      const response = await fetch("/api/auth/demo-session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password }),
      });
      const result = await response.json() as {
        user?: {
          id: string;
          email: string;
          full_name: string | null;
          role: UserRole;
          mfa_enabled: boolean;
        };
        error?: string;
      };
      if (!response.ok || !result.user) {
        throw new Error(result.error || "Invalid login credentials");
      }
      const dbUser = result.user;

      try {
        if (user) await clearBrowserPushForAccountSwitch(`${user.authMethod}:${user.id}`);
        const { data: { session: previousSession }, error: sessionError } =
          await supabase.auth.getSession();
        if (sessionError) throw sessionError;
        if (previousSession) {
          const { error: signOutError } = await supabase.auth.signOut({ scope: "local" });
          if (signOutError) throw signOutError;
        }
      } catch (error) {
        try {
          const cleanup = await fetch("/api/auth/demo-session", { method: "DELETE" });
          if (!cleanup.ok) console.error("Unable to revoke failed demo session:", cleanup.status);
        } catch (cleanupError) {
          console.error("Unable to revoke failed demo session:", cleanupError);
        }
        throw error;
      }

      const userData = {
        id: dbUser.id,
        email: dbUser.email,
        full_name: dbUser.full_name ?? undefined,
        role: dbUser.role as UserRole,
        mfa_enabled: dbUser.mfa_enabled,
        session_timeout: getSessionTimeoutByRole(dbUser.role as UserRole),
        session_id: "",
        authMethod: "demo" as const,
      };

      setUser(userData);
      pendingLoginRef.current = null;
      sessionStorage.removeItem("pending_login_user");
      localStorage.removeItem("user");
      persistUser("demo_user", userData);
      logAuthenticationEvent("USER_LOGIN", dbUser.email, "success", {
        id: dbUser.id,
        email: dbUser.email,
      });
      window.dispatchEvent(new Event("komra:push-cleanup-ready"));
      return;
    }

    // Regular Supabase authentication for non-demo users
    const response = await fetch("/api/auth/sign-in", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
    const result = await response.json() as { access_token?: string; refresh_token?: string; error?: string };
    if (!response.ok) {
      throw new Error(result.error || "Unable to sign in right now.");
    }
    if (!result.access_token || !result.refresh_token) {
      throw new Error("Authentication service returned an invalid session.");
    }
    if (user) await clearBrowserPushForAccountSwitch(`${user.authMethod}:${user.id}`);
    const { data: authData, error: authError } = await supabase.auth.setSession({
      access_token: result.access_token,
      refresh_token: result.refresh_token,
    });
    if (authError || !authData.user) throw authError || new Error("Authentication failed");

    const revokeDemo = await fetch("/api/auth/demo-session", { method: "DELETE" });
    if (!revokeDemo.ok) {
      await supabase.auth.signOut({ scope: "local" });
      throw new Error("Unable to end the previous demo session.");
    }
    localStorage.removeItem("demo_user");

    let dbUser = await getLoginProfile();
    if (!dbUser) {
      const bootstrap = await supabase.rpc("bootstrap_designated_legacy_owner");
      if (bootstrap.error) {
        console.error("Unable to provision the designated owner profile:", bootstrap.error);
        await supabase.auth.signOut({ scope: "local" });
        throw new Error("This account is not associated with an organization.");
      }
      dbUser = await getLoginProfile();
    }
    if (!dbUser) {
      throw new Error("Failed to load user data");
    }

    const userData = {
      id: dbUser.id,
      email: dbUser.email,
      full_name: dbUser.full_name ?? undefined,
      role: dbUser.role as UserRole,
      mfa_enabled: dbUser.mfa_enabled,
      session_timeout: getSessionTimeoutByRole(dbUser.role as UserRole),
      session_id: "",
      authMethod: "supabase" as const,
    };

    pendingLoginRef.current = userData;
    sessionStorage.setItem("pending_login_user", userData.id);
    setUser(userData);
    localStorage.removeItem("demo_user");
    persistUser("user", userData);

  };

  /** Revokes the application session and clears locally persisted identity state. */
  const signOut = async (options?: { mfaPending?: boolean }) => {
    console.log("🔴 SignOut called, user session_id:", user?.session_id);

    if (user && "serviceWorker" in navigator) {
      try {
        if (options?.mfaPending && user.authMethod === "supabase") {
          await clearBrowserPushForAccountSwitch(`${user.authMethod}:${user.id}`);
        } else {
          const registration = await navigator.serviceWorker.getRegistration();
          const subscription = await registration?.pushManager.getSubscription();
          if (subscription) {
            try {
              const response = await authenticatedFetch("/api/notifications", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ action: "unsubscribe", subscription }),
              });
              if (response.status === 401) {
                await clearBrowserPushForAccountSwitch(`${user.authMethod}:${user.id}`);
              } else {
                if (!response.ok) throw new Error(`Notification deactivation failed (${response.status}).`);
                const result = await response.json() as { success?: boolean };
                if (!result.success) throw new Error("Notification deactivation failed.");
              }
            } catch (error) {
              if (!isAuthenticationRequiredError(error)) throw error;
              await clearBrowserPushForAccountSwitch(`${user.authMethod}:${user.id}`);
            }
          }
        }
      } catch (error) {
        console.error("Unable to deactivate this browser's push subscription:", error);
        toast({
          title: "Sign out incomplete",
          description: error instanceof Error ? error.message : "Unable to deactivate browser notifications. Retry sign out.",
          variant: "destructive",
        });
        return false;
      }
    }

    try {
      const response = await fetch("/api/auth/demo-session", { method: "DELETE" });
      if (!response.ok) {
        const result = await response.json() as { error?: string };
        throw new Error(result.error || "Unable to revoke demo application session.");
      }
    } catch (error) {
      console.error("Unable to revoke demo application session:", error);
      toast({
        title: "Sign out incomplete",
        description: "Your session may still be active. Retry sign out to revoke it.",
        variant: "destructive",
        action: (
          <ToastAction altText="Retry sign out" onClick={() => void signOut()}>
            Retry
          </ToastAction>
        ),
      });
      return false;
    }

    // End the session if it exists (marks is_active = false)
    if (user?.session_id) {
      try {
        console.log("🔴 Calling endSession for:", user.session_id);
        const success = await SessionManagementService.endSession(
          user.session_id,
        );
        console.log("🔴 endSession result:", success);
      } catch (error) {
        console.error("🔴 Error ending session:", error);
      }
    }

    // Clear demo user
    localStorage.removeItem("demo_user");
    localStorage.removeItem("user");
    setUser(null);
    pendingLoginRef.current = null;
    sessionStorage.removeItem("pending_login_user");

    // Also sign out from Supabase if there's a session
    const { error } = await supabase.auth.signOut();
    if (error) {
      console.error("Supabase signout error:", error);
      logAuthenticationEvent("USER_LOGOUT_FAILED", user?.email || "unknown", "failure", user || undefined);
      return true;
    }
    if (user) {
      logAuthenticationEvent("USER_LOGOUT", user.email, "success", user);
    }
    return true;
  };
  signOutRef.current = signOut;

  const recordSuccessfulLogin = async () => {
    try {
      const { error } = await supabase.rpc("record_organization_user_login");
      if (error) throw error;
    } catch (error) {
      console.error("Error recording successful login:", error);
      toast({
        title: "Login timestamp not recorded",
        description: "You are signed in, but your last login could not be updated.",
        variant: "destructive",
      });
    }
  };

  const getPendingSignIn = () => pendingLoginRef.current;

  const completeSignIn = async (pending: User | null) => {
    if (!pending || pendingLoginRef.current !== pending) return;
    pendingLoginRef.current = null;
    sessionStorage.removeItem("pending_login_user");
    await recordSuccessfulLogin();
    logAuthenticationEvent("USER_LOGIN", pending.email, "success", pending);
    window.dispatchEvent(new Event("komra:push-cleanup-ready"));
  };

  const getSessionTimeoutByRole = (role: UserRole): number => {
    switch (role) {
      case "admin":
        return 15 * 60 * 1000; // 15 minutes for admin
      case "analyst":
        return 30 * 60 * 1000; // 30 minutes for analyst
      case "viewer":
        return 30 * 60 * 1000; // 30 minutes for viewer
      default:
        return 30 * 60 * 1000;
    }
  };

  const hasPermission = (requiredRole: UserRole): boolean => {
    if (!user) return false;
    return roleHierarchy[user.role] >= roleHierarchy[requiredRole];
  };

  const canAccess = (resource: string, action: string): boolean => {
    if (!user) return false;
    const userPermissions = permissions[user.role];
    const resourcePermissions = userPermissions[resource];
    return resourcePermissions?.includes(action) || false;
  };

  const value = {
    user,
    loading,
    signIn,
    signOut,
    getPendingSignIn,
    completeSignIn,
    hasPermission,
    canAccess,
    refreshUser,
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

/** Returns the authentication context for the current component tree. */
export function useAuth() {
  const context = useContext(AuthContext);
  if (context === undefined) {
    throw new Error("useAuth must be used within an AuthProvider");
  }
  return context;
}