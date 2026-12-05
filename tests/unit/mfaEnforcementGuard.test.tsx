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
  });

  it('does not request demo MFA and blocks the dashboard pending isolation', () => {
    mocks.user.authMethod = 'demo';
    render(<MFAEnforcementGuard><p>Dashboard</p></MFAEnforcementGuard>);
    expect(screen.getByRole('alert')).toHaveTextContent('organization isolation is verified');
    expect(screen.queryByText('Dashboard')).not.toBeInTheDocument();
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
});
