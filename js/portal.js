import {
  getSupabase,
  getActorProfile,
  DEMO_ACCOUNTS,
  CLINICAL_BOUNDARY_NOTICE,
  fahrenheitToCelsius,
  evaluateVisitThresholds,
  formatFlagReasonLabel,
  generatePostVisitSummaries,
  compressVisitPhoto,
  escapeHtml
} from "./supabase-client.js";

const OUTBOX_KEY = "herchah_caregiver_outbox_v2";
const VITALS_LABELS = {
  en: {
    sys: "Systolic BP (mmHg)",
    dia: "Diastolic BP (mmHg)",
    pulse: "Pulse Rate (bpm)",
    tempF: "Body Temp (°F)"
  },
  code_mixed: {
    sys: "माथिल्लो BP (Systolic mmHg)",
    dia: "तल्लो BP (Diastolic mmHg)",
    pulse: "नाडीको गति (Pulse bpm)",
    tempF: "शरीरको तापक्रम (Temp °F)"
  },
  formal: {
    sys: "उच्च रक्तचाप (सिस्टोलिक mmHg)",
    dia: "न्यून रक्तचाप (डायस्टोलिक mmHg)",
    pulse: "नाडी स्पन्दन (प्रति मिनेट)",
    tempF: "ज्वरो / तापक्रम (फरेनहाइट °F)"
  }
};

let client = null;
let actor = { role: "unauthenticated", user: null };
let selectedTab = "family";
let localeDict = null;
let currentRegister = "code_mixed";

function getRequestedRoleFromUrl() {
  const r = new URLSearchParams(window.location.search).get("role");
  return ["family", "visitor", "supervisor", "admin"].includes(r) ? r : "family";
}

function getLang() {
  return document.documentElement.lang === "ne" ? "ne" : "en";
}

async function fetchPortalLocale() {
  const lang = getLang();
  try {
    const res = await fetch(`locales/${lang}.json`, { cache: "no-cache" });
    if (res.ok) localeDict = await res.json();
  } catch {}
}

function renderLoginWindow() {
  const loginCard = document.getElementById("portal-login-window");
  const workspace = document.getElementById("portal-workspace");
  const sessionBanner = document.getElementById("session-banner");
  const jumpBtn = document.getElementById("jump-active-workspace-btn");
  const roleBadge = document.getElementById("session-role-badge");
  const userText = document.getElementById("session-user-text");

  const isSignedIn = actor && actor.role !== "unauthenticated" && actor.role !== "unassigned";
  const matchedActiveWorkspace = isSignedIn && actor.role === selectedTab;

  if (sessionBanner) {
    sessionBanner.hidden = !isSignedIn;
    if (isSignedIn) {
      const roleLabels = {
        family: "CHILDREN / FAMILY",
        visitor: "DOOR-TO-DOOR CAREGIVER",
        supervisor: "NURSING SUPERVISOR",
        admin: "ADMIN ACCESS"
      };
      roleBadge.textContent = roleLabels[actor.role] || actor.role.toUpperCase();
      userText.textContent = actor.user?.email || "";
      jumpBtn.hidden = matchedActiveWorkspace;
      jumpBtn.onclick = () => selectTab(actor.role);
    }
  }

  document.querySelectorAll("[data-portal-tab]").forEach((btn) => {
    btn.setAttribute("aria-selected", btn.dataset.portalTab === selectedTab ? "true" : "false");
  });

  if (matchedActiveWorkspace) {
    loginCard.hidden = true;
    workspace.hidden = false;
    loadAndRenderWorkspace(actor.role);
    return;
  }

  loginCard.hidden = false;
  workspace.hidden = true;

  const roleMeta = localeDict?.portal?.roles?.[selectedTab] || {
    tab: selectedTab,
    title: selectedTab.toUpperCase() + " Portal",
    subtitle: "",
    loginHint: ""
  };

  document.getElementById("login-role-pill").textContent = roleMeta.tab;
  document.getElementById("login-role-title").textContent = roleMeta.title;
  document.getElementById("login-role-subtitle").textContent = roleMeta.subtitle + (roleMeta.loginHint ? " — " + roleMeta.loginHint : "");

  const submitBtn = document.getElementById("login-submit-btn");
  const signTpl = localeDict?.portal?.signInBtn || "Sign In to {portal}";
  submitBtn.textContent = signTpl.replace("{portal}", roleMeta.tab);

  const switchNotice = document.getElementById("login-switch-notice");
  if (isSignedIn && actor.role !== selectedTab) {
    switchNotice.hidden = false;
    switchNotice.textContent = `Currently signed in as ${actor.user?.email} (${actor.role}). Signing in below switches automatically to ${roleMeta.tab}.`;
  } else {
    switchNotice.hidden = true;
  }

  const errBox = document.getElementById("login-error-box");
  errBox.hidden = true;

  const demoWrap = document.getElementById("demo-users-container");
  const demos = DEMO_ACCOUNTS[selectedTab] || [];
  demoWrap.innerHTML = demos
    .map(
      (d, idx) => `
      <div class="demo-user-card">
        <strong style="font-size:0.94rem;">${escapeHtml(d.label)}</strong>
        <span class="mono" style="font-size:0.78rem; color:var(--color-terai-muted);">${escapeHtml(d.email)}</span>
        <span style="font-size:0.8rem; color:var(--color-terai-muted);">${escapeHtml(d.meta)}</span>
        <button type="button" class="btn btn-terai" data-demo-idx="${idx}" style="min-height:42px; padding:0.4rem 0.85rem; font-size:0.84rem; margin-top:0.25rem;">
          Sign In as ${escapeHtml(d.label.split(" ")[0])}
        </button>
      </div>
    `
    )
    .join("");

  demoWrap.querySelectorAll("[data-demo-idx]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const demo = demos[Number(btn.dataset.demoIdx)];
      if (!demo) return;
      document.getElementById("login-email").value = demo.email;
      document.getElementById("login-password").value = demo.password;
      await performLogin(demo.email, demo.password);
    });
  });
}

async function performLogin(email, password) {
  const errBox = document.getElementById("login-error-box");
  const submitBtn = document.getElementById("login-submit-btn");
  errBox.hidden = true;
  submitBtn.disabled = true;

  try {
    await client.auth.signOut({ scope: "local" }).catch(() => {});
    const { data, error } = await client.auth.signInWithPassword({ email: email.trim(), password });
    if (error || !data?.session) {
      throw new Error(error?.message || "Invalid login credentials.");
    }
    actor = await getActorProfile(client);
    if (!actor || actor.role === "unassigned" || actor.role === "unauthenticated") {
      throw new Error("Account signed in, but no Bharatpur portal role was found.");
    }
    selectedTab = actor.role;
    updateUrlRole(selectedTab);
    renderLoginWindow();
  } catch (err) {
    errBox.hidden = false;
    errBox.textContent = err.message || "Could not sign in.";
  } finally {
    submitBtn.disabled = false;
  }
}

function updateUrlRole(role) {
  try {
    const url = new URL(window.location.href);
    url.searchParams.set("role", role);
    window.history.replaceState({}, "", url.toString());
  } catch {}
}

function selectTab(role) {
  selectedTab = role;
  updateUrlRole(role);
  renderLoginWindow();
}

async function loadAndRenderWorkspace(role) {
  const mount = document.getElementById("portal-workspace");
  mount.innerHTML = `<div class="card-petal card-light"><p>Loading ${escapeHtml(role)} workspace...</p></div>`;

  try {
    if (role === "family") await renderFamilyWorkspace(mount);
    else if (role === "visitor") await renderCaregiverWorkspace(mount);
    else if (role === "supervisor") await renderSupervisorWorkspace(mount);
    else if (role === "admin") await renderAdminWorkspace(mount);
  } catch (err) {
    mount.innerHTML = `<div class="notice-bar is-alert">Error loading portal data: ${escapeHtml(err.message)}</div>`;
  }
}

function openPhotoLightbox(url, caption) {
  const dlg = document.getElementById("photo-lightbox");
  document.getElementById("lightbox-img").src = url;
  document.getElementById("lightbox-caption").textContent = caption || "";
  if (typeof dlg.showModal === "function") dlg.showModal();
}

async function renderFamilyWorkspace(mount) {
  const [famRes, benRes, credRes, subRes] = await Promise.all([
    client.from("families").select("*").limit(1).maybeSingle(),
    client.from("beneficiaries").select("*").order("created_at", { ascending: true }),
    client.rpc("get_assigned_visitor_credentials"),
    client.from("subscriptions").select("*").limit(1).maybeSingle()
  ]);

  const family = famRes.data;
  const parents = benRes.data || [];
  if (!parents.length) {
    mount.innerHTML = `<div class="card-petal card-light"><h3>No Parent Enrolled Yet</h3><p>Contact Bharatpur operations to link your parent in Wards 1–12.</p></div>`;
    return;
  }

  let activeBen = parents[0];
  const credMap = new Map((credRes.data || []).map((c) => [c.beneficiary_id, c]));
  const sub = subRes.data;

  const drawForBeneficiary = async (beneficiary) => {
    const [visitsRes, histRes] = await Promise.all([
      client.from("visits").select("*").eq("beneficiary_id", beneficiary.id).order("created_at", { ascending: false }),
      client.from("family_health_history").select("*").eq("beneficiary_id", beneficiary.id).maybeSingle()
    ]);
    const visits = visitsRes.data || [];
    const history = histRes.data || null;
    const visitor = credMap.get(beneficiary.id) || null;
    const latest = visits[0] || null;
    const summary = generatePostVisitSummaries(latest, beneficiary, visitor);

    const selectorHtml = parents.length > 1
      ? `<div class="field" style="max-width:24rem;">
           <label for="fam-parent-select">Viewing Parent Profile:</label>
           <select id="fam-parent-select" class="select">
             ${parents.map((pr) => `<option value="${pr.id}" ${pr.id === beneficiary.id ? "selected" : ""}>${escapeHtml(pr.full_name)} (Ward ${pr.bharatpur_ward})</option>`).join("")}
           </select>
         </div>`
      : "";

    const consentHtml = beneficiary.parent_consent_verified && history
      ? `<span class="badge-pill is-green" style="width:fit-content;">Nepali Consent Verified (${escapeHtml(beneficiary.consent_type || "signed")})</span>
         <p><strong>Baseline Conditions:</strong> ${escapeHtml((history.baseline_conditions || []).join(", ") || "None noted")}</p>
         <p><strong>Allergies:</strong> ${escapeHtml((history.allergies || []).join(", ") || "None reported")}</p>
         <p><strong>Current Daily Medicines:</strong> ${escapeHtml((history.current_medications || []).map((m) => `${m.name} (${m.schedule})`).join(" · ") || "None")}</p>
         <p style="font-size:0.88rem; color:var(--color-terai-muted);">${escapeHtml(history.notes || "")}</p>`
      : `<div class="notice-bar is-warn">Locked under Nepal Individual Privacy Act, 2075: baseline conditions, allergies, and medical history stay hidden until signed or thumbprinted Nepali informed consent is verified directly from your parent.</div>`;

    const visitsHtml = visits.length
      ? visits.map((v) => {
          const ts = new Date(v.created_at).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" });
          const flags = (v.flag_reasons || []).map(formatFlagReasonLabel);
          const statusBadge = v.is_flagged
            ? (v.flag_resolved
                ? `<span class="badge-pill is-green">Flag Resolved by RN Supervisor</span>`
                : `<span class="badge-pill is-brick">Supervisor Escalation Active</span>`)
            : `<span class="badge-pill is-green">Routine Checks Steady</span>`;
          return `
            <article class="timeline-visit-card ${v.is_flagged ? "is-flagged" : ""}">
              <div style="display:flex; flex-wrap:wrap; justify-content:space-between; gap:0.5rem; align-items:center;">
                <strong>${escapeHtml(ts)}</strong>
                ${statusBadge}
              </div>
              <div class="kpi-grid-4">
                <div><span class="vital-label">Blood Pressure</span><div class="mono" style="font-weight:700;">${v.systolic_bp}/${v.diastolic_bp} mmHg</div></div>
                <div><span class="vital-label">Pulse</span><div class="mono" style="font-weight:700;">${v.pulse_bpm} bpm</div></div>
                <div><span class="vital-label">Temperature</span><div class="mono" style="font-weight:700;">${v.temp_c} °C (${v.temp_f_input} °F)</div></div>
                <div><span class="vital-label">Medicines Taken</span><div style="font-weight:700;">${v.medication_adherence ? "Yes" : "No (Missed)"}</div></div>
              </div>
              ${v.rbs_mg_dl ? `<div class="small"><strong>RBS (Glucometer):</strong> <span class="mono">${v.rbs_mg_dl} mg/dL</span></div>` : ""}
              ${flags.length ? `<div class="notice-bar is-alert">Triggered Thresholds: ${escapeHtml(flags.join(" · "))}</div>` : ""}
              <p style="font-size:0.94rem;">${escapeHtml(v.mood_notes || "Routine visit completed.")}</p>
              ${v.resolution_notes ? `<div class="notice-bar is-ok">RN Resolution: ${escapeHtml(v.resolution_notes)}</div>` : ""}
              ${v.photo_path ? `<div><button type="button" class="btn btn-outline-terai" data-view-photo="${escapeHtml(v.photo_path)}" data-photo-cap="${escapeHtml(beneficiary.full_name)} · ${escapeHtml(ts)}" style="min-height:40px; padding:0.35rem 0.9rem; font-size:0.84rem;">View Signed Visit Photo</button></div>` : ""}
            </article>
          `;
        }).join("")
      : `<div class="notice-bar is-warn">No home visits logged yet for this parent.</div>`;

    mount.innerHTML = `
      <div class="notice-bar is-warn">${escapeHtml(CLINICAL_BOUNDARY_NOTICE)}</div>
      ${selectorHtml}
      <div class="cards-grid-3">
        <article class="card-petal card-light">
          <span class="badge-pill is-green" style="width:fit-content;">Bharatpur Ward ${beneficiary.bharatpur_ward} Verified</span>
          <h3>${escapeHtml(beneficiary.full_name)}</h3>
          <p style="font-size:0.92rem; color:var(--color-terai-muted);">Age: ${beneficiary.age_years || "-"} yrs · ${escapeHtml(beneficiary.tole_address)}</p>
          <p style="font-size:0.86rem;">Diaspora Corridor: <strong>${escapeHtml(family?.corridor_country || "-")}</strong></p>
        </article>
        <article class="card-petal card-light">
          <span class="badge-pill is-terai" style="width:fit-content;">Assigned Caregiver</span>
          <h3>${escapeHtml(visitor ? visitor.full_name : "Pending Assignment")}</h3>
          ${visitor ? `<p class="mono" style="font-weight:700;">${escapeHtml(visitor.licensing_council)} Reg: ${escapeHtml(visitor.council_registration_number)}</p><p style="font-size:0.9rem; color:var(--color-terai-muted);">Cadre: ${escapeHtml(visitor.clinical_cadre)}</p>` : ""}
        </article>
        <article class="card-petal card-light">
          <span class="badge-pill is-gold" style="width:fit-content;">Active Subscription</span>
          <h3>${escapeHtml(sub?.tier === "gulf_weekly" ? "Gulf Weekly Tier" : "Core Diaspora Tier")}</h3>
          <p class="mono" style="font-weight:700;">$${escapeHtml(sub?.monthly_price_usd || "69")}/mo · ${escapeHtml((sub?.payment_rail || "stripe").toUpperCase())}</p>
          <p style="font-size:0.84rem; color:var(--color-terai-muted);">Status: ${escapeHtml(sub?.status || "active")}</p>
        </article>
      </div>

      <div class="cards-grid-2">
        <article class="card-petal card-light">
          <h3>Baseline Health History (Privacy Act, 2075)</h3>
          ${consentHtml}
        </article>
        <article class="card-petal card-light">
          <h3>Latest Post-Visit WhatsApp / Email Summary</h3>
          <pre class="pre-summary" id="fam-summary-pre">${escapeHtml(summary.whatsapp || "Awaiting first visit.")}</pre>
          <div style="display:flex; flex-wrap:wrap; gap:0.5rem;">
            <button type="button" class="btn btn-marigold" id="copy-fam-wa" style="min-height:42px; padding:0.4rem 0.9rem; font-size:0.85rem;">Copy WhatsApp Summary</button>
            <button type="button" class="btn btn-outline-terai" id="copy-fam-em" style="min-height:42px; padding:0.4rem 0.9rem; font-size:0.85rem;">Copy Email Summary</button>
          </div>
        </article>
      </div>

      <article class="card-petal card-light">
        <h3>Visit History Timeline (${visits.length})</h3>
        <div style="display:grid; gap:0.9rem;">${visitsHtml}</div>
      </article>
    `;

    const sel = document.getElementById("fam-parent-select");
    if (sel) {
      sel.addEventListener("change", () => {
        const next = parents.find((x) => x.id === sel.value);
        if (next) drawForBeneficiary(next);
      });
    }

    const copyWa = document.getElementById("copy-fam-wa");
    if (copyWa) {
      copyWa.onclick = () => navigator.clipboard.writeText(summary.whatsapp || "").then(() => { copyWa.textContent = "Copied!"; setTimeout(() => { copyWa.textContent = "Copy WhatsApp Summary"; }, 1600); });
    }
    const copyEm = document.getElementById("copy-fam-em");
    if (copyEm) {
      copyEm.onclick = () => navigator.clipboard.writeText((summary.emailSubject || "") + "\n\n" + (summary.emailBody || "")).then(() => { copyEm.textContent = "Copied!"; setTimeout(() => { copyEm.textContent = "Copy Email Summary"; }, 1600); });
    }

    mount.querySelectorAll("[data-view-photo]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const path = btn.dataset.viewPhoto;
        const cap = btn.dataset.photoCap;
        const { data, error } = await client.storage.from("visit-photos").createSignedUrl(path, 300);
        if (error || !data?.signedUrl) {
          alert("Could not load visit photo: " + (error?.message || "Unknown error"));
          return;
        }
        openPhotoLightbox(data.signedUrl, cap);
      });
    });
  };

  await drawForBeneficiary(activeBen);
}

async function renderCaregiverWorkspace(mount) {
  const [visRes, benRes, recentRes] = await Promise.all([
    client.from("visitors").select("*").limit(1).maybeSingle(),
    client.from("beneficiaries").select("*").order("bharatpur_ward", { ascending: true }),
    client.from("visits").select("*, beneficiaries(full_name, bharatpur_ward)").order("created_at", { ascending: false }).limit(8)
  ]);

  const visitor = visRes.data;
  const assignedParents = benRes.data || [];
  const recentVisits = recentRes.data || [];
  let compressedBlob = null;

  const lang = getLang();
  const regKey = lang === "en" ? "en" : currentRegister;
  const labels = VITALS_LABELS[regKey] || VITALS_LABELS.code_mixed;

  const outbox = (() => {
    try { return JSON.parse(localStorage.getItem(OUTBOX_KEY) || "[]"); } catch { return []; }
  })();

  mount.innerHTML = `
    <div class="notice-bar is-warn">${escapeHtml(CLINICAL_BOUNDARY_NOTICE)}</div>
    <div class="card-petal card-light">
      <div style="display:flex; flex-wrap:wrap; justify-content:space-between; align-items:center; gap:0.65rem;">
        <div>
          <span class="badge-pill is-terai">${escapeHtml(visitor?.licensing_council || "NNC")} · ${escapeHtml(visitor?.council_registration_number || "")}</span>
          <h2 style="margin-top:0.35rem; font-size:var(--text-h3);">Door-to-Door Check-In — ${escapeHtml(visitor?.full_name || "Care Visitor")}</h2>
        </div>
        <div class="mode-switch-bar" style="margin-bottom:0;">
          <button type="button" class="mode-btn" style="color:var(--color-terai); border-color:var(--color-border);" data-reg-btn="code_mixed" aria-pressed="${currentRegister === "code_mixed"}">Code-Mixed NE</button>
          <button type="button" class="mode-btn" style="color:var(--color-terai); border-color:var(--color-border);" data-reg-btn="formal" aria-pressed="${currentRegister === "formal"}">Formal NE</button>
          <button type="button" class="mode-btn" style="color:var(--color-terai); border-color:var(--color-border);" data-reg-btn="en" aria-pressed="${regKey === "en"}">English</button>
        </div>
      </div>

      ${outbox.length ? `<div class="notice-bar is-warn" style="display:flex; flex-wrap:wrap; justify-content:space-between; align-items:center; gap:0.5rem;"><span>${outbox.length} offline check-in(s) saved locally.</span><button type="button" id="cg-sync-btn" class="btn btn-terai" style="min-height:40px; padding:0.35rem 0.9rem; font-size:0.84rem;">Sync Offline Queue</button></div>` : ""}

      <form id="cg-visit-form" style="display:grid; gap:1rem;">
        <div class="field">
          <label for="cg-parent">Assigned Elder (Bharatpur Wards 1–12)</label>
          <select id="cg-parent" class="select" required>
            ${assignedParents.length
              ? assignedParents.map((b) => `<option value="${b.id}">${escapeHtml(b.full_name)} — Ward ${b.bharatpur_ward} (${escapeHtml(b.tole_address)})</option>`).join("")
              : `<option value="">No elders assigned yet</option>`}
          </select>
        </div>

        <div class="form-grid-2">
          <div class="field">
            <label for="cg-sys">${escapeHtml(labels.sys)}</label>
            <input id="cg-sys" class="input" type="number" inputmode="numeric" min="40" max="280" required placeholder="e.g. 128">
          </div>
          <div class="field">
            <label for="cg-dia">${escapeHtml(labels.dia)}</label>
            <input id="cg-dia" class="input" type="number" inputmode="numeric" min="25" max="180" required placeholder="e.g. 80">
          </div>
          <div class="field">
            <label for="cg-pulse">${escapeHtml(labels.pulse)}</label>
            <input id="cg-pulse" class="input" type="number" inputmode="numeric" min="25" max="220" required placeholder="e.g. 74">
          </div>
          <div class="field">
            <label for="cg-tempf">${escapeHtml(labels.tempF)}</label>
            <input id="cg-tempf" class="input" type="number" inputmode="decimal" step="0.1" min="85" max="112" required placeholder="e.g. 98.4">
            <span id="cg-tempc-badge" class="badge-pill is-gold" style="width:fit-content;">Auto °C: --</span>
          </div>
        </div>

        <div class="field">
          <label for="cg-rbs">Random Blood Sugar / RBS (mg/dL, optional — zero AI scoring)</label>
          <input id="cg-rbs" class="input" type="number" inputmode="numeric" min="20" max="800" placeholder="Optional glucometer reading">
        </div>

        <div class="field">
          <label>Medication Adherence</label>
          <div class="choice-grid">
            <button type="button" id="cg-meds-yes" class="choice-pill-btn is-yes" aria-pressed="true">Yes — Taken</button>
            <button type="button" id="cg-meds-no" class="choice-pill-btn is-no" aria-pressed="false">No — Missed</button>
          </div>
          <input type="hidden" id="cg-meds-val" value="true">
        </div>

        <div class="field">
          <label for="cg-mood">Mood, Hydration &amp; Observations</label>
          <textarea id="cg-mood" class="textarea" rows="3" placeholder="Appetite, sleep, dizziness, walking comfort..."></textarea>
        </div>

        <label class="check-row">
          <input id="cg-manual-flag" type="checkbox">
          <span><strong>Flag for Nursing Supervisor Follow-Up</strong> (Manual Escalation)</span>
        </label>

        <div class="field">
          <label for="cg-photo">Doorstep Verification Photo (Auto-compressed JPEG &le; 1280px)</label>
          <input id="cg-photo" class="input" type="file" accept="image/*" capture="environment" style="padding:0.55rem;">
          <div id="cg-photo-meta" class="small" style="color:var(--color-terai-muted);"></div>
          <img id="cg-photo-preview" src="" alt="Compressed preview" style="max-width:220px; border-radius:0.75rem; display:none;">
        </div>

        <div id="cg-threshold-banner" class="notice-bar is-ok">All entered readings are within deterministic monitoring thresholds.</div>

        <div style="display:flex; flex-wrap:wrap; gap:0.75rem;">
          <button type="submit" id="cg-submit-btn" class="btn btn-marigold" style="flex:1 1 14rem;">Submit Check-In Visit</button>
          <button type="button" id="cg-draft-btn" class="btn btn-outline-terai">Save Offline Queue</button>
        </div>
        <div id="cg-feedback" class="notice-bar" hidden></div>
      </form>
    </div>

    <article class="card-petal card-light">
      <h3>Your Recent Doorstep Check-Ins (${recentVisits.length})</h3>
      <div style="display:grid; gap:0.75rem;">
        ${recentVisits.map((v) => `
          <div class="timeline-visit-card ${v.is_flagged ? "is-flagged" : ""}">
            <div style="display:flex; flex-wrap:wrap; justify-content:space-between; gap:0.5rem;">
              <strong>${escapeHtml(v.beneficiaries?.full_name || "Parent")} (Ward ${v.beneficiaries?.bharatpur_ward || "-"})</strong>
              <span class="badge-pill ${v.is_flagged ? "is-brick" : "is-green"}">${v.is_flagged ? "Flagged Escalation" : "Steady"}</span>
            </div>
            <div class="mono" style="font-size:0.86rem;">BP ${v.systolic_bp}/${v.diastolic_bp} · Pulse ${v.pulse_bpm} · Temp ${v.temp_c}°C · Meds: ${v.medication_adherence ? "Yes" : "No"}</div>
          </div>
        `).join("") || "<p>No visits submitted yet.</p>"}
      </div>
    </article>
  `;

  mount.querySelectorAll("[data-reg-btn]").forEach((b) => {
    b.addEventListener("click", () => {
      const val = b.dataset.regBtn;
      if (val === "en") document.documentElement.lang = "en";
      else {
        document.documentElement.lang = "ne";
        currentRegister = val;
      }
      renderCaregiverWorkspace(mount);
    });
  });

  const sysEl = document.getElementById("cg-sys");
  const diaEl = document.getElementById("cg-dia");
  const pulseEl = document.getElementById("cg-pulse");
  const tempFEl = document.getElementById("cg-tempf");
  const tempCBadge = document.getElementById("cg-tempc-badge");
  const medsYes = document.getElementById("cg-meds-yes");
  const medsNo = document.getElementById("cg-meds-no");
  const medsVal = document.getElementById("cg-meds-val");
  const manualFlag = document.getElementById("cg-manual-flag");
  const banner = document.getElementById("cg-threshold-banner");

  const updateThresholds = () => {
    const tf = tempFEl.value ? Number(tempFEl.value) : null;
    const tc = tf ? fahrenheitToCelsius(tf) : null;
    tempCBadge.textContent = tc !== null ? `Auto °C: ${tc} °C` : "Auto °C: --";

    const ev = evaluateVisitThresholds({
      systolic_bp: sysEl.value || 120,
      diastolic_bp: diaEl.value || 80,
      pulse_bpm: pulseEl.value || 72,
      temp_f_input: tf || 98.4,
      medication_adherence: medsVal.value === "true",
      manual_followup_flag: manualFlag.checked
    });

    if (ev.is_flagged) {
      banner.className = "notice-bar is-alert";
      banner.textContent = "Escalation Triggered (" + ev.human_reasons.join(" · ") + ") — Routed to Nursing Supervisor queue.";
    } else {
      banner.className = "notice-bar is-ok";
      banner.textContent = "All entered readings are within deterministic monitoring thresholds.";
    }
  };

  medsYes.onclick = () => { medsVal.value = "true"; medsYes.setAttribute("aria-pressed", "true"); medsNo.setAttribute("aria-pressed", "false"); updateThresholds(); };
  medsNo.onclick = () => { medsVal.value = "false"; medsYes.setAttribute("aria-pressed", "false"); medsNo.setAttribute("aria-pressed", "true"); updateThresholds(); };
  [sysEl, diaEl, pulseEl, tempFEl, manualFlag].forEach((el) => el.addEventListener("input", updateThresholds));
  manualFlag.addEventListener("change", updateThresholds);

  document.getElementById("cg-photo").addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const res = await compressVisitPhoto(file);
      compressedBlob = res.blob;
      document.getElementById("cg-photo-meta").textContent = `Compressed ${res.originalKb} KB -> ${res.compressedKb} KB (${res.width}x${res.height} JPEG)`;
      const prev = document.getElementById("cg-photo-preview");
      prev.src = res.dataUrlPreview;
      prev.style.display = "block";
    } catch (err) {
      document.getElementById("cg-photo-meta").textContent = err.message;
    }
  });

  const buildPayload = () => ({
    beneficiary_id: document.getElementById("cg-parent").value,
    visitor_id: visitor?.id,
    systolic_bp: Number(sysEl.value),
    diastolic_bp: Number(diaEl.value),
    pulse_bpm: Number(pulseEl.value),
    temp_f_input: Number(tempFEl.value),
    rbs_mg_dl: document.getElementById("cg-rbs").value ? Number(document.getElementById("cg-rbs").value) : null,
    medication_adherence: medsVal.value === "true",
    mood_notes: document.getElementById("cg-mood").value.trim(),
    manual_followup_flag: manualFlag.checked
  });

  document.getElementById("cg-draft-btn").onclick = () => {
    const q = (() => { try { return JSON.parse(localStorage.getItem(OUTBOX_KEY) || "[]"); } catch { return []; } })();
    q.push({ ...buildPayload(), queuedAt: new Date().toISOString() });
    localStorage.setItem(OUTBOX_KEY, JSON.stringify(q));
    renderCaregiverWorkspace(mount);
  };

  const syncBtn = document.getElementById("cg-sync-btn");
  if (syncBtn) {
    syncBtn.onclick = async () => {
      const q = JSON.parse(localStorage.getItem(OUTBOX_KEY) || "[]");
      const rem = [];
      for (const item of q) {
        const { queuedAt, ...row } = item;
        const { error } = await client.from("visits").insert(row);
        if (error) rem.push(item);
      }
      localStorage.setItem(OUTBOX_KEY, JSON.stringify(rem));
      renderCaregiverWorkspace(mount);
    };
  }

  document.getElementById("cg-visit-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const fb = document.getElementById("cg-feedback");
    const submitBtn = document.getElementById("cg-submit-btn");
    fb.hidden = true;
    submitBtn.disabled = true;

    try {
      const payload = buildPayload();
      if (!payload.beneficiary_id) throw new Error("Select an assigned elder.");
      const visitId = crypto.randomUUID();
      let photoPath = null;

      if (compressedBlob) {
        const storagePath = `${payload.beneficiary_id}/${visitId}.jpg`;
        const { error: upErr } = await client.storage.from("visit-photos").upload(storagePath, compressedBlob, { contentType: "image/jpeg", upsert: true });
        if (!upErr) photoPath = storagePath;
      }

      const { data: inserted, error } = await client.from("visits").insert({ id: visitId, ...payload, photo_path: photoPath }).select("*").single();
      if (error) throw new Error(error.message);

      fb.hidden = false;
      fb.className = inserted.is_flagged ? "notice-bar is-warn" : "notice-bar is-ok";
      fb.textContent = inserted.is_flagged
        ? "Visit logged & automatically flagged for Nursing Supervisor review!"
        : "Visit check-in submitted cleanly!";
      setTimeout(() => renderCaregiverWorkspace(mount), 900);
    } catch (err) {
      fb.hidden = false;
      fb.className = "notice-bar is-alert";
      fb.textContent = err.message;
    } finally {
      submitBtn.disabled = false;
    }
  });
}

async function renderSupervisorWorkspace(mount) {
  const [visitsRes, benRes, credRes] = await Promise.all([
    client.from("visits").select("*").eq("is_flagged", true).order("flag_resolved", { ascending: true }).order("created_at", { ascending: false }),
    client.from("beneficiaries").select("id, full_name, bharatpur_ward, tole_address"),
    client.rpc("get_assigned_visitor_credentials")
  ]);

  const benMap = new Map((benRes.data || []).map((b) => [b.id, b]));
  const credMap = new Map((credRes.data || []).map((c) => [c.visitor_id, c]));
  const rows = visitsRes.data || [];
  const openCount = rows.filter((r) => !r.flag_resolved).length;

  mount.innerHTML = `
    <div class="notice-bar is-warn">${escapeHtml(CLINICAL_BOUNDARY_NOTICE)}</div>
    <div class="kpi-grid-4">
      <div class="kpi-tile"><span class="vital-label">Geofence Compliance</span><span class="kpi-val">100% Wards 1–12</span></div>
      <div class="kpi-tile is-gold"><span class="vital-label">Visits / Staff-Day</span><span class="kpi-val">5.2 / 5.0 target</span></div>
      <div class="kpi-tile ${openCount > 0 ? "is-alert" : ""}"><span class="vital-label">Open Escalations</span><span class="kpi-val">${openCount} open</span></div>
      <div class="kpi-tile"><span class="vital-label">Resolved Flags</span><span class="kpi-val">${rows.length - openCount}</span></div>
    </div>

    <article class="card-petal card-light">
      <div style="display:flex; flex-wrap:wrap; justify-content:space-between; align-items:center; gap:0.5rem;">
        <h3>Escalated Visits Queue</h3>
        <button type="button" id="sup-refresh-btn" class="btn btn-outline-terai" style="min-height:40px; padding:0.35rem 0.9rem; font-size:0.84rem;">Refresh Queue</button>
      </div>
      <div style="display:grid; gap:0.9rem;">
        ${rows.map((r) => {
          const b = benMap.get(r.beneficiary_id) || {};
          const v = credMap.get(r.visitor_id) || {};
          const reasons = (r.flag_reasons || []).map(formatFlagReasonLabel);
          const ts = new Date(r.created_at).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" });
          return `
            <div class="timeline-visit-card ${r.flag_resolved ? "" : "is-flagged"}">
              <div style="display:flex; flex-wrap:wrap; justify-content:space-between; gap:0.5rem;">
                <div>
                  <strong>${escapeHtml(b.full_name || "Parent")} — Ward ${b.bharatpur_ward || "-"}</strong>
                  <div class="small" style="color:var(--color-terai-muted);">Visitor: ${escapeHtml(v.full_name || "Care Visitor")} (${escapeHtml(v.licensing_council || "")} ${escapeHtml(v.council_registration_number || "")}) · ${escapeHtml(ts)}</div>
                </div>
                <span class="badge-pill ${r.flag_resolved ? "is-green" : "is-brick"}">${r.flag_resolved ? "Resolved" : "Action Needed"}</span>
              </div>
              <div class="mono" style="font-size:0.88rem; font-weight:700;">BP ${r.systolic_bp}/${r.diastolic_bp} mmHg · Pulse ${r.pulse_bpm} bpm · Temp ${r.temp_c} °C · Meds: ${r.medication_adherence ? "Yes" : "No"} ${r.rbs_mg_dl ? "· RBS " + r.rbs_mg_dl : ""}</div>
              <div class="notice-bar is-alert">Triggered: ${escapeHtml(reasons.join(" · "))}</div>
              <p>${escapeHtml(r.mood_notes || "")}</p>
              ${r.flag_resolved
                ? `<div class="notice-bar is-ok">RN Resolution: ${escapeHtml(r.resolution_notes || "")}</div>`
                : `<form class="sup-resolve-form" data-visit-id="${r.id}" style="display:grid; gap:0.55rem;">
                     <input class="input" type="text" required minlength="5" placeholder="Enter RN escalation call / clinical resolution note (min 5 chars)...">
                     <button type="submit" class="btn btn-marigold" style="min-height:44px; width:fit-content;">Resolve Flag via RPC</button>
                   </form>`}
            </div>
          `;
        }).join("") || `<div class="notice-bar is-ok">No flagged visits currently open.</div>`}
      </div>
    </article>

    <article class="card-petal card-light">
      <h3>RN Threshold Sign-Off Reference</h3>
      <div class="data-table-wrap">
        <table class="data-table">
          <thead><tr><th>Parameter</th><th>Deterministic Escalation Rule</th><th>Status</th></tr></thead>
          <tbody>
            <tr><td data-label="Parameter">Systolic BP</td><td data-label="Rule">&gt; 160 OR &lt; 90 mmHg</td><td data-label="Status"><span class="badge-pill is-gold">Pending RN Sign-Off</span></td></tr>
            <tr><td data-label="Parameter">Diastolic BP</td><td data-label="Rule">&gt; 100 OR &lt; 60 mmHg</td><td data-label="Status"><span class="badge-pill is-gold">Pending RN Sign-Off</span></td></tr>
            <tr><td data-label="Parameter">Pulse Rate</td><td data-label="Rule">&gt; 100 OR &lt; 50 bpm</td><td data-label="Status"><span class="badge-pill is-gold">Pending RN Sign-Off</span></td></tr>
            <tr><td data-label="Parameter">Temperature</td><td data-label="Rule">&gt; 38.0 °C OR &lt; 35.5 °C (from °F)</td><td data-label="Status"><span class="badge-pill is-gold">Pending RN Sign-Off</span></td></tr>
            <tr><td data-label="Parameter">Medication Adherence</td><td data-label="Rule">No (false)</td><td data-label="Status"><span class="badge-pill is-gold">Pending RN Sign-Off</span></td></tr>
            <tr><td data-label="Parameter">Manual Follow-Up</td><td data-label="Rule">Caregiver Manual Flag = true</td><td data-label="Status"><span class="badge-pill is-green">Active Always</span></td></tr>
          </tbody>
        </table>
      </div>
    </article>
  `;

  document.getElementById("sup-refresh-btn").onclick = () => renderSupervisorWorkspace(mount);
  mount.querySelectorAll(".sup-resolve-form").forEach((form) => {
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const visitId = form.dataset.visitId;
      const note = form.querySelector("input").value.trim();
      const btn = form.querySelector("button");
      btn.disabled = true;
      const { error } = await client.rpc("resolve_visit_flag", { p_visit_id: visitId, p_resolution_note: note });
      if (error) {
        alert("RPC Error: " + error.message);
        btn.disabled = false;
      } else {
        await renderSupervisorWorkspace(mount);
      }
    });
  });
}

async function renderAdminWorkspace(mount) {
  const [famRes, benRes, visRes, supRes, subRes, visitsRes, inqRes, appsRes] = await Promise.all([
    client.from("families").select("*"),
    client.from("beneficiaries").select("*, families(full_name, corridor_country)").order("bharatpur_ward", { ascending: true }),
    client.from("visitors").select("*").order("full_name", { ascending: true }),
    client.from("supervisors").select("*"),
    client.from("subscriptions").select("*"),
    client.from("visits").select("id, is_flagged, flag_resolved"),
    client.from("pilot_inquiries").select("*").order("created_at", { ascending: false }).limit(20),
    client.from("care_visitor_applications").select("*").order("created_at", { ascending: false }).limit(20)
  ]);

  const families = famRes.data || [];
  const beneficiaries = benRes.data || [];
  const visitors = visRes.data || [];
  const supervisors = supRes.data || [];
  const subs = subRes.data || [];
  const openFlags = (visitsRes.data || []).filter((v) => v.is_flagged && !v.flag_resolved).length;
  const mrr = subs.filter((s) => s.status === "active").reduce((acc, s) => acc + Number(s.monthly_price_usd || 0), 0);
  const inquiries = inqRes.data || [];
  const apps = appsRes.data || [];

  mount.innerHTML = `
    <div class="kpi-grid-4">
      <div class="kpi-tile"><span class="vital-label">Pilot Families</span><span class="kpi-val">${families.length} / 20</span></div>
      <div class="kpi-tile"><span class="vital-label">Elders (Wards 1–12)</span><span class="kpi-val">${beneficiaries.length}</span></div>
      <div class="kpi-tile is-gold"><span class="vital-label">Active Monthly MRR</span><span class="kpi-val">$${mrr.toFixed(0)}/mo</span></div>
      <div class="kpi-tile ${openFlags > 0 ? "is-alert" : ""}"><span class="vital-label">Open RN Flags</span><span class="kpi-val">${openFlags}</span></div>
    </div>

    <article class="card-petal card-light">
      <h3>Parent Care Roster, Caregiver Assignment &amp; Privacy Act 2075 Consent</h3>
      <div class="data-table-wrap">
        <table class="data-table">
          <thead><tr><th>Parent (Ward)</th><th>Family</th><th>Assigned Caregiver</th><th>Privacy Act 2075 Consent</th></tr></thead>
          <tbody>
            ${beneficiaries.map((b) => `
              <tr>
                <td data-label="Parent"><strong>${escapeHtml(b.full_name)}</strong><br><span class="small">Ward ${b.bharatpur_ward} · ${escapeHtml(b.tole_address)}</span></td>
                <td data-label="Family">${escapeHtml(b.families?.full_name || "-")}<br><span class="small">${escapeHtml(b.families?.corridor_country || "")}</span></td>
                <td data-label="Caregiver">
                  <select class="select admin-assign-select" data-ben-id="${b.id}" style="min-height:42px; font-size:0.86rem;">
                    ${visitors.map((v) => `<option value="${v.id}" ${v.id === b.assigned_visitor_id ? "selected" : ""}>${escapeHtml(v.full_name)} (${escapeHtml(v.licensing_council)})</option>`).join("")}
                  </select>
                </td>
                <td data-label="Consent">
                  <button type="button" class="btn ${b.parent_consent_verified ? "btn-terai" : "btn-marigold"} admin-consent-btn"
                    data-ben-id="${b.id}" data-verified="${b.parent_consent_verified}" style="min-height:42px; padding:0.35rem 0.85rem; font-size:0.82rem;">
                    ${b.parent_consent_verified ? "Verified (Revoke)" : "Verify Signed Consent"}
                  </button>
                </td>
              </tr>
            `).join("")}
          </tbody>
        </table>
      </div>
    </article>

    <div class="cards-grid-2">
      <article class="card-petal card-light">
        <h3>Family Contact Inquiries (${inquiries.length})</h3>
        <div class="data-table-wrap">
          <table class="data-table">
            <thead><tr><th>Name &amp; Phone</th><th>Ward / Tier</th><th>Status</th></tr></thead>
            <tbody>
              ${inquiries.map((q) => `
                <tr>
                  <td data-label="Contact"><strong>${escapeHtml(q.full_name)}</strong><br><span class="mono small">${escapeHtml(q.phone)}</span>${q.email ? "<br><span class='small'>" + escapeHtml(q.email) + "</span>" : ""}</td>
                  <td data-label="Ward/Tier">Ward ${escapeHtml(q.bharatpur_ward)} · ${escapeHtml(q.preferred_tier)}</td>
                  <td data-label="Status">
                    <select class="select admin-inq-status" data-id="${q.id}" style="min-height:40px; font-size:0.84rem;">
                      ${["new", "contacted", "onboarded", "waitlist", "archived"].map((st) => `<option value="${st}" ${q.status === st ? "selected" : ""}>${st}</option>`).join("")}
                    </select>
                  </td>
                </tr>
              `).join("") || "<tr><td colspan='3'>No inquiries yet.</td></tr>"}
            </tbody>
          </table>
        </div>
      </article>

      <article class="card-petal card-light">
        <h3>Care Visitor Job Applications (${apps.length})</h3>
        <div class="data-table-wrap">
          <table class="data-table">
            <thead><tr><th>Applicant &amp; License</th><th>Ward &amp; Shift</th><th>Verification</th></tr></thead>
            <tbody>
              ${apps.map((a) => `
                <tr>
                  <td data-label="Applicant"><strong>${escapeHtml(a.full_name)}</strong><br><span class="mono small">${escapeHtml(a.licensing_council)} ${escapeHtml(a.council_registration_number)} · ${escapeHtml(a.phone)}</span></td>
                  <td data-label="Ward/Shift">Ward ${a.preferred_ward} · ${escapeHtml(a.preferred_shift)}</td>
                  <td data-label="Verification">
                    <select class="select admin-app-status" data-id="${a.id}" style="min-height:40px; font-size:0.84rem;">
                      ${["pending_verification", "verified", "hired", "rejected"].map((st) => `<option value="${st}" ${a.status === st ? "selected" : ""}>${st}</option>`).join("")}
                    </select>
                  </td>
                </tr>
              `).join("") || "<tr><td colspan='3'>No applications yet.</td></tr>"}
            </tbody>
          </table>
        </div>
      </article>
    </div>

    <article class="card-petal card-light">
      <h3>Licensed Staff Roster (Caregivers &amp; Nursing Supervisors)</h3>
      <div class="data-table-wrap">
        <table class="data-table">
          <thead><tr><th>Name</th><th>Role</th><th>Council &amp; Reg #</th><th>Contact</th></tr></thead>
          <tbody>
            ${supervisors.map((s) => `<tr><td data-label="Name"><strong>${escapeHtml(s.full_name)}</strong></td><td data-label="Role">Nursing Supervisor (${escapeHtml(s.clinical_title)})</td><td data-label="License" class="mono">${escapeHtml(s.licensing_council)} ${escapeHtml(s.council_registration_number)}</td><td data-label="Contact">${escapeHtml(s.email)}</td></tr>`).join("")}
            ${visitors.map((v) => `<tr><td data-label="Name"><strong>${escapeHtml(v.full_name)}</strong></td><td data-label="Role">Caregiver (${escapeHtml(v.clinical_cadre)})</td><td data-label="License" class="mono">${escapeHtml(v.licensing_council)} ${escapeHtml(v.council_registration_number)}</td><td data-label="Contact">${escapeHtml(v.phone)}</td></tr>`).join("")}
          </tbody>
        </table>
      </div>
    </article>
  `;

  mount.querySelectorAll(".admin-assign-select").forEach((sel) => {
    sel.addEventListener("change", async () => {
      const { error } = await client.rpc("admin_assign_visitor", { p_beneficiary_id: sel.dataset.benId, p_visitor_id: sel.value });
      if (error) alert(error.message);
      else await renderAdminWorkspace(mount);
    });
  });

  mount.querySelectorAll(".admin-consent-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const next = btn.dataset.verified !== "true";
      const { error } = await client.rpc("admin_verify_parent_consent", { p_beneficiary_id: btn.dataset.benId, p_verified: next, p_consent_type: "signed" });
      if (error) alert(error.message);
      else await renderAdminWorkspace(mount);
    });
  });

  mount.querySelectorAll(".admin-inq-status").forEach((sel) => {
    sel.addEventListener("change", async () => {
      const { error } = await client.from("pilot_inquiries").update({ status: sel.value }).eq("id", sel.dataset.id);
      if (error) alert(error.message);
    });
  });

  mount.querySelectorAll(".admin-app-status").forEach((sel) => {
    sel.addEventListener("change", async () => {
      const { error } = await client.from("care_visitor_applications").update({ status: sel.value }).eq("id", sel.dataset.id);
      if (error) alert(error.message);
    });
  });
}

async function initPortal() {
  selectedTab = getRequestedRoleFromUrl();
  await fetchPortalLocale();

  client = getSupabase();
  actor = await getActorProfile(client);
  if (actor && actor.role !== "unauthenticated" && actor.role !== "unassigned") {
    selectedTab = !new URLSearchParams(window.location.search).has("role") ? actor.role : selectedTab;
  }

  document.querySelectorAll("[data-portal-tab]").forEach((btn) => {
    btn.addEventListener("click", () => selectTab(btn.dataset.portalTab));
  });

  document.getElementById("portal-login-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const em = document.getElementById("login-email").value;
    const pw = document.getElementById("login-password").value;
    await performLogin(em, pw);
  });

  document.getElementById("signout-btn").addEventListener("click", async () => {
    await client.auth.signOut({ scope: "local" }).catch(() => {});
    actor = { role: "unauthenticated", user: null };
    renderLoginWindow();
  });

  const lbClose = document.getElementById("lightbox-close-btn");
  const lb = document.getElementById("photo-lightbox");
  if (lbClose && lb) {
    lbClose.onclick = () => lb.close();
    lb.addEventListener("click", (e) => { if (e.target === lb) lb.close(); });
  }

  document.querySelectorAll("[data-lang-btn]").forEach((btn) => {
    btn.addEventListener("click", () => {
      setTimeout(async () => {
        await fetchPortalLocale();
        renderLoginWindow();
      }, 150);
    });
  });

  renderLoginWindow();
}

document.addEventListener("DOMContentLoaded", initPortal);
