CREATE TABLE IF NOT EXISTS public.endpoint_log_source_settings (
  endpoint_id UUID NOT NULL REFERENCES public.endpoints(id) ON DELETE CASCADE,
  source TEXT NOT NULL CHECK (source IN (
    'windows-system', 'windows-application', 'linux-journal', 'macos-unified'
  )),
  enabled BOOLEAN NOT NULL DEFAULT FALSE,
  PRIMARY KEY (endpoint_id, source)
);

ALTER TABLE public.endpoint_log_source_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.endpoint_log_source_settings FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.endpoint_log_source_settings TO service_role;

CREATE OR REPLACE FUNCTION public.set_endpoint_log_source(
  p_endpoint_id UUID, p_source TEXT, p_enabled BOOLEAN
) RETURNS VOID LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  PERFORM 1 FROM public.endpoints WHERE id = p_endpoint_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Endpoint not found';
  END IF;
  INSERT INTO public.endpoint_log_source_settings (endpoint_id, source, enabled)
  VALUES (p_endpoint_id, p_source, p_enabled)
  ON CONFLICT (endpoint_id, source) DO UPDATE SET enabled = EXCLUDED.enabled;
END;
$$;

CREATE OR REPLACE FUNCTION public.store_enabled_endpoint_logs(
  p_endpoint_id UUID, p_events JSONB
) RETURNS INTEGER LANGUAGE plpgsql SET search_path = public AS $$
DECLARE
  stored INTEGER;
BEGIN
  PERFORM 1 FROM public.endpoints WHERE id = p_endpoint_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Endpoint not found';
  END IF;
  INSERT INTO public.endpoint_logs
    (endpoint_id, source, fingerprint, occurred_at, severity, message, metadata)
  SELECT p_endpoint_id, event.source, event.fingerprint, event.occurred_at,
         event.severity, event.message, event.metadata
  FROM jsonb_to_recordset(p_events) AS event(
    source TEXT, fingerprint TEXT, occurred_at TIMESTAMPTZ,
    severity TEXT, message TEXT, metadata JSONB
  )
  JOIN public.endpoint_log_source_settings AS setting
    ON setting.endpoint_id = p_endpoint_id
    AND setting.source = event.source
    AND setting.enabled
  ON CONFLICT (endpoint_id, fingerprint) DO NOTHING;
  GET DIAGNOSTICS stored = ROW_COUNT;
  RETURN stored;
END;
$$;

REVOKE ALL ON FUNCTION public.set_endpoint_log_source(UUID, TEXT, BOOLEAN) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.store_enabled_endpoint_logs(UUID, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_endpoint_log_source(UUID, TEXT, BOOLEAN) TO service_role;
GRANT EXECUTE ON FUNCTION public.store_enabled_endpoint_logs(UUID, JSONB) TO service_role;
