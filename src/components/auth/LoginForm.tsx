"use client";

import React, { useState } from "react";
import { useAuth } from "@/contexts/AuthContext";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Loader2, Shield, ExternalLink, ArrowLeft } from "lucide-react";
import Link from "next/link";

function LoginForm() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const { signIn } = useAuth();

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError("");

    try {
      await signIn(email, password);
      console.log("Login successful");
    } catch (err: any) {
      setError(err.message || "Failed to sign in");
    } finally {
      setLoading(false);
    }
  };

  // Quick login buttons for demo
  const handleDemoLogin = async (demoEmail: string, demoPassword: string = "password123") => {
    setEmail(demoEmail);
    setPassword(demoPassword);
    setLoading(true);
    setError("");

    try {
      await signIn(demoEmail, demoPassword);
    } catch (err: any) {
      setError(err.message || "Failed to sign in");
    } finally {
      setLoading(false);
    }
  };

  const handleOktaLogin = () => {
    setError(
      "Okta integration would redirect to your organization's Okta login page",
    );
  };

  return (
    <div className="min-h-screen bg-slate-50 lg:grid lg:grid-cols-2">
      <aside className="relative hidden min-h-screen flex-col justify-between overflow-hidden bg-gradient-to-br from-slate-950 via-slate-900 to-slate-800 px-10 py-10 text-white lg:flex xl:px-16">
        <div className="absolute -right-32 -top-32 h-96 w-96 rounded-full border border-white/5" />
        <div className="absolute -right-16 -top-16 h-64 w-64 rounded-full border border-white/5" />
        <div className="relative flex items-center gap-3">
          <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-orange-500 shadow-lg shadow-orange-950/30">
            <Shield className="h-6 w-6" />
          </div>
          <span className="text-xl font-semibold tracking-tight">Komra</span>
        </div>

        <div className="relative my-16 max-w-xl">
          <p className="mb-5 text-sm font-semibold uppercase tracking-[0.2em] text-orange-400">
            Security operations
          </p>
          <h1 className="text-4xl font-semibold leading-tight tracking-tight xl:text-5xl">
            Your infrastructure.
            <br />
            Clearer security.
          </h1>
          <p className="mt-6 max-w-lg text-lg leading-8 text-slate-300">
            Monitor vulnerabilities, investigate threats, and keep your team
            focused on what matters.
          </p>
          <div className="mt-10 grid gap-4 sm:grid-cols-3 lg:grid-cols-1 xl:grid-cols-3">
            {[
              "Vulnerability visibility",
              "Threat investigation",
              "Audit-ready reporting",
            ].map((item) => (
              <div
                key={item}
                className="rounded-lg border border-white/10 bg-white/5 px-4 py-3 text-sm text-slate-200 backdrop-blur-sm"
              >
                {item}
              </div>
            ))}
          </div>
        </div>

        <p className="relative border-t border-white/10 pt-5 text-sm text-slate-400">
          Protected with role-based access and multi-factor authentication.
        </p>
      </aside>

      <main className="flex min-h-screen items-center justify-center px-4 py-8 sm:px-8">
        <div className="w-full max-w-md">
          <div className="mb-6 flex items-center gap-3 lg:hidden">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-orange-500 text-white">
              <Shield className="h-5 w-5" />
            </div>
            <span className="text-lg font-semibold tracking-tight text-slate-900">
              Komra
            </span>
          </div>
          <Card className="border-slate-200 bg-white shadow-xl shadow-slate-900/5">
            <CardHeader className="space-y-3 pb-5">
              <Button
                asChild
                variant="ghost"
                size="sm"
                className="w-fit -ml-3 text-slate-500 hover:bg-slate-100 hover:text-slate-900"
              >
                <Link href="/homepage">
                  <ArrowLeft className="mr-2 h-4 w-4" />
                  Back to homepage
                </Link>
              </Button>
              <div>
                <CardTitle className="text-2xl font-semibold tracking-tight text-slate-950">
                  Welcome back
                </CardTitle>
                <CardDescription className="mt-2 text-slate-500">
                  Sign in to access your vulnerability dashboard.
                </CardDescription>
              </div>
            </CardHeader>
            <CardContent>
              <div className="mb-6 space-y-4">
                <Button
                  onClick={handleOktaLogin}
                  variant="outline"
                  className="w-full border-slate-300 bg-white text-slate-700 hover:bg-slate-50 hover:text-slate-950"
                  disabled={loading}
                >
                  <ExternalLink className="mr-2 h-4 w-4" />
                  Sign in with Okta SSO
                </Button>

                <div className="relative">
                  <div className="absolute inset-0 flex items-center">
                    <span className="w-full border-t border-slate-200" />
                  </div>
                  <div className="relative flex justify-center text-xs uppercase">
                    <span className="bg-white px-2 text-slate-400">
                      Or continue with email
                    </span>
                  </div>
                </div>
              </div>

              <form onSubmit={handleSubmit} className="space-y-4">
                {error && (
                  <Alert variant="destructive">
                    <AlertDescription>{error}</AlertDescription>
                  </Alert>
                )}

                <div className="space-y-2">
                  <Label htmlFor="email" className="text-slate-700">
                    Email
                  </Label>
                  <Input
                    id="email"
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="Enter your email"
                    required
                    disabled={loading}
                    className="border-slate-300 bg-white text-slate-900 placeholder:text-slate-400 focus-visible:ring-orange-500"
                  />
                </div>

                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <Label htmlFor="password" className="text-slate-700">
                      Password
                    </Label>
                    <Link href="/forgot-password">
                      <Button
                        variant="link"
                        className="h-auto p-0 text-xs text-slate-500 hover:text-orange-700"
                        type="button"
                      >
                        Forgot password?
                      </Button>
                    </Link>
                  </div>
                  <Input
                    id="password"
                    type="password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Enter your password"
                    disabled={loading}
                    className="border-slate-300 bg-white text-slate-900 placeholder:text-slate-400 focus-visible:ring-orange-500"
                  />
                </div>

                <Button
                  type="submit"
                  className="w-full bg-orange-500 text-white hover:bg-orange-600"
                  disabled={loading}
                >
                  {loading && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                  Sign In
                </Button>
              </form>

              <div className="mt-6 rounded-lg border border-orange-100 bg-orange-50 p-3">
                <div className="flex items-start gap-2">
                  <Shield className="mt-0.5 h-4 w-4 text-orange-600" />
                  <div className="text-xs text-slate-600">
                    <p className="font-medium text-slate-900">
                      Enhanced security
                    </p>
                    <p>• MFA is required for administrators and analysts</p>
                    <p>• MFA is recommended for viewers</p>
                    <p>• Session timeouts help protect accounts</p>
                  </div>
                </div>
              </div>

              <div className="mt-5 border-t border-slate-100 pt-4 text-center">
                <p className="mb-3 text-sm font-medium text-slate-700">
                  Demo accounts
                </p>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                  <Button
                    onClick={() => handleDemoLogin("admin@komra.security")}
                    variant="outline"
                    size="sm"
                    className="w-full border-slate-200 bg-white px-2 text-xs text-slate-700 hover:bg-slate-50 hover:text-slate-950"
                    disabled={loading}
                  >
                    Login as Admin
                  </Button>
                  <Button
                    onClick={() => handleDemoLogin("analyst@komra.security")}
                    variant="outline"
                    size="sm"
                    className="w-full border-slate-200 bg-white px-2 text-xs text-slate-700 hover:bg-slate-50 hover:text-slate-950"
                    disabled={loading}
                  >
                    Login as Analyst
                  </Button>
                  <Button
                    onClick={() => handleDemoLogin("viewer@komra.security")}
                    variant="outline"
                    size="sm"
                    className="w-full border-slate-200 bg-white px-2 text-xs text-slate-700 hover:bg-slate-50 hover:text-slate-950"
                    disabled={loading}
                  >
                    Login as Viewer
                  </Button>
                </div>
              </div>
            </CardContent>
          </Card>
        </div>
      </main>
    </div>
  );
}

export default LoginForm;