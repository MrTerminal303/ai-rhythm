// Node 22+ production-safe Cloudflare Worker smoke check.
// Usage: WORKER_URL=https://... node scripts/smoke.mjs
// Optional: APP_ORIGIN=https://your-frontend.example WORKER_URL=... node scripts/smoke.mjs
// Does not enable or depend on legacy /echo or counter /ws routes.

const rawBase = process.argv[2] ?? process.env.WORKER_URL;
if (!rawBase) {
  console.error("usage: node scripts/smoke.mjs <worker-origin> (or set WORKER_URL)");
  process.exit(2);
}

let base;
try {
  const parsed = new URL(rawBase);
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") throw new Error("HTTP(S) required");
  base = parsed.origin;
} catch (error) {
  console.error(`invalid Worker URL: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(2);
}

const timeoutMs = 8000;
let failures = 0;
function check(name, ok, details = "") {
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${details ? ` — ${details}` : ""}`);
  if (!ok) failures += 1;
}
async function request(path, init = {}) {
  const response = await fetch(`${base}${path}`, {
    ...init,
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await response.text();
  let body = null;
  try { body = text ? JSON.parse(text) : null; } catch { /* retain non-JSON response as null */ }
  return { response, body, text };
}

for (const [path, name, validate] of [
  ["/health", "Worker health", (body) => body?.ok === true && typeof body.cached === "boolean"],
  ["/health?db=1", "Durable Object SQLite health", (body) => body?.ok === true && body?.db === "ok"],
]) {
  try {
    const { response, body, text } = await request(path);
    check(name, response.status === 200 && validate(body), `HTTP ${response.status}; ${text.slice(0, 240)}`);
  } catch (error) {
    check(name, false, error instanceof Error ? error.message : String(error));
  }
}

// When APP_ORIGIN is supplied, verify diagnostics remain disabled even for the
// allowlisted production browser origin. This catches accidental production
// activation of ENABLE_SMOKE_ROUTES without requiring those routes to be enabled.
if (process.env.APP_ORIGIN) {
  let appOrigin;
  try {
    appOrigin = new URL(process.env.APP_ORIGIN).origin;
    if (!appOrigin.startsWith("https://") && !appOrigin.startsWith("http://")) throw new Error("HTTP(S) origin required");
  } catch (error) {
    check("APP_ORIGIN format", false, error instanceof Error ? error.message : String(error));
    appOrigin = null;
  }
  if (appOrigin) {
    for (const path of ["/echo?msg=production-smoke", "/ws"]) {
      try {
        const { response, text } = await request(path, { headers: { Origin: appOrigin } });
        check(`${path} remains disabled`, response.status === 404, `HTTP ${response.status}; ${text.slice(0, 160)}`);
      } catch (error) {
        check(`${path} remains disabled`, false, error instanceof Error ? error.message : String(error));
      }
    }
  }
} else {
  console.log("INFO legacy diagnostic-route checks skipped; set APP_ORIGIN to verify production routes return 404.");
}

if (failures > 0) {
  console.error(`${failures} smoke check(s) failed`);
  process.exit(1);
}
console.log("Worker smoke checks passed");
