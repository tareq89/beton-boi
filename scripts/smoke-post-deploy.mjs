#!/usr/bin/env node
/**
 * [75.33] Post-deploy smoke check. Reads only; the one write is the login
 * itself (one refresh-token row + one audit row per account per run), so use
 * dedicated smoke accounts in production. See docs/architecture/12-operations.md §7.
 *
 * ENV_NAME=staging also runs the owner sign-in (SMOKE_COCKPIT_EMAIL/PASSWORD/TOTP_SECRET, D17).
 * Optional SMOKE_COCKPIT_DOMAIN + SMOKE_APP_DOMAIN (bare hosts): the cockpit fence checks.
 * Optional SMOKE_IMPERSONATION=1 (needs both domains): the Login as fence checks.
 * Optional SMOKE_MODULE_OFF_PATH (a route of a module that is off for the smoke school): the admin
 * smoke token must get 403 with a message (Epic 77, D10). Unset = skipped.
 * Optional SMOKE_FENCE_ORIGIN (e.g. http://nginx:80): send the fence requests to that origin with
 * the intended Host header, so a host behind Cloudflare Access is probed at nginx itself.
 *
 *   SMOKE_ADMIN_EMAIL=… SMOKE_ADMIN_PASSWORD=… (teacher likewise) \
 *     node scripts/smoke-post-deploy.mjs --base-url https://staging.example.com
 *
 * Credentials come from env only (arguments end up in shell history).
 * Exit 0 = all passed, 1 = a check failed (stops at the first), 2 = bad usage.
 * Output never contains a token, password, email, subject or response body.
 * Optional SMOKE_INBOX_API_URL (test-inbox stacks): asks for a password reset for the admin
 * and waits until Mailpit shows the message (Epic 87, D25).
 * Optional SMOKE_EICAR=1 (staging only, never prod): uploads the EICAR test string as a staff
 * document and expects 422 FILE_HARMFUL, so the real clamd is proven (Epic 60 D25, #4004).
 */
import { createHash, createHmac, randomUUID } from 'node:crypto';
import http from 'node:http';
import { fileURLToPath } from 'node:url';

/**
 * fetch, except a request with a custom Host header goes over node:http. Node's fetch (undici)
 * drops that header, so nginx saw `Host: nginx`, matched no server and closed the socket (444).
 * Errors carry `cause.code` like fetch's, which the fence checks read.
 */
export function hostFetch(url, init = {}) {
  const headers = init.headers ?? {};
  if (!Object.keys(headers).some((k) => k.toLowerCase() === 'host')) return fetch(url, init);
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method: init.method ?? 'GET', headers, signal: init.signal }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('error', (e) => reject(Object.assign(new Error('fetch failed'), { cause: e })));
      res.on('end', () => {
        const text = () => Buffer.concat(chunks).toString('utf8');
        resolve({
          status: res.statusCode,
          text: async () => text(),
          json: async () => JSON.parse(text()),
          body: { cancel() {} },
        });
      });
    });
    req.on('error', (e) =>
      reject(e.name === 'AbortError' ? Object.assign(new Error('timeout'), { name: 'TimeoutError' }) : Object.assign(new Error('fetch failed'), { cause: e })),
    );
    if (init.body) req.write(init.body);
    req.end();
  });
}

const ACCOUNTS = [
  ['admin', 'ADMIN'],
  ['teacher', 'TEACHER'],
];

/** Pure. Returns the names of required env vars that are unset/empty. */
export function missingEnv(env) {
  const names = ACCOUNTS.flatMap(([k]) => [
    `SMOKE_${k.toUpperCase()}_EMAIL`,
    `SMOKE_${k.toUpperCase()}_PASSWORD`,
  ]);
  return names.filter((n) => !env[n]);
}

/** The standard antivirus test string (harmless; every scanner flags it). Split so this file is not flagged. */
export const EICAR = [
  'X5O!P%@AP[4\\PZX54(P^)7CC)7}$',
  'EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*',
].join('');

/** Pure. The `sub` claim of a JWT (no verification: the server issued it a moment ago). */
export const jwtSub = (token) => JSON.parse(Buffer.from(token.split('.')[1], 'base64url')).sub;

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

/** Pure. RFC 6238 code: 6 digits, 30 s step, SHA-1 (the server's totp.util.ts options). */
export function totpCode(secretBase32, nowMs = Date.now()) {
  let bits = '';
  for (const ch of secretBase32.replace(/=+$/, '').toUpperCase())
    bits += B32.indexOf(ch).toString(2).padStart(5, '0');
  const key = Buffer.from(bits.match(/.{8}/g).map((b) => parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(nowMs / 30_000)));
  const h = createHmac('sha1', key).update(counter).digest();
  const o = h[h.length - 1] & 0xf;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

/** Pure. The remembered-device cookie value; owner-seeding.service.ts `smokeDeviceCookie` matches. */
export const smokeDeviceCookie = (secret) =>
  createHash('sha256').update(`smoke-cockpit-device:${secret}`, 'utf8').digest('hex');

/** Pure. `--base-url X` else SMOKE_BASE_URL, trailing slashes stripped. */
export function resolveBaseUrl(argv, env) {
  const i = argv.indexOf('--base-url');
  const next = argv[i + 1];
  // A flag right after --base-url means the value is missing.
  const raw = (i >= 0 ? (next?.startsWith('--') ? '' : next) : env.SMOKE_BASE_URL) ?? '';
  return raw.replace(/\/+$/, '');
}

/** Pure. 0 all passed, 1 a check failed, 2 bad usage. */
export function exitCode(result) {
  return result.usageError ? 2 : result.failed ? 1 : 0;
}

/** Pure. Mailpit search URL for messages sent to `email`. */
export function inboxSearchUrl(base, email) {
  return `${base.replace(/\/+$/, '')}/api/v1/search?query=${encodeURIComponent(`to:${email}`)}`;
}

/** Pure. Mailpit search for messages the sink tagged SMS (its X-Tags header). */
export function inboxSmsSearchUrl(base) {
  return `${base.replace(/\/+$/, '')}/api/v1/search?query=${encodeURIComponent('tag:SMS')}`;
}

/** Pure. True when a Mailpit search body holds a message created at/after `sinceMs`. */
// `messages_count` is the match count (`total` is every message in the box), and the age
// check stops an old run's message from passing this one.
export function hasFreshMessage(body, sinceMs) {
  return (
    (body?.messages_count ?? 0) >= 1 &&
    (body.messages ?? []).some((m) => Date.parse(m.Created) >= sinceMs)
  );
}

/** Runs `fn` until it returns truthy, every `intervalMs`, up to `timeoutMs`. Returns true/false. */
export async function pollUntil(
  fn,
  {
    intervalMs = 2000,
    timeoutMs = 30_000,
    sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
    now = Date.now,
  } = {},
) {
  const deadline = now() + timeoutMs;
  for (;;) {
    if (await fn()) return true;
    if (now() + intervalMs > deadline) return false;
    await sleep(intervalMs);
  }
}

export async function runSmoke({ baseUrl, env, fetch, log = () => {} }) {
  const result = { passed: 0, failed: 0, lines: [], usageError: null };
  const out = (line) => {
    result.lines.push(line);
    log(line);
  };
  const missing = missingEnv(env);
  if (!baseUrl) missing.unshift('--base-url (or SMOKE_BASE_URL)');
  if (missing.length) {
    result.usageError = `usage: smoke-post-deploy --base-url <url>; missing: ${missing.join(', ')}`;
    out(result.usageError);
    return result;
  }

  /** One check. Returns the parsed JSON body on success, or null after logging FAIL. */
  const check = async (
    method,
    path,
    label,
    { headers = {}, body, rawBody, expect = 200, ok = () => true, text = false } = {},
  ) => {
    const started = Date.now();
    let status = '';
    let json = null;
    let good = false;
    try {
      const res = await fetch(`${baseUrl}${path}`, {
        method,
        headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
        body: rawBody ?? (body ? JSON.stringify(body) : undefined),
        signal: AbortSignal.timeout(10_000),
      });
      status = String(res.status);
      if (res.status === expect) {
        json = await (text ? res.text() : res.json()).catch(() => undefined);
        good = json !== undefined && ok(json);
      }
    } catch (e) {
      status = e?.name === 'TimeoutError' ? 'timeout' : 'network error';
    }
    const ms = Date.now() - started;
    const tag = label ? ` (${label})` : '';
    out(`${good ? 'PASS' : 'FAIL'}  ${method.padEnd(4)} ${path}${tag}  ${status}  ${ms}ms`);
    if (good) result.passed++;
    else result.failed++;
    return good ? json : null;
  };

  const done = () => {
    out(`smoke: ${result.passed}/${result.passed + result.failed} passed`);
    return result;
  };

  if ((await check('GET', '/api/health', '')) === null) return done();

  // [60.1761] Edge nginx serves the disclosure contact (RFC 9116) on every host. The app container
  // does not (it answers the SPA page), so ask nginx: SMOKE_FENCE_ORIGIN with the app Host header.
  const edgeOrigin = env.SMOKE_FENCE_ORIGIN?.replace(/\/+$/, '');
  if (!edgeOrigin || !env.SMOKE_APP_DOMAIN) {
    out('security.txt: skipped: SMOKE_FENCE_ORIGIN or SMOKE_APP_DOMAIN not set (the app does not serve it)');
  } else {
    let status = 'network error';
    let good = false;
    try {
      const res = await fetch(`${edgeOrigin}/.well-known/security.txt`, {
        method: 'GET',
        headers: { Host: env.SMOKE_APP_DOMAIN },
        redirect: 'manual',
        signal: AbortSignal.timeout(10_000),
      });
      status = String(res.status);
      good = res.status === 200 && (await res.text()).startsWith('Contact:');
    } catch (e) {
      status = e?.name === 'TimeoutError' ? 'timeout' : 'network error';
    }
    out(`${good ? 'PASS' : 'FAIL'}  GET  /.well-known/security.txt  ${status}`);
    if (good) result.passed++;
    else {
      result.failed++;
      return done();
    }
  }

  const sessions = {};
  for (const [key, role] of ACCOUNTS) {
    const up = `SMOKE_${key.toUpperCase()}`;
    const body = await check('POST', '/api/v1/auth/login', key, {
      body: { email: env[`${up}_EMAIL`], password: env[`${up}_PASSWORD`] },
      ok: (b) => typeof b.access_token === 'string' && b.memberships?.some((m) => m.role === role),
    });
    if (!body) return done();
    const m = body.memberships.find((x) => x.role === role);
    sessions[key] = {
      Authorization: `Bearer ${body.access_token}`,
      'X-Tenant-ID': m.tenantId,
      'X-Role': role,
    };
  }

  // [Epic 77, D10] moduleRefusal: an off module's route answers 403 with a fixed sentence.
  // Sentence pinned: MODULE_OFF_MESSAGE in server/src/common/filters/known-errors.ts.
  if (!env.SMOKE_MODULE_OFF_PATH) {
    out('moduleRefusal: skipped: SMOKE_MODULE_OFF_PATH not set');
  } else {
    await check('GET', env.SMOKE_MODULE_OFF_PATH, 'moduleRefusal', {
      headers: sessions.admin,
      expect: 403,
      ok: (b) => b.message === 'This part is not turned on for your institution',
    });
  }

  const reads = [
    ['/api/v1/students?limit=1', 'teacher'],
    ['/api/v1/fees/dues?limit=1', 'admin'],
  ];
  for (const [path, who] of reads) {
    // The module under test is off on purpose: its baseline read would 403 by design.
    if (env.SMOKE_MODULE_OFF_PATH && path.startsWith(env.SMOKE_MODULE_OFF_PATH)) continue;
    if ((await check('GET', path, who, { headers: sessions[who] })) === null) return done();
  }

  // [2650] Always-on rejection rows: the body parser answers before any login is counted.
  const login = '/api/v1/auth/login';
  await check('POST', login, '#2634 413', {
    rawBody: JSON.stringify({ email: 'x@x.test', password: 'x'.repeat(1_200_000) }),
    headers: { 'Content-Type': 'application/json' },
    expect: 413,
  });
  await check('POST', login, '#2634 415', {
    rawBody: '{}',
    headers: { 'Content-Type': 'application/json; charset=bogus' },
    expect: 415,
  });

  // Optional write-rejection rows: each is refused before any write happens.
  // Hard guard: every line carries a 0.01 one-off discount and no approval token is sent.
  // A discount needs a `fees.discount` step-up token, which checkout burns as its last
  // check before writing, so even if the bill became payable again (payment reversed,
  // bill regenerated) the request ends in a 403 and never records a payment.
  const checkout = (label, studentFeeId, amount, expect, ok) =>
    check('POST', '/api/v1/payments/checkout', label, {
      headers: sessions.admin,
      body: {
        idempotency_key: randomUUID(),
        payment_method: 'CASH',
        lines: [{ student_fee_id: studentFeeId, amount, one_off_discount: 0.01 }],
      },
      expect,
      ok,
    });
  if (env.SMOKE_PAID_STUDENT_FEE_ID) {
    await checkout(
      '#2592',
      env.SMOKE_PAID_STUDENT_FEE_ID,
      1,
      409,
      (b) => b.details?.code === 'CHECKOUT_FEE_SETTLED',
    );
  }
  if (env.SMOKE_OPEN_STUDENT_FEE_ID) {
    await checkout('#2636', env.SMOKE_OPEN_STUDENT_FEE_ID, 99999999.99, 400, (b) =>
      String(b.message).includes('outstanding balance'),
    );
  }
  if (env.SMOKE_PARENT_EMAIL && env.SMOKE_PARENT_PASSWORD) {
    const p = await check('POST', login, 'parent', {
      body: { email: env.SMOKE_PARENT_EMAIL, password: env.SMOKE_PARENT_PASSWORD },
      // A PARENT membership is required: memberships[0] could be a staff role.
      ok: (b) =>
        typeof b.access_token === 'string' && b.memberships?.some((m) => m.role === 'PARENT'),
    });
    if (p) {
      const m = p.memberships.find((x) => x.role === 'PARENT');
      await check('POST', '/api/v1/auth/step-up/otp/request', '#2639', {
        headers: {
          Authorization: `Bearer ${p.access_token}`,
          'X-Tenant-ID': m.tenantId,
          'X-Role': 'PARENT',
        },
        body: { identifier: 'smoke@invalid.test', scope: 'payments.reverse' },
        expect: 403,
      });
    }
  }

  if (env.SMOKE_HEALTH_TOKEN) {
    await check('GET', '/api/health/ready', '', {
      headers: { 'X-Health-Token': env.SMOKE_HEALTH_TOKEN },
      ok: (b) => b.status === 'ok' || b.status === 'degraded',
    });
  }

  // Shared by the cockpit and impersonation fence groups. Prints name + status only (Rule 13).
  const fenceKit = (group) => {
    // With SMOKE_FENCE_ORIGIN the request goes to that origin and the name travels in the Host
    // header; without it the public https host is probed, as before.
    const origin = env.SMOKE_FENCE_ORIGIN?.replace(/\/+$/, '');
    // `refused` = 404 or a closed socket (nginx 444); 200, 401, 403 mean the host knows the route.
    // Any other fetch error (DNS, refused connect, TLS, timeout) is a FAIL, not a refusal.
    const CLOSED = ['UND_ERR_SOCKET', 'ECONNRESET', 'UND_ERR_CLOSED'];
    const fence = async (name, method, host, path, passes, body) => {
      let status = 'network error';
      let good = false;
      try {
        const res = await fetch(origin ? `${origin}${path}` : `https://${host}${path}`, {
          method,
          headers: {
            ...(origin ? { Host: host } : {}),
            ...(body ? { 'Content-Type': 'application/json' } : {}),
          },
          body,
          redirect: 'manual',
          signal: AbortSignal.timeout(10_000),
        });
        res.body?.cancel();
        status = String(res.status);
        good = passes(res.status);
      } catch (e) {
        if (e?.name === 'TimeoutError') status = 'timeout';
        else if (CLOSED.includes(e?.cause?.code)) {
          status = 'closed';
          good = passes(null);
        }
      }
      out(`${good ? 'PASS' : 'FAIL'}  ${group}: ${name}  ${status}`);
      if (good) result.passed++;
      else result.failed++;
    };
    return {
      cockpit: env.SMOKE_COCKPIT_DOMAIN,
      app: env.SMOKE_APP_DOMAIN,
      fence,
      refused: (s) => s === null || s === 404,
    };
  };

  // [Epic 98, D17] Cockpit fence: platform routes answer on the cockpit host only.
  // Output carries the check name and status only, never a body or token (Rule 13).
  if (!env.SMOKE_COCKPIT_DOMAIN) {
    out('cockpit fence: skipped: SMOKE_COCKPIT_DOMAIN not set');
  } else if (!env.SMOKE_APP_DOMAIN) {
    // No fallback to baseUrl: the app host must be named, or the fence proves nothing.
    out('FAIL  cockpit fence: SMOKE_APP_DOMAIN not set');
    result.failed++;
  } else {
    const { cockpit, app, fence, refused } = fenceKit('cockpit fence');
    await fence(
      'alerts on cockpit host',
      'GET',
      cockpit,
      '/api/v1/platform/alerts',
      (s) => s === 401,
    );
    await fence('alerts on app host', 'GET', app, '/api/v1/platform/alerts', refused);
    await fence('cockpit login on app host', 'POST', app, '/api/v1/auth/cockpit/login', refused);
    await fence('cockpit shell', 'GET', cockpit, '/', (s) => s === 200);
  }

  // [Epic 99, D19/D32] Login as fence: a bogus code never mints a token; the start route is closed.
  if (env.SMOKE_IMPERSONATION !== '1') {
    out('impersonation fence: skipped: SMOKE_IMPERSONATION not set');
  } else if (!env.SMOKE_COCKPIT_DOMAIN || !env.SMOKE_APP_DOMAIN) {
    out('FAIL  impersonation fence: SMOKE_COCKPIT_DOMAIN and SMOKE_APP_DOMAIN must be set');
    result.failed++;
  } else {
    const { cockpit, app, fence, refused } = fenceKit('impersonation fence');
    const start = '/api/v1/platform/impersonation';
    await fence(
      'bogus code on app host',
      'POST',
      app,
      '/api/v1/auth/impersonation/exchange',
      (s) => s === 401,
      JSON.stringify({ code: 'A'.repeat(43) }),
    );
    await fence('start without token on cockpit host', 'POST', cockpit, start, (s) => s === 401);
    await fence('start on app host', 'POST', app, start, refused);
  }

  // [100.0.05, D29, D34] Money fences: public money doors are closed or generic. Opt-in so the
  // existing smoke is unchanged. Output is label + status + PASS/FAIL only, never a body or token (Rule 13).
  if (env.SMOKE_MONEY !== '1') {
    out('money: skipped (no SMOKE_MONEY)');
  } else {
    const strict = env.SMOKE_MONEY_STRICT === '1';
    const bogus = 'smoke-bogus-0';
    // `lateRoute`: a route that ships in a later wave: a 404 passes unless SMOKE_MONEY_STRICT=1.
    // [Epic 100 #3875] Preview and the SMS package orders are live, so none is marked late now.
    const money = async (label, method, path, passes, lateRoute = false) => {
      let status = 'network error';
      let good = false;
      let note = '';
      try {
        const res = await fetch(`${baseUrl}${path}`, {
          method,
          headers: method === 'POST' ? { 'Content-Type': 'application/json' } : {},
          body: method === 'POST' ? '{}' : undefined,
          redirect: 'manual',
          signal: AbortSignal.timeout(10_000),
        });
        res.body?.cancel?.();
        status = String(res.status);
        if (lateRoute && res.status === 404 && !strict) {
          good = true;
          note = '  skipped: route not deployed yet';
        } else {
          good = passes(res);
        }
      } catch (e) {
        if (e?.name === 'TimeoutError') status = 'timeout';
      }
      out(`${good ? 'PASS' : 'FAIL'}  money: ${label}  ${status}${note}`);
      if (good) result.passed++;
      else result.failed++;
    };
    const loc = (r) => r.headers?.get?.('location') ?? '';
    await money(
      'bkash callback generic redirect',
      'GET',
      `/api/v1/billing/bkash/callback?paymentID=${bogus}&status=success`,
      (r) => r.status === 302 && loc(r).includes('payment=error') && !loc(r).includes(bogus),
    );
    await money(
      'online payment callback without params is 4xx',
      'GET',
      '/api/v1/online-payments/callback',
      (r) => r.status >= 400 && r.status < 500,
      true,
    );
    await money(
      'online payment callback unknown paymentID is a generic redirect',
      'GET',
      `/api/v1/online-payments/callback?paymentID=${bogus}&status=success`,
      (r) => r.status === 302 && !loc(r).includes(bogus),
      true,
    );
    await money('orders need a token', 'POST', '/api/v1/billing/orders', (r) => r.status === 401);
    await money(
      'sms bundle orders need a token',
      'POST',
      '/api/v1/sms-bundles/orders',
      (r) => r.status === 401,
    );
    await money(
      'order preview needs a token',
      'POST',
      '/api/v1/billing/orders/preview',
      (r) => r.status === 401,
    );
  }

  // [98.5.01, D17] Staging only: the full owner sign-in (password, authenticator, a read, sign out).
  // Production never runs it. The remembered smoke device skips the SMS/email step; the seed
  // (OwnerSeedingService) set up the owner, password, secret and device.
  if (env.ENV_NAME === 'staging') {
    const need = [
      'SMOKE_COCKPIT_EMAIL',
      'SMOKE_COCKPIT_PASSWORD',
      'SMOKE_COCKPIT_TOTP_SECRET',
    ].filter((n) => !env[n]);
    if (need.length) {
      out(`FAIL  cockpit sign-in: missing ${need.join(', ')}`);
      result.failed++;
      return done();
    }
    const api = '/api/v1/auth/cockpit';
    const step1 = await check('POST', `${api}/login`, 'cockpit', {
      body: { email: env.SMOKE_COCKPIT_EMAIL, password: env.SMOKE_COCKPIT_PASSWORD },
      ok: (b) => b.step === 'mfa' && typeof b.mfaToken === 'string',
    });
    if (!step1) return done();
    // `check` returns only the body, and the refresh cookie rides on the response: call mfa by hand.
    let cookie = '';
    let access = '';
    let status = 'network error';
    try {
      const res = await fetch(`${baseUrl}${api}/mfa`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: `__Host-cockpit_device=${smokeDeviceCookie(env.SMOKE_COCKPIT_TOTP_SECRET)}`,
        },
        body: JSON.stringify({
          mfaToken: step1.mfaToken,
          code: totpCode(env.SMOKE_COCKPIT_TOTP_SECRET),
        }),
        signal: AbortSignal.timeout(10_000),
      });
      status = String(res.status);
      const b = res.status === 200 ? await res.json().catch(() => ({})) : {};
      if (b.step === 'done' && typeof b.access_token === 'string') access = b.access_token;
      cookie = (res.headers?.getSetCookie?.() ?? [])
        .map((c) => c.split(';')[0])
        .find((c) => c.startsWith('__Host-cockpit_refresh='));
    } catch (e) {
      status = e?.name === 'TimeoutError' ? 'timeout' : 'network error';
    }
    const signedIn = Boolean(access && cookie);
    out(`${signedIn ? 'PASS' : 'FAIL'}  POST ${api}/mfa (cockpit)  ${status}`);
    if (signedIn) result.passed++;
    else result.failed++;
    if (!signedIn) return done();
    await check('GET', '/api/v1/platform/owners', 'cockpit', {
      headers: { Authorization: `Bearer ${access}` },
    });
    // 204 has no body, so `check` (which needs JSON) cannot judge it.
    let outStatus = 'network error';
    try {
      const res = await fetch(`${baseUrl}${api}/logout`, {
        method: 'POST',
        headers: { Cookie: cookie },
        signal: AbortSignal.timeout(10_000),
      });
      outStatus = String(res.status);
    } catch {
      // stays "network error"
    }
    out(`${outStatus === '204' ? 'PASS' : 'FAIL'}  POST ${api}/logout (cockpit)  ${outStatus}`);
    if (outStatus === '204') result.passed++;
    else result.failed++;
  }

  // [Epic 60 D25] Real virus scan: only where SMOKE_EICAR=1 (staging; no test file ever goes to prod).
  // The PDF header lets the file pass the signature check first, so only the scanner can refuse it.
  if (env.SMOKE_EICAR !== '1') {
    out('eicar: skipped (no SMOKE_EICAR)');
  } else {
    const form = new FormData();
    form.append(
      'file',
      new Blob([`%PDF-1.4\n${EICAR}\n`], { type: 'application/pdf' }),
      'smoke-eicar.pdf',
    );
    const staffUserId = jwtSub(sessions.admin.Authorization.slice('Bearer '.length));
    await check('POST', `/api/v1/staff-documents/${staffUserId}/OTHER`, 'eicar', {
      headers: sessions.admin,
      rawBody: form,
      expect: 422,
      ok: (b) => b?.details?.code === 'FILE_HARMFUL',
    });
  }

  // [Epic 87] Test-inbox stacks only: a password reset for the admin must reach Mailpit.
  if (!env.SMOKE_INBOX_API_URL) {
    out('inbox: skipped (no SMOKE_INBOX_API_URL)');
  } else {
    const started = Date.now();
    let found = false;
    let refused = false;
    let limited = false;
    try {
      const res = await fetch(`${baseUrl}/api/v1/auth/forgot-password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: env.SMOKE_ADMIN_EMAIL }),
        signal: AbortSignal.timeout(10_000),
      });
      if (res.status === 202) {
        // An admin with an unverified email and a verified phone gets the reset as an SMS code
        // (recovery.service.ts), so a fresh SMS-tagged message also proves the inbox works.
        const urls = [
          inboxSearchUrl(env.SMOKE_INBOX_API_URL, env.SMOKE_ADMIN_EMAIL),
          inboxSmsSearchUrl(env.SMOKE_INBOX_API_URL),
        ];
        const fresh = async (url) => {
          try {
            const r = await fetch(url, { method: 'GET', signal: AbortSignal.timeout(5000) });
            return r.status === 200 && hasFreshMessage(await r.json(), started - 5000);
          } catch {
            return false;
          }
        };
        found = await pollUntil(async () => (await fresh(urls[0])) || (await fresh(urls[1])));
      } else if (res.status === 429) {
        // forgot-password is STRICT_RATE_LIMIT: a quick re-run of the deploy is not an inbox fault.
        limited = true;
      } else {
        refused = true;
      }
    } catch {
      // falls through to FAIL
    }
    if (limited) {
      out('inbox: skipped (reset not mailed: rate limited)');
    } else {
      // ponytail: a re-run inside the SMS code's cooldown sends nothing and still FAILs here;
      // it looks the same as a broken inbox from outside.
      out(
        `${found ? 'PASS' : 'FAIL'}  inbox: ${found ? 'ok' : refused ? 'reset request refused' : 'message not found'}  ${Date.now() - started}ms`,
      );
      if (found) result.passed++;
      else result.failed++;
    }
  }
  return done();
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const baseUrl = resolveBaseUrl(process.argv.slice(2), process.env);
  const r = await runSmoke({
    baseUrl,
    env: process.env,
    fetch: hostFetch,
    log: console.log,
  });
  process.exit(exitCode(r));
}
