"use strict";
// Render migration to https://zentrastorepro.onrender.com: addresses, ENV hygiene,
// generated secrets and the rotation of the Google Authenticator key.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {
  environmentFixture: configuration,
} = require("./helpers/environment-fixture.cjs");
const { applicationFixture } = require("./helpers/application-fixture.cjs");
const secrets = require("./generate-render-secrets.cjs");

const root = path.resolve(__dirname, "..");
const NEW_ORIGIN = "https://zentrastorepro.onrender.com";
const STOREFRONT = "https://zentrastore.com.tr";
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");

function totp(seed, time = Date.now()) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const character of seed)
    bits += alphabet.indexOf(character).toString(2).padStart(5, "0");
  const key = Buffer.from(
    bits.match(/.{8}/g).map((byte) => parseInt(byte, 2)),
  );
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(time / 30000)));
  const digest = crypto.createHmac("sha1", key).update(counter).digest();
  const offset = digest.at(-1) & 15;
  return String((digest.readUInt32BE(offset) & 0x7fffffff) % 1e6).padStart(
    6,
    "0",
  );
}

let app;
before(async () => {
  process.env.ADMIN_TOTP_ENCRYPTION_KEY = crypto
    .randomBytes(32)
    .toString("hex");
  app = await applicationFixture();
});
after(async () => app?.close());

test("the API origin defaults to the new Render service and production origins stay explicit", () => {
  assert.equal(configuration({}).serviceOrigin, NEW_ORIGIN);
  assert.equal(
    configuration({ RENDER_EXTERNAL_URL: NEW_ORIGIN + "/" }).serviceOrigin,
    NEW_ORIGIN,
  );
  const env = configuration({
    PUBLIC_BACKEND_ORIGIN: NEW_ORIGIN,
    PUBLIC_API_BASE: NEW_ORIGIN,
    PUBLIC_BASE_URL: STOREFRONT,
    CANONICAL_ORIGIN: STOREFRONT,
    ALLOWED_ORIGINS: "https://www.zentrastore.com.tr",
  });
  assert.deepEqual(
    [...env.allowedOrigins].sort(),
    [STOREFRONT, NEW_ORIGIN, "https://www.zentrastore.com.tr"].sort(),
  );
  const runtime = env.publicRuntimeConfig();
  assert.equal(runtime.apiBase, NEW_ORIGIN);
  assert.equal(runtime.canonicalOrigin, STOREFRONT);
});

test("legacy alias variables are ignored and reported by name only", () => {
  const leaked = "alias-value-" + crypto.randomBytes(8).toString("hex");
  const env = configuration({
    FIREBASE_CONFIG: JSON.stringify({
      apiKey: leaked,
      authDomain: "legacy.firebaseapp.com",
      projectId: "legacy-project",
      appId: "1:1:web:legacy",
    }),
    FIREBASE_SERVICE_ACCOUNT_JSON: leaked,
    RESEND_FROM: leaked,
  });
  assert.equal(env.firebase.publicConfig.apiKey, "");
  assert.equal(env.firebase.projectId, "");
  assert.equal(env.firebase.serviceAccount, "");
  const report = env.configurationReport();
  assert.deepEqual([...report.obsoleteVariables], [
    "FIREBASE_SERVICE_ACCOUNT_JSON",
    "FIREBASE_CONFIG",
    "RESEND_FROM",
  ]);
  assert.ok(report.missing.includes("FIREBASE_KEY"));
  assert.ok(!JSON.stringify(report).includes(leaked));
});

test("storefront and admin clients use the new API origin and no file references the deleted service", () => {
  for (const file of ["index.html", "admin/index.html", "admin/admin.html"])
    assert.ok(
      read(file).includes(
        `<meta name="zentra-api-origin" content="${NEW_ORIGIN}" />`,
      ),
      file,
    );
  assert.ok(
    read("public/js/store/api.js").includes(
      `const DEFAULT_API_BASE = "${NEW_ORIGIN}";`,
    ),
  );
  assert.ok(read("admin/admin-auth.js").includes(`"${NEW_ORIGIN}"`));
  const retired = ["emirhan", "siye"].join("-") + ".onrender.com";
  const offenders = [];
  (function walk(directory) {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      if (["node_modules", ".git", "dist-pages", "test-results"].includes(entry.name))
        continue;
      const file = path.join(directory, entry.name);
      if (entry.isDirectory()) walk(file);
      else if (/\.(?:c?js|mjs|html|json|ya?ml|md|webmanifest|css)$/.test(entry.name)
        && fs.readFileSync(file, "utf8").includes(retired))
        offenders.push(path.relative(root, file));
    }
  })(root);
  assert.deepEqual(offenders, []);
});

test("render.yaml targets the new service and leaves every secret to the dashboard", () => {
  const yaml = read("render.yaml");
  assert.match(yaml, /^\s+name: zentrastorepro$/m);
  assert.match(yaml, /^\s+healthCheckPath: \/readyz$/m);
  assert.match(
    yaml,
    /- key: PUBLIC_BACKEND_ORIGIN\n\s+value: https:\/\/zentrastorepro\.onrender\.com\n/,
  );
  assert.match(
    yaml,
    /- key: PUBLIC_API_BASE\n\s+value: https:\/\/zentrastorepro\.onrender\.com\n/,
  );
  for (const name of [
    "FIREBASE_KEY",
    "ADMIN_EMAILS",
    "ADMIN_UIDS",
    "ADMIN_GATE_FOUR_SALT_HEX",
    "ADMIN_GATE_FOUR_HASH_HEX",
    "ADMIN_GATE_FIVE_SALT_HEX",
    "ADMIN_GATE_FIVE_HASH_HEX",
    "ADMIN_GATE_SIGNING_SECRET",
    "ADMIN_TOTP_SECRET_BASE32",
    "ADMIN_TOTP_ENCRYPTION_KEY",
    "STORE_KEY_ENCRYPTION_SECRET",
    "STORE_KEY_FINGERPRINT_SECRET",
    "RESEND_API_KEY",
    "RESEND_WEBHOOK_SECRET",
  ])
    assert.match(
      yaml,
      new RegExp(`- key: ${name}\\n\\s+sync: false\\n`),
      name,
    );
  assert.match(yaml, /- key: NOTIFICATION_DISPATCH_SECRET\n\s+generateValue: true\n/);
  for (const obsolete of ["RESEND_FROM", "RESEND_SENDING_DOMAIN", "name: playmatrix"])
    assert.ok(!yaml.includes(obsolete), obsolete);
});

test("generated Render secrets satisfy every server validator and the stage keys verify against their hashes", () => {
  const generated = secrets.generate();
  const { values } = generated;
  const env = configuration(values);
  assert.equal(env.storeKeys.configured, true);
  assert.equal(env.storeKeys.activeKeyId, values.STORE_KEY_ACTIVE_KEY_ID);
  assert.notEqual(values.STORE_KEY_ENCRYPTION_SECRET, values.STORE_KEY_FINGERPRINT_SECRET);
  assert.equal(env.security.adminTotp.configured, true);
  assert.match(values.ADMIN_TOTP_SECRET_BASE32, /^[A-Z2-7]{32}$/);
  assert.match(values.ADMIN_TOTP_ENCRYPTION_KEY, /^[a-f0-9]{64}$/);
  assert.ok(values.ADMIN_GATE_SIGNING_SECRET.length >= 64);
  assert.ok(values.NOTIFICATION_DISPATCH_SECRET.length >= 32);
  assert.ok(Buffer.byteLength(values.ACCOUNT_BLOCKLIST_KEY) >= 32);
  for (const name of [
    "ADMIN_GATE_FOUR_SALT_HEX",
    "ADMIN_GATE_FOUR_HASH_HEX",
    "ADMIN_GATE_FIVE_SALT_HEX",
    "ADMIN_GATE_FIVE_HASH_HEX",
  ])
    assert.match(values[name], /^[0-9a-f]{64}$/, name);
  for (const [stage, key] of [["FOUR", generated.four.key], ["FIVE", generated.five.key]]) {
    assert.ok(key.length >= 12 && key.length <= 256);
    const derived = crypto.scryptSync(
      key.normalize("NFKC"),
      Buffer.from(values[`ADMIN_GATE_${stage}_SALT_HEX`], "hex"),
      32,
      { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 },
    );
    assert.equal(derived.toString("hex"), values[`ADMIN_GATE_${stage}_HASH_HEX`]);
  }
  assert.notEqual(generated.four.key, generated.five.key);
  const { matchesCode } = require("../server/core/adminTotpService");
  assert.equal(matchesCode(values.ADMIN_TOTP_SECRET_BASE32, totp(values.ADMIN_TOTP_SECRET_BASE32)), true);
  assert.match(
    secrets.otpauthUri(values.ADMIN_TOTP_SECRET_BASE32),
    new RegExp(`^otpauth://totp/ZENTRA%20STORE:Yonetici\\?secret=${values.ADMIN_TOTP_SECRET_BASE32}&issuer=ZENTRA%20STORE&algorithm=SHA1&digits=6&period=30$`),
  );
  const again = secrets.generate().values;
  for (const name of Object.keys(values))
    if (name !== "STORE_KEY_ACTIVE_KEY_ID") assert.notEqual(again[name], values[name], name);
});

test("the secret generator writes private files once and never to stdout", (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "zentra-secrets-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const prefix = path.join(directory, "render");
  const result = secrets.generate();
  const files = secrets.writeSecrets(prefix, result);
  const envText = fs.readFileSync(files.envFile, "utf8");
  const keysText = fs.readFileSync(files.keysFile, "utf8");
  for (const [name, value] of Object.entries(result.values))
    assert.ok(envText.includes(`\n${name}=${value}\n`), name);
  assert.ok(!envText.includes(result.four.key) && !envText.includes(result.five.key));
  assert.ok(keysText.includes(result.four.key) && keysText.includes(result.five.key));
  if (process.platform !== "win32")
    for (const file of Object.values(files))
      assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.throws(() => secrets.writeSecrets(prefix, secrets.generate()), /zaten var/);
});

test("a new ADMIN_TOTP_SECRET_BASE32 supersedes personal factors enrolled under the previous key", async () => {
  const vault = require("../server/core/adminFactorVault");
  const service = require("../server/core/adminTotpService");
  const uid = "finance";
  const reset = () => {
    for (const key of [...app.db.records.keys()])
      if (key.startsWith("storeAdminTotpState/")) app.db.records.delete(key);
  };
  const credentials = vault.createCredentials();
  await vault.replace({
    uid,
    password: app.password,
    oldCode: app.totp(),
    newCredentials: credentials,
    newCode: totp(credentials.seed),
  });
  const enrolled = (await vault.reference(app.db, uid).get()).data();
  assert.equal(enrolled.generation, vault.generation());
  assert.match(enrolled.generation, /^[a-f0-9]{32}$/);
  reset();
  assert.equal((await service.verifyAdminTotp({ uid, code: totp(credentials.seed) })).factorVersion, 1);
  reset();
  await assert.rejects(service.verifyAdminTotp({ uid, code: app.totp() }), { code: "ADMIN_TOTP_INVALID" });
  for (const previous of ["0".repeat(32), undefined]) {
    const stale = { ...enrolled, revocationPending: true };
    if (previous === undefined) delete stale.generation;
    else stale.generation = previous;
    await vault.reference(app.db, uid).set(stale);
    reset();
    await assert.rejects(
      service.verifyAdminTotp({ uid, code: totp(credentials.seed) }),
      { code: "ADMIN_TOTP_INVALID" },
    );
    reset();
    const proof = await service.verifyAdminTotp({ uid, code: app.totp() });
    assert.equal(proof.verified, true);
    assert.equal(proof.factorVersion, 0);
    await assert.rejects(
      vault.replace({
        uid,
        password: app.password,
        recovery: credentials.recovery,
        newCredentials: vault.createCredentials(),
        newCode: "000000",
      }),
      { code: "ADMIN_FACTOR_RECOVERY_REJECTED" },
    );
    reset();
    const session = await app.openAdmin(uid);
    const status = await app.request("/api/auth/admin/gate/status", session);
    assert.equal(status.body.authenticated, true);
  }
});

test("member removal confirmations accept every base64url token shape the preview can issue", () => {
  const { confirmationToken } = require("../server/core/memberRemoval");
  const C = require("../server/commerce/common");
  for (const leading of ["-", "_", "A", "z", "0"]) {
    const token = leading + "Q".repeat(42);
    assert.equal(confirmationToken(token), token);
  }
  // The generic document-id rule rejected tokens with a leading "-" or "_".
  assert.throws(() => C.id("-" + "Q".repeat(42)), { code: "COMMERCE_ID_INVALID" });
  let leadingSymbol = 0;
  for (let index = 0; index < 4000; index++) {
    const token = crypto.randomBytes(32).toString("base64url");
    if (/^[-_]/.test(token)) leadingSymbol++;
    assert.equal(confirmationToken(token), token);
  }
  assert.ok(leadingSymbol > 0);
  for (const invalid of ["", "Q".repeat(42), "Q".repeat(44), "Q".repeat(42) + "=", "Q".repeat(42) + "/", null, 7])
    assert.throws(() => confirmationToken(invalid), { code: "MEMBER_CONFIRMATION_INVALID" });
});
