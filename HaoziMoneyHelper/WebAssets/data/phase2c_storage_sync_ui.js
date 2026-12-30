"use strict";
// Haozi Phase 2C Mirrored JS Runtime (D11/D12/D14/D16/D17/D18)
(function (root) {
  const CURSOR_FIELDS = ["peerId", "owner", "domain", "baseRev", "manifestHash", "schema"];
  const RECLAIMABLE = new Set(["minute","spark","bars","directory","industry","fx","nav","global","crypto","profile","flow","features","leaders","radar","u1","replay","projection"]);
  const PROTECTED = new Set(["watch","account","journal","alerts","evidence","prefs","secret","sync","backup","notify","benchmark","universe","news","quote","stream","health"]);

  function resolveResumeOffset(saved, handshake) {
    if (!saved || !handshake) return 0;
    if (!CURSOR_FIELDS.every((k) => Boolean(handshake[k]) && handshake[k] === saved[k])) return 0;
    if (saved.verified !== true) return 0;
    return Number.isInteger(saved.offset) && saved.offset >= 0 ? saved.offset : 0;
  }

  function computeP95(samples) {
    if (!Array.isArray(samples) || !samples.length) return 0;
    const s = samples.map(Number).sort((a, b) => a - b);
    const idx = Math.max(0, Math.min(s.length - 1, Math.ceil(0.95 * s.length) - 1));
    return s[idx];
  }

  class LocalMaintenanceEngine {
    constructor(deviceInstance = "ios-local", strategySpecHash = "4f0c98f754652026") {
      this.deviceInstance = String(deviceInstance);
      this.strategySpecHash = String(strategySpecHash);
      this.activeRevision = 1;
      this.protectionRevision = 1;
      this.availableBytes = 512 * 1024 * 1024;
      this.domainBytes = { watch: 2097152, account: 4194304, journal: 8388608, benchmark: 14680064, universe: 14680064, bars: 44040192, features: 12582912, radar: 6291456 };
      this.previews = new Map();
      this.jobs = new Map();
      this.idempotency = new Map();
      this.universeCovered = 4843;
      this.universeTotal = 4843;
      this.issues = [];
    }
    getStatus() {
      let protectedBytes = 0, reclaimableBytes = 0;
      for (const [k, v] of Object.entries(this.domainBytes)) {
        if (PROTECTED.has(k)) protectedBytes += v;
        else if (RECLAIMABLE.has(k)) reclaimableBytes += v;
      }
      return {
        status: 200,
        body: {
          ok: true, boundary: "localDeviceOnly", deviceInstance: this.deviceInstance,
          activeRevision: this.activeRevision, protectionRevision: this.protectionRevision,
          strategySpecVersion: "v32.6.0-ssot", strategySpecHash: this.strategySpecHash,
          universeCoverage: { covered: this.universeCovered, total: this.universeTotal },
          dynamicThresholdFallbackActive: this.universeCovered < 2000,
          availableBytes: this.availableBytes, protectedBytes, reclaimableBytes,
          domainStatus: Object.assign({}, this.domainBytes), lastVerifiedAt: Date.now(),
          currentJob: null, issues: this.issues.slice(),
        }
      };
    }
    reclaimPreview(body) {
      if (!body || String(body.deviceInstance || "") !== this.deviceInstance) return { status: 403, body: { ok: false, error: "scope_denied_local_device_only" } };
      if (Number(body.expectedRevision) !== this.activeRevision) return { status: 409, body: { ok: false, error: "revision_mismatch", activeRevision: this.activeRevision } };
      const ids = Array.isArray(body.domainIds) ? body.domainIds : [];
      if (!ids.length) return { status: 422, body: { ok: false, error: "empty_domain_ids" } };
      const exclusions = [], eligible = [];
      let bytesEstimated = 0;
      for (const d of ids) {
        if (PROTECTED.has(d)) exclusions.push({ domain: d, reason: "protected_domain" });
        else if (RECLAIMABLE.has(d)) { eligible.push(d); bytesEstimated += Number(this.domainBytes[d] || 0); }
        else return { status: 422, body: { ok: false, error: "unknown_domain:" + d } };
      }
      const previewId = "prev_" + Math.random().toString(16).slice(2, 12);
      const rec = { previewId, eligible, bytesEstimated, exclusions, protectionRevision: this.protectionRevision, expectedRevision: this.activeRevision, expiresAt: Date.now() + 300000 };
      this.previews.set(previewId, rec);
      return { status: 200, body: Object.assign({ ok: true }, rec) };
    }
    createJob(body) {
      if (!body || String(body.deviceInstance || "") !== this.deviceInstance) return { status: 403, body: { ok: false, error: "scope_denied_never_redirect_maintenance" } };
      const idem = String(body.idempotencyKey || "").trim();
      const cmd = String(body.command || "").trim();
      const ids = Array.isArray(body.domainIds) ? body.domainIds : [];
      if (!idem || !["update","repair","rebuild","reclaim"].includes(cmd) || !ids.length) return { status: 422, body: { ok: false, error: "missing_required_job_fields" } };
      if (this.idempotency.has(idem)) return { status: 200, body: Object.assign({ ok: true, idempotentReplay: true }, this.jobs.get(this.idempotency.get(idem))) };
      if (Number(body.expectedRevision) !== this.activeRevision) return { status: 409, body: { ok: false, error: "revision_mismatch", activeRevision: this.activeRevision } };
      let bytesActual = 0;
      if (cmd === "reclaim") {
        const prev = this.previews.get(String(body.previewId || ""));
        if (!prev || Date.now() > prev.expiresAt) return { status: 409, body: { ok: false, error: "preview_missing_or_expired" } };
        if (Number(body.protectionRevision) !== this.protectionRevision) return { status: 409, body: { ok: false, error: "protection_revision_changed" } };
        const sel = Array.isArray(body.selection) ? body.selection : ids;
        for (const d of sel) if (!RECLAIMABLE.has(d)) return { status: 422, body: { ok: false, error: "cannot_reclaim_protected:" + d } };
        for (const d of sel) { bytesActual += Number(this.domainBytes[d] || 0); this.domainBytes[d] = 0; }
        this.activeRevision += 1;
      } else if (cmd === "rebuild") {
        const reqB = Number(body.requiredTempBytes || 83886080);
        if (reqB > this.availableBytes) return { status: 507, body: { ok: false, error: "insufficient_space_original_retained", activeRevision: this.activeRevision } };
        this.activeRevision += 1;
      } else {
        this.issues = [];
        this.activeRevision += 1;
      }
      const jobId = "job_" + Math.random().toString(16).slice(2, 12);
      const job = { jobId, command: cmd, domainIds: ids, status: "committed", phase: "committed", traceId: "tr_" + Math.random().toString(16).slice(2, 10), confirmedBlocks: ids.length, items: ids.length, remaining: 0, errors: [], bytesActual, activeRevision: this.activeRevision };
      this.jobs.set(jobId, job);
      this.idempotency.set(idem, jobId);
      return { status: 200, body: Object.assign({ ok: true }, job) };
    }
    getJob(jobId) {
      const j = this.jobs.get(String(jobId));
      return j ? { status: 200, body: Object.assign({ ok: true }, j) } : { status: 404, body: { ok: false, error: "job_not_found" } };
    }
    cancelJob(jobId, body) {
      const j = this.jobs.get(String(jobId));
      if (!j) return { status: 404, body: { ok: false, error: "job_not_found" } };
      if (Number((body && body.expectedRevision) || -1) !== this.activeRevision) return { status: 409, body: { ok: false, error: "revision_mismatch", activeRevision: this.activeRevision } };
      if (!["committed","failed","cancelled"].includes(j.status)) { j.status = "cancelled"; j.phase = "cancelled"; }
      return { status: 200, body: { ok: true, jobId: j.jobId, status: j.status, activeRevision: this.activeRevision } };
    }
  }

  const api = { resolveResumeOffset, computeP95, LocalMaintenanceEngine };
  root.HaoziDataPlane2C = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : (typeof self !== "undefined" ? self : this));
