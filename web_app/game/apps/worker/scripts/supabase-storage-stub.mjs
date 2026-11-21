// W5 T20b F1 — local Supabase Storage REST stub for the e2e audio path.
//
// The DO's audio_acked handler (room-do.ts → SELF Service Binding → /audio/*)
// mints + verifies signed URLs at `SUPABASE_STORAGE_BASE` (env-driven since
// b9a12e0, index.ts:57-63). No local stub existed; F1 (w5-audio.spec.ts:202)
// blocked at the client's PUT to the signed URL (the real Supabase is not
// reachable in a local e2e).
//
// This stub mirrors the three calls supabase-storage.ts makes:
//   POST /object/sign/{bucket}/{path}   → { signedURL } (mint)
//   PUT  /object/{bucket}/{path}        → store raw bytes (client upload)
//   GET  /object/{bucket}/{path}        → bytes (the DO's getObjectBytes)
//   GET  /object/info/{bucket}/{path}   → 200/404 existence (objectExists)
//
// Usage:
//   node apps/worker/scripts/supabase-storage-stub.mjs            # port 8795
//   node apps/worker/scripts/supabase-storage-stub.mjs --self-test
//
// Wire into the e2e wrangler dev env:
//   SUPABASE_STORAGE_BASE=http://127.0.0.1:8795
//   SUPABASE_BUCKET=temp-audio
//
// In-memory only; no persistence; no new deps (Node 18+ built-in http/crypto).

import http from "node:http";
import crypto from "node:crypto";

const PORT = Number(process.env.STUB_PORT ?? 8795);
const BUCKET = process.env.SUPABASE_BUCKET ?? "temp-audio";

/** @type {Map<string, { bytes: Uint8Array; type: string }>} */
const objects = new Map();

function keyFor(bucket, path) {
  // bucket is already decoded at the call site; path is the raw %2F-encoded
  // form from the URL pathname (a single segment). Decode it ONCE so the
  // key matches what the sign/GET/PUT routes all produce.
  return `${bucket}/${decodeURIComponent(path)}`;
}

function logLine(req, res) {
  console.log(`[stub] ${req.method} ${req.url} → ${res.statusCode}`);
}

function startServer() {
  const server = http.createServer((req, res) => {
    // CORS: the e2e browser (localhost:3000) PUTs to this stub directly.
    // Allow any origin; OPTIONS preflight returns 204 immediately.
    for (const [k, v] of Object.entries({
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET,PUT,POST,DELETE,OPTIONS",
      "Access-Control-Allow-Headers": "*",
      "Access-Control-Max-Age": "600",
    })) res.setHeader(k, v);
    if (req.method === "OPTIONS") { res.writeHead(204); return res.end(); }

    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const seg = url.pathname.split("/").filter(Boolean);

    // POST /object/sign/{bucket}/{path} — supabase-storage.ts encodes the
    // FULL objectKey as a single %2F-escaped segment. The signedUrl carries
    // the raw objectKey (already-decoded at the sign call site) as ONE
    // encodeURIComponent'd segment. Use the actual port (not PORT, which
    // may be overridden by STUB_PORT).
    if (req.method === "POST" && seg[0] === "object" && seg[1] === "sign" && seg.length >= 4) {
      const bucket = decodeURIComponent(seg[2]);
      // The objectKey may arrive as ONE %2F-encoded segment (supabase-storage.ts
      // encodeURIComponent's the full key) or as MULTIPLE /-separated segments
      // (the self-test's unencoded fetch URL). Join the remaining segments to
      // recover the key in both forms; decode each so the stored key is raw.
      const objectKey = seg.slice(3).map((s) => decodeURIComponent(s)).join("/");
      const token = crypto.randomBytes(16).toString("hex");
      const actualPort = server.address().port;
      const signedUrl = `http://127.0.0.1:${actualPort}/object/${encodeURIComponent(bucket)}/${encodeURIComponent(objectKey)}?token=${token}`;
      res.statusCode = 200;
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ signedURL: signedUrl }));
      logLine(req, res);
      return;
    }

    // PUT /object/{bucket}/{path}  (the client's uploadSelectionAudio PUT).
    // The signed URL carries the objectKey as a single %2F-encoded segment;
    // decode + join to recover the raw key (must match what sign stored).
    if (req.method === "PUT" && seg[0] === "object" && seg[1] !== "sign" && seg.length >= 3) {
      const bucket = decodeURIComponent(seg[1]);
      const rawKey = seg.slice(2).map((s) => decodeURIComponent(s)).join("/");
      const key = `${bucket}/${rawKey}`;
      const chunks = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        const bytes = new Uint8Array(Buffer.concat(chunks));
        objects.set(key, { bytes, type: req.headers["content-type"] ?? "application/octet-stream" });
        res.statusCode = 200;
        res.end();
        logLine(req, res);
      });
      return;
    }

    // GET /object/{bucket}/{path}  (the DO's getObjectBytes). Same raw-key
    // convention as PUT: the pathname carries ONE %2F-encoded segment (or
    // multiple /-separated segments for the self-test's unencoded URL).
    if (req.method === "GET" && seg[0] === "object" && seg[1] !== "info" && seg.length >= 3) {
      const bucket = decodeURIComponent(seg[1]);
      const rawKey = seg.slice(2).map((s) => decodeURIComponent(s)).join("/");
      const key = `${bucket}/${rawKey}`;
      const obj = objects.get(key);
      if (obj === undefined) {
        res.statusCode = 404;
        res.end();
        logLine(req, res);
        return;
      }
      res.statusCode = 200;
      res.setHeader("Content-Type", obj.type);
      res.setHeader("Content-Length", String(obj.bytes.byteLength));
      res.end(Buffer.from(obj.bytes));
      logLine(req, res);
      return;
    }

    // GET /object/info/{bucket}/{path}  (the DO's objectExists). The `info`
    // segment is consumed first; the remaining segments form the key.
    if (req.method === "GET" && seg[0] === "object" && seg[1] === "info" && seg.length >= 3) {
      const bucket = decodeURIComponent(seg[2]);
      const rawKey = seg.slice(3).map((s) => decodeURIComponent(s)).join("/");
      const key = `${bucket}/${rawKey}`;
      const exists = objects.has(key);
      res.statusCode = exists ? 200 : 404;
      res.end();
      logLine(req, res);
      return;
    }

    res.statusCode = 404;
    res.end();
    logLine(req, res);
  });
  return new Promise((resolve) => {
    server.listen(PORT, "127.0.0.1", () => {
      console.log(`[stub] listening on 127.0.0.1:${PORT} (bucket=${BUCKET})`);
      resolve(server);
    });
  });
}

async function selfTest() {
  // A self-contained ephemeral-port server so the self-test does not collide
  // with a running stub on 8795.
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const seg = url.pathname.split("/").filter(Boolean);
    if (req.method === "POST" && seg[0] === "object" && seg[1] === "sign" && seg.length >= 4) {
      const bucket = decodeURIComponent(seg[2]);
      // The objectKey arrives either as ONE %2F-encoded segment (the real
      // supabase-storage.ts encodeURIComponent's the full key) or as MULTIPLE
      // /-separated segments (the self-test's unencoded fetch URL). Join +
      // decode each remaining segment to recover the raw key in both forms.
      const objectKey = seg.slice(3).map((s) => decodeURIComponent(s)).join("/");
      const token = crypto.randomBytes(16).toString("hex");
      const signedUrl = `http://127.0.0.1:${server.address().port}/object/${encodeURIComponent(bucket)}/${encodeURIComponent(objectKey)}?token=${token}`;
      res.statusCode = 200;
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ signedURL: signedUrl }));
      return;
    }
    if (req.method === "PUT" && seg[0] === "object" && seg[1] !== "sign" && seg.length >= 3) {
      const bucket = decodeURIComponent(seg[1]);
      const rawKey = seg.slice(2).map((s) => decodeURIComponent(s)).join("/");
      const key = `${bucket}/${rawKey}`;
      const chunks = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        const bytes = new Uint8Array(Buffer.concat(chunks));
        objects.set(key, { bytes, type: req.headers["content-type"] ?? "application/octet-stream" });
        res.statusCode = 200;
        res.end();
      });
      return;
    }
    if (req.method === "GET" && seg[0] === "object" && seg[1] !== "info" && seg.length >= 3) {
      const bucket = decodeURIComponent(seg[1]);
      const rawKey = seg.slice(2).map((s) => decodeURIComponent(s)).join("/");
      const key = `${bucket}/${rawKey}`;
      const obj = objects.get(key);
      if (obj === undefined) {
        res.statusCode = 404;
        res.end();
        return;
      }
      res.statusCode = 200;
      res.setHeader("Content-Type", obj.type);
      res.end(Buffer.from(obj.bytes));
      return;
    }
    if (req.method === "GET" && seg[0] === "object" && seg[1] === "info" && seg.length >= 3) {
      const bucket = decodeURIComponent(seg[2]);
      const rawKey = seg.slice(3).map((s) => decodeURIComponent(s)).join("/");
      const key = `${bucket}/${rawKey}`;
      const exists = objects.has(key);
      res.statusCode = exists ? 200 : 404;
      res.end();
      return;
    }
    res.statusCode = 404;
    res.end();
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;
  // sign → mint (the path is encodeURIComponent'd per-segment, so the
  // signed URL carries the encoded form; accept either shape)
  const signRes = await fetch(`${base}/object/sign/temp-audio/room-1/upload-1/file.webm`, {
    method: "POST",
    body: JSON.stringify({ expiresIn: 600 }),
  });
  if (signRes.status !== 200) throw new Error(`sign: expected 200, got ${signRes.status}`);
  const { signedURL } = await signRes.json();
  if (!/\/object\/temp-audio\/(room-1(\/|%2F)upload-1(\/|%2F)file\.webm)/.test(signedURL)) {
    throw new Error(`sign: bad signedURL ${signedURL}`);
  }
  // PUT → store
  const putRes = await fetch(signedURL, {
    method: "PUT",
    body: new Uint8Array([1, 2, 3, 4]),
    headers: { "Content-Type": "audio/webm" },
  });
  if (putRes.status !== 200) throw new Error(`PUT: expected 200, got ${putRes.status}`);
  // GET → read back
  const getRes = await fetch(`${base}/object/temp-audio/room-1/upload-1/file.webm`);
  if (getRes.status !== 200) throw new Error(`GET: expected 200, got ${getRes.status}`);
  const buf = new Uint8Array(await getRes.arrayBuffer());
  if (buf.length !== 4 || buf[0] !== 1 || buf[3] !== 4) throw new Error(`GET: bytes mismatch ${Array.from(buf)}`);
  // info → exists
  const infoRes = await fetch(`${base}/object/info/temp-audio/room-1/upload-1/file.webm`);
  if (infoRes.status !== 200) throw new Error(`info: expected 200, got ${infoRes.status}`);
  // info → absent
  const absentRes = await fetch(`${base}/object/info/temp-audio/no-such/object`);
  if (absentRes.status !== 404) throw new Error(`info-absent: expected 404, got ${absentRes.status}`);
  server.close();
  console.log("PASS");
}

if (process.argv.includes("--self-test")) {
  selfTest()
    .then(() => process.exit(0))
    .catch((e) => {
      console.error(`FAIL: ${e.message}`);
      process.exit(1);
    });
} else {
  startServer();
}
