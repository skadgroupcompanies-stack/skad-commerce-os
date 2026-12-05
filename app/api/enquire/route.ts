import { NextResponse } from "next/server";

// Server-side proxy: the browser keeps posting to /api/enquire (same origin, no CORS),
// and this handler forwards the brief to the Django backend.
const BACKEND_URL = (process.env.BACKEND_URL ?? "http://127.0.0.1:8000").replace(/\/+$/, "");
const TIMEOUT_MS = 10_000;

const isEmail = (v: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);

export async function POST(req: Request) {
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: "invalid_json" }, { status: 400 });
  }

  // honeypot: real people never fill this hidden field
  if (typeof body.trap === "string" && body.trap.trim() !== "") {
    return NextResponse.json({ ok: true });
  }

  // cheap pre-check so obviously bad input never costs a backend round trip
  const name = typeof body.name === "string" ? body.name.trim() : "";
  const email = typeof body.email === "string" ? body.email.trim() : "";
  if (!name || !isEmail(email)) {
    return NextResponse.json({ ok: false, error: "validation_failed" }, { status: 422 });
  }

  // pass the visitor's IP/user-agent on so the backend can rate-limit and log the real client
  const forwardedFor = req.headers.get("x-forwarded-for");
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json",
  };
  if (forwardedFor) headers["X-Forwarded-For"] = forwardedFor;
  const userAgent = req.headers.get("user-agent");
  if (userAgent) headers["User-Agent"] = userAgent;

  try {
    const res = await fetch(`${BACKEND_URL}/api/v1/enquiries/`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });

    const data = await res.json().catch(() => null);

    if (res.ok) {
      return NextResponse.json({ ok: true, id: data?.id });
    }
    if (res.status === 422) {
      return NextResponse.json(
        { ok: false, error: "validation_failed", details: data?.details },
        { status: 422 }
      );
    }
    if (res.status === 429) {
      return NextResponse.json({ ok: false, error: "rate_limited" }, { status: 429 });
    }
    console.error("[enquiry] backend rejected request", res.status);
    return NextResponse.json({ ok: false, error: "upstream_error" }, { status: 502 });
  } catch (err) {
    console.error("[enquiry] backend unreachable", err);
    return NextResponse.json({ ok: false, error: "upstream_unavailable" }, { status: 503 });
  }
}
