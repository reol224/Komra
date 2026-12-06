import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  single: vi.fn(),
  signOut: vi.fn(),
  user: { id: 'user-1', role: 'admin', authMethod: 'supabase' },
}));
vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({
    user: mocks.user,
    refreshUser: vi.fn(),
    signOut: mocks.signOut,
  }),
}));
vi.mock('@/lib/supabase', () => ({
  supabase: {
    from: () => ({ select: () => ({ eq: () => ({ single: mocks.single }) }) }),
  },
}));
vi.mock('@/components/auth/MFASetup', () => ({ MFASetup: () => <p>MFA setup</p> }));

import { MFAEnforcementGuard } from '@/components/auth/MFAEnforcementGuard';

describe('MFAEnforcementGuard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.user.authMethod = 'supabase';
    mocks.user.role = 'admin';
  });

  it('does not request MFA for an isolated demo session', () => {
    mocks.user.authMethod = 'demo';
    render(<MFAEnforcementGuard><p>Dashboard</p></MFAEnforcementGuard>);
    expect(screen.getByText('Dashboard')).toBeInTheDocument();
    expect(screen.queryByText('MFA setup')).not.toBeInTheDocument();
    expect(mocks.single).not.toHaveBeenCalled();
  });

  it('blocks the dashboard and offers sign-in when the security check fails', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    mocks.single.mockResolvedValue({ data: null, error: { message: 'Session unavailable' } });
    render(<MFAEnforcementGuard><p>Dashboard</p></MFAEnforcementGuard>);
    expect(await screen.findByRole('alert')).toHaveTextContent('Unable to check security settings');
    expect(screen.queryByText('Dashboard')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Return to sign in' }));
    expect(mocks.signOut).toHaveBeenCalled();
    vi.restoreAllMocks();
  });

  it('retries the security check without bypassing the result', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    mocks.single.mockResolvedValueOnce({ data: null, error: { message: 'Unavailable' } })
      .mockResolvedValueOnce({ data: { mfa_enabled: true }, error: null });
    render(<MFAEnforcementGuard><p>Dashboard</p></MFAEnforcementGuard>);
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Dashboard')).toBeInTheDocument();
    vi.restoreAllMocks();
  });

  it('blocks required roles and offers sign-out when enrollment is unavailable', async () => {
    mocks.single.mockResolvedValue({ data: { mfa_enabled: false }, error: null });
    render(<MFAEnforcementGuard><p>Dashboard</p></MFAEnforcementGuard>);
    expect(await screen.findByRole('alert')).toHaveTextContent('enrollment is temporarily unavailable');
    expect(screen.queryByText('Dashboard')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Return to sign in' }));
    expect(mocks.signOut).toHaveBeenCalled();
  });

  it('lets a viewer return to the dashboard from the unavailable enrollment notice', async () => {
    mocks.user.role = 'viewer';
    mocks.single.mockResolvedValue({ data: { mfa_enabled: false }, error: null });
    render(<MFAEnforcementGuard><p>Dashboard</p></MFAEnforcementGuard>);
    fireEvent.click(await screen.findByRole('button', { name: 'Set up now' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('enrollment is temporarily unavailable');
    fireEvent.click(screen.getByRole('button', { name: 'Return to dashboard' }));
    expect(screen.getByText('Dashboard')).toBeInTheDocument();
  });
});
