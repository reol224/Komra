CREATE TABLE IF NOT EXISTS public.endpoint_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  endpoint_id UUID NOT NULL REFERENCES public.endpoints(id) ON DELETE CASCADE,
  source TEXT NOT NULL CHECK (source IN (
    'windows-system',
    'windows-application',
    'linux-journal',
    'macos-unified'
  )),
  fingerprint TEXT NOT NULL CHECK (fingerprint ~ '^[0-9a-f]{64}$'),
  occurred_at TIMESTAMPTZ NOT NULL,
  expires_at TIMESTAMPTZ GENERATED ALWAYS AS (
    ((occurred_at AT TIME ZONE 'UTC') + INTERVAL '90 days') AT TIME ZONE 'UTC'
  ) STORED,
  severity TEXT NOT NULL CHECK (severity IN ('critical', 'high', 'medium', 'low')),
  message TEXT NOT NULL CHECK (length(message) <= 4000),
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (endpoint_id, fingerprint)
);

CREATE INDEX IF NOT EXISTS idx_endpoint_logs_endpoint_occurred
  ON public.endpoint_logs (endpoint_id, occurred_at DESC);
CREATE INDEX IF NOT EXISTS idx_endpoint_logs_expiry
  ON public.endpoint_logs (expires_at);

ALTER TABLE public.endpoint_logs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.endpoint_logs FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.endpoint_logs TO service_role;
