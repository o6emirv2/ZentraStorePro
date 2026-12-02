"use strict";
// Winter mode is a storefront appearance setting: an owner turns it on in
// "Duyuru ve hizmet ayarları" and the public catalog carries it to the home page, which
// then shows snow behind its content. It changes nothing else.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { applicationFixture } = require("./helpers/application-fixture.cjs");

let app, admin;
before(async () => {
  app = await applicationFixture();
  admin = await app.openAdmin();
});
after(async () => app?.close());

const publicStorefront = async () => {
  const response = await app.request("/api/store/catalog");
  assert.equal(response.status, 200);
  return response.body.catalog.storefront;
};

test("winter mode is off by default", async () => {
  assert.equal((await publicStorefront()).winterMode, false);
});

test("an owner turns winter mode on and off; the public catalog follows and nothing else changes", async () => {
  const before = await publicStorefront();
  const on = await app.adminWrite(admin, "/api/admin/store/content", "PATCH", { winterMode: true });
  assert.equal(on.status, 200, JSON.stringify(on.body));
  const enabled = await publicStorefront();
  assert.equal(enabled.winterMode, true);
  const { winterMode: _on, ...restOn } = enabled;
  const { winterMode: _before, ...restBefore } = before;
  assert.deepEqual(restOn, restBefore);
  const read = await app.request("/api/admin/store/content", admin);
  assert.equal(read.body.storefront.winterMode, true);

  const off = await app.adminWrite(admin, "/api/admin/store/content", "PATCH", { winterMode: false });
  assert.equal(off.status, 200);
  assert.equal((await publicStorefront()).winterMode, false);
});

test("only a boolean is accepted", async () => {
  for (const value of ["true", 1, null, {}]) {
    const response = await app.adminWrite(admin, "/api/admin/store/content", "PATCH", { winterMode: value });
    assert.equal(response.status, 400, String(value));
  }
  assert.equal((await publicStorefront()).winterMode, false);
});

test("a customer cannot change the storefront appearance", async () => {
  const response = await app.request("/api/admin/store/content", { uid: "member", method: "PATCH", body: { winterMode: true } });
  assert.ok([401, 403].includes(response.status), String(response.status));
  assert.equal((await publicStorefront()).winterMode, false);
});
