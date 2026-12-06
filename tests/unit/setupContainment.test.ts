import { describe, expect, it } from 'vitest';
import { POST } from '@/app/api/setup/admin/route';

describe('admin setup containment', () => {
  it('rejects account creation until setup is secured', async () => {
    const response = await POST();

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      error: 'Admin setup is temporarily unavailable while it is being secured.',
    });
  });

  it('rejects unauthenticated setup initiation and status lookup', async () => {
    const setup = await import('@/app/api/setup/route');

    expect((await setup.POST()).status).toBe(503);
    expect((await setup.GET()).status).toBe(503);
  });
});
