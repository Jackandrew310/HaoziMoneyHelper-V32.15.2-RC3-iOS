/* ============================================================================
 * Haozi Money Helper v32.5.0 — Unified Leader Discovery Engine (Windows + iOS)
 * Byte-identical across Windows (_internal/static) and iOS (WebAssets).
 * Drives 4 natural touchpoints from one v32.4.0+ Dynamic Top-12% Core Pool:
 *   A. Today Page: "今日真龙头" compact Top-6 card + slide-out Top-30 drawer
 *   B. Quote Page: Always-visible 3-state "龙头体检 · 一键换强" bar
 *   C. Watchlist : Minimalist Champagne Gold "龙" badge + "真龙头优先" toggle
 *   D. Holdings  : Silent "核心领涨" / "同类有更强龙头 ›" popover
 * ============================================================================ */
(function (global) {
  "use strict";

  const IS_IOS = Boolean(
    typeof window !== "undefined" && (
      window.HAOZI_IS_IOS ||
      window.HaoziNative ||
      (typeof document !== "undefined" && document.getElementById("watchGrpBar"))
    )
  );
  const LS_KEY = "hz_t8b_peer_bundle_v1";
  const LS_WL_PRIOR_KEY = "hz_v325_wl_leader_first";
  const MAX_AGE_MS = 14 * 86400 * 1000;
  const BAD_INDUSTRIES = new Set(["", "未知", "其他", "综合", "--", "N/A", "暂无", "未分类"]);

  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function normCode6(raw) {
    const s = String(raw == null ? "" : raw).trim();
    if (!s) return "";
    const tail = s.includes(".") ? s.split(".").pop() : s;
    const digits = tail.replace(/\D/g, "");
    return digits.length === 6 ? digits : "";
  }

  function code6ToSecid(c6) {
    const c = normCode6(c6);
    if (!c) return "";
    return (c.startsWith("6") || c.startsWith("9")) ? ("1." + c) : ("0." + c);
  }

  /**
   * Strict A-share individual stock whitelist (Mainboard + ChiNext + STAR).
   * Explicitly excludes ETFs (51xxxx, 56xxxx, 58xxxx, 15xxxx, 16xxxx), indices
   * (1.000xxx, 0.399xxx), bonds (11xxxx, 12xxxx), HK/US/crypto.
   */
  function isAShareStock(secidOrCode) {
    const s = String(secidOrCode == null ? "" : secidOrCode).trim();
    if (!s) return false;
    if (/^(crypto|us|hk|105|106|107|116|124)\./i.test(s)) return false;
    if (/^(1\.000|0\.399|1\.88|0\.89)/.test(s)) return false;
    if (s.includes(".")) {
      return /^(0\.(00|30)|1\.(60|68))\d{4}$/.test(s);
    }
    return /^(00|30|60|68)\d{4}$/.test(s);
  }

  function boardOfCode(c6) {
    const c = normCode6(c6);
    return (c.startsWith("30") || c.startsWith("68")) ? "20cm" : "10cm";
  }

  function fmtDateShort(dt) {
    const s = String(dt || "").trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s.slice(5);
    return s;
  }

  function fmtPctSigned(v, dec) {
    const n = Number(v);
    if (!Number.isFinite(n)) return "--";
    const d = dec == null ? 1 : dec;
    return (n >= 0 ? "+" : "") + n.toFixed(d) + "%";
  }

  function cleanSectorLeaders(leaders) {
    const map = new Map();
    for (const it of (leaders || [])) {
      const ind = String((it && it.industry) || "").trim();
      if (!ind || BAD_INDUSTRIES.has(ind)) continue;
      if (!map.has(ind)) map.set(ind, []);
      map.get(ind).push(it);
    }
    const out = [];
    for (const [industry, arr] of map.entries()) {
      if (arr.length < 2) continue;
      arr.sort((a, b) => Number(b.score || 0) - Number(a.score || 0));
      const top3 = arr.slice(0, 3);
      const avgScore = top3.reduce((acc, x) => acc + Number(x.score || 0), 0) / top3.length;
      out.push({
        industry,
        count: arr.length,
        avg_score: Number(avgScore.toFixed(1)),
        rank_weight: Number((arr.length * avgScore).toFixed(1)),
        leaders: top3,
      });
    }
    out.sort((a, b) => b.rank_weight - a.rank_weight || b.count - a.count);
    return out.slice(0, 8);
  }

  function synthesizeFromLegacyBundle(parsed) {
    const itemsObj = (parsed && parsed.items && typeof parsed.items === "object") ? parsed.items : {};
    const qualified = [];
    const coreSet = [];
    for (const [k, d] of Object.entries(itemsObj)) {
      if (!d || typeof d !== "object") continue;
      const c6 = normCode6(d.code || d.secid || k);
      if (!c6 || !isAShareStock(d.secid || code6ToSecid(c6))) continue;
      if (d.qualified) {
        coreSet.push(c6);
        const sc = d.stretched_score != null ? Number(d.stretched_score) : Number(d.t8b_score_pct || 0);
        qualified.push({
          secid: d.secid || code6ToSecid(c6),
          code: c6,
          name: d.name || c6,
          board: boardOfCode(c6),
          industry: String(d.industry || "").trim(),
          score: Number(sc.toFixed(1)),
          prox250_pct: Number(Number(d.prox250_pct || 0).toFixed(1)),
          r10_pct: Number(Number(d.r10_pct || 0).toFixed(1)),
          r60_pct: Number(Number(d.r60_pct || 0).toFixed(1)),
          amt20_yi: Number(Number(d.amt20_yi || 0).toFixed(1)),
          chase_warn: Boolean(d.chase_warn),
        });
      }
    }
    qualified.sort((a, b) => b.score - a.score || b.r60_pct - a.r60_pct);
    qualified.forEach((x, idx) => { x.rank = idx + 1; });
    return {
      ok: true,
      ready: qualified.length > 0,
      building: false,
      source: "legacy_bundle",
      snapshot_date: String(parsed.snapshot_date || ""),
      eff_amt_thr: Number(parsed.eff_amt_thr || 0),
      universe_count: Number(parsed.universe_count || Object.keys(itemsObj).length),
      qualified_total: Number(parsed.qualified_total || qualified.length),
      core_secids: qualified.map((x) => x.code),
      top_leaders: qualified.slice(0, 30),
      sector_leaders: cleanSectorLeaders(qualified),
      items: itemsObj,
    };
  }

  function buildOfflineLocalFallback() {
    const out = [];
    const seen = new Set();
    const pushCand = (raw, rankIdx) => {
      if (!raw || typeof raw !== "object") return;
      const c6 = normCode6(raw.code || raw.secid);
      const sid = raw.secid || code6ToSecid(c6);
      if (!c6 || seen.has(c6) || !isAShareStock(sid)) return;
      seen.add(c6);
      const sc = Number(raw.score ?? raw.stretched_score ?? raw.bull_score_v2 ?? raw.t8b_score_pct ?? 0);
      const r10 = Number(raw.r10_pct ?? raw.chg_10d ?? raw.pct_chg ?? 0);
      const r60 = Number(raw.r60_pct ?? raw.chg_60d ?? 0);
      const amt = Number(raw.amt20_yi ?? (raw.amt20 ? Number(raw.amt20) / 1e8 : 0));
      out.push({
        secid: sid,
        code: c6,
        name: String(raw.name || c6),
        board: boardOfCode(c6),
        industry: String(raw.industry || raw.sector || "").trim(),
        rank: rankIdx + 1,
        score: Number((Number.isFinite(sc) ? sc : 0).toFixed(1)),
        prox250_pct: Number(Number(raw.prox250_pct || 0).toFixed(1)),
        r10_pct: Number((Number.isFinite(r10) ? r10 : 0).toFixed(1)),
        r60_pct: Number((Number.isFinite(r60) ? r60 : 0).toFixed(1)),
        amt20_yi: Number((Number.isFinite(amt) ? amt : 0).toFixed(1)),
        chase_warn: Boolean(raw.chase_warn || (r10 >= (boardOfCode(c6) === "20cm" ? 28 : 18))),
      });
    };

    try {
      const td = (typeof window !== "undefined") ? (window.__hzLastTodayData || (window.HaoziV15UI && window.HaoziV15UI._lastToday)) : null;
      const u1 = td && (td.u1_portfolio || td);
      const cands = (u1 && Array.isArray(u1.candidates)) ? u1.candidates : [];
      cands.forEach((c, i) => pushCand(c, i));
    } catch (_) {}

    if (!out.length && typeof localStorage !== "undefined") {
      try {
        const wlRaw = localStorage.getItem("hz_watchlist");
        const wl = wlRaw ? JSON.parse(wlRaw) : [];
        if (Array.isArray(wl)) {
          wl.forEach((w, i) => pushCand(w, i));
        }
      } catch (_) {}
    }

    out.sort((a, b) => b.score - a.score || b.r60_pct - a.r60_pct);
    out.forEach((x, idx) => { x.rank = idx + 1; });
    const fbItems = {};
    out.slice(0, 80).forEach((x) => {
      const sameInd = x.industry
        ? out.filter((p) => p.code !== x.code && p.industry === x.industry).slice(0, 3)
        : [];
      const peers = (sameInd.length ? sameInd : out.filter((p) => p.code !== x.code).slice(0, 3)).map((p) => ({
        secid: p.secid, code: p.code, name: p.name, industry: p.industry,
        stretched_score: p.score, r10_pct: p.r10_pct, r60_pct: p.r60_pct,
        amt20_yi: p.amt20_yi, prox250_pct: p.prox250_pct,
      }));
      fbItems[x.code] = {
        secid: x.secid, code: x.code, name: x.name, industry: x.industry,
        qualified: false, has_leader: false,
        stretched_score: x.score, t8b_score_pct: x.score,
        prox250_pct: x.prox250_pct, r10_pct: x.r10_pct, chase_warn: x.chase_warn,
        tier_label: "待计算",
        miss_reason: "未取得正式行情评分", peers: [],
      };
    });

    return {
      ok: true,
      ready: out.length > 0,
      building: false,
      source: "local_pool",
      snapshot_date: "",
      eff_amt_thr: 0,
      universe_count: out.length,
      qualified_total: 0,
      core_secids: [],
      top_leaders: [],
      sector_leaders: [],
      items: fbItems,
    };
  }

  function readIosLocalBundle() {
    if (typeof localStorage === "undefined") return null;
    try {
      const raw = localStorage.getItem(LS_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object") return null;
      const ts = Number(parsed.ts || 0);
      if (ts > 0 && (Date.now() - ts) > MAX_AGE_MS) return null;
      if (parsed.snapshot_date && /^\d{4}-\d{2}-\d{2}$/.test(parsed.snapshot_date)) {
        const snapMs = Date.parse(parsed.snapshot_date + "T00:00:00Z");
        if (Number.isFinite(snapMs) && (Date.now() - snapMs) > MAX_AGE_MS) return null;
      }
      if (Array.isArray(parsed.top_leaders) && parsed.top_leaders.length > 0) {
        return {
          ok: true,
          ready: true,
          building: false,
          source: "lan_sync",
          snapshot_date: String(parsed.snapshot_date || ""),
          eff_amt_thr: Number(parsed.eff_amt_thr || 0),
          universe_count: Number(parsed.universe_count || 0),
          qualified_total: Number(parsed.qualified_total || parsed.top_leaders.length),
          core_secids: Array.isArray(parsed.core_secids) ? parsed.core_secids : parsed.top_leaders.map((x) => normCode6(x.code || x.secid)).filter(Boolean),
          top_leaders: parsed.top_leaders,
          all_leaders: Array.isArray(parsed.all_leaders)?parsed.all_leaders:parsed.top_leaders,
          sector_leaders: Array.isArray(parsed.sector_leaders) && parsed.sector_leaders.length ? parsed.sector_leaders : cleanSectorLeaders(parsed.top_leaders),
          items: (parsed.items && typeof parsed.items === "object") ? parsed.items : {},
        };
      }
      if (parsed.items && typeof parsed.items === "object" && Object.keys(parsed.items).length > 0) {
        return synthesizeFromLegacyBundle(parsed);
      }
    } catch (_) {}
    return null;
  }

  // ---- Internal Singleton State ----
  const state = {
    snap: null,
    loading: false,
    lastFetchTs: 0,
    boardFilter: "all",       // all | 20cm | 10cm
    drawerOpen: false,
    drawerGroupBy: "rank",    // rank | sector
    drawerNoChase: false,
    drawerNoRisk: false,
    riskLoading: false,
    riskMap: Object.create(null), // code6 -> { has_high_risk_ann, label }
    wlLeaderFirst: false,
    todayMountEl: null,
  };

  try {
    if (typeof localStorage !== "undefined") {
      state.wlLeaderFirst = localStorage.getItem(LS_WL_PRIOR_KEY) === "1";
    }
  } catch (_) {}

  function indexSnap(snap) {
    if (!snap || typeof snap !== "object") return snap;
    const rankMap = Object.create(null);
    const coreSet = new Set();
    (snap.core_secids || []).forEach((c, idx) => {
      const c6 = normCode6(c);
      if (c6 && snap.source !== "local_pool") {
        coreSet.add(c6);
        rankMap[c6] = idx + 1;
      }
    });
    (snap.top_leaders || []).forEach((it, idx) => {
      const c6 = normCode6(it.code || it.secid);
      if (c6 && snap.source !== "local_pool") {
        coreSet.add(c6);
        rankMap[c6] = Number(it.rank || (idx + 1));
      }
    });
    snap._coreSet = coreSet;
    snap._rankMap = rankMap;
    return snap;
  }

  function getCachedSnapshot() {
    if (state.snap && (state.snap.ready || state.snap.building)) return state.snap;
    if (IS_IOS) {
      const lan = readIosLocalBundle();
      if (lan) {
        state.snap = indexSnap(lan);
        return state.snap;
      }
      const loc = buildOfflineLocalFallback();
      state.snap = indexSnap(loc);
      return state.snap;
    }
    return state.snap;
  }

  async function fetchSnapshot(opts) {
    const o = opts || {};
    if (IS_IOS) {
      if (o.refresh && !o._skipLanSync && window.HaoziLanAutoSync) {
        const syncFn = typeof window.HaoziLanAutoSync.syncAllNow === "function"
          ? window.HaoziLanAutoSync.syncAllNow
          : (typeof window.HaoziLanAutoSync.syncNow === "function" ? window.HaoziLanAutoSync.syncNow : null);
        if (syncFn) {
          try { await syncFn({ forceScan: false }); } catch (_) {}
        }
      }
      let merged = readIosLocalBundle();
      const reqC6 = o.secid ? normCode6(o.secid) : "";
      const needLocalApi = !merged || !merged.ready || (reqC6 && !(merged.items && merged.items[reqC6]));
      if (needLocalApi) {
        try {
          const params = [];
          if (o.refresh) params.push("refresh=1");
          if (o.secid) params.push("secid=" + encodeURIComponent(String(o.secid)));
          const apiUrl = "/api/leaders/today" + (params.length ? ("?" + params.join("&")) : "");
          let localData = null;
          if (typeof window.__haoziApi === "function") {
            localData = await window.__haoziApi(apiUrl);
          } else {
            const rLoc = await fetch(apiUrl, { cache: "no-store" });
            if (rLoc && rLoc.ok) localData = await rLoc.json();
          }
          if (localData && localData.ok) {
            if (merged && merged.ready) {
              merged.items = Object.assign({}, localData.items || {}, merged.items || {});
              if ((!merged.top_leaders || !merged.top_leaders.length) && Array.isArray(localData.top_leaders)) {
                merged.top_leaders = localData.top_leaders;
              }
            } else if (localData.ready || (localData.items && Object.keys(localData.items).length > 0)) {
              merged = Object.assign({ source: "local_engine" }, localData);
            }
          }
        } catch (_) {}
      }
      state.snap = indexSnap(merged || buildOfflineLocalFallback());
      state.lastFetchTs = Date.now();
      notifyUpdated();
      return state.snap;
    }

    if (state.loading && !o.refresh) return state.snap;
    if (!o.refresh && state.snap && state.snap.ready && (Date.now() - state.lastFetchTs) < 25000) {
      return state.snap;
    }
    state.loading = true;
    try {
      const params = [];
      if (o.refresh) params.push("refresh=1");
      if (o.secid) params.push("secid=" + encodeURIComponent(String(o.secid)));
      const qs = params.length ? ("?" + params.join("&")) : "";
      const resp = await fetch("/api/leaders/today" + qs, { cache: "no-store" });
      if (resp.ok) {
        const data = await resp.json();
        if (data && data.ok) {
          state.snap = indexSnap(data);
          state.lastFetchTs = Date.now();
          if (data.building && (Number(o._retry || 0) < 4)) {
            setTimeout(() => { fetchSnapshot({ refresh: false, secid: o.secid || "", _retry: Number(o._retry || 0) + 1 }); }, 2200);
          }
          notifyUpdated();
          return state.snap;
        }
      }
    } catch (_) {
      // Graceful fallback when running against an older backend
    } finally {
      state.loading = false;
    }
    if (!state.snap || !state.snap.ready) {
      state.snap = indexSnap(buildOfflineLocalFallback());
      notifyUpdated();
    }
    return state.snap;
  }

  async function fetchRiskFlagsForLeaders(leaders) {
    if (IS_IOS) return false;
    const sids = (leaders || []).map((x) => x.secid || code6ToSecid(x.code)).filter(Boolean);
    if (!sids.length) return false;
    const missing = sids.filter((sid) => !(normCode6(sid) in state.riskMap));
    if (!missing.length) return true;
    state.riskLoading = true;
    renderDrawerContent();
    try {
      const CHUNK_SIZE = 35;
      let anyOk = false;
      for (let off = 0; off < missing.length; off += CHUNK_SIZE) {
        const chunk = missing.slice(off, off + CHUNK_SIZE);
        const url = "/api/purify/rank_pool?secids=" + encodeURIComponent(chunk.join(","));
        const r = await fetch(url, { cache: "no-store" });
        if (r.ok) {
          anyOk = true;
          const d = await r.json();
          const bySid = (d && d.by_secid && typeof d.by_secid === "object") ? d.by_secid : {};
          for (const sid of chunk) {
            const c6 = normCode6(sid);
            const it = bySid[sid] || null;
            state.riskMap[c6] = {
              has_high_risk_ann: Boolean(it && it.has_high_risk_ann),
              verified: Boolean(it),
              label: (it && it.risk_label) ? String(it.risk_label) : "",
            };
          }
        }
      }
      if (anyOk) return true;
    } catch (_) {
    } finally {
      state.riskLoading = false;
      renderDrawerContent();
    }
    return false;
  }

  function notifyUpdated() {
    if (state.todayMountEl) renderTodayCard(state.todayMountEl);
    if (state.drawerOpen) renderDrawerContent();
    try {
      ["t8bPeerDiagBar", "iosV325QuoteDiagBar"].forEach((id) => {
        const el = typeof document !== "undefined" ? document.getElementById(id) : null;
        if (el && !el.hidden && el.dataset && el.dataset.hzSecid) {
          renderQuoteDiagBar(el, el.dataset.hzSecid, null);
        }
      });
    } catch (_) {}
    try {
      if (typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent("haozi:leaders-updated", { detail: state.snap }));
      }
    } catch (_) {}
  }

  function jumpToQuote(secid, name, code) {
    const c6 = normCode6(code || secid);
    const sid = secid || code6ToSecid(c6);
    if (!sid) return;
    const dispName = (name && name !== sid) ? name : c6;
    closeDrawer();
    closePopover();
    if (IS_IOS) {
      if (typeof window.__haoziOpenStockInQuote === "function") {
        window.__haoziOpenStockInQuote(sid, dispName);
        return;
      }
      if (typeof window.__haoziSelectStock === "function") {
        window.__haoziSelectStock(sid, dispName);
        return;
      }
      if (typeof window.__haoziSelectSymbol === "function") {
        window.__haoziSelectSymbol(sid, dispName);
        return;
      }
      if (typeof window.__hzIosOpenQuote === "function") {
        window.__hzIosOpenQuote(sid, dispName);
        return;
      }
      if (window.HaoziV15UI && typeof window.HaoziV15UI.openQuote === "function") {
        window.HaoziV15UI.openQuote(sid, dispName);
        return;
      }
      const fake = document.querySelector(`[data-v15-open="${sid}"]`);
      if (fake) { fake.click(); return; }
      if (typeof window.selectSymbol === "function") {
        window.selectSymbol({ secid: sid, code: c6, name: dispName });
      }
      return;
    }
    // Windows: switch to quote/analysis page first, then call real exported selector
    if (typeof window.__v1022SetPage === "function") {
      try { window.__v1022SetPage("analysis"); } catch (_) {}
    } else if (typeof window.setPage === "function") {
      try { window.setPage("analysis"); } catch (_) {}
    }
    if (typeof window.__haoziSelectSymbol === "function") {
      window.__haoziSelectSymbol(sid, dispName);
      return;
    }
    if (typeof window.selectSecurity === "function") {
      window.selectSecurity(sid, dispName);
      return;
    }
    if (typeof window.__haoziOpenStockInQuote === "function") {
      window.__haoziOpenStockInQuote(sid, dispName);
      return;
    }
    if (typeof window.selectSymbol === "function") {
      window.selectSymbol({ secid: sid, code: c6, name: dispName });
      return;
    }
    const wlMatch = document.querySelector(`#watchlist [data-secid="${sid}"]`);
    if (wlMatch) { wlMatch.click(); return; }
  }

  async function quickAddWatchlist(secid, name, code, btnEl) {
    const c6 = normCode6(code || secid);
    const sid = secid || code6ToSecid(c6);
    if (!sid) return;
    try {
      if (IS_IOS) {
        if (typeof window.addWatchlistItem === "function") {
          await window.addWatchlistItem({ secid: sid, code: c6, name: name || c6 });
        } else if (typeof localStorage !== "undefined") {
          const raw = localStorage.getItem("hz_watchlist");
          const arr = raw ? JSON.parse(raw) : [];
          if (Array.isArray(arr) && !arr.some((x) => normCode6(x.secid || x.code) === c6)) {
            arr.unshift({ secid: sid, code: c6, name: name || c6 });
            localStorage.setItem("hz_watchlist", JSON.stringify(arr));
            if (typeof window.__v1020RerenderWatchlist === "function") window.__v1020RerenderWatchlist();
          }
        }
      } else {
        await fetch("/api/watchlist", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ secid: sid, code: c6, name: name || c6 }),
        });
        if (typeof window.refreshWatchlistSilently === "function") window.refreshWatchlistSilently();
      }
      if (btnEl) {
        btnEl.textContent = "已加";
        btnEl.disabled = true;
        btnEl.classList.add("is-added");
      }
    } catch (_) {}
  }

  function filterLeadersList(list, board, noChase, noRisk) {
    return (list || []).filter((it) => {
      if (!it) return false;
      if (board === "20cm" && it.board !== "20cm") return false;
      if (board === "10cm" && it.board !== "10cm") return false;
      if (noChase && it.chase_warn) return false;
      if (noRisk) {
        const c6 = normCode6(it.code || it.secid);
        if (!state.riskMap[c6] || !state.riskMap[c6].verified || state.riskMap[c6].has_high_risk_ann) return false;
      }
      return true;
    });
  }

  /* ==========================================================================
   * TOUCHPOINT A: Today Page "今日真龙头" Unified Card + Top-30 Slide-Out Drawer
   * ========================================================================== */
  function buildMetaSubtitle(snap) {
    if (!snap) return "正在加载核心池快照…";
    if (snap.building) return "正在计算全市场核心池快照…";
    if (snap.source === "local_pool") {
      return snap.ready ? `本地关注 ${snap.universe_count} 只 · 龙头资格待同步` : "暂无全市场快照 · 点击同步或刷新";
    }
    const dt = fmtDateShort(snap.snapshot_date);
    const thr = Number(snap.eff_amt_thr || 0);
    const parts = [];
    if (dt) parts.push(`基准 ${dt} 收盘`);
    parts.push(thr > 0 ? `流动性门槛 ≥${thr.toFixed(1)}亿` : "流动性门槛待计算");
    return parts.join(" · ");
  }

  function renderTodayCard(containerEl) {
    if (!containerEl) return;
    state.todayMountEl = containerEl;
    const snap = getCachedSnapshot();
    const allTop = (snap && Array.isArray(snap.all_leaders || snap.top_leaders)) ? (snap.all_leaders || snap.top_leaders) : [];
    const filtered = filterLeadersList(allTop, state.boardFilter, false, false);
    const top6 = filtered.slice(0, 6);
    const subText = buildMetaSubtitle(snap);

    const cardsHtml = top6.length
      ? `<div class="hz-ldr-grid">${top6.map((it) => {
          const r10Cls = Number(it.r10_pct) >= 0 ? "is-up" : "is-down";
          const hotBadge = it.chase_warn ? `<span class="hz-ldr-hot">偏热</span>` : "";
          const amtTxt = Number(it.amt20_yi) > 0 ? `日均 ${Number(it.amt20_yi).toFixed(1)}亿` : (it.industry ? esc(it.industry) : "核心池");
          return `
            <button type="button" class="hz-ldr-tile" data-hz-ldr-jump="${esc(it.secid)}" data-hz-ldr-code="${esc(it.code)}" data-hz-ldr-name="${esc(it.name)}">
              <div class="hz-ldr-tile-top">
                <span class="hz-ldr-rank">#${Number(it.rank || 0)}</span>
                <span class="hz-ldr-name">${esc(it.name || it.code)}</span>
                <span class="hz-ldr-board is-${esc(it.board || "10cm")}">${esc(it.board || "10cm")}</span>
              </div>
              <div class="hz-ldr-tile-mid">
                <span class="hz-ldr-score">强 <b>${Number(it.score || 0).toFixed(1)}</b></span>
                <span class="hz-ldr-r10 ${r10Cls}">10日 ${fmtPctSigned(it.r10_pct, 1)}</span>
                ${hotBadge}
              </div>
              <div class="hz-ldr-tile-foot">
                <span>${esc(it.code)}</span>
                <span>${amtTxt}</span>
              </div>
            </button>`;
        }).join("")}</div>`
      : `<div class="hz-ldr-empty">
          <span>${snap && snap.building ? "正在后台构建全市场核心池快照，请稍候…" : (state.boardFilter !== "all" ? `当前 ${esc(state.boardFilter)} 板块暂无入池龙头` : "尚未生成今日核心池龙头快照")}</span>
          <button type="button" class="hz-ldr-action-btn" data-hz-ldr-refresh="1">${IS_IOS ? "局域网同步 PC" : "一键刷新核心池"}</button>
        </div>`;

    containerEl.innerHTML = `
      <section class="hz-ldr-card" aria-label="今日真龙头">
        <div class="hz-ldr-head">
          <div class="hz-ldr-title-wrap">
            <span class="hz-ldr-pulse" aria-hidden="true"></span>
            <h3 class="hz-ldr-title">今日真龙头</h3>
            <span class="hz-ldr-sub">${esc(subText)}</span>
            <button type="button" class="hz-ldr-icon-btn" data-hz-ldr-refresh="1" title="刷新核心池龙头快照" aria-label="刷新核心池龙头快照">↻</button>
          </div>
          <div class="hz-ldr-controls">
            <div class="hz-ldr-seg" role="tablist" aria-label="板块筛选">
              <button type="button" class="hz-ldr-seg-btn${state.boardFilter === "all" ? " active" : ""}" data-hz-ldr-board="all">全部</button>
              <button type="button" class="hz-ldr-seg-btn${state.boardFilter === "20cm" ? " active" : ""}" data-hz-ldr-board="20cm">20cm</button>
              <button type="button" class="hz-ldr-seg-btn${state.boardFilter === "10cm" ? " active" : ""}" data-hz-ldr-board="10cm">10cm</button>
            </div>
            <button type="button" class="hz-ldr-expand-btn" data-hz-ldr-drawer="1">展开全榜 (${allTop.length}) ›</button>
          </div>
        </div>
        ${cardsHtml}
      </section>`;

    containerEl.querySelectorAll("[data-hz-ldr-board]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.boardFilter = btn.getAttribute("data-hz-ldr-board") || "all";
        renderTodayCard(containerEl);
      });
    });
    containerEl.querySelectorAll("[data-hz-ldr-refresh]").forEach((btn) => {
      btn.addEventListener("click", () => {
        btn.disabled = true;
        fetchSnapshot({ refresh: true }).finally(() => { btn.disabled = false; });
      });
    });
    containerEl.querySelectorAll("[data-hz-ldr-drawer]").forEach((btn) => {
      btn.addEventListener("click", openDrawer);
    });
    containerEl.querySelectorAll("[data-hz-ldr-jump]").forEach((btn) => {
      btn.addEventListener("click", () => {
        jumpToQuote(
          btn.getAttribute("data-hz-ldr-jump"),
          btn.getAttribute("data-hz-ldr-name"),
          btn.getAttribute("data-hz-ldr-code")
        );
      });
    });
  }

  function mountTodayCard(containerEl) {
    if (!containerEl) return;
    renderTodayCard(containerEl);
    fetchSnapshot({ refresh: false });
  }

  function ensureDrawerDom() {
    let mask = document.getElementById("hzLdrDrawerMask");
    if (mask) return mask;
    mask = document.createElement("div");
    mask.id = "hzLdrDrawerMask";
    mask.className = "hz-ldr-drawer-mask";
    mask.hidden = true;
    mask.innerHTML = `
      <div class="hz-ldr-drawer" role="dialog" aria-modal="true" aria-label="今日真龙头全榜">
        <div class="hz-ldr-drawer-hd">
          <div class="hz-ldr-title-wrap">
            <span class="hz-ldr-pulse" aria-hidden="true"></span>
            <strong class="hz-ldr-drawer-title">全市场真龙头榜</strong>
            <span id="hzLdrDrawerSub" class="hz-ldr-sub"></span>
          </div>
          <button type="button" class="hz-ldr-close-btn" id="hzLdrDrawerClose" aria-label="关闭">✕</button>
        </div>
        <div class="hz-ldr-drawer-bar" id="hzLdrDrawerBar"></div>
        <div class="hz-ldr-drawer-body" id="hzLdrDrawerBody"></div>
      </div>`;
    document.body.appendChild(mask);
    mask.addEventListener("click", (ev) => {
      if (ev.target === mask) closeDrawer();
    });
    mask.querySelector("#hzLdrDrawerClose").addEventListener("click", closeDrawer);
    return mask;
  }

  function openDrawer() {
    const mask = ensureDrawerDom();
    state.drawerOpen = true;
    mask.hidden = false;
    requestAnimationFrame(() => mask.classList.add("is-open"));
    renderDrawerContent();
    if (!state.snap || !state.snap.ready) fetchSnapshot({ refresh: false });
  }

  function closeDrawer() {
    const mask = document.getElementById("hzLdrDrawerMask");
    state.drawerOpen = false;
    if (!mask) return;
    mask.classList.remove("is-open");
    setTimeout(() => { if (!state.drawerOpen) mask.hidden = true; }, 180);
  }

  function renderDrawerContent() {
    const mask = document.getElementById("hzLdrDrawerMask");
    if (!mask || !state.drawerOpen) return;
    const snap = getCachedSnapshot();
    const subEl = mask.querySelector("#hzLdrDrawerSub");
    const barEl = mask.querySelector("#hzLdrDrawerBar");
    const bodyEl = mask.querySelector("#hzLdrDrawerBody");
    if (subEl) subEl.textContent = buildMetaSubtitle(snap);

    const riskDisabled = IS_IOS;
    const riskTitle = riskDisabled ? "公告排雷需在电脑端或联网实时检测" : "隐藏近7天有减持/预亏/问询/停牌公告的标的";

    barEl.innerHTML = `
      <div class="hz-ldr-seg">
        <button type="button" class="hz-ldr-seg-btn${state.boardFilter === "all" ? " active" : ""}" data-d-board="all">全部</button>
        <button type="button" class="hz-ldr-seg-btn${state.boardFilter === "20cm" ? " active" : ""}" data-d-board="20cm">20cm</button>
        <button type="button" class="hz-ldr-seg-btn${state.boardFilter === "10cm" ? " active" : ""}" data-d-board="10cm">10cm</button>
      </div>
      <div class="hz-ldr-toggles">
        <button type="button" class="hz-ldr-pill${state.drawerGroupBy === "sector" ? " active" : ""}" data-d-toggle="sector">按主线聚合</button>
        <button type="button" class="hz-ldr-pill${state.drawerNoChase ? " active" : ""}" data-d-toggle="nochase">去追高</button>
        <button type="button" class="hz-ldr-pill${state.drawerNoRisk ? " active" : ""}${riskDisabled ? " is-disabled" : ""}" data-d-toggle="norisk" title="${esc(riskTitle)}"${riskDisabled ? " disabled" : ""}>${state.riskLoading ? "排雷中…" : "排雷"}</button>
      </div>`;

    barEl.querySelectorAll("[data-d-board]").forEach((b) => {
      b.addEventListener("click", () => {
        state.boardFilter = b.getAttribute("data-d-board") || "all";
        if (state.todayMountEl) renderTodayCard(state.todayMountEl);
        renderDrawerContent();
      });
    });
    barEl.querySelectorAll("[data-d-toggle]").forEach((b) => {
      b.addEventListener("click", () => {
        const t = b.getAttribute("data-d-toggle");
        if (t === "sector") {
          state.drawerGroupBy = state.drawerGroupBy === "sector" ? "rank" : "sector";
          renderDrawerContent();
        } else if (t === "nochase") {
          state.drawerNoChase = !state.drawerNoChase;
          renderDrawerContent();
        } else if (t === "norisk" && !riskDisabled) {
          state.drawerNoRisk = !state.drawerNoRisk;
          const _riskTargets = (snap && Array.isArray(snap.all_leaders) && snap.all_leaders.length) ? snap.all_leaders : (snap && snap.top_leaders);
          if (state.drawerNoRisk && _riskTargets && _riskTargets.length) {
            fetchRiskFlagsForLeaders(_riskTargets);
          }
          renderDrawerContent();
        }
      });
    });

    const allTop = (snap && Array.isArray(snap.all_leaders || snap.top_leaders)) ? (snap.all_leaders || snap.top_leaders) : [];
    const filtered = filterLeadersList(allTop, state.boardFilter, state.drawerNoChase, state.drawerNoRisk);

    const rowHtml = (it) => {
      const r10Cls = Number(it.r10_pct) >= 0 ? "is-up" : "is-down";
      const hotHtml = it.chase_warn ? `<span class="hz-ldr-hot">偏热</span>` : "";
      const indHtml = (it.industry && !BAD_INDUSTRIES.has(it.industry)) ? `<span class="hz-ldr-ind">${esc(it.industry)}</span>` : "";
      return `
        <div class="hz-ldr-row" data-hz-ldr-jump="${esc(it.secid)}" data-hz-ldr-code="${esc(it.code)}" data-hz-ldr-name="${esc(it.name)}">
          <span class="hz-ldr-rank">#${Number(it.rank || 0)}</span>
          <div class="hz-ldr-row-main">
            <div class="hz-ldr-row-l1">
              <strong class="hz-ldr-name">${esc(it.name || it.code)}</strong>
              <span class="hz-ldr-code">${esc(it.code)}</span>
              <span class="hz-ldr-board is-${esc(it.board || "10cm")}">${esc(it.board || "10cm")}</span>
              ${indHtml}
              ${hotHtml}
            </div>
            <div class="hz-ldr-row-l2">
              <span>强势 <b>${Number(it.score || 0).toFixed(1)}</b></span>
              <span>年内 ${Number(it.prox250_pct || 0).toFixed(0)}%</span>
              <span class="${r10Cls}">10日 ${fmtPctSigned(it.r10_pct, 1)}</span>
              <span>日均 ${Number(it.amt20_yi || 0).toFixed(1)}亿</span>
            </div>
          </div>
          <button type="button" class="hz-ldr-add-btn" data-hz-ldr-add="${esc(it.secid)}" data-hz-ldr-code="${esc(it.code)}" data-hz-ldr-name="${esc(it.name)}" title="加入自选">+自选</button>
        </div>`;
    };

    if (!filtered.length) {
      bodyEl.innerHTML = `<div class="hz-ldr-empty"><span>当前筛选条件下暂无符合的真龙头</span></div>`;
    } else if (state.drawerGroupBy === "sector") {
      const sectors = cleanSectorLeaders(filtered);
      if (!sectors.length) {
        bodyEl.innerHTML = `<div class="hz-ldr-empty"><span>当前筛选下暂无 ≥2 只龙头聚集的主线行业（可切回综合排名查看全部 ${filtered.length} 只）</span></div>`;
      } else {
        bodyEl.innerHTML = sectors.map((sec, idx) => `
          <div class="hz-ldr-sector-blk">
            <div class="hz-ldr-sector-hd">
              <span class="hz-ldr-sector-rk">主线 #${idx + 1}</span>
              <strong>${esc(sec.industry)}</strong>
              <span class="hz-ldr-sector-meta">${sec.count} 只真龙头 · 均分 ${sec.avg_score}</span>
            </div>
            ${sec.leaders.map(rowHtml).join("")}
          </div>`).join("");
      }
    } else {
      bodyEl.innerHTML = filtered.map(rowHtml).join("");
    }

    bodyEl.querySelectorAll("[data-hz-ldr-add]").forEach((btn) => {
      btn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        quickAddWatchlist(
          btn.getAttribute("data-hz-ldr-add"),
          btn.getAttribute("data-hz-ldr-name"),
          btn.getAttribute("data-hz-ldr-code"),
          btn
        );
      });
    });
    bodyEl.querySelectorAll("[data-hz-ldr-jump]").forEach((row) => {
      row.addEventListener("click", () => {
        jumpToQuote(
          row.getAttribute("data-hz-ldr-jump"),
          row.getAttribute("data-hz-ldr-name"),
          row.getAttribute("data-hz-ldr-code")
        );
      });
    });
  }

  /* ==========================================================================
   * TOUCHPOINT B: Quote Page Always-Visible 3-State "龙头体检 · 一键换强" Bar
   * ========================================================================== */
  function buildQuoteDiagHtml(secid, diagObj) {
    if (!isAShareStock(secid)) return "";
    const snap = getCachedSnapshot();
    const c6 = normCode6(secid);
    let d = (diagObj && typeof diagObj === "object") ? diagObj : null;
    if (!d && snap && snap.items && snap.items[c6]) {
      d = snap.items[c6];
    }
    if (!d && snap && Array.isArray(snap.top_leaders)) {
      const tlHit = snap.top_leaders.find((x) => x && normCode6(x.secid || x.code) === c6);
      if (tlHit) {
        const tlPeers = snap.top_leaders
          .filter((x) => x && normCode6(x.secid || x.code) !== c6 && (!tlHit.industry || x.industry === tlHit.industry))
          .slice(0, 3);
        d = {
          secid: tlHit.secid || secid, code: c6, name: tlHit.name || c6,
          industry: tlHit.industry || "", qualified: true, has_leader: tlPeers.length > 0,
          stretched_score: tlHit.score, t8b_score_pct: tlHit.score,
          prox250_pct: tlHit.prox250_pct || 0, r10_pct: tlHit.r10_pct || 0,
          chase_warn: Boolean(tlHit.chase_warn), tier_label: "核心池真龙头",
          peers: tlPeers,
        };
      }
    }

    // State 3: No snapshot guidance (never silently hidden for A-share stocks!)
    if (!d) {
      const building = Boolean(snap && snap.building);
      const actHtml = IS_IOS
        ? `<button type="button" class="hz-ldr-mini-btn" data-hz-q-sync="1">同步 PC 全市场</button>
           <button type="button" class="hz-ldr-mini-btn is-ghost" data-hz-q-drawer="1">看本地池快筛</button>`
        : `<button type="button" class="hz-ldr-mini-btn" data-hz-q-refresh="1">${building ? "快照构建中…" : "一键刷新核心池快照"}</button>`;
      return `
        <div class="t8b-peer-left">
          <span class="t8b-tier-pill is-neutral">龙头体检 · 待同步</span>
          <span class="t8b-metric">${building ? "正在后台计算全市场动态前12%核心池…" : "生成核心池快照后即可查看真龙头排位与同类领涨"}</span>
        </div>
        <div class="t8b-peer-right">${actHtml}</div>`;
    }

    const rankNum = (snap && snap._rankMap && snap._rankMap[c6]) ? snap._rankMap[c6] : null;
    const isQual = Boolean(d.qualified);
    const liveTag = d.intraday_live ? "·盘中" : "";
    const r10Num = Number(d.r10_pct || 0);
    const r10Str = fmtPctSigned(r10Num, 1);
    const r10Html = d.chase_warn
      ? `<span class="t8b-chase-warn">近10日 ${r10Str} · 偏热</span>`
      : `<span class="t8b-metric">近10日 <b>${r10Str}</b></span>`;
    const missHtml = (!isQual && d.miss_reason)
      ? `<span class="t8b-sep" aria-hidden="true">·</span><span class="t8b-metric hz-ldr-miss">${esc(d.miss_reason)}</span>`
      : "";

    const pillHtml = isQual
      ? `<span class="t8b-tier-pill is-bull hz-ldr-gold-pill"><span class="hz-ldr-pulse is-sm" aria-hidden="true"></span>核心池真龙头${liveTag}${rankNum ? ` · 第${rankNum}名` : ""}</span>`
      : `<span class="t8b-tier-pill is-neutral">龙头体检${liveTag} · ${esc(d.tier_label || "未入核心池")}</span>`;

    const scVal = Number(isQual && d.stretched_score != null ? d.stretched_score : (d.t8b_score_pct || 0));
    const leftHtml = [
      pillHtml,
      `<span class="t8b-metric">${isQual ? "强势评分" : "综合强度"} <b>${scVal.toFixed(1)}</b></span>`,
      `<span class="t8b-sep" aria-hidden="true">·</span>`,
      `<span class="t8b-metric">年内位置 <b>${Number(d.prox250_pct || 0).toFixed(1)}%</b></span>`,
      `<span class="t8b-sep" aria-hidden="true">·</span>`,
      r10Html,
      missHtml,
    ].join("");

    const peers = Array.isArray(d.peers) ? d.peers.slice(0, 3) : [];
    let rightHtml = "";
    if (d.has_leader && peers.length > 0) {
      const lbl = isQual ? "同主线领涨" : "同类更强真龙头";
      const chips = peers.map((p) => {
        const r60s = fmtPctSigned(p.r60_pct || 0, 0);
        const showNm = (p.name && p.name !== p.code) ? esc(p.name) : esc(p.code);
        const subTxt = (p.name && p.name !== p.code) ? `${esc(p.code)} · ${r60s}` : r60s;
        return `<button type="button" class="t8b-peer-chip" data-t8b-secid="${esc(p.secid)}" data-t8b-code="${esc(p.code)}" data-t8b-name="${esc(p.name || p.code)}" title="点击查看 ${showNm} 行情 · 走势同步度 ${p.corr_pct || 0}% · 日均成交 ${p.amt20_yi || 0}亿 · 年内位置 ${p.prox250_pct || 0}%"><b>${showNm}</b><span class="t8b-peer-chip-sub">${subTxt}</span><span class="t8b-peer-chip-arrow" aria-hidden="true">›</span></button>`;
      }).join("");
      rightHtml = `<span class="t8b-peer-lbl">${lbl}</span>${chips}`;
    } else {
      rightHtml = `<span class="t8b-peer-note">${esc(d.note || (isQual ? "当前已属同方向领涨前排" : "同类暂未出现更强领涨股"))}</span>`;
    }
    return `<div class="t8b-peer-left">${leftHtml}</div><div class="t8b-peer-right">${rightHtml}</div>`;
  }

  function renderQuoteDiagBar(barEl, secid, diagObj) {
    if (!barEl) return;
    if (!isAShareStock(secid)) {
      barEl.hidden = true;
      return;
    }
    barEl.dataset.hzSecid = String(secid || "");
    barEl.innerHTML = buildQuoteDiagHtml(secid, diagObj);
    barEl.hidden = false;
    bindQuoteDiagEvents(barEl);
  }

  function bindQuoteDiagEvents(rootEl) {
    if (!rootEl) return;
    rootEl.querySelectorAll(".t8b-peer-chip").forEach((btn) => {
      btn.addEventListener("click", () => {
        jumpToQuote(
          btn.getAttribute("data-t8b-secid"),
          btn.getAttribute("data-t8b-name"),
          btn.getAttribute("data-t8b-code")
        );
      });
    });
    rootEl.querySelectorAll("[data-hz-q-refresh], [data-hz-q-sync]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const curSid = (rootEl.dataset && rootEl.dataset.hzSecid) || "";
        btn.disabled = true;
        btn.textContent = IS_IOS ? "同步中…" : "刷新中…";
        try {
          let syncRes = null;
          if (IS_IOS && btn.hasAttribute("data-hz-q-sync") && window.HaoziLanAutoSync) {
            const syncFn = typeof window.HaoziLanAutoSync.syncAllNow === "function"
              ? window.HaoziLanAutoSync.syncAllNow
              : (typeof window.HaoziLanAutoSync.syncNow === "function" ? window.HaoziLanAutoSync.syncNow : null);
            if (syncFn) {
              syncRes = await syncFn({ forceScan: false }).catch(() => ({ ok: false }));
            }
          }
          const latestSnap = await fetchSnapshot({ refresh: true, secid: curSid, _skipLanSync: IS_IOS });
          const curC6 = curSid ? normCode6(curSid) : "";
          const hasDiagNow = Boolean(curC6 && latestSnap && latestSnap.items && latestSnap.items[curC6]);
          if (IS_IOS && syncRes && syncRes.ok === false && !hasDiagNow) {
            const toastFn = window.__haoziShowToast || window.__haoziToast || window.showToast;
            if (typeof toastFn === "function") {
              toastFn(syncRes.error || "未连上电脑端（请确认电脑端已开启且在同一 Wi-Fi），可先点“看本地池快筛”");
            }
          }
        } finally {
          if (curSid && rootEl.isConnected) {
            renderQuoteDiagBar(rootEl, curSid, null);
          } else {
            btn.disabled = false;
            btn.textContent = IS_IOS ? "同步 PC 全市场" : "一键刷新核心池快照";
          }
        }
      });
    });
    rootEl.querySelectorAll("[data-hz-q-drawer]").forEach((btn) => {
      btn.addEventListener("click", openDrawer);
    });
  }

  /* ==========================================================================
   * TOUCHPOINT C: Watchlist "龙" Badge + "真龙头优先" Toggle
   * ========================================================================== */
  function isCoreLeader(secidOrCode) {
    if (!isAShareStock(secidOrCode)) return false;
    const snap = getCachedSnapshot();
    const c6 = normCode6(secidOrCode);
    return Boolean(c6 && snap && snap._coreSet && snap._coreSet.has(c6));
  }

  function getCoreRank(secidOrCode) {
    if (!isAShareStock(secidOrCode)) return null;
    const snap = getCachedSnapshot();
    const c6 = normCode6(secidOrCode);
    return (c6 && snap && snap._rankMap && snap._rankMap[c6]) ? snap._rankMap[c6] : null;
  }

  function isWatchlistLeaderFirst() {
    return Boolean(state.wlLeaderFirst);
  }

  function setWatchlistLeaderFirst(on) {
    state.wlLeaderFirst = Boolean(on);
    try {
      if (typeof localStorage !== "undefined") {
        localStorage.setItem(LS_WL_PRIOR_KEY, state.wlLeaderFirst ? "1" : "0");
      }
    } catch (_) {}
  }

  function getUnifiedLeaderPriority(sid, nodeEl) {
    // Lower numeric tier sorts FIRST: 0 = ranked leader (by purify/pool score), 1 = core leader (by market rank), 2 = normal stock
    let purifyScore = 0;
    if (window.HaoziPurify && typeof window.HaoziPurify.getPoolRankScore === "function") {
      try { purifyScore = Number(window.HaoziPurify.getPoolRankScore(sid) || 0); } catch (_) {}
    }
    const coreRk = getCoreRank(sid);
    let domRk = 0;
    if (purifyScore <= 0 && nodeEl) {
      const txt = String(nodeEl.textContent || "");
      const m = txt.match(/#(\d+)\s*真龙头/);
      if (m) domRk = Number(m[1] || 0);
    }
    if (purifyScore > 0) return { tier: 0, score: -purifyScore, rk: coreRk != null ? coreRk : 999999 };
    if (domRk > 0) return { tier: 0, score: -Math.max(1, 1000 - domRk), rk: domRk };
    if (coreRk != null) return { tier: 1, score: coreRk, rk: coreRk };
    return { tier: 2, score: 999999, rk: 999999 };
  }

  function reorderWatchlistNodesNow(listEl) {
    if (!state.wlLeaderFirst || !listEl || !listEl.children) return 0;
    const direct = Array.from(listEl.children).filter((n) => {
      if (!n || !n.nodeType || n.nodeType !== 1) return false;
      return (n.hasAttribute && n.hasAttribute("data-secid")) || Boolean(n.querySelector && n.querySelector("[data-secid]"));
    });
    if (direct.length < 2) return 0;
    let leaderHits = 0;
    const indexed = direct.map((node, origIdx) => {
      const sid = (node.hasAttribute && node.hasAttribute("data-secid"))
        ? (node.getAttribute("data-secid") || "")
        : ((node.querySelector("[data-secid]") && node.querySelector("[data-secid]").getAttribute("data-secid")) || "");
      const prio = getUnifiedLeaderPriority(sid, node);
      if (prio.tier < 2) leaderHits += 1;
      return { node, origIdx, tier: prio.tier, score: prio.score, rk: prio.rk };
    });
    if (leaderHits === 0) return 0;
    indexed.sort((a, b) => (a.tier - b.tier) || (a.score - b.score) || (a.rk - b.rk) || (a.origIdx - b.origIdx));
    indexed.forEach((x) => listEl.appendChild(x.node));
    return leaderHits;
  }

  function decorateWatchlistDom(listEl, barEl, rerenderFn) {
    const snap = getCachedSnapshot();
    // 1. Mount lightweight "真龙头优先" toggle pill in header/group bar
    const _existBtn = document.getElementById("hzLdrWlPriorBtn");
    if (_existBtn) {
      _existBtn.classList.toggle("active", state.wlLeaderFirst);
      _existBtn.textContent = state.wlLeaderFirst ? "真龙头优先 ✓" : "真龙头优先";
    }
    if (barEl && !_existBtn) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.id = "hzLdrWlPriorBtn";
      btn.className = "hz-ldr-wl-toggle" + (state.wlLeaderFirst ? " active" : "");
      btn.title = "将进入动态前12%核心池的真龙头置顶排序";
      btn.textContent = state.wlLeaderFirst ? "真龙头优先 ✓" : "真龙头优先";
      btn.addEventListener("click", () => {
        setWatchlistLeaderFirst(!state.wlLeaderFirst);
        btn.classList.toggle("active", state.wlLeaderFirst);
        btn.textContent = state.wlLeaderFirst ? "真龙头优先 ✓" : "真龙头优先";
        if (typeof rerenderFn === "function") {
          try { rerenderFn(); } catch (_) {}
        }
        // Always apply immediate DOM reorder so feedback is instant even without rerenderFn
        const sortedCount = reorderWatchlistNodesNow(listEl || document.getElementById(IS_IOS ? "watchListBox" : "watchlist"));
        const toastFn = window.__haoziShowToast || window.__haoziToast || window.showToast;
        if (typeof toastFn === "function") {
          if (state.wlLeaderFirst) {
            toastFn(sortedCount > 0 ? `已置顶 ${sortedCount} 只真龙头` : "已开启真龙头优先（当前分组暂无真龙头标记）");
          } else {
            toastFn("已恢复自选默认顺序");
          }
        }
      });
      barEl.appendChild(btn);
    }

    if (!listEl) return;
    // 2. Attach Champagne Gold "龙" badge to every core-pool A-share item
    const items = Array.from(listEl.querySelectorAll("[data-secid]"));
    items.forEach((node) => {
      const sid = node.getAttribute("data-secid") || "";
      const existing = node.querySelector(".hz-ldr-dragon-tag");
      const rk = getCoreRank(sid);
      if (rk != null) {
        if (!existing) {
          const tag = document.createElement("span");
          tag.className = "hz-ldr-dragon-tag";
          tag.textContent = "龙";
          tag.title = `核心池真龙头 · 全市场第${rk}名`;
          const nameSlot = node.querySelector(".watch-name, .w-name, .wl-name, strong, b");
          if (nameSlot && nameSlot.parentElement) {
            nameSlot.insertAdjacentElement("afterend", tag);
          } else {
            node.appendChild(tag);
          }
        } else {
          existing.title = `核心池真龙头 · 全市场第${rk}名`;
        }
      } else if (existing) {
        existing.remove();
      }
    });

    // 3. Reorder if "真龙头优先" is active using unified priority (Purify #N 真龙头 + Core Pool + DOM badge)
    if (state.wlLeaderFirst) {
      reorderWatchlistNodesNow(listEl);
    }
  }

  /* ==========================================================================
   * TOUCHPOINT D: Holdings Silent "核心领涨" / "同类有更强龙头 ›" Popover
   * ========================================================================== */
  function getHoldingBadgeHtml(secidOrCode) {
    if (!isAShareStock(secidOrCode)) return "";
    const snap = getCachedSnapshot();
    if (!snap || !snap.ready) return "";
    const c6 = normCode6(secidOrCode);
    if (!c6) return "";
    const rk = getCoreRank(c6);
    const diag = (snap.items && snap.items[c6]) ? snap.items[c6] : null;
    const peers = (diag && diag.has_leader && Array.isArray(diag.peers)) ? diag.peers : [];

    if (rk != null && rk <= 40) {
      return `<span class="hz-ldr-hold-pill is-core" title="当前位于动态前12%机构核心池前排">核心领涨${rk <= 20 ? ` #${rk}` : ""}</span>`;
    }
    if (peers.length > 0) {
      return `<button type="button" class="hz-ldr-hold-pill is-swap" data-hz-hold-peers="${esc(c6)}" title="同方向出现更强核心池真龙头，点击对比">同类有更强龙头 ›</button>`;
    }
    if (rk != null) {
      return `<span class="hz-ldr-hold-pill is-core">核心池</span>`;
    }
    return "";
  }

  function closePopover() {
    const pop = document.getElementById("hzLdrHoldPop");
    if (pop) pop.remove();
  }

  function openHoldingPeersPopover(code6, anchorEl) {
    closePopover();
    const snap = getCachedSnapshot();
    const c6 = normCode6(code6);
    const diag = (snap && snap.items && snap.items[c6]) ? snap.items[c6] : null;
    const peers = (diag && Array.isArray(diag.peers)) ? diag.peers.slice(0, 3) : [];
    if (!peers.length) return;

    const pop = document.createElement("div");
    pop.id = "hzLdrHoldPop";
    pop.className = "hz-ldr-popover";
    pop.setAttribute("role", "dialog");
    pop.innerHTML = `
      <div class="hz-ldr-pop-hd">
        <span>同主线更强真龙头</span>
        <button type="button" class="hz-ldr-pop-close" aria-label="关闭">✕</button>
      </div>
      <div class="hz-ldr-pop-list">
        ${peers.map((p) => `
          <button type="button" class="hz-ldr-pop-item" data-hz-pop-jump="${esc(p.secid)}" data-hz-pop-code="${esc(p.code)}" data-hz-pop-name="${esc(p.name || p.code)}">
            <div>
              <strong>${esc(p.name || p.code)}</strong>
              <span class="hz-ldr-code">${esc(p.code)}</span>
            </div>
            <div class="hz-ldr-pop-metrics">
              <span class="is-up">60日 ${fmtPctSigned(p.r60_pct || 0, 0)}</span>
              <span>日均 ${Number(p.amt20_yi || 0).toFixed(1)}亿</span>
            </div>
          </button>`).join("")}
      </div>`;
    document.body.appendChild(pop);

    if (anchorEl && typeof anchorEl.getBoundingClientRect === "function") {
      const r = anchorEl.getBoundingClientRect();
      const pw = Math.min(280, window.innerWidth - 24);
      const left = Math.max(12, Math.min(window.innerWidth - pw - 12, r.left));
      const top = Math.min(window.innerHeight - 190, r.bottom + 6);
      pop.style.left = left + "px";
      pop.style.top = Math.max(12, top) + "px";
    }

    pop.querySelector(".hz-ldr-pop-close").addEventListener("click", closePopover);
    pop.querySelectorAll("[data-hz-pop-jump]").forEach((btn) => {
      btn.addEventListener("click", () => {
        jumpToQuote(
          btn.getAttribute("data-hz-pop-jump"),
          btn.getAttribute("data-hz-pop-name"),
          btn.getAttribute("data-hz-pop-code")
        );
      });
    });

    setTimeout(() => {
      const onDocClick = (ev) => {
        if (!pop.contains(ev.target) && ev.target !== anchorEl) {
          closePopover();
          document.removeEventListener("click", onDocClick);
        }
      };
      document.addEventListener("click", onDocClick);
    }, 0);
  }

  function bindHoldingPeersDelegates(rootEl) {
    if (!rootEl || rootEl.dataset.hzHoldPeersBound === "1") return;
    rootEl.dataset.hzHoldPeersBound = "1";
    rootEl.addEventListener("click", (ev) => {
      const btn = ev.target && ev.target.closest ? ev.target.closest("[data-hz-hold-peers]") : null;
      if (!btn) return;
      ev.stopPropagation();
      openHoldingPeersPopover(btn.getAttribute("data-hz-hold-peers"), btn);
    });
  }

  // Global export
  const api = {
    version: "32.5.0",
    isAShareStock,
    normCode6,
    cleanSectorLeaders,
    getCachedSnapshot,
    fetchSnapshot,
    mountTodayCard,
    renderTodayCard,
    openDrawer,
    closeDrawer,
    buildQuoteDiagHtml,
    renderQuoteDiagBar,
    bindQuoteDiagEvents,
    isCoreLeader,
    getCoreRank,
    isWatchlistLeaderFirst,
    setWatchlistLeaderFirst,
    decorateWatchlistDom,
    getHoldingBadgeHtml,
    openHoldingPeersPopover,
    bindHoldingPeersDelegates,
    _internal: { synthesizeFromLegacyBundle, buildOfflineLocalFallback, filterLeadersList, state },
  };

  if (typeof window !== "undefined") {
    window.HaoziLeaders = api;
    // Pre-warm on load (non-blocking)
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", () => { fetchSnapshot({ refresh: false }); }, { once: true });
    } else {
      setTimeout(() => { fetchSnapshot({ refresh: false }); }, 300);
    }
  }
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})(typeof window !== "undefined" ? window : globalThis);
