// Herchah 2.0 Shared Supabase Client, Threshold Rules & Photo Compressor
// Public URL & Publishable Key ONLY (RLS enforced on server; zero secret keys in client)

export const SUPABASE_URL = "https://lokseszoofjnprvrbrgn.supabase.co";
export const SUPABASE_KEY = "sb_publishable_Wh-IIoDwqH5EUvZPwcrZaQ_lyyjytNm";

export const CLINICAL_BOUNDARY_NOTICE =
  "Monitoring-and-escalation boundary only: zero AI risk scores, zero diagnoses, zero prescriptions. Thresholds pending RN advisor sign-off.";

export const DEMO_ACCOUNTS = {
  family: [
    {
      email: "family1@herchah.org",
      password: "Herchah@2026",
      label: "Prakash Adhikari",
      meta: "Australia · Core Tier · Parent Consent Verified"
    },
    {
      email: "family2@herchah.org",
      password: "Herchah@2026",
      label: "Ramesh Thapa",
      meta: "UAE · Gulf Tier · Consent Locked + Flagged Visit"
    }
  ],
  visitor: [
    {
      email: "caregiver1@herchah.org",
      password: "Herchah@2026",
      label: "Sita Adhikari",
      meta: "Staff Nurse · NNC-45821 · Ward 10 Route"
    },
    {
      email: "caregiver2@herchah.org",
      password: "Herchah@2026",
      label: "Bikash Subedi",
      meta: "HA · NHPC-19304 · Ward 4 Route"
    }
  ],
  supervisor: [
    {
      email: "supervisor1@herchah.org",
      password: "Herchah@2026",
      label: "RN Sunita Koirala",
      meta: "Senior RN Clinical Lead · NNC-11204"
    },
    {
      email: "supervisor2@herchah.org",
      password: "Herchah@2026",
      label: "RN Dipak Regmi",
      meta: "Escalation Supervisor · NNC-14892"
    }
  ],
  admin: [
    {
      email: "admin1@herchah.org",
      password: "Herchah@2026",
      label: "Bikram Thapa",
      meta: "Bharatpur Operations Director"
    },
    {
      email: "admin2@herchah.org",
      password: "Herchah@2026",
      label: "Prativa Shrestha",
      meta: "Compliance & Finance Admin"
    }
  ]
};

let clientInstance = null;

export function getSupabase() {
  if (clientInstance) return clientInstance;
  if (!window.supabase || typeof window.supabase.createClient !== "function") {
    throw new Error("Supabase SDK bundle failed to load.");
  }
  clientInstance = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY, {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: true
    }
  });
  return clientInstance;
}

export async function getActorProfile(client) {
  const { data: sessionData } = await client.auth.getSession();
  const session = sessionData?.session;
  if (!session) return { role: "unauthenticated", user: null };

  const { data, error } = await client.rpc("get_my_actor_role");
  if (error || !data) {
    return { role: "unassigned", user: session.user };
  }
  return { ...data, user: session.user };
}

export function fahrenheitToCelsius(tempF) {
  const num = Number(tempF);
  if (!Number.isFinite(num)) return null;
  return Math.round(((num - 32) * 5 / 9) * 100) / 100;
}

export function evaluateVisitThresholds(input) {
  const systolic = Number(input.systolic_bp);
  const diastolic = Number(input.diastolic_bp);
  const pulse = Number(input.pulse_bpm);
  const tempF = Number(input.temp_f_input);
  const tempC = fahrenheitToCelsius(tempF);
  const manualFlag = Boolean(input.manual_followup_flag);

  const reasons = [];
  const humanReasons = [];

  if (Number.isFinite(systolic) && (systolic > 160 || systolic < 90)) {
    reasons.push("systolic_bp_out_of_range");
    humanReasons.push(systolic > 160 ? `Systolic BP ${systolic} > 160 mmHg` : `Systolic BP ${systolic} < 90 mmHg`);
  }
  if (Number.isFinite(diastolic) && (diastolic > 100 || diastolic < 60)) {
    reasons.push("diastolic_bp_out_of_range");
    humanReasons.push(diastolic > 100 ? `Diastolic BP ${diastolic} > 100 mmHg` : `Diastolic BP ${diastolic} < 60 mmHg`);
  }
  if (Number.isFinite(pulse) && (pulse > 100 || pulse < 50)) {
    reasons.push("pulse_bpm_out_of_range");
    humanReasons.push(pulse > 100 ? `Pulse ${pulse} > 100 bpm` : `Pulse ${pulse} < 50 bpm`);
  }
  if (tempC !== null && (tempC > 38.0 || tempC < 35.5)) {
    reasons.push("temperature_c_out_of_range");
    humanReasons.push(tempC > 38.0 ? `Temp ${tempC} °C (${tempF} °F) > 38.0 °C` : `Temp ${tempC} °C (${tempF} °F) < 35.5 °C`);
  }
  if (input.medication_adherence === false) {
    reasons.push("medication_non_adherence");
    humanReasons.push("Medication Adherence = No");
  }
  if (manualFlag) {
    reasons.push("manual_followup_requested");
    humanReasons.push("Manual Follow-Up Flag = true");
  }

  return {
    temp_c: tempC,
    is_flagged: reasons.length > 0,
    flag_reasons: reasons,
    human_reasons: humanReasons
  };
}

export function formatFlagReasonLabel(code) {
  const map = {
    systolic_bp_out_of_range: "Systolic BP (>160 or <90 mmHg)",
    diastolic_bp_out_of_range: "Diastolic BP (>100 or <60 mmHg)",
    pulse_bpm_out_of_range: "Pulse (>100 or <50 bpm)",
    temperature_c_out_of_range: "Temp (>38.0 or <35.5 °C)",
    medication_non_adherence: "Medication Adherence = No",
    manual_followup_requested: "Manual Follow-Up Flag"
  };
  return map[code] || code;
}

export function generatePostVisitSummaries(visit, beneficiary, visitor) {
  if (!visit) return { whatsapp: "", emailSubject: "", emailBody: "" };
  const parentName = beneficiary?.full_name || "Parent";
  const ward = beneficiary?.bharatpur_ward ? `Bharatpur Ward ${beneficiary.bharatpur_ward}` : "Bharatpur Core";
  const visitorLine = visitor
    ? `${visitor.full_name} (${visitor.licensing_council} ${visitor.council_registration_number})`
    : "Assigned Care Visitor";
  const tempC = visit.temp_c ?? fahrenheitToCelsius(visit.temp_f_input);
  const visitedAt = new Date(visit.created_at || Date.now()).toLocaleString("en-GB", {
    dateStyle: "medium",
    timeStyle: "short"
  });
  const rbsLine = visit.rbs_mg_dl ? `RBS: ${visit.rbs_mg_dl} mg/dL` : "RBS: Not recorded";
  const flagLine = visit.is_flagged
    ? `Escalation: FLAGGED (${(visit.flag_reasons || []).map(formatFlagReasonLabel).join("; ")}) -> ${visit.flag_resolved ? "Resolved by RN Supervisor" : "Pending RN Review"}`
    : "Escalation: All routine parameters within monitoring thresholds";

  const whatsapp = [
    `*[Herchah Check-In] ${parentName} (${ward})*`,
    `Time: ${visitedAt}`,
    `Care Visitor: ${visitorLine}`,
    `BP: ${visit.systolic_bp}/${visit.diastolic_bp} mmHg | Pulse: ${visit.pulse_bpm} bpm | Temp: ${tempC} °C (${visit.temp_f_input} °F)`,
    `${rbsLine} | Medicines Taken: ${visit.medication_adherence ? "Yes" : "No"}`,
    `Notes: ${visit.mood_notes || "Routine visit completed."}`,
    flagLine
  ].join("\n");

  const emailSubject = `[Herchah] ${parentName} Check-In Update (${visitedAt}) — ${visit.is_flagged ? "Supervisor Escalation Triggered" : "Routine Checks Steady"}`;
  const emailBody = whatsapp + "\n\nNotice: Monitoring & deterministic escalation only (no AI score or diagnosis; pending RN advisor sign-off).";
  return { whatsapp, emailSubject, emailBody };
}

export async function compressVisitPhoto(file, maxWidth = 1280, quality = 0.75) {
  if (!file || !file.type.startsWith("image/")) throw new Error("Select a valid image file.");
  const originalKb = Math.round((file.size / 1024) * 10) / 10;

  const img = await new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const el = new Image();
    el.onload = () => { URL.revokeObjectURL(url); resolve(el); };
    el.onerror = () => { URL.revokeObjectURL(url); reject(new Error("Could not decode image.")); };
    el.src = url;
  });

  const scale = img.naturalWidth > maxWidth ? maxWidth / img.naturalWidth : 1;
  const w = Math.max(1, Math.round(img.naturalWidth * scale));
  const h = Math.max(1, Math.round(img.naturalHeight * scale));

  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  canvas.getContext("2d").drawImage(img, 0, 0, w, h);

  const blob = await new Promise((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("JPEG compression failed."))), "image/jpeg", quality);
  });
  const compressedKb = Math.round((blob.size / 1024) * 10) / 10;
  const dataUrlPreview = await new Promise((resolve) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.readAsDataURL(blob);
  });

  return { blob, width: w, height: h, originalKb, compressedKb, dataUrlPreview };
}

export function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
