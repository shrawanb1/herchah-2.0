-- =============================================================================
-- Herchah 2.0 - Family Stitch UI Sync (Caregiver Name, Subscription Billing Protocol & Historical Flagged Visit)
-- =============================================================================

-- 1. Use distinct Caregiver name "Anita Gurung" (avoids collision with Sita Devi Adhikari)
UPDATE public.visitors
SET full_name = 'Anita Gurung'
WHERE id = '54b5c127-267b-494a-9e37-d6159a23e9f2';

-- 2. Extend subscriptions table with billing cycle & invoice protocol columns
ALTER TABLE public.subscriptions
  ADD COLUMN IF NOT EXISTS billing_cycle_start date NOT NULL DEFAULT CURRENT_DATE,
  ADD COLUMN IF NOT EXISTS billing_cycle_end date NOT NULL DEFAULT (CURRENT_DATE + 30),
  ADD COLUMN IF NOT EXISTS auto_renew boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS payment_method_label text NOT NULL DEFAULT 'Stripe Card',
  ADD COLUMN IF NOT EXISTS protocol_id text,
  ADD COLUMN IF NOT EXISTS invoices_json jsonb NOT NULL DEFAULT '[]'::jsonb;

UPDATE public.subscriptions
SET
  monthly_price_usd = 89.00,
  billing_cycle_start = CURRENT_DATE - 12,
  billing_cycle_end = CURRENT_DATE + 18,
  auto_renew = true,
  payment_method_label = 'Visa •••• 4242 (Stripe) · Wise Backup',
  protocol_id = 'HCH-SUB-2026-0104',
  invoices_json = jsonb_build_array(
    jsonb_build_object('date', to_char(CURRENT_DATE - 12, 'Mon DD, YYYY'), 'amount_usd', 89.00, 'status', 'Paid', 'receipt_id', 'INV-2026-1202'),
    jsonb_build_object('date', to_char(CURRENT_DATE - 42, 'Mon DD, YYYY'), 'amount_usd', 89.00, 'status', 'Paid', 'receipt_id', 'INV-2026-1102')
  )
WHERE id = 'e411a78a-cf6f-4016-98b4-d799c84a6179';

UPDATE public.subscriptions
SET
  billing_cycle_start = CURRENT_DATE - 9,
  billing_cycle_end = CURRENT_DATE + 21,
  auto_renew = true,
  payment_method_label = 'Wise Transfer (AED)',
  protocol_id = 'HCH-SUB-2026-0109',
  invoices_json = jsonb_build_array(
    jsonb_build_object('date', to_char(CURRENT_DATE - 9, 'Mon DD, YYYY'), 'amount_usd', 35.00, 'status', 'Paid', 'receipt_id', 'INV-2026-1209')
  )
WHERE id = 'cea28f20-1af4-4da3-8f4d-14c9bf63f13c';

-- 3. Ensure Sita Devi Adhikari (Aama) has a resolved historical flagged visit for All Past Visits filter demo
INSERT INTO public.visits (
  id, beneficiary_id, visitor_id, systolic_bp, diastolic_bp, pulse_bpm,
  temp_f_input, rbs_mg_dl, medication_adherence, mood_notes,
  manual_followup_flag, created_at
)
VALUES (
  '77777777-0000-4000-8000-000000000005',
  '50000000-0000-4000-8000-000000000001',
  '54b5c127-267b-494a-9e37-d6159a23e9f2',
  166, 102, 86,
  98.40, 119, false,
  'Sita Devi had not taken her morning tablet before the visit. Reading crossed the 160/100 monitoring threshold and was escalated to the RN Supervisor.',
  false,
  now() - interval '3 days'
)
ON CONFLICT (id) DO NOTHING;

UPDATE public.visits
SET
  flag_resolved = true,
  resolved_by_supervisor_id = (SELECT id FROM public.supervisors WHERE email = 'supervisor1@herchah.org' LIMIT 1),
  resolved_at = now() - interval '3 days' + interval '35 minutes',
  resolution_notes = 'RN Supervisor Sunita Koirala called Sita Devi and family, confirmed morning tablet was taken after light breakfast, and arranged a steady follow-up visit — monitoring only.'
WHERE id = '77777777-0000-4000-8000-000000000005'
  AND is_flagged = true;
