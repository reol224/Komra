REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER
  ON public.permissions, public.role_permissions FROM PUBLIC, anon, authenticated;

ALTER TABLE public.admin_setup ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mfa_secrets ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.admin_setup, public.mfa_secrets FROM PUBLIC, anon, authenticated;

DO $$
DECLARE
  table_name text;
  columns_list text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY['permissions', 'role_permissions', 'admin_setup', 'mfa_secrets']
  LOOP
    SELECT string_agg(quote_ident(attname), ', ' ORDER BY attnum)
    INTO columns_list
    FROM pg_attribute
    WHERE attrelid = format('public.%I', table_name)::regclass
      AND attnum > 0
      AND NOT attisdropped;

    EXECUTE format(
      'REVOKE INSERT (%1$s), UPDATE (%1$s), REFERENCES (%1$s) ON public.%2$I FROM PUBLIC, anon, authenticated',
      columns_list, table_name
    );
    IF table_name IN ('admin_setup', 'mfa_secrets') THEN
      EXECUTE format(
        'REVOKE SELECT (%1$s) ON public.%2$I FROM PUBLIC, anon, authenticated',
        columns_list, table_name
      );
    END IF;
  END LOOP;
END;
$$;
