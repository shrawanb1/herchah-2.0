import "jsr:@supabase/functions-js/edge-runtime.d.ts";

const ALLOWED_ORIGIN_RE = /^https:\/\/(herchah-2-0\.vercel\.app|appassets\.herchah\.local)$|^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;

function buildCors(origin: string | null): Record<string, string> {
  const allowOrigin = origin && ALLOWED_ORIGIN_RE.test(origin) ? origin : "https://herchah-2-0.vercel.app";
  return {
    "Access-Control-Allow-Origin": allowOrigin,
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization, apikey",
    "Vary": "Origin",
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store"
  };
}

async function sha256Hex(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

Deno.serve(async (req: Request) => {
  const origin = req.headers.get("origin");
  const headers = buildCors(origin);

  if (req.method === "OPTIONS") {
    if (origin && !ALLOWED_ORIGIN_RE.test(origin)) {
      return new Response(JSON.stringify({ error: "Origin not allowed" }), { status: 403, headers });
    }
    return new Response(null, { status: 204, headers });
  }

  if (req.method !== "POST") {
    return new Response(JSON.stringify({ error: "Method not allowed" }), { status: 405, headers });
  }

  if (origin && !ALLOWED_ORIGIN_RE.test(origin)) {
    return new Response(JSON.stringify({ error: "Origin not allowed" }), { status: 403, headers });
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !serviceKey) {
    return new Response(JSON.stringify({ error: "Service misconfigured" }), { status: 500, headers });
  }

  let body: Record<string, unknown>;
  try {
    const text = await req.text();
    if (text.length > 8192) {
      return new Response(JSON.stringify({ error: "Payload too large" }), { status: 413, headers });
    }
    body = JSON.parse(text);
  } catch {
    return new Response(JSON.stringify({ error: "Invalid JSON payload" }), { status: 400, headers });
  }

  const kind = body.kind;
  if (kind !== "inquiry" && kind !== "application") {
    return new Response(JSON.stringify({ error: "Invalid submission kind" }), { status: 400, headers });
  }

  const fullName = String(body.full_name ?? "").trim();
  const phone = String(body.phone ?? "").trim();
  const digits = phone.replace(/\D/g, "");

  if (fullName.length < 2 || fullName.length > 120) {
    return new Response(JSON.stringify({ error: "Invalid full_name" }), { status: 400, headers });
  }
  if (phone.length < 7 || phone.length > 30 || digits.length < 7 || digits.length > 16) {
    return new Response(JSON.stringify({ error: "Invalid phone number" }), { status: 400, headers });
  }

  const restHeaders = {
    "apikey": serviceKey,
    "Authorization": `Bearer ${serviceKey}`,
    "Content-Type": "application/json",
    "Prefer": "return=representation"
  };

  const rawIp = (req.headers.get("x-forwarded-for") || req.headers.get("cf-connecting-ip") || "unknown").split(",")[0].trim();
  const ipBucket = "ip:" + await sha256Hex(rawIp);
  const phoneBucket = "phone:" + await sha256Hex(digits);
  const fifteenMinAgo = new Date(Date.now() - 15 * 60 * 1000).toISOString();
  const sixtyMinAgo = new Date(Date.now() - 60 * 60 * 1000).toISOString();

  const [ipCheck, phoneCheck] = await Promise.all([
    fetch(`${supabaseUrl}/rest/v1/intake_rate_limits?bucket_key=eq.${encodeURIComponent(ipBucket)}&created_at=gte.${encodeURIComponent(fifteenMinAgo)}&select=id`, { headers: restHeaders }),
    fetch(`${supabaseUrl}/rest/v1/intake_rate_limits?bucket_key=eq.${encodeURIComponent(phoneBucket)}&created_at=gte.${encodeURIComponent(sixtyMinAgo)}&select=id`, { headers: restHeaders })
  ]);

  if (ipCheck.ok && phoneCheck.ok) {
    const ipHits = await ipCheck.json();
    const phoneHits = await phoneCheck.json();
    if (Array.isArray(ipHits) && ipHits.length >= 8) {
      return new Response(JSON.stringify({ error: "Rate limit exceeded. Please retry in 15 minutes." }), { status: 429, headers });
    }
    if (Array.isArray(phoneHits) && phoneHits.length >= 3) {
      return new Response(JSON.stringify({ error: "Too many requests for this number. Please wait before retrying." }), { status: 429, headers });
    }
  }

  let targetTable = "";
  let record: Record<string, unknown> = {};

  if (kind === "inquiry") {
    const email = body.email ? String(body.email).trim() : null;
    const ward = String(body.bharatpur_ward ?? "").trim();
    const tier = String(body.preferred_tier ?? "general").trim();
    if (email && (email.length > 160 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) {
      return new Response(JSON.stringify({ error: "Invalid email address" }), { status: 400, headers });
    }
    if (!/^([1-9]|1[0-9]|2[0-9]|13-29)$/.test(ward)) {
      return new Response(JSON.stringify({ error: "Invalid Bharatpur ward" }), { status: 400, headers });
    }
    if (!["general", "core", "gulf"].includes(tier)) {
      return new Response(JSON.stringify({ error: "Invalid preferred_tier" }), { status: 400, headers });
    }
    targetTable = "pilot_inquiries";
    record = { full_name: fullName, phone, email, bharatpur_ward: ward, preferred_tier: tier };
  } else {
    const cleanedPhone = phone.replace(/[\s-]/g, "");
    if (!/^(\+?977)?9[78]\d{8}$/.test(cleanedPhone) && !/^\+\d{9,15}$/.test(cleanedPhone)) {
      return new Response(JSON.stringify({ error: "Invalid Nepal/international mobile format" }), { status: 400, headers });
    }
    const wardNum = Number(body.preferred_ward);
    if (!Number.isInteger(wardNum) || wardNum < 1 || wardNum > 12) {
      return new Response(JSON.stringify({ error: "Core pilot geofence requires Bharatpur Ward 1-12" }), { status: 400, headers });
    }
    const qual = String(body.qualification ?? "").trim();
    const council = String(body.licensing_council ?? "").trim();
    const regNum = String(body.council_registration_number ?? "").trim();
    const shift = String(body.preferred_shift ?? "morning").trim();
    const expectedCouncil = qual === "staff_nurse" || qual === "anm" ? "NNC" : (qual === "ha" || qual === "cma" ? "NHPC" : "");
    if (!expectedCouncil) {
      return new Response(JSON.stringify({ error: "Invalid qualification" }), { status: 400, headers });
    }
    if (council !== expectedCouncil) {
      return new Response(JSON.stringify({ error: `Qualification ${qual} requires ${expectedCouncil}` }), { status: 400, headers });
    }
    if (regNum.length < 3 || regNum.length > 60) {
      return new Response(JSON.stringify({ error: "Invalid council registration number" }), { status: 400, headers });
    }
    if (!["morning", "midday", "flexible"].includes(shift)) {
      return new Response(JSON.stringify({ error: "Invalid preferred_shift" }), { status: 400, headers });
    }
    targetTable = "care_visitor_applications";
    record = {
      full_name: fullName,
      phone,
      preferred_ward: wardNum,
      qualification: qual,
      licensing_council: council,
      council_registration_number: regNum,
      preferred_shift: shift
    };
  }

  const insRes = await fetch(`${supabaseUrl}/rest/v1/${targetTable}`, {
    method: "POST",
    headers: restHeaders,
    body: JSON.stringify(record)
  });

  if (!insRes.ok) {
    return new Response(JSON.stringify({ error: "Submission rejected" }), { status: 400, headers });
  }

  await fetch(`${supabaseUrl}/rest/v1/intake_rate_limits`, {
    method: "POST",
    headers: { ...restHeaders, "Prefer": "return=minimal" },
    body: JSON.stringify([{ bucket_key: ipBucket }, { bucket_key: phoneBucket }])
  }).catch(() => {});

  const rows = await insRes.json().catch(() => []);
  return new Response(JSON.stringify({ ok: true, id: rows?.[0]?.id ?? null }), { status: 201, headers });
});
