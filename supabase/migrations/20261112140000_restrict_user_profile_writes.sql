REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON TABLE public.users
  FROM PUBLIC, anon, authenticated;

DO $$
DECLARE
  columns_list text;
BEGIN
  SELECT string_agg(quote_ident(attname), ', ' ORDER BY attnum)
  INTO columns_list
  FROM pg_attribute
  WHERE attrelid = 'public.users'::regclass
    AND attnum > 0
    AND NOT attisdropped;

  EXECUTE format(
    'REVOKE INSERT (%1$s), UPDATE (%1$s), REFERENCES (%1$s) ON public.users FROM PUBLIC, anon, authenticated',
    columns_list
  );
END;
$$;
