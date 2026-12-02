"use strict";

const path = require("node:path");
const root = path.resolve(__dirname, "../..");

function safeCode(value, fallback = "SERVER_ERROR") {
  const code = String(value || "")
    .replace(/[^A-Za-z0-9_.:/-]/g, "")
    .slice(0, 100);
  return code || fallback;
}

function errorDetails(error) {
  if (!error || typeof error !== "object") return {};
  const frames = String(error.stack || "")
    .split("\n")
    .slice(1, 9)
    .map((line) => line.match(/([^\s()]+\.(?:c?js|mjs)):(\d+):(\d+)/))
    .filter(Boolean)
    .map(
      (match) =>
        `${match[1].startsWith(root) ? path.relative(root, match[1]) : path.basename(match[1])}:${match[2]}:${match[3]}`,
    );
  // A generic code such as AUTH_UNAVAILABLE keeps what actually failed underneath: the
  // cause's name (AbortError, TypeError) and its code, or the code one level deeper
  // (fetch wraps ENOTFOUND or ECONNRESET in a TypeError).
  const cause = error.cause && typeof error.cause === "object" ? error.cause : null;
  const causeCode = cause?.code ?? cause?.cause?.code;
  return {
    name: safeCode(error.name, "Error"),
    ...(frames.length ? { frames } : {}),
    ...(causeCode ? { causeCode: safeCode(causeCode) } : {}),
    ...(cause?.name && cause.name !== "Error" ? { causeName: safeCode(cause.name, "Error") } : {}),
  };
}

// Server faults are errors on stderr. Expected client outcomes (a signed-out visitor,
// a rejected form, a missing record) are warnings on stdout, so the error view of the
// hosting log only shows what needs attention.
function logError(error, context = {}) {
  const level = ["warn", "info"].includes(context.level) ? context.level : "error";
  const row = {
    timestamp: new Date().toISOString(),
    level,
    service: "zentra-store",
    code: safeCode(context.code || error?.code),
    ...errorDetails(error),
  };
  for (const name of [
    "event",
    "requestId",
    "method",
    "route",
    "source",
    "providerCode",
    "reason",
  ]) {
    if (!context[name]) continue;
    if (name === "source" && context.event === "browser.error" &&
        /^\/public\/[\p{L}\p{M}\p{N}._/ -]{1,152}$/u.test(context.source)) {
      row.source = context.source;
    } else {
      row[name] = safeCode(context[name], "unknown");
    }
  }
  for (const name of ["status", "line", "column", "durationMs"]) {
    if (Number.isSafeInteger(context[name])) row[name] = context[name];
  }
  if (Array.isArray(context.missing))
    row.missing = context.missing.map((value) => safeCode(value));
  if (Array.isArray(context.fields)) {
    const allowed = new Set([
      "pageSize",
      "pageToken",
      "parent",
      "filter",
      "index",
    ]);
    const fields = [
      ...new Set(context.fields.filter((value) => allowed.has(value))),
    ];
    if (fields.length) row.fields = fields;
  }
  (level === "error" ? process.stderr : process.stdout).write(`${JSON.stringify(row)}\n`);
}

// Outcomes that need no attention are recorded at "info", so every warning in the
// hosting log is worth a look: a signed-out visitor reaching a page that needs an account
// without presenting any credential, and a client that closed the connection itself
// (http.aborted). A presented token or session cookie that is rejected (tampered, forged
// or expired) stays a warning.
const presentedCredential = (req) =>
  req.headers.authorization !== undefined ||
  /(?:^|;\s*)(?:__Host-)?zentra_session=/.test(String(req.headers.cookie || ""));

function requestErrorObserver(req, res, next) {
  const startedAt = process.hrtime.bigint();
  const json = res.json;
  res.json = function observedJson(body) {
    if (body?.ok === false || body?.error) {
      res.locals.errorCode = safeCode(
        body.code ||
          (typeof body.error === "object" ? body.error?.code : body.error),
        "REQUEST_REJECTED",
      );
      if (body && typeof body === "object" && !body.requestId)
        body.requestId = req.requestId;
    }
    return json.call(this, body);
  };
  let finished = false;
  res.once("finish", () => {
    finished = true;
    if (res.statusCode < 400 && !res.locals.errorCode) return;
    const code = res.locals.errorCode || `HTTP_${res.statusCode}`;
    logError(res.locals.requestError, {
      level:
        res.statusCode >= 500
          ? "error"
          : code === "AUTH_REQUIRED" && !presentedCredential(req)
            ? "info"
            : "warn",
      event: "http.error",
      code,
      method: req.method,
      route: req.route?.path
        ? `${req.baseUrl || ""}${req.route.path}`
        : "[unmatched]",
      status: res.statusCode,
      durationMs: Number((process.hrtime.bigint() - startedAt) / 1_000_000n),
      requestId: req.requestId,
    });
  });
  res.once("close", () => {
    if (!finished && !res.writableFinished)
      logError(null, {
        level: "info",
        event: "http.aborted",
        code: "RESPONSE_ABORTED",
        method: req.method,
        requestId: req.requestId,
      });
  });
  next();
}

module.exports = { logError, safeCode, requestErrorObserver };
