import React, { useRef } from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  setSession: vi.fn(),
  getUser: vi.fn(),
  from: vi.fn(),
  rpc: vi.fn(),
  createSession: vi.fn(),
  toast: vi.fn(),
}));

vi.mock('@/lib/supabase', () => ({
  supabase: {
    auth: { setSession: mocks.setSession, getUser: mocks.getUser },
    from: mocks.from,
    rpc: mocks.rpc,
  },
}));
vi.mock('@/lib/sessionManagementService', () => ({
  SessionManagementService: { createSession: mocks.createSession },
}));
vi.mock('@/lib/auditLogger', () => ({
  auditLogger: { log: vi.fn() },
}));
vi.mock('@/components/ui/use-toast', () => ({ toast: mocks.toast }));

import { AuthProvider, useAuth } from '@/contexts/AuthContext';

function LoginProbe() {
  const { user, loading, signIn, completeSignIn, getPendingSignIn } = useAuth();
  const captured = useRef<ReturnType<typeof getPendingSignIn>>(null);
  return (
    <>
      <p>{loading ? 'Loading' : user ? 'Signed in' : 'Signed out'}</p>
      <button onClick={() => void signIn('analyst@example.com', 'password')}>Sign in</button>
      <button onClick={() => void completeSignIn(getPendingSignIn())}>Complete MFA</button>
      <button onClick={() => { captured.current = getPendingSignIn(); }}>Capture login</button>
      <button onClick={() => void completeSignIn(captured.current)}>Complete captured login</button>
    </>
  );
}

describe('Supabase login timestamp', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    sessionStorage.clear();
    mocks.setSession.mockResolvedValue({ data: { user: { id: 'auth-user' } }, error: null });
    mocks.getUser.mockResolvedValue({ data: { user: { id: 'auth-user' } }, error: null });
    mocks.createSession.mockResolvedValue(null);
    vi.mocked(fetch).mockResolvedValue({
      ok: true,
      json: async () => ({ access_token: 'access-token', refresh_token: 'refresh-token' }),
    } as Response);
    mocks.rpc.mockImplementation(async (name: string) => {
      if (name === 'current_login_profile') return { data: { id: 'profile-1', email: 'analyst@example.com', role: 'analyst' }, error: null };
      return { data: null, error: null };
    });
    mocks.from.mockReturnValue({
      select: vi.fn().mockReturnValue({
        eq: vi.fn().mockReturnValue({
          single: vi.fn().mockResolvedValue({
            data: { id: 'profile-1', email: 'analyst@example.com', role: 'analyst' },
            error: null,
          }),
        }),
      }),
    });
  });

  it('records the login only after the MFA guard completes sign-in', async () => {
    let finishUpdate!: (value: { data: null; error: null }) => void;
    mocks.rpc.mockImplementation((name: string) => {
      if (name === 'record_organization_user_login') return new Promise((resolve) => { finishUpdate = resolve; });
      return Promise.resolve({ data: { id: 'profile-1', email: 'analyst@example.com', role: 'analyst' }, error: null });
    });
    render(<AuthProvider><LoginProbe /></AuthProvider>);
    await screen.findByText('Signed out');

    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    await screen.findByText('Signed in');
    expect(mocks.rpc).not.toHaveBeenCalledWith('record_organization_user_login');
    await userEvent.click(screen.getByRole('button', { name: 'Complete MFA' }));
    await waitFor(() => expect(mocks.rpc).toHaveBeenCalledWith('record_organization_user_login'));

    await act(async () => finishUpdate({ data: null, error: null }));
    expect(mocks.createSession).not.toHaveBeenCalled();
  });

  it('warns when a login timestamp cannot be recorded', async () => {
    mocks.rpc.mockImplementation(async (name: string) =>
      name === 'record_organization_user_login'
        ? { data: null, error: { message: 'update failed' } }
        : { data: { id: 'profile-1', email: 'analyst@example.com', role: 'analyst' }, error: null });
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    render(<AuthProvider><LoginProbe /></AuthProvider>);
    await screen.findByText('Signed out');

    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByText('Signed in')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Complete MFA' }));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({
      title: 'Login timestamp not recorded',
    })));
    consoleError.mockRestore();
  });

  it('records a pending login after the page is reloaded during MFA', async () => {
    const first = render(<AuthProvider><LoginProbe /></AuthProvider>);
    await screen.findByText('Signed out');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    await screen.findByText('Signed in');
    first.unmount();

    render(<AuthProvider><LoginProbe /></AuthProvider>);
    await screen.findByText('Signed in');
    expect(mocks.rpc).not.toHaveBeenCalledWith('record_organization_user_login');
    await userEvent.click(screen.getByRole('button', { name: 'Complete MFA' }));
    await waitFor(() => expect(mocks.rpc).toHaveBeenCalledWith('record_organization_user_login'));
    expect(sessionStorage.getItem('pending_login_user')).toBeNull();
  });

  it('does not complete a replacement login with an earlier MFA check', async () => {
    render(<AuthProvider><LoginProbe /></AuthProvider>);
    await screen.findByText('Signed out');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    await screen.findByText('Signed in');
    await userEvent.click(screen.getByRole('button', { name: 'Capture login' }));
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    await waitFor(() => expect(mocks.setSession).toHaveBeenCalledTimes(2));
    await userEvent.click(screen.getByRole('button', { name: 'Complete captured login' }));
    expect(mocks.rpc).not.toHaveBeenCalledWith('record_organization_user_login');
    expect(sessionStorage.getItem('pending_login_user')).toBe('profile-1');
    await userEvent.click(screen.getByRole('button', { name: 'Complete MFA' }));
    await waitFor(() => expect(mocks.rpc).toHaveBeenCalledWith('record_organization_user_login'));
  });
});
