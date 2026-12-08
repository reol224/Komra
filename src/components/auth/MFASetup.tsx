"use client";

import React, { useState } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { supabase } from "@/lib/supabase";

interface MFASetupProps {
  factorId?: string;
  onComplete: () => void;
  onCancel: () => void;
  cancelLabel: string;
}

export function MFASetup({ factorId: existingFactorId, onComplete, onCancel, cancelLabel }: MFASetupProps) {
  const [factorId, setFactorId] = useState(existingFactorId ?? "");
  const [qrCode, setQrCode] = useState("");
  const [secret, setSecret] = useState("");
  const [code, setCode] = useState("");
  const [verified, setVerified] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const enroll = async () => {
    setLoading(true);
    setError("");
    try {
      const { data: factors, error: listError } = await supabase.auth.mfa.listFactors();
      if (listError) throw listError;
      if (factors.all.some((factor) => factor.status === "verified")) {
        throw new Error("An MFA factor is already enrolled. Return to sign in and use that factor.");
      }
      for (const factor of factors.all) {
        if (factor.factor_type === "totp" && factor.status === "unverified") {
          const { error: removeError } = await supabase.auth.mfa.unenroll({ factorId: factor.id });
          if (removeError) throw removeError;
        }
      }
      const { data, error: enrollError } = await supabase.auth.mfa.enroll({
        factorType: "totp",
        issuer: "Komra",
      });
      if (enrollError) throw enrollError;
      setFactorId(data.id);
      setQrCode(data.totp.qr_code);
      setSecret(data.totp.secret);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to start MFA enrollment.");
    } finally {
      setLoading(false);
    }
  };

  const verify = async () => {
    setLoading(true);
    setError("");
    try {
      if (!verified) {
        if (!/^\d{6}$/.test(code)) throw new Error("Enter the six-digit code from your authenticator app.");
        const { error: verifyError } = await supabase.auth.mfa.challengeAndVerify({ factorId, code });
        if (verifyError) throw verifyError;
        setVerified(true);
        setSecret("");
        setQrCode("");
      }
      const { error: profileError } = await supabase.rpc("record_verified_mfa_enrollment");
      if (profileError) throw profileError;
      onComplete();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to verify MFA. Please try again.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-gray-50 px-4 py-12">
      <Card className="w-full max-w-md">
        <CardHeader>
          <CardTitle>{existingFactorId ? "Verify your identity" : "Set up multi-factor authentication"}</CardTitle>
          <CardDescription>
            {existingFactorId
              ? "Enter the code from your authenticator app to finish signing in."
              : "Use an authenticator app to protect your account. Generating a new code replaces unfinished TOTP setups."}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {error && <Alert variant="destructive" role="alert"><AlertDescription>{error}</AlertDescription></Alert>}
          {!factorId ? (
            <Button className="w-full" disabled={loading} onClick={() => void enroll()}>Generate QR code</Button>
          ) : (
            <>
              {qrCode && (
                <div className="space-y-2 text-center">
                  <img src={qrCode} alt="Authenticator setup QR code" className="mx-auto h-48 w-48" />
                  <p className="text-sm">Or enter this key manually:</p>
                  <code className="break-all">{secret}</code>
                </div>
              )}
              {!verified && (
                <div className="space-y-2">
                  <Label htmlFor="mfa-code">Authenticator code</Label>
                  <Input id="mfa-code" inputMode="numeric" autoComplete="one-time-code" maxLength={6}
                    value={code} onChange={(event) => setCode(event.target.value)} disabled={loading} />
                </div>
              )}
              <Button className="w-full" disabled={loading} onClick={() => void verify()}>
                {verified ? "Retry completing setup" : "Verify code"}
              </Button>
            </>
          )}
          <Button className="w-full" variant="outline" disabled={loading} onClick={onCancel}>{cancelLabel}</Button>
        </CardContent>
      </Card>
    </div>
  );
}
