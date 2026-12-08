import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(),
  getSession: vi.fn(),
  signOut: vi.fn(),
  setSession: vi.fn(),
  notificationFetch: vi.fn(),
  rpc: vi.fn(),
  from: vi.fn(),
  toast: vi.fn(),
  demoEnabled: true,
}));

vi.mock('@/lib/demoAccounts', () => ({
  DEMO_ACCOUNT_EMAILS: new Set(['admin@komra.security', 'analyst@komra.security', 'viewer@komra.security']),
  get DEMO_DATA_ACCESS_AVAILABLE() { return mocks.demoEnabled; },
}));
vi.mock('@/lib/supabase', () => ({
  supabase: { auth: { getUser: mocks.getUser, getSession: mocks.getSession, signOut: mocks.signOut, setSession: mocks.setSession }, rpc: mocks.rpc, from: mocks.from },
}));
vi.mock('@/lib/auditLogger', () => ({ auditLogger: { log: vi.fn() } }));
vi.mock('@/components/ui/use-toast', () => ({ toast: mocks.toast }));
vi.mock('@/lib/authenticatedFetch', () => ({
  authenticatedFetch: mocks.notificationFetch,
  isAuthenticationRequiredError: (error: unknown) =>
    error instanceof Error && error.name === 'AuthSessionMissingError',
}));

import { AuthProvider, useAuth } from '@/contexts/AuthContext';

function RestoredUser() {
  const { user, loading } = useAuth();
  return <p>{loading ? 'Loading' : user?.email || 'Signed out'}</p>;
}

function renderWithStoredUsers() {
  return render(<AuthProvider><RestoredUser /></AuthProvider>);
}

function DemoLogin() {
  const { signIn, loading } = useAuth();
  const [message, setMessage] = useState('');
  if (loading) return <p>Loading</p>;
  return (
    <>
      <button onClick={() => void signIn('admin@komra.security', 'password123')
        .catch((error: Error) => setMessage(error.message))}>Demo sign in</button>
      <p>{message}</p>
    </>
  );
}

function SignOutProbe() {
  const { user, loading, signOut } = useAuth();
  return loading ? <p>Loading</p> : (
    <><p>{user?.email || 'Signed out'}</p><button onClick={() => void signOut()}>Sign out</button></>
  );
}

function SwitchAccountProbe() {
  const { user, loading, signIn } = useAuth();
  const [message, setMessage] = useState('');
  return loading ? <p>Loading</p> : (
    <>
      <p>{user?.email || 'Signed out'}</p>
      <button onClick={() => void signIn('other@example.test', 'password').catch((error: Error) => setMessage(error.message))}>Switch account</button>
      <p>{message}</p>
    </>
  );
}

describe('AuthProvider cached user restoration', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.demoEnabled = true;
    localStorage.clear();
    sessionStorage.clear();
    mocks.getUser.mockResolvedValue({ data: { user: { id: 'auth-user' } }, error: null });
    mocks.rpc.mockResolvedValue({
      data: { id: 'regular-user', email: 'analyst@example.com', role: 'analyst' }, error: null,
    });
    mocks.from.mockReturnValue({
      select: () => ({ eq: () => ({ single: async () => ({
        data: { id: 'regular-user', email: 'analyst@example.com', role: 'analyst' },
        error: null,
      }) }) }),
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('restores a regular user only after verifying the session and profile', async () => {
    localStorage.setItem('user', JSON.stringify({
      id: 'regular-user', email: 'stale@example.com', role: 'admin', session_id: '', authMethod: 'supabase',
    }));
    renderWithStoredUsers();
    expect(await screen.findByText('analyst@example.com')).toBeInTheDocument();
    expect(mocks.getUser).toHaveBeenCalled();
    expect(mocks.rpc).toHaveBeenCalledWith('current_login_profile');
  });

  it('returns to sign-in for an expired regular session', async () => {
    localStorage.setItem('user', JSON.stringify({ id: 'regular-user', authMethod: 'supabase' }));
    mocks.getUser.mockResolvedValue({ data: { user: null }, error: { name: 'AuthSessionMissingError' } });
    renderWithStoredUsers();
    expect(await screen.findByText('Signed out')).toBeInTheDocument();
    expect(localStorage.getItem('user')).toBeNull();
  });

  it('restores the demo identity returned by the server, not the cached identity', async () => {
    localStorage.setItem('demo_user', JSON.stringify({
      id: 'stale-user', email: 'stale@example.com', role: 'admin', session_id: '', authMethod: 'demo',
    }));
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true, status: 200,
      json: async () => ({ user: { id: 'demo-user', email: 'admin@komra.security', role: 'admin' } }),
    });
    vi.stubGlobal('fetch', fetchMock);
    renderWithStoredUsers();
    expect(await screen.findByText('admin@komra.security')).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith('/api/auth/demo-session', expect.objectContaining({ method: 'GET' }));
  });

  it('returns to sign-in when a cached demo session has expired', async () => {
    localStorage.setItem('demo_user', JSON.stringify({ id: 'demo-user', authMethod: 'demo' }));
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 401 }));
    renderWithStoredUsers();
    expect(await screen.findByText('Signed out')).toBeInTheDocument();
    expect(localStorage.getItem('demo_user')).toBeNull();
  });

  it('reports session verification failures rather than showing a cached dashboard', async () => {
    localStorage.setItem('demo_user', JSON.stringify({ id: 'demo-user', authMethod: 'demo' }));
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));
    const consoleWarning = vi.spyOn(console, 'warn').mockImplementation(() => {});
    renderWithStoredUsers();
    expect(await screen.findByText('Signed out')).toBeInTheDocument();
    expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ title: 'Unable to restore your session' }));
    consoleWarning.mockRestore();
  });

  it('explains why new demo sign-in is unavailable without creating a session', async () => {
    mocks.demoEnabled = false;
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    render(<AuthProvider><DemoLogin /></AuthProvider>);
    fireEvent.click(await screen.findByRole('button', { name: 'Demo sign in' }));
    expect(await screen.findByText('Demo access is temporarily unavailable until organization isolation is verified.')).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(['getSession', 'signOut'])('revokes a new demo session when %s fails', async (failure) => {
    const fetchMock = vi.fn().mockImplementation(async (_url, init) =>
      init.method === 'POST'
        ? { ok: true, json: async () => ({ user: { id: 'demo', email: 'admin@komra.security', role: 'admin' } }) }
        : { ok: true },
    );
    vi.stubGlobal('fetch', fetchMock);
    mocks.getSession.mockResolvedValue({
      data: { session: failure === 'signOut' ? { access_token: 'token' } : null },
      error: failure === 'getSession' ? new Error('Session check failed') : null,
    });
    mocks.signOut.mockResolvedValue({ error: new Error('Local sign out failed') });
    render(<AuthProvider><DemoLogin /></AuthProvider>);
    fireEvent.click(await screen.findByRole('button', { name: 'Demo sign in' }));
    expect(await screen.findByText(failure === 'getSession' ? 'Session check failed' : 'Local sign out failed')).toBeInTheDocument();
    expect(fetchMock).toHaveBeenLastCalledWith('/api/auth/demo-session', { method: 'DELETE' });
  });

  it('deactivates the current browser subscription before signing out', async () => {
    localStorage.setItem('user', JSON.stringify({ id: 'regular-user', authMethod: 'supabase' }));
    const subscription = { endpoint: 'https://push.example.test/device' };
    vi.stubGlobal('navigator', { serviceWorker: {
      getRegistration: vi.fn().mockResolvedValue({ pushManager: { getSubscription: vi.fn().mockResolvedValue(subscription) } }),
    } });
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);
    mocks.notificationFetch.mockResolvedValue({ ok: true, json: async () => ({ success: true }) });
    mocks.signOut.mockResolvedValue({ error: null });
    render(<AuthProvider><SignOutProbe /></AuthProvider>);
    await screen.findByText('analyst@example.com');
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    await screen.findByText('Signed out');
    expect(mocks.notificationFetch).toHaveBeenCalledWith('/api/notifications', expect.objectContaining({
      method: 'POST', body: JSON.stringify({ action: 'unsubscribe', subscription }),
    }));
    expect(mocks.notificationFetch.mock.invocationCallOrder[0]).toBeLessThan(mocks.signOut.mock.invocationCallOrder[0]);
  });

  it('keeps the session when push deactivation fails', async () => {
    localStorage.setItem('user', JSON.stringify({ id: 'regular-user', authMethod: 'supabase' }));
    vi.stubGlobal('navigator', { serviceWorker: {
      getRegistration: vi.fn().mockResolvedValue({ pushManager: { getSubscription: vi.fn().mockResolvedValue({ endpoint: 'endpoint' }) } }),
    } });
    mocks.notificationFetch.mockResolvedValue({ ok: false, status: 500 });
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    render(<AuthProvider><SignOutProbe /></AuthProvider>);
    await screen.findByText('analyst@example.com');
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    await screen.findByText('analyst@example.com');
    await vi.waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ title: 'Sign out incomplete' })));
    expect(mocks.signOut).not.toHaveBeenCalled();
    consoleError.mockRestore();
  });

  it('signs out locally and retains notification cleanup after a 401', async () => {
    localStorage.setItem('user', JSON.stringify({ id: 'regular-user', authMethod: 'supabase' }));
    const subscription = { endpoint: 'https://push.example.test/device', unsubscribe: vi.fn().mockResolvedValue(true) };
    vi.stubGlobal('navigator', { serviceWorker: {
      getRegistration: vi.fn().mockResolvedValue({ pushManager: { getSubscription: vi.fn().mockResolvedValue(subscription) } }),
    } });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true }));
    mocks.notificationFetch.mockResolvedValue({ ok: false, status: 401 });
    mocks.signOut.mockResolvedValue({ error: null });
    render(<AuthProvider><SignOutProbe /></AuthProvider>);
    await screen.findByText('analyst@example.com');
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    await screen.findByText('Signed out');
    expect(subscription.unsubscribe).toHaveBeenCalledOnce();
    expect(JSON.parse(localStorage.getItem('komra:pending-push-cleanup')!)).toEqual([
      { owner: 'supabase:regular-user', endpoint: subscription.endpoint },
    ]);
  });

  it.each(['malformed', 'full'])('disconnects browser notifications even when cleanup storage is %s', async (failure) => {
    localStorage.setItem('user', JSON.stringify({ id: 'regular-user', authMethod: 'supabase' }));
    const subscription = { endpoint: 'https://push.example.test/device', unsubscribe: vi.fn().mockResolvedValue(true) };
    vi.stubGlobal('navigator', { serviceWorker: {
      getRegistration: vi.fn().mockResolvedValue({ pushManager: { getSubscription: vi.fn().mockResolvedValue(subscription) } }),
    } });
    mocks.notificationFetch.mockResolvedValue({ ok: false, status: 401 });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    render(<AuthProvider><SignOutProbe /></AuthProvider>);
    await screen.findByText('analyst@example.com');
    if (failure === 'malformed') localStorage.setItem('komra:pending-push-cleanup', '{');
    else {
      const setItem = Storage.prototype.setItem;
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, value) {
        if (key === 'komra:pending-push-cleanup') throw new Error('Storage full');
        return setItem.call(this, key, value);
      });
    }
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    await vi.waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ title: 'Sign out incomplete' })));
    expect(subscription.unsubscribe).toHaveBeenCalledOnce();
    expect(mocks.signOut).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });

  it('disconnects the shared browser endpoint only after the new account authenticates', async () => {
    localStorage.setItem('user', JSON.stringify({ id: 'regular-user', authMethod: 'supabase' }));
    const unsubscribe = vi.fn().mockResolvedValue(true);
    vi.stubGlobal('navigator', { serviceWorker: {
      getRegistration: vi.fn().mockResolvedValue({ pushManager: { getSubscription: vi.fn().mockResolvedValue({ unsubscribe }) } }),
    } });
    const fetchMock = vi.fn().mockImplementation(async (_url, init) => init.method === 'POST'
      ? { ok: true, json: async () => ({ access_token: 'access', refresh_token: 'refresh' }) }
      : { ok: true });
    vi.stubGlobal('fetch', fetchMock);
    mocks.setSession.mockResolvedValue({ data: { user: { id: 'new-auth' } }, error: null });
    render(<AuthProvider><SwitchAccountProbe /></AuthProvider>);
    await screen.findByText('analyst@example.com');
    fireEvent.click(screen.getByRole('button', { name: 'Switch account' }));
    await vi.waitFor(() => expect(mocks.setSession).toHaveBeenCalled());
    expect(unsubscribe).toHaveBeenCalledOnce();
    expect(fetchMock.mock.invocationCallOrder[0]).toBeLessThan(unsubscribe.mock.invocationCallOrder[0]);
    expect(unsubscribe.mock.invocationCallOrder[0]).toBeLessThan(mocks.setSession.mock.invocationCallOrder[0]);
  });

  it('leaves browser notifications intact when the new credentials fail', async () => {
    localStorage.setItem('user', JSON.stringify({ id: 'regular-user', authMethod: 'supabase' }));
    const unsubscribe = vi.fn();
    vi.stubGlobal('navigator', { serviceWorker: {
      getRegistration: vi.fn().mockResolvedValue({ pushManager: { getSubscription: vi.fn().mockResolvedValue({ unsubscribe }) } }),
    } });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, json: async () => ({ error: 'Invalid login credentials.' }) }));
    render(<AuthProvider><SwitchAccountProbe /></AuthProvider>);
    await screen.findByText('analyst@example.com');
    fireEvent.click(screen.getByRole('button', { name: 'Switch account' }));
    await screen.findByText('Invalid login credentials.');
    expect(unsubscribe).not.toHaveBeenCalled();
    expect(mocks.setSession).not.toHaveBeenCalled();
  });
});
