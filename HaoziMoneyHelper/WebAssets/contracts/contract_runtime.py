"""Haozi Phase 2A Cross-Language Data-Plane Contract Runtime (v32.7.0-phase2a / v32.6.0-ssot)."""
import asyncio
import copy
import json
from pathlib import Path

BASE = Path(__file__).parent
CONTRACT = json.loads((BASE / "contract.json").read_text(encoding="utf-8"))
DOMAINS_LIST = json.loads((BASE / "domains.json").read_text(encoding="utf-8"))
DOMAINS = {d["domain"]: d for d in DOMAINS_LIST}


def build_request_key(q: dict) -> str:
    if not isinstance(q, dict) or q.get("domain") not in DOMAINS:
        raise ValueError("unknown domain")
    arr = [q.get(k) for k in CONTRACT["requestKey"]]
    if any(not isinstance(x, str) or not x.strip() for x in arr):
        raise ValueError("supply explicit non-empty scope fields")
    return json.dumps(arr, ensure_ascii=False, separators=(",", ":"))


def decode_compact_bars(row: dict):
    if not isinstance(row, dict):
        raise ValueError("missing")
    if "b" in row and "bars" in row and row["b"] != row["bars"]:
        raise ValueError("conflict")
    bs = row["b"] if "b" in row else row.get("bars")
    if not isinstance(bs, list) or not bs:
        raise ValueError("missing")
    if any(not isinstance(x, list) or len(x) < 5 or not isinstance(x[0], str) for x in bs):
        raise ValueError("format")
    if any(y[0] <= x[0] for x, y in zip(bs, bs[1:])):
        raise ValueError("order")
    return bs


def can_evict(domain: str, flags: dict) -> bool:
    if domain not in DOMAINS or DOMAINS[domain].get("驻留") not in CONTRACT["reclaimable"]:
        return False
    if not isinstance(flags, dict):
        return False
    return all(flags.get(k) is False for k in CONTRACT["protectedIf"])


def validate_refresh_param(k: str, v) -> int:
    spec = CONTRACT["refreshPolicy"].get(k)
    if not spec or type(v) is not int or not (spec["min"] <= v <= spec["max"]):
        raise ValueError("out of range")
    return v


def decision_allowed(meta: dict, now: int, cutoff: int, rev: str, spec_hash: str = None) -> str:
    expected_hash = spec_hash if spec_hash is not None else CONTRACT["strategySpecHash"]
    if not isinstance(meta, dict):
        return "denied"
    if meta.get("revision") != rev or meta.get("strategySpecHash") != expected_hash:
        return "denied"
    if not all(meta.get(x) is True for x in CONTRACT["decisionRequires"]):
        return "denied"
    ts_vals = (meta.get("observedAt"), meta.get("availableAt"), cutoff, now, meta.get("validUntil"))
    if any(type(t) is not int for t in ts_vals):
        return "denied"
    if not (ts_vals[0] <= ts_vals[1] <= ts_vals[2] <= ts_vals[3] < ts_vals[4]):
        return "denied"
    return "readyForRecheck"


def resume_cursor(old: dict, now: dict) -> int:
    fields = ("peerId", "owner", "domain", "baseRev", "manifestHash", "schema")
    if (
        isinstance(old, dict)
        and isinstance(now, dict)
        and all(now.get(k) and now.get(k) == old.get(k) for k in fields)
        and old.get("verified") is True
        and type(old.get("offset")) is int
        and old["offset"] >= 0
    ):
        return old["offset"]
    return 0


class WriteFenceCoordinator:
    """In-memory reference write-fence coordinator (production persists epoch+seq+receipt atomically)."""
    def __init__(self):
        self.flights = {}
        self.ram = {}
        self.committed = {}
        self.gen = {}
        self.serial = {}

    def begin(self, k: str):
        self.serial[k] = self.serial.get(k, 0) + 1
        return (self.gen.get(k, 0), self.serial[k])

    def commit(self, k: str, token, record: dict, fail: bool = False) -> str:
        if token != (self.gen.get(k, 0), self.serial.get(k, 0)):
            return "obsolete"
        prev = self.committed.get(k)
        if prev and (record["marketTime"], record["sourceRev"]) < (prev["marketTime"], prev["sourceRev"]):
            return "older"
        if not record.get("complete"):
            return "partial"
        if fail:
            return "failed"
        self.committed[k] = copy.deepcopy(record)
        self.ram[k] = copy.deepcopy(record)
        return "committed"

    def reclaim(self, q: dict, flags: dict, fail: bool = False) -> str:
        if not can_evict(q["domain"], flags):
            return "protected"
        k = build_request_key(q)
        self.gen[k] = self.gen.get(k, 0) + 1
        self.flights.pop(k, None)
        if fail:
            return "failed"
        self.committed.pop(k, None)
        self.ram.pop(k, None)
        return "committed"

    async def refresh(self, q: dict, loader, force: bool = False):
        k = build_request_key(q)
        if DOMAINS[q["domain"]].get("归属") != "market":
            raise ValueError("public market reads only")
        if force or k not in self.flights:
            ticket = self.begin(k)
            async def run():
                try:
                    record = await loader()
                    return self.commit(k, ticket, record)
                finally:
                    if self.flights.get(k) is asyncio.current_task():
                        self.flights.pop(k, None)
            self.flights[k] = asyncio.create_task(run())
        return await asyncio.shield(self.flights[k])
