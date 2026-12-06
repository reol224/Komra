import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const { constructEvent } = vi.hoisted(() => ({ constructEvent: vi.fn() }));

vi.mock('stripe', () => ({
  default: class {
    webhooks = { constructEvent };
  },
}));

describe('checkout containment', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    vi.stubEnv('STRIPE_SECRET_KEY', 'test-key');
    vi.stubEnv('STRIPE_WEBHOOK_SECRET', 'test-secret');
  });

  afterEach(() => vi.unstubAllEnvs());

  it('does not create new checkout sessions while onboarding is unavailable', async () => {
    const { POST } = await import('@/app/api/stripe/create-checkout/route');
    const response = await POST();

    expect(response.status).toBe(503);
    expect((await response.json()).error).toMatch(/temporarily unavailable/i);
  });

  it('rejects verified checkout provisioning so Stripe can retry it later', async () => {
    constructEvent.mockReturnValue({ type: 'checkout.session.completed', data: { object: {} } });
    const { POST } = await import('@/app/api/stripe/webhook/route');
    const response = await POST(new NextRequest('http://localhost/api/stripe/webhook', {
      method: 'POST',
      headers: { 'stripe-signature': 'test-signature' },
      body: '{}',
    }));

    expect(constructEvent).toHaveBeenCalledOnce();
    expect(response.status).toBe(503);
  });

  it('also prevents provisioning through the alternate webhook endpoint', async () => {
    constructEvent.mockReturnValue({ type: 'checkout.session.completed', data: { object: {} } });
    const { POST } = await import('@/app/api/webhooks/stripe/route');
    const response = await POST(new NextRequest('http://localhost/api/webhooks/stripe', {
      method: 'POST',
      headers: { 'stripe-signature': 'test-signature' },
      body: '{}',
    }));

    expect(constructEvent).toHaveBeenCalledOnce();
    expect(response.status).toBe(503);
  });

  it('continues acknowledging unrelated verified events', async () => {
    constructEvent.mockReturnValue({ type: 'unrelated.event', data: { object: {} } });
    const { POST } = await import('@/app/api/stripe/webhook/route');
    const response = await POST(new NextRequest('http://localhost/api/stripe/webhook', {
      method: 'POST',
      headers: { 'stripe-signature': 'test-signature' },
      body: '{}',
    }));

    expect(response.status).toBe(200);
  });

  it('still rejects an invalid webhook signature', async () => {
    constructEvent.mockImplementation(() => { throw new Error('Invalid signature'); });
    const { POST } = await import('@/app/api/stripe/webhook/route');
    const response = await POST(new NextRequest('http://localhost/api/stripe/webhook', {
      method: 'POST',
      headers: { 'stripe-signature': 'invalid' },
      body: '{}',
    }));

    expect(response.status).toBe(400);
  });
});
