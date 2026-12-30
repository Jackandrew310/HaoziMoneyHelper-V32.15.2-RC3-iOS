"use strict";
// Haozi Phase 2B Unified Data-Plane Runtime (v32.8.0-phase2b / v32.6.0-ssot)
// Mirrored identically in Windows _internal/static/data/ & iOS WebAssets/data/
(function (root) {
  const SEMANTIC_HEADERS = new Set(["accept", "accept-encoding", "accept-language", "x-variant", "x-api-version", "referer"]);
  const SENSITIVE_KEY_TOKENS = ["secret", "token", "key", "webhook", "password", "passwd", "cookie", "auth", "pairing", "credential"];

  function sanitizeValue(key, val) {
    const kl = String(key || "").toLowerCase();
    if (SENSITIVE_KEY_TOKENS.some((t) => kl.includes(t))) return val ? "****" : "";
    if (typeof val === "string") {
      if (val.startsWith("http://") || val.startsWith("https://")) {
        try {
          const u = new URL(val);
          return `${u.protocol}//${u.host}${u.pathname}`;
        } catch (_) {}
      }
      return val.replace(/(account_id|acct|user_id|uid)=([^&\s]+)/gi, "$1=****");
    }
    if (Array.isArray(val)) return val.map((x) => sanitizeValue(key, x));
    if (val && typeof val === "object") return sanitizeDict(val);
    return val;
  }

  function sanitizeDict(obj) {
    if (!obj || typeof obj !== "object") return {};
    const out = {};
    for (const [k, v] of Object.entries(obj)) out[k] = sanitizeValue(k, v);
    return out;
  }

  function buildCoalesceKey(url, encoding, headers, partition) {
    const pairs = [];
    if (headers && typeof headers === "object") {
      for (const [k, v] of Object.entries(headers)) {
        const kl = String(k).trim().toLowerCase();
        if (SEMANTIC_HEADERS.has(kl)) pairs.push([kl, String(v).trim()]);
      }
    }
    pairs.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    return JSON.stringify([String(url), String(encoding || ""), pairs, String(partition || "public")]);
  }

  class CoalescingTransport {
    constructor(defaultBudgetMs = 2000) {
      this.defaultBudgetMs = defaultBudgetMs;
      this.flights = new Map();
      this.totalRequests = 0;
      this.coalescedHits = 0;
    }
    async fetch(url, loader, opts = {}) {
      const key = buildCoalesceKey(url, opts.encoding, opts.headers, opts.partition);
      const signal = opts.signal || null;
      if (signal && signal.aborted) throw new Error("ABORTED");
      let entry = this.flights.get(key);
      if (entry) {
        this.coalescedHits += 1;
      } else {
        this.totalRequests += 1;
        const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
        const prom = Promise.resolve().then(() => loader(ctrl ? ctrl.signal : null));
        entry = { prom, ctrl, waiters: 0 };
        this.flights.set(key, entry);
        const cleanup = () => { if (this.flights.get(key) === entry) this.flights.delete(key); };
        prom.then(cleanup, cleanup);
      }
      entry.waiters += 1;
      try {
        return await new Promise((resolve, reject) => {
          const onAbort = () => reject(new Error("ABORTED"));
          if (signal) signal.addEventListener("abort", onAbort, { once: true });
          entry.prom.then(
            (v) => { if (signal) signal.removeEventListener("abort", onAbort); resolve(v); },
            (e) => { if (signal) signal.removeEventListener("abort", onAbort); reject(e); }
          );
        });
      } finally {
        entry.waiters -= 1;
        if (entry.waiters <= 0 && entry.ctrl) {
          try { entry.ctrl.abort(); } catch (_) {}
          if (this.flights.get(key) === entry) this.flights.delete(key);
        }
      }
    }
  }

  class QuoteDemandScheduler {
    constructor(primaryBatchCap = 25) {
      this.primaryBatchCap = Math.max(1, Number(primaryBatchCap) || 25);
      this._sseActive = false;
      this._pollActive = false;
    }
    activateSse() { this._pollActive = false; this._sseActive = true; }
    activatePolling() { this._sseActive = false; this._pollActive = true; }
    isDualRunning() { return Boolean(this._sseActive && this._pollActive); }
    async fetchMergedQuotes(demandGroups, primaryBatchFn, backupBatchFn) {
      let requested = 0;
      const seen = new Set();
      const unique = [];
      for (const grp of (demandGroups || [])) {
        for (const raw of (grp.symbols || [])) {
          const s = String(raw || "").trim();
          if (!s) continue;
          requested += 1;
          if (!seen.has(s)) { seen.add(s); unique.push(s); }
        }
      }
      const quotes = {};
      let primaryBatches = 0;
      for (let i = 0; i < unique.length; i += this.primaryBatchCap) {
        const chunk = unique.slice(i, i + this.primaryBatchCap);
        primaryBatches += 1;
        const res = await primaryBatchFn(chunk);
        if (res && typeof res === "object") {
          for (const [k, v] of Object.entries(res)) if (v != null) quotes[k] = v;
        }
      }
      const missing = unique.filter((s) => !(s in quotes));
      let backupRequested = 0;
      if (missing.length && typeof backupBatchFn === "function") {
        backupRequested = missing.length;
        const bres = await backupBatchFn(missing);
        if (bres && typeof bres === "object") {
          for (const [k, v] of Object.entries(bres)) if (v != null) quotes[k] = v;
        }
      }
      return {
        quotes,
        missing: unique.filter((s) => !(s in quotes)),
        metrics: { requestedSymbols: requested, uniqueSymbols: unique.length, primaryBatches, backupRequested },
      };
    }
  }

  class ConfigService {
    constructor(schemaDoc) {
      this.schema = schemaDoc;
      this.fields = (schemaDoc && schemaDoc.fields) || {};
      this.rev = 1;
      this.stores = { device_prefs: {}, strategy_config: {}, user_state: {}, local_secret: {} };
      this.legacyBackups = {};
      this.conflicts = [];
      for (const [k, meta] of Object.entries(this.fields)) {
        if (this.stores[meta.scope]) this.stores[meta.scope][k] = JSON.parse(JSON.stringify(meta.default === undefined ? null : meta.default));
      }
    }
    validateField(key, val) {
      const meta = this.fields[key];
      if (!meta) throw new Error("unknown_config_key:" + key);
      if (meta.type === "int") {
        if (typeof val !== "number" || !Number.isInteger(val)) throw new Error("invalid_int:" + key);
        if (meta.min !== undefined && val < meta.min) throw new Error("out_of_range:" + key);
        if (meta.max !== undefined && val > meta.max) throw new Error("out_of_range:" + key);
      } else if (meta.type === "number") {
        if (typeof val !== "number" || !Number.isFinite(val)) throw new Error("invalid_number:" + key);
        if (meta.min !== undefined && val < meta.min) throw new Error("out_of_range:" + key);
        if (meta.max !== undefined && val > meta.max) throw new Error("out_of_range:" + key);
      } else if (meta.type === "bool") {
        if (typeof val !== "boolean") throw new Error("invalid_bool:" + key);
      } else if (meta.type === "enum") {
        if (!(meta.values || []).includes(val)) throw new Error("invalid_enum:" + key);
      }
      return val;
    }
    patch(expectedRev, updates) {
      if (Number(expectedRev) !== this.rev) throw new Error("revision_mismatch");
      for (const [k, v] of Object.entries(updates || {})) this.validateField(k, v);
      const inv = new Set();
      for (const [k, v] of Object.entries(updates || {})) {
        const meta = this.fields[k];
        this.stores[meta.scope][k] = JSON.parse(JSON.stringify(v));
        for (const d of (meta.invalidates || [])) inv.add(d);
      }
      this.rev += 1;
      return { ok: true, rev: this.rev, invalidated_domains: Array.from(inv).sort(), preserved_bars: !inv.has("bars"), preserved_account: !inv.has("account") };
    }
    get(key) {
      const meta = this.fields[key];
      return this.stores[meta.scope][key];
    }
  }

  class NotificationDeliveryQueue {
    constructor() { this.records = new Map(); this.secrets = new Map(); }
    registerDestination(ref, secret) { this.secrets.set(String(ref), String(secret)); }
    send(destRef, eventId, deliveryId, payload, senderFn, allowHedge = false) {
      if (allowHedge) throw new Error("D19 VIOLATION: hedging forbidden");
      const k = JSON.stringify([String(destRef), String(eventId), String(deliveryId)]);
      if (this.records.has(k)) return Object.assign({}, this.records.get(k));
      if (!this.secrets.has(String(destRef))) {
        const rec = { destinationRef: String(destRef), eventId: String(eventId), deliveryId: String(deliveryId), status: "failed_missing_secret", attempts: 0 };
        this.records.set(k, rec);
        return Object.assign({}, rec);
      }
      let status = "failed";
      try {
        const res = senderFn(this.secrets.get(String(destRef)), payload);
        status = res === "delivered" ? "delivered" : (res === "unknown" ? "pending_verify" : "failed");
      } catch (_) { status = "pending_verify"; }
      const rec = { destinationRef: String(destRef), eventId: String(eventId), deliveryId: String(deliveryId), status, attempts: 1 };
      this.records.set(k, rec);
      return Object.assign({}, rec);
    }
    exportDiagnostics() { return Array.from(this.records.values()).map((r) => sanitizeDict(r)); }
  }

  const api = { sanitizeDict, sanitizeValue, buildCoalesceKey, CoalescingTransport, QuoteDemandScheduler, ConfigService, NotificationDeliveryQueue };
  root.HaoziDataPlane = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : (typeof self !== "undefined" ? self : this));
