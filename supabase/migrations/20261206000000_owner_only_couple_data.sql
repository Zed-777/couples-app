-- Owner-only access for public.couple_data (replaces the "allow all" policy).
--
-- Run ONCE in the Supabase SQL Editor, AFTER:
--   1. the owner account exists under Authentication -> Users, and
--   2. Authentication -> Sign In / Providers -> "Allow new users to sign up" is OFF.
-- Before running, replace the placeholder UUID below with the owner's User UID
-- (Authentication -> Users -> click the owner -> copy "User UID").
--
-- What it does, in one transaction (any failed check rolls everything back):
--   * adds owner_id uuid (default auth.uid()) and assigns every existing row to the owner;
--   * changes the primary key from (id) to (owner_id, id), so the app's fixed ids
--     ('profile', ...) stay unique per account instead of across the whole table;
--   * drops every existing policy (including "allow all"), enables RLS, revokes all
--     access from anon/PUBLIC and allows only the signed-in owner to read and write
--     their own rows.
-- After it runs, the old no-login app version stops working (anon has no access).
-- Do not rerun: it stops with an error if owner_id already exists.
BEGIN;

DO $owner_only_migration$
DECLARE
  -- >>> REPLACE WITH THE OWNER'S USER UID <<<
  owner_user_id constant uuid := '00000000-0000-0000-0000-000000000000';
  pk_name text;
  pk_columns text[];
  existing_policy record;
  rows_before bigint;
  rows_after bigint;
BEGIN
  IF owner_user_id = '00000000000000000000000000000000'::uuid THEN
    RAISE EXCEPTION 'Replace the placeholder owner UUID at the top of this migration before running it.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM auth.users WHERE id = owner_user_id) THEN
    RAISE EXCEPTION 'Owner UUID % does not exist in Supabase Auth (Authentication -> Users).', owner_user_id;
  END IF;

  IF to_regclass('public.couple_data') IS NULL THEN
    RAISE EXCEPTION 'Expected table public.couple_data was not found.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                 WHERE table_schema = 'public' AND table_name = 'couple_data' AND column_name = 'id')
     OR NOT EXISTS (SELECT 1 FROM information_schema.columns
                 WHERE table_schema = 'public' AND table_name = 'couple_data' AND column_name = 'data') THEN
    RAISE EXCEPTION 'public.couple_data does not have the expected id and data columns.';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.columns
             WHERE table_schema = 'public' AND table_name = 'couple_data' AND column_name = 'owner_id') THEN
    RAISE EXCEPTION 'public.couple_data.owner_id already exists; this migration has been applied. Do not rerun it.';
  END IF;

  LOCK TABLE public.couple_data IN ACCESS EXCLUSIVE MODE;
  SELECT count(*) INTO rows_before FROM public.couple_data;

  -- 1. Owner column; existing rows belong to the owner, new rows default to the signed-in user.
  ALTER TABLE public.couple_data ADD COLUMN owner_id uuid;
  UPDATE public.couple_data SET owner_id = owner_user_id;
  ALTER TABLE public.couple_data ALTER COLUMN owner_id SET DEFAULT auth.uid();
  ALTER TABLE public.couple_data ALTER COLUMN owner_id SET NOT NULL;
  ALTER TABLE public.couple_data
    ADD CONSTRAINT couple_data_owner_id_fkey
    FOREIGN KEY (owner_id) REFERENCES auth.users(id) ON DELETE RESTRICT;

  -- 2. Primary key (id) -> (owner_id, id). The app upserts by primary key, so this keeps
  --    'profile' etc. unique per account.
  SELECT c.conname, array_agg(a.attname ORDER BY a.attname)
    INTO pk_name, pk_columns
    FROM pg_constraint c
    JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey)
   WHERE c.conrelid = 'public.couple_data'::regclass AND c.contype = 'p'
   GROUP BY c.conname;
  IF pk_name IS NULL OR pk_columns <> ARRAY['id']::text[] THEN
    RAISE EXCEPTION 'Expected public.couple_data to have PRIMARY KEY (id); found % on %.', pk_name, pk_columns;
  END IF;
  EXECUTE format('ALTER TABLE public.couple_data DROP CONSTRAINT %I', pk_name);
  ALTER TABLE public.couple_data ADD CONSTRAINT couple_data_pkey PRIMARY KEY (owner_id, id);

  -- 3. Replace every existing policy (including "allow all") with owner-only policies.
  FOR existing_policy IN
    SELECT policyname FROM pg_policies WHERE schemaname = 'public' AND tablename = 'couple_data'
  LOOP
    EXECUTE format('DROP POLICY %I ON public.couple_data', existing_policy.policyname);
  END LOOP;

  ALTER TABLE public.couple_data ENABLE ROW LEVEL SECURITY;
  REVOKE ALL PRIVILEGES ON TABLE public.couple_data FROM PUBLIC, anon;
  GRANT USAGE ON SCHEMA public TO authenticated;
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.couple_data TO authenticated;

  CREATE POLICY couple_data_owner_select ON public.couple_data
    FOR SELECT TO authenticated
    USING (owner_id = (SELECT auth.uid()));
  CREATE POLICY couple_data_owner_insert ON public.couple_data
    FOR INSERT TO authenticated
    WITH CHECK (owner_id = (SELECT auth.uid()));
  CREATE POLICY couple_data_owner_update ON public.couple_data
    FOR UPDATE TO authenticated
    USING (owner_id = (SELECT auth.uid()))
    WITH CHECK (owner_id = (SELECT auth.uid()));
  CREATE POLICY couple_data_owner_delete ON public.couple_data
    FOR DELETE TO authenticated
    USING (owner_id = (SELECT auth.uid()));

  -- 4. Verify.
  SELECT count(*) INTO rows_after FROM public.couple_data WHERE owner_id = owner_user_id;
  IF rows_after <> rows_before THEN
    RAISE EXCEPTION 'Row count changed during migration (% before, % owned after); rolling back.', rows_before, rows_after;
  END IF;
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.couple_data'::regclass) THEN
    RAISE EXCEPTION 'Row Level Security is not enabled on public.couple_data.';
  END IF;
  IF (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename = 'couple_data') <> 4 THEN
    RAISE EXCEPTION 'Expected exactly four owner policies on public.couple_data.';
  END IF;
  IF has_table_privilege('anon', 'public.couple_data', 'SELECT')
     OR has_table_privilege('anon', 'public.couple_data', 'INSERT')
     OR has_table_privilege('anon', 'public.couple_data', 'UPDATE')
     OR has_table_privilege('anon', 'public.couple_data', 'DELETE') THEN
    RAISE EXCEPTION 'The anon role must not have any access to public.couple_data.';
  END IF;
END
$owner_only_migration$;

COMMIT;

-- Ask the Supabase API to reload its schema cache so it upserts on (owner_id, id) at once.
NOTIFY pgrst, 'reload schema';
