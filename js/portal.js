import {
  getSupabase,
  getActorProfile,
  CLINICAL_BOUNDARY_NOTICE,
  fahrenheitToCelsius,
  evaluateVisitThresholds,
  formatFlagReasonLabel,
  generatePostVisitSummaries,
  generatePlainFamilySummary,
  compressVisitPhoto,
  escapeHtml
} from "./supabase-client.js";

const OUTBOX_KEY = "herchah_caregiver_outbox_v2";
const getOutboxKey = (visitorId) => (visitorId ? `${OUTBOX_KEY}:${visitorId}` : OUTBOX_KEY);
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
const PORTAL_DEFAULT_TITLE = "Herchah 2.0 — Portal Logins (Family, Caregiver, Nursing Supervisor & Admin)";
let familyViewState = { tab: "family", subView: "dashboard", selectedParentId: null, visitFilter: "all" };
let familyLangRefreshFn = null;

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
    if (actor.role === "family") {
      document.body.dataset.familyApp = "true";
      document.title = "Herchah 2.0 Family App";
    } else {
      delete document.body.dataset.familyApp;
  familyLangRefreshFn = null;
  document.title = PORTAL_DEFAULT_TITLE;
    }
    loginCard.hidden = true;
    workspace.hidden = false;
    loadAndRenderWorkspace(actor.role);
    return;
  }

  delete document.body.dataset.familyApp;
  familyLangRefreshFn = null;
  document.title = PORTAL_DEFAULT_TITLE;
  loginCard.hidden = false;
  workspace.hidden = true;
  const sampleChip = document.getElementById("family-sample-chip");
  if (sampleChip) sampleChip.hidden = selectedTab !== "family";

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

function openReceiptDialog(title, bodyHtml) {
  const dlg = document.getElementById("receipt-dialog");
  if (!dlg) return;
  document.getElementById("receipt-title").textContent = title;
  document.getElementById("receipt-dialog-body").innerHTML = bodyHtml;
  if (typeof dlg.showModal === "function") dlg.showModal();
}

async function performSignOut() {
  await client.auth.signOut({ scope: "local" }).catch(() => {});
  try { localStorage.removeItem(OUTBOX_KEY); } catch {}
  delete document.body.dataset.familyApp;
  familyLangRefreshFn = null;
  document.title = PORTAL_DEFAULT_TITLE;
  familyViewState = { tab: "family", subView: "dashboard", selectedParentId: null, visitFilter: "all" };
  const ws = document.getElementById("portal-workspace");
  if (ws) ws.innerHTML = "";
  actor = { role: "unauthenticated", user: null };
  renderLoginWindow();
}

function getFamilyLabels() {
  const lang = getLang();
  return localeDict?.portal?.familyApp || (lang === "ne" ? {
    navFamily: "परिवार",
    navCare: "हेरचाह",
    navProfile: "प्रोफाइल",
    viewingParent: "आमाबुबाको विवरण:",
    seeAll: "सबै हेर्नुहोस् →",
    back: "← फर्कनुहोस्",
    latestTitle: "नवीनतम घरदैलो भेटको सार",
    historyTitle: "अघिल्ला घरदैलो भेटहरू",
    allVisitsPrefix: "सबै अघिल्ला भेटहरू",
    filterAll: "सबै भेट",
    filterSteady: "सामान्य",
    filterFlagged: "फ्ल्याग गरिएका",
    careTitle: "हालको हेरचाह व्यवस्था",
    extensibleTitle: "थप हेरचाह सेवाहरू",
    profileIdentity: "सदस्य पहिचान",
    enrolledParents: "दर्ता भएका आमाबुबा",
    subProtocol: "सदस्यता र बिलिङ विवरण",
    daysRemaining: "दिन बाँकी",
    recentInvoices: "हालका बिल तथा रसिदहरू",
    contactSupport: "सहायता सम्पर्क",
    signOut: "साइन आउट"
  } : {
    navFamily: "Family",
    navCare: "Care",
    navProfile: "Profile",
    viewingParent: "Viewing Parent:",
    seeAll: "See all →",
    back: "← Back",
    latestTitle: "Latest Post-Visit Summary",
    historyTitle: "Recent Visit History",
    allVisitsPrefix: "All Past Visits",
    filterAll: "All Visits",
    filterSteady: "Steady",
    filterFlagged: "Flagged",
    careTitle: "Current Care Setup",
    extensibleTitle: "Additional Care Services",
    profileIdentity: "Subscriber Identity",
    enrolledParents: "Enrolled Parent(s)",
    subProtocol: "Subscription & Billing Protocol",
    daysRemaining: "Days Remaining",
    recentInvoices: "Recent Billing & Invoices",
    contactSupport: "Contact Support",
    signOut: "Sign Out"
  });
}

function formatNptDateTime(iso) {
  return new Date(iso).toLocaleString("en-GB", {
    timeZone: "Asia/Kathmandu",
    dateStyle: "medium",
    timeStyle: "short"
  }) + " NPT";
}

function cleanDisplayParentName(name) {
  return String(name || "Parent").replace(/\s*\([^)]*\)\s*$/g, "").trim();
}

function getInitials(name) {
  return String(name || "H")
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((p) => (p[0] ? p[0].toUpperCase() : ""))
    .join("");
}

function computeBillingProgress(sub) {
  const startRaw = sub?.billing_cycle_start;
  const endRaw = sub?.billing_cycle_end;
  if (!startRaw || !endRaw) {
    return { totalDays: 30, remainingDays: 18, elapsedDays: 12, startLabel: "Dec 08, 2026", endLabel: "Jan 07, 2027" };
  }
  const start = new Date(startRaw + "T00:00:00Z");
  const end = new Date(endRaw + "T00:00:00Z");
  const now = new Date();
  const totalDays = Math.max(1, Math.round((end - start) / 86400000));
  const remainingDays = Math.max(0, Math.min(totalDays, Math.ceil((end - now) / 86400000)));
  const elapsedDays = Math.max(0, totalDays - remainingDays);
  const fmt = (d) => d.toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "2-digit", year: "numeric" });
  return { totalDays, remainingDays, elapsedDays, startLabel: fmt(start), endLabel: fmt(end) };
}

function renderVitalsGridHtml(v) {
  if (!v) return "";
  const bpAlert = v.systolic_bp > 160 || v.systolic_bp < 90 || v.diastolic_bp > 100 || v.diastolic_bp < 60;
  const pulseAlert = v.pulse_bpm > 100 || v.pulse_bpm < 50;
  const tempC = Number(v.temp_c);
  const tempAlert = tempC > 38.0 || tempC < 35.5;
  const tiles = [
    { label: "Blood Pressure", val: `${v.systolic_bp}/${v.diastolic_bp}`, unit: "mmHg", mono: true, alert: bpAlert },
    { label: "Pulse", val: `${v.pulse_bpm}`, unit: "bpm", mono: true, alert: pulseAlert },
    { label: "Temperature", val: `${v.temp_c} °C`, unit: `(${v.temp_f_input} °F)`, mono: true, alert: tempAlert },
    { label: "Medicines Taken", val: v.medication_adherence ? "Yes — Taken" : "No (Missed)", unit: "", mono: false, alert: !v.medication_adherence },
    { label: "Blood Sugar (RBS)", val: v.rbs_mg_dl ? `${v.rbs_mg_dl} mg/dL` : "Not taken", unit: "", mono: true, alert: false }
  ];
  return `<div class="kpi-grid-5">${tiles.map((t) => `
    <div class="metric-tile ${t.alert ? "is-metric-alert" : ""}">
      <span class="vital-label">${t.label}</span>
      <div class="${t.mono ? "mono " : ""}metric-val">${escapeHtml(t.val)}${t.unit ? ` <span class="metric-unit">${escapeHtml(t.unit)}</span>` : ""}</div>
    </div>`).join("")}</div>`;
}

function buildFamilyVisitCard(v, beneficiary, visitor) {
  const ts = formatNptDateTime(v.created_at);
  const flags = (v.flag_reasons || []).map(formatFlagReasonLabel);
  const isFlagged = Boolean(v.is_flagged);
  const statusBadge = isFlagged
    ? (v.flag_resolved
        ? `<span class="badge-pill is-gold">&#9888; Flagged — Resolved by RN Supervisor</span>`
        : `<span class="badge-pill is-brick">&#9888; Needs Follow-up</span>`)
    : `<span class="badge-pill is-green">&#10003; All Checks Steady</span>`;
  const cardTone = isFlagged ? (v.flag_resolved ? "is-flagged-resolved" : "is-flagged") : "is-steady";
  const caregiverTag = visitor
    ? `${escapeHtml(visitor.full_name)} · ${escapeHtml(visitor.council_registration_number)}`
    : "Assigned Care Visitor";

  return `
    <article class="timeline-visit-card ${cardTone}">
      <div class="visit-card-head">
        <div class="visit-card-meta">
          <strong class="mono">${escapeHtml(ts)}</strong>
          <span class="visit-caregiver-line">${caregiverTag}</span>
        </div>
        ${statusBadge}
      </div>
      ${flags.length ? `<div class="notice-bar is-alert"><strong>Out-of-Range Trigger:</strong> ${escapeHtml(flags.join(" · "))}</div>` : ""}
      ${renderVitalsGridHtml(v)}
      <p class="visit-nurse-note">${escapeHtml(v.mood_notes || "Routine home check-in completed.")}</p>
      ${v.resolution_notes ? `<div class="notice-bar is-ok"><strong>RN Supervisor Resolution:</strong> ${escapeHtml(v.resolution_notes)}</div>` : ""}
      ${v.photo_path ? `
        <div class="visit-photo-strip">
          <button type="button" class="fam-photo-card" data-view-photo="${escapeHtml(v.photo_path)}" data-photo-cap="${escapeHtml(beneficiary.full_name)} · ${escapeHtml(ts)}">
            <img class="fam-photo-thumb" data-photo-thumb="${escapeHtml(v.photo_path)}" src="" alt="Signed visit photo from ${escapeHtml(ts)}" hidden>
            <span>Signed Visit Photo · ${escapeHtml(ts)}</span>
          </button>
        </div>` : ""}
    </article>`;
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
    mount.innerHTML = `<div class="card-petal card-light"><h3>No Parent Enrolled Yet</h3><p>Contact Bharatpur operations to link your parent in Wards 1–12.</p><button type="button" id="fam-signout-empty" class="btn btn-marigold" style="min-height:48px; width:fit-content;">Sign Out</button></div>`;
    const emptyOut = document.getElementById("fam-signout-empty");
    if (emptyOut) emptyOut.onclick = performSignOut;
    return;
  }

  const credMap = new Map((credRes.data || []).map((c) => [c.beneficiary_id, c]));
  const sub = subRes.data;
  const parentDataCache = new Map();
  await Promise.all(
    parents.map(async (pr) => {
      const [visitsRes, histRes] = await Promise.all([
        client.from("visits").select("*").eq("beneficiary_id", pr.id).order("created_at", { ascending: false }),
        client.from("family_health_history").select("*").eq("beneficiary_id", pr.id).maybeSingle()
      ]);
      parentDataCache.set(pr.id, { visits: visitsRes.data || [], history: histRes.data || null });
    })
  );

  if (!familyViewState.selectedParentId || !parents.some((p) => p.id === familyViewState.selectedParentId)) {
    familyViewState.selectedParentId = parents[0].id;
  }

  const renderBottomNav = (activeTab, t) => {
    const navItems = [
      { id: "family", label: t.navFamily, svg: `<path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>` },
      { id: "care", label: t.navCare, svg: `<path d="M12 21s-7-4.5-7-10a5 5 0 0 1 9-3 5 5 0 0 1 9 3c0 5.5-11 10-11 10z"/>` },
      { id: "profile", label: t.navProfile, svg: `<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>` }
    ];
    return `
      <nav class="family-bottom-nav" data-active-tab="${escapeHtml(activeTab)}" aria-label="Herchah Family Navigation">
        ${navItems.map((it) => `
          <button type="button" class="family-nav-item" data-family-nav="${it.id}" aria-current="${activeTab === it.id ? "page" : "false"}">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">${it.svg}</svg>
            <span class="family-nav-label">${escapeHtml(it.label)}</span>
          </button>`).join("")}
      </nav>`;
  };

  mount.innerHTML = `
    <div class="family-app-shell">
      <div id="fam-sub-header-mount"></div>
      <div id="fam-screen-body" class="family-screen-body"></div>
      ${renderBottomNav(familyViewState.tab, getFamilyLabels())}
    </div>`;

  const subHeaderMount = document.getElementById("fam-sub-header-mount");
  const screenBodyMount = document.getElementById("fam-screen-body");
  const bottomNavEl = mount.querySelector(".family-bottom-nav");
  const TAB_ORDER = { family: 0, care: 1, profile: 2 };

  const renderScreen = (glideDir = "none") => {
    const t = getFamilyLabels();
    const lang = getLang();
    const beneficiary = parents.find((p) => p.id === familyViewState.selectedParentId) || parents[0];
    const cleanParentName = cleanDisplayParentName(beneficiary.full_name);
    const visitor = credMap.get(beneficiary.id) || null;
    const { visits, history } = parentDataCache.get(beneficiary.id) || { visits: [], history: null };
    const latest = visits[0] || null;
    const plainSummary = generatePlainFamilySummary(latest, beneficiary, visitor, lang);

    // Sync persistent bottom nav labels & active tab state without rebuilding DOM
    if (bottomNavEl) {
      bottomNavEl.dataset.activeTab = familyViewState.tab;
      const labelMap = { family: t.navFamily, care: t.navCare, profile: t.navProfile };
      bottomNavEl.querySelectorAll("[data-family-nav]").forEach((btn) => {
        const id = btn.dataset.familyNav;
        btn.setAttribute("aria-current", familyViewState.tab === id ? "page" : "false");
        const lbl = btn.querySelector(".family-nav-label");
        if (lbl && labelMap[id]) lbl.textContent = labelMap[id];
      });
    }

    const isAllVisits = familyViewState.tab === "family" && familyViewState.subView === "all_visits";
    subHeaderMount.innerHTML = isAllVisits
      ? `<div class="family-sub-header is-subpage"><button type="button" id="fam-back-btn" class="fam-back-btn">${escapeHtml(t.back)}</button><span class="family-sub-title">${escapeHtml(t.allVisitsPrefix)} — ${escapeHtml(cleanParentName)}</span></div>`
      : `<div class="family-sub-header"><span class="family-sub-name">${escapeHtml(family?.full_name || actor.user?.email || "Family Subscriber")}</span></div>`;

    const parentSelectorHtml = parents.length > 1
      ? `<div class="fam-parent-selector-card"><label for="fam-parent-select" class="fam-parent-label">${escapeHtml(t.viewingParent)}</label><select id="fam-parent-select" class="select fam-parent-select">${parents.map((pr) => `<option value="${pr.id}" ${pr.id === beneficiary.id ? "selected" : ""}>${escapeHtml(cleanDisplayParentName(pr.full_name))} — Ward ${pr.bharatpur_ward}</option>`).join("")}</select></div>`
      : `<div class="fam-parent-selector-card is-static"><span class="fam-parent-label">${escapeHtml(t.viewingParent)}</span><span class="fam-parent-static">${escapeHtml(cleanParentName)} — Ward ${beneficiary.bharatpur_ward}</span></div>`;

    const boundaryStripHtml = `<div class="family-boundary-strip" role="note"><span aria-hidden="true">&#128737;</span><span>${escapeHtml(CLINICAL_BOUNDARY_NOTICE)}</span></div>`;

    let bodyHtml = "";
    if (familyViewState.tab === "family" && familyViewState.subView === "dashboard") {
      const recentPreview = visits.slice(0, 3);
      const consentHtml = beneficiary.parent_consent_verified && history
        ? `<span class="badge-pill is-green" style="width:fit-content;">&#10003; Nepali Privacy Act Consent Verified (${escapeHtml(beneficiary.consent_type || "signed")})</span>
           <p><strong>Baseline Conditions:</strong> ${escapeHtml((history.baseline_conditions || []).join(", ") || "None noted")}</p>
           <p><strong>Allergies:</strong> ${escapeHtml((history.allergies || []).join(", ") || "None reported")}</p>
           <p><strong>Daily Medicines:</strong> ${escapeHtml((history.current_medications || []).map((m) => `${m.name} (${m.schedule})`).join(" · ") || "None")}</p>`
        : `<div class="notice-bar is-warn">&#128274; Locked under Nepal Individual Privacy Act, 2075 until signed or thumbprinted Nepali consent is verified from your parent.</div>`;
      const latestBadge = !latest
        ? `<span class="badge-pill is-gold">Awaiting Visit</span>`
        : (latest.is_flagged
            ? (latest.flag_resolved ? `<span class="badge-pill is-gold">&#9888; Resolved by RN Supervisor</span>` : `<span class="badge-pill is-brick">&#9888; Escalation Active</span>`)
            : `<span class="badge-pill is-green">&#10003; Steady Check-In</span>`);

      bodyHtml = `
        ${parentSelectorHtml}
        ${boundaryStripHtml}
        <div class="fam-cards-2">
          <article class="card-petal card-light">
            <span class="badge-pill is-green" style="width:fit-content;">&#10003; Bharatpur Ward ${beneficiary.bharatpur_ward} Verified</span>
            <h3>${escapeHtml(beneficiary.full_name)}</h3>
            <p class="fam-muted-line">Age: ${beneficiary.age_years || "-"} yrs · ${escapeHtml(beneficiary.tole_address)}</p>
            <p class="fam-muted-line">Privacy Act Consent: <strong>${beneficiary.parent_consent_verified ? "Verified (Signed)" : "Pending Verification"}</strong></p>
          </article>
          <article class="card-petal card-light">
            <span class="badge-pill is-terai" style="width:fit-content;">Assigned Caregiver</span>
            <h3>${escapeHtml(visitor ? visitor.full_name : "Pending Assignment")}</h3>
            ${visitor ? `<p class="mono" style="font-weight:700;">${escapeHtml(visitor.council_registration_number)} · ${escapeHtml(visitor.licensing_council)}</p><p class="fam-muted-line">Cadre: ${escapeHtml(visitor.clinical_cadre)}</p>` : ""}
          </article>
        </div>
        <article class="card-petal card-light fam-summary-card">
          <div class="fam-card-header-row"><h3>${escapeHtml(t.latestTitle)}</h3>${latestBadge}</div>
          <p class="fam-plain-summary">${escapeHtml(plainSummary)}</p>
          ${renderVitalsGridHtml(latest)}
        </article>
        <article class="card-petal card-light">
          <h3>Baseline Health History (Privacy Act, 2075)</h3>
          ${consentHtml}
        </article>
        <article class="card-petal card-light">
          <div class="fam-card-header-row">
            <h3>${escapeHtml(t.historyTitle)}</h3>
            <button type="button" id="fam-see-all-btn" class="fam-see-all-btn">${escapeHtml(t.seeAll)}</button>
          </div>
          <div style="display:grid; gap:0.7rem;">
            ${recentPreview.length ? recentPreview.map((v) => buildFamilyVisitCard(v, beneficiary, visitor)).join("") : `<div class="notice-bar is-warn">No home visits logged yet for this parent.</div>`}
          </div>
        </article>`;
    } else if (familyViewState.tab === "family" && familyViewState.subView === "all_visits") {
      const steadyVisits = visits.filter((v) => !v.is_flagged);
      const flaggedVisits = visits.filter((v) => Boolean(v.is_flagged));
      const shownVisits = familyViewState.visitFilter === "steady" ? steadyVisits : (familyViewState.visitFilter === "flagged" ? flaggedVisits : visits);
      bodyHtml = `
        ${boundaryStripHtml}
        <div class="fam-filter-bar" role="group" aria-label="Filter visits by status">
          <button type="button" class="fam-filter-pill" data-visit-filter="all" aria-pressed="${familyViewState.visitFilter === "all"}">${escapeHtml(t.filterAll)} (${visits.length})</button>
          <button type="button" class="fam-filter-pill" data-visit-filter="steady" aria-pressed="${familyViewState.visitFilter === "steady"}">&#10003; ${escapeHtml(t.filterSteady)} (${steadyVisits.length})</button>
          <button type="button" class="fam-filter-pill" data-visit-filter="flagged" aria-pressed="${familyViewState.visitFilter === "flagged"}">&#9888; ${escapeHtml(t.filterFlagged)} (${flaggedVisits.length})</button>
        </div>
        <div style="display:grid; gap:0.75rem;">
          ${shownVisits.length ? shownVisits.map((v) => buildFamilyVisitCard(v, beneficiary, visitor)).join("") : `<div class="card-petal card-light"><p>No visits match this filter for ${escapeHtml(cleanParentName)}.</p></div>`}
        </div>`;
    } else if (familyViewState.tab === "care") {
      const anc = sub?.ancillaries_json || {};
      const planFreq = sub?.tier === "gulf_weekly" ? "1 Scheduled Home Visit / Week" : "2–3 Morning Home Visits / Week";
      const modularSlots = [
        { title: "Home Lab Sample Collection", badge: "Modular Slot", tone: "is-terai", desc: `Partner PathLab phlebotomy sync: ${anc.national_path_lab_home_draw || "Quarterly Lipid + HbA1c ready"}` },
        { title: "Monthly Medicine Refill & Delivery", badge: "Modular Slot", tone: "is-terai", desc: `Local pharmacy blister-pack coordination: ${anc.pharmacy_refill || "Included with Care Plus"}` },
        { title: "Clinic Follow-Up Coordination", badge: "Coming Soon", tone: "is-gold", desc: "Appointment scheduling and transport assistance for Bharatpur OPD check-ups." },
        { title: "Additional Care Protocols", badge: "Extensible Slot", tone: "is-gold", desc: "Future add-on space for home physiotherapy, dietary logs, and connected BP cuff alerts." }
      ];
      bodyHtml = `
        ${parentSelectorHtml}
        ${boundaryStripHtml}
        <article class="card-petal card-light">
          <div class="fam-card-header-row">
            <h3>${escapeHtml(t.careTitle)}</h3>
            <span class="badge-pill is-green">&#10003; Bharatpur Core Ward ${beneficiary.bharatpur_ward}</span>
          </div>
          <div class="fam-caregiver-feature">
            <div class="fam-avatar-circle" aria-hidden="true">${escapeHtml(getInitials(visitor?.full_name || "AG"))}</div>
            <div style="display:grid; gap:0.15rem;">
              <strong style="font-size:1rem;">${escapeHtml(visitor ? visitor.full_name : "Pending Caregiver Assignment")}</strong>
              <span class="fam-muted-line">${escapeHtml(visitor ? visitor.clinical_cadre : "NNC / NHPC Verified")} · Ward ${beneficiary.bharatpur_ward} Route</span>
              ${visitor ? `<span class="badge-pill is-green" style="width:fit-content;">&#10003; ${escapeHtml(visitor.licensing_council)} Reg: ${escapeHtml(visitor.council_registration_number)}</span>` : ""}
            </div>
          </div>
          <div class="fam-schedule-grid">
            <div class="metric-tile"><span class="vital-label">Visit Cadence</span><div class="metric-val">${escapeHtml(planFreq)}</div></div>
            <div class="metric-tile"><span class="vital-label">Privacy Act, 2075 Consent</span><div class="metric-val">${beneficiary.parent_consent_verified ? "&#10003; Verified (" + escapeHtml(beneficiary.consent_type || "signed") + ")" : "Pending Verification"}</div></div>
          </div>
        </article>
        <article class="card-petal card-light">
          <div class="fam-card-header-row"><h3>${escapeHtml(t.extensibleTitle)}</h3><span class="badge-pill is-gold">Extensible Care Shell</span></div>
          <div class="fam-module-grid">
            ${modularSlots.map((m) => `
              <div class="fam-module-card">
                <div class="fam-card-header-row"><strong>${escapeHtml(m.title)}</strong><span class="badge-pill ${m.tone}">${escapeHtml(m.badge)}</span></div>
                <p class="fam-muted-line">${escapeHtml(m.desc)}</p>
              </div>`).join("")}
          </div>
        </article>`;
    } else if (familyViewState.tab === "profile") {
      const billing = computeBillingProgress(sub);
      const invoices = Array.isArray(sub?.invoices_json) ? sub.invoices_json : [];
      const planTitle = sub?.tier === "gulf_weekly" ? "Gulf Weekly Plan — 1 Home Visit/Week" : "Care Plus Plan — 2–3 Home Visits/Week";
      bodyHtml = `
        <article class="card-petal card-light">
          <div class="fam-card-header-row">
            <h3>${escapeHtml(t.profileIdentity)}</h3>
            <span class="badge-pill is-terai">${escapeHtml(family?.corridor_country || "Diaspora Subscriber")}</span>
          </div>
          <div class="fam-caregiver-feature">
            <div class="fam-avatar-circle" aria-hidden="true">${escapeHtml(getInitials(family?.full_name || "PA"))}</div>
            <div style="display:grid; gap:0.15rem;">
              <strong style="font-size:1.02rem;">${escapeHtml(family?.full_name || actor.user?.email)}</strong>
              <span class="mono fam-muted-line">${escapeHtml(family?.email || actor.user?.email || "")}</span>
              <span class="mono fam-muted-line">${escapeHtml(family?.phone || "-")}</span>
            </div>
          </div>
          <div class="fam-schedule-grid">
            <div class="metric-tile"><span class="vital-label">Language Preference</span><div class="metric-val">${lang === "ne" ? "नेपाली (Nepali)" : "English / नेपाली"}</div></div>
            <div class="metric-tile"><span class="vital-label">Visit Updates Channel</span><div class="metric-val">${escapeHtml((family?.preferred_summary_channel || "whatsapp").toUpperCase())} + Portal Alerts</div></div>
          </div>
        </article>
        <article class="card-petal card-light">
          <h3>${escapeHtml(t.enrolledParents)} (${parents.length})</h3>
          <div style="display:grid; gap:0.55rem;">
            ${parents.map((pr) => {
              const prVisitor = credMap.get(pr.id);
              return `
                <div class="fam-parent-list-item">
                  <div class="fam-card-header-row">
                    <strong>${escapeHtml(pr.full_name)}</strong>
                    <span class="badge-pill ${pr.parent_consent_verified ? "is-green" : "is-gold"}">${pr.parent_consent_verified ? "&#10003; Consent Verified" : "Consent Pending"}</span>
                  </div>
                  <p class="fam-muted-line">Age ${pr.age_years || "-"} · Bharatpur Ward ${pr.bharatpur_ward} · Caregiver: ${escapeHtml(prVisitor ? prVisitor.full_name : "Pending")}</p>
                </div>`;
            }).join("")}
          </div>
          <p class="fam-muted-line">Need to enroll an additional parent in Bharatpur Core Wards 1–12? Use Contact Support below.</p>
        </article>
        <article class="card-petal card-light">
          <div class="fam-card-header-row">
            <div><span class="vital-label">${escapeHtml(t.subProtocol)}</span><h3>${escapeHtml(planTitle)}</h3></div>
            <span class="badge-pill is-green">&#10003; ${escapeHtml((sub?.status || "active").toUpperCase())}</span>
          </div>
          <div class="fam-days-box">
            <div class="fam-card-header-row"><strong>${billing.remainingDays} ${escapeHtml(t.daysRemaining)}</strong><span class="mono fam-muted-line">${billing.remainingDays} / ${billing.totalDays} days</span></div>
            <progress class="fam-progress" value="${billing.elapsedDays}" max="${billing.totalDays}" aria-label="Subscription billing cycle progress"></progress>
          </div>
          <div class="fam-meta-grid">
            <div class="metric-tile"><span class="vital-label">Payment Method</span><div class="metric-val">${escapeHtml(sub?.payment_method_label || (sub?.payment_rail || "Stripe").toUpperCase())}</div></div>
            <div class="metric-tile"><span class="vital-label">Billing Rate</span><div class="mono metric-val">$${escapeHtml(sub?.monthly_price_usd || "89")} ${escapeHtml(sub?.currency || "USD")} / mo</div></div>
            <div class="metric-tile"><span class="vital-label">Subscription Start Date</span><div class="mono metric-val">${escapeHtml(billing.startLabel)}</div></div>
            <div class="metric-tile"><span class="vital-label">Next Renewal Date</span><div class="mono metric-val">${escapeHtml(billing.endLabel)}</div></div>
            <div class="metric-tile"><span class="vital-label">Renewal Status</span><div class="metric-val">${sub?.auto_renew !== false ? "Auto-Renewal Active" : "Manual Invoice"}</div></div>
            <div class="metric-tile"><span class="vital-label">Protocol ID</span><div class="mono metric-val">${escapeHtml(sub?.protocol_id || "HCH-SUB-2026")}</div></div>
          </div>
          <div style="display:grid; gap:0.5rem;">
            <strong style="font-size:0.9rem;">${escapeHtml(t.recentInvoices)}</strong>
            ${invoices.length
              ? invoices.map((inv, idx) => `
                  <div class="fam-invoice-row">
                    <div><strong class="mono">${escapeHtml(inv.date)}</strong><div class="mono fam-muted-line">${escapeHtml(inv.receipt_id || "INV")} · $${escapeHtml(inv.amount_usd)} ${escapeHtml(sub?.currency || "USD")}</div></div>
                    <div style="display:flex; align-items:center; gap:0.45rem;">
                      <span class="badge-pill is-green">&#10003; ${escapeHtml(inv.status || "Paid")}</span>
                      <button type="button" class="btn btn-outline-terai fam-receipt-btn" data-receipt-idx="${idx}" style="min-height:48px; padding:0.35rem 0.75rem; font-size:0.8rem;">View Receipt</button>
                    </div>
                  </div>`).join("")
              : `<p class="fam-muted-line">No invoices recorded yet.</p>`}
          </div>
        </article>
        <div class="fam-profile-actions">
          <button type="button" id="fam-support-btn" class="btn btn-outline-terai" style="min-height:48px;">${escapeHtml(t.contactSupport)}</button>
          <button type="button" id="fam-signout-btn" class="btn btn-marigold" style="min-height:48px;">${escapeHtml(t.signOut)}</button>
        </div>`;
    }

    screenBodyMount.classList.remove("is-glide-left", "is-glide-right", "is-glide-fade");
    screenBodyMount.innerHTML = bodyHtml;
    if (glideDir === "right") {
      void screenBodyMount.offsetWidth;
      screenBodyMount.classList.add("is-glide-right");
    } else if (glideDir === "left") {
      void screenBodyMount.offsetWidth;
      screenBodyMount.classList.add("is-glide-left");
    } else if (glideDir === "fade") {
      void screenBodyMount.offsetWidth;
      screenBodyMount.classList.add("is-glide-fade");
    }

    const parentSel = document.getElementById("fam-parent-select");
    if (parentSel) parentSel.addEventListener("change", () => { familyViewState.selectedParentId = parentSel.value; familyViewState.visitFilter = "all"; renderScreen("fade"); });

    const seeAllBtn = document.getElementById("fam-see-all-btn");
    if (seeAllBtn) seeAllBtn.addEventListener("click", () => { familyViewState.tab = "family"; familyViewState.subView = "all_visits"; renderScreen("right"); window.scrollTo({ top: 0, behavior: "smooth" }); });

    const backBtn = document.getElementById("fam-back-btn");
    if (backBtn) backBtn.addEventListener("click", () => { familyViewState.subView = "dashboard"; renderScreen("left"); window.scrollTo({ top: 0, behavior: "smooth" }); });

    screenBodyMount.querySelectorAll("[data-visit-filter]").forEach((btn) => btn.addEventListener("click", () => { familyViewState.visitFilter = btn.dataset.visitFilter; renderScreen("fade"); }));

    screenBodyMount.querySelectorAll("[data-photo-thumb]").forEach(async (imgEl) => {
      try {
        const { data } = await client.storage.from("visit-photos").createSignedUrl(imgEl.dataset.photoThumb, 300);
        if (data?.signedUrl) { imgEl.src = data.signedUrl; imgEl.hidden = false; }
      } catch {}
    });
    screenBodyMount.querySelectorAll("[data-view-photo]").forEach((btn) => btn.addEventListener("click", async () => {
      const { data, error } = await client.storage.from("visit-photos").createSignedUrl(btn.dataset.viewPhoto, 300);
      if (error || !data?.signedUrl) return alert("Could not load visit photo: " + (error?.message || "Unknown error"));
      openPhotoLightbox(data.signedUrl, btn.dataset.photoCap);
    }));

    const invoices = Array.isArray(sub?.invoices_json) ? sub.invoices_json : [];
    screenBodyMount.querySelectorAll("[data-receipt-idx]").forEach((btn) => btn.addEventListener("click", () => {
      const inv = invoices[Number(btn.dataset.receiptIdx)];
      if (!inv) return;
      openReceiptDialog(`Receipt · ${inv.receipt_id || "Herchah"}`, `<div style="display:grid; gap:0.55rem;"><p><strong>Subscriber:</strong> ${escapeHtml(family?.full_name || "-")}</p><p><strong>Protocol ID:</strong> <span class="mono">${escapeHtml(sub?.protocol_id || "-")}</span></p><p><strong>Billing Date:</strong> ${escapeHtml(inv.date)}</p><p><strong>Payment Method:</strong> ${escapeHtml(sub?.payment_method_label || "-")}</p><p><strong>Amount Paid:</strong> <span class="mono">$${escapeHtml(inv.amount_usd)} ${escapeHtml(sub?.currency || "USD")}</span></p><p><strong>Status:</strong> <span class="badge-pill is-green">&#10003; ${escapeHtml(inv.status || "Paid")}</span></p></div>`);
    }));

    const supportBtn = document.getElementById("fam-support-btn");
    if (supportBtn) supportBtn.addEventListener("click", () => openReceiptDialog("Herchah Bharatpur Family Support", `<div style="display:grid; gap:0.6rem;"><p>Our Bharatpur Care Coordination desk supports families across Wards 1–12 daily (7:00 AM – 8:00 PM NPT).</p><p><strong>Email:</strong> <a href="mailto:care@herchah.org" class="mono">care@herchah.org</a></p><p><strong>Clinical Queue:</strong> 24/7 Senior RN Supervisor Escalation</p><p style="font-size:0.84rem; color:var(--color-terai-muted);">For immediate medical emergencies in Nepal, please call <strong>102 (Nepal Ambulance Service)</strong> directly.</p></div>`));

    const famSignOut = document.getElementById("fam-signout-btn");
    if (famSignOut) famSignOut.addEventListener("click", performSignOut);
  };

  if (bottomNavEl) {
    bottomNavEl.querySelectorAll("[data-family-nav]").forEach((btn) => btn.addEventListener("click", () => {
      const nextTab = btn.dataset.familyNav;
      const prevIdx = TAB_ORDER[familyViewState.tab] ?? 0;
      const nextIdx = TAB_ORDER[nextTab] ?? 0;
      const dir = nextIdx > prevIdx ? "right" : (nextIdx < prevIdx ? "left" : "fade");
      familyViewState.tab = nextTab;
      if (nextTab === "family") familyViewState.subView = "dashboard";
      btn.classList.remove("is-wave-rippling");
      void btn.offsetWidth;
      btn.classList.add("is-wave-rippling");
      setTimeout(() => btn.classList.remove("is-wave-rippling"), 480);
      renderScreen(dir);
      window.scrollTo({ top: 0, behavior: "smooth" });
    }));
  }

  familyLangRefreshFn = () => renderScreen("fade");
  renderScreen("none");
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

  const outboxKey = getOutboxKey(visitor?.id);
  const outbox = (() => {
    try { return JSON.parse(localStorage.getItem(outboxKey) || "[]"); } catch { return []; }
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

      ${outbox.length ? `<div class="notice-bar is-warn" style="display:flex; flex-wrap:wrap; justify-content:space-between; align-items:center; gap:0.5rem;"><span>${outbox.length} offline check-in(s) saved locally.</span><button type="button" id="cg-sync-btn" class="btn btn-terai" style="min-height:48px; padding:0.35rem 0.9rem; font-size:0.84rem;">Sync Offline Queue</button></div>` : ""}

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
    const q = (() => { try { return JSON.parse(localStorage.getItem(outboxKey) || "[]"); } catch { return []; } })();
    q.push({ ...buildPayload(), queuedAt: new Date().toISOString() });
    localStorage.setItem(outboxKey, JSON.stringify(q));
    renderCaregiverWorkspace(mount);
  };

  const syncBtn = document.getElementById("cg-sync-btn");
  if (syncBtn) {
    syncBtn.onclick = async () => {
      const q = JSON.parse(localStorage.getItem(outboxKey) || "[]");
      const rem = [];
      let lastErr = null;
      for (const item of q) {
        const { queuedAt, ...row } = item;
        const { error } = await client.from("visits").insert(row);
        if (error) { rem.push(item); lastErr = error.message; }
      }
      localStorage.setItem(outboxKey, JSON.stringify(rem));
      await renderCaregiverWorkspace(mount);
      if (lastErr) {
        const fb = document.getElementById("cg-feedback");
        if (fb) { fb.hidden = false; fb.className = "notice-bar is-alert"; fb.textContent = "Some offline visits could not sync: " + lastErr; }
      }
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
        const { error: upErr } = await client.storage.from("visit-photos").upload(storagePath, compressedBlob, { contentType: "image/jpeg", upsert: false });
        if (upErr) throw new Error("Photo upload failed: " + upErr.message);
        photoPath = storagePath;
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
        <button type="button" id="sup-refresh-btn" class="btn btn-outline-terai" style="min-height:48px; padding:0.35rem 0.9rem; font-size:0.84rem;">Refresh Queue</button>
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
                     <button type="submit" class="btn btn-marigold" style="min-height:48px; width:fit-content;">Resolve Flag via RPC</button>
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
                  <select class="select admin-assign-select" data-ben-id="${b.id}" style="min-height:48px; font-size:0.86rem;">
                    ${visitors.map((v) => `<option value="${v.id}" ${v.id === b.assigned_visitor_id ? "selected" : ""}>${escapeHtml(v.full_name)} (${escapeHtml(v.licensing_council)})</option>`).join("")}
                  </select>
                </td>
                <td data-label="Consent">
                  <button type="button" class="btn ${b.parent_consent_verified ? "btn-terai" : "btn-marigold"} admin-consent-btn"
                    data-ben-id="${b.id}" data-verified="${b.parent_consent_verified}" style="min-height:48px; padding:0.35rem 0.85rem; font-size:0.82rem;">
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
                    <select class="select admin-inq-status" data-id="${q.id}" style="min-height:48px; font-size:0.84rem;">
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
                    <select class="select admin-app-status" data-id="${a.id}" style="min-height:48px; font-size:0.84rem;">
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

  const fillSampleBtn = document.getElementById("fill-sample-family-email-btn");
  if (fillSampleBtn) {
    fillSampleBtn.addEventListener("click", () => {
      const emEl = document.getElementById("login-email");
      const pwEl = document.getElementById("login-password");
      const errBox = document.getElementById("login-error-box");
      if (emEl) emEl.value = "family1@herchah.org";
      if (errBox) errBox.hidden = true;
      if (pwEl) pwEl.focus();
    });
  }

  document.getElementById("signout-btn").addEventListener("click", performSignOut);

  const lbClose = document.getElementById("lightbox-close-btn");
  const lb = document.getElementById("photo-lightbox");
  if (lbClose && lb) {
    lbClose.onclick = () => lb.close();
    lb.addEventListener("click", (e) => { if (e.target === lb) lb.close(); });
  }

  const rcClose = document.getElementById("receipt-close-btn");
  const rc = document.getElementById("receipt-dialog");
  if (rcClose && rc) {
    rcClose.onclick = () => rc.close();
    if (!("closedBy" in HTMLDialogElement.prototype)) {
      rc.addEventListener("click", (e) => { if (e.target === rc) rc.close(); });
    }
  }

  document.querySelectorAll("[data-lang-btn]").forEach((btn) => {
    btn.addEventListener("click", () => {
      setTimeout(async () => {
        await fetchPortalLocale();
        if (document.body.dataset.familyApp === "true" && typeof familyLangRefreshFn === "function") {
          familyLangRefreshFn();
        } else {
          renderLoginWindow();
        }
      }, 150);
    });
  });

  renderLoginWindow();
}

document.addEventListener("DOMContentLoaded", initPortal);
