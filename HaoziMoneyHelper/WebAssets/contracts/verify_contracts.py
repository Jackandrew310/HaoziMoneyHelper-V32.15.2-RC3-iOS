"""Phase 2A L1 Automated Contract Verification Gate (Python + Node parity + Write-Fence)."""
import asyncio
import json
import subprocess
import unittest
from pathlib import Path
from contract_runtime import (
    CONTRACT,
    WriteFenceCoordinator,
    build_request_key,
    can_evict,
    decode_compact_bars,
    decision_allowed,
    resume_cursor,
    validate_refresh_param,
)

BASE = Path(__file__).parent


class TestPhase2AContracts(unittest.IsolatedAsyncioTestCase):
    def test_cross_language_vectors(self):
        vectors = json.loads((BASE / "vectors.json").read_text(encoding="utf-8"))
        fn_map = {
            "key": build_request_key,
            "canEvict": can_evict,
            "validate": validate_refresh_param,
            "allowed": decision_allowed,
        }
        for fn_name, args, expected in vectors:
            try:
                actual = fn_map[fn_name](*args)
            except (ValueError, KeyError):
                actual = "error"
            self.assertEqual(actual, expected, f"Py vector mismatch on {fn_name}: {args}")
        print(f"{len(vectors)} Python Phase 2A contract parity vectors PASSED")
        subprocess.run(["node", str(BASE / "contract_runtime.js")], check=True)

    def test_d03_alias_and_monotonic_decoder(self):
        a = [["2026-01-02", 1, 2, 1, 2], ["2026-01-03", 2, 3, 2, 3]]
        self.assertEqual(decode_compact_bars({"b": a}), decode_compact_bars({"bars": a}))
        for bad in ({"b": a, "bars": []}, {"b": a + a}, {}, {"b": [["2026-01-03", 1, 1, 1, 1], ["2026-01-02", 1, 1, 1, 1]]}):
            with self.assertRaises(ValueError):
                decode_compact_bars(bad)

    def test_d12_cursor_resume_strict_6fields(self):
        r = dict(peerId="PC-A", owner="u1", domain="bars", baseRev="7", manifestHash="h1", schema="v2", offset=200, verified=True)
        self.assertEqual(resume_cursor(r, r), 200)
        for k in ("peerId", "owner", "domain", "baseRev", "manifestHash", "schema"):
            self.assertEqual(resume_cursor(r, dict(r, **{k: "CHANGED"})), 0)

    def test_d05_write_fence_and_reclaim(self):
        c = WriteFenceCoordinator()
        q = {k: "-" for k in CONTRACT["requestKey"]}
        q.update(domain="bars", subject="CN.XSHG.600000", purpose="display", partition="公共", revision="r3", scope="CN", schema="1")
        k = build_request_key(q)
        flags = dict.fromkeys(CONTRACT["protectedIf"], False)
        rec = dict(marketTime=3, sourceRev=4, complete=True)
        a, b = c.begin(k), c.begin(k)
        self.assertEqual(c.commit(k, b, rec), "committed")
        self.assertEqual(c.commit(k, a, rec), "obsolete")
        self.assertEqual(c.commit(k, c.begin(k), dict(rec, marketTime=2)), "older")
        self.assertEqual(c.commit(k, c.begin(k), dict(rec, complete=False)), "partial")
        self.assertEqual(c.commit(k, c.begin(k), dict(rec, sourceRev=5), fail=True), "failed")
        self.assertEqual(c.reclaim(q, flags, fail=True), "failed")
        self.assertEqual(c.committed[k], rec)
        old = c.begin(k)
        self.assertEqual(c.reclaim(q, flags), "committed")
        self.assertEqual(c.commit(k, old, rec), "obsolete")
        self.assertFalse(c.ram or c.committed)

    async def test_20way_merge_and_single_cancel(self):
        c = WriteFenceCoordinator()
        q = {k: "-" for k in CONTRACT["requestKey"]}
        q.update(domain="bars", subject="CN.XSHG.600000", purpose="display", partition="公共", revision="r3", scope="CN", schema="1")
        calls = 0
        gate = asyncio.Event()

        async def get():
            nonlocal calls
            calls += 1
            await gate.wait()
            return dict(marketTime=1, sourceRev=1, complete=True)

        jobs = [asyncio.create_task(c.refresh(q, get)) for _ in range(20)]
        await asyncio.sleep(0)
        jobs[0].cancel()
        gate.set()
        self.assertEqual(await asyncio.gather(*jobs[1:]), ["committed"] * 19)
        self.assertEqual(calls, 1)
        await c.refresh(dict(q, variant="other"), get)
        self.assertEqual(calls, 2)
        with self.assertRaises(ValueError):
            await c.refresh(dict(q, domain="account"), get)


if __name__ == "__main__":
    unittest.main(verbosity=2)
