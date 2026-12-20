-- =============================================================================
-- Herchah 2.0 - Security Hardening Migration
-- 1. Move internal SECURITY DEFINER helpers from public -> private schema
-- 2. Tighten admin_verify_parent_consent to Admin-only
-- 3. Add CHECK constraints on pilot_inquiries & care_visitor_applications
-- 4. Add storage.objects UPDATE policy for visit-photos upsert/replace
-- 5. Add intake_rate_limits table for Edge Function rate limiting
-- 6. Enforce strict least-privilege table grants (zero anon direct table access)
-- =============================================================================

CREATE SCHEMA IF NOT EXISTS private;
REVOKE ALL ON SCHEMA private FROM PUBLIC, anon;
GRANT USAGE ON SCHEMA private TO authenticated;

-- 1. Move internal helpers to private schema
CREATE OR REPLACE FUNCTION private.current_admin_id()
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, private
AS $$
  SELECT a.id FROM public.admins a
  WHERE a.user_id = (SELECT auth.uid()) AND a.is_active = true
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION private.is_active_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, private
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.admins a
    WHERE a.user_id = (SELECT auth.uid()) AND a.is_active = true
  );
$$;

CREATE OR REPLACE FUNCTION private.current_supervisor_id()
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, private
AS $$
  SELECT s.id FROM public.supervisors s
  WHERE s.user_id = (SELECT auth.uid()) AND s.is_active = true
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION private.is_active_supervisor()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, private
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.supervisors s
    WHERE s.user_id = (SELECT auth.uid()) AND s.is_active = true
  );
$$;

CREATE OR REPLACE FUNCTION private.current_visitor_id()
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, private
AS $$
  SELECT v.id FROM public.visitors v
  WHERE v.user_id = (SELECT auth.uid()) AND v.is_active = true
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION private.current_family_id()
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, private
AS $$
  SELECT f.id FROM public.families f
  WHERE f.user_id = (SELECT auth.uid())
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION private.current_admin_id() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION private.is_active_admin() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION private.current_supervisor_id() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION private.is_active_supervisor() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION private.current_visitor_id() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION private.current_family_id() FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION private.current_admin_id() TO authenticated;
GRANT EXECUTE ON FUNCTION private.is_active_admin() TO authenticated;
GRANT EXECUTE ON FUNCTION private.current_supervisor_id() TO authenticated;
GRANT EXECUTE ON FUNCTION private.is_active_supervisor() TO authenticated;
GRANT EXECUTE ON FUNCTION private.current_visitor_id() TO authenticated;
GRANT EXECUTE ON FUNCTION private.current_family_id() TO authenticated;

-- 2. Re-point public RPCs to private.* & tighten admin_verify_parent_consent
CREATE OR REPLACE FUNCTION public.get_my_actor_role()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, private
AS $$
  SELECT jsonb_build_object(
    'user_id', (SELECT auth.uid()),
    'admin_id', private.current_admin_id(),
    'supervisor_id', private.current_supervisor_id(),
    'visitor_id', private.current_visitor_id(),
    'family_id', private.current_family_id(),
    'role', CASE
      WHEN private.current_admin_id() IS NOT NULL THEN 'admin'
      WHEN private.current_supervisor_id() IS NOT NULL THEN 'supervisor'
      WHEN private.current_visitor_id() IS NOT NULL THEN 'visitor'
      WHEN private.current_family_id() IS NOT NULL THEN 'family'
      ELSE 'unassigned'
    END
  );
$$;

CREATE OR REPLACE FUNCTION public.get_assigned_visitor_credentials()
RETURNS TABLE (
  beneficiary_id uuid,
  visitor_id uuid,
  full_name text,
  licensing_council text,
  council_registration_number text,
  clinical_cadre text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, private
AS $$
  SELECT
    b.id AS beneficiary_id,
    v.id AS visitor_id,
    v.full_name,
    v.licensing_council,
    v.council_registration_number,
    v.clinical_cadre
  FROM public.beneficiaries b
  JOIN public.visitors v ON v.id = b.assigned_visitor_id
  WHERE b.family_id = private.current_family_id()
     OR private.is_active_supervisor()
     OR private.is_active_admin();
$$;

CREATE OR REPLACE FUNCTION public.resolve_visit_flag(
  p_visit_id uuid,
  p_resolution_note text
)
RETURNS public.visits
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, private
AS $$
DECLARE
  v_supervisor_id uuid;
  v_updated public.visits;
BEGIN
  v_supervisor_id := private.current_supervisor_id();
  IF v_supervisor_id IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: active nursing supervisor role required'
      USING ERRCODE = '42501';
  END IF;

  IF p_resolution_note IS NULL OR length(trim(p_resolution_note)) < 5 THEN
    RAISE EXCEPTION 'Resolution note must be at least 5 characters'
      USING ERRCODE = '22023';
  END IF;

  UPDATE public.visits
  SET
    flag_resolved = true,
    resolved_by_supervisor_id = v_supervisor_id,
    resolved_at = now(),
    resolution_notes = trim(p_resolution_note)
  WHERE id = p_visit_id
    AND is_flagged = true
  RETURNING * INTO v_updated;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Flagged visit not found' USING ERRCODE = 'P0002';
  END IF;

  RETURN v_updated;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_assign_visitor(
  p_beneficiary_id uuid,
  p_visitor_id uuid
)
RETURNS public.beneficiaries
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, private
AS $$
DECLARE
  v_updated public.beneficiaries;
BEGIN
  IF NOT private.is_active_admin() THEN
    RAISE EXCEPTION 'Unauthorized: active admin role required' USING ERRCODE = '42501';
  END IF;

  UPDATE public.beneficiaries
  SET assigned_visitor_id = p_visitor_id
  WHERE id = p_beneficiary_id
  RETURNING * INTO v_updated;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Beneficiary not found' USING ERRCODE = 'P0002';
  END IF;
  RETURN v_updated;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_verify_parent_consent(
  p_beneficiary_id uuid,
  p_verified boolean,
  p_consent_type public.consent_method DEFAULT 'signed'
)
RETURNS public.beneficiaries
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, private
AS $$
DECLARE
  v_updated public.beneficiaries;
BEGIN
  IF NOT private.is_active_admin() THEN
    RAISE EXCEPTION 'Unauthorized: active admin role required' USING ERRCODE = '42501';
  END IF;

  UPDATE public.beneficiaries
  SET
    parent_consent_verified = p_verified,
    consent_type = CASE WHEN p_verified THEN COALESCE(p_consent_type, 'signed') ELSE NULL END,
    consent_recorded_at = CASE WHEN p_verified THEN COALESCE(consent_recorded_at, now()) ELSE NULL END
  WHERE id = p_beneficiary_id
  RETURNING * INTO v_updated;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Beneficiary not found' USING ERRCODE = 'P0002';
  END IF;
  RETURN v_updated;
END;
$$;

-- 3. Re-point all RLS policies to private.*
DROP POLICY IF EXISTS admins_select_active ON public.admins;
CREATE POLICY admins_select_active ON public.admins FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()) OR (SELECT private.is_active_admin()));

DROP POLICY IF EXISTS supervisors_select_own_or_admin ON public.supervisors;
CREATE POLICY supervisors_select_own_or_admin ON public.supervisors FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()) OR (SELECT private.is_active_admin()));

DROP POLICY IF EXISTS visitors_select_scoped ON public.visitors;
CREATE POLICY visitors_select_scoped ON public.visitors FOR SELECT TO authenticated
  USING (
    id = (SELECT private.current_visitor_id())
    OR (SELECT private.is_active_supervisor())
    OR (SELECT private.is_active_admin())
  );

DROP POLICY IF EXISTS families_select_scoped ON public.families;
CREATE POLICY families_select_scoped ON public.families FOR SELECT TO authenticated
  USING (
    id = (SELECT private.current_family_id())
    OR (SELECT private.is_active_supervisor())
    OR (SELECT private.is_active_admin())
  );

DROP POLICY IF EXISTS families_update_own ON public.families;
CREATE POLICY families_update_own ON public.families FOR UPDATE TO authenticated
  USING (id = (SELECT private.current_family_id()))
  WITH CHECK (id = (SELECT private.current_family_id()) AND user_id = (SELECT auth.uid()));

DROP POLICY IF EXISTS beneficiaries_select_scoped ON public.beneficiaries;
CREATE POLICY beneficiaries_select_scoped ON public.beneficiaries FOR SELECT TO authenticated
  USING (
    family_id = (SELECT private.current_family_id())
    OR assigned_visitor_id = (SELECT private.current_visitor_id())
    OR (SELECT private.is_active_supervisor())
    OR (SELECT private.is_active_admin())
  );

DROP POLICY IF EXISTS visits_select_scoped ON public.visits;
CREATE POLICY visits_select_scoped ON public.visits FOR SELECT TO authenticated
  USING (
    (SELECT private.is_active_supervisor())
    OR (SELECT private.is_active_admin())
    OR EXISTS (
      SELECT 1 FROM public.beneficiaries b
      WHERE b.id = visits.beneficiary_id
        AND (
          b.family_id = (SELECT private.current_family_id())
          OR (
            visits.visitor_id = (SELECT private.current_visitor_id())
            AND b.assigned_visitor_id = (SELECT private.current_visitor_id())
          )
        )
    )
  );

DROP POLICY IF EXISTS visits_insert_assigned_visitor ON public.visits;
CREATE POLICY visits_insert_assigned_visitor ON public.visits FOR INSERT TO authenticated
  WITH CHECK (
    visitor_id = (SELECT private.current_visitor_id())
    AND EXISTS (
      SELECT 1 FROM public.beneficiaries b
      WHERE b.id = visits.beneficiary_id
        AND b.assigned_visitor_id = (SELECT private.current_visitor_id())
    )
  );

DROP POLICY IF EXISTS subscriptions_select_scoped ON public.subscriptions;
CREATE POLICY subscriptions_select_scoped ON public.subscriptions FOR SELECT TO authenticated
  USING (
    family_id = (SELECT private.current_family_id())
    OR (SELECT private.is_active_supervisor())
    OR (SELECT private.is_active_admin())
  );

DROP POLICY IF EXISTS subscriptions_update_admin ON public.subscriptions;
CREATE POLICY subscriptions_update_admin ON public.subscriptions FOR UPDATE TO authenticated
  USING ((SELECT private.is_active_admin()))
  WITH CHECK ((SELECT private.is_active_admin()));

DROP POLICY IF EXISTS family_health_history_select_consent_gated ON public.family_health_history;
CREATE POLICY family_health_history_select_consent_gated ON public.family_health_history FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.beneficiaries b
      WHERE b.id = family_health_history.beneficiary_id
        AND b.parent_consent_verified = true
        AND (
          b.family_id = (SELECT private.current_family_id())
          OR b.assigned_visitor_id = (SELECT private.current_visitor_id())
          OR (SELECT private.is_active_supervisor())
          OR (SELECT private.is_active_admin())
        )
    )
  );

-- Intake tables: public inserts moved to rate-limited Edge Function (zero anon direct inserts)
DROP POLICY IF EXISTS pilot_inquiries_insert_public ON public.pilot_inquiries;
DROP POLICY IF EXISTS pilot_inquiries_select_staff ON public.pilot_inquiries;
CREATE POLICY pilot_inquiries_select_staff ON public.pilot_inquiries FOR SELECT TO authenticated
  USING ((SELECT private.is_active_admin()) OR (SELECT private.is_active_supervisor()));

DROP POLICY IF EXISTS pilot_inquiries_update_admin ON public.pilot_inquiries;
CREATE POLICY pilot_inquiries_update_admin ON public.pilot_inquiries FOR UPDATE TO authenticated
  USING ((SELECT private.is_active_admin()))
  WITH CHECK ((SELECT private.is_active_admin()));

DROP POLICY IF EXISTS care_visitor_apps_insert_public ON public.care_visitor_applications;
DROP POLICY IF EXISTS care_visitor_apps_select_staff ON public.care_visitor_applications;
CREATE POLICY care_visitor_apps_select_staff ON public.care_visitor_applications FOR SELECT TO authenticated
  USING ((SELECT private.is_active_admin()) OR (SELECT private.is_active_supervisor()));

DROP POLICY IF EXISTS care_visitor_apps_update_admin ON public.care_visitor_applications;
CREATE POLICY care_visitor_apps_update_admin ON public.care_visitor_applications FOR UPDATE TO authenticated
  USING ((SELECT private.is_active_admin()))
  WITH CHECK ((SELECT private.is_active_admin()));

-- Storage policies (add missing UPDATE policy for assigned visitor photo upsert)
DROP POLICY IF EXISTS visit_photos_insert_assigned_visitor ON storage.objects;
CREATE POLICY visit_photos_insert_assigned_visitor ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'visit-photos'
    AND EXISTS (
      SELECT 1 FROM public.beneficiaries b
      WHERE b.id::text = (storage.foldername(name))[1]
        AND b.assigned_visitor_id = (SELECT private.current_visitor_id())
    )
  );

DROP POLICY IF EXISTS visit_photos_update_assigned_visitor ON storage.objects;
CREATE POLICY visit_photos_update_assigned_visitor ON storage.objects FOR UPDATE TO authenticated
  USING (
    bucket_id = 'visit-photos'
    AND EXISTS (
      SELECT 1 FROM public.beneficiaries b
      WHERE b.id::text = (storage.foldername(name))[1]
        AND b.assigned_visitor_id = (SELECT private.current_visitor_id())
    )
  )
  WITH CHECK (
    bucket_id = 'visit-photos'
    AND EXISTS (
      SELECT 1 FROM public.beneficiaries b
      WHERE b.id::text = (storage.foldername(name))[1]
        AND b.assigned_visitor_id = (SELECT private.current_visitor_id())
    )
  );

DROP POLICY IF EXISTS visit_photos_select_scoped ON storage.objects;
CREATE POLICY visit_photos_select_scoped ON storage.objects FOR SELECT TO authenticated
  USING (
    bucket_id = 'visit-photos'
    AND (
      (SELECT private.is_active_supervisor())
      OR (SELECT private.is_active_admin())
      OR EXISTS (
        SELECT 1 FROM public.beneficiaries b
        WHERE b.id::text = (storage.foldername(name))[1]
          AND (
            b.family_id = (SELECT private.current_family_id())
            OR b.assigned_visitor_id = (SELECT private.current_visitor_id())
          )
      )
    )
  );

-- Drop old public helper functions now that all dependents use private.*
DROP FUNCTION IF EXISTS public.current_admin_id();
DROP FUNCTION IF EXISTS public.is_active_admin();
DROP FUNCTION IF EXISTS public.current_supervisor_id();
DROP FUNCTION IF EXISTS public.is_active_supervisor();
DROP FUNCTION IF EXISTS public.current_visitor_id();
DROP FUNCTION IF EXISTS public.current_family_id();

-- 4. CHECK Constraints on intake tables
ALTER TABLE public.pilot_inquiries
  DROP CONSTRAINT IF EXISTS pilot_inquiries_preferred_tier_check,
  ADD CONSTRAINT pilot_inquiries_preferred_tier_check
    CHECK (preferred_tier IN ('general', 'core', 'gulf')),
  DROP CONSTRAINT IF EXISTS pilot_inquiries_ward_check,
  ADD CONSTRAINT pilot_inquiries_ward_check
    CHECK (bharatpur_ward ~ '^([1-9]|1[0-9]|2[0-9]|13-29)$'),
  DROP CONSTRAINT IF EXISTS pilot_inquiries_full_name_len_check,
  ADD CONSTRAINT pilot_inquiries_full_name_len_check
    CHECK (length(trim(full_name)) BETWEEN 2 AND 120),
  DROP CONSTRAINT IF EXISTS pilot_inquiries_phone_len_check,
  ADD CONSTRAINT pilot_inquiries_phone_len_check
    CHECK (length(trim(phone)) BETWEEN 7 AND 30);

ALTER TABLE public.care_visitor_applications
  DROP CONSTRAINT IF EXISTS care_visitor_applications_qualification_check,
  ADD CONSTRAINT care_visitor_applications_qualification_check
    CHECK (qualification IN ('staff_nurse', 'anm', 'ha', 'cma')),
  DROP CONSTRAINT IF EXISTS care_visitor_applications_shift_check,
  ADD CONSTRAINT care_visitor_applications_shift_check
    CHECK (preferred_shift IN ('morning', 'midday', 'flexible')),
  DROP CONSTRAINT IF EXISTS care_visitor_applications_full_name_len_check,
  ADD CONSTRAINT care_visitor_applications_full_name_len_check
    CHECK (length(trim(full_name)) BETWEEN 2 AND 120),
  DROP CONSTRAINT IF EXISTS care_visitor_applications_reg_len_check,
  ADD CONSTRAINT care_visitor_applications_reg_len_check
    CHECK (length(trim(council_registration_number)) BETWEEN 3 AND 60);

-- 5. Durable Rate-Limit Log for public-submit Edge Function
CREATE TABLE IF NOT EXISTS public.intake_rate_limits (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  bucket_key text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_intake_rate_limits_bucket_created
  ON public.intake_rate_limits(bucket_key, created_at DESC);

ALTER TABLE public.intake_rate_limits ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS intake_rate_limits_deny_all ON public.intake_rate_limits;
CREATE POLICY intake_rate_limits_deny_all ON public.intake_rate_limits
  FOR ALL TO anon, authenticated
  USING (false)
  WITH CHECK (false);

-- 6. Strict Least-Privilege Table Grants
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC, anon, authenticated;

GRANT SELECT, UPDATE ON public.pilot_inquiries, public.care_visitor_applications TO authenticated;
GRANT SELECT ON public.admins, public.supervisors, public.visitors, public.beneficiaries, public.family_health_history TO authenticated;
GRANT SELECT, UPDATE ON public.families, public.subscriptions TO authenticated;
GRANT SELECT, INSERT ON public.visits TO authenticated;
GRANT ALL ON public.intake_rate_limits TO service_role;

