"use strict";
// Browser error reports reach the service log at a level that says whether they can be
// acted on: our own file is an error, an external host or an unattributed report is a
// warning. Unknown hosts and free text are refused.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { applicationFixture } = require("./helpers/application-fixture.cjs");

let app;
before(async () => {
  app = await applicationFixture();
});
after(async () => app?.close());

async function reported(body) {
  const lines = { out: [], err: [] };
  const out = process.stdout.write, err = process.stderr.write;
  const keep = (target, original) =>
    function (chunk, ...rest) {
      const text = String(chunk);
      if (text.includes('"event":"browser.error"')) {
        target.push(JSON.parse(text));
        return true;
      }
      return original.call(this, chunk, ...rest);
    };
  process.stdout.write = keep(lines.out, out);
  process.stderr.write = keep(lines.err, err);
  let response;
  try {
    response = await app.request("/api/client-errors", { method: "POST", body });
  } finally {
    process.stdout.write = out;
    process.stderr.write = err;
  }
  return { status: response.status, ...lines };
}

const asset = (source) => ({ code: "BROWSER_ASSET_FAILED", source, line: 0, column: 0 });

test("a missing file of the site is logged as an error with its path", async () => {
  const result = await reported(asset("/public/assets/products/qa-missing-asset.png"));
  assert.equal(result.status, 202);
  assert.equal(result.err.length, 1);
  assert.equal(result.err[0].level, "error");
  assert.equal(result.err[0].source, "/public/assets/products/qa-missing-asset.png");
});

test("an external host is logged as a warning by host name only", async () => {
  for (const host of ["//encrypted-tbn0.gstatic.com", "//www.gstatic.com", "//firebasestorage.googleapis.com"]) {
    const result = await reported(asset(host));
    assert.equal(result.status, 202, host);
    assert.equal(result.err.length, 0, host);
    assert.equal(result.out.length, 1, host);
    assert.equal(result.out[0].level, "warn");
    assert.equal(result.out[0].source, host);
  }
});

test("an unattributed browser error is a warning, not an error", async () => {
  for (const code of ["BROWSER_RUNTIME_ERROR", "BROWSER_PROMISE_REJECTION", "BROWSER_ASSET_FAILED"]) {
    const result = await reported({ code, source: "", line: 0, column: 0 });
    assert.equal(result.status, 202, code);
    assert.equal(result.err.length, 0, code);
    assert.equal(result.out[0].level, "warn", code);
  }
});

test("unknown hosts, full URLs and query strings are refused", async () => {
  for (const source of [
    "//evil.example",
    "//encrypted-tbn0.gstatic.com/images?q=private",
    "https://encrypted-tbn0.gstatic.com",
    "/public/assets/products/a.png?token=private",
  ]) {
    const result = await reported(asset(source));
    assert.equal(result.status, 400, source);
    assert.equal(result.out.length + result.err.length, 0, source);
  }
});
