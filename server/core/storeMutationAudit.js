'use strict';

const { sanitizeAuditValue } = require('./adminReauthService');

// Records an administrative mutation in the audit trail (service log + the admin
// panel's recent window) once the writer commits. Nothing is written to Firestore;
// the db argument is kept so existing call sites stay unchanged.
function recordMutationAudit(writer, _db, action, actor = {}, details = {}, context = {}) {
  require('./auditTrail').stage(writer, String(action).slice(0, 100), {
    type: String(action).replace(/\./g, '-').slice(0, 100),
    actor: {
      uid: String(actor.uid || '').slice(0, 160),
      email: String(actor.email || '').toLowerCase().slice(0, 254),
      source: 'admin'
    },
    details: sanitizeAuditValue(details),
    requestId: String(context.requestId || '').slice(0, 180)
  });
}

module.exports = { recordMutationAudit };
