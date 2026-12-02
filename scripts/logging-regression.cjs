"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const { createRouter } = require("../server/core/asyncRouter");
const { requestErrorObserver } = require("../server/core/errorLogger");

test("index diagnostics log only approved request field names and exclude arbitrary provider content", () => {
  const output = [],
    original = process.stderr.write;
  process.stderr.write = (chunk) => {
    output.push(String(chunk));
    return true;
  };
  try {
    require("../server/core/errorLogger").logError(
      new Error("private-provider-message"),
      {
        event: "firestore.indexes",
        fields: ["pageSize", "private-customer-field", "parent", "pageSize"],
        description: "private-provider-description",
      },
    );
  } finally {
    process.stderr.write = original;
  }
  const row = JSON.parse(output[0]);
  assert.deepEqual(row.fields, ["pageSize", "parent"]);
  assert(!output[0].includes("private-"));
});

test("a generic failure keeps the name and code of its cause without the cause's message", () => {
  const output = [],
    original = process.stderr.write;
  process.stderr.write = (chunk) => {
    output.push(String(chunk));
    return true;
  };
  const { logError } = require("../server/core/errorLogger");
  const failure = (cause) =>
    Object.assign(new Error("AUTH_UNAVAILABLE"), { code: "AUTH_UNAVAILABLE", statusCode: 503, cause });
  try {
    const network = new TypeError("fetch failed for private-user@example.test", {
      cause: Object.assign(new Error("getaddrinfo"), { code: "ENOTFOUND" }),
    });
    logError(failure(network), { event: "http.error" });
    const timeout = new Error("This operation was aborted");
    timeout.name = "AbortError";
    logError(failure(timeout), { event: "http.error" });
    logError(failure(Object.assign(new Error("denied"), { code: 403 })), { event: "http.error" });
    logError(new Error("plain"), { event: "http.error", code: "SERVER_ERROR" });
  } finally {
    process.stderr.write = original;
  }
  const [network, timeout, provider, plain] = output.map((line) => JSON.parse(line));
  assert.equal(network.code, "AUTH_UNAVAILABLE");
  assert.equal(network.causeName, "TypeError");
  assert.equal(network.causeCode, "ENOTFOUND");
  assert.equal(timeout.causeName, "AbortError");
  assert.equal(timeout.causeCode, undefined);
  assert.equal(provider.causeCode, "403");
  assert.equal(provider.causeName, undefined);
  assert.equal(plain.causeName, undefined);
  assert.equal(plain.causeCode, undefined);
  assert(!output.join("").includes("private-user"));
});

test("Express async failures reach the error handler and error-only logs exclude sensitive values", async () => {
  const app = express();
  app.use(requestErrorObserver);
  app.use((req, res, next) => {
    req.requestId = "qa-request";
    next();
  });
  const router = createRouter();
  router.get("/normal", (_req, res) => res.json({ ok: true }));
  router.get("/nested", (_req, res) =>
    res
      .status(409)
      .json({
        ok: false,
        error: { code: "TEST_NESTED", message: "private-delivery-token" },
      }),
  );
  router.get("/failure", async () => {
    const error = new Error("private-password-and-token");
    error.code = "TEST_FAILURE";
    throw error;
  });
  app.use(router);
  app.use((error, req, res, next) => {
    res.locals.requestError = error;
    res.status(500).json({ ok: false, error: error.code });
  });
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const output = [], warnings = [];
  const original = process.stderr.write, originalOut = process.stdout.write;
  process.stderr.write = function (chunk) {
    output.push(String(chunk));
    return true;
  };
  process.stdout.write = function (chunk) {
    if (String(chunk).startsWith('{"timestamp"')) warnings.push(String(chunk));
    else originalOut.call(process.stdout, chunk);
    return true;
  };
  try {
    const origin = `http://127.0.0.1:${server.address().port}`;
    assert.equal((await fetch(origin + "/normal")).status, 200);
    assert.equal(output.length, 0);
    const response = await fetch(origin + "/failure");
    assert.equal(response.status, 500);
    assert.equal((await response.json()).requestId, "qa-request");
    assert.equal(output.length, 1);
    const row = JSON.parse(output[0]);
    assert.equal(row.level, "error");
    assert.equal(row.code, "TEST_FAILURE");
    assert.equal(row.requestId, "qa-request");
    assert.equal(row.route, "/failure");
    assert.ok(row.frames.length > 0);
    assert.equal(output[0].includes("private-password-and-token"), false);
    assert(Number.isSafeInteger(row.durationMs));
    // An expected client outcome is a warning on stdout, never an error line.
    assert.equal((await fetch(origin + "/nested")).status, 409);
    assert.equal(output.length, 1);
    assert.equal(warnings.length, 1);
    const warning = JSON.parse(warnings[0]);
    assert.equal(warning.level, "warn");
    assert.equal(warning.code, "TEST_NESTED");
    assert.equal(warning.status, 409);
    assert.equal(warnings[0].includes("private-delivery-token"), false);
  } finally {
    process.stderr.write = original;
    process.stdout.write = originalOut;
    await new Promise((resolve) => server.close(resolve));
  }
});
