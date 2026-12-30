"use strict";
// Haozi Phase 2A Cross-Language Data-Plane Contract Runtime (v32.7.0-phase2a / v32.6.0-ssot)
const CONTRACT = require("./contract.json");
const DOMAINS_LIST = require("./domains.json");
const DOMAIN_INDEX = new Map(DOMAINS_LIST.map((x) => [x.domain, x]));

function buildRequestKey(q) {
  if (!q || typeof q !== "object" || !DOMAIN_INDEX.has(q.domain)) {
    throw new Error("unknown domain");
  }
  return JSON.stringify(
    CONTRACT.requestKey.map((k) => {
      if (typeof q[k] !== "string" || !q[k].trim()) throw new Error(k);
      return q[k];
    })
  );
}

function canEvict(domain, flags) {
  if (!flags || typeof flags !== "object") return false;
  const info = DOMAIN_INDEX.get(domain);
  return Boolean(
    info &&
      CONTRACT.reclaimable.includes(info["驻留"]) &&
      CONTRACT.protectedIf.every((k) => flags[k] === false)
  );
}

function validateRefreshParam(k, v) {
  const p = CONTRACT.refreshPolicy[k];
  if (!p || typeof v !== "number" || !Number.isInteger(v) || v < p.min || v > p.max) {
    throw new Error("out of range");
  }
  return v;
}

function decisionAllowed(m, now, cutoff, rev, specHash) {
  const expectedHash = specHash !== undefined && specHash !== null ? specHash : CONTRACT.strategySpecHash;
  if (!m || typeof m !== "object") return "denied";
  return m.revision === rev &&
    m.strategySpecHash === expectedHash &&
    CONTRACT.decisionRequires.every((x) => m[x] === true) &&
    [m.observedAt, m.availableAt, cutoff, now, m.validUntil].every(Number.isSafeInteger) &&
    m.observedAt <= m.availableAt &&
    m.availableAt <= cutoff &&
    cutoff <= now &&
    now < m.validUntil
    ? "readyForRecheck"
    : "denied";
}

function decodeCompactBars(row) {
  if (!row || typeof row !== "object") throw new Error("missing");
  const hasB = Object.prototype.hasOwnProperty.call(row, "b");
  const hasBars = Object.prototype.hasOwnProperty.call(row, "bars");
  if (hasB && hasBars && JSON.stringify(row.b) !== JSON.stringify(row.bars)) {
    throw new Error("conflict");
  }
  const bs = hasB ? row.b : row.bars;
  if (!Array.isArray(bs) || !bs.length) throw new Error("missing");
  for (let i = 0; i < bs.length; i++) {
    const x = bs[i];
    if (!Array.isArray(x) || x.length < 5 || typeof x[0] !== "string") throw new Error("format");
    if (i > 0 && x[0] <= bs[i - 1][0]) throw new Error("order");
  }
  return bs;
}

function resumeCursor(oldC, nowC) {
  const fields = ["peerId", "owner", "domain", "baseRev", "manifestHash", "schema"];
  if (
    oldC && nowC &&
    fields.every((k) => Boolean(nowC[k]) && nowC[k] === oldC[k]) &&
    oldC.verified === true &&
    Number.isInteger(oldC.offset) &&
    oldC.offset >= 0
  ) {
    return oldC.offset;
  }
  return 0;
}

module.exports = {
  CONTRACT,
  DOMAINS_LIST,
  buildRequestKey,
  canEvict,
  validateRefreshParam,
  decisionAllowed,
  decodeCompactBars,
  resumeCursor,
};

if (require.main === module) {
  const assert = require("node:assert/strict");
  const vectors = require("./vectors.json");
  const mapFn = {
    key: buildRequestKey,
    canEvict,
    validate: validateRefreshParam,
    allowed: decisionAllowed,
  };
  for (const [fnName, args, expected] of vectors) {
    let val;
    try {
      val = mapFn[fnName](...args);
    } catch (_) {
      val = "error";
    }
    assert.deepEqual(val, expected, `JS vector mismatch on ${fnName}: ${JSON.stringify(args)}`);
  }
  console.log(`${vectors.length} JS Phase 2A contract parity vectors PASSED`);
}
