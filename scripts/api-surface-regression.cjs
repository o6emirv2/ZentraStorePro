"use strict";
// Every storefront and admin API route is exercised one by one: without credentials,
// by its intended caller, and with an empty or malformed body. No route may answer
// with an unhandled server error; a missing external provider may only answer with a
// named 503 code. The route list is read from the running Express application, so a
// newly added route is covered automatically.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { applicationFixture } = require("./helpers/application-fixture.cjs");

let app, admin, routes;
const SAMPLE = { orderId: "zz-missing-order", productId: "zz-missing-product", uid: "zz-missing-user", id: "zz-missing-id", code: "ZZMISSING", type: "zz-missing", itemId: "zz-missing-item", notificationId: "zz-missing-note", segment: "orders" };

function mountPath(layer) {
  if (!layer.regexp || layer.regexp.fast_slash) return "";
  const match = /^\^\\(\/[^?(]*?)\\\/\?\(\?=\\\/\|\$\)/.exec(layer.regexp.source);
  return match ? match[1].replace(/\\\//g, "/") : "";
}
function collect(stack, prefix = "", out = []) {
  for (const layer of stack) {
    if (layer.route) {
      const paths = Array.isArray(layer.route.path) ? layer.route.path : [layer.route.path];
      for (const path of paths) if (typeof path === "string")
        for (const method of Object.keys(layer.route.methods)) if (method !== "_all") out.push({ method: method.toUpperCase(), path: prefix + path });
    } else if (layer.handle?.stack) collect(layer.handle.stack, prefix + mountPath(layer), out);
  }
  return out;
}
const concrete = (path) => path.replace(/:([A-Za-z]+)/g, (_, name) => SAMPLE[name] || "zz-missing");
async function resetLimits() {
  const security = require("../server/core/security");
  for (const limiter of [security.publicLimiter, security.apiLimiter, security.strictLimiter, security.adminActionLimiter, security.deliveryLimiter])
    await limiter?.resetKey?.("127.0.0.1");
}
function verdict(route, response) {
  const code = String(response.body?.error?.code || response.body?.error || response.body?.code || "");
  if (response.status >= 500 && (response.status !== 503 || !code || code === "SERVER_ERROR"))
    return `${route.method} ${route.path} -> ${response.status} ${code || "(no code)"}`;
  return "";
}
async function call(route, options) {
  await resetLimits();
  return app.request(concrete(route.path), { method: route.method, ...options });
}

before(async () => {
  app = await applicationFixture({ transientStore: "memory", rateLimitStore: "memory" });
  admin = await app.openAdmin();
  routes = collect(app.app._router.stack)
    .filter((route) => route.path.startsWith("/api/"))
    .filter((route, index, all) => all.findIndex((x) => x.method === route.method && x.path === route.path) === index);
});
after(async () => app?.close());

test("the API surface is discovered from the running application", () => {
  assert.ok(routes.length > 120, String(routes.length));
  for (const expected of ["GET /api/store/catalog", "POST /api/store/orders", "GET /api/admin/store/overview", "PATCH /api/admin/store/orders/:orderId"])
    assert.ok(routes.some((route) => `${route.method} ${route.path}` === expected), expected);
});

test("no route answers an unauthenticated request with an unhandled server error", async () => {
  const failures = [];
  for (const route of routes) {
    const response = await call(route, route.method === "GET" ? {} : { body: {} });
    const problem = verdict(route, response);
    if (problem) failures.push(problem);
  }
  assert.deepEqual(failures, []);
});

test("customers reach every storefront read without a server error", async () => {
  const failures = [];
  for (const route of routes.filter((r) => r.method === "GET" && !r.path.startsWith("/api/admin"))) {
    const problem = verdict(route, await call(route, { uid: "member" }));
    if (problem) failures.push(problem);
  }
  assert.deepEqual(failures, []);
});

test("an administrator reaches every admin read without a server error", async () => {
  const failures = [];
  for (const route of routes.filter((r) => r.method === "GET" && r.path.startsWith("/api/admin"))) {
    const problem = verdict(route, await call(route, admin));
    if (problem) failures.push(problem);
  }
  assert.deepEqual(failures, []);
});

test("malformed customer writes are rejected as client errors", async () => {
  const failures = [];
  const skip = new Set(["/api/auth/logout", "/api/auth/session/revoke-all"]);
  for (const route of routes.filter((r) => r.method !== "GET" && !r.path.startsWith("/api/admin") && !skip.has(r.path))) {
    for (const body of [{}, { unexpected: true }, { id: { nested: "object" } }]) {
      const problem = verdict(route, await call(route, { uid: "member", body }));
      if (problem) failures.push(problem + " body=" + JSON.stringify(body));
    }
  }
  assert.deepEqual(failures, []);
});

test("malformed admin writes are rejected as client errors even with a valid action proof", async () => {
  const failures = [];
  for (const route of routes.filter((r) => r.method !== "GET" && r.path.startsWith("/api/admin") && r.path !== "/api/admin/action-proof")) {
    if (/\/(logout|session\/revoke|staff)/.test(route.path)) continue;
    await resetLimits();
    const response = await app.adminWrite(admin, concrete(route.path), route.method, {});
    const problem = verdict(route, response);
    if (problem) failures.push(problem);
  }
  assert.deepEqual(failures, []);
});

test("moderating an account that does not exist answers 404 instead of a server error", async () => {
  for (const path of ["/api/admin/store/users/zz-missing-user"]) {
    const response = await app.adminWrite(admin, path, "PATCH", { status: "suspended", adminNote: "Denetim testi", expectedRevision: 0 });
    assert.equal(response.status, 404, JSON.stringify(response.body));
    assert.equal(response.body.error, "STORE_ACCOUNT_NOT_FOUND");
  }
});
