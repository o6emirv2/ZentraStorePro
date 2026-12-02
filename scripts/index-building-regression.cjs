"use strict";
// While a composite index is still being built (a new database, or a release that adds an
// index), Firestore rejects the query with FAILED_PRECONDITION. The API answers that as a
// temporary 503 STORE_INDEX_REQUIRED with a retry hint, not as a bare provider error ("9").
// Other FAILED_PRECONDITION errors are not relabelled.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { applicationFixture } = require("./helpers/application-fixture.cjs");

let app;
before(async () => {
  app = await applicationFixture();
});
after(async () => app?.close());

// A collection whose every query fails with the given provider error.
function failingCollection(message) {
  const error = Object.assign(new Error(message), { code: 9 });
  const query = new Proxy(function () {}, {
    get: (_target, property) => {
      if (property === "then") return undefined;
      if (property === "get") return async () => { throw error; };
      return () => query;
    },
  });
  return query;
}
async function withFailingNotifications(message, run) {
  const original = app.db.collection;
  app.db.collection = function (name, ...rest) {
    return name === "storeNotifications" ? failingCollection(message) : original.call(this, name, ...rest);
  };
  try {
    return await run();
  } finally {
    app.db.collection = original;
  }
}

test("a query waiting for its index answers 503 STORE_INDEX_REQUIRED with Retry-After", async () => {
  const response = await withFailingNotifications(
    "9 FAILED_PRECONDITION: The query requires an index. That index is currently building and cannot be used yet.",
    () => app.request("/api/store/notifications/summary", { uid: "member" }),
  );
  assert.equal(response.status, 503, JSON.stringify(response.body));
  assert.equal(response.body.error, "STORE_INDEX_REQUIRED");
  assert.equal(response.headers.get("retry-after"), "60");
  assert.ok(!JSON.stringify(response.body).includes("console.firebase"), "no provider text leaks");
});

test("other failed preconditions keep their own status", async () => {
  const response = await withFailingNotifications(
    "9 FAILED_PRECONDITION: The referenced transaction has expired or is no longer valid.",
    () => app.request("/api/store/notifications/summary", { uid: "member" }),
  );
  assert.notEqual(response.body?.error, "STORE_INDEX_REQUIRED");
  assert.equal(response.headers.get("retry-after"), null);
});

test("the same route works once the index is ready", async () => {
  const response = await app.request("/api/store/notifications/summary", { uid: "member" });
  assert.equal(response.status, 200, JSON.stringify(response.body));
});
