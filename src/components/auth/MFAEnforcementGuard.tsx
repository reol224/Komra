"use client";

import React, { useEffect, useRef, useState } from "react";
import { useAuth } from "@/contexts/AuthContext";
import { MFASetup } from "@/components/auth/MFASetup";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { DEMO_DATA_ACCESS_AVAILABLE } from "@/lib/demoAccounts";
import { supabase } from "@/lib/supabase";

type MFAState =
  | { kind: "loading" }
  | { kind: "ready"; recommend: boolean }
  | { kind: "choose"; factors: { id: string; label: string }[] }
  | { kind: "setup"; required: boolean; factorId?: string }
  | { kind: "error"; message: string };

export function MFAEnforcementGuard({ children }: { children: React.ReactNode }) {
  const { user, signOut, getPendingSignIn, completeSignIn } = useAuth();
  const [state, setState] = useState<MFAState>({ kind: "loading" });
  const [checkedIdentity, setCheckedIdentity] = useState("");
  const [retry, setRetry] = useState(0);
  const [sessionRevision, setSessionRevision] = useState(0);
  const revisionRef = useRef(0);
  const sessionTokenRef = useRef<string | null>(null);
  const softRevisionRef = useRef(-1);
  const lastCheckRef = useRef<{ identity: string; retry: number } | null>(null);
  const identity = user ? `${user.authMethod}:${user.id}:${user.role}` : "";

  useEffect(() => {
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      const token = session?.access_token ?? null;
      const unchangedSignIn = event === "SIGNED_IN" && token !== null && token === sessionTokenRef.current;
      sessionTokenRef.current = token;
      revisionRef.current += 1;
      softRevisionRef.current = unchangedSignIn ? revisionRef.current : -1;
      if (!unchangedSignIn) setState({ kind: "loading" });
      setSessionRevision(revisionRef.current);
    });
    return () => subscription.unsubscribe();
  }, []);

  useEffect(() => {
    let active = true;
    if (!user || user.authMethod === "demo") return () => { active = false; };
    const revision = sessionRevision;
    const pending = getPendingSignIn();
    const isCurrent = () => active && revisionRef.current === revision;
    const softCheck = softRevisionRef.current === revision &&
      checkedIdentity === identity && lastCheckRef.current?.identity === identity &&
      lastCheckRef.current.retry === retry;
    lastCheckRef.current = { identity, retry };
    if (!softCheck) setState({ kind: "loading" });
    setCheckedIdentity(identity);
    const check = async () => {
      try {
        const [assurance, factors] = await Promise.all([
          supabase.auth.mfa.getAuthenticatorAssuranceLevel(),
          supabase.auth.mfa.listFactors(),
        ]);
        if (assurance.error) throw assurance.error;
        if (factors.error) throw factors.error;
        if (assurance.data.currentLevel !== "aal1" && assurance.data.currentLevel !== "aal2") {
          throw new Error("Your authentication session has expired.");
        }
        const verified = factors.data.all.filter((factor) => factor.status === "verified");
        const required = user.role === "admin" || user.role === "analyst";
        if (verified.length > 0 && assurance.data.currentLevel !== "aal2") {
          const totp = factors.data.totp.filter((factor) => factor.status === "verified");
          if (!totp.length) throw new Error("This account has no supported authenticator factor. Contact an operator.");
          if (isCurrent()) setState(totp.length === 1
            ? { kind: "setup", required: true, factorId: totp[0].id }
            : { kind: "choose", factors: totp.map((factor, index) => ({
              id: factor.id, label: factor.friendly_name || `Authenticator ${index + 1}`,
            })) });
          return;
        }
        if (required && verified.length === 0) {
          if (isCurrent()) setState({ kind: "setup", required: true });
          return;
        }
        const { data: authorizedUserId, error: authorizationError } =
          await supabase.rpc("current_application_user_id");
        if (authorizationError) throw authorizationError;
        if (authorizedUserId !== user.id) throw new Error("This session is not authorized. Sign in again.");
        if (!isCurrent()) return;
        await completeSignIn(pending);
        if (isCurrent()) {
          window.dispatchEvent(new Event("komra:push-cleanup-ready"));
          setState((previous) => ({
            kind: "ready",
            recommend: verified.length === 0 && (softCheck && previous.kind === "ready" ? previous.recommend : true),
          }));
        }
      } catch (error) {
        console.warn("Unable to check MFA status:", error);
        if (isCurrent()) setState({
          kind: "error",
          message: error instanceof Error ? error.message : "Unable to check security settings.",
        });
      }
    };
    void check();
    return () => { active = false; };
  }, [identity, retry, sessionRevision]);

  if (user?.authMethod === "demo") {
    if (DEMO_DATA_ACCESS_AVAILABLE) return <>{children}</>;
    return (
      <div className="min-h-screen flex items-center justify-center bg-gray-50">
        <div className="text-center space-y-4" role="alert">
          <p>Demo dashboard access is temporarily unavailable until organization isolation is verified.</p>
          <Button variant="outline" onClick={() => void signOut()}>Return to sign in</Button>
        </div>
      </div>
    );
  }

  if (checkedIdentity !== identity || state.kind === "loading") {
    return <div className="min-h-screen flex items-center justify-center">Checking security settings...</div>;
  }
  if (state.kind === "error") {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gray-50">
        <div className="text-center space-y-4" role="alert">
          <p>Unable to check security settings: {state.message}</p>
          <div className="flex justify-center gap-2">
            <Button onClick={() => setRetry((value) => value + 1)}>Retry</Button>
            <Button variant="outline" onClick={() => void signOut({ mfaPending: true })}>Return to sign in</Button>
          </div>
        </div>
      </div>
    );
  }
  if (state.kind === "choose") {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <div className="space-y-4">
          <p>Choose an authenticator:</p>
          {state.factors.map((factor) => (
            <Button key={factor.id} onClick={() => setState({ kind: "setup", required: true, factorId: factor.id })}>
              {factor.label}
            </Button>
          ))}
          <Button variant="outline" onClick={() => void signOut({ mfaPending: true })}>Return to sign in</Button>
        </div>
      </div>
    );
  }
  if (state.kind === "setup") {
    return (
      <MFASetup
        factorId={state.factorId}
        onComplete={() => { setState({ kind: "loading" }); setRetry((value) => value + 1); }}
        onCancel={() => {
          if (state.required) void signOut({ mfaPending: true });
          else setState({ kind: "ready", recommend: false });
        }}
        cancelLabel={state.required ? "Return to sign in" : "Return to dashboard"}
      />
    );
  }
  return (
    <>
      <AlertDialog open={state.recommend}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Enable Multi-Factor Authentication</AlertDialogTitle>
            <AlertDialogDescription>We recommend using an authenticator app to protect your account.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel onClick={() => setState({ kind: "ready", recommend: false })}>Remind me later</AlertDialogCancel>
            <AlertDialogAction onClick={() => setState({ kind: "setup", required: false })}>Set up now</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {children}
    </>
  );
}
