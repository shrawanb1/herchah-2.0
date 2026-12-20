import { SUPABASE_KEY, PUBLIC_SUBMIT_URL } from "./supabase-client.js";

// Herchah Pure ES6+ Client Engine — Bilingual, Offline-Resilient & Accessible

const STORAGE_LANG_KEY = "herchah_lang_v2";
const STORAGE_DRAFT_KEY = "herchah_care_visitor_draft_v2";
const STORAGE_CORRIDOR_KEY = "herchah_corridor_v2";

const CORRIDOR_ZONES = {
  melbourne: "Australia/Melbourne",
  sydney: "Australia/Sydney",
  london: "Europe/London",
  dallas: "America/Chicago",
  doha: "Asia/Qatar",
  dubai: "Asia/Dubai"
};

const QUAL_TO_COUNCIL = {
  staff_nurse: "NNC",
  anm: "NNC",
  ha: "NHPC",
  cma: "NHPC"
};

const dictCache = {};
let currentLang = "en";
let currentSampleMode = "normal";
let currentSampleView = "card";
let currentCorePrice = "69";

function getByPath(obj, path) {
  return path.split(".").reduce((acc, part) => (acc && acc[part] !== undefined ? acc[part] : undefined), obj);
}

function interpolate(str, vars = {}) {
  return String(str).replace(/\{(\w+)\}/g, (_, k) => (vars[k] !== undefined ? String(vars[k]) : ""));
}

async function loadLocale(lang) {
  if (dictCache[lang]) return dictCache[lang];
  const res = await fetch(`locales/${lang}.json`, { cache: "no-cache" });
  if (!res.ok) throw new Error(`Failed to load locale: ${lang}`);
  const data = await res.json();
  dictCache[lang] = data;
  return data;
}

function applyTranslations(dict, lang) {
  document.documentElement.lang = lang;
  const pageType = document.body.dataset.page || "home";
  const pageTitle = pageType === "apply" ? dict.meta?.applyTitle : dict.meta?.homeTitle;
  if (pageTitle) document.title = pageTitle;

  document.querySelectorAll("[data-i18n]").forEach((el) => {
    const val = getByPath(dict, el.dataset.i18n);
    if (typeof val === "string") el.textContent = val;
  });

  document.querySelectorAll("[data-i18n-placeholder]").forEach((el) => {
    const val = getByPath(dict, el.dataset.i18nPlaceholder);
    if (typeof val === "string") el.placeholder = val;
  });

  document.querySelectorAll("[data-i18n-aria-label]").forEach((el) => {
    const val = getByPath(dict, el.dataset.i18nAriaLabel);
    if (typeof val === "string") el.setAttribute("aria-label", val);
  });

  document.querySelectorAll("[data-lang-btn]").forEach((btn) => {
    const active = btn.dataset.langBtn === lang;
    btn.setAttribute("aria-pressed", active ? "true" : "false");
  });

  renderSampleVisitCard(dict);
  refreshWardResult(dict);
}

async function setLanguage(lang) {
  const safeLang = lang === "ne" ? "ne" : "en";
  try {
    const dict = await loadLocale(safeLang);
    currentLang = safeLang;
    try { localStorage.setItem(STORAGE_LANG_KEY, safeLang); } catch {}
    applyTranslations(dict, safeLang);
  } catch (err) {
    console.error("Language switch error:", err);
  }
}

function initLanguageToggle() {
  let saved = "en";
  try {
    const urlLang = new URLSearchParams(window.location.search).get("lang");
    saved = urlLang === "ne" || urlLang === "en" ? urlLang : localStorage.getItem(STORAGE_LANG_KEY) || "en";
  } catch {}

  document.querySelectorAll("[data-lang-btn]").forEach((btn) => {
    btn.addEventListener("click", () => setLanguage(btn.dataset.langBtn));
  });

  setLanguage(saved);
}

function initResponsiveNav() {
  const drawer = document.getElementById("mobile-nav-drawer");
  if (!drawer) return;

  drawer.querySelectorAll("a").forEach((link) => {
    link.addEventListener("click", () => {
      if (typeof drawer.hidePopover === "function" && drawer.matches(":popover-open")) {
        drawer.hidePopover();
      }
    });
  });

  const mql = window.matchMedia("(min-width: 52rem)");
  mql.addEventListener("change", (e) => {
    if (e.matches && typeof drawer.hidePopover === "function" && drawer.matches(":popover-open")) {
      drawer.hidePopover();
    }
  });
}

function initRevealAnimations() {
  const nodes = document.querySelectorAll("[data-reveal]");
  if (!nodes.length) return;
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches || !("IntersectionObserver" in window)) {
    nodes.forEach((n) => n.classList.add("is-visible"));
    return;
  }
  const io = new IntersectionObserver(
    (entries) => {
      entries.forEach((entry) => {
        if (entry.isIntersecting) {
          entry.target.classList.add("is-visible");
          io.unobserve(entry.target);
        }
      });
    },
    { threshold: 0.12, rootMargin: "0px 0px -24px 0px" }
  );
  nodes.forEach((n) => io.observe(n));
}

function initDistanceBridge() {
  const select = document.getElementById("corridor-select");
  const diasporaClock = document.getElementById("clock-diaspora");
  const nepalClock = document.getElementById("clock-nepal");
  if (!select || !diasporaClock || !nepalClock) return;

  try {
    const saved = localStorage.getItem(STORAGE_CORRIDOR_KEY);
    if (saved && CORRIDOR_ZONES[saved]) select.value = saved;
  } catch {}

  const updateClocks = () => {
    const now = new Date();
    const zone = CORRIDOR_ZONES[select.value] || "Australia/Melbourne";
    try {
      diasporaClock.textContent = new Intl.DateTimeFormat("en-US", {
        timeZone: zone,
        hour: "2-digit",
        minute: "2-digit",
        hour12: true
      }).format(now);
      nepalClock.textContent = new Intl.DateTimeFormat("en-US", {
        timeZone: "Asia/Kathmandu",
        hour: "2-digit",
        minute: "2-digit",
        hour12: true
      }).format(now);
    } catch {
      diasporaClock.textContent = now.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
      nepalClock.textContent = "--:-- NPT";
    }
  };

  select.addEventListener("change", () => {
    try { localStorage.setItem(STORAGE_CORRIDOR_KEY, select.value); } catch {}
    updateClocks();
  });

  updateClocks();
  setInterval(updateClocks, 15000);
}

function renderSampleVisitCard(dict) {
  const card = document.getElementById("sample-visit-card");
  if (!card || !dict?.sample) return;

  const isAlert = currentSampleMode === "alert";
  card.dataset.mode = currentSampleMode;

  const badgeEl = document.getElementById("sample-status-badge");
  const bpTile = document.getElementById("tile-bp");
  const bpVal = document.getElementById("val-bp");
  const medsTile = document.getElementById("tile-meds");
  const medsVal = document.getElementById("val-meds");
  const quoteEl = document.getElementById("sample-nurse-quote");
  const flagBanner = document.getElementById("sample-flag-banner");

  if (badgeEl) badgeEl.textContent = isAlert ? dict.sample.alertCardBadge : dict.sample.cardBadgeNormal;
  if (bpTile) bpTile.classList.toggle("is-flagged", isAlert);
  if (bpVal) bpVal.textContent = isAlert ? dict.sample.alertBpValue : dict.sample.bpValue;
  if (medsTile) medsTile.classList.toggle("is-flagged", isAlert);
  if (medsVal) medsVal.textContent = isAlert ? dict.sample.alertMedsValue : dict.sample.medsValue;
  if (quoteEl) quoteEl.textContent = isAlert ? dict.sample.alertNurseQuote : dict.sample.nurseQuote;
  if (flagBanner) {
    flagBanner.hidden = !isAlert || currentSampleView !== "card";
    flagBanner.textContent = dict.sample.alertFlagText;
  }

  const panelCard = document.getElementById("sample-view-card");
  const panelWa = document.getElementById("sample-view-whatsapp");
  const panelEmail = document.getElementById("sample-view-email");
  const waBubble = document.getElementById("sample-wa-bubble");
  const emailSubj = document.getElementById("sample-email-subject");
  const emailBody = document.getElementById("sample-email-body");

  const msgText = isAlert ? dict.sample.whatsappAlert : dict.sample.whatsappNormal;
  if (waBubble) waBubble.textContent = msgText;
  if (emailSubj) emailSubj.textContent = isAlert ? dict.sample.emailSubjectAlert : dict.sample.emailSubjectNormal;
  if (emailBody) emailBody.textContent = msgText;

  if (panelCard) panelCard.hidden = currentSampleView !== "card";
  if (panelWa) panelWa.hidden = currentSampleView !== "whatsapp";
  if (panelEmail) panelEmail.hidden = currentSampleView !== "email";

  document.querySelectorAll("[data-sample-mode]").forEach((btn) => {
    btn.setAttribute("aria-pressed", btn.dataset.sampleMode === currentSampleMode ? "true" : "false");
  });
  document.querySelectorAll("[data-sample-view]").forEach((btn) => {
    btn.setAttribute("aria-pressed", btn.dataset.sampleView === currentSampleView ? "true" : "false");
  });
}

function initSampleSwitcher() {
  document.querySelectorAll("[data-sample-mode]").forEach((btn) => {
    btn.addEventListener("click", () => {
      currentSampleMode = btn.dataset.sampleMode === "alert" ? "alert" : "normal";
      const dict = dictCache[currentLang];
      if (dict) renderSampleVisitCard(dict);
    });
  });

  document.querySelectorAll("[data-sample-view]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const next = btn.dataset.sampleView;
      currentSampleView = next === "whatsapp" || next === "email" ? next : "card";
      const dict = dictCache[currentLang];
      if (dict) renderSampleVisitCard(dict);
    });
  });

  const copyBtn = document.getElementById("copy-sample-btn");
  if (copyBtn) {
    copyBtn.addEventListener("click", async () => {
      const dict = dictCache[currentLang]?.sample;
      if (!dict) return;
      const text = currentSampleMode === "alert" ? dict.whatsappAlert : dict.whatsappNormal;
      try {
        await navigator.clipboard.writeText(text);
        copyBtn.textContent = dict.copiedBtn || "Copied!";
        setTimeout(() => {
          const fresh = dictCache[currentLang]?.sample;
          if (fresh) copyBtn.textContent = fresh.copyBtn;
        }, 1800);
      } catch {
        // Ignore clipboard denial on non-HTTPS previews
      }
    });
  }
}

function refreshWardResult(dict) {
  const select = document.getElementById("ward-checker-select");
  const result = document.getElementById("ward-checker-result");
  if (!select || !result || !dict?.plans) return;

  const val = Number(select.value);
  if (!val) {
    result.hidden = true;
    return;
  }
  result.hidden = false;
  const eligible = val >= 1 && val <= 12;
  result.className = "ward-result " + (eligible ? "is-eligible" : "is-waitlist");
  const area = dict.plans.wardNames && dict.plans.wardNames[String(val)];
  if (eligible && area && dict.plans.wardInMsgNamed) {
    result.textContent = interpolate(dict.plans.wardInMsgNamed, { ward: val, area });
  } else {
    const tpl = eligible ? dict.plans.wardInMsg : dict.plans.wardOutMsg;
    result.textContent = interpolate(tpl, { ward: val });
  }
}

function initWardChecker() {
  const select = document.getElementById("ward-checker-select");
  if (!select) return;
  select.addEventListener("change", () => {
    const dict = dictCache[currentLang];
    if (dict) refreshWardResult(dict);
  });
}

function initCadenceAndSticky() {
  const priceEl = document.getElementById("core-price-display");
  document.querySelectorAll("[data-core-cadence]").forEach((btn) => {
    btn.addEventListener("click", () => {
      currentCorePrice = btn.dataset.coreCadence === "89" ? "89" : "69";
      document.querySelectorAll("[data-core-cadence]").forEach((b) => {
        b.setAttribute("aria-pressed", b.dataset.coreCadence === currentCorePrice ? "true" : "false");
      });
      if (priceEl) priceEl.textContent = "$" + currentCorePrice;
    });
  });

  const stickyBar = document.getElementById("mobile-sticky-bar");
  const plansSec = document.getElementById("plans");
  if (stickyBar && plansSec && "IntersectionObserver" in window) {
    const io = new IntersectionObserver(
      (entries) => {
        const visible = entries.some((e) => e.isIntersecting);
        stickyBar.classList.toggle("is-hidden", visible);
      },
      { threshold: 0.08 }
    );
    io.observe(plansSec);
  }
}

function initInquiryDialog() {
  const dialog = document.getElementById("inquiry-dialog");
  const form = document.getElementById("inquiry-form");
  const successBox = document.getElementById("inquiry-success");
  if (!dialog || !form || !successBox) return;

  const nameEl = document.getElementById("inq-name");
  const phoneEl = document.getElementById("inq-phone");
  const emailEl = document.getElementById("inq-email");
  const wardEl = document.getElementById("inq-ward");
  const tierSelect = document.getElementById("inq-tier");

  const clearErrors = () => {
    setFieldError(nameEl, "err-inq-name", "");
    setFieldError(phoneEl, "err-inq-phone", "");
    setFieldError(emailEl, "err-inq-email", "");
  };

  const validateInquiryField = (key) => {
    const dict = dictCache[currentLang]?.inquiryModal || {};
    if (key === "name") {
      const ok = nameEl.value.trim().length >= 2;
      setFieldError(nameEl, "err-inq-name", ok ? "" : (dict.errRequired || "Required."));
      return ok;
    }
    if (key === "phone") {
      const raw = phoneEl.value.trim();
      const digits = raw.replace(/\D/g, "");
      const ok = digits.length >= 7 && digits.length <= 16;
      setFieldError(phoneEl, "err-inq-phone", ok ? "" : (raw ? (dict.errPhone || "Enter a valid phone number.") : (dict.errRequired || "Required.")));
      return ok;
    }
    if (key === "email") {
      const val = emailEl.value.trim();
      const ok = !val || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(val);
      setFieldError(emailEl, "err-inq-email", ok ? "" : (dict.errEmail || "Invalid email address."));
      return ok;
    }
    return true;
  };

  const closeDialog = () => dialog.close();

  document.querySelectorAll("[data-open-inquiry]").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (tierSelect && btn.dataset.openInquiry) {
        tierSelect.value = btn.dataset.openInquiry;
      }
      clearErrors();
      setFieldError(null, "err-inq-submit", "");
      form.hidden = false;
      successBox.hidden = true;
      if (typeof dialog.showModal === "function") dialog.showModal();
    });
  });

  dialog.querySelectorAll("[data-close-inquiry]").forEach((btn) => {
    btn.addEventListener("click", closeDialog);
  });

  dialog.addEventListener("click", (e) => {
    if (e.target === dialog) closeDialog();
  });

  [
    [nameEl, "name", "err-inq-name"],
    [phoneEl, "phone", "err-inq-phone"],
    [emailEl, "email", "err-inq-email"]
  ].forEach(([el, key, errId]) => {
    if (!el) return;
    el.addEventListener("blur", () => validateInquiryField(key));
    el.addEventListener("input", () => setFieldError(el, errId, ""));
  });

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const okName = validateInquiryField("name");
    const okPhone = validateInquiryField("phone");
    const okEmail = validateInquiryField("email");

    if (!okName || !okPhone || !okEmail) {
      if (!okName) nameEl.focus();
      else if (!okPhone) phoneEl.focus();
      else emailEl.focus();
      return;
    }

    const dict = dictCache[currentLang];
    const submitBtn = form.querySelector('button[type="submit"]');
    setFieldError(null, "err-inq-submit", "");
    if (submitBtn) submitBtn.disabled = true;
    try {
      const res = await fetch(PUBLIC_SUBMIT_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json", "apikey": SUPABASE_KEY },
        body: JSON.stringify({
          kind: "inquiry",
          full_name: nameEl.value.trim(),
          phone: phoneEl.value.trim(),
          email: emailEl.value.trim() || null,
          bharatpur_ward: String(wardEl.value),
          preferred_tier: document.getElementById("inq-tier")?.value || "general"
        })
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || dict?.inquiryModal?.submitFailed || "Could not submit request. Please check your details and try again.");
      }
    } catch (err) {
      setFieldError(null, "err-inq-submit", err.message || dict?.inquiryModal?.submitFailed || "Could not submit request.");
      if (submitBtn) submitBtn.disabled = false;
      return;
    }
    if (submitBtn) submitBtn.disabled = false;
    const msgEl = document.getElementById("inquiry-success-body");
    if (msgEl && dict?.inquiryModal) {
      msgEl.textContent = interpolate(dict.inquiryModal.successBody, {
        name: nameEl.value.trim(),
        phone: phoneEl.value.trim(),
        ward: wardEl.value
      });
    }
    form.hidden = true;
    successBox.hidden = false;
  });
}

function setFieldError(inputEl, errorId, message) {
  const errEl = document.getElementById(errorId);
  if (inputEl) {
    inputEl.classList.toggle("is-invalid", Boolean(message));
    inputEl.setAttribute("aria-invalid", message ? "true" : "false");
  }
  if (errEl) errEl.textContent = message || "";
}

function initApplyForm() {
  const form = document.getElementById("care-visitor-form");
  if (!form) return;

  const draftBanner = document.getElementById("draft-restored-banner");
  const clearDraftBtn = document.getElementById("clear-draft-btn");
  const successCard = document.getElementById("apply-success-card");
  const editAgainBtn = document.getElementById("apply-edit-btn");

  const fullNameEl = document.getElementById("cv-name");
  const phoneEl = document.getElementById("cv-phone");
  const wardEl = document.getElementById("cv-ward");
  const qualEl = document.getElementById("cv-qual");
  const regEl = document.getElementById("cv-reg");
  const shiftEl = document.getElementById("cv-shift");
  const scopeEl = document.getElementById("cv-scope");
  const councilRadios = form.querySelectorAll('input[name="council"]');

  const getSelectedCouncil = () => {
    const checked = form.querySelector('input[name="council"]:checked');
    return checked ? checked.value : "NNC";
  };

  const saveDraft = () => {
    const payload = {
      name: fullNameEl.value,
      phone: phoneEl.value,
      ward: wardEl.value,
      qual: qualEl.value,
      council: getSelectedCouncil(),
      reg: regEl.value,
      shift: shiftEl.value,
      scope: scopeEl.checked
    };
    try { localStorage.setItem(STORAGE_DRAFT_KEY, JSON.stringify(payload)); } catch {}
  };

  const restoreDraft = () => {
    try {
      const raw = localStorage.getItem(STORAGE_DRAFT_KEY);
      if (!raw) return;
      const data = JSON.parse(raw);
      const hasContent = Boolean(data.name || data.phone || data.ward || data.qual || data.reg);
      if (!hasContent) return;

      if (data.name) fullNameEl.value = data.name;
      if (data.phone) phoneEl.value = data.phone;
      if (data.ward) wardEl.value = data.ward;
      if (data.qual) qualEl.value = data.qual;
      if (data.council) {
        councilRadios.forEach((r) => { r.checked = r.value === data.council; });
      }
      if (data.reg) regEl.value = data.reg;
      if (data.shift) shiftEl.value = data.shift;
      scopeEl.checked = Boolean(data.scope);
      if (draftBanner) draftBanner.hidden = false;
    } catch {}
  };

  const validateSingle = (fieldName) => {
    const dict = dictCache[currentLang]?.applyPage || {};
    const reqMsg = dict.errRequired || "Required.";

    if (fieldName === "name") {
      const ok = fullNameEl.value.trim().length >= 2;
      setFieldError(fullNameEl, "err-cv-name", ok ? "" : reqMsg);
      return ok;
    }
    if (fieldName === "phone") {
      const cleaned = phoneEl.value.replace(/[\s-]/g, "");
      const ok = /^(\+?977)?9[78]\d{8}$/.test(cleaned) || /^\+\d{9,15}$/.test(cleaned);
      setFieldError(phoneEl, "err-cv-phone", ok ? "" : (dict.errPhone || reqMsg));
      return ok;
    }
    if (fieldName === "ward") {
      const w = Number(wardEl.value);
      const ok = w >= 1 && w <= 12;
      setFieldError(wardEl, "err-cv-ward", ok ? "" : reqMsg);
      return ok;
    }
    if (fieldName === "qual") {
      const ok = Boolean(qualEl.value);
      setFieldError(qualEl, "err-cv-qual", ok ? "" : reqMsg);
      return ok;
    }
    if (fieldName === "council") {
      const expected = QUAL_TO_COUNCIL[qualEl.value];
      const ok = !expected || expected === getSelectedCouncil();
      setFieldError(null, "err-cv-council", ok ? "" : (dict.errCouncilMismatch || reqMsg));
      return ok;
    }
    if (fieldName === "reg") {
      const ok = regEl.value.trim().length >= 3;
      setFieldError(regEl, "err-cv-reg", ok ? "" : reqMsg);
      return ok;
    }
    if (fieldName === "scope") {
      const ok = scopeEl.checked;
      setFieldError(scopeEl, "err-cv-scope", ok ? "" : (dict.errScope || reqMsg));
      return ok;
    }
    return true;
  };

  qualEl.addEventListener("change", () => {
    const mapped = QUAL_TO_COUNCIL[qualEl.value];
    if (mapped) {
      councilRadios.forEach((r) => { r.checked = r.value === mapped; });
    }
    setFieldError(qualEl, "err-cv-qual", "");
    setFieldError(null, "err-cv-council", "");
    saveDraft();
  });

  councilRadios.forEach((radio) => {
    radio.addEventListener("change", () => {
      validateSingle("council");
      saveDraft();
    });
  });

  [
    [fullNameEl, "name", "err-cv-name"],
    [phoneEl, "phone", "err-cv-phone"],
    [wardEl, "ward", "err-cv-ward"],
    [regEl, "reg", "err-cv-reg"]
  ].forEach(([el, key, errId]) => {
    el.addEventListener("blur", () => validateSingle(key));
    el.addEventListener("input", () => {
      setFieldError(el, errId, "");
      saveDraft();
    });
    el.addEventListener("change", () => {
      setFieldError(el, errId, "");
      saveDraft();
    });
  });

  shiftEl.addEventListener("change", saveDraft);
  scopeEl.addEventListener("change", () => {
    setFieldError(scopeEl, "err-cv-scope", "");
    saveDraft();
  });

  if (clearDraftBtn) {
    clearDraftBtn.addEventListener("click", () => {
      form.reset();
      try { localStorage.removeItem(STORAGE_DRAFT_KEY); } catch {}
      if (draftBanner) draftBanner.hidden = true;
      ["err-cv-name", "err-cv-phone", "err-cv-ward", "err-cv-qual", "err-cv-council", "err-cv-reg", "err-cv-scope", "err-cv-submit"]
        .forEach((id) => setFieldError(null, id, ""));
    });
  }

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const checks = ["name", "phone", "ward", "qual", "council", "reg", "scope"];
    let firstInvalid = null;
    let allValid = true;

    checks.forEach((key) => {
      const ok = validateSingle(key);
      if (!ok) {
        allValid = false;
        if (!firstInvalid) {
          const map = { name: fullNameEl, phone: phoneEl, ward: wardEl, qual: qualEl, council: councilRadios[0], reg: regEl, scope: scopeEl };
          firstInvalid = map[key];
        }
      }
    });

    if (!allValid) {
      if (firstInvalid) firstInvalid.focus();
      return;
    }

    const dict = dictCache[currentLang]?.applyPage;
    const submitBtn = form.querySelector('button[type="submit"]');
    setFieldError(null, "err-cv-submit", "");
    if (submitBtn) submitBtn.disabled = true;
    try {
      const res = await fetch(PUBLIC_SUBMIT_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json", "apikey": SUPABASE_KEY },
        body: JSON.stringify({
          kind: "application",
          full_name: fullNameEl.value.trim(),
          phone: phoneEl.value.trim(),
          preferred_ward: Number(wardEl.value),
          qualification: qualEl.value,
          licensing_council: getSelectedCouncil(),
          council_registration_number: regEl.value.trim(),
          preferred_shift: shiftEl.value || "morning"
        })
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || dict?.submitFailed || "Could not submit application. Please verify all fields and try again.");
      }
    } catch (err) {
      setFieldError(null, "err-cv-submit", err.message || dict?.submitFailed || "Could not submit application.");
      if (submitBtn) submitBtn.disabled = false;
      return;
    }
    if (submitBtn) submitBtn.disabled = false;
    const msgEl = document.getElementById("apply-success-body");
    if (msgEl && dict) {
      msgEl.textContent = interpolate(dict.successBody, {
        name: fullNameEl.value.trim(),
        council: getSelectedCouncil(),
        reg: regEl.value.trim(),
        phone: phoneEl.value.trim()
      });
    }

    try { localStorage.removeItem(STORAGE_DRAFT_KEY); } catch {}
    if (draftBanner) draftBanner.hidden = true;
    form.hidden = true;
    if (successCard) {
      successCard.hidden = false;
      successCard.focus();
    }
  });

  if (editAgainBtn && successCard) {
    editAgainBtn.addEventListener("click", () => {
      successCard.hidden = true;
      form.hidden = false;
      fullNameEl.focus();
    });
  }

  restoreDraft();
}

document.addEventListener("DOMContentLoaded", () => {
  initLanguageToggle();
  initResponsiveNav();
  initRevealAnimations();
  initDistanceBridge();
  initSampleSwitcher();
  initWardChecker();
  initCadenceAndSticky();
  initInquiryDialog();
  initApplyForm();
});
