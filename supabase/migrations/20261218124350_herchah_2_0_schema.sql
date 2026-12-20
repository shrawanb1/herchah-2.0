-- =============================================================================
-- Herchah 2.0 - Unified Eldercare Platform Schema, Hardened RLS, Storage & RPCs
-- Invariants:
--   - Deterministic thresholds only (NO AI risk scores, NO diagnoses, NO Rx)
--   - Strict Geofence: Bharatpur Core Wards 1-12, Chitwan, Nepal
--   - Nepal Nursing Council (NNC) & Nepal Health Professional Council (NHPC)
--   - Individual Privacy Act, 2075: parent_consent_verified gate on health history
--   - 4 Portals: Admin, Nursing Supervisor, Door-to-Door Caregiver, Children/Family
-- =============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'consent_method') THEN
    CREATE TYPE public.consent_method AS ENUM ('signed', 'thumbprint');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'subscription_tier') THEN
    CREATE TYPE public.subscription_tier AS ENUM ('core_diaspora', 'gulf_weekly');
  END IF;
END
$$;

-- 1. Core Portal Tables
CREATE TABLE IF NOT EXISTS public.admins (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid UNIQUE REFERENCES auth.users(id) ON DELETE CASCADE,
  full_name text NOT NULL,
  admin_title text NOT NULL DEFAULT 'Bharatpur Operations Admin',
  email text NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.supervisors (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid UNIQUE REFERENCES auth.users(id) ON DELETE CASCADE,
  full_name text NOT NULL,
  clinical_title text NOT NULL DEFAULT 'RN Clinical Lead',
  licensing_council text NOT NULL DEFAULT 'NNC'
    CHECK (licensing_council IN ('NNC', 'NHPC', 'NMC')),
  council_registration_number text NOT NULL
    CHECK (length(trim(council_registration_number)) > 0),
  email text NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.visitors (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid UNIQUE REFERENCES auth.users(id) ON DELETE CASCADE,
  full_name text NOT NULL,
  phone text NOT NULL,
  email text,
  licensing_council text NOT NULL
    CHECK (licensing_council IN ('NNC', 'NHPC')),
  council_registration_number text NOT NULL
    CHECK (length(trim(council_registration_number)) > 0),
  clinical_cadre text NOT NULL DEFAULT 'Staff Nurse'
    CHECK (clinical_cadre IN ('Staff Nurse', 'ANM', 'HA', 'CMA')),
  home_ward integer CHECK (home_ward IS NULL OR (home_ward BETWEEN 1 AND 12)),
  employment_status text NOT NULL DEFAULT 'part_time_ward_route'
    CHECK (employment_status IN ('part_time_ward_route', 'full_time_ssf', 'probation_ssf')),
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.families (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid UNIQUE REFERENCES auth.users(id) ON DELETE CASCADE,
  full_name text NOT NULL,
  email text NOT NULL,
  phone text,
  corridor_country text NOT NULL DEFAULT 'Australia',
  preferred_summary_channel text NOT NULL DEFAULT 'whatsapp'
    CHECK (preferred_summary_channel IN ('whatsapp', 'email', 'both')),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.beneficiaries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  family_id uuid NOT NULL REFERENCES public.families(id) ON DELETE CASCADE,
  assigned_visitor_id uuid REFERENCES public.visitors(id) ON DELETE SET NULL,
  full_name text NOT NULL,
  age_years integer CHECK (age_years IS NULL OR (age_years BETWEEN 45 AND 120)),
  bharatpur_ward integer NOT NULL CHECK (bharatpur_ward BETWEEN 1 AND 12),
  tole_address text NOT NULL,
  geofence_status text NOT NULL DEFAULT 'verified_core_ward_1_12'
    CHECK (geofence_status IN ('verified_core_ward_1_12', 'flagged_out_of_zone')),
  parent_consent_verified boolean NOT NULL DEFAULT false,
  consent_type public.consent_method,
  consent_recorded_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT beneficiaries_consent_consistency CHECK (
    (parent_consent_verified = false)
    OR (parent_consent_verified = true AND consent_type IS NOT NULL AND consent_recorded_at IS NOT NULL)
  )
);

CREATE TABLE IF NOT EXISTS public.visits (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  beneficiary_id uuid NOT NULL REFERENCES public.beneficiaries(id) ON DELETE CASCADE,
  visitor_id uuid NOT NULL REFERENCES public.visitors(id) ON DELETE RESTRICT,
  systolic_bp integer NOT NULL CHECK (systolic_bp BETWEEN 40 AND 280),
  diastolic_bp integer NOT NULL CHECK (diastolic_bp BETWEEN 25 AND 180),
  pulse_bpm integer NOT NULL CHECK (pulse_bpm BETWEEN 25 AND 220),
  temp_f_input numeric(5,2) NOT NULL CHECK (temp_f_input BETWEEN 85.0 AND 112.0),
  temp_c numeric(5,2) GENERATED ALWAYS AS (ROUND(((temp_f_input - 32.0) * 5.0 / 9.0)::numeric, 2)) STORED,
  rbs_mg_dl integer CHECK (rbs_mg_dl IS NULL OR (rbs_mg_dl BETWEEN 20 AND 800)),
  medication_adherence boolean NOT NULL,
  mood_notes text,
  manual_followup_flag boolean NOT NULL DEFAULT false,
  photo_path text,
  is_flagged boolean NOT NULL DEFAULT false,
  flag_reasons text[] NOT NULL DEFAULT '{}'::text[],
  flag_resolved boolean NOT NULL DEFAULT false,
  resolved_by_supervisor_id uuid REFERENCES public.supervisors(id) ON DELETE SET NULL,
  resolved_at timestamptz,
  resolution_notes text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  family_id uuid NOT NULL REFERENCES public.families(id) ON DELETE CASCADE,
  tier public.subscription_tier NOT NULL,
  monthly_price_usd numeric(8,2) NOT NULL CHECK (monthly_price_usd > 0),
  currency text NOT NULL DEFAULT 'USD',
  payment_rail text NOT NULL DEFAULT 'stripe'
    CHECK (payment_rail IN ('stripe', 'wise', 'khalti')),
  status text NOT NULL DEFAULT 'active'
    CHECK (status IN ('pending_onboarding', 'active', 'paused', 'cancelled')),
  ancillaries_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.family_health_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  beneficiary_id uuid UNIQUE NOT NULL REFERENCES public.beneficiaries(id) ON DELETE CASCADE,
  baseline_conditions text[] NOT NULL DEFAULT '{}'::text[],
  allergies text[] NOT NULL DEFAULT '{}'::text[],
  current_medications jsonb NOT NULL DEFAULT '[]'::jsonb,
  notes text,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.pilot_inquiries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  full_name text NOT NULL,
  phone text NOT NULL,
  email text,
  bharatpur_ward text NOT NULL DEFAULT '10',
  preferred_tier text NOT NULL DEFAULT 'general',
  status text NOT NULL DEFAULT 'new'
    CHECK (status IN ('new', 'contacted', 'onboarded', 'waitlist', 'archived')),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.care_visitor_applications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  full_name text NOT NULL,
  phone text NOT NULL,
  preferred_ward integer NOT NULL CHECK (preferred_ward BETWEEN 1 AND 12),
  qualification text NOT NULL,
  licensing_council text NOT NULL CHECK (licensing_council IN ('NNC', 'NHPC')),
  council_registration_number text NOT NULL,
  preferred_shift text NOT NULL DEFAULT 'morning',
  status text NOT NULL DEFAULT 'pending_verification'
    CHECK (status IN ('pending_verification', 'verified', 'hired', 'rejected')),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- 2. Covering Indexes
CREATE INDEX IF NOT EXISTS idx_admins_user_id ON public.admins(user_id);
CREATE INDEX IF NOT EXISTS idx_supervisors_user_id ON public.supervisors(user_id);
CREATE INDEX IF NOT EXISTS idx_visitors_user_id ON public.visitors(user_id);
CREATE INDEX IF NOT EXISTS idx_families_user_id ON public.families(user_id);
CREATE INDEX IF NOT EXISTS idx_beneficiaries_family_id ON public.beneficiaries(family_id);
CREATE INDEX IF NOT EXISTS idx_beneficiaries_assigned_visitor_id ON public.beneficiaries(assigned_visitor_id);
CREATE INDEX IF NOT EXISTS idx_visits_beneficiary_created_at ON public.visits(beneficiary_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_visits_visitor_created_at ON public.visits(visitor_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_visits_resolved_by_supervisor_id ON public.visits(resolved_by_supervisor_id);
CREATE INDEX IF NOT EXISTS idx_visits_open_flags ON public.visits(is_flagged, flag_resolved, created_at DESC) WHERE is_flagged = true AND flag_resolved = false;
CREATE INDEX IF NOT EXISTS idx_subscriptions_family_id ON public.subscriptions(family_id);

-- 3. Deterministic Red-Flag Trigger
CREATE OR REPLACE FUNCTION public.compute_visit_deterministic_flags()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_temp_c numeric(5,2);
  v_reasons text[] := '{}'::text[];
BEGIN
  v_temp_c := ROUND(((NEW.temp_f_input - 32.0) * 5.0 / 9.0)::numeric, 2);

  IF NEW.systolic_bp > 160 OR NEW.systolic_bp < 90 THEN
    v_reasons := array_append(v_reasons, 'systolic_bp_out_of_range');
  END IF;
  IF NEW.diastolic_bp > 100 OR NEW.diastolic_bp < 60 THEN
    v_reasons := array_append(v_reasons, 'diastolic_bp_out_of_range');
  END IF;
  IF NEW.pulse_bpm > 100 OR NEW.pulse_bpm < 50 THEN
    v_reasons := array_append(v_reasons, 'pulse_bpm_out_of_range');
  END IF;
  IF v_temp_c > 38.0 OR v_temp_c < 35.5 THEN
    v_reasons := array_append(v_reasons, 'temperature_c_out_of_range');
  END IF;
  IF NEW.medication_adherence = false THEN
    v_reasons := array_append(v_reasons, 'medication_non_adherence');
  END IF;
  IF NEW.manual_followup_flag = true THEN
    v_reasons := array_append(v_reasons, 'manual_followup_requested');
  END IF;

  NEW.flag_reasons := v_reasons;
  NEW.is_flagged := (cardinality(v_reasons) > 0);

  IF TG_OP = 'INSERT' THEN
    NEW.flag_resolved := false;
    NEW.resolved_by_supervisor_id := NULL;
    NEW.resolved_at := NULL;
    NEW.resolution_notes := NULL;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_visits_deterministic_flags ON public.visits;
CREATE TRIGGER trg_visits_deterministic_flags
  BEFORE INSERT OR UPDATE OF systolic_bp, diastolic_bp, pulse_bpm, temp_f_input, medication_adherence, manual_followup_flag
  ON public.visits
  FOR EACH ROW
  EXECUTE FUNCTION public.compute_visit_deterministic_flags();

-- 4. Parameterless SECURITY DEFINER Helper Functions
CREATE OR REPLACE FUNCTION public.current_admin_id()
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT a.id FROM public.admins a
  WHERE a.user_id = (SELECT auth.uid()) AND a.is_active = true
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.is_active_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.admins a
    WHERE a.user_id = (SELECT auth.uid()) AND a.is_active = true
  );
$$;

CREATE OR REPLACE FUNCTION public.current_supervisor_id()
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT s.id FROM public.supervisors s
  WHERE s.user_id = (SELECT auth.uid()) AND s.is_active = true
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.is_active_supervisor()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.supervisors s
    WHERE s.user_id = (SELECT auth.uid()) AND s.is_active = true
  );
$$;

CREATE OR REPLACE FUNCTION public.current_visitor_id()
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT v.id FROM public.visitors v
  WHERE v.user_id = (SELECT auth.uid()) AND v.is_active = true
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.current_family_id()
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT f.id FROM public.families f
  WHERE f.user_id = (SELECT auth.uid())
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.current_admin_id() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.is_active_admin() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.current_supervisor_id() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.is_active_supervisor() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.current_visitor_id() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.current_family_id() FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.current_admin_id() TO authenticated;
GRANT EXECUTE ON FUNCTION public.is_active_admin() TO authenticated;
GRANT EXECUTE ON FUNCTION public.current_supervisor_id() TO authenticated;
GRANT EXECUTE ON FUNCTION public.is_active_supervisor() TO authenticated;
GRANT EXECUTE ON FUNCTION public.current_visitor_id() TO authenticated;
GRANT EXECUTE ON FUNCTION public.current_family_id() TO authenticated;

-- 5. RPCs
CREATE OR REPLACE FUNCTION public.get_my_actor_role()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT jsonb_build_object(
    'user_id', (SELECT auth.uid()),
    'admin_id', public.current_admin_id(),
    'supervisor_id', public.current_supervisor_id(),
    'visitor_id', public.current_visitor_id(),
    'family_id', public.current_family_id(),
    'role', CASE
      WHEN public.current_admin_id() IS NOT NULL THEN 'admin'
      WHEN public.current_supervisor_id() IS NOT NULL THEN 'supervisor'
      WHEN public.current_visitor_id() IS NOT NULL THEN 'visitor'
      WHEN public.current_family_id() IS NOT NULL THEN 'family'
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
SET search_path = public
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
  WHERE b.family_id = public.current_family_id()
     OR public.is_active_supervisor()
     OR public.is_active_admin();
$$;

CREATE OR REPLACE FUNCTION public.resolve_visit_flag(
  p_visit_id uuid,
  p_resolution_note text
)
RETURNS public.visits
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_supervisor_id uuid;
  v_updated public.visits;
BEGIN
  v_supervisor_id := public.current_supervisor_id();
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
SET search_path = public
AS $$
DECLARE
  v_updated public.beneficiaries;
BEGIN
  IF NOT public.is_active_admin() THEN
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
SET search_path = public
AS $$
DECLARE
  v_updated public.beneficiaries;
BEGIN
  IF NOT (public.is_active_admin() OR public.is_active_supervisor()) THEN
    RAISE EXCEPTION 'Unauthorized: admin or supervisor role required' USING ERRCODE = '42501';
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

REVOKE ALL ON FUNCTION public.get_my_actor_role() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_assigned_visitor_credentials() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.resolve_visit_flag(uuid, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_assign_visitor(uuid, uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_verify_parent_consent(uuid, boolean, public.consent_method) FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.get_my_actor_role() TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_assigned_visitor_credentials() TO authenticated;
GRANT EXECUTE ON FUNCTION public.resolve_visit_flag(uuid, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_assign_visitor(uuid, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_verify_parent_consent(uuid, boolean, public.consent_method) TO authenticated;

-- 6. Enable RLS on ALL 10 Tables
ALTER TABLE public.admins ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.supervisors ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.visitors ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.families ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.beneficiaries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.visits ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.family_health_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pilot_inquiries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.care_visitor_applications ENABLE ROW LEVEL SECURITY;

-- 7. Hardened RLS Policies
DROP POLICY IF EXISTS admins_select_active ON public.admins;
CREATE POLICY admins_select_active ON public.admins FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()) OR (SELECT public.is_active_admin()));

DROP POLICY IF EXISTS supervisors_select_own_or_admin ON public.supervisors;
CREATE POLICY supervisors_select_own_or_admin ON public.supervisors FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()) OR (SELECT public.is_active_admin()));

DROP POLICY IF EXISTS visitors_select_scoped ON public.visitors;
CREATE POLICY visitors_select_scoped ON public.visitors FOR SELECT TO authenticated
  USING (
    id = (SELECT public.current_visitor_id())
    OR (SELECT public.is_active_supervisor())
    OR (SELECT public.is_active_admin())
  );

DROP POLICY IF EXISTS families_select_scoped ON public.families;
CREATE POLICY families_select_scoped ON public.families FOR SELECT TO authenticated
  USING (
    id = (SELECT public.current_family_id())
    OR (SELECT public.is_active_supervisor())
    OR (SELECT public.is_active_admin())
  );

DROP POLICY IF EXISTS families_update_own ON public.families;
CREATE POLICY families_update_own ON public.families FOR UPDATE TO authenticated
  USING (id = (SELECT public.current_family_id()))
  WITH CHECK (id = (SELECT public.current_family_id()) AND user_id = (SELECT auth.uid()));

DROP POLICY IF EXISTS beneficiaries_select_scoped ON public.beneficiaries;
CREATE POLICY beneficiaries_select_scoped ON public.beneficiaries FOR SELECT TO authenticated
  USING (
    family_id = (SELECT public.current_family_id())
    OR assigned_visitor_id = (SELECT public.current_visitor_id())
    OR (SELECT public.is_active_supervisor())
    OR (SELECT public.is_active_admin())
  );

DROP POLICY IF EXISTS visits_select_scoped ON public.visits;
CREATE POLICY visits_select_scoped ON public.visits FOR SELECT TO authenticated
  USING (
    (SELECT public.is_active_supervisor())
    OR (SELECT public.is_active_admin())
    OR EXISTS (
      SELECT 1 FROM public.beneficiaries b
      WHERE b.id = visits.beneficiary_id
        AND (
          b.family_id = (SELECT public.current_family_id())
          OR (
            visits.visitor_id = (SELECT public.current_visitor_id())
            AND b.assigned_visitor_id = (SELECT public.current_visitor_id())
          )
        )
    )
  );

DROP POLICY IF EXISTS visits_insert_assigned_visitor ON public.visits;
CREATE POLICY visits_insert_assigned_visitor ON public.visits FOR INSERT TO authenticated
  WITH CHECK (
    visitor_id = (SELECT public.current_visitor_id())
    AND EXISTS (
      SELECT 1 FROM public.beneficiaries b
      WHERE b.id = visits.beneficiary_id
        AND b.assigned_visitor_id = (SELECT public.current_visitor_id())
    )
  );

DROP POLICY IF EXISTS subscriptions_select_scoped ON public.subscriptions;
CREATE POLICY subscriptions_select_scoped ON public.subscriptions FOR SELECT TO authenticated
  USING (
    family_id = (SELECT public.current_family_id())
    OR (SELECT public.is_active_supervisor())
    OR (SELECT public.is_active_admin())
  );

DROP POLICY IF EXISTS subscriptions_update_admin ON public.subscriptions;
CREATE POLICY subscriptions_update_admin ON public.subscriptions FOR UPDATE TO authenticated
  USING ((SELECT public.is_active_admin()))
  WITH CHECK ((SELECT public.is_active_admin()));

DROP POLICY IF EXISTS family_health_history_select_consent_gated ON public.family_health_history;
CREATE POLICY family_health_history_select_consent_gated ON public.family_health_history FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.beneficiaries b
      WHERE b.id = family_health_history.beneficiary_id
        AND b.parent_consent_verified = true
        AND (
          b.family_id = (SELECT public.current_family_id())
          OR b.assigned_visitor_id = (SELECT public.current_visitor_id())
          OR (SELECT public.is_active_supervisor())
          OR (SELECT public.is_active_admin())
        )
    )
  );

-- Public intake tables: anon + authenticated can submit; admin & supervisor can inspect; admin can update
DROP POLICY IF EXISTS pilot_inquiries_insert_public ON public.pilot_inquiries;
CREATE POLICY pilot_inquiries_insert_public ON public.pilot_inquiries FOR INSERT TO anon, authenticated
  WITH CHECK (length(trim(full_name)) >= 2 AND length(trim(phone)) >= 7);

DROP POLICY IF EXISTS pilot_inquiries_select_staff ON public.pilot_inquiries;
CREATE POLICY pilot_inquiries_select_staff ON public.pilot_inquiries FOR SELECT TO authenticated
  USING ((SELECT public.is_active_admin()) OR (SELECT public.is_active_supervisor()));

DROP POLICY IF EXISTS pilot_inquiries_update_admin ON public.pilot_inquiries;
CREATE POLICY pilot_inquiries_update_admin ON public.pilot_inquiries FOR UPDATE TO authenticated
  USING ((SELECT public.is_active_admin()))
  WITH CHECK ((SELECT public.is_active_admin()));

DROP POLICY IF EXISTS care_visitor_apps_insert_public ON public.care_visitor_applications;
CREATE POLICY care_visitor_apps_insert_public ON public.care_visitor_applications FOR INSERT TO anon, authenticated
  WITH CHECK (length(trim(full_name)) >= 2 AND length(trim(council_registration_number)) >= 2);

DROP POLICY IF EXISTS care_visitor_apps_select_staff ON public.care_visitor_applications;
CREATE POLICY care_visitor_apps_select_staff ON public.care_visitor_applications FOR SELECT TO authenticated
  USING ((SELECT public.is_active_admin()) OR (SELECT public.is_active_supervisor()));

DROP POLICY IF EXISTS care_visitor_apps_update_admin ON public.care_visitor_applications;
CREATE POLICY care_visitor_apps_update_admin ON public.care_visitor_applications FOR UPDATE TO authenticated
  USING ((SELECT public.is_active_admin()))
  WITH CHECK ((SELECT public.is_active_admin()));

-- 8. Private Storage Bucket: visit-photos
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('visit-photos', 'visit-photos', false, 5242880, ARRAY['image/jpeg', 'image/png', 'image/webp'])
ON CONFLICT (id) DO UPDATE SET public = false, file_size_limit = 5242880, allowed_mime_types = ARRAY['image/jpeg', 'image/png', 'image/webp'];

DROP POLICY IF EXISTS visit_photos_insert_assigned_visitor ON storage.objects;
CREATE POLICY visit_photos_insert_assigned_visitor ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'visit-photos'
    AND EXISTS (
      SELECT 1 FROM public.beneficiaries b
      WHERE b.id::text = (storage.foldername(name))[1]
        AND b.assigned_visitor_id = (SELECT public.current_visitor_id())
    )
  );

DROP POLICY IF EXISTS visit_photos_select_scoped ON storage.objects;
CREATE POLICY visit_photos_select_scoped ON storage.objects FOR SELECT TO authenticated
  USING (
    bucket_id = 'visit-photos'
    AND (
      (SELECT public.is_active_supervisor())
      OR (SELECT public.is_active_admin())
      OR EXISTS (
        SELECT 1 FROM public.beneficiaries b
        WHERE b.id::text = (storage.foldername(name))[1]
          AND (
            b.family_id = (SELECT public.current_family_id())
            OR b.assigned_visitor_id = (SELECT public.current_visitor_id())
          )
      )
    )
  );

-- 9. Explicit Data API Privileges
GRANT USAGE ON SCHEMA public TO anon, authenticated;
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC;

GRANT INSERT ON public.pilot_inquiries, public.care_visitor_applications TO anon, authenticated;
GRANT SELECT, UPDATE ON public.pilot_inquiries, public.care_visitor_applications TO authenticated;

GRANT SELECT ON public.admins, public.supervisors, public.visitors, public.beneficiaries, public.family_health_history TO authenticated;
GRANT SELECT, UPDATE ON public.families, public.subscriptions TO authenticated;
GRANT SELECT, INSERT ON public.visits TO authenticated;
GRANT INSERT, UPDATE ON public.family_health_history TO authenticated;
