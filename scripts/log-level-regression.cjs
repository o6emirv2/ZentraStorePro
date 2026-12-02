"use strict";
// Every warning in the hosting log should be worth a look. A signed-out visitor reaching a
// page that needs an account, and a client that closes the connection itself, are
// expected and logged at "info"; an invalid token or a rejected request stays a warning;
// server faults are errors.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const { applicationFixture } = require("./helpers/application-fixture.cjs");
const { requestErrorObserver } = require("../server/core/errorLogger");

let app;
before(async () => {
  app = await applicationFixture();
});
after(async () => app?.close());

// Collects the structured request log lines written while run() executes.
async function logged(run) {
  const rows = [];
  const out = process.stdout.write, err = process.stderr.write;
  const keep = (stream, original) =>
    function (chunk, ...rest) {
      const text = String(chunk);
      if (/"event":"http\.(error|aborted)"/.test(text)) {
        rows.push({ stream, ...JSON.parse(text) });
        return true;
      }
      return original.call(this, chunk, ...rest);
    };
  process.stdout.write = keep("stdout", out);
  process.stderr.write = keep("stderr", err);
  try {
    await run();
    await new Promise((resolve) => setTimeout(resolve, 50));
  } finally {
    process.stdout.write = out;
    process.stderr.write = err;
  }
  return rows;
}

test("a signed-out request without any credential is info, not a warning", async () => {
  const rows = await logged(async () => {
    const response = await app.request("/api/store/account");
    assert.equal(response.status, 401);
    assert.equal(response.body.error, "AUTH_REQUIRED");
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].level, "info");
  assert.equal(rows[0].stream, "stdout");
  assert.equal(rows[0].code, "AUTH_REQUIRED");
});

test("a rejected token and a rejected request stay warnings", async () => {
  const rows = await logged(async () => {
    // A token in the right shape whose signature does not verify (tampered or expired).
    const token = app.idToken("member");
    const tampered = token.slice(0, -6) + (token.endsWith("AAAAAA") ? "BBBBBB" : "AAAAAA");
    assert.equal((await app.request("/api/store/account", { token: tampered })).status, 401);
    assert.equal((await app.request("/api/client-errors", { method: "POST", body: { code: "UNKNOWN" } })).status, 400);
  });
  // The server answers both "no credential" and "credential rejected" with AUTH_REQUIRED;
  // only the latter is a warning.
  assert.deepEqual(rows.map((row) => [row.code, row.level]), [["AUTH_REQUIRED", "warn"], ["CLIENT_ERROR_REPORT_INVALID", "warn"]]);
});

test("a client that closes the connection itself is info", async () => {
  const server = express()
    .use(requestErrorObserver)
    .get("/slow", (_req, res) => setTimeout(() => { if (!res.destroyed) res.json({ ok: true }); }, 300))
    .listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  try {
    const rows = await logged(async () => {
      const controller = new AbortController();
      setTimeout(() => controller.abort(), 50);
      await fetch(`http://127.0.0.1:${server.address().port}/slow`, { signal: controller.signal }).catch(() => {});
      await new Promise((resolve) => setTimeout(resolve, 100));
    });
    const aborted = rows.filter((row) => row.event === "http.aborted");
    assert.equal(aborted.length, 1);
    assert.equal(aborted[0].level, "info");
    assert.equal(aborted[0].code, "RESPONSE_ABORTED");
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
