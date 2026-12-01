"use strict";
// Sign-in, sessions, accounts and the six-stage admin gate in a production-like
// deployment. Firebase App Check / reCAPTCHA is not part of this system: no header,
// site key, SDK or enforcement mode can block or gate any of these flows.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { applicationFixture } = require("./helpers/application-fixture.cjs");
const { environmentFixture } = require("./helpers/environment-fixture.cjs");

const root = path.resolve(__dirname, "..");
let app;
before(async () => {
  app = await applicationFixture({ nodeEnv: "production" });
});
after(async () => app?.close());

test("runtime configuration, CORS and CSP carry no App Check or reCAPTCHA", async () => {
  const runtime = await app.request("/api/public/runtime-config");
  assert.equal(runtime.status, 200);
  assert.equal(runtime.body.firebaseReady, true);
  assert.equal("appCheck" in runtime.body, false);
  const preflight = await fetch(app.origin + "/api/auth/login", {
    method: "OPTIONS",
    headers: {
      origin: app.origin,
      "access-control-request-method": "POST",
      "access-control-request-headers": "content-type",
      "x-forwarded-proto": "https",
    },
  });
  assert.ok(preflight.status < 400);
  const allowed = String(preflight.headers.get("access-control-allow-headers") || "");
  assert.equal(/appcheck/i.test(allowed), false);
  const page = await fetch(app.origin + "/", { headers: { "x-forwarded-proto": "https" } });
  const csp = String(page.headers.get("content-security-policy") || "");
  assert.ok(csp.includes("default-src 'self'"));
  assert.equal(/recaptcha|firebaseappcheck|www\.google\.com/i.test(csp), false);
  const report = require("../server/config/env").configurationReport();
  assert.deepEqual(report.missing, []);
  assert.equal(report.ready, true);
  assert.equal(
    [...report.warnings].some((code) => /APP_CHECK/.test(code)),
    false,
  );
});

test("customers sign in, open a session and read their account", async () => {
  const login = await app.request("/api/auth/login", {
    method: "POST",
    body: { identifier: "member@zentra.invalid", password: app.password },
  });
  assert.equal(login.status, 200, JSON.stringify(login.body));
  const user = app.exchangeCustomToken(login.body.customToken);
  assert.equal(user.uid, "member");
  const session = await app.request("/api/auth/session", {
    method: "POST",
    body: { idToken: user.idToken, remember: true },
  });
  assert.equal(session.status, 200, JSON.stringify(session.body));
  const account = await app.request("/api/store/account", { token: user.idToken });
  assert.equal(account.status, 200, JSON.stringify(account.body));
  assert.equal(account.body.account.uid, "member");
  const wrong = await app.request("/api/auth/login", {
    method: "POST",
    body: { identifier: "member@zentra.invalid", password: "incorrect-password" },
  });
  assert.equal(wrong.status, 401);
});

test("the six-stage admin gate completes with every security control passing", async () => {
  const session = await app.openAdmin();
  const status = await app.request("/api/auth/admin/gate/status", session);
  assert.equal(status.status, 200);
  assert.equal(status.body.authenticated, true);
  const security = status.body.security;
  assert.equal(security.ready, true);
  assert.equal(security.score, 100);
  assert.deepEqual(security.checks.filter((check) => !check.ok), []);
  assert.equal(security.checks.some((check) => /app-?check/i.test(check.key)), false);
  assert.ok(security.checks.some((check) => check.key === "durable-state" && check.ok));
});

test("leftover App Check variables are ignored and reported by name only", () => {
  const env = environmentFixture({
    NODE_ENV: "production",
    APP_CHECK_MODE: "enforce",
    PUBLIC_FIREBASE_APP_CHECK_SITE_KEY: "6LcLeftoverSiteKeyValue000000000000000000",
  });
  const report = env.configurationReport();
  assert.deepEqual([...report.obsoleteVariables], [
    "APP_CHECK_MODE",
    "PUBLIC_FIREBASE_APP_CHECK_SITE_KEY",
  ]);
  assert.equal(JSON.stringify(report).includes("6LcLeftover"), false);
  assert.equal("appCheck" in env.publicRuntimeConfig(), false);
  assert.equal("appCheckMode" in env.firebase, false);
});

test("no runtime source, page or stylesheet references App Check or reCAPTCHA", () => {
  const offenders = [];
  const pattern = /app-?check|recaptcha|x-firebase-appcheck/i;
  (function walk(directory) {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      if (["node_modules", ".git", "scripts", "dist-pages", "test-results", "deploy"].includes(entry.name))
        continue;
      const file = path.join(directory, entry.name);
      if (entry.isDirectory()) walk(file);
      else if (/\.(?:c?js|mjs|html|css|json|ya?ml|webmanifest)$/.test(entry.name)) {
        const relative = path.relative(root, file).replaceAll(path.sep, "/");
        // Lockfiles list firebase-admin's own transitive type-only packages
        // (@firebase/app-check-interop-types); no runtime code of ours uses them.
        if (/(?:^|\/)package-lock\.json$/.test(relative)) continue;
        const lines = fs.readFileSync(file, "utf8").split("\n");
        lines.forEach((line, index) => {
          if (!pattern.test(line)) return;
          // The only permitted mention: names reported as obsolete Render variables.
          if (relative === "server/config/env.js" && /"(?:APP_CHECK_MODE|PUBLIC_FIREBASE_APP_CHECK_SITE_KEY)"|App Check \(reCAPTCHA\) was removed/.test(line))
            return;
          offenders.push(relative + ":" + (index + 1));
        });
      }
    }
  })(root);
  assert.deepEqual(offenders, []);
});
