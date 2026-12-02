"use strict";

// Administrative and security events are not stored in Firestore. Each event is
// written once to the service log (Render) as a structured "audit" line and kept in a
// bounded in-memory window (24 hours, 1000 rows) that the admin audit panel reads.
// Values pass through the same sanitizer as before, so secrets are masked.
//
// Events raised inside a transaction or batch are staged on it and recorded only
// after the commit succeeds, so a failed or retried write never leaves an event for
// a change that did not happen.
const crypto = require("node:crypto");

const PENDING = Symbol.for("zentra.audit.pending");
const INSTRUMENTED = Symbol.for("zentra.audit.instrumented");

function sanitize(value) {
  return require("./adminReauthService").sanitizeAuditValue(value);
}

function record(action, fields = {}) {
  const now = Date.now();
  const id = String(fields.id || `audit_${now}_${crypto.randomBytes(6).toString("hex")}`).slice(0, 160);
  const row = {
    ...sanitize(fields),
    id,
    action: String(action || fields.action || fields.type || "store.action").slice(0, 160),
    createdAt: Number.isSafeInteger(fields.createdAt) ? fields.createdAt : now,
  };
  require("./adminTransientStore").rememberAudit(row);
  try {
    process.stdout.write(
      JSON.stringify({ timestamp: new Date(now).toISOString(), level: "info", service: "zentra-store", event: "audit", ...row }) + "\n",
    );
  } catch {
    // Logging must never change the outcome of the recorded operation.
  }
  return row;
}

// Records after the writer (transaction or batch) commits; records immediately when
// the writer does not support staging.
function stage(writer, action, fields = {}) {
  if (writer && Array.isArray(writer[PENDING])) writer[PENDING].push([action, fields]);
  else record(action, fields);
}

function flush(pending) {
  for (const [action, fields] of pending.splice(0)) record(action, fields);
}

// Makes every transaction and batch of this Firestore client support staging.
function instrument(db) {
  if (!db || db[INSTRUMENTED]) return db;
  if (typeof db.runTransaction === "function") {
    const runTransaction = db.runTransaction.bind(db);
    db.runTransaction = async (callback, options) => {
      let pending = [];
      const result = await runTransaction((tx) => {
        pending = [];
        tx[PENDING] = pending;
        return callback(tx);
      }, options);
      flush(pending);
      return result;
    };
  }
  if (typeof db.batch === "function") {
    const batch = db.batch.bind(db);
    db.batch = () => {
      const writer = batch();
      const pending = [];
      writer[PENDING] = pending;
      const commit = writer.commit.bind(writer);
      writer.commit = async (...args) => {
        const result = await commit(...args);
        flush(pending);
        return result;
      };
      return writer;
    };
  }
  db[INSTRUMENTED] = true;
  return db;
}

function recent() {
  return require("./adminTransientStore").recentAudits();
}

module.exports = { record, stage, instrument, recent };
