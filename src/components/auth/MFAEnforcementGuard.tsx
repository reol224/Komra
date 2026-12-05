"use client";

import React, { useEffect, useState } from "react";
import { useAuth } from "@/contexts/AuthContext";
import { MFASetup } from "./MFASetup";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Shield } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { Button } from "@/components/ui/button";
import { DEMO_DATA_ACCESS_AVAILABLE } from "@/lib/demoAccounts";

interface MFAEnforcementGuardProps {
  children: React.ReactNode;
}

// Roles that require MFA
const MFA_REQUIRED_ROLES = ["admin", "analyst"];

export function MFAEnforcementGuard({ children }: MFAEnforcementGuardProps) {
  const { user, refreshUser, signOut } = useAuth();
  const [mfaRequired, setMfaRequired] = useState(false);
  const [showViewerDialog, setShowViewerDialog] = useState(false);
  const [setupMFA, setSetupMFA] = useState(false);
  const [loading, setLoading] = useState(true);
  const [checkError, setCheckError] = useState(false);

  useEffect(() => {
    checkMFAStatus();
  }, [user]);

  const checkMFAStatus = async () => {
    setLoading(true);
    setCheckError(false);
    if (user?.authMethod === "demo") {
      setLoading(false);
      return;
    }
    if (!user) {
      setLoading(false);
      return;
    }

    try {
      // Fetch current MFA status from database
      const { data, error } = await supabase
        .from("users")
        .select("mfa_enabled")
        .eq("id", user.id)
        .single();

      if (error) {
        throw error;
      }

      const mfaEnabled = data?.mfa_enabled || false;

      // Check if user's role requires MFA
      const requiresMFA = MFA_REQUIRED_ROLES.includes(user.role);

      if (requiresMFA) {
        // Admin/Analyst: If mfa_enabled is false, force setup
        setMfaRequired(!mfaEnabled);
        setShowViewerDialog(false);
      } else if (user.role === "viewer") {
        // Viewer: If mfa_enabled is false, show dialog (not forced)
        setMfaRequired(false);
        setShowViewerDialog(!mfaEnabled);
      } else {
        setMfaRequired(false);
        setShowViewerDialog(false);
      }
    } catch (error) {
      console.warn("Unable to check MFA status:", error);
      setCheckError(true);
    } finally {
      setLoading(false);
    }
  };

  const handleMFAComplete = async () => {
    if (!user) return;

    try {
      // Refresh user data to get updated MFA status
      await refreshUser();

      // Refresh MFA status
      await checkMFAStatus();
      setSetupMFA(false);
    } catch (error) {
      console.error("Error completing MFA setup:", error);
    }
  };

  const handleSetupNow = () => {
    setShowViewerDialog(false);
    setSetupMFA(true);
  };

  const handleRemindLater = () => {
    setShowViewerDialog(false);
  };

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

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gray-50">
        <div className="text-center">
          <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600 mx-auto mb-4"></div>
          <p className="text-gray-600">Checking security settings...</p>
        </div>
      </div>
    );
  }

  if (checkError) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gray-50">
        <div className="text-center space-y-4" role="alert">
          <p>Unable to check security settings. Please try again or return to sign in.</p>
          <div className="flex justify-center gap-2">
            <Button onClick={() => void checkMFAStatus()}>Retry</Button>
            <Button variant="outline" onClick={() => void signOut()}>Return to sign in</Button>
          </div>
        </div>
      </div>
    );
  }

  // Show MFA setup if required but not enabled (Admin/Analyst only) or viewer chose to set up
  if (mfaRequired || setupMFA) {
    return <MFASetup onComplete={handleMFAComplete} />;
  }

  // Show dialog for viewers with MFA disabled
  return (
    <>
      <AlertDialog open={showViewerDialog} onOpenChange={setShowViewerDialog}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <div className="flex items-center gap-2 mb-2">
              <Shield className="h-5 w-5 text-blue-600" />
              <AlertDialogTitle>Enable Multi-Factor Authentication</AlertDialogTitle>
            </div>
            <AlertDialogDescription>
              We recommend enabling MFA to add an extra layer of security to your account. 
              This helps protect your data and ensures only you can access your account.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel onClick={handleRemindLater}>
              Remind me later
            </AlertDialogCancel>
            <AlertDialogAction onClick={handleSetupNow}>
              Set up now
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {children}
    </>
  );
}