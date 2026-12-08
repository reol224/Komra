import Link from 'next/link';

export default function SetupPage() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-900 p-6">
      <div className="max-w-md rounded-lg border border-orange-500/30 bg-slate-800 p-6 text-center">
        <h1 className="text-xl font-semibold text-white">Setup temporarily unavailable</h1>
        <p className="mt-3 text-slate-300">
          New account setup is unavailable while we secure the setup process. Existing accounts can still sign in.
        </p>
        <Link href="/dashboard" className="mt-4 inline-block text-orange-400 hover:text-orange-300">
          Go to sign in
        </Link>
      </div>
    </div>
  );
}
