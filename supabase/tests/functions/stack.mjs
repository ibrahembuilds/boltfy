// A local stand-in for a Supabase project, for testing the edge functions and
// the web app end to end:
//
//   /rest/v1       -> a real PostgREST on a real Postgres (Row Level Security on)
//   /auth/v1       -> a minimal sign-in service (passwords are not checked)
//   /functions/v1  -> the real edge functions, on Deno (host.ts)
//
// plus a stand-in for useSend that behaves like the real one where it matters
// for us (read from its source, https://github.com/usesend/useSend):
//   - a request is only put in a queue; an email that cannot be sent afterwards
//     (limit reached, address suppressed or malformed) still got an id
//   - an email that could not be stored is missing from the answer
//   - an Idempotency-Key reused with another body: 409, and the same code while
//     the first request is still running
//   - the hosted version answers 429 after 2 requests in one second
//   - a "Sending" key may only send
//
// Not a security boundary and not for production.
import { createHmac, createHash, randomUUID } from "node:crypto";
import { spawn, execFileSync } from "node:child_process";
import { createServer, request as httpRequest } from "node:http";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { existsSync, readdirSync, writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";

const HERE = dirname(fileURLToPath(import.meta.url));
export const JWT_SECRET = "local-test-secret-that-is-long-enough-for-hs256";
const b64 = (v) => Buffer.from(typeof v === "string" ? v : JSON.stringify(v)).toString("base64url");

export function signJwt(claims, secret = JWT_SECRET) {
  const head = `${b64({ alg: "HS256", typ: "JWT" })}.${b64({ exp: Math.floor(Date.now() / 1000) + 86400, ...claims })}`;
  return `${head}.${createHmac("sha256", secret).update(head).digest("base64url")}`;
}
export const ANON_KEY = signJwt({ role: "anon" });
export const SERVICE_KEY = signJwt({ role: "service_role" });

function verifyJwt(token) {
  const [h, p, s] = String(token).split(".");
  if (!s || createHmac("sha256", JWT_SECRET).update(`${h}.${p}`).digest("base64url") !== s) return null;
  return JSON.parse(Buffer.from(p, "base64url").toString());
}

const readBody = async (req) => {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  return Buffer.concat(chunks);
};
const reply = (res, status, body, headers = {}) => {
  res.writeHead(status, { "content-type": "application/json", ...headers });
  res.end(body === undefined ? "" : JSON.stringify(body));
};
const listen = (server, port) => new Promise((ok) => server.listen(port, "127.0.0.1", ok));

const VALID = /^[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+(\.[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+)*@([A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?\.)+[A-Za-z]{2,}$/;

const apiError = (code, message) => ({ error: { code, message } });

/** The useSend stand-in. `sent` is every email that really went out; `fail(...)` queues errors. */
export class FakeUseSend {
  constructor() {
    this.reset();
  }
  reset() {
    this.sent = [];
    this.requests = [];
    this.failures = [];
    this.emails = new Map();
    this.keys = new Map();
    this.suppressed = new Set();
    /** How many emails the account may still send, and what it says after that. */
    this.quota = Infinity;
    this.reason = "EMAIL_DAILY_LIMIT_REACHED";
    /** Position of an email in the next batch that cannot be stored. */
    this.loseAt = null;
    this.sendingKey = false;
    this.requestsPerSecond = Infinity;
    this.window = { from: 0, count: 0 };
    this.refused = 0;
  }
  /**
   * Answer the next sending request(s) with an error, one per argument.
   * `afterAccepting`: take the emails, then lose the reply. `pass`: let this one through.
   */
  fail(...errors) {
    this.failures.push(...errors);
  }
  deliveriesTo(address) {
    return this.sent.filter((e) => e.to === address).length;
  }
  event(email, status, data) {
    email.emailEvents.push({ emailId: email.id, status, data, createdAt: new Date().toISOString() });
  }
  accept(mail) {
    const email = { ...mail, id: `c${randomUUID().replaceAll("-", "").slice(0, 24)}`, emailEvents: [] };
    this.emails.set(email.id, email);
    if (this.suppressed.has(email.to)) this.event(email, "SUPPRESSED", { error: "All TO recipients are suppressed. No emails to send." });
    else if (this.quota <= 0) this.event(email, "FAILED", { error: "Email sending limit reached", reason: this.reason, limit: 100 });
    else if (!VALID.test(email.to)) this.event(email, "FAILED", { error: "BadRequestException: Local address contains control or whitespace" });
    else {
      this.quota--;
      this.sent.push(email);
      this.event(email, "SENT", {});
    }
    return { emailId: email.id };
  }
  async handle(req, res) {
    const raw = await readBody(req);
    const second = Math.floor(Date.now() / 1000);
    if (this.window.from !== second) this.window = { from: second, count: 0 };
    if (++this.window.count > this.requestsPerSecond) {
      this.refused++;
      return reply(res, 429, apiError("RATE_LIMITED", "Rate limit exceeded. Try again in 1 seconds."), { "retry-after": "1" });
    }
    if (req.headers.authorization !== "Bearer us_test_key") return reply(res, 403, apiError("FORBIDDEN", "Invalid API token"));
    if (req.method === "GET") {
      if (this.sendingKey) return reply(res, 403, apiError("FORBIDDEN", "SENDING API keys can only send email via POST /emails or POST /emails/batch."));
      const email = this.emails.get(req.url.match(/^\/api\/v1\/emails\/(\w+)$/)?.[1]);
      return email ? reply(res, 200, email) : reply(res, 404, apiError("NOT_FOUND", "Email not found"));
    }

    const body = JSON.parse(raw.toString() || "null");
    const key = req.headers["idempotency-key"];
    this.requests.push({ path: req.url, key, headers: req.headers, body });
    const failure = this.failures.shift();
    if (failure && !failure.afterAccepting && !failure.pass) return reply(res, failure.status, failure.body ?? apiError("INTERNAL_SERVER_ERROR", "Injected failure"));

    const hash = createHash("sha256").update(raw).digest("hex");
    const before = key && this.keys.get(key);
    if (before && before.hash !== hash) return reply(res, 409, apiError("NOT_UNIQUE", "Idempotency-Key already used with a different payload"));
    if (before) return reply(res, 200, before.response);

    const list = Array.isArray(body) ? body : [body];
    if (list.length > 100 || !list.every((m) => m?.to && m.from && m.subject && (m.html || m.text) && !("reply_to" in m) && !("tags" in m))) {
      return reply(res, 400, { success: false, error: { name: "ZodError", issues: [{ message: "Invalid request" }] } });
    }
    const lost = this.loseAt;
    this.loseAt = null;
    const ids = list.filter((_, i) => i !== lost).map((m) => this.accept(m));
    const response = Array.isArray(body) ? { data: ids } : ids[0];
    if (key) this.keys.set(key, { hash, response });
    if (failure?.afterAccepting) return reply(res, failure.status ?? 502, "Lost reply");
    reply(res, 200, response);
  }
}

function psqlEnv() {
  return { ...process.env, PGHOST: process.env.PGHOST ?? "127.0.0.1", PGUSER: process.env.PGUSER ?? "postgres" };
}

/** Run SQL as the superuser and return rows as objects. */
export function makeSql(db) {
  return (query) => {
    const out = execFileSync(
      "psql",
      ["-X", "-q", "-t", "-A", "-v", "ON_ERROR_STOP=1", "-d", db, "-c", query],
      { env: psqlEnv(), maxBuffer: 1 << 28 },
    ).toString().trim();
    return out;
  };
}
export const makeRows = (sql) => (query) => JSON.parse(sql(`select coalesce(json_agg(q), '[]') from (${query}) q`));

export function resetDatabase(db, { upTo } = {}) {
  const env = psqlEnv();
  const run = (args) => execFileSync("psql", ["-X", "-q", "-v", "ON_ERROR_STOP=1", ...args], { env, stdio: ["ignore", "ignore", "pipe"] });
  run(["-d", "postgres", "-c", `DROP DATABASE IF EXISTS ${db} WITH (FORCE)`, "-c", `CREATE DATABASE ${db}`]);
  run(["-d", db, "-f", join(HERE, "..", "00_supabase_stub.sql")]);
  const dir = join(HERE, "..", "..", "migrations");
  for (const f of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
    if (upTo && f > upTo) break;
    run(["-d", db, "-f", join(dir, f)]);
  }
}

async function waitFor(check, what, ms = 60_000) {
  const until = Date.now() + ms;
  for (;;) {
    try {
      if (await check()) return;
    } catch {
      /* not up yet */
    }
    if (Date.now() > until) throw new Error(`${what} did not start`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

/**
 * Start everything. `basePort` .. `basePort + 3` must be free
 * (below 32768, or Linux may hand one of them to an outgoing connection).
 * `functionEnv` adds or (with undefined) removes edge-function secrets.
 */
export async function startStack({ db = "boltfy_functions", basePort = 24400, functionEnv = {}, staticDir, quiet = true } = {}) {
  const env = psqlEnv();
  const [gatewayPort, restPort, functionsPort, mailPort] = [0, 1, 2, 3].map((i) => basePort + i);
  const url = `http://127.0.0.1:${gatewayPort}`;
  const children = [];
  const log = [];
  const start = (cmd, args, extra) => {
    const child = spawn(cmd, args, { env: extra, stdio: ["ignore", "pipe", "pipe"] });
    for (const s of [child.stdout, child.stderr]) {
      s.on("data", (d) => {
        log.push(d.toString());
        if (!quiet) process.stderr.write(d);
      });
    }
    child.on("error", (e) => log.push(String(e)));
    children.push(child);
    return child;
  };

  const mail = new FakeUseSend();
  const mailServer = createServer((req, res) => mail.handle(req, res).catch((e) => reply(res, 500, apiError("INTERNAL_SERVER_ERROR", String(e)))));
  // psql runs synchronously below and can block this process for longer than
  // Node keeps idle connections open (5 s), which would look like a lost reply.
  mailServer.keepAliveTimeout = 600_000;
  await listen(mailServer, mailPort);

  const conf = join(mkdtempSync(join(tmpdir(), "boltfy-pgrst-")), "postgrest.conf");
  const password = env.PGPASSWORD ? `:${encodeURIComponent(env.PGPASSWORD)}` : "";
  writeFileSync(
    conf,
    [
      `db-uri = "postgres://${env.PGUSER}${password}@${env.PGHOST}:${env.PGPORT ?? 5432}/${db}"`,
      `db-schemas = "public"`,
      `db-anon-role = "anon"`,
      `db-max-rows = 1000`, // Supabase's default: larger reads are cut off silently
      `jwt-secret = "${JWT_SECRET}"`,
      `server-host = "127.0.0.1"`,
      `server-port = ${restPort}`,
    ].join("\n"),
  );
  start(process.env.POSTGREST_BIN ?? "postgrest", [conf], env);

  const functions = readdirSync(join(HERE, "..", "..", "functions")).filter((d) => existsSync(join(HERE, "..", "..", "functions", d, "index.ts")));
  const fnEnv = {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    ...Object.fromEntries(Object.entries(process.env).filter(([k]) => /^(DENO_|HTTPS?_PROXY$|https?_proxy$|SSL_CERT|NODE_EXTRA)/.test(k))),
    NO_PROXY: "127.0.0.1,localhost",
    no_proxy: "127.0.0.1,localhost",
    SUPABASE_URL: url,
    SUPABASE_SERVICE_ROLE_KEY: SERVICE_KEY,
    SUPABASE_ANON_KEY: ANON_KEY,
    USESEND_API_KEY: "us_test_key",
    USESEND_BASE_URL: `http://127.0.0.1:${mailPort}`,
    USESEND_REQUESTS_PER_SECOND: "50", // like a server of your own; one test uses the hosted version's 2
    APP_URL: "https://app.example.test",
    EMAIL_FROM: "Boltfy <noreply@mail.example.test>",
    FUNCTIONS_PORT: String(functionsPort),
    FUNCTIONS: functions.join(","),
    ...functionEnv,
  };
  for (const k of Object.keys(fnEnv)) if (fnEnv[k] === undefined) delete fnEnv[k];
  // The same supabase-js release the functions import from esm.sh, from npm.
  const importMap = `--import-map=${join(HERE, "importmap.json")}`;
  start(process.env.DENO_BIN ?? "deno", ["run", "--no-config", "--no-lock", "--node-modules-dir=none", "--allow-all", importMap, join(HERE, "host.ts")], fnEnv);

  // --- gateway -----------------------------------------------------------
  const cors = {
    "access-control-allow-origin": "*",
    "access-control-allow-headers": "*, authorization, apikey, content-type, x-client-info, prefer, accept-profile, content-profile, range, range-unit",
    "access-control-allow-methods": "GET, POST, PATCH, PUT, DELETE, HEAD, OPTIONS",
    "access-control-expose-headers": "content-range",
  };
  const sql = makeSql(db);
  const rows = makeRows(sql);
  const lit = (s) => `'${String(s).replace(/'/g, "''")}'`;
  const userJson = (u) => ({
    id: u.id, aud: "authenticated", role: "authenticated", email: u.email, email_confirmed_at: "2026-01-01T00:00:00Z",
    app_metadata: { provider: "email" }, user_metadata: { full_name: u.email.split("@")[0] }, created_at: "2026-01-01T00:00:00Z",
  });
  const session = (u) => ({
    access_token: signJwt({ sub: u.id, role: "authenticated", email: u.email }), token_type: "bearer", expires_in: 86400,
    expires_at: Math.floor(Date.now() / 1000) + 86400, refresh_token: `rt-${u.id}`, user: userJson(u),
  });

  const auth = async (req, res, path) => {
    const body = JSON.parse((await readBody(req)).toString() || "{}");
    const claims = verifyJwt((req.headers.authorization ?? "").replace(/^Bearer /, ""));
    if (path.startsWith("/user")) {
      const [u] = claims?.sub ? rows(`select id, email from auth.users where id = ${lit(claims.sub)}`) : [];
      return u ? reply(res, 200, userJson(u), cors) : reply(res, 401, { msg: "invalid token" }, cors);
    }
    if (path.startsWith("/token")) {
      const where = body.email ? `email = ${lit(body.email)}` : `id = ${lit(String(body.refresh_token).slice(3))}`;
      const [u] = rows(`select id, email from auth.users where ${where}`);
      return u ? reply(res, 200, session(u), cors) : reply(res, 400, { error_description: "Invalid login credentials" }, cors);
    }
    if (path.startsWith("/logout")) return reply(res, 204, undefined, cors);
    const admin = claims?.role === "service_role" ? path.match(/^\/admin\/users\/([0-9a-f-]{36})$/) : null;
    if (admin && req.method === "GET") {
      const [u] = rows(`select id, email from auth.users where id = ${lit(admin[1])}`);
      return u ? reply(res, 200, userJson(u), cors) : reply(res, 404, { msg: "User not found" }, cors);
    }
    if (admin && req.method === "DELETE") {
      sql(`delete from auth.users where id = ${lit(admin[1])}`);
      return reply(res, 200, {}, cors);
    }
    return reply(res, 404, { msg: "not found" }, cors);
  };

  const proxy = (req, res, port, path) => {
    const headers = { ...req.headers, host: `127.0.0.1:${port}` };
    if (port === restPort && !headers.authorization) headers.authorization = `Bearer ${ANON_KEY}`;
    const up = httpRequest({ host: "127.0.0.1", port, path, method: req.method, headers }, (r) => {
      res.writeHead(r.statusCode, { ...r.headers, ...(port === restPort ? cors : {}) });
      r.pipe(res);
    });
    up.on("error", (e) => reply(res, 502, { message: String(e) }, cors));
    req.pipe(up);
  };

  const gateway = createServer((req, res) => {
    const path = req.url;
    if (req.method === "OPTIONS" && !path.startsWith("/functions/")) return reply(res, 204, undefined, cors);
    if (path.startsWith("/rest/v1/")) return proxy(req, res, restPort, path.slice("/rest/v1".length));
    if (path.startsWith("/functions/v1/")) return proxy(req, res, functionsPort, path.slice("/functions/v1".length));
    if (path.startsWith("/auth/v1/")) return auth(req, res, path.slice("/auth/v1".length)).catch((e) => reply(res, 500, { msg: String(e) }, cors));
    if (staticDir) return staticDir(req, res);
    reply(res, 404, { message: "not found" }, cors);
  });
  gateway.on("upgrade", (_req, socket) => socket.destroy()); // no realtime here
  gateway.keepAliveTimeout = 600_000;
  await listen(gateway, gatewayPort);

  const stop = () => {
    for (const c of children) c.kill("SIGKILL");
    gateway.closeAllConnections?.();
    gateway.close();
    mailServer.closeAllConnections?.();
    mailServer.close();
  };
  try {
    await waitFor(async () => (await fetch(`http://127.0.0.1:${restPort}/custom_forms?limit=1`)).status === 200, "PostgREST");
    await waitFor(async () => (await fetch(`http://127.0.0.1:${functionsPort}/none`)).status === 404, "The edge functions");
  } catch (e) {
    stop();
    throw new Error(`${e.message}\n${log.join("")}`);
  }

  /** Call an edge function like supabase-js does. */
  const call = async (name, body, { token, headers = {}, method = "POST", query = "", raw } = {}) => {
    const res = await fetch(`${url}/functions/v1/${name}${query}`, {
      method,
      redirect: "manual",
      headers: { "content-type": "application/json", authorization: `Bearer ${token ?? ANON_KEY}`, ...headers },
      body: method === "GET" ? undefined : raw ?? JSON.stringify(body),
    });
    const text = await res.text();
    let data;
    try { data = JSON.parse(text); } catch { data = text; }
    return { status: res.status, data, headers: res.headers };
  };
  const rest = async (path, { token, ...init } = {}) => {
    const res = await fetch(`${url}/rest/v1/${path}`, {
      ...init,
      headers: { "content-type": "application/json", authorization: `Bearer ${token ?? ANON_KEY}`, ...(init.headers ?? {}) },
    });
    const text = await res.text();
    return { status: res.status, data: text ? JSON.parse(text) : null };
  };
  return { url, sql, rows, mail, call, rest, stop, log, db, tokenFor: (id, email) => signJwt({ sub: id, role: "authenticated", email }) };
}
