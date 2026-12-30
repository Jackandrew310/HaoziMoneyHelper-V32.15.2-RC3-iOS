// v26.0 Stage 1: Compact State Event Bus (decouples profile switches, lake updates, and ledger mutations)
if (typeof window !== "undefined" && !window.HaoziAppStore) {
  window.HaoziAppStore = (() => {
    const _state = { activeProfile: "" };
    const _listeners = {};
    try {
      const p = String(localStorage.getItem("hz_u1_profile") || "").trim().toLowerCase();
      if (["dual_leader_4s", "elite_4s", "balanced_6s", "strict_fresh", "wide_1500_strict"].includes(p)) _state.activeProfile = "dual_leader_4s";
    } catch (_) {}
    return {
      get(k) { return _state[k]; },
      set(k, v) { _state[k] = v; return v; },
      on(ev, fn) {
        if (!ev || typeof fn !== "function") return () => {};
        if (!_listeners[ev]) _listeners[ev] = new Set();
        _listeners[ev].add(fn);
        return () => { try { _listeners[ev].delete(fn); } catch (_) {} };
      },
      emit(ev, payload) {
        const ls = _listeners[ev];
        if (!ls || !ls.size) return;
        for (const fn of Array.from(ls)) {
          try { fn(payload); } catch (_) {}
        }
      },
    };
  })();
}
/* ============================================================================
 * @MODULE: app_modules.js — 浩子搞钱助手 v25.3.1 模块化能力扩展层与实时引擎
 * @RESPONSIBILITY:
 *   承载主内核之外的全部高内聚功能模块：统一单循环调度器 (HaoziUnifiedScheduler)、
 *   四层实时行情 SSOT 缓存仓 (HaoziQuoteStore) 与零闪烁 DOM 局部补丁、CSRF 令牌注入助手、
 *   K 线区间收益测算器、10 套皮肤方案注册表 (V91_THEMES)、四市场分时对齐引擎、
 *   多策略对比工作台 (对接后端 STRATEGY_REGISTRY / CacheRegistry 契约)、
 *   v25.3.1 设置页全市场基础包缓存管理 (250 股分片导入 + 除权预警) 及 XSS 安全转义守卫。
 * @DO_NOT_DELETE:
 *   1. window.hzEscHtml / window.hzSafeHtml：全局 XSS 防护基础守卫，严禁移除或降级。
 *   2. CSRF 注入链路 (__v1020GetCsrfToken / apiWithCsrf / postPoolCache)：写接口必须携带
 *      X-Haozi-CSRF 请求头与 csrf_token，并在 403 时自动刷新重试一次。
 *   3. 250 股分片导入契约 (CHUNK = 250)：导入双端基础包时超过 250 只 K 线必须分片 POST
 *      /api/pool_cache/import，防止单次请求体触发后端大小限制或超时。
 *   4. 设置页基础包状态展示：必须保留 SQLite压缩 (32分片zlib 兼容) 容量徽章与 ex_dividend_alerts 除权预警。
 *   5. 统一轮询调度器 window.__v970Scheduler 与行情守护器 HaoziQuoteGuardian：后台标签页 0 唤醒。
 * @TROUBLESHOOTING:
 *   1. 写操作/导入基础包报 403：在 Network 检查 /api/system/csrf 是否返回有效 token 及请求头是否含 X-Haozi-CSRF。
 *   2. 设置页基础包显示“读取失败”或导入中断：检查 /api/pool_cache/status 返回体与 250 股分片循环中单分片响应 ok 字段。
 *   3. 实时行情停止跳动或分时尾点错位：在 Console 执行 window.__v970Scheduler.status() 与 HaoziQuoteStore 检查轮询作业与时间戳。
 * ============================================================================ */
/* ==========================================================================
   浩子搞钱助手 v25.3.1 · 模块化扩展层 (app_modules.js)
   Phase 3 Consolidation: 将原追加在 app.js 尾部的 7 个独立功能域 IIFE 拆分为独立模块：
   1. diagnostics       — 系统体检、SQLite WAL 备份/恢复、熔断状态与局域网发现
   2. polling           — 可见性感知统一轮询调度与并发请求去重
   3. shortcuts_pk      — 全局快捷键与四股策略对比 PK 弹窗
   4. heatmap_changelog — 2D 参数抗压热力图与版本更新日志
   5. slippage_alerts   — 券商 CSV 滑点归因、盘中止损提醒与快捷键速查表
   6. cashflow_exec     — 实盘转入转出 TWRR、CSRF 助手与执行窗口轮询
   7. native_controls   — 舒适/专注原生顶栏绑定、图表联动、骨架屏与 AbortError 静默守卫
   ========================================================================== */
// [CONTRACT] 前端模块注册清单：供启动自检与诊断面板核验已加载模块；与后端 CacheRegistry / STRATEGY_REGISTRY 元数据保持版本对齐
window.HaoziModules = Object.freeze({
  version: (window.HAOZI_VERSION && window.HAOZI_VERSION.full) || "32.15.2",
  modules: [
    "volume_fmt",
    "event_bus",
    "diagnostics",
    "polling",
    "shortcuts_pk",
    "heatmap_changelog",
    "slippage_alerts",
    "cashflow_exec",
    "native_controls",
  ],
});

/* === v20.5.0 Unified Volume & Amount Formatter (HaoziVolumeFmt) === */
(function () {
  function inferUnit(secid, volumeUnit) {
    const vu = String(volumeUnit || "").trim().toLowerCase();
    if (vu === "lot" || vu === "share" || vu === "coin") return vu;
    const s = String(secid || "").trim();
    if (/^crypto\./i.test(s)) return "coin";
    if (/^(?:0|1)\./.test(s)) return "lot";
    return "share";
  }

  function _inferCoinSymbol(secid, coinSymbol) {
    const explicit = String(coinSymbol || "").trim().toUpperCase();
    if (explicit) return explicit;
    const s = String(secid || "").trim();
    if (!/^crypto\./i.test(s)) return "";
    const raw = s.split(".")[1] || "";
    const cleaned = raw.replace(/(?:USDT|USDC|BUSD|USD)$/i, "").toUpperCase();
    return cleaned || raw.toUpperCase();
  }

  function _inferCurrencyPrefix(secid, currency, prefix) {
    if (prefix !== undefined && prefix !== null && String(prefix) !== "") return String(prefix);
    const cur = String(currency || "").trim().toUpperCase();
    if (cur === "USD" || cur === "USDT" || cur === "USDC") return "$";
    if (cur === "HKD") return "HK$";
    if (cur === "CNY" || cur === "RMB") return "¥";
    const s = String(secid || "").trim();
    if (/^(?:crypto|100|105|106|107)\./i.test(s)) return "$";
    if (/^(?:116|124)\./.test(s)) return "HK$";
    return "¥";
  }

  function formatVolume(val, opts) {
    const o = opts && typeof opts === "object" ? opts : {};
    if (val === null || val === undefined || val === "" || typeof val === "boolean") return "--";
    const n = Number(val);
    if (!Number.isFinite(n) || n < 0) return "--";
    const unit = inferUnit(o.secid, o.volumeUnit ?? o.volume_unit);
    const showUnit = o.showUnit !== false;
    if (unit === "coin") {
      const sym = showUnit ? _inferCoinSymbol(o.secid, o.coinSymbol) : "";
      const suf = sym ? ` ${sym}` : "";
      if (n === 0) return `0${suf}`;
      if (n >= 1e8) return `${(n / 1e8).toFixed(2)}亿${suf}`;
      if (n >= 1e4) return `${(n / 1e4).toFixed(2)}万${suf}`;
      if (n >= 100) return `${n.toFixed(1)}${suf}`;
      if (n >= 1) return `${n.toFixed(2)}${suf}`;
      return `${n.toFixed(4)}${suf}`;
    }
    const u = showUnit ? (unit === "lot" ? "手" : "股") : "";
    if (n >= 1e8) return `${(n / 1e8).toFixed(2)}亿${u}`;
    if (n >= 1e4) return `${(n / 1e4).toFixed(2)}万${u}`;
    return `${Math.round(n)}${u}`;
  }

  function formatAmount(val, opts) {
    const o = opts && typeof opts === "object" ? opts : {};
    if (val === null || val === undefined || val === "" || typeof val === "boolean") return "--";
    const n = Number(val);
    if (!Number.isFinite(n) || n <= 0) return "--";
    const sym = _inferCurrencyPrefix(o.secid, o.currency, o.prefix);
    if (n >= 1e12) return `${sym}${(n / 1e12).toFixed(2)}万亿`;
    if (n >= 1e8) return `${sym}${(n / 1e8).toFixed(2)}亿`;
    if (n >= 1e4) return `${sym}${(n / 1e4).toFixed(2)}万`;
    return `${sym}${Math.round(n)}${sym === "¥" ? "元" : ""}`;
  }

  function unitLabel(secid, volumeUnit) {
    const u = inferUnit(secid, volumeUnit);
    if (u === "coin") return "总成交量";
    if (u === "share") return "总股数";
    return "总手";
  }

  window.HaoziVolumeFmt = Object.freeze({
    inferUnit,
    formatVolume,
    formatAmount,
    unitLabel,
  });
})();

/* === v18.5.0 Unified Domain Event Bus (HaoziEventBus) === */
(function () {
  const _listeners = new Map();
  const EVENTS = Object.freeze({
    PORTFOLIO_CHANGED: "portfolio:changed",
    WATCHLIST_CHANGED: "watchlist:changed",
    SETTINGS_CHANGED: "settings:changed",
    MONITOR_CHANGED: "monitor:changed",
    THEME_CHANGED: "theme:changed",
  });
  function on(event, fn) {
    if (!event || typeof fn !== "function") return () => {};
    let set = _listeners.get(event);
    if (!set) { set = new Set(); _listeners.set(event, set); }
    set.add(fn);
    return () => off(event, fn);
  }
  function off(event, fn) {
    const set = _listeners.get(event);
    if (!set) return;
    if (typeof fn === "function") set.delete(fn);
    else _listeners.delete(event);
  }
  function emit(event, detail) {
    const set = _listeners.get(event);
    if (!set || !set.size) return 0;
    let count = 0;
    for (const fn of Array.from(set)) {
      try { fn(detail, event); count += 1; } catch (_) {}
    }
    return count;
  }
  window.HaoziEventBus = Object.freeze({ on, off, emit, EVENTS });
  if (typeof window.__v1560BindAppBus === "function") {
    try { window.__v1560BindAppBus(); } catch (_) {}
  }
})();

/* === v11.0.0 Wave 1: System Diagnostics, SQLite WAL Backup/Restore, Quote Circuit Breaker & LAN Discovery === */
(function () {
  const _vEsc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  async function _v960FetchJson(url, opts) {
    const resp = await fetch(url, opts || {});
    return await resp.json();
  }
  const _v960Notify = (title, msg, type = "info") => {
    if (typeof window.toast === "function") window.toast(title, msg, type, 4200);
    else if (typeof alert === "function") alert(msg ? `${title}：${msg}` : title);
  };
  window.__v960OpenDiagPanel = async function () {
    const existing = document.getElementById("v960DiagModal");
    if (existing) existing.remove();
    const wrap = document.createElement("div");
    wrap.id = "v960DiagModal";
    wrap.setAttribute("role", "dialog");
    wrap.setAttribute("aria-modal", "true");
    wrap.setAttribute("aria-labelledby", "v960DiagTitle");
    wrap.className = "v1070-modal-backdrop";
    wrap.innerHTML = `<div class="v1070-modal-panel">
      <div class="v1070-modal-head">
        <strong id="v960DiagTitle" class="v1070-modal-title">系统体检与数据备份</strong>
        <button id="v960DiagClose" class="secondary-btn" type="button">关闭</button>
      </div>
      <div id="v960DiagBody" class="v1070-modal-body">正在检查软件运行状态与行情连接...</div>
    </div>`;
    const _prevDiagFocus = document.activeElement;
    const _closeDiag = () => {
      wrap.remove();
      if (typeof window.__v1080SyncAppShellInert === "function") window.__v1080SyncAppShellInert();
      try { if (_prevDiagFocus && _prevDiagFocus.isConnected && _prevDiagFocus.focus) _prevDiagFocus.focus(); } catch (_) {}
    };
    wrap.__v1070Close = _closeDiag;
    document.body.appendChild(wrap);
    if (typeof window.__v1080SyncAppShellInert === "function") window.__v1080SyncAppShellInert();
    wrap.addEventListener("click", (e) => { if (e.target === wrap) _closeDiag(); });
    const _diagCloseBtn = document.getElementById("v960DiagClose");
    if (_diagCloseBtn) {
      _diagCloseBtn.onclick = _closeDiag;
      setTimeout(() => { try { _diagCloseBtn.focus(); } catch (_) {} }, 20);
    }
    window.__v960DiagReqSeq = (window.__v960DiagReqSeq || 0) + 1;
    const _myDiagSeq = window.__v960DiagReqSeq;
    const _fNum = (v, fb = 0) => (Number.isFinite(Number(v)) ? Number(v) : fb);

    const _v172CollectLanInfo = (rawLan) => {
      const src = (rawLan && typeof rawLan === "object") ? rawLan : {};
      const port = Number(src.port) > 0 ? Number(src.port) : 8765;
      const primaryUrl = String(src.lan_url || (src.lan_ip ? `http://${src.lan_ip}:${port}` : "")).trim();
      const seen = new Set();
      const candidates = [];
      const _pushCand = (val) => {
        const s = String(val || "").trim();
        if (!s) return;
        const url = /^https?:\/\//i.test(s) ? s : `http://${s}:${port}`;
        const ipMatch = url.match(/^https?:\/\/([^/:]+)/i);
        const ip = ipMatch ? ipMatch[1] : s;
        if (seen.has(url)) return;
        seen.add(url);
        candidates.push({ ip, url });
      };
      if (primaryUrl) _pushCand(primaryUrl);
      if (src.lan_ip) _pushCand(src.lan_ip);
      [src.candidate_urls, src.urls, src.candidate_ips, src.lan_ips, src.ips].forEach((arr) => {
        if (Array.isArray(arr)) arr.forEach(_pushCand);
      });
      return { port, lanUrl: primaryUrl || (candidates[0] ? candidates[0].url : ""), candidates };
    };
    const _v172CopyUrl = async (txt) => {
      if (!txt) return false;
      try {
        if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
          await navigator.clipboard.writeText(txt);
          return true;
        }
      } catch (_) {}
      try {
        const ta = document.createElement("textarea");
        ta.value = txt;
        ta.setAttribute("readonly", "");
        ta.style.cssText = "position:fixed;left:-9999px;top:-9999px;opacity:0;";
        document.body.appendChild(ta);
        ta.select();
        const ok = document.execCommand && document.execCommand("copy");
        ta.remove();
        return Boolean(ok);
      } catch (_) {
        return false;
      }
    };

    try {
      const [diagRes, lanRes] = await Promise.allSettled([
        _v960FetchJson("/api/system/diagnostics"),
        _v960FetchJson("/api/lan/discovery"),
      ]);
      if (diagRes.status !== "fulfilled") throw diagRes.reason;
      const d = diagRes.value || {};
      const _liveLan = (lanRes.status === "fulfilled" && lanRes.value && typeof lanRes.value === "object") ? lanRes.value : {};
      if (_myDiagSeq !== window.__v960DiagReqSeq || !wrap.isConnected) return;
      const qSrcs = (d.quote_health && d.quote_health.sources) || {};
      const _fxR = d.fx_rates || { USD: 7.25, HKD: 0.92 };
      const _fxM = d.fx_meta || {};
      const _fxSrc = String(_fxM.source || "");
      const _fxLabel = _fxSrc.startsWith("live") ? `实时 (${_vEsc(_fxM.updated_at || "刚更新")})` : (_fxSrc === "cached" ? `上次保存 (${_vEsc(_fxM.updated_at || "最近记录")})` : "上次保存数据（离线或待更新）");
      const _degSrcs = Object.values(qSrcs).filter((s) => s && (s.state === "OPEN" || s.state === "HALF_OPEN"));
      const _degBanner = _degSrcs.length ? `<div style="margin-bottom:10px;padding:8px 10px;border-radius:8px;border:1px solid var(--amber);background:rgba(245,158,11,0.12);font-size:12px;">⚠️ 当前有 ${_degSrcs.length} 个行情通道波动（${_degSrcs.map((s) => _vEsc(s.source)).join("、")}），系统已自动切换备用源。</div>` : "";
      const _stateLabel = (st) => (st === "HEALTHY" ? "正常" : (st === "OPEN" ? "暂停保护中" : "恢复探测中"));
      const qRows = Object.values(qSrcs).map((s) => {
        const col = s.state === "HEALTHY" ? "var(--ok)" : (s.state === "OPEN" ? "var(--danger)" : "var(--amber)");
        const cdSec = _fNum(s.cooldown_remaining_sec, 0);
        return `<tr><td style="padding:6px 8px;font-family:var(--font-mono);">${_vEsc(s.source)}</td><td style="padding:6px 8px;color:${col};font-weight:700;">${_vEsc(_stateLabel(s.state))}</td><td style="padding:6px 8px;">${_fNum(s.avg_latency_ms, 0)} 毫秒</td><td style="padding:6px 8px;">${_fNum(s.ok, 0)}/${_fNum(s.calls, 0)}（失败 ${_fNum(s.errors, 0)}）</td><td style="padding:6px 8px;">${cdSec > 0 ? cdSec + "秒" : "-"}</td></tr>`;
      }).join("");
      const wal = d.sqlite_wal || {};
      const lan = Object.assign({}, d.lan_discovery || {}, _liveLan);
      const _lanInfo = _v172CollectLanInfo(lan);
      const _lanPort = _lanInfo.port;
      const _lanCandHtml = _lanInfo.candidates.length > 1
        ? `<div style="margin-top:6px;display:flex;flex-wrap:wrap;gap:4px;align-items:center;"><span style="opacity:.7;font-size:12px;">候选 IP：</span>${_lanInfo.candidates.map((c) => `<button type="button" class="secondary-btn v172-lan-cand-btn" data-lan-url="${_vEsc(c.url)}" style="padding:2px 6px;font-size:12px;font-family:var(--font-mono);">${_vEsc(c.ip)}</button>`).join("")}</div>`
        : "";
      const evs = (d.recent_events || []).slice(0, 12).map((e) => `<div style="font-family:var(--font-mono);font-size:12px;opacity:.88;border-bottom:1px dashed var(--line);padding:3px 0;">[${_vEsc(e.ts)}] ${_vEsc(e.source)}: ${_vEsc(e.message)}</div>`).join("") || "<div style='opacity:.65;'>暂无异常记录</div>";
      const _diagBodyEl = document.getElementById("v960DiagBody");
      if (!_diagBodyEl || !wrap.isConnected) return;
      _diagBodyEl.innerHTML = `
        <div class="v1070-stat-grid">
          <div style="padding:10px;border:1px solid var(--border,rgba(255,255,255,0.12));border-radius:10px;"><div style="opacity:.7;font-size:12px;">本机账本存储</div><div style="font-weight:700;margin-top:4px;">运行正常 · 已保存 ${_vEsc(wal.snapshot_count ?? 0)} 天历史备份</div></div>
          <div style="padding:10px;border:1px solid var(--border,rgba(255,255,255,0.12));border-radius:10px;"><div style="display:flex;justify-content:space-between;align-items:center;gap:6px;"><span style="opacity:.7;font-size:12px;">手机局域网访问地址（自选股同步）</span>${_lanInfo.lanUrl ? `<button id="v172DiagCopyLanBtn" type="button" class="secondary-btn" style="padding:2px 8px;font-size:12px;">复制</button>` : ""}</div><div style="font-weight:700;margin-top:4px;font-family:var(--font-mono);font-size:12px;word-break:break-all;">${_vEsc(_lanInfo.lanUrl || "-")}</div>${_lanCandHtml}<div style="margin-top:6px;font-size:12px;opacity:.78;line-height:1.45;">排查提示：手机端「自选股局域网同步」连不上时，请确认同 Wi-Fi 并在 <b>Windows 防火墙放行 ${_vEsc(_lanPort)} 端口</b>（专用网络允许入站 TCP ${_vEsc(_lanPort)}）。</div></div>
          <div style="padding:10px;border:1px solid var(--border,rgba(255,255,255,0.12));border-radius:10px;"><div style="opacity:.7;font-size:12px;">软件运行状态</div><div style="font-weight:700;margin-top:4px;">已运行 ${Math.round((d.uptime_sec || 0) / 60)} 分钟 · 系统自检${(d.contracts && d.contracts.ok) ? "正常" : "待检查"} · 定时任务 ${(window.__v970Scheduler ? window.__v970Scheduler.status().jobCount : 0)} 项</div></div>
          <div style="padding:10px;border:1px solid var(--border,rgba(255,255,255,0.12));border-radius:10px;"><div style="opacity:.7;font-size:12px;">后台盯盘与微信提醒</div><div style="font-weight:700;margin-top:4px;">关闭页面继续盯盘：${d.keep_alive_on_close ? "已开启" : "已关闭"} · 微信：${_vEsc((d.push_credentials && d.push_credentials.wechat_webhook_masked) || "未配置")}</div></div>
          <div style="padding:10px;border:1px solid var(--border,rgba(255,255,255,0.12));border-radius:10px;"><div style="opacity:.7;font-size:12px;">跨市场折算汇率（人民币基准）</div><div style="font-weight:700;margin-top:4px;font-family:var(--font-mono);">USD ${Number(_fxR.USD || 7.25).toFixed(4)} · HKD ${Number(_fxR.HKD || 0.92).toFixed(4)}</div><div style="font-size:12px;opacity:.75;margin-top:2px;">状态：${_fxLabel}</div></div>
        </div>${_degBanner}
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:14px;">
          <button id="v960BtnExportWal" class="secondary-btn" type="button">导出账本备份文件</button>
          <button id="v960BtnRestoreWal" class="secondary-btn" type="button">从备份恢复账本</button>
          <button id="v960BtnResetCb" class="secondary-btn" type="button">立即恢复所有行情源</button>
          <button id="v960BtnCopyDiag" class="secondary-btn" type="button">复制体检报告</button>
          <button id="v1000BtnHeat" class="secondary-btn" type="button">策略参数抗压测试 (H)</button>
          <button id="v1010BtnCsv" class="secondary-btn" type="button">交割单成交对比 (C)</button>
          <button id="v1010BtnJournal" class="secondary-btn" type="button">交易复盘日记 (J)</button>
          <button id="v1010BtnPk" class="secondary-btn" type="button">多股策略表现对比 (P)</button>
          <button id="v1020BtnCashflow" class="secondary-btn" type="button">记录转入/转出与真实收益率</button>
          <button id="v1020BtnKeepAlive" class="secondary-btn" type="button">${d.keep_alive_on_close ? "后台静默盯盘：已开启" : "后台静默盯盘：已关闭"}</button>
          <button id="v1010BtnKeys" class="secondary-btn" type="button">快捷键一览 (?)</button>
          <input id="v960RestoreFile" type="file" accept=".json" style="display:none" />
        </div>
        <div style="margin-bottom:14px;">
          <div style="font-weight:700;margin-bottom:6px;">行情通道连接状态</div>
          <div class="v1070-table-scroll"><table class="v1070-table"><thead><tr><th>行情通道</th><th>状态</th><th>响应速度</th><th>成功/总计</th><th>暂停剩余</th></tr></thead><tbody>${qRows}</tbody></table></div>
        </div>
        ${(() => {
          const _qh = (d && d.quote_hub && typeof d.quote_hub === "object") ? d.quote_hub : {};
          const _hasQh = Object.keys(_qh).length > 0;
          const _heals = Array.isArray(_qh.recent_heals) ? _qh.recent_heals.slice(-5).reverse() : [];
          const _aimd = _qh.aimd || {};
          const _aimdStr = Object.entries(_aimd).map(([k, v]) => `${_vEsc(k)}:并发${_fNum(v && v.limit, 4)}${(v && v.cooling_sec > 0) ? `(冷却${v.cooling_sec}s)` : ""}`).join(" · ") || (_hasQh ? "暂无并发采样" : "暂无中枢数据");
          const _healHtml = _heals.length
            ? _heals.map((h) => `<div style="font-family:var(--font-mono);font-size:12px;opacity:.88;padding:2px 0;">[${_vEsc(h.action || "")}] ${_vEsc(h.detail || "")}</div>`).join("")
            : `<div style='font-size:12px;opacity:.68;'>${_hasQh ? "暂无自愈事件记录" : "暂无中枢采样数据"}</div>`;
          return `<div style="margin-bottom:14px;padding:10px;border:1px solid var(--border,rgba(255,255,255,0.12));border-radius:10px;">
            <div style="font-weight:700;margin-bottom:6px;">智愈行情中枢（v${_vEsc(_qh.manifest_version || (window.HAOZI_VERSION && window.HAOZI_VERSION.full) || "32.15.2")}）</div>
            <div style="font-size:12px;opacity:.82;margin-bottom:6px;">AIMD 自适应并发：${_aimdStr}</div>
            ${_healHtml}
          </div>`;
        })()}
        <div>
          <div style="font-weight:700;margin-bottom:6px;">最近运行记录（12 条）</div>
          <div style="max-height:180px;overflow:auto;padding:8px;border:1px solid var(--border,rgba(255,255,255,0.1));border-radius:8px;">${evs}</div>
        </div>
      `;
      document.getElementById("v960BtnExportWal").onclick = async () => {
        const expBtn = document.getElementById("v960BtnExportWal");
        if (expBtn) expBtn.disabled = true;
        try {
          const b = typeof window.apiWithCsrf === "function"
            ? await window.apiWithCsrf("/api/backup/export", { method: "POST", body: "{}" })
            : await _v960FetchJson("/api/backup/export", { method: "POST", body: "{}" });
          if (!b || b.ok === false) throw new Error((b && b.error) || "导出失败");
          const blob = new Blob([JSON.stringify(b, null, 2)], { type: "application/json;charset=utf-8" });
          const a = document.createElement("a");
          const objUrl = URL.createObjectURL(blob);
          a.href = objUrl;
          a.download = `haozi_wal_backup_${String(b.exported_at || "now").replace(/[:T]/g, "-")}.json`;
          a.click();
          setTimeout(() => URL.revokeObjectURL(objUrl), 5000);
          _v960Notify("账本备份已导出", "请妥善保存下载的备份文件", "success");
        } catch (expErr) {
          _v960Notify("导出账本备份失败", (expErr && expErr.message) || "请稍后重试", "error");
        } finally {
          if (expBtn) expBtn.disabled = false;
        }
      };
      document.getElementById("v960BtnRestoreWal").onclick = () => document.getElementById("v960RestoreFile").click();
      document.getElementById("v960RestoreFile").onchange = async (ev) => {
        const f = ev.target.files && ev.target.files[0];
        if (!f) return;
        const btn = document.getElementById("v960BtnRestoreWal");
        try {
          const txt = await f.text();
          let parsed;
          try { parsed = JSON.parse(txt); } catch (_) { _v960Notify("备份文件无法读取", "请选择浩子搞钱助手导出的正规备份文件", "error"); return; }
          const isWal = parsed && parsed.format === "haozi_wal_backup_v1" && parsed.sha256;
          const isIos = parsed && parsed.format === "haozi_cloud_snapshot_v1";
          if (!isWal && !isIos) { _v960Notify("备份文件不完整", "文件格式不匹配或校验信息缺失，请重新导出后再试", "error"); return; }
          if (!window.confirm("确认从该备份恢复账本与设置？系统会先自动留存一份恢复前备份。")) return;
          if (btn) btn.disabled = true;
          const r = await window.apiWithCsrf("/api/backup/restore", { method: "POST", body: txt });
          if (r.ok) _v960Notify("账本恢复成功", `已恢复 ${r.count} 项数据，刷新页面后即可生效`, "success");
          else _v960Notify("恢复失败", r.error || "请检查备份文件后重试", "error");
        } catch (err) {
          _v960Notify("恢复失败", (err && err.message) || "请稍后重试", "error");
        } finally {
          if (btn) btn.disabled = false;
          ev.target.value = "";
        }
      };
      document.getElementById("v960BtnResetCb").onclick = async () => {
        const btn = document.getElementById("v960BtnResetCb");
        if (btn) btn.disabled = true;
        try {
          await window.apiWithCsrf("/api/quotes/health/reset", { method: "POST", body: "{}" });
          _v960Notify("行情通道已重置", "所有行情源已恢复正常探测", "success");
          window.__v960OpenDiagPanel();
        } catch (err) {
          _v960Notify("重置行情通道失败", (err && err.message) || "请稍后重试", "error");
        } finally {
          if (btn) btn.disabled = false;
        }
      };
      const _hb = document.getElementById("v1000BtnHeat"); if (_hb) _hb.onclick = () => { _closeDiag(); window.__v1000OpenSensitivityHeatmap && window.__v1000OpenSensitivityHeatmap(typeof window.__v1000GetSelectedSecid === "function" ? window.__v1000GetSelectedSecid() : ""); };
      const _cb = document.getElementById("v1010BtnCsv"); if (_cb) _cb.onclick = () => { _closeDiag(); window.__v1010OpenCsvImportModal && window.__v1010OpenCsvImportModal(); };
      const _jb = document.getElementById("v1010BtnJournal"); if (_jb) _jb.onclick = () => { _closeDiag(); window.__v1010OpenJournalModal && window.__v1010OpenJournalModal(); };
      const _pk = document.getElementById("v1010BtnPk"); if (_pk) _pk.onclick = () => { _closeDiag(); window.__v980OpenMultiStockPK && window.__v980OpenMultiStockPK(); };
      const _cf = document.getElementById("v1020BtnCashflow"); if (_cf) _cf.onclick = () => { _closeDiag(); window.__v1020OpenCashflowModal && window.__v1020OpenCashflowModal(); };
      const _ka = document.getElementById("v1020BtnKeepAlive"); if (_ka) _ka.onclick = async () => {
        _ka.disabled = true;
        try {
          const nextVal = !Boolean(d.keep_alive_on_close);
          const rKa = await window.apiWithCsrf("/api/system/keep_alive", { method: "POST", body: JSON.stringify({ keep_alive_on_close: nextVal }) });
          if (rKa && rKa.ok) {
            _v960Notify("后台盯盘设置已更新", nextVal ? "关闭浏览器页面后将继续在后台盯盘" : "关闭页面后将随软件一起停止", "success");
            window.__v960OpenDiagPanel();
          }
        } catch (err) {
          _v960Notify("切换后台盯盘失败", (err && err.message) || "请稍后重试", "error");
        } finally {
          _ka.disabled = false;
        }
      };
      const _kb = document.getElementById("v1010BtnKeys"); if (_kb) _kb.onclick = () => { _closeDiag(); window.__v1010OpenShortcutSheet && window.__v1010OpenShortcutSheet(); };
      const _diagCopyLanBtn = document.getElementById("v172DiagCopyLanBtn");
      if (_diagCopyLanBtn) {
        _diagCopyLanBtn.onclick = async () => {
          const ok = await _v172CopyUrl(_lanInfo.lanUrl);
          if (ok) _v960Notify("已复制局域网地址", `${_lanInfo.lanUrl}（可在手机端「自选股局域网同步」直接粘贴）`, "success");
        };
      }
      _diagBodyEl.querySelectorAll(".v172-lan-cand-btn").forEach((btn) => {
        btn.onclick = async () => {
          const u = btn.getAttribute("data-lan-url") || "";
          const ok = await _v172CopyUrl(u);
          if (ok) _v960Notify("已复制候选地址", u, "success");
        };
      });
      document.getElementById("v960BtnCopyDiag").onclick = async () => {
        try { await navigator.clipboard.writeText(JSON.stringify(d, null, 2)); _v960Notify("已复制体检报告", "可直接粘贴发给技术支持排查问题", "success"); } catch (_) {}
      };
    } catch (err) {
      const _errBody = document.getElementById("v960DiagBody");
      if (_errBody && wrap.isConnected) {
        _errBody.textContent = "拉取诊断信息失败：" + (err && err.message ? err.message : err);
      }
    }
  };
  async function _v172RefreshSettingsLanHint() {
    const inp = document.getElementById("sLanSyncUrl");
    if (!inp || !inp.parentElement) return;
    let lan = null;
    try { lan = await _v960FetchJson("/api/lan/discovery"); } catch (_) { return; }
    if (!lan || typeof lan !== "object") return;
    const port = Number(lan.port) > 0 ? Number(lan.port) : 8765;
    const primaryUrl = String(lan.lan_url || (lan.lan_ip ? `http://${lan.lan_ip}:${port}` : "")).trim();
    if (primaryUrl) inp.value = primaryUrl;
    const seen = new Set();
    const cands = [];
    const _add = (val) => {
      const s = String(val || "").trim();
      if (!s) return;
      const url = /^https?:\/\//i.test(s) ? s : `http://${s}:${port}`;
      const m = url.match(/^https?:\/\/([^/:]+)/i);
      const ip = m ? m[1] : s;
      if (seen.has(url)) return;
      seen.add(url);
      cands.push({ ip, url });
    };
    if (primaryUrl) _add(primaryUrl);
    if (lan.lan_ip) _add(lan.lan_ip);
    [lan.candidate_urls, lan.urls, lan.candidate_ips, lan.lan_ips, lan.ips].forEach((arr) => {
      if (Array.isArray(arr)) arr.forEach(_add);
    });
    let box = document.getElementById("v172SettingsLanHint");
    if (!box) {
      box = document.createElement("div");
      box.id = "v172SettingsLanHint";
      box.style.cssText = "margin-top:6px;padding:8px 10px;border:1px solid var(--border,rgba(255,255,255,0.12));border-radius:8px;font-size:12px;line-height:1.5;";
      inp.parentElement.insertAdjacentElement("afterend", box);
    }
    const candChips = cands.length > 0
      ? `<div style="display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin-bottom:5px;"><span style="opacity:.75;">可用地址（点击切换并复制）：</span>${cands.map((c) => `<button type="button" class="secondary-btn v172-set-lan-btn" data-lan-url="${_vEsc(c.url)}" style="padding:2px 8px;font-size:12px;font-family:var(--font-mono);">${_vEsc(c.url)}</button>`).join("")}</div>`
      : "";
    box.innerHTML = `${candChips}<div style="opacity:.82;"><strong>排查提示：</strong>手机端「自选股局域网同步」一键配对需保持同 Wi-Fi；若连接失败，请在 <strong>Windows 防火墙放行 ${_vEsc(port)} 端口</strong>（允许专用网络入站 TCP ${_vEsc(port)}，或多网卡/VPN 环境下切换上方其他候选 IP）。</div>`;
    box.querySelectorAll(".v172-set-lan-btn").forEach((btn) => {
      btn.onclick = async (ev) => {
        ev.preventDefault();
        const u = btn.getAttribute("data-lan-url") || "";
        if (u) inp.value = u;
        try {
          if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
            await navigator.clipboard.writeText(u);
            _v960Notify("已复制局域网同步地址", u, "success");
          }
        } catch (_) {}
      };
    });
  }
  window.__v172RefreshLanInfo = _v172RefreshSettingsLanHint;
  window.addEventListener("DOMContentLoaded", () => {
    const btn = document.getElementById("topbarDiagBtn");
    if (btn && !btn.dataset.v960Bound) {
      btn.dataset.v960Bound = "1";
      btn.addEventListener("contextmenu", (e) => { e.preventDefault(); window.__v960OpenDiagPanel(); });
      btn.addEventListener("click", (e) => { e.stopImmediatePropagation(); if (typeof window.__hzCloseTopMorePop === "function") window.__hzCloseTopMorePop(); if (typeof window.__v960OpenDiagPanel === "function") window.__v960OpenDiagPanel(); }, true);
    }
    _v172RefreshSettingsLanHint();
  });
})();


/* === v18.5.0 Unified Single-Loop Scheduler (1s Master Loop, 0 Background Wakeups, Deduplicated Visibility Catchup) === */
(function () {
// [DO_NOT_DELETE] 全局统一单循环轮询调度器 (HaoziUnifiedScheduler)：1 秒主时钟 + visibilitychange 后台零唤醒 + 并发去重 (runExclusive)
// [CONTRACT] 所有定时轮询（含 BFF 聚合刷新、盘中止损预警、行情守护）必须注册到 window.__v970Scheduler，严禁散落裸 setInterval
// [TROUBLESHOOTING] 页面切回前台不刷新或请求堆积时，在 Console 调用 window.__v970Scheduler.status() 检查 hidden/inflightCount/jobs
  class HaoziUnifiedScheduler {
    constructor() {
      this._jobs = new Map();
      this._inflight = new Map();
      this._lifecycle = new Map();
      this._masterTimer = null;
      this._hidden = typeof document !== "undefined" ? Boolean(document.hidden) : false;
      this._fgTimer = null;
      if (typeof document !== "undefined" && document.addEventListener) {
        document.addEventListener("visibilitychange", () => {
          const wasHidden = this._hidden;
          this._hidden = Boolean(document.hidden);
          if (this._hidden) {
            this._stopMaster();
            if (this._fgTimer) {
              clearTimeout(this._fgTimer);
              this._fgTimer = null;
            }
            for (const hooks of this._lifecycle.values()) {
              if (hooks && typeof hooks.onHide === "function") {
                try { hooks.onHide(); } catch (_) {}
              }
            }
          } else if (wasHidden && !this._hidden) {
            this._ensureMaster();
            if (this._fgTimer) clearTimeout(this._fgTimer);
            this._fgTimer = setTimeout(() => {
              this._fgTimer = null;
              if (!this._hidden) this._triggerForegroundCatchup();
            }, 220);
          }
        });
      }
    }

    _ensureMaster() {
      if (this._hidden || this._masterTimer || this._jobs.size === 0) return;
      this._masterTimer = setInterval(() => this._tick(), 1000);
    }

    _stopMaster() {
      if (this._masterTimer) {
        clearInterval(this._masterTimer);
        this._masterTimer = null;
      }
    }

    _tick() {
      if (this._hidden || (typeof document !== "undefined" && document.hidden)) {
        this._hidden = true;
        this._stopMaster();
        return;
      }
      const now = Date.now();
      for (const [key, job] of this._jobs.entries()) {
        if (now - job.lastRunTs < job.intervalMs - 100) continue;
        job.lastRunTs = now;
        job.runs += 1;
        this.runExclusive("job:" + key, job.fn).catch(() => {});
      }
    }

    setLifecycleHooks(key, hooks) {
      this._lifecycle.set(String(key), hooks || {});
    }

    removeLifecycleHooks(key) {
      this._lifecycle.delete(String(key));
    }

    async runExclusive(key, fn) {
      const k = String(key);
      if (this._inflight.has(k)) return this._inflight.get(k);
      const p = Promise.resolve().then(() => fn()).finally(() => {
        this._inflight.delete(k);
      });
      this._inflight.set(k, p);
      return p;
    }

    register(name, fn, intervalMs, opts) {
      const key = String(name);
      this.unregister(key);
      const job = {
        name: key,
        fn,
        intervalMs: Math.max(1000, Number(intervalMs) || 30000),
        backoffFactor: Number((opts && opts.backoffFactor) || 4),
        lastRunTs: (opts && opts.runImmediately) ? 0 : Date.now(),
        runs: 0,
        skippedHidden: 0,
        timer: null,
      };
      this._jobs.set(key, job);
      this._ensureMaster();
      return job;
    }

    unregister(name) {
      this._jobs.delete(String(name));
      if (this._jobs.size === 0) this._stopMaster();
    }

    stopAll() {
      this._stopMaster();
      this._jobs.clear();
      if (this._fgTimer) {
        clearTimeout(this._fgTimer);
        this._fgTimer = null;
      }
    }

    _triggerForegroundCatchup() {
      if (this._hidden) return;
      const now = Date.now();
      let stagger = 0;
      for (const [k, job] of this._jobs.entries()) {
        // The lifecycle hook owns the portfolio. Only live quotes need immediate catch-up.
        if (k === "v15_t1_bff_refresh") continue;
        if (now - job.lastRunTs < job.intervalMs) continue;
        if (k !== "v15_t0_realtime_quotes") {
          job.lastRunTs = now - job.intervalMs + 1000 * (1 + stagger++ % 4);
          continue;
        }
        job.lastRunTs = now;
        job.runs += 1;
        this.runExclusive("job:" + k, job.fn).catch(() => {});
      }
      for (const [lk, hooks] of this._lifecycle.entries()) {
        if (hooks && typeof hooks.onShow === "function") {
          this.runExclusive("lifecycle:show:" + lk, hooks.onShow).catch(() => {});
        }
      }
    }

    setTextIfChanged(el, text) {
      if (!el) return false;
      const next = String(text ?? "");
      if (el.textContent === next) return false;
      el.textContent = next;
      return true;
    }

    status() {
      const jobs = [];
      for (const j of this._jobs.values()) {
        jobs.push({ name: j.name, intervalMs: j.intervalMs, runs: j.runs, skippedHidden: j.skippedHidden });
      }
      return {
        hidden: this._hidden,
        masterRunning: Boolean(this._masterTimer),
        inflightCount: this._inflight.size,
        jobCount: jobs.length,
        jobs,
      };
    }
  }

  window.__v970Scheduler = new HaoziUnifiedScheduler();
})();


/* === v11.0.0 Wave 3 (W7 + W10): Global Keyboard Shortcuts + 4-Stock PK Modal + CSV/Journal Helper === */
(function () {
  function isEditableTarget(el) {
    if (!el) return false;
    const tag = String(el.tagName || "").toUpperCase();
    return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || Boolean(el.isContentEditable);
  }

  window.__v980Shortcuts = {
    bindings: {
      "/": "聚焦股票搜索",
      "Ctrl+K": "聚焦股票搜索",
      "1": "切换至今日",
      "2": "切换至行情",
      "3": "切换至持仓",
      "k": "切至日K视图",
      "i": "切至日内分时",
      "p": "打开多股策略表现对比",
      "Escape": "关闭弹窗",
    },
    isModalOpen() {
      if (window.HaoziModalManager && typeof window.HaoziModalManager.hasBlockingOverlay === "function") {
        return window.HaoziModalManager.hasBlockingOverlay();
      }
      return Boolean(document.querySelector(".v1070-modal-backdrop, .drawer.open"));
    },
    handleKeydown(ev) {
      if (!ev) return false;
      const key = String(ev.key || "");
      if (key === "Escape") {
        if (document.activeElement && String(document.activeElement.tagName || "").toUpperCase() === "SELECT") return false;
        if (window.HaoziModalManager && window.HaoziModalManager.closeTop()) {
          if (typeof ev.stopImmediatePropagation === "function") ev.stopImmediatePropagation();
          return "escape";
        }
        return false;
      }
      if (this.isModalOpen()) return false;
      const _focusAnalysisSearch = (doSelect) => {
        if (typeof window.__v1022GetPage === "function" && window.__v1022GetPage() !== "analysis") {
          if (typeof window.__v1022SetPage === "function") window.__v1022SetPage("analysis");
        }
        const inp = document.getElementById("symbolSearch");
        if (inp) { inp.focus(); if (doSelect && inp.select) inp.select(); }
      };
      if ((ev.ctrlKey || ev.metaKey) && !ev.altKey && key.toLowerCase() === "k") {
        if (window.HaoziCmdK && typeof window.HaoziCmdK.open === "function") return false;
        ev.preventDefault();
        _focusAnalysisSearch(true);
        return "search";
      }
      if (ev.ctrlKey || ev.metaKey || ev.altKey || ev.isComposing || ev.keyCode === 229) return false;
      if (isEditableTarget(ev.target)) return false;
      if (window.HaoziModalManager?.hasOpen?.()) return false;
      if (key === "/") {
        ev.preventDefault();
        _focusAnalysisSearch(false);
        return "search";
      }
      const _curPagePre = typeof window.__v1022GetPage === "function" ? window.__v1022GetPage() : "analysis";
      if ((key === "1" || key === "2" || key === "3") && _curPagePre !== "analysis") {
        const ids = ["navAutopilotBtn", "navAnalysisBtn", "navMonitorBtn"];
        const btn = document.getElementById(ids[Number(key) - 1]);
        if (btn) btn.click();
        return "workspace_" + key;
      }
      const _curPage = typeof window.__v1022GetPage === "function" ? window.__v1022GetPage() : "analysis";
      if (key.toLowerCase() === "k") {
        if (_curPage !== "analysis") return false;
        const b = document.querySelector('[data-cmode="kline"]');
        if (b) b.click();
        return "kline";
      }
      if (key.toLowerCase() === "i") {
        if (_curPage !== "analysis") return false;
        const b = document.querySelector('[data-cmode="intraday"]');
        if (b && !b.hidden) b.click();
        return "intraday";
      }
      if (key.toLowerCase() === "p") {
        if (typeof window.__v980OpenMultiStockPK === "function") window.__v980OpenMultiStockPK();
        return "pk";
      }
      return false;
    },
  };

  window.__v980OpenMultiStockPK = function (items) {
    const old = document.getElementById("v980PkModal");
    if (old) old.remove();
    const list = (Array.isArray(items) && items.length ? items : []).slice(0, 4);
    const wrap = document.createElement("div");
    wrap.id = "v980PkModal";
    wrap.setAttribute("role", "dialog");
    wrap.setAttribute("aria-modal", "true");
    wrap.setAttribute("aria-labelledby", "v980PkTitle");
    wrap.className = "v1070-modal-backdrop";
    const _fOpt = (v) => (v != null && Number.isFinite(Number(v)) ? Number(v) : "--");
    const cols = list.length
      ? list.map((x) => `<div class="v1070-stat-card"><div style="font-weight:700;">${String(x.name || x.code || "").replace(/[&<>"']/g, "")}</div><div style="font-size:12px;opacity:.75;margin-top:4px;">策略胜率 ${_fOpt(x.win_rate_pct)}% · 最大回撤 ${_fOpt(x.max_drawdown_pct)}%</div></div>`).join("")
      : `<div style="opacity:.78;font-size:13px;">在自选股或今日决策候选中选择最多 4 只股票，即可并排对比收益、回撤与胜率（快捷键 P）。</div>`;
    wrap.innerHTML = `<div class="v1070-modal-panel">
      <div class="v1070-modal-head">
        <strong id="v980PkTitle" class="v1070-modal-title">多股策略表现对比</strong>
        <button id="v980PkClose" class="secondary-btn" type="button">关闭</button>
      </div>
      <div class="v1070-stat-grid">${cols}</div>
    </div>`;
    const _prevPkFocus = document.activeElement;
    const _closePk = () => {
      wrap.remove();
      if (typeof window.__v1080SyncAppShellInert === "function") window.__v1080SyncAppShellInert();
      try { if (_prevPkFocus && _prevPkFocus.isConnected && _prevPkFocus.focus) _prevPkFocus.focus(); } catch (_) {}
    };
    wrap.__v1070Close = _closePk;
    document.body.appendChild(wrap);
    if (typeof window.__v1080SyncAppShellInert === "function") window.__v1080SyncAppShellInert();
    wrap.addEventListener("click", (e) => { if (e.target === wrap) _closePk(); });
    const cb = document.getElementById("v980PkClose");
    if (cb) {
      cb.onclick = _closePk;
      setTimeout(() => { try { cb.focus(); } catch (_) {} }, 20);
    }
  };

  if (typeof document !== "undefined" && document.addEventListener) {
    document.addEventListener("keydown", (ev) => window.__v980Shortcuts.handleKeydown(ev));
  }
})();


/* === v11.0.0 Wave 4 (W9): 2D Parameter Sensitivity Heatmap Modal === */
(function () {
  const _vEsc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  window.__v1000OpenSensitivityHeatmap = async function (secid) {
    const old = document.getElementById("v1000HeatModal");
    if (old) old.remove();
    const wrap = document.createElement("div");
    wrap.id = "v1000HeatModal";
    const _prevHeatFocus = document.activeElement;
    wrap.setAttribute("role", "dialog");
    wrap.setAttribute("aria-modal", "true");
    wrap.setAttribute("aria-labelledby", "v1000HeatTitle");
    wrap.className = "v1070-modal-backdrop";
    wrap.innerHTML = `<div class="v1070-modal-panel">
      <div class="v1070-modal-head">
        <strong id="v1000HeatTitle" class="v1070-modal-title">策略参数抗压测试（热力图）</strong>
        <button id="v1000HeatClose" class="secondary-btn" type="button">关闭</button>
      </div>
      <div id="v1000HeatBody" class="v1070-modal-body">正在测试不同止损宽度与选股门槛下的收益稳定性...</div>
    </div>`;
    const _closeHeat = () => {
      wrap.remove();
      if (typeof window.__v1080SyncAppShellInert === "function") window.__v1080SyncAppShellInert();
      try { if (_prevHeatFocus && _prevHeatFocus.isConnected && _prevHeatFocus.focus) _prevHeatFocus.focus(); } catch (_) {}
    };
    wrap.__v1070Close = _closeHeat;
    document.body.appendChild(wrap);
    if (typeof window.__v1080SyncAppShellInert === "function") window.__v1080SyncAppShellInert();
    wrap.addEventListener("click", (e) => { if (e.target === wrap) _closeHeat(); });
    document.getElementById("v1000HeatClose").onclick = _closeHeat;
    try { document.getElementById("v1000HeatClose").focus(); } catch (_) {}
    let _heatSeq = 0;
    const loadHeat = async () => {
      const mySeq = ++_heatSeq;
      const bEl = document.getElementById("v1000HeatBody");
      if (!bEl || !wrap.isConnected) return;
      bEl.textContent = "正在测试不同止损宽度与选股门槛下的收益稳定性...";
      try {
        const d = typeof window.apiWithCsrf === "function"
          ? await window.apiWithCsrf("/api/quant/sensitivity", { method: "POST", body: JSON.stringify({ secid: secid || "" }) })
          : await (await fetch("/api/quant/sensitivity", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ secid: secid || "" }) })).json();
        if (mySeq !== _heatSeq || !wrap.isConnected) return;
        const bNow = document.getElementById("v1000HeatBody");
        if (!bNow) return;
        if (!d.ok) {
          bNow.innerHTML = `<div class="v1070-modal-err">${_vEsc(d.error || "计算失败")} <button type="button" class="secondary-btn sm" id="v1000HeatRetry">重试</button></div>`;
          document.getElementById("v1000HeatRetry")?.addEventListener("click", loadHeat);
          return;
        }
        const rows = (d.atr_grid || []).map((a) => {
          const tds = (d.er_grid || []).map((e) => {
            const c = (d.cells || []).find((x) => x.atr_mult === a && x.er_min === e) || {};
            const rv = Number(c.return_pct ?? 0);
            const rTxt = Number.isFinite(rv) ? `${rv > 0 ? "+" : ""}${rv}%` : `${_vEsc(c.return_pct ?? 0)}%`;
            const bg = rv > 15
              ? "color-mix(in srgb, var(--up, #ef4444) 28%, transparent)"
              : (rv > 0 ? "color-mix(in srgb, var(--up, #ef4444) 14%, transparent)" : "color-mix(in srgb, var(--down, #10b981) 18%, transparent)");
            return `<td style="padding:7px;text-align:center;background:${bg};border:1px solid var(--line);font-family:var(--font-mono);"><b>${rTxt}</b><div style="font-size:12px;opacity:.78;">回撤 ${_vEsc(c.max_drawdown_pct ?? 0)}%</div></td>`;
          }).join("");
          return `<tr><th style="padding:6px 8px;text-align:left;font-family:var(--font-mono);">止损 ${_vEsc(a)}倍</th>${tds}</tr>`;
        }).join("");
        const hdrs = (d.er_grid || []).map((e) => `<th style="padding:6px 8px;font-family:var(--font-mono);">顺畅度≥${_vEsc(e)}</th>`).join("");
        const wfa = (d.wfa_segments || []).map((s) => {
          const sv = Number(s.return_pct ?? 0);
          const sTxt = Number.isFinite(sv) ? `${sv > 0 ? "+" : ""}${sv}%` : `${_vEsc(s.return_pct)}%`;
          return `<div class="v1070-stat-card"><b>${_vEsc(s.segment)}</b> (${_vEsc(s.start_date)}~${_vEsc(s.end_date)}) · 收益 <b>${sTxt}</b> · 回撤 ${_vEsc(s.max_drawdown_pct)}%</div>`;
        }).join("");
        bNow.innerHTML = `
          <div style="margin-bottom:10px;">微调参数依然盈利的组合占比：<b>${_vEsc(d.plateau_score_pct)}%</b>（${_vEsc(d.verdict)}）</div>
          <div class="v1070-table-scroll"><table class="v1070-table"><thead><tr><th></th>${hdrs}</tr></thead><tbody>${rows}</tbody></table></div>
          <div style="font-weight:700;margin:12px 0 6px;">分 3 个历史阶段的表现稳定性</div>
          <div style="display:grid;gap:8px;">${wfa}</div>
        `;
      } catch (err) {
        if (mySeq !== _heatSeq || !wrap.isConnected) return;
        const bNow = wrap.querySelector("#v1000HeatBody");
        if (!bNow) return;
        bNow.innerHTML = `<div class="v1070-modal-err">请求异常：${_vEsc((err && err.message) || err)} <button type="button" class="secondary-btn sm" id="v1000HeatRetry">重试</button></div>`;
        wrap.querySelector("#v1000HeatRetry")?.addEventListener("click", loadHeat);
      }
    };
    loadHeat();
  };

})();


/* === v11.0.0 Full User-Perceptible Closure: W5 CSV Slippage UI, W6 Live Stop Alerts, W7 ? Sheet, W10 Auto 4-Stock PK, W11 Journal UI === */
(function () {
  const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  function makeModal(id, title, bodyHtml) {
    const old = document.getElementById(id);
    if (old) old.remove();
    const prevFocus = document.activeElement;
    const wrap = document.createElement("div");
    wrap.id = id;
    wrap.setAttribute("role", "dialog");
    wrap.setAttribute("aria-modal", "true");
    wrap.setAttribute("aria-labelledby", `${id}_title`);
    wrap.className = "v1070-modal-backdrop is-elevated";
    wrap.innerHTML = `<div class="v1070-modal-panel is-wide">
      <div class="v1070-modal-head">
        <strong id="${id}_title" class="v1070-modal-title">${esc(title)}</strong>
        <button id="${id}_close" class="secondary-btn" type="button">关闭</button>
      </div>
      <div id="${id}_body" data-modal-body="1" class="v1070-modal-body">${bodyHtml}</div>
    </div>`;
    const closeSelf = () => {
      wrap.remove();
      if (typeof window.__v1080SyncAppShellInert === "function") window.__v1080SyncAppShellInert();
      try { if (prevFocus && prevFocus.isConnected && typeof prevFocus.focus === "function") prevFocus.focus(); } catch (_) {}
    };
    wrap.__v1070Close = closeSelf;
    document.body.appendChild(wrap);
    if (typeof window.__v1080SyncAppShellInert === "function") window.__v1080SyncAppShellInert();
    wrap.addEventListener("click", (e) => { if (e.target === wrap) closeSelf(); });
    const closeBtn = document.getElementById(`${id}_close`);
    if (closeBtn) {
      closeBtn.onclick = closeSelf;
      setTimeout(() => {
        const firstFocus = wrap.querySelector("input:not([type=hidden]), select, textarea, button");
        try { (firstFocus || closeBtn).focus(); } catch (_) {}
      }, 20);
    }
    return wrap;
  }

  const _v1010Notify = (title, msg, type = "info") => {
    if (typeof window.toast === "function") window.toast(title, msg, type, 4200);
    else if (typeof alert === "function") alert(msg ? `${title}：${msg}` : title);
  };

  // W5: Broker CSV Upload & Slippage Attribution Modal
  window.__v1010OpenCsvImportModal = async function () {
    const _csvWrap = makeModal("v1010CsvModal", "券商交割单导入与成交价对比", `
      <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-bottom:12px;">
        <button id="v1010CsvPickBtn" class="primary-btn" type="button">选择券商交割单 (.csv)</button>
        <input id="v1010CsvInput" type="file" accept=".csv,.txt" style="display:none" />
        <span style="opacity:.75;font-size:12px;">支持东财/同花顺/华泰/中信导出的交割单，自动对比策略参考价，算出成交偏差与执行评分。</span>
      </div>
      <div id="v1010CsvResult">正在加载历史记录...</div>
    `);
    const _sideLabel = (s) => {
      const u = String(s || "").toUpperCase();
      if (u === "BUY") return "买入";
      if (u === "SELL") return "卖出";
      return String(s || "--");
    };
    const _bpsToPct = (v) => {
      if (v == null || !Number.isFinite(Number(v))) return "--";
      const pct = Number(v) / 100;
      return `${pct > 0 ? "+" : ""}${pct.toFixed(2)}%`;
    };
    const renderAttr = (d) => {
      const el = document.getElementById("v1010CsvResult");
      if (!el) return;
      if (!d || !d.total_fills) {
        el.innerHTML = `<div style="opacity:.7;">暂未导入交割单记录，点击上方按钮上传表格即可查看成交偏差分析。</div>`;
        return;
      }
      const _n = (v, fb = "--") => (v != null && Number.isFinite(Number(v)) ? String(Number(v)) : fb);
      const rows = (d.rows || []).slice(0, 30).map((r) => `<tr><td>${esc(r.date)}</td><td class="mono">${esc(r.code)} ${esc(r.name)}</td><td>${esc(_sideLabel(r.side))}</td><td class="mono">${esc(_n(r.price))}</td><td>${esc(_n(r.shares))}</td><td class="mono">${esc(_n(r.ref_price))}</td><td>${esc(r.match_lag || "--")}</td><td class="mono">${_bpsToPct(r.slippage_bps)}</td></tr>`).join("");
      const _discTxt = (d.discipline_score == null || !Number.isFinite(Number(d.discipline_score))) ? "--（未匹配信号）" : `${Number(d.discipline_score)} / 100`;
      const _csvCoach = d.coach_advice || "导入券商交割单并匹配系统信号后，将自动诊断买入追高与卖出滑点习惯。";
      el.innerHTML = `
        <div class="v1060-coach-banner">
          <b>🧭 智能习惯体检与纠偏建议：</b>${esc(_csvCoach)}
          ${(d.buy_chase_avg_bps != null || d.sell_slip_avg_bps != null) ? `<div style="margin-top:3px;opacity:.85;">买入追高均偏差：<b>${_bpsToPct(d.buy_chase_avg_bps)}</b> · 卖出滑点均偏差：<b>${_bpsToPct(d.sell_slip_avg_bps)}</b>（已匹配 ${_n(d.matched_signals, "0")}/${_n(d.total_fills, "0")} 笔）</div>` : ""}
        </div>
        <div class="v1070-stat-grid">
          <div class="v1070-stat-card"><div class="v1070-stat-lbl">总成交笔数</div><b>${_n(d.total_fills, "0")}</b></div>
          <div class="v1070-stat-card"><div class="v1070-stat-lbl">平均成交偏差</div><b>${_bpsToPct(d.avg_slippage_bps)}</b></div>
          <div class="v1070-stat-card"><div class="v1070-stat-lbl">偏差影响金额</div><b>¥${_n(d.total_slippage_yuan, "0")}</b></div>
          <div class="v1070-stat-card"><div class="v1070-stat-lbl">执行纪律分</div><b>${esc(_discTxt)}</b></div>
        </div>
        <div class="v1070-table-scroll"><table class="v1070-table"><thead><tr><th>日期</th><th>股票</th><th>买卖方向</th><th>成交价</th><th>股数</th><th>参考信号价</th><th>匹配方式</th><th>成交偏差</th></tr></thead><tbody>${rows}</tbody></table></div>
      `;
    };
    let _csvSeq = 0;
    const loadCsvAttr = async () => {
      const mySeq = ++_csvSeq;
      const el = document.getElementById("v1010CsvResult");
      if (!el || !_csvWrap.isConnected) return;
      el.textContent = "正在加载历史记录...";
      try {
        const d = await (await fetch("/api/ledger/attribution")).json();
        if (mySeq !== _csvSeq || !_csvWrap.isConnected) return;
        renderAttr(d);
      } catch (err) {
        if (mySeq !== _csvSeq || !_csvWrap.isConnected) return;
        const elNow = document.getElementById("v1010CsvResult");
        if (!elNow) return;
        elNow.innerHTML = `<div class="v1070-modal-err">加载交割单记录失败：${esc((err && err.message) || "网络异常")} <button type="button" class="secondary-btn sm" id="v1010CsvRetry">重试</button></div>`;
        document.getElementById("v1010CsvRetry")?.addEventListener("click", loadCsvAttr);
      }
    };
    loadCsvAttr();
    document.getElementById("v1010CsvPickBtn").onclick = () => document.getElementById("v1010CsvInput").click();
    document.getElementById("v1010CsvInput").onchange = async (ev) => {
      const f = ev.target.files && ev.target.files[0];
      if (!f) return;
      const btn = document.getElementById("v1010CsvPickBtn");
      if (btn) btn.disabled = true;
      try {
        const buf = await f.arrayBuffer();
        let txt = new TextDecoder("utf-8").decode(buf);
        if (txt.includes("�")) { try { txt = new TextDecoder("gb18030").decode(buf); } catch (_) {} }
        const r = await window.apiWithCsrf("/api/ledger/import_csv", { method: "POST", body: JSON.stringify({ csv_text: txt }) });
        if (!document.getElementById("v1010CsvResult")) return;
        renderAttr(r);
        const impCnt = Number(r.imported_count || 0);
        if (impCnt === 0) {
          const colsHint = Array.isArray(r.expected_columns) && r.expected_columns.length
            ? r.expected_columns.join(" / ")
            : "证券代码 / 成交日期 / 买卖标志 / 成交价格 / 成交数量";
          _v1010Notify("未解析到有效成交", r.warning || `请检查 CSV 表头是否包含标准列名：${colsHint}`, "warn");
        } else {
          _v1010Notify("交割单导入成功", `本次新增 ${impCnt} 笔，去重后累计 ${r.total_fills || 0} 笔`, "success");
        }
      } catch (err) {
        _v1010Notify("导入交割单失败", (err && err.message) || "请检查文件格式或稍后重试", "error");
      } finally {
        if (btn) btn.disabled = false;
        ev.target.value = "";
      }
    };
  };

  // W11: Trade Journal & Theme-Tag Win-Rate Modal
  const _MOOD_ZH = { calm: "冷静", anxious: "焦虑", greedy: "贪婪", fearful: "恐惧", impulsive: "冲动" };
  const _moodLabel = (m) => _MOOD_ZH[String(m || "calm").toLowerCase()] || String(m || "冷静");
  window.__v1010OpenJournalModal = async function () {
    const _jWrap = makeModal("v1010JournalModal", "交易复盘日记与标签胜率统计", `
      <div class="v1070-form-grid">
        <input id="v1010JCode" class="v1070-input" placeholder="股票代码 (如 688017)" />
        <input id="v1010JPnl" class="v1070-input" type="number" step="0.1" placeholder="盈亏% (如 18.5)" />
        <select id="v1010JMood" class="v1070-input" aria-label="交易情绪">
          <option value="calm" selected>情绪：冷静</option>
          <option value="anxious">情绪：焦虑</option>
          <option value="greedy">情绪：贪婪</option>
          <option value="fearful">情绪：恐惧</option>
          <option value="impulsive">情绪：冲动</option>
        </select>
        <input id="v1010JTags" class="v1070-input" placeholder="标签逗号分隔 (机器人主线,突破)" />
      </div>
      <textarea id="v1010JNote" class="v1070-textarea" rows="3" placeholder="记录本次买卖逻辑、执行纪律与复盘教训..."></textarea>
      <div style="margin-bottom:14px;"><button id="v1010JSaveBtn" class="primary-btn" type="button">保存复盘笔记</button></div>
      <div id="v1010JList">正在加载复盘记录...</div>
    `);
    let _jSeq = 0;
    const _jNum = (v, fb = "--") => (v != null && Number.isFinite(Number(v)) ? String(Number(v)) : fb);
    const loadList = async () => {
      const mySeq = ++_jSeq;
      const el = document.getElementById("v1010JList");
      if (!el || !_jWrap.isConnected) return;
      try {
        const d = await (await fetch("/api/journal/list")).json();
        if (mySeq !== _jSeq || !_jWrap.isConnected) return;
        const elNow = document.getElementById("v1010JList");
        if (!elNow) return;
        const tagsHtml = (d.tag_stats || []).map((t) => `<span class="v1070-pill"><b>${esc(t.tag)}</b> · ${_jNum(t.count, "0")}笔 · 胜率 ${_jNum(t.win_rate_pct)}% · 均 ${_jNum(t.avg_pnl_pct)}%</span>`).join("") || "<span style='opacity:.65;'>暂无标签统计</span>";
        const itemsHtml = (d.items || []).slice(0, 20).map((it) => {
          const codePart = (it.code || it.trade_id) ? `<b>${esc(it.code || it.trade_id)}</b>` : "";
          const namePart = it.name ? `<span>${esc(it.name)}</span>` : "";
          const moodTxt = it.mood ? _moodLabel(it.mood) : "";
          const moodPart = moodTxt ? `<span class="v1070-pill">${esc(moodTxt)}</span>` : "";
          const pnlPart = `盈亏 ${it.pnl_pct != null && Number.isFinite(Number(it.pnl_pct)) ? Number(it.pnl_pct) + "%" : "--"}`;
          const timePart = it.updated_at ? `<span style="opacity:.75;font-size:12px;">${esc(it.updated_at)}</span>` : "";
          const headHtml = [codePart, namePart, moodPart, pnlPart, timePart].filter(Boolean).join(" · ");
          return `<div style="padding:8px;border-bottom:1px dashed var(--line);">${headHtml}<div style="margin-top:4px;">${esc(it.note_md)}</div></div>`;
        }).join("") || "<div style='opacity:.65;'>暂无复盘笔记</div>";
        const _cr = d.coach_report || null;
        const _moodHtml = (d.by_mood || []).map((m) => `<span class="v1070-pill">情绪：${esc(_moodLabel(m.mood))} · ${_jNum(m.count, "0")}笔 · 均 ${_jNum(m.avg_pnl_pct)}%</span>`).join("");
        const _coachHtml = _cr ? `<div class="v1060-coach-banner"><b>🧭 智能习惯体检与纠偏建议：</b>${esc(_cr.summary || "")}${_cr.mood_impact ? `<div style="margin-top:3px;opacity:.85;">情绪诊断：${esc(_cr.mood_impact)}</div>` : ""}</div>` : "";
        elNow.innerHTML = `${_coachHtml}${_moodHtml ? `<div style="margin-bottom:8px;">${_moodHtml}</div>` : ""}<div style="margin-bottom:10px;">${tagsHtml}</div><div>${itemsHtml}</div>`;
      } catch (err) {
        if (mySeq !== _jSeq || !_jWrap.isConnected) return;
        const elNow = document.getElementById("v1010JList");
        if (!elNow) return;
        elNow.innerHTML = `<div class="v1070-modal-err">加载复盘记录失败：${esc((err && err.message) || "网络异常")} <button type="button" class="secondary-btn sm" id="v1010JRetry">重试</button></div>`;
        document.getElementById("v1010JRetry")?.addEventListener("click", loadList);
      }
    };
    loadList();
    document.getElementById("v1010JSaveBtn").onclick = async () => {
      const btn = document.getElementById("v1010JSaveBtn");
      const codeEl = document.getElementById("v1010JCode");
      const noteEl = document.getElementById("v1010JNote");
      const code = (codeEl && codeEl.value || "").trim();
      const pnlRaw = (document.getElementById("v1010JPnl") || {}).value || "";
      const mood = (document.getElementById("v1010JMood") || {}).value || "calm";
      const tags = ((document.getElementById("v1010JTags") || {}).value || "").split(/[,，]/).map((s) => s.trim()).filter(Boolean);
      const note = (noteEl && noteEl.value || "").trim();
      if (!note && !code) {
        _v1010Notify("请填写复盘内容", "请至少输入股票代码或复盘笔记后再保存", "warn");
        if (noteEl) noteEl.focus();
        return;
      }
      if (btn) btn.disabled = true;
      try {
        await window.apiWithCsrf("/api/journal/save", {
          method: "POST",
          body: JSON.stringify({ trade_id: "j_" + Date.now(), code, mood, pnl_pct: pnlRaw !== "" ? Number(pnlRaw) : null, tags, note_md: note }),
        });
        if (noteEl) noteEl.value = "";
        loadList();
        _v1010Notify("复盘笔记已保存", `已记录情绪「${_moodLabel(mood)}」`, "success");
      } catch (err) {
        _v1010Notify("保存复盘笔记失败", (err && err.message) || "请稍后重试", "error");
      } finally {
        if (btn) btn.disabled = false;
      }
    };
  };

  // W10: Auto-populate 4-Stock PK Modal from live watchlist/radar
  const _origPk = window.__v980OpenMultiStockPK;
  window.__v980OpenMultiStockPK = async function (items) {
    const cands = (Array.isArray(items) && items.length)
      ? items.slice(0, 4)
      : (typeof window.__v1010GetCandidateSecids === "function" ? window.__v1010GetCandidateSecids() : []);
    if (!cands.length) return _origPk && _origPk([]);
    const _pkWrap = makeModal("v980PkModal", "多股策略表现对比", `<div>正在同时拉取 ${cands.length} 只自选股的策略表现...</div>`);
    window.__v980PkReqSeq = (window.__v980PkReqSeq || 0) + 1;
    const _myPkSeq = window.__v980PkReqSeq;
    const _pkMode = (typeof window.__v1080GetMode === "function" && window.__v1080GetMode()) || "s1_vol_tgt";
    const results = await Promise.all(cands.map(async (c) => {
      try {
        const r = typeof window.apiWithCsrf === "function"
          ? await window.apiWithCsrf("/api/analyze", { method: "POST", body: JSON.stringify({ secid: c.secid, mode: _pkMode, range: "1y" }) })
          : await (await fetch("/api/analyze", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ secid: c.secid, mode: _pkMode, range: "1y" }) })).json();
        const m = (r && r.metrics) || {};
        return {
          name: (r && r.meta && r.meta.name) || c.name,
          code: (r && r.meta && r.meta.code) || c.code,
          ret: Number.isFinite(Number(m.total_return_pct)) ? Number(m.total_return_pct) : null,
          mdd: Number.isFinite(Number(m.max_drawdown_pct)) ? Number(m.max_drawdown_pct) : null,
          wr: Number.isFinite(Number(m.win_rate_pct)) ? Number(m.win_rate_pct) : null,
          action: (r && r.latest && r.latest.action_label) || "--",
        };
      } catch (_) {
        return { name: c.name, code: c.code, ret: null, mdd: null, wr: null, action: "拉取失败" };
      }
    }));
    if (_myPkSeq !== window.__v980PkReqSeq || !_pkWrap.isConnected) return;
    const body = _pkWrap.querySelector("[data-modal-body]");
    if (body) {
      const _fmtPct = (v) => (v != null && Number.isFinite(Number(v)) ? `${Number(v)}%` : "--");
      body.innerHTML = `<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(165px,1fr));gap:10px;">${results.map((x) => `
        <div style="padding:12px;border:1px solid var(--border);border-radius:12px;">
          <div style="font-weight:700;font-size:14px;">${esc(x.name)} <span style="opacity:.65;font-size:12px;">${esc(x.code)}</span></div>
          <div style="margin-top:8px;font-size:12.5px;">策略区间收益：<b>${_fmtPct(x.ret)}</b></div>
          <div style="font-size:12.5px;">最大回撤：<b>${_fmtPct(x.mdd)}</b></div>
          <div style="font-size:12.5px;">历史胜率：<b>${_fmtPct(x.wr)}</b></div>
          <div style="font-size:12.5px;margin-top:4px;">当前信号：<b>${esc(x.action)}</b></div>
        </div>`).join("")}</div>`;
    }
  };

  // W7: Shortcut Cheat Sheet Modal ('?') + J/C/H/? keys
  window.__v1010OpenShortcutSheet = function () {
    const rows = [
      ["/ 或 Ctrl+K", "聚焦股票搜索框"],
      ["1 / 2 / 3", "切换今日 / 行情 / 持仓"],
      ["K / I", "切换日K / 日内分时"],
      ["P", "打开多股策略表现对比"],
      ["H", "打开当前股票策略参数抗压测试（热力图）"],
      ["C", "打开券商交割单导入与成交价对比"],
      ["J", "打开交易复盘日记与标签胜率"],
      ["?", "打开快捷键一览"],
      ["Esc", "关闭当前弹窗"],
    ].map(([k, v]) => `<tr><td style="padding:6px 10px;font-family:var(--font-mono);font-weight:700;">${esc(k)}</td><td style="padding:6px 10px;">${esc(v)}</td></tr>`).join("");
    makeModal("v1010KeysModal", "全局键盘快捷键一览", `<div class="v1070-table-scroll"><table class="v1070-table"><tbody>${rows}</tbody></table></div>`);
  };

  if (window.__v980Shortcuts) {
    const _prevKd = window.__v980Shortcuts.handleKeydown.bind(window.__v980Shortcuts);
    window.__v980Shortcuts.handleKeydown = function (ev) {
      const r = _prevKd(ev);
      if (r) return r;
      if (!ev || ev.ctrlKey || ev.metaKey || ev.altKey || ev.isComposing || ev.keyCode === 229) return false;
      if (window.__v980Shortcuts.isModalOpen && window.__v980Shortcuts.isModalOpen()) return false;
      const _t = ev.target;
      if (_t && (["INPUT", "TEXTAREA", "SELECT"].includes(String(_t.tagName || "").toUpperCase()) || Boolean(_t.isContentEditable))) return false;
      const k = String(ev.key || "").toLowerCase();
      if (k === "h") { window.__v1000OpenSensitivityHeatmap && window.__v1000OpenSensitivityHeatmap(window.__v1000GetSelectedSecid ? window.__v1000GetSelectedSecid() : ""); return "heatmap"; }
      if (k === "c") { window.__v1010OpenCsvImportModal(); return "csv"; }
      if (k === "j") { window.__v1010OpenJournalModal(); return "journal"; }
      if (k === "?") { window.__v1010OpenShortcutSheet(); return "help"; }
      return false;
    };
  }

  // W4 + W6: Register live stop-loss alert polling on __v970Scheduler
  window.__v1080RegisterStopAlertsPoll = function () {
    if (document.body && document.body.classList.contains("v15-clean-mode")) return;
    if (window.__v970Scheduler) {
      window.__v1060ToastedStopAlerts = window.__v1060ToastedStopAlerts || {};
      window.__v970Scheduler.register("v1010_stop_loss_alerts", async () => {
        try {
          const r = await (await fetch("/api/monitor/stop_alerts")).json();
          const alerts = Array.isArray(r.alerts) ? r.alerts : [];
          const nextMap = {};
          for (const a of alerts) {
            if (!a || typeof a !== "object") continue;
            if (a.secid) nextMap[a.secid] = a;
            const dkey = `${a.secid || ""}:${a.kind || ""}:${a.day || ""}`;
            const canSysNotif = (typeof Notification !== "undefined" && Notification.permission === "granted");
            if (canSysNotif && !window.__v1060ToastedStopAlerts[dkey + ":sys"]) {
              window.__v1060ToastedStopAlerts[dkey + ":sys"] = true;
              new Notification("浩子搞钱助手 · 止损预警", { body: a.message });
            }
            if (!window.__v1060ToastedStopAlerts[dkey]) {
              window.__v1060ToastedStopAlerts[dkey] = true;
              const tLvl = (a.kind === "URGENT_STOP_LOSS" || a.kind === "STOP_BREACH") ? "error" : (a.kind === "LOCK_18" ? "info" : "warn");
              if (typeof window.toast === "function") {
                window.toast("持仓风控预警", a.message || "", tLvl, 7000);
              }
            }
          }
          window.__v1060StopAlertsMap = nextMap;
          const sig = alerts
            .map((a) => `${a?.secid || ""}|${a?.kind || ""}|${a?.day || ""}|${a?.message || ""}`)
            .sort()
            .join(";");
          if (sig !== window.__v1870LastStopAlertsSig) {
            window.__v1870LastStopAlertsSig = sig;
            if (typeof window.__v1080RenderWatchlist === "function") window.__v1080RenderWatchlist();
          }
        } catch (_) {}
      }, 30000);
    }
  };
  window.addEventListener("DOMContentLoaded", () => {
    window.__v1080RegisterStopAlertsPoll();
  });
})();

/* === v11.0.0 Windows Improvements: NW1 (TWRR Cashflow Modal) + NW2 (CSRF Helper) + NW3 (Execution Window & Lot Calc) === */
(function () {
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  let _cachedCsrf = "";
  let _csrfInflight = null;

  // [DO_NOT_DELETE] 全局 CSRF 令牌缓存与单飞请求守卫：apiWithCsrf 在所有写操作自动注入 X-Haozi-CSRF 头，遇 403 自动 forceRefresh 重试一次
  // [TROUBLESHOOTING] 写接口持续 403 时，检查后端 /api/system/csrf 是否同源可用以及浏览器是否拦截了本地会话
  window.__v1020GetCsrfToken = async function (forceRefresh) {
    if (forceRefresh) {
      _cachedCsrf = "";
      _csrfInflight = null;
    }
    if (_cachedCsrf) return _cachedCsrf;
    if (_csrfInflight) return _csrfInflight;
    _csrfInflight = (async () => {
      try {
        const resp = await fetch("/api/system/csrf", { cache: "no-store" });
        if (resp && resp.ok) {
          const r = await resp.json();
          if (r && r.csrf_token) _cachedCsrf = String(r.csrf_token);
        }
      } catch (_) {}
      return _cachedCsrf;
    })().finally(() => { _csrfInflight = null; });
    return _csrfInflight;
  };

  async function apiWithCsrf(url, opts) {
    const o = Object.assign({ method: "POST" }, opts || {});
    const timeoutMs = Math.max(1000, Number(o.timeout) || 30000);
    const extSignal = o.signal || null;
    const fetchOpts = Object.assign({}, o);
    delete fetchOpts.timeout;
    delete fetchOpts.signal;
    const doFetch = async (forceRefresh) => {
      const tok = await window.__v1020GetCsrfToken(Boolean(forceRefresh));
      const headers = Object.assign({ "Content-Type": "application/json" }, fetchOpts.headers || {}, tok ? { "X-Haozi-CSRF": tok } : {});
      const ctrl = typeof AbortController === "function" ? new AbortController() : null;
      let timedOut = false;
      const onExtAbort = () => { if (ctrl) ctrl.abort(); };
      if (extSignal && ctrl) {
        if (extSignal.aborted) ctrl.abort();
        else extSignal.addEventListener("abort", onExtAbort, { once: true });
      }
      const timer = ctrl ? setTimeout(() => { timedOut = true; ctrl.abort(); }, timeoutMs) : null;
      try {
        return await fetch(url, Object.assign({}, fetchOpts, { headers, signal: ctrl ? ctrl.signal : extSignal || undefined }));
      } catch (err) {
        if (err && err.name === "AbortError") {
          if (extSignal && extSignal.aborted && !timedOut) {
            const ae = new Error("请求已取消");
            ae.name = "AbortError";
            ae.isAborted = true;
            throw ae;
          }
          throw new Error(`请求超时（${Math.max(1, Math.round(timeoutMs / 1000))}秒），请稍后重试`);
        }
        throw err;
      } finally {
        if (timer) clearTimeout(timer);
        if (extSignal && ctrl) extSignal.removeEventListener("abort", onExtAbort);
      }
    };
    let resp = await doFetch(false);
    if (resp.status === 403) {
      resp = await doFetch(true);
    }
    let data = null;
    try { data = await resp.json(); } catch (_) { data = null; }
    if (!resp.ok) {
      const _stMsg = resp.status === 403 ? "安全校验未通过，请刷新页面后重试"
        : (resp.status === 404 ? "未找到对应的功能或数据，请稍后重试"
        : (resp.status >= 500 ? "本地服务暂时繁忙，请稍后重试" : "操作未能完成，请检查输入后重试"));
      throw new Error((data && data.error) || _stMsg);
    }
    if (data && data.ok === false) {
      throw new Error(data.error || "操作未能完成，请稍后重试");
    }
    return data;
  }
  window.apiWithCsrf = apiWithCsrf;

  // NW1: Real Cash-Flow & Real Return / XIRR Modal
  window.__v1020OpenCashflowModal = async function () {
    const old = document.getElementById("v1020CashflowModal");
    if (old) old.remove();
    const prevFocus = document.activeElement;
    const wrap = document.createElement("div");
    wrap.id = "v1020CashflowModal";
    wrap.setAttribute("role", "dialog");
    wrap.setAttribute("aria-modal", "true");
    wrap.setAttribute("aria-labelledby", "v1020CfTitle");
    wrap.className = "v1070-modal-backdrop is-elevated";
    wrap.innerHTML = `<div class="v1070-modal-panel">
      <div class="v1070-modal-head">
        <strong id="v1020CfTitle" class="v1070-modal-title">实盘转入转出与真实收益率</strong>
        <button id="v1020CfClose" class="secondary-btn" type="button">关闭</button>
      </div>
      <div id="v1020CfStats" class="v1070-stat-grid"></div>
      <div class="v1070-form-grid">
        <select id="v1020CfType" class="v1070-input">
          <option value="deposit">入金 (转入)</option>
          <option value="withdraw">出金 (转出)</option>
        </select>
        <input id="v1020CfAmount" class="v1070-input" type="number" step="0.01" placeholder="金额 (元，如 50000)" />
        <input id="v1020CfEqBefore" class="v1070-input" type="number" step="0.01" placeholder="操作前总资产 (留空沿用上笔)" />
        <input id="v1020CfCurEq" class="v1070-input" type="number" step="0.01" placeholder="当前实盘总资产 (估值)" />
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px;">
        <input id="v1020CfNote" class="v1070-input" placeholder="备注（如：银证转账加仓 / 盈利提取）" style="flex:1;min-width:180px;" />
        <button id="v1020CfSubmit" class="secondary-btn" type="button">保存记录并算收益率</button>
        <button id="v1020CfRecalc" class="secondary-btn" type="button">按当前总资产重算</button>
      </div>
      <div id="v1020CfList" style="font-size:12.5px;">加载中...</div>
    </div>`;
    const closeSelf = () => {
      wrap.remove();
      if (typeof window.__v1080SyncAppShellInert === "function") window.__v1080SyncAppShellInert();
      try { if (prevFocus && prevFocus.isConnected && typeof prevFocus.focus === "function") prevFocus.focus(); } catch (_) {}
    };
    wrap.__v1070Close = closeSelf;
    document.body.appendChild(wrap);
    if (typeof window.__v1080SyncAppShellInert === "function") window.__v1080SyncAppShellInert();
    wrap.addEventListener("click", (e) => { if (e.target === wrap) closeSelf(); });
    document.getElementById("v1020CfClose").onclick = closeSelf;
    try { document.getElementById("v1020CfAmount").focus(); } catch (_) {}

    const render = (d) => {
      const statsEl = document.getElementById("v1020CfStats");
      const listEl = document.getElementById("v1020CfList");
      if (!statsEl || !listEl) return;
      const tw = Number(d.twrr_pct || 0);
      const col = tw >= 0 ? "var(--up)" : "var(--down)";
      const fmtOptPct = (v) => (v == null || !Number.isFinite(Number(v))) ? "--" : `${Number(v) >= 0 ? "+" : ""}${Number(v).toFixed(2)}%`;
      const _bgTxt = fmtOptPct(d.behavior_gap_pct);
      const _diagBanner = d.ledger_diagnosis ? `<div class="v1060-coach-banner" style="grid-column:1/-1;"><b>🧭 智能习惯体检与纠偏建议：</b>${esc(d.ledger_diagnosis)}（累计净赚 ¥${Number(d.total_profit_yuan || 0).toLocaleString()} · 最大回撤 ${Number(d.max_drawdown_pct || 0).toFixed(1)}% · 择时行为差 ${_bgTxt}）</div>` : "";
      statsEl.innerHTML = `${_diagBanner}
        <div class="v1070-stat-card"><div class="v1070-stat-lbl">真实投资收益率</div><div class="v1070-stat-val" style="color:${col};">${tw >= 0 ? "+" : ""}${tw.toFixed(2)}%</div></div>
        <div class="v1070-stat-card"><div class="v1070-stat-lbl">资金加权年化 (XIRR)</div><div class="v1070-stat-val">${fmtOptPct(d.xirr_pct)}</div></div>
        <div class="v1070-stat-card"><div class="v1070-stat-lbl">策略年化收益率</div><div class="v1070-stat-val">${fmtOptPct(d.annualized_twrr_pct)}</div></div>
        <div class="v1070-stat-card"><div class="v1070-stat-lbl">账户累计净值</div><div class="v1070-stat-val">${Number(d.cumulative_nav || 1).toFixed(4)}</div></div>
        <div class="v1070-stat-card"><div class="v1070-stat-lbl">净投入本金</div><div class="v1070-stat-val sm">¥${Number(d.net_contributed || 0).toLocaleString()}</div></div>
        <div class="v1070-stat-card"><div class="v1070-stat-lbl">总入金 / 总出金</div><div class="v1070-stat-val sm">¥${Number(d.total_deposit || 0).toLocaleString()} / ¥${Number(d.total_withdraw || 0).toLocaleString()}</div></div>`;
      const rows = (d.flows || []).slice().reverse().map((f) => `<tr><td>${esc(f.date)}</td><td style="font-weight:700;color:${f.type === "deposit" ? "var(--ok)" : "var(--amber)"};">${f.type === "deposit" ? "入金" : "出金"}</td><td class="mono">¥${Number(f.amount || 0).toLocaleString()}</td><td class="mono">¥${Number(f.equity_before || 0).toLocaleString()} → ¥${Number(f.equity_after || 0).toLocaleString()}</td><td style="opacity:.82;">${esc(f.note || "-")}</td></tr>`).join("");
      listEl.innerHTML = rows
        ? `<div class="v1070-table-scroll"><table class="v1070-table"><thead><tr><th>日期</th><th>类型</th><th>金额</th><th>资产变动</th><th>备注</th></tr></thead><tbody>${rows}</tbody></table></div>`
        : `<div style="opacity:.72;padding:10px 0;">暂无转入/转出记录。录入首笔转入资金后，系统会自动剔除加减钱影响，算出你的真实投资收益率。</div>`;
    };

    let _cfSeq = 0;
    const load = async () => {
      const mySeq = ++_cfSeq;
      const listEl = document.getElementById("v1020CfList");
      if (!listEl || !wrap.isConnected) return;
      try {
        const ce = String((document.getElementById("v1020CfCurEq") || {}).value ?? "").trim();
        if (ce !== "") {
          const ceNum = Number(ce);
          if (!Number.isFinite(ceNum) || ceNum < 0 || ceNum > 1e10) {
            if (typeof window.toast === "function") window.toast("总资产填写有误", "当前总资产不能为负数且不可超过 100 亿元", "warn", 4000);
            return;
          }
        }
        const qs = ce !== "" ? `?current_equity=${encodeURIComponent(ce)}` : "";
        const d = await (await fetch("/api/ledger/twrr" + qs)).json();
        if (mySeq !== _cfSeq || !wrap.isConnected) return;
        render(d);
      } catch (err) {
        if (mySeq !== _cfSeq || !wrap.isConnected) return;
        const listNow = document.getElementById("v1020CfList");
        if (!listNow) return;
        listNow.innerHTML = `<div class="v1070-modal-err">加载资金流水失败：${esc((err && err.message) || "网络异常")} <button type="button" class="secondary-btn sm" id="v1020CfRetry">重试</button></div>`;
        document.getElementById("v1020CfRetry")?.addEventListener("click", load);
      }
    };

    document.getElementById("v1020CfRecalc").onclick = () => load();
    document.getElementById("v1020CfSubmit").onclick = async () => {
      const btn = document.getElementById("v1020CfSubmit");
      const type = document.getElementById("v1020CfType").value;
      const amount = Number(document.getElementById("v1020CfAmount").value);
      const eqBeforeRaw = String(document.getElementById("v1020CfEqBefore").value ?? "").trim();
      const curEqRaw = String(document.getElementById("v1020CfCurEq").value ?? "").trim();
      const note = document.getElementById("v1020CfNote").value;
      const _cfNotify = (title, msg, tp = "info") => {
        if (typeof window.toast === "function") window.toast(title, msg, tp, 4000);
        else if (typeof alert === "function") alert(msg ? `${title}：${msg}` : title);
      };
      if (!(amount > 0) || !Number.isFinite(amount) || amount > 1e9) { _cfNotify("金额填写有误", "请输入大于 0 且不超过 10 亿元的有效金额", "warn"); return; }
      if (eqBeforeRaw !== "") {
        const eb = Number(eqBeforeRaw);
        if (!Number.isFinite(eb) || eb < 0 || eb > 1e10) { _cfNotify("操作前总资产有误", "总资产不能为负数且不可超过 100 亿元", "warn"); return; }
      }
      if (curEqRaw !== "") {
        const ce = Number(curEqRaw);
        if (!Number.isFinite(ce) || ce < 0 || ce > 1e10) { _cfNotify("当前总资产有误", "当前总资产不能为负数且不可超过 100 亿元", "warn"); return; }
      }
      if (btn) btn.disabled = true;
      try {
        const resp = await apiWithCsrf("/api/ledger/cashflow", {
          method: "POST",
          body: JSON.stringify({
            type,
            amount,
            equity_before: eqBeforeRaw !== "" ? Number(eqBeforeRaw) : null,
            current_equity: curEqRaw !== "" ? Number(curEqRaw) : null,
            note,
          }),
        });
        if (!resp || !resp.ok) { _cfNotify("保存失败", (resp && resp.error) || "请检查输入后重试", "error"); return; }
        const _cfAmtEl = document.getElementById("v1020CfAmount");
        const _cfNoteEl = document.getElementById("v1020CfNote");
        if (_cfAmtEl) _cfAmtEl.value = "";
        if (_cfNoteEl) _cfNoteEl.value = "";
        if (wrap && wrap.isConnected) render(resp);
        _cfNotify("资金流水已记录", "真实投资收益率已更新", "success");
      } catch (err) {
        _cfNotify("保存失败", (err && err.message) || "请稍后重试", "error");
      } finally {
        if (btn) btn.disabled = false;
      }
    };
    load();
  };

  // NW3: A-Share 09:15-09:25 Call Auction & 14:45-14:57 Close Confirm Execution Window + Lot Calculator
  function _getBjParts(nowDate) {
    const d = nowDate instanceof Date ? nowDate : new Date();
    const utcMs = d.getTime() + d.getTimezoneOffset() * 60000;
    const bj = new Date(utcMs + 8 * 3600000);
    return {
      day: bj.getDay(),
      hh: bj.getHours(),
      mm: bj.getMinutes(),
      ss: bj.getSeconds(),
      secOfDay: bj.getHours() * 3600 + bj.getMinutes() * 60 + bj.getSeconds(),
      clock: `${String(bj.getHours()).padStart(2, "0")}:${String(bj.getMinutes()).padStart(2, "0")}:${String(bj.getSeconds()).padStart(2, "0")}`,
    };
  }

  function _fmtCountdown(sec) {
    const s = Math.max(0, Math.floor(sec));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const r = s % 60;
    return h > 0 ? `${h}时${String(m).padStart(2, "0")}分${String(r).padStart(2, "0")}秒` : `${String(m).padStart(2, "0")}分${String(r).padStart(2, "0")}秒`;
  }

  window.__v1020ExecutionWindow = {
    evaluate(nowDate) {
      const bj = _getBjParts(nowDate);
      const s = bj.secOfDay;
      const isWeekend = (bj.day === 0 || bj.day === 6);
      const t0915 = 9 * 3600 + 15 * 60;
      const t0925 = 9 * 3600 + 25 * 60;
      const t0930 = 9 * 3600 + 30 * 60;
      const t1000 = 10 * 3600;
      const t1130 = 11 * 3600 + 30 * 60;
      const t1300 = 13 * 3600;
      const t1445 = 14 * 3600 + 45 * 60;
      const t1457 = 14 * 3600 + 57 * 60;
      const t1500 = 15 * 3600;
      if (isWeekend || s < t0915 || s >= t1500) {
        return {
          phase: "post_market",
          level: "idle",
          clock: bj.clock,
          label: "盘后复盘与计划制定",
          countdown_text: "",
          advice: "核对收盘风控简报、更新止损轨与明日防追高上限价",
        };
      }
      if (s >= t0915 && s < t0925) {
        return {
          phase: "call_auction",
          level: "warn",
          clock: bj.clock,
          label: "09:15–09:25 集合竞价挂单窗口",
          countdown_sec: t0925 - s,
          countdown_text: `距竞价结束 ${_fmtCountdown(t0925 - s)}`,
          advice: "仅挂限价单（不超防追高上限），09:20 后不可撤单",
        };
      }
      if (s >= t0925 && s < t0930) {
        return {
          phase: "pre_open",
          level: "warn",
          clock: bj.clock,
          label: "09:25–09:30 开盘撮合确认",
          countdown_sec: t0930 - s,
          countdown_text: `距开盘 ${_fmtCountdown(t0930 - s)}`,
          advice: "核对集合竞价开盘价是否跌破硬止损或高于防追高价",
        };
      }
      if (s >= t0930 && s < t1000) {
        return {
          phase: "morning_anti_chase",
          level: "caution",
          clock: bj.clock,
          label: "09:30–10:00 早盘防追高观察窗",
          countdown_sec: t1000 - s,
          countdown_text: `防追高剩余 ${_fmtCountdown(t1000 - s)}`,
          advice: "前 30 分钟冲高回落风险大，严禁市价追涨，优先处理触发止损的持仓",
        };
      }
      if ((s >= t1000 && s < t1130) || (s >= t1300 && s < t1445)) {
        return {
          phase: "intraday_watch",
          level: "info",
          clock: bj.clock,
          label: "盘中盯盘 · 距 14:45 尾盘确认倒计时",
          countdown_sec: t1445 - s,
          countdown_text: `距 14:45 尾盘确认 ${_fmtCountdown(t1445 - s)}`,
          advice: "盘中仅执行硬止损/止盈单，新开仓耐心等待 14:45 尾盘日K定型",
        };
      }
      if (s >= t1130 && s < t1300) {
        return {
          phase: "midday_break",
          level: "idle",
          clock: bj.clock,
          label: "午间休市 (11:30–13:00)",
          countdown_sec: t1300 - s,
          countdown_text: `距午盘开市 ${_fmtCountdown(t1300 - s)}`,
          advice: "午盘休市中，可复核早盘成交与持仓止损线",
        };
      }
      if (s >= t1445 && s < t1457) {
        return {
          phase: "close_confirm",
          level: "active",
          clock: bj.clock,
          label: "14:45–14:57 尾盘确认黄金执行窗",
          countdown_sec: t1457 - s,
          countdown_text: `窗口剩余 ${_fmtCountdown(t1457 - s)}`,
          advice: "日K趋势信号已基本定型，按整手计算器执行领航买入/调仓",
        };
      }
      return {
        phase: "close_auction",
        level: "warn",
        clock: bj.clock,
        label: "14:57–15:00 尾盘集合竞价",
        countdown_sec: t1500 - s,
        countdown_text: `距收盘 ${_fmtCountdown(t1500 - s)}`,
        advice: "深市尾盘集合竞价阶段，仅限价委托防滑点",
      };
    },

    calcLots(budget, price, code) {
      const b = Math.max(0, Number(budget) || 0);
      const px = Math.max(0, Number(price) || 0);
      const rawStr = String(code || "").trim();
      const isCrypto = /^crypto\./i.test(rawStr) || /^(BTC|ETH|SOL|BNB|XRP|DOGE|ADA|AVAX|LINK|DOT|TON|TRX|SUI|LTC|BCH|UNI|NEAR|APT|OP|ARB)$/i.test(rawStr);
      const isUs = !isCrypto && (/^(105|106|107)\./.test(rawStr) || /^us/i.test(rawStr) || /^[A-Za-z]{1,6}$/.test(rawStr));
      const isHk = !isCrypto && (/^(116|124)\./.test(rawStr) || /^hk/i.test(rawStr) || /^\d{5}$/.test(rawStr));
      const ccy = (isCrypto || isUs) ? "$" : (isHk ? "HK$" : "¥");
      const cd = rawStr.replace(/^(?:\d+\.|sh|sz|bj|hk|us|crypto\.)/i, "");
      const isBond = !isCrypto && !isUs && !isHk && /^(11|12)\d{4}$/.test(cd);
      const isStar = !isCrypto && !isUs && !isHk && !isBond && (cd.startsWith("688") || cd.startsWith("689"));
      const isBj = !isCrypto && !isUs && !isHk && !isBond && !isStar && (cd.startsWith("4") || cd.startsWith("8") || cd.startsWith("92"));
      const unit = isCrypto ? "枚" : (isBond ? "张" : "股");
      const HK_LOT_MAP = { "00001":500,"00005":400,"00016":500,"00027":1000,"00175":1000,"00291":500,"00388":100,"00669":500,"00700":100,"00762":2000,"00857":2000,"00883":1000,"00939":1000,"00941":500,"00960":500,"00981":500,"01024":100,"01093":2000,"01109":500,"01177":1000,"01211":500,"01299":200,"01398":1000,"01810":200,"01876":100,"01928":400,"02015":100,"02020":200,"02269":500,"02313":100,"02318":500,"02319":1000,"02331":500,"02382":100,"02628":1000,"02800":500,"03033":200,"03328":1000,"03690":100,"03968":500,"03988":1000,"06618":50,"06690":200,"09618":50,"09633":200,"09866":10,"09868":100,"09888":50,"09961":50,"09988":100,"09992":200,"09999":100 };
      const hkCode5 = isHk && /^\d+$/.test(cd) ? cd.padStart(5, "0") : "";
      const hkLot = isHk ? (HK_LOT_MAP[hkCode5] || 100) : 100;
      const step = isCrypto ? 0.0001 : (isUs ? 1 : (isHk ? hkLot : (isBond ? 10 : ((isStar || isBj) ? 1 : 100))));
      const minShares = isCrypto ? 0.0001 : (isUs ? 1 : (isHk ? hkLot : (isBond ? 10 : (isStar ? 200 : 100))));
      const board = isCrypto ? "加密货币(0.0001枚起)" : (isUs ? "美股(1股起)" : (isHk ? `港股(${hkLot}股/手)` : (isBond ? "可转债(10张/手)" : (isStar ? "科创板(200股起，1股递增)" : (isBj ? "北交所(100股起，1股递增)" : "主板/创业板(100股起)")))));
      if (!(px > 0) || !(b > 0)) {
        return { board, ccy, unit, step, min_shares: minShares, shares: 0, lots: 0, est_cost: 0, remainder: b };
      }
      const raw = Math.floor(b / px);
      const shares = isCrypto ? Math.floor((b / px) * 10000) / 10000 : (isUs ? raw : (isHk ? Math.floor(raw / hkLot) * hkLot : (isBond ? Math.floor(raw / 10) * 10 : (isStar ? (raw < 200 ? 0 : raw) : (isBj ? (raw < 100 ? 0 : raw) : Math.floor(raw / 100) * 100)))));
      const estCost = Math.round(shares * px * 100) / 100;
      return {
        board,
        ccy,
        unit,
        step,
        min_shares: minShares,
        shares,
        lots: isCrypto ? shares : (isUs ? shares : (isHk ? Math.floor(shares / hkLot) : (isBond ? Math.floor(shares / 10) : Math.floor(shares / 100)))),
        est_cost: estCost,
        remainder: Math.round(Math.max(0, b - estCost) * 100) / 100,
      };
    },

    renderBanner(nowDate) {
      const host = document.getElementById("v1020ExecWindowBar");
      if (!host) return;
      const st = this.evaluate(nowDate);
      if (!host.dataset.v1020Init) {
        host.dataset.v1020Init = "1";
        host.innerHTML = `
          <div class="v1020-exec-left">
            <span id="v1020PhasePill" class="v1020-phase-pill"></span>
            <span id="v1020PhaseClock" style="font-family:var(--font-mono);opacity:.8;"></span>
            <span id="v1020PhaseAdvice" class="v1020-exec-advice"></span>
          </div>
          <div class="v1020-lot-calc" title="自动识别主板(100股)与科创板688(200股)整手规则">
            <span style="opacity:.75;">整手计算:</span>
            <input id="v1020LotCode" class="v1020-code-in" value="" placeholder="代码" aria-label="股票代码" />
            <input id="v1020LotBudget" type="number" value="50000" placeholder="预算元" aria-label="买入预算" />
            <input id="v1020LotPrice" type="number" step="0.01" value="" placeholder="现价" aria-label="参考股价" />
            <span id="v1020LotResult" class="v1020-lot-out">--</span>
          </div>`;
        const updateCalc = () => {
          const c = (document.getElementById("v1020LotCode") || {}).value || "";
          const b = (document.getElementById("v1020LotBudget") || {}).value || 0;
          const pVal = (document.getElementById("v1020LotPrice") || {}).value || 0;
          const r = this.calcLots(b, pVal, c);
          const out = document.getElementById("v1020LotResult");
          if (out) out.textContent = r.unit === "枚" ? `${r.board} → ${r.shares}枚 (${r.ccy || "$"}${r.est_cost.toLocaleString()})` : `${r.board} → ${r.shares}${r.unit || "股"} (${r.lots}手 · ${r.ccy || "¥"}${r.est_cost.toLocaleString()})`;
        };
        this._updateCalc = updateCalc;
        for (const id of ["v1020LotCode", "v1020LotBudget", "v1020LotPrice"]) {
          const el = document.getElementById(id);
          if (el) {
            el.addEventListener("input", () => {
              if (String(el.value || "").trim() === "") delete el.dataset.v1020UserEdited;
              else el.dataset.v1020UserEdited = "1";
              updateCalc();
            });
          }
        }
        updateCalc();
      }
      const pill = document.getElementById("v1020PhasePill");
      const clk = document.getElementById("v1020PhaseClock");
      const adv = document.getElementById("v1020PhaseAdvice");
      if (pill) {
        pill.className = "v1020-phase-pill is-" + st.level;
        pill.textContent = st.label + (st.countdown_text ? ` · ${st.countdown_text}` : "");
      }
      if (clk) clk.textContent = `北京时间 ${st.clock}`;
      if (adv) adv.textContent = st.advice;
    },

    syncStock(code, price) {
      const codeEl = document.getElementById("v1020LotCode");
      const priceEl = document.getElementById("v1020LotPrice");
      let changed = false;
      const cleanCode = String(code || "").trim().replace(/^(?:\d+\.|sh|sz|bj)/i, "").replace(/[^0-9A-Za-z]/g, "").slice(-6);
      if (cleanCode && this._lastSyncedCode && this._lastSyncedCode !== cleanCode) {
        if (codeEl) delete codeEl.dataset.v1020UserEdited;
        if (priceEl) delete priceEl.dataset.v1020UserEdited;
      }
      if (cleanCode) this._lastSyncedCode = cleanCode;
      if (codeEl && !codeEl.dataset.v1020UserEdited && cleanCode) {
        if (codeEl.value !== cleanCode) { codeEl.value = cleanCode; changed = true; }
      }
      const pNum = Number(price);
      if (priceEl && !priceEl.dataset.v1020UserEdited && Number.isFinite(pNum) && pNum > 0) {
        const pStr = pNum.toFixed(2);
        if (priceEl.value !== pStr) { priceEl.value = pStr; changed = true; }
      }
      if (changed && typeof this._updateCalc === "function") this._updateCalc();
    },
  };

  window.addEventListener("DOMContentLoaded", () => {
    for (const btnId of ["v1020RiskCashflowBtn", "v1020MonitorCashflowBtn"]) {
      const cfBtn = document.getElementById(btnId);
      if (cfBtn && !cfBtn.dataset.v1020Bound) {
        cfBtn.dataset.v1020Bound = "1";
        cfBtn.addEventListener("click", () => window.__v1020OpenCashflowModal && window.__v1020OpenCashflowModal());
      }
    }
    for (const btnId of ["v1060RiskCsvBtn", "v1060MonitorCsvBtn"]) {
      const b = document.getElementById(btnId);
      if (b && !b.dataset.v1060Bound) {
        b.dataset.v1060Bound = "1";
        b.addEventListener("click", () => window.__v1010OpenCsvImportModal && window.__v1010OpenCsvImportModal());
      }
    }
    for (const btnId of ["v1060RiskJournalBtn", "v1060MonitorJournalBtn"]) {
      const b = document.getElementById(btnId);
      if (b && !b.dataset.v1060Bound) {
        b.dataset.v1060Bound = "1";
        b.addEventListener("click", () => window.__v1010OpenJournalModal && window.__v1010OpenJournalModal());
      }
    }
    window.__v1080RegisterExecWindowPoll = function () { /* Wave 0: disabled 5s hidden #v1020ExecWindowBar poll */ };
  });
})();

/* === v18.5.0 Unified Native Controls Binding (Density, Focus, Chart Sync, Skeleton, AbortError Guard) === */
(function initHaoziV117NativeControls() {
  try {
    document.documentElement.dataset.v114 = "1";
    window.addEventListener("unhandledrejection", (ev) => {
      const r = ev && ev.reason;
      if (r && (r.name === "AbortError" || String(r.message || "").includes("aborted"))) {
        ev.preventDefault();
      }
    });
    let savedDensity = "comfort";
    try { savedDensity = localStorage.getItem("haozi_v114_density") || "comfort"; } catch (_) {}
    document.documentElement.dataset.density = savedDensity;

    function bindV121Controls() {
      const sigSeg = document.getElementById("klineSignalSeg");
      if (sigSeg && !sigSeg.__v121Bound) {
        sigSeg.__v121Bound = true;
        sigSeg.addEventListener("click", (ev) => {
          const btn = ev.target && ev.target.closest("button[data-sigmode]");
          if (!btn) return;
          const m = btn.dataset.sigmode || "auto";
          sigSeg.querySelectorAll("button[data-sigmode]").forEach((b) => b.classList.toggle("active", b === btn));
          if (typeof window.__v121SetSignalMode === "function") window.__v121SetSignalMode(m);
        });
      }
      const tfSeg = document.getElementById("tradeFilterSeg");
      if (tfSeg && !tfSeg.__v121Bound) {
        tfSeg.__v121Bound = true;
        tfSeg.addEventListener("click", (ev) => {
          const btn = ev.target && ev.target.closest("button[data-tfilter]");
          if (!btn) return;
          const f = btn.dataset.tfilter || "all";
          tfSeg.querySelectorAll("button[data-tfilter]").forEach((b) => b.classList.toggle("active", b === btn));
          if (typeof window.__v121SetTradeFilter === "function") window.__v121SetTradeFilter(f);
        });
      }
    }
    function bindNativeV117() {
      bindV121Controls();
      const dBtn = document.getElementById("v114DensityBtn");
      const fBtn = document.getElementById("v114FocusBtn");
      if (dBtn && !dBtn.dataset.v117Bound) {
        dBtn.dataset.v117Bound = "1";
        const span = dBtn.querySelector("span") || dBtn;
        span.textContent = savedDensity === "compact" ? "紧凑" : "舒适";
        dBtn.setAttribute("aria-pressed", String(savedDensity === "compact"));
        dBtn.addEventListener("click", () => {
          const next = document.documentElement.dataset.density === "compact" ? "comfort" : "compact";
          document.documentElement.dataset.density = next;
          try { localStorage.setItem("haozi_v114_density", next); } catch (_) {}
          span.textContent = next === "compact" ? "紧凑" : "舒适";
          dBtn.setAttribute("aria-pressed", String(next === "compact"));
        });
      }
      if (fBtn && !fBtn.dataset.v117Bound) {
        fBtn.dataset.v117Bound = "1";
        const span = fBtn.querySelector("span") || fBtn;
        fBtn.addEventListener("click", () => {
          const next = document.documentElement.dataset.focus === "1" ? "0" : "1";
          document.documentElement.dataset.focus = next;
          span.textContent = next === "1" ? "退出专注" : "专注看盘";
          fBtn.setAttribute("aria-pressed", String(next === "1"));
          setTimeout(() => window.dispatchEvent(new Event("resize")), 180);
        });
      }

      const chartIds = ["klineChart", "intradayChart", "equityChart", "liveSimNavChart", "aiSimNavChart"];
      const targets = () => Array.from(document.querySelectorAll(".v11-r5-card, .signal-card, .kpi-grid"));
      chartIds.forEach((cid) => {
        const el = document.getElementById(cid);
        if (!el || el.dataset.v114SyncBound) return;
        el.dataset.v114SyncBound = "1";
        el.addEventListener("mouseenter", () => targets().forEach((t) => t.classList.add("v114-sync-glow")));
        el.addEventListener("mouseleave", () => targets().forEach((t) => t.classList.remove("v114-sync-glow")));
      });

      ["liveSimReplayBtn", "liveSimRunOnceBtn"].forEach((bid) => {
        const btn = document.getElementById(bid);
        if (!btn || btn.dataset.v114SkelBound) return;
        btn.dataset.v114SkelBound = "1";
        btn.addEventListener("click", () => {
          const panel = document.getElementById("liveSimPanel");
          if (panel) {
            panel.classList.add("v114-skeleton");
            setTimeout(() => panel.classList.remove("v114-skeleton"), 2220);
          }
        });
      });
    }

    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", bindNativeV117, { once: true });
    } else {
      bindNativeV117();
    }
  } catch (_) {}
})();


/* ============================================================================
 * v18.5.0 Windows K-Line Range Profit Calculator (EastMoney-style + 4-Strategy Compare)
 * ============================================================================ */
// [DO_NOT_DELETE] Windows K 线区间收益测算器 (东方财富风格拖拽框选 + 3 策略同区间对比)
// [CONTRACT] 依赖 #btnKlineRangeStat 触发与 ECharts 坐标映射；成交量/成交额格式化优先委托 window.HaoziVolumeFmt 保持全端口径一致
// [TROUBLESHOOTING] 拖拽区间无法弹出统计卡时，检查 ECharts 实例是否已初始化且当前处于日 K 线模式（非分时图）
(function initHaoziWinRangeStats() {
  let rangeMode = false;
  let dragging = false;
  let startPx = 0;
  let startIdx = -1;
  let endIdx = -1;
  let activeBand = null;
  let lastData = null;

  function fmtNum(v, d = 2) {
    const n = Number(v);
    return Number.isFinite(n) ? n.toFixed(d) : "--";
  }
  function fmtPct(v) {
    const n = Number(v);
    if (!Number.isFinite(n)) return "--";
    return `${n >= 0 ? "+" : ""}${n.toFixed(2)}%`;
  }
  function toneCls(v) {
    const n = Number(v);
    if (!Number.isFinite(n) || Math.abs(n) < 1e-6) return "";
    return n > 0 ? "hz-rs-up" : "hz-rs-down";
  }
  function fmtVol(vol, secid, volumeUnit) {
    const n = Number(vol);
    if (!Number.isFinite(n) || n <= 0) return "--";
    if (window.HaoziVolumeFmt) return window.HaoziVolumeFmt.formatVolume(n, { secid, volumeUnit });
    if (n >= 1e8) return `${(n / 1e8).toFixed(2)}亿手`;
    if (n >= 1e4) return `${(n / 1e4).toFixed(2)}万手`;
    return `${Math.round(n)}手`;
  }
  function fmtAmt(amt, secid, currency) {
    const n = Number(amt);
    if (!Number.isFinite(n) || n <= 0) return "--";
    if (window.HaoziVolumeFmt) return window.HaoziVolumeFmt.formatAmount(n, { secid, currency });
    if (n >= 1e8) return `${(n / 1e8).toFixed(2)}亿`;
    if (n >= 1e4) return `${(n / 1e4).toFixed(1)}万`;
    return `${Math.round(n)}`;
  }
  function getChartDatesAndInst() {
    const el = document.getElementById("klineChart");
    const ctx = typeof window.__haoziGetChartCtx === "function" ? window.__haoziGetChartCtx() : null;
    const inst = (ctx && ctx.chart) || (el && window.echarts ? window.echarts.getInstanceByDom(el) : null);
    let dates = [];
    if (inst && inst.getOption) {
      try {
        const opt = inst.getOption();
        if (opt && opt.xAxis && opt.xAxis[0] && Array.isArray(opt.xAxis[0].data) && opt.xAxis[0].data.length) {
          dates = opt.xAxis[0].data;
        }
      } catch (_) {}
    }
    if (!dates.length && ctx && Array.isArray(ctx.dates)) dates = ctx.dates;
    return { inst, dates, el };
  }
  function pixelToIdx(inst, dates, xPx, yPx, chartWidth) {
    if (!dates || !dates.length) return -1;
    if (inst && typeof inst.convertFromPixel === "function") {
      const yTry = Number.isFinite(yPx) && yPx > 10 ? yPx : 80;
      const attempts = [
        () => inst.convertFromPixel({ seriesIndex: 0 }, [xPx, yTry]),
        () => inst.convertFromPixel({ gridIndex: 0 }, [xPx, yTry]),
        () => inst.convertFromPixel({ xAxisIndex: 0 }, xPx),
      ];
      for (const fn of attempts) {
        try {
          const coord = fn();
          const raw = Array.isArray(coord) ? coord[0] : coord;
          if (Number.isFinite(raw)) return Math.max(0, Math.min(dates.length - 1, Math.round(raw)));
        } catch (_) {}
      }
    }
    // Rock-solid linear fallback across visible dataZoom range
    const w = Math.max(1, Number(chartWidth) || 1);
    let sP = 0, eP = 100;
    try {
      const opt = inst && inst.getOption ? inst.getOption() : null;
      const dz = opt && Array.isArray(opt.dataZoom) && opt.dataZoom[0];
      if (dz && Number.isFinite(dz.start) && Number.isFinite(dz.end)) { sP = dz.start; eP = dz.end; }
    } catch (_) {}
    const i0 = Math.floor((sP / 100) * (dates.length - 1));
    const i1 = Math.ceil((eP / 100) * (dates.length - 1));
    const padL = w * 0.06, padR = w * 0.04;
    const ratio = Math.max(0, Math.min(1, (xPx - padL) / Math.max(1, w - padL - padR)));
    return Math.max(0, Math.min(dates.length - 1, Math.round(i0 + ratio * Math.max(1, i1 - i0))));
  }
  function ensureBand(stage) {
    if (activeBand && activeBand.parentElement === stage) return activeBand;
    if (activeBand) activeBand.remove();
    const div = document.createElement("div");
    div.className = "hz-range-band";
    div.innerHTML = '<span class="hz-range-pill"></span>';
    stage.appendChild(div);
    activeBand = div;
    return div;
  }
  function clearBand() {
    if (activeBand) { activeBand.remove(); activeBand = null; }
  }
  let rangeReqSeq = 0;
  function setChartPanEnabled(inst, enabled) {
    if (!inst || !inst.getOption) return;
    try {
      const opt = inst.getOption();
      if (opt && Array.isArray(opt.dataZoom)) {
        const dz = opt.dataZoom.map((z) => z.type === "inside" ? { id: z.id, type: "inside", moveOnMouseMove: enabled } : z);
        inst.setOption({ dataZoom: dz });
      }
    } catch (_) {}
  }
  let _hzRsPrevFocus = null;
  function ensureModal() {
    let bd = document.getElementById("hzRangeStatBackdrop");
    if (bd) return bd;
    bd = document.createElement("div");
    bd.id = "hzRangeStatBackdrop";
    bd.className = "hz-rs-backdrop";
    bd.hidden = true;
    bd.__hzRsClose = closeModal;
    bd.innerHTML = '<div class="hz-rs-modal" role="dialog" aria-modal="true" aria-label="日K区间盈利测算"><div id="hzRangeStatBody"></div></div>';
    bd.addEventListener("click", (e) => { if (e.target === bd) closeModal(); });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && !bd.hidden) {
        const isVis = (el) => {
          if (!el || el.hidden) return false;
          try {
            const cs = typeof getComputedStyle === "function" ? getComputedStyle(el) : null;
            if (cs && (cs.display === "none" || cs.visibility === "hidden")) return false;
          } catch (_) {}
          return true;
        };
        const otherOpen = Array.from(document.querySelectorAll('.v1070-modal-backdrop, .modal-root, .drawer.open, [role="dialog"], .modal-backdrop')).some((el) => el !== bd && !bd.contains(el) && isVis(el));
        if (!otherOpen) { e.stopPropagation(); closeModal(); }
      }
    });
    document.body.appendChild(bd);
    return bd;
  }
  function closeModal() {
    rangeReqSeq += 1;
    const bd = document.getElementById("hzRangeStatBackdrop");
    if (bd) bd.hidden = true;
    clearBand();
    if (window.HaoziModalManager && typeof window.HaoziModalManager.syncInert === "function") {
      window.HaoziModalManager.syncInert();
    }
    try { if (_hzRsPrevFocus && typeof _hzRsPrevFocus.focus === "function") _hzRsPrevFocus.focus(); } catch (_) {}
    _hzRsPrevFocus = null;
  }
  function _hzRsEsc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }
  function renderModal(data) {
    const bd = ensureModal();
    const body = document.getElementById("hzRangeStatBody");
    if (!body) return;
    if (bd.hidden) _hzRsPrevFocus = document.activeElement;
    if (!data || !data.ok) {
      body.innerHTML = `<div class="hz-rs-hd"><div class="hz-rs-title">📐 区域盈利测算</div><button type="button" class="hz-rs-close" id="hzRsCloseBtn">×</button></div><p style="margin:14px 0;color:var(--muted)">${_hzRsEsc((data && data.error) || "暂无测算数据")}</p>`;
      bd.hidden = false;
      if (window.HaoziModalManager && typeof window.HaoziModalManager.syncInert === "function") window.HaoziModalManager.syncInert();
      const cb = document.getElementById("hzRsCloseBtn");
      if (cb) { cb.onclick = closeModal; try { cb.focus(); } catch (_) {} }
      return;
    }
    lastData = data;
    const m = data.market || {};
    const p = data.primary || {};
    const bh = data.buy_hold || {};
    const strats = Array.isArray(data.strategies) ? data.strategies : [];
    const ctx = typeof window.__haoziGetChartCtx === "function" ? window.__haoziGetChartCtx() : {};
    const _refPxRs = Number(m.high || m.avg_price || m.low || 0);
    const dec = (ctx.asset_type === "otc_fund" || /^of\./i.test(String(ctx.secid || ""))) ? 4 : ((_refPxRs > 0 && _refPxRs < 0.0001) ? 8 : ((_refPxRs > 0 && _refPxRs < 0.01) ? 6 : ((_refPxRs > 0 && _refPxRs < 1) ? 4 : (ctx.asset_type === "fund" ? 3 : 2))));
    const rowsHtml = strats.concat([bh]).map((s) => {
      const isPri = s.mode === data.primary_mode;
      const wr = s.win_rate_pct != null ? `${Number(s.win_rate_pct).toFixed(1)}%` : "—";
      const pf = s.profit_factor != null ? Number(s.profit_factor).toFixed(2) : "—";
      return `<tr class="${isPri ? "is-pri" : ""}">
        <td>${_hzRsEsc(s.mode_label || s.mode)}${isPri ? " ★" : ""}</td>
        <td class="${toneCls(s.total_return_pct)}">${fmtPct(s.total_return_pct)}</td>
        <td class="${toneCls(s.excess_return_pct)}">${fmtPct(s.excess_return_pct)}</td>
        <td>${s.trade_count ?? 0}</td>
        <td>${wr}</td>
        <td>${pf}</td>
        <td class="hz-rs-down">${fmtPct(s.max_drawdown_pct)}</td>
      </tr>`;
    }).join("");

    body.innerHTML = `
      <div class="hz-rs-hd">
        <div class="hz-rs-title">📐 区域盈利测算 · ${_hzRsEsc(data.name || ctx.name || data.secid)} <span style="font-size:12px;color:var(--muted);font-weight:500">${_hzRsEsc(data.secid)}</span></div>
        <button type="button" class="hz-rs-close" id="hzRsCloseBtn" aria-label="关闭">×</button>
      </div>
      <div class="hz-rs-datebar">
        <span class="hz-rs-date-grp">开始 <b>${_hzRsEsc(String(m.start_date || "").replace(/-/g, "/"))}</b>
          <button type="button" class="hz-rs-step" data-step="prev_start" ${m.prev_start_date ? "" : "disabled"} title="起始日前移1根K线">◀</button>
          <button type="button" class="hz-rs-step" data-step="next_start" ${m.next_start_date ? "" : "disabled"} title="起始日后移1根K线">▶</button>
        </span>
        <span class="hz-rs-date-grp">结束 <b>${_hzRsEsc(String(m.end_date || "").replace(/-/g, "/"))}</b>
          <button type="button" class="hz-rs-step" data-step="prev_end" ${m.prev_end_date ? "" : "disabled"} title="结束日前移1根K线">◀</button>
          <button type="button" class="hz-rs-step" data-step="next_end" ${m.next_end_date ? "" : "disabled"} title="结束日后移1根K线">▶</button>
        </span>
        <span>总个数: <b>${m.bar_count || 0}</b></span>
      </div>
      <div class="hz-rs-grid">
        <div class="hz-rs-cell"><span class="hz-rs-k">最低价</span><span class="hz-rs-v hz-rs-down">${fmtNum(m.low, dec)}</span></div>
        <div class="hz-rs-cell"><span class="hz-rs-k">最高价</span><span class="hz-rs-v hz-rs-up">${fmtNum(m.high, dec)}</span></div>
        <div class="hz-rs-cell"><span class="hz-rs-k">均价</span><span class="hz-rs-v">${fmtNum(m.avg_price, dec)}</span></div>
        <div class="hz-rs-cell"><span class="hz-rs-k">${window.HaoziVolumeFmt ? window.HaoziVolumeFmt.unitLabel(data.secid, m.volume_unit) : "总手"}</span><span class="hz-rs-v">${fmtVol(m.total_volume != null ? m.total_volume : m.total_volume_lots, data.secid, m.volume_unit)}</span></div>
        <div class="hz-rs-cell"><span class="hz-rs-k">金额</span><span class="hz-rs-v">${fmtAmt(m.total_amount, data.secid, m.currency)}</span></div>
        <div class="hz-rs-cell"><span class="hz-rs-k">振幅</span><span class="hz-rs-v">${fmtNum(m.amplitude_pct, 2)}%</span></div>
        <div class="hz-rs-cell"><span class="hz-rs-k">区间涨跌幅</span><span class="hz-rs-v ${toneCls(m.change_pct)}">${fmtPct(m.change_pct)}</span></div>
        <div class="hz-rs-cell"><span class="hz-rs-k">区间回撤</span><span class="hz-rs-v hz-rs-down">${fmtPct(m.benchmark_max_drawdown_pct)}</span></div>
        <div class="hz-rs-cell"><span class="hz-rs-k">${_hzRsEsc(m.market_index_label || "大盘")}涨跌</span><span class="hz-rs-v ${toneCls(m.market_index_change_pct)}">${m.market_index_change_pct != null ? fmtPct(m.market_index_change_pct) : "--"}</span></div>
      </div>
      <div class="hz-rs-zones">
        <div class="hz-rs-zone"><span class="hz-rs-k">持仓期(红区)累计涨跌</span><span class="hz-rs-v ${toneCls(p.holding_cum_pct)}">${fmtPct(p.holding_cum_pct)}</span></div>
        <div class="hz-rs-zone"><span class="hz-rs-k">空仓避险期标的涨跌</span><span class="hz-rs-v ${toneCls(p.cash_avoided_pct)}">${fmtPct(p.cash_avoided_pct)}</span></div>
      </div>
      <div class="hz-rs-hero">
        <div class="hz-rs-hero-top">
          <div><b>${_hzRsEsc(p.mode_label || p.mode)}</b> · 共 <b>${p.trade_count || 0}</b> 笔交易（按复利计算）${p.has_open_position ? ' <span style="font-size:12px;color:var(--muted)">含期末持仓盯市</span>' : ""}</div>
          <div class="hz-rs-hero-ret ${toneCls(p.total_return_pct)}">${fmtPct(p.total_return_pct)}</div>
        </div>
        <div class="hz-rs-hero-meta">
          <span>胜率 <b>${p.win_rate_pct != null ? `${Number(p.win_rate_pct).toFixed(1)}%` : "—"}</b></span>
          <span>盈亏比 <b>${p.profit_factor != null ? Number(p.profit_factor).toFixed(2) : "—"}</b></span>
          <span>最大回撤 <b class="hz-rs-down">${fmtPct(p.max_drawdown_pct)}</b></span>
          <span>相对一直持仓 <b class="${toneCls(p.excess_return_pct)}">${fmtPct(p.excess_return_pct)}</b></span>
          <span>持仓占比 <b>${fmtNum(p.exposure_pct, 1)}%</b></span>
        </div>
      </div>
      <details class="hz-rs-compare">
        <summary><span>展开对比其他策略与一直持仓（共 ${strats.length + 1} 项）</span><span>▾</span></summary>
        <table class="hz-rs-tbl">
          <thead><tr><th>策略</th><th>复利收益</th><th>超额</th><th>笔数</th><th>胜率</th><th>盈亏比</th><th>最大回撤</th></tr></thead>
          <tbody>${rowsHtml}</tbody>
        </table>
      </details>
    `;
    bd.hidden = false;
    if (window.HaoziModalManager && typeof window.HaoziModalManager.syncInert === "function") window.HaoziModalManager.syncInert();
    const cb = document.getElementById("hzRsCloseBtn");
    if (cb) { cb.onclick = closeModal; try { cb.focus(); } catch (_) {} }
    body.querySelectorAll(".hz-rs-step").forEach((btn) => {
      btn.onclick = () => {
        if (!lastData || !lastData.market) return;
        const step = btn.dataset.step;
        let ns = lastData.market.start_date;
        let ne = lastData.market.end_date;
        if (step === "prev_start" && lastData.market.prev_start_date) ns = lastData.market.prev_start_date;
        if (step === "next_start" && lastData.market.next_start_date) ns = lastData.market.next_start_date;
        if (step === "prev_end" && lastData.market.prev_end_date) ne = lastData.market.prev_end_date;
        if (step === "next_end" && lastData.market.next_end_date) ne = lastData.market.next_end_date;
        queryRangeStats(ns, ne);
      };
    });
  }
  async function queryRangeStats(startDate, endDate) {
    const ctx = typeof window.__haoziGetChartCtx === "function" ? window.__haoziGetChartCtx() : null;
    if (!ctx || !ctx.secid) {
      renderModal({ ok: false, error: "请先在左侧选择一只标的并加载日K线后再测算。" });
      return;
    }
    const mySeq = ++rangeReqSeq;
    const bd = ensureModal();
    const bodyEl = document.getElementById("hzRangeStatBody");
    if (bd.hidden) _hzRsPrevFocus = document.activeElement;
    if (bodyEl) bodyEl.innerHTML = '<div class="hz-rs-hd"><div class="hz-rs-title">📐 正在测算区间策略盈利...</div></div><p style="margin:18px 0;color:var(--muted);font-size:13px">正在按历史数据测算所选区间的全部策略与一直持仓对比...</p>';
    bd.hidden = false;
    if (window.HaoziModalManager && typeof window.HaoziModalManager.syncInert === "function") window.HaoziModalManager.syncInert();
    try {
      const payload = {
        secid: String(ctx.secid || "").trim(),
        name: ctx.name,
        asset_type: ctx.asset_type,
        mode: ctx.mode,
        params: ctx.params,
        start_date: startDate,
        end_date: endDate,
      };
      let json;
      if (typeof window.apiWithCsrf === "function") {
        json = await window.apiWithCsrf("/api/range_stats", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
      } else {
        const resp = await fetch("/api/range_stats", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        json = await resp.json();
      }
      const curSid = window.__haoziGetChartCtx && window.__haoziGetChartCtx()?.secid;
      if (mySeq !== rangeReqSeq || (curSid && payload && payload.secid && curSid !== payload.secid)) return;
      renderModal(json);
    } catch (err) {
      if (mySeq !== rangeReqSeq) return;
      renderModal({ ok: false, error: `区间测算请求失败: ${err && err.message ? err.message : err}` });
    }
  }
  function bindWinRangeStats() {
    const btn = document.getElementById("btnKlineRangeStat");
    const chartEl = document.getElementById("klineChart");
    if (!btn || !chartEl || btn.dataset.v138Bound) return;
    btn.dataset.v138Bound = "1";
    const stage = chartEl.closest(".hz-kline-stage") || chartEl.parentElement;

    function setRangeMode(on) {
      rangeMode = !!on;
      btn.classList.toggle("active", rangeMode);
      btn.setAttribute("aria-pressed", rangeMode ? "true" : "false");
      if (stage) stage.classList.toggle("is-range-selecting", rangeMode);
      const { inst } = getChartDatesAndInst();
      setChartPanEnabled(inst, !rangeMode);
      if (!rangeMode) clearBand();
    }
    const onRouteLeave = () => {
      setRangeMode(false);
      closeModal();
    };
    window.addEventListener("haozi:pagechange", onRouteLeave);
    window.addEventListener("hashchange", onRouteLeave);

    btn.addEventListener("click", () => {
      if (rangeMode && !dragging) {
        // Second click while active without drag: compute current visible range immediately!
        const { inst, dates } = getChartDatesAndInst();
        if (inst && dates.length >= 2) {
          const opt = inst.getOption();
          const dz = opt && Array.isArray(opt.dataZoom) && opt.dataZoom[0];
          const sP = dz && Number.isFinite(dz.start) ? dz.start : 0;
          const eP = dz && Number.isFinite(dz.end) ? dz.end : 100;
          const i0 = Math.max(0, Math.floor((sP / 100) * (dates.length - 1)));
          const i1 = Math.min(dates.length - 1, Math.ceil((eP / 100) * (dates.length - 1)));
          setRangeMode(false);
          queryRangeStats(dates[i0], dates[i1]);
          return;
        }
      }
      setRangeMode(!rangeMode);
    });

    let chartRect = null;
    let dragRafId = 0;
    let pendingDragEv = null;

    function positionRangePill(pill, bandLeft, bandW, containerW) {
      if (!pill) return;
      const centerPx = bandLeft + bandW * 0.5;
      if (containerW > 0 && centerPx > containerW - 130) {
        pill.style.left = "auto";
        pill.style.right = "4px";
        pill.style.transform = "none";
      } else if (centerPx < 130) {
        pill.style.left = "4px";
        pill.style.right = "auto";
        pill.style.transform = "none";
      } else {
        pill.style.left = "50%";
        pill.style.right = "auto";
        pill.style.transform = "translateX(-50%)";
      }
    }

    function cancelActiveDrag() {
      if (!dragging) return;
      if (dragRafId && typeof cancelAnimationFrame === "function") { cancelAnimationFrame(dragRafId); dragRafId = 0; }
      dragging = false;
      pendingDragEv = null;
      chartRect = null;
      const { inst } = getChartDatesAndInst();
      setChartPanEnabled(inst, !rangeMode);
      clearBand();
    }

    chartEl.addEventListener("mousedown", (e) => {
      if (e.button !== 0) return;
      if (!rangeMode && !e.shiftKey) return;
      const { inst, dates } = getChartDatesAndInst();
      if (!dates.length || dates.length < 2) return;
      chartRect = chartEl.getBoundingClientRect();
      const x = e.clientX - chartRect.left;
      const y = e.clientY - chartRect.top;
      const idx = pixelToIdx(inst, dates, x, y, chartRect.width);
      if (idx < 0) { chartRect = null; return; }
      dragging = true;
      startPx = x;
      startIdx = idx;
      endIdx = idx;
      setChartPanEnabled(inst, false);
      const band = ensureBand(stage);
      band.style.left = `${x}px`;
      band.style.width = "2px";
      const pill = band.querySelector(".hz-range-pill");
      if (pill) {
        pill.textContent = `${dates[idx]} (拖拽选择结束日期)`;
        positionRangePill(pill, x, 2, chartRect.width);
      }
      e.preventDefault();
      e.stopPropagation();
    }, true);

    function flushDrag() {
      dragRafId = 0;
      if (!dragging || !pendingDragEv) return;
      const ev = pendingDragEv;
      const { inst, dates } = getChartDatesAndInst();
      if (!dates.length) return;
      const rect = chartRect || chartEl.getBoundingClientRect();
      const x = Math.max(0, Math.min(rect.width, ev.clientX - rect.left));
      const y = ev.clientY - rect.top;
      const idx = pixelToIdx(inst, dates, x, y, rect.width);
      if (idx >= 0) endIdx = idx;
      if (activeBand) {
        const left = Math.min(startPx, x);
        const w = Math.max(2, Math.abs(x - startPx));
        activeBand.style.left = `${left}px`;
        activeBand.style.width = `${w}px`;
        const i0 = Math.min(startIdx, endIdx);
        const i1 = Math.max(startIdx, endIdx);
        const pill = activeBand.querySelector(".hz-range-pill");
        if (pill && dates[i0] && dates[i1]) {
          pill.textContent = `${dates[i0]} → ${dates[i1]} · ${i1 - i0 + 1}根`;
          positionRangePill(pill, left, w, rect.width);
        }
      }
    }

    window.addEventListener("mousemove", (e) => {
      if (!dragging) return;
      pendingDragEv = e;
      if (dragRafId) return;
      if (typeof requestAnimationFrame === "function") dragRafId = requestAnimationFrame(flushDrag);
      else flushDrag();
    });

    window.addEventListener("mouseup", () => {
      if (!dragging) return;
      const rafId = dragRafId;
      if (pendingDragEv) flushDrag();
      if (rafId && typeof cancelAnimationFrame === "function") cancelAnimationFrame(rafId);
      dragRafId = 0;
      dragging = false;
      pendingDragEv = null;
      chartRect = null;
      const { inst, dates } = getChartDatesAndInst();
      setChartPanEnabled(inst, !rangeMode);
      const i0 = Math.min(startIdx, endIdx);
      const i1 = Math.max(startIdx, endIdx);
      if (i0 >= 0 && i1 > i0 && dates[i0] && dates[i1]) {
        rangeMode = false;
        btn.classList.remove("active");
        btn.setAttribute("aria-pressed", "false");
        if (stage) stage.classList.remove("is-range-selecting");
        setChartPanEnabled(inst, true);
        queryRangeStats(dates[i0], dates[i1]);
      } else {
        clearBand();
      }
    });
    window.addEventListener("blur", cancelActiveDrag);
    window.addEventListener("keydown", (e) => {
      if (e.key !== "Escape") return;
      if (dragging) {
        cancelActiveDrag();
      } else if (rangeMode) {
        setRangeMode(false);
      }
    });
    window.__haoziWinResetRangeMode = () => {
      dragging = false;
      if (dragRafId && typeof cancelAnimationFrame === "function") { cancelAnimationFrame(dragRafId); dragRafId = 0; }
      pendingDragEv = null;
      chartRect = null;
      setRangeMode(false);
      clearBand();
    };
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", bindWinRangeStats, { once: true });
  } else {
    bindWinRangeStats();
  }
})();


// ============================================================================
// v18.5.0 Phase 3 (R2 Hardened): Windows Smart 12-State Banner & Dual-Core Rotation Cockpit
// ============================================================================
(function initHaoziWinV14UI() {
  "use strict";
  const LS_CAP_KEY = "hz_v14_rot_capital";
  const COPY_BTN_LABEL = "一键复制调仓单";
  const _V14_LEGACY_ENGINES = new Set(["autopilot", "l2", "l2_m4_pb2", "stock_f1"]);
  let _engine = "u1_barbell_v23";
  try {
    const _savedEng = localStorage.getItem("hz_v15_today_engine");
    if (_savedEng === "etf_e2a") {
      _engine = "etf_e2a";
    } else if (!_savedEng || _V14_LEGACY_ENGINES.has(_savedEng)) {
      _engine = "u1_barbell_v23";
      localStorage.setItem("hz_v15_today_engine", "u1_barbell_v23");
    } else {
      _engine = _savedEng;
    }
  } catch (_) {}
  let _lastCopyText = "";
  let _reqSeq = 0;
  let _copyTimer = null;

  function escHtml(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }

  function _fmtWarnText(w) {
    if (w === null || w === undefined) return "";
    if (typeof w === "string") return w;
    if (typeof w === "number" || typeof w === "boolean") return String(w);
    if (Array.isArray(w)) return w.map(_fmtWarnText).filter(Boolean).join("；");
    if (typeof w === "object") {
      const picked = w.text ?? w.msg ?? w.message ?? w.label ?? w.title ?? w.detail ?? w.reason ?? w.desc ?? w.description ?? w.content ?? w.code;
      if (picked !== undefined && picked !== null && typeof picked !== "object") return String(picked);
      if (picked && typeof picked === "object") return _fmtWarnText(picked);
      try {
        const vals = Object.values(w).filter((v) => typeof v === "string" && v.trim());
        if (vals.length) return vals.join(" · ");
      } catch (_) {}
      return "";
    }
    return String(w);
  }

  function renderSmartBanner(smart) {
    const box = document.getElementById("v14SmartBanner");
    if (!box) return;
    if (!smart || typeof smart !== "object" || !smart.state_code) {
      box.hidden = true;
      box.dataset.weatherAlign = "";
      const _wp = document.getElementById("v14SmartWeatherPill");
      if (_wp) { _wp.textContent = ""; _wp.hidden = true; }
      return;
    }
    const badge = document.getElementById("v14SmartBadge");
    const head = document.getElementById("v14SmartHeadline");
    const reason = document.getElementById("v14SmartReason");
    const def = document.getElementById("v14SmartDefense");
    box.dataset.urgency = String(smart.urgency || "normal");
    box.dataset.stateCode = String(smart.state_code || "WAIT_FLAT");
    box.dataset.weatherAlign = String(smart.weather_alignment || "");
    const _badgeTxt = _fmtWarnText(smart.badge_label) || "空仓观望";
    if (badge) badge.textContent = _badgeTxt;
    const wPill = document.getElementById("v14SmartWeatherPill");
    if (wPill) {
      const _wpRaw = _fmtWarnText(smart.weather_pill);
      const wpTxt = (_wpRaw && _wpRaw.includes("分")) ? _wpRaw.replace(/\s*[·•]\s*[^·•]+$/, "").trim() : _wpRaw;
      wPill.textContent = wpTxt;
      wPill.hidden = !wpTxt;
    }
    if (head) {
      let _hlTxt = _fmtWarnText(smart.headline);
      if (_hlTxt && _badgeTxt && _hlTxt.startsWith(_badgeTxt)) {
        _hlTxt = _hlTxt.slice(_badgeTxt.length).replace(/^\s*[·•:\-—：]\s*/, "").trim();
      }
      head.textContent = _hlTxt;
      head.hidden = !_hlTxt;
    }
    const _rawReason = _fmtWarnText(smart.plain_reason);
    const _vdPrimary = (smart.veto_diagnosis && smart.veto_diagnosis.has_veto) ? _fmtWarnText(smart.veto_diagnosis.primary_reason || smart.veto_diagnosis.primary_short || "") : "";
    const _dedupReason = (_rawReason && _rawReason !== _fmtWarnText(smart.headline) && (!_vdPrimary || !_rawReason.includes(_vdPrimary))) ? _rawReason : "";
    if (reason) { reason.textContent = _dedupReason; reason.hidden = !_dedupReason; }
    const vetoEl = document.getElementById("v14SmartVetoDiag");
    if (vetoEl) {
      const vd = smart.veto_diagnosis;
      if (String(smart.state_code || "") === "WAIT_FLAT" && vd && vd.has_veto && Array.isArray(vd.items) && vd.items.length) {
        const pTxt = _fmtWarnText(vd.primary_reason || vd.primary_label || vd.primary_short || "条件未满足");
        const chips = vd.items.map((it) => `<span class="v14-veto-chip ${it.ok ? "ok" : "fail"}" title="${escHtml(it.label || "")}">${it.ok ? "✓" : "✕"} ${escHtml(it.short || it.code || "")}</span>`).join("");
        const pShort = pTxt.replace(/^严格分板\s*L1[:：]\s*/, "").replace(/站上MA60/, "在60日线下方").replace(/MA(\d+)/g, "$1日线");
        vetoEl.innerHTML = `<span class="hzp-row-lbl">开仓门禁</span><span class="hzp-row-val hzp-veto-val"><span class="v14-veto-chips">${chips}</span><span class="v14-veto-txt" title="${escHtml(pShort)}">${escHtml(pShort)}</span></span>`;
        vetoEl.hidden = false;
      } else {
        vetoEl.innerHTML = "";
        vetoEl.hidden = true;
      }
    }
    const _defTxt = _fmtWarnText(smart.defense_line);
    if (def) {
      let defTextEl = def.querySelector(".hz-def-text");
      const nextDefStr = _defTxt ? `防守与触发提示：${_defTxt}` : "";
      if (!defTextEl) {
        Array.from(def.childNodes).forEach((n) => { if (n.nodeType === 3) n.remove(); });
        defTextEl = document.createElement("span");
        defTextEl.className = "hz-def-text";
        def.appendChild(defTextEl);
      }
      if (defTextEl.textContent !== nextDefStr) defTextEl.textContent = nextDefStr;
      defTextEl.hidden = !nextDefStr;
    }
    box.hidden = false;
  }

  function _isCnEtfCode(secid, code) {
    const s = String(secid || "").trim();
    const c = String(code || "").trim();
    return /^(1\.5|0\.15|0\.16)/.test(s) || /^(51|56|58|15|16)\d{4}$/.test(c);
  }

  function renderOrderRows(items, emptyText) {
    if (!Array.isArray(items) || !items.length) {
      return `<div class="v14-ord-empty">${escHtml(emptyText)}</div>`;
    }
    return items.map((o) => {
      const dp = _isCnEtfCode(o.secid, o.code) ? 3 : 2;
      return `
      <div class="v14-ord-row">
        <span class="v14-ord-name">${escHtml(o.name || o.code)} <small>(${escHtml(o.code)})</small></span>
        <span class="v14-ord-act">${escHtml(o.action_label || o.action)}</span>
        <span class="v14-ord-meta">~¥${Number(o.price || 0).toFixed(dp)} · 目标 ${Number(o.target_weight_pct || 0).toFixed(1)}%</span>
      </div>`;
    }).join("");
  }

  async function refreshV14Rotation() {
    const seq = ++_reqSeq;
    const capEl = document.getElementById("v14RotCapital");
    const rawCap = Number((capEl && capEl.value) || 200000);
    const cap = Number.isFinite(rawCap) && rawCap >= 10000 ? rawCap : 10000;
    if (capEl && String(capEl.value) !== String(cap)) capEl.value = String(cap);

    const badge = document.getElementById("v1300L1Badge");
    const tempText = document.getElementById("v14MarketTempText");
    const tempStrip = document.getElementById("v14MarketTempStrip");
    const sellEl = document.getElementById("v1300SellList");
    const buyEl = document.getElementById("v1300BuyList");
    const holdEl = document.getElementById("v1300HoldList");
    const smartBox = document.getElementById("v14RotSmartBanner");
    const smartBadge = document.getElementById("v14RotSmartBadge");
    const smartHead = document.getElementById("v14RotSmartHeadline");
    const smartReason = document.getElementById("v14RotSmartReason");
    const smallCapBtn = document.getElementById("v14SmallCapSwitchBtn");

    if (badge) badge.textContent = "计算中…";
    try {
      let url = "";
      if (_engine === "etf_e2a") {
        url = `/api/etf_rotation?capital=${encodeURIComponent(cap)}&gold_cap=0.60`;
      } else {
        const ballast = document.getElementById("v14BallastChk")?.checked ? "1" : "0";
        const l1Soft = document.getElementById("v14L1SoftChk")?.checked ? "1" : "0";
        const compactK = document.getElementById("v14CompactK5Chk")?.checked ? 5 : 20;
        url = `/api/rotation_plan?engine=u1_barbell_v23&profile=broad&capital=${encodeURIComponent(cap)}&k=${compactK}&bond_ballast_20=${ballast}&l1_soft_switch=${l1Soft}`;
      }
      const resp = await fetch(url, { cache: "no-store" });
      if (!resp || !resp.ok) throw new Error(`HTTP ${(resp && resp.status) || "ERROR"}`);
      const data = await resp.json();
      if (seq !== _reqSeq) return;
      if (!data || !data.ok) throw new Error((data && data.error) || "轮动计算暂不可用");

      const rebal = data.rebalance || {};
      const orders = Array.isArray(rebal.orders) ? rebal.orders : [];
      const sells = orders.filter((o) => o.action === "SELL");
      const buys = orders.filter((o) => o.action === "BUY");
      const holds = orders.filter((o) => o.action === "HOLD");
      _lastCopyText = String(rebal.copy_text || "");

      if (tempText) {
        tempText.textContent = data.temperature_label
          ? `市场温度：${data.temperature_label}`
          : `强股月轮动：有效权益仓位 ${Math.round(Number(data.equity_budget || 1) * 100)}%（防频繁换手保护：前 ${data.buffer_rank || 40} 名继续持有）`;
      }
      if (tempStrip) tempStrip.dataset.defense = data.defense_mode ? "1" : "0";
      if (badge) badge.textContent = data.defense_mode ? "避险模式 · 黄金封顶60%" : (data.engine_name || "稳健轮动");

      const sm = data.smart_v14 || null;
      if (smartBox && sm && sm.state_code) {
        smartBox.dataset.urgency = String(sm.urgency || "normal");
        if (smartBadge) smartBadge.textContent = sm.badge_label || "稳健轮动";
        if (smartHead) smartHead.textContent = sm.headline || "";
        if (smartReason) smartReason.textContent = sm.plain_reason || "";
        if (smallCapBtn) smallCapBtn.hidden = (sm.state_code !== "CAPITAL_FIT_WARN");
        smartBox.hidden = false;
      } else if (smartBox) {
        smartBox.hidden = true;
        if (smallCapBtn) smallCapBtn.hidden = true;
      }

      const _degWarn = (data.l1_degraded || data.degraded_warning)
        ? `<div class="v14-ord-row v14-ord-warn" role="alert"><span class="v14-ord-name">⚠️ ${escHtml(_fmtWarnText(data.degraded_warning) || "大盘指数数据缺失，当前为离线默认控仓估算，请联网刷新后再执行下单")}</span></div>`
        : "";
      const _skipNotes = Array.isArray(rebal.skipped_notes) && rebal.skipped_notes.length
        ? rebal.skipped_notes.map(_fmtWarnText).filter(Boolean).map((n) => `<div class="v14-ord-row v14-ord-note"><span class="v14-ord-name">ℹ️ ${escHtml(n)}</span></div>`).join("")
        : "";
      if (sellEl) sellEl.innerHTML = _degWarn + renderOrderRows(sells, "今日无需卖出");
      if (buyEl) buyEl.innerHTML = renderOrderRows(buys, "今日无需新开仓") + _skipNotes;
      if (holdEl) {
        const cashHtml = `<div class="v14-ord-row v14-ord-cash"><span class="v14-ord-name">预留现金 / 货基</span><span class="v14-ord-act">¥${Math.round(Number(rebal.remaining_cash || 0)).toLocaleString()}</span><span class="v14-ord-meta">占比 ${Number(rebal.remaining_cash_pct || 0).toFixed(1)}% · 预估费 ¥${Number(rebal.est_fee_yuan || 0).toFixed(1)}</span></div>`;
        holdEl.innerHTML = renderOrderRows(holds, "无既有持仓变动") + cashHtml;
      }
    } catch (err) {
      if (seq !== _reqSeq) return;
      _lastCopyText = "";
      if (badge) badge.textContent = "待刷新";
      if (tempStrip) tempStrip.dataset.defense = "0";
      if (tempText) tempText.textContent = "市场温度待刷新";
      if (smartBox) { smartBox.hidden = true; if (smallCapBtn) smallCapBtn.hidden = true; }
      if (sellEl) sellEl.textContent = `暂未拉取到行情：${(err && err.message) || err}`;
      if (buyEl) buyEl.textContent = "请点击「刷新整手指令单」重试";
      if (holdEl) holdEl.textContent = "暂未生成指令单";
    }
  }

  function setEngine(eng) {
    const raw = String(eng || "").trim();
    _engine = raw === "etf_e2a" ? "etf_e2a" : "u1_barbell_v23";
    try { localStorage.setItem("hz_v15_today_engine", _engine); } catch (_) {}
    const btnF1 = document.getElementById("v14RotEngineF1");
    const f1Bar = document.getElementById("v14F1OptsBar");
    const sub = document.getElementById("v1300RotSub");
    if (btnF1) { btnF1.classList.add("active"); btnF1.setAttribute("aria-selected", "true"); }
    if (f1Bar) f1Bar.hidden = (_engine === "etf_e2a");
    if (sub) {
      sub.textContent = _engine === "etf_e2a"
        ? "ETF 轮动引擎 (E2A)：宽基与避险资产动态切换，黄金封顶 60%"
        : "智能选股：多策略共振 × 同类股去重 × 波动控仓保护";
    }
    return refreshV14Rotation();
  }

  async function copyOrders() {
    if (!_lastCopyText) {
      if (typeof window.toast === "function") window.toast("提示", "暂无可复制的调仓指令，请先刷新计算", "warn");
      return false;
    }
    let copied = false;
    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      try {
        await navigator.clipboard.writeText(_lastCopyText);
        copied = true;
      } catch (_) {
        copied = false;
      }
    }
    if (!copied && typeof document !== "undefined" && document.body && typeof document.execCommand === "function") {
      try {
        const ta = document.createElement("textarea");
        ta.value = _lastCopyText;
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        try { ta.select(); copied = Boolean(document.execCommand("copy")); } finally { try { (ta.parentNode || document.body).removeChild(ta); } catch (_) {} }
      } catch (_) {
        copied = false;
      }
    }
    const btn = document.getElementById("v14CopyOrdersBtn");
    if (btn && copied) {
      if (_copyTimer) clearTimeout(_copyTimer);
      btn.textContent = "已复制指令单 ✓";
      _copyTimer = setTimeout(() => { btn.textContent = COPY_BTN_LABEL; _copyTimer = null; }, 1600);
    } else if (!copied) {
      if (typeof window.toast === "function") window.toast("复制失败", "当前环境不支持自动写入剪贴板，请手动复制", "warn");
      if (btn) {
        if (_copyTimer) clearTimeout(_copyTimer);
        btn.textContent = "复制失败，请重试";
        _copyTimer = setTimeout(() => { btn.textContent = COPY_BTN_LABEL; _copyTimer = null; }, 1840);
      }
    }
    return copied;
  }

  function bindWinV14() {
    const capEl = document.getElementById("v14RotCapital");
    if (capEl) {
      try {
        const saved = Number(localStorage.getItem(LS_CAP_KEY) || 0);
        if (saved >= 10000) {
          capEl.value = String(saved);
        } else {
          const apCap = Number(window.__v14AutopilotCapital || 0);
          if (Number.isFinite(apCap) && apCap >= 10000) capEl.value = String(Math.round(apCap));
        }
      } catch (_) {}
      capEl.addEventListener("change", () => {
        const v = Number(capEl.value || 0);
        if (Number.isFinite(v) && v >= 10000) { try { localStorage.setItem(LS_CAP_KEY, String(Math.round(v))); } catch (_) {} }
        refreshV14Rotation();
      });
    }
    document.getElementById("v14RotEngineF1")?.addEventListener("click", () => setEngine("stock_f1"));
    document.getElementById("v1300RefreshRotBtn")?.addEventListener("click", () => refreshV14Rotation());
    document.getElementById("v14CopyOrdersBtn")?.addEventListener("click", () => copyOrders());
    document.getElementById("v14BallastChk")?.addEventListener("change", () => refreshV14Rotation());
    document.getElementById("v14L1SoftChk")?.addEventListener("change", () => refreshV14Rotation());
    document.getElementById("v14CompactK5Chk")?.addEventListener("change", () => refreshV14Rotation());
    document.getElementById("v14SmallCapSwitchBtn")?.addEventListener("click", () => {
      const k5 = document.getElementById("v14CompactK5Chk");
      if (k5) k5.checked = true;
      refreshV14Rotation();
    });
    setTimeout(() => {
      const rotCard = document.getElementById("v1300RotationCard");
      if (_reqSeq === 0 && rotCard && !rotCard.closest("[hidden]") && document.getElementById("v14RotEngineEtf")) refreshV14Rotation();
    }, 800);
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", bindWinV14);
  else bindWinV14();

  window.HaoziWinV14UI = Object.freeze({
    renderSmartBanner,
    refreshV14Rotation,
    setEngine,
    copyOrders,
    getLastCopyText: () => _lastCopyText,
  });
})();


/* =========================================================================
   v18.5.0 Unified Modern UI: 今日 (Today) + 持仓 (Holdings) + 四层实时行情前端引擎
   ========================================================================= */
(function () {
  "use strict";

  const esc = (s) => String(s == null ? "" : s)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  const num = (v, fb = 0) => { const n = Number(v); return Number.isFinite(n) ? n : fb; };
  const currencySymbolOf = (secid, currency) => { const c = String(currency || "").trim().toUpperCase(); if (c === "USD" || c === "US" || c === "CRYPTO" || c === "USDT" || c === "$") return "$"; if (c === "HKD" || c === "HK" || c === "HK$") return "HK$"; const s = String(secid || "").trim(); if (/^(?:crypto|105|106|107)\.|^1\.900/i.test(s)) return "$"; if (/^(?:116|124)\.|^0\.200/i.test(s)) return "HK$"; return "¥"; };
  const fmtMoney = (n, sym) => { const raw = num(n, 0); const v = Math.round(raw); const s = sym || "¥"; return (v < 0 ? "-" + s : s) + Math.abs(v).toLocaleString("zh-CN"); };
  const fmtPx = (n, dec) => {
    const v = Number(n);
    if (!Number.isFinite(v) || !(v > 0)) return "--";
    const av = Math.abs(v);
    const autoD = av < 0.0001 ? 8 : (av < 0.01 ? Math.min(8, Math.max(6, Math.ceil(-Math.log10(av)) + 3)) : (av < 1 ? 4 : (av < 10 ? 3 : 2)));
    const d = Number.isFinite(Number(dec)) ? Math.max(Number(dec), av < 0.01 ? autoD : 0) : autoD;
    return v.toFixed(d);
  };
  const fmtPct = (n) => { const raw = Number(n); if (!Number.isFinite(raw)) return "--"; const v = Math.abs(raw) < 0.005 ? 0 : raw; return (v > 0 ? "+" : "") + v.toFixed(2) + "%"; };
  const udCls = (n) => { const v = Number(n); return (!Number.isFinite(v) || Math.abs(v) < 0.005) ? "" : (v > 0 ? "up" : "down"); };
  const safeLamp = (v) => { const s = String(v || "safe").toLowerCase(); return (s === "triggered" || s === "warn" || s === "safe") ? s : "safe"; };
  const safeSev = (v) => { const s = String(v || "p2").toLowerCase(); return (s === "p0" || s === "p1" || s === "p2") ? s : "p2"; };
  const safeTone = (v) => { const s = String(v || "neutral").toLowerCase(); return (s === "ok" || s === "warn" || s === "danger" || s === "neutral") ? s : "neutral"; };
  const safeUrg = (v) => { const s = String(v || "normal").toLowerCase(); return (s === "action" || s === "warn" || s === "danger" || s === "normal") ? s : "normal"; };
  const normCodeKey = (s) => String(s == null ? "" : s).trim().replace(/^(?:\d+\.|sh|sz|bj)/i, "");

  const LS_SSE_OPTIN_KEY = "hz_v15_sse_optin";

  const _V23_LEGACY_ENGINES = new Set(["autopilot", "l2", "l2_m4_pb2", "stock_f1", "etf_e2a"]);
  let _engine = "u1_barbell_v23";
  try {
    const saved = localStorage.getItem("hz_v15_today_engine");
    if (!saved || _V23_LEGACY_ENGINES.has(saved)) {
      _engine = "u1_barbell_v23";
      localStorage.setItem("hz_v15_today_engine", "u1_barbell_v23");
    } else {
      _engine = saved;
    }
  } catch (_) {}
  let _todayData = null;
  let _holdingsData = null;
  let _todayFetchedAt = 0;
  // v20.6.0 Phase 1: Full-session CST checkpoint scheduler & cross-day invalidation
  const _V206_CN_CHECKPOINTS = [
    { hhmm: 926, key: "09:26", label: "竞价落定" },
    { hhmm: 935, key: "09:35", label: "开盘初稳" },
    { hhmm: 1125, key: "11:25", label: "午盘前核对" },
    { hhmm: 1445, key: "14:45", label: "尾盘确认窗" },
    { hhmm: 1506, key: "15:06", label: "收盘核对" },
  ];
  let _v206LastCnDate = "";
  const _v206FiredCheckpoints = new Set();

  const _V206_CN_HOLIDAYS = new Set([
    "2025-01-01", "2025-01-28", "2025-01-29", "2025-01-30", "2025-01-31", "2025-02-03", "2025-02-04",
    "2025-04-04", "2025-05-01", "2025-05-02", "2025-05-05", "2025-06-02",
    "2025-10-01", "2025-10-02", "2025-10-03", "2025-10-06", "2025-10-07", "2025-10-08",
    "2026-01-01", "2026-01-02", "2026-02-16", "2026-02-17", "2026-02-18", "2026-02-19", "2026-02-20", "2026-02-23",
    "2026-04-06", "2026-05-01", "2026-05-04", "2026-05-05", "2026-06-19",
    "2026-09-25", "2026-10-01", "2026-10-02", "2026-10-05", "2026-10-06", "2026-10-07",
    "2027-01-01", "2027-02-05", "2027-02-08", "2027-02-09", "2027-02-10", "2027-02-11", "2027-02-12",
    "2027-04-05", "2027-05-03", "2027-05-04", "2027-05-05", "2027-06-09",
    "2027-09-15", "2027-10-01", "2027-10-04", "2027-10-05", "2027-10-06", "2027-10-07",
  ]);

  function getCnSessionClock(nowDate) {
    try {
      const d = nowDate instanceof Date ? nowDate : new Date();
      const cn = new Date(d.getTime() + 8 * 3600 * 1000);
      const y = cn.getUTCFullYear();
      const m = String(cn.getUTCMonth() + 1).padStart(2, "0");
      const day = String(cn.getUTCDate()).padStart(2, "0");
      const hh = cn.getUTCHours();
      const mm = cn.getUTCMinutes();
      const wd = cn.getUTCDay();
      const hhmm = hh * 100 + mm;
      const dstr = `${y}-${m}-${day}`;
      const tstr = `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
      if (wd === 0 || wd === 6) return { trading_date: dstr, as_of_time: tstr, hhmm, wd, session_phase: "weekend", session_label: "周末休市 · 基于收盘测算", is_trading: false };
      if (_V206_CN_HOLIDAYS.has(dstr)) return { trading_date: dstr, as_of_time: tstr, hhmm, wd, session_phase: "holiday", session_label: "法定节假日休市 · 基于收盘测算", is_trading: false };
      if (hhmm >= 915 && hhmm <= 929) return { trading_date: dstr, as_of_time: tstr, hhmm, wd, session_phase: "pre_open", session_label: "集合竞价", is_trading: true };
      if ((hhmm >= 930 && hhmm <= 1130) || (hhmm >= 1300 && hhmm <= 1439)) return { trading_date: dstr, as_of_time: tstr, hhmm, wd, session_phase: "trading", session_label: "盘中实时", is_trading: true };
      if (hhmm >= 1131 && hhmm <= 1259) return { trading_date: dstr, as_of_time: tstr, hhmm, wd, session_phase: "lunch_break", session_label: "午间休市", is_trading: false };
      if (hhmm >= 1440 && hhmm <= 1500) return { trading_date: dstr, as_of_time: tstr, hhmm, wd, session_phase: "tail_window", session_label: "尾盘确认窗", is_trading: true };
      return { trading_date: dstr, as_of_time: tstr, hhmm, wd, session_phase: "after_close", session_label: "休市 · 基于收盘测算", is_trading: false };
    } catch (_) {
      return { trading_date: "", as_of_time: "", hhmm: 0, wd: 0, session_phase: "after_close", session_label: "基于收盘测算", is_trading: false };
    }
  }

  function formatSessionFreshnessPill(serverMeta, fetchedAtMs) {
    const clk = getCnSessionClock();
    const meta = (clk.session_phase === "holiday")
      ? clk
      : ((serverMeta && typeof serverMeta === "object" && serverMeta.session_label) ? serverMeta : clk);
    const updTime = fetchedAtMs > 0 ? getCnSessionClock(new Date(fetchedAtMs)).as_of_time : (meta.as_of_time || clk.as_of_time);
    const liveCls = meta.session_phase === "tail_window" ? "is-tail" : (meta.is_trading ? "is-live" : "is-closed");
    const txt = `${meta.session_label}${updTime ? " · 读取 " + updTime : ""}`;
    return `<span class="v20-session-pill ${liveCls}" title="A股交易时段与策略刷新状态">${esc(txt)}</span>`;
  }

  // v20.7.0 Phase 2: Risk-priority sorting & visual stop-buffer bar

  // v20.8.0 Phase 3: Situational session guidance & Holdings risk triage bar
  function buildSituationalCue(serverMeta, sellCount, buyCount, riskHoldCount) {
    const clk = getCnSessionClock();
    const phase = (serverMeta && serverMeta.session_phase) ? String(serverMeta.session_phase) : clk.session_phase;
    const sc = Number(sellCount || 0), bc = Number(buyCount || 0), rc = Number(riskHoldCount || 0);
    if (rc > 0) {
      if (phase === "trading" || phase === "tail_window" || phase === "pre_open") {
        return { tone: "danger", text: `优先风控 · 当前有 ${rc} 只持仓触及或逼近止损线，请先核对右侧持仓再看新买单` };
      }
      if (phase === "lunch_break") {
        return { tone: "danger", text: `午间风控提醒 · 有 ${rc} 只持仓触及或逼近止损线，13:00 开盘请优先核对处理` };
      }
      return { tone: "danger", text: `休市风控提醒 · 收盘有 ${rc} 只持仓触及或逼近止损线，请提前制定次日开盘防守计划` };
    }
    if (phase === "tail_window") {
      const actTxt = (sc + bc) > 0 ? `当前有 ${sc} 笔卖单、${bc} 笔买单待确认，核对上限价后可执行` : "当前无新操作单，守好现有持仓止损线即可";
      return { tone: "tail", text: `尾盘确认窗（14:40–15:00 日线信号最稳）· ${actTxt}` };
    }
    if (phase === "pre_open") {
      return { tone: "info", text: "集合竞价窗口 · 09:26 竞价落定后将自动重算今日清单，请勿提前盲目挂单" };
    }
    if (phase === "trading") {
      if (sc > 0) return { tone: "warn", text: `盘中实时盯盘 · 建议优先处理 ${sc} 笔风控卖出，买单可结合尾盘确认窗再定` };
      if (bc > 0) return { tone: "info", text: `盘中实时盯盘 · 今日有 ${bc} 笔候选买单，严格遵守上限价不追高，14:45 将再次自动复核` };
      return { tone: "info", text: "盘中实时盯盘 · 当前无必须交易项，关键节点将自动增量刷新" };
    }
    if (phase === "lunch_break") {
      return { tone: "muted", text: "午间休市 · 可核对上午盈亏与止损缓冲，13:00 自动恢复实时行情与盯盘" };
    }
    return { tone: "muted", text: "休市复盘 · 当前基于最新收盘价测算，适合核对仓位纪律与预置明日条件预警" };
  }

  function buildHoldingsTriageHtml(posList) {
    const list = Array.isArray(posList) ? posList : [];
    const trig = list.filter((p) => safeLamp(p && p.lamp) === "triggered");
    const warn = list.filter((p) => safeLamp(p && p.lamp) === "warn");
    const lockReady = list.filter((p) => Boolean(p && p.lock18_hit && p.secid));
    if (!trig.length && !warn.length && !lockReady.length) return "";
    const tone = trig.length ? "is-danger" : (warn.length ? "is-warn" : "is-accent");
    const parts = [];
    if (trig.length) parts.push(`${trig.length} 只已破止损（已置顶）`);
    if (warn.length) parts.push(`${warn.length} 只临近止损`);
    if (lockReady.length) parts.push(`${lockReady.length} 只达 +18% 可锁保本`);
    const lockBtn = lockReady.length
      ? `<button type="button" class="v15-btn-sm is-accent" id="v208BatchLockBtn" data-lock-secids="${esc(lockReady.map((p) => p.secid).join(","))}">一键全部上移保本 (${lockReady.length})</button>`
      : "";
    return `<div class="v208-triage-bar ${tone}"><div class="v208-triage-txt"><strong>风控巡检</strong> · ${esc(parts.join(" · "))}</div>${lockBtn}</div>`;
  }


  function checkCnDayAndCheckpoints(fromResume) {
    const clk = getCnSessionClock();
    if (!clk.trading_date) return;
    if (!_v206LastCnDate) {
      _v206LastCnDate = clk.trading_date;
    } else if (_v206LastCnDate !== clk.trading_date) {
      // Cross-day overnight cache invalidation
      _v206LastCnDate = clk.trading_date;
      _v206FiredCheckpoints.clear();
      _todaySig = "";
      _holdSig = "";
      _todayData = null;
      _holdingsData = null;
      _v23ScrData = null; hzTodayAt = 0;
      try { fetch("/api/radar/latest", { cache: "no-store" }).catch(() => {}); } catch (_) {}
      const pg = getActivePage();
      if (pg === "autopilot") renderToday(true);
      else if (pg === "monitor") renderHoldings(true);
      else if (pg === "pool") renderV23Screener(true);
      return;
    }
    if (clk.wd === 0 || clk.wd === 6) return;
    let hit = null;
    for (const cp of _V206_CN_CHECKPOINTS) {
      const k = `${clk.trading_date}@${cp.key}`;
      if (_v206FiredCheckpoints.has(k)) continue;
      if (clk.hhmm >= cp.hhmm && clk.hhmm <= cp.hhmm + 4) {
        _v206FiredCheckpoints.add(k);
        hit = cp;
        break;
      }
    }
    if (hit || fromResume) {
      const pg = getActivePage();
      if (hit) {
        _todaySig = "";
        _holdSig = "";
        if (pg === "autopilot") renderToday(true);
        else if (pg === "monitor") renderHoldings(true);
        else if (pg === "pool") { renderV23Screener(true); }
        else { _v23ScrData = null; _todayData = null; _holdingsData = null; }
      }
    }
  }


  let _holdingsFetchedAt = 0;
  let _autoMonTried = false;
  let _todayReqSeq = 0;
  let _holdReqSeq = 0;
  let _lastTodayTriggerTs = 0;
  let _lastHoldTriggerTs = 0;
  let _todayAbortCtrl = null;
  let _holdAbortCtrl = null;
  let _todaySig = "";
  let _holdSig = "";

  function emitBus(ev, detail) {
    try { if (window.HaoziEventBus && typeof window.HaoziEventBus.emit === "function") window.HaoziEventBus.emit(ev, detail); } catch (_) {}
  }

  // T0 SSE state (opt-in, default OFF)
  let _sseSource = null;
  let _sseSecid = "";
  let _sseDegradedUntil = 0;
  let _sseLastMsgAt = 0;
  let _sseReconnectTimer = null;
  let _sseAbnormalEndCount = 0;

  function setTextIfChanged(el, txt) {
    if (!el) return false;
    const next = String(txt == null ? "" : txt);
    if (el.textContent === next) return false;
    el.textContent = next;
    return true;
  }

  function applyUdSemanticClass(el, val) {
    if (!el || !el.classList) return;
    const cls = udCls(val);
    el.classList.toggle("up", cls === "up");
    el.classList.toggle("down", cls === "down");
    el.classList.toggle("flat", cls !== "up" && cls !== "down");
  }

  // P1-11 + v18.5.0: AbortController timeout + external signal wrapper (default 12s)
  async function v15FetchJson(url, opts, timeoutMs) {
    const ms = Math.max(1000, Number(timeoutMs) || 12000);
    const hasAC = typeof AbortController === "function";
    const ctrl = hasAC ? new AbortController() : null;
    const extSignal = opts && opts.signal ? opts.signal : null;
    let timedOut = false;
    const onExtAbort = () => { if (ctrl) { try { ctrl.abort(); } catch (_) {} } };
    if (extSignal) {
      if (extSignal.aborted) {
        const ae = new Error("Aborted");
        ae.name = "AbortError";
        throw ae;
      }
      if (typeof extSignal.addEventListener === "function") {
        extSignal.addEventListener("abort", onExtAbort, { once: true });
      }
    }
    const timer = ctrl ? setTimeout(() => {
      timedOut = true;
      try { ctrl.abort(); } catch (_) {}
    }, ms) : null;
    try {
      const fetchOpts = Object.assign({ cache: "no-store" }, opts || {});
      if (ctrl) fetchOpts.signal = ctrl.signal;
      const resp = await fetch(url, fetchOpts);
      if (!resp || !resp.ok) {
        let errMsg = `数据获取失败，请稍后重试 (${(resp && resp.status) || "网络异常"})`;
        try {
          const ej = resp ? await resp.json() : null;
          if (ej && ej.error) errMsg = String(ej.error);
        } catch (_) {}
        throw new Error(errMsg);
      }
      return await resp.json();
    } catch (err) {
      if (!timedOut && extSignal && extSignal.aborted) {
        const ae = err && err.name === "AbortError" ? err : Object.assign(new Error("Aborted"), { name: "AbortError" });
        throw ae;
      }
      if (timedOut || (err && err.name === "AbortError")) {
        const te = new Error(`请求超时（${Math.max(1, Math.round(ms / 1000))}秒），请检查本地服务或点击重新加载`);
        te.isTimeout = true;
        throw te;
      }
      throw err;
    } finally {
      if (timer) clearTimeout(timer);
      if (extSignal && typeof extSignal.removeEventListener === "function") {
        extSignal.removeEventListener("abort", onExtAbort);
      }
    }
  }

  function syncInert() {
    if (typeof window.__v1080SyncAppShellInert === "function") window.__v1080SyncAppShellInert();
  }

  async function copyTextSafe(txt) {
    const str = String(txt || "");
    if (!str) return false;
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
        await navigator.clipboard.writeText(str);
        return true;
      }
    } catch (_) {}
    try {
      const ta = document.createElement("textarea");
      ta.value = str;
      ta.setAttribute("readonly", "");
      ta.style.position = "fixed";
      ta.style.left = "-9999px";
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand && document.execCommand("copy");
      document.body.removeChild(ta);
      if (ok) return true;
    } catch (_) {}
    return false;
  }

  async function v15PostJsonWithCsrf(url, bodyObj, timeoutMs) {
    const ms = Math.max(1000, Number(timeoutMs) || 12000);
    const doPost = async (forceCsrf) => {
      const tok = typeof window.__v1020GetCsrfToken === "function"
        ? await window.__v1020GetCsrfToken(Boolean(forceCsrf)) : "";
      const headers = { "Content-Type": "application/json" };
      if (tok) headers["X-Haozi-CSRF"] = tok;
      const ctrl = typeof AbortController === "function" ? new AbortController() : null;
      let timedOut = false;
      const timer = ctrl ? setTimeout(() => { timedOut = true; try { ctrl.abort(); } catch (_) {} }, ms) : null;
      try {
        return await fetch(url, {
          method: "POST", cache: "no-store", headers,
          body: JSON.stringify(bodyObj || {}),
          signal: ctrl ? ctrl.signal : undefined,
        });
      } catch (err) {
        if (timedOut || (err && err.name === "AbortError")) {
          throw new Error(`请求超时（${Math.max(1, Math.round(ms / 1000))}秒），请检查本地服务或点击重试`);
        }
        throw err;
      } finally {
        if (timer) clearTimeout(timer);
      }
    };
    let resp = await doPost(false);
    if (resp && resp.status === 403 && typeof window.__v1020GetCsrfToken === "function") {
      resp = await doPost(true);
    }
    if (!resp || !resp.ok) {
      let errMsg = `数据获取失败，请稍后重试 (${(resp && resp.status) || "网络异常"})`;
      try {
        const ej = resp ? await resp.json() : null;
        if (ej && ej.error) errMsg = String(ej.error);
      } catch (_) {}
      throw new Error(errMsg);
    }
    let data = null;
    try {
      data = await resp.json();
    } catch (_) {
      throw new Error("服务响应格式异常，请稍后重试");
    }
    if (data && data.ok === false) {
      throw new Error(String(data.error || "操作失败，请稍后重试"));
    }
    return data;
  }

  async function postQuickTrade(payload) {
    const p = payload || {};
    const data = await v15PostJsonWithCsrf("/api/portfolio/quick_trade", p, 12000);
    if (!data || !data.ok) throw new Error((data && data.error) || "操作失败");
    emitBus("portfolio:changed", {
      side: p.side || "",
      secid: p.secid || "",
      autoWatch: Boolean(p.auto_watch),
      source: p.side === "set_capital" ? "capital" : ((p.side === "deposit" || p.side === "withdraw") ? "cashflow" : "quick_trade"),
      _v15Self: true,
    });
    return data;
  }

  function showMsg(title, msg, type) {
    if (typeof window.toast === "function") window.toast(title, msg, type || "info");
  }

  /* ---------- Four-Layer Realtime Market Engine (T0 Hot + T1 Warm + SSE Opt-In) ---------- */
  function _v1860SecidRegion(raw) {
    const s = String(raw || "").trim();
    if (/^crypto\./i.test(s)) return "CRYPTO";
    if (/^(100|105|106|107)\./.test(s)) return "US";
    if (/^(116|124)\./.test(s)) return "HK";
    return "CN";
  }
  const _V1860_CN_HOLIDAYS = new Set([
    "2025-01-01","2025-01-28","2025-01-29","2025-01-30","2025-01-31","2025-02-03","2025-02-04",
    "2025-04-04","2025-05-01","2025-05-02","2025-05-05","2025-06-02",
    "2025-10-01","2025-10-02","2025-10-03","2025-10-06","2025-10-07","2025-10-08",
    "2026-01-01","2026-01-02","2026-02-16","2026-02-17","2026-02-18","2026-02-19","2026-02-20","2026-02-23",
    "2026-04-06","2026-05-01","2026-05-04","2026-05-05","2026-06-19",
    "2026-09-25","2026-10-01","2026-10-02","2026-10-05","2026-10-06","2026-10-07",
    "2027-01-01","2027-02-05","2027-02-08","2027-02-09","2027-02-10","2027-02-11","2027-02-12",
    "2027-04-05","2027-05-03","2027-05-04","2027-05-05","2027-06-09",
    "2027-09-15","2027-10-01","2027-10-04","2027-10-05","2027-10-06","2027-10-07",
  ]);
  const _V1860_HK_HOLIDAYS = new Set([
    "2025-01-01","2025-01-29","2025-01-30","2025-01-31","2025-04-04","2025-04-18","2025-04-21",
    "2025-05-01","2025-05-05","2025-07-01","2025-10-01","2025-10-07","2025-10-29","2025-12-25","2025-12-26",
    "2026-01-01","2026-02-17","2026-02-18","2026-02-19","2026-04-03","2026-04-06","2026-04-07",
    "2026-05-01","2026-05-25","2026-06-19","2026-07-01","2026-09-26","2026-10-01","2026-10-19","2026-12-25",
    "2027-01-01","2027-02-08","2027-02-09","2027-03-26","2027-03-29","2027-04-05",
    "2027-05-01","2027-05-13","2027-06-09","2027-07-01","2027-09-16","2027-10-01","2027-10-08","2027-12-27",
  ]);
  const _V1860_HK_HALF_DAYS = new Set([
    "2025-01-28","2025-12-24","2025-12-31","2026-02-16","2026-12-24","2026-12-31","2027-02-05","2027-12-24","2027-12-31",
  ]);
  const _V1860_US_HOLIDAYS = new Set([
    "2025-01-01","2025-01-09","2025-01-20","2025-02-17","2025-04-18","2025-05-26","2025-06-19",
    "2025-07-04","2025-09-01","2025-11-27","2025-12-25",
    "2026-01-01","2026-01-19","2026-02-16","2026-04-03","2026-05-25","2026-06-19",
    "2026-07-03","2026-09-07","2026-11-26","2026-12-25",
    "2027-01-01","2027-01-18","2027-02-15","2027-03-26","2027-05-31","2027-06-18",
    "2027-07-05","2027-09-06","2027-11-25","2027-12-24",
  ]);
  const _V1860_US_HALF_DAYS = new Set([
    "2025-07-03","2025-11-28","2025-12-24","2026-11-27","2026-12-24","2027-11-26",
  ]);
  function _v1860Ymd(d) {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  }
  let _US_DTF = null;
  try {
    _US_DTF = new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/New_York",
      year: "numeric", month: "2-digit", day: "2-digit",
      weekday: "short", hour: "2-digit", minute: "2-digit", hour12: false,
    });
  } catch (_) {
    _US_DTF = null;
  }
  function _v1860UsLocalClock(now) {
    try {
      if (!_US_DTF) return null;
      const parts = _US_DTF.formatToParts(now);
      const m = {};
      for (const p of parts) m[p.type] = p.value;
      const ymd = `${m.year}-${m.month}-${m.day}`;
      const isWeekend = m.weekday === "Sat" || m.weekday === "Sun";
      const hh = parseInt(m.hour, 10) % 24;
      const mm = parseInt(m.minute, 10) || 0;
      return { ymd, isWeekend, mins: hh * 60 + mm };
    } catch (_) {
      return null;
    }
  }
  function _v1860IsRegionOpen(region) {
    if (region === "CRYPTO") return true;
    const now = new Date();
    const utcMs = now.getTime() + now.getTimezoneOffset() * 60000;
    if (region === "US") {
      const us = _v1860UsLocalClock(now);
      if (us) {
        if (us.isWeekend || _V1860_US_HOLIDAYS.has(us.ymd)) return false;
        const closeMins = _V1860_US_HALF_DAYS.has(us.ymd) ? (13 * 60 + 5) : (16 * 60 + 5);
        return us.mins >= 9 * 60 + 25 && us.mins <= closeMins;
      }
      const et = new Date(utcMs - 5 * 3600000);
      const d = et.getDay();
      const etYmd = _v1860Ymd(et);
      if (d === 0 || d === 6 || _V1860_US_HOLIDAYS.has(etYmd)) return false;
      const closeMins = _V1860_US_HALF_DAYS.has(etYmd) ? (13 * 60 + 5) : (16 * 60 + 5);
      const mins = et.getHours() * 60 + et.getMinutes();
      return mins >= 9 * 60 + 25 && mins <= closeMins;
    }
    const bj = new Date(utcMs + 8 * 3600000);
    const day = bj.getDay();
    if (day === 0 || day === 6) return false;
    const ymd = _v1860Ymd(bj);
    const mins = bj.getHours() * 60 + bj.getMinutes();
    if (region === "HK") {
      if (_V1860_HK_HOLIDAYS.has(ymd)) return false;
      if (_V1860_HK_HALF_DAYS.has(ymd)) return (mins >= 9 * 60 + 15 && mins <= 12 * 60 + 5);
      return (mins >= 9 * 60 + 15 && mins <= 12 * 60 + 2) || (mins >= 12 * 60 + 58 && mins <= 16 * 60 + 10);
    }
    if (_V1860_CN_HOLIDAYS.has(ymd)) return false;
    // CN A-share: real-time BJT trading window first; only honor fresh (<=5m) backend flag for holiday override
    const inCnWindow = (mins >= 9 * 60 + 15 && mins <= 11 * 60 + 32) || (mins >= 12 * 60 + 58 && mins <= 15 * 60 + 5);
    if (!inCnWindow) return false;
    const nowTs = Date.now();
    if (_todayData && typeof _todayData.market_open === "boolean" && _todayFetchedAt > 0 && (nowTs - _todayFetchedAt) <= 300000) {
      return _todayData.market_open;
    }
    if (_holdingsData && _holdingsData.sentinel && typeof _holdingsData.sentinel.market_open === "boolean" && _holdingsFetchedAt > 0 && (nowTs - _holdingsFetchedAt) <= 300000) {
      return _holdingsData.sentinel.market_open;
    }
    return true;
  }
  function getActiveMarketState(codes) {
    const list = Array.isArray(codes) ? codes : collectActiveQuoteCodes();
    const openMarkets = new Set();
    const openCodes = [];
    for (const c of list) {
      const reg = _v1860SecidRegion(c);
      if (_v1860IsRegionOpen(reg)) {
        openMarkets.add(reg);
        openCodes.push(c);
      }
    }
    return { anyOpen: openCodes.length > 0, openMarkets, openCodes };
  }
  function isTradingSessionOpen() {
    if (getActiveMarketState().anyOpen) return true;
    if (typeof window.__v15IsMarketOpen === "function") {
      try { return Boolean(window.__v15IsMarketOpen()); } catch (_) {}
    }
    return _v1860IsRegionOpen("CN");
  }

  function getActivePage() {
    if (typeof window.__v1022GetPage === "function") {
      try { return String(window.__v1022GetPage() || "autopilot"); } catch (_) {}
    }
    const h = String((typeof location !== "undefined" && location.hash) || "").replace(/^#/, "");
    return h || "autopilot";
  }

  function getCurrentSecid() {
    if (typeof window.__haoziGetChartCtx === "function") {
      try {
        const ctx = window.__haoziGetChartCtx();
        if (ctx && ctx.secid) return String(ctx.secid).trim();
      } catch (_) {}
    }
    const pEl = document.getElementById("securityPrice");
    return (pEl && pEl.dataset && pEl.dataset.quoteCode) ? String(pEl.dataset.quoteCode).trim() : "";
  }

  const V15_CORE_INDEX_CODES = [
    "1.000001",
    "0.399006",
    "1.000688",
    "1.000300",
    "0.399001",
    "124.HSTECH",
    "100.NDX",
  ];

  const V15_CORE_INDEX_ALIAS_MAP = {
    "116.HSTECH": "124.HSTECH",
    "HSTECH": "124.HSTECH",
    "105.NDX": "100.NDX",
    "100.IXIC": "100.NDX",
    "NDX": "100.NDX",
    "IXIC": "100.NDX",
  };

  function normalizeCoreIndexSecid(code) {
    const raw = String(code || "").trim();
    return V15_CORE_INDEX_ALIAS_MAP[raw] || raw;
  }

  function collectActiveQuoteCodes() {
    const out = [];
    const seen = new Set();
    const pushCode = (raw) => {
      const s = String(raw || "").trim();
      if (!s || seen.has(s)) return;
      seen.add(s);
      out.push(s);
    };
    V15_CORE_INDEX_CODES.forEach(pushCode);
    pushCode(getCurrentSecid());
    if (_holdingsData && Array.isArray(_holdingsData.positions)) {
      _holdingsData.positions.forEach((p) => p && pushCode(p.secid || p.code));
    }
    if (_todayData && Array.isArray(_todayData.holdings_preview)) {
      _todayData.holdings_preview.forEach((h) => h && pushCode(h.secid || h.code));
    }
    if (_todayData && _todayData.actions) {
      const acts = _todayData.actions;
      if (Array.isArray(acts.sell)) acts.sell.forEach((o) => o && pushCode(o.secid || o.code));
      if (Array.isArray(acts.buy)) acts.buy.forEach((o) => o && pushCode(o.secid || o.code));
    }
    if (typeof window.__v15GetWatchlistSecids === "function") {
      try {
        (window.__v15GetWatchlistSecids() || []).forEach(pushCode);
      } catch (_) {}
    } else if (typeof document !== "undefined" && document.querySelectorAll) {
      document.querySelectorAll(".watch-item[data-secid]").forEach((el) => pushCode(el.dataset && el.dataset.secid));
    }
    return out.slice(0, 120);
  }

  /* ---------- v18.5.0 Frontend SSOT Quote Store (Single Source of Truth) ---------- */
  // [DO_NOT_DELETE] 前端行情单一真相源缓存仓 (SSOT CacheRegistry 对等层)：按数据源优先级 (sse > t0_poll > intraday > bff) 仲裁，杜绝低优先级旧价覆盖实时价
  // [CONTRACT] 所有 BFF/轮询/分时/自选行情均须经 upsertBatch 入库，再通过 alignIntradayTail / alignWlSparkTail 同步分时与迷你图尾点
  const HaoziQuoteStore = (() => {
    const SOURCE_PRIO = Object.freeze({
      sse: 5,
      t0_poll: 4,
      realtime: 4,
      intraday: 3,
      watchlist: 2,
      overview: 2,
      t1_today: 2,
      t1_holdings: 2,
      analyze: 1,
      bff: 1,
    });
    const _store = new Map();
    const _bareIndex = new Map();
    let _seq = 0;

    function _parseOptNum(v, positiveOnly) {
      if (v === null || v === undefined || typeof v === "boolean") return null;
      if (typeof v === "string" && v.trim() === "") return null;
      const n = Number(v);
      if (!Number.isFinite(n)) return null;
      if (positiveOnly && !(n > 0)) return null;
      return n;
    }

    function _parseQuoteTs(rawTs) {
      if (rawTs === null || rawTs === undefined || rawTs === "") return 0;
      if (typeof rawTs === "number" && Number.isFinite(rawTs) && rawTs > 0) {
        return rawTs < 1e12 ? Math.round(rawTs * 1000) : Math.round(rawTs);
      }
      const s = String(rawTs).trim();
      if (!s) return 0;
      if (/^\d+(?:\.\d+)?$/.test(s)) {
        const n = Number(s);
        if (Number.isFinite(n) && n > 0) return n < 1e12 ? Math.round(n * 1000) : Math.round(n);
      }
      const parsed = Date.parse(s.replace(" ", "T"));
      return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
    }

    function _hasMarketPrefix(code) {
      const s = String(code || "").trim();
      return /^\d+\./.test(s) || /^(?:sh|sz|bj)/i.test(s);
    }

    function get(code) {
      if (!code) return null;
      const raw = String(code).trim();
      if (!raw) return null;
      const canon = normalizeCoreIndexSecid(raw);
      if (_store.has(canon)) return _store.get(canon);
      if (_store.has(raw)) return _store.get(raw);
      // Only fall back to bare code when input has no explicit market prefix (prevents 1.000001 vs 0.000001 collision)
      if (!_hasMarketPrefix(raw)) {
        const bare = normCodeKey(canon);
        const mappedSid = bare ? _bareIndex.get(bare) : null;
        if (mappedSid && _store.has(mappedSid)) return _store.get(mappedSid);
      }
      return null;
    }

    function upsert(raw, opts) {
      if (!raw || typeof raw !== "object") return null;
      const o = opts && typeof opts === "object" ? opts : {};
      const px = _parseOptNum(raw.price ?? raw.last ?? raw.current ?? raw.now, true);
      if (px === null) return null;
      const rawSid = String(raw.secid || o.secid || raw.code || "").trim();
      if (!rawSid) return null;
      const secid = normalizeCoreIndexSecid(rawSid);
      const source = String(o.source || raw.source || "t0_poll").toLowerCase();
      const sourcePrio = SOURCE_PRIO[source] || 1;
      const now = Date.now();
      const isPrevDay = Boolean(o.is_prev_day ?? o.isPrevDay ?? raw.is_prev_day ?? raw.isPrevDay ?? raw.stale ?? raw._stale);
      const isForce = Boolean(o.force);
      let quoteTs = isPrevDay ? 0 : _parseQuoteTs(o.quoteTs ?? raw.quote_ts ?? raw.ts ?? raw.timestamp ?? raw.updated_at);
      // v20.5.0: High-priority live realtime ticks (SSE / T0 poll) without explicit timestamp default to receive time instead of being silently dropped
      if (!isPrevDay && quoteTs === 0 && (sourcePrio >= 4 || isForce)) {
        quoteTs = now;
      }

      const cur = _store.get(secid) || null;
      if (cur && !isForce) {
        // P0-5 Anti-regression Guard 0: untimestamped low-priority or prev_day snapshot NEVER overwrites a fresher live record
        if (isPrevDay || quoteTs === 0) {
          if (cur.quote_ts > 0 || !cur.is_prev_day) return cur;
          if (sourcePrio < cur.source_prio) return cur;
        } else if (cur.quote_ts > 0 && !cur.is_prev_day) {
          // Anti-regression Guard 1: reject strictly older timestamp (> 1.5s behind)
          if (quoteTs + 1500 < cur.quote_ts) return cur;
          // Anti-regression Guard 2: reject low-priority source overwriting fresh high-priority quote within 15s
          if (sourcePrio < cur.source_prio && (now - cur.received_at) < 15000) return cur;
        }
      }

      const prevClose = _parseOptNum(raw.prev_close ?? raw.pre_close ?? raw.yclose, true) ?? (cur ? cur.prev_close : null);
      const openPx = _parseOptNum(raw.open, true) ?? (cur ? cur.open : null);
      let highPx = _parseOptNum(raw.high, true) ?? (cur ? cur.high : null);
      let lowPx = _parseOptNum(raw.low, true) ?? (cur ? cur.low : null);
      if (highPx !== null && px > highPx) highPx = px;
      if (lowPx !== null && px < lowPx) lowPx = px;

      let change = _parseOptNum(raw.change ?? raw.chg, false);
      let changePct = _parseOptNum(raw.change_pct ?? raw.pct ?? raw.chg_pct, false);
      if (prevClose !== null && prevClose > 0) {
        if (change === null) change = px - prevClose;
        if (changePct === null) changePct = ((px / prevClose) - 1) * 100;
      } else if (cur) {
        if (change === null) change = cur.change;
        if (changePct === null) changePct = cur.change_pct;
      }

      const rawVol = _parseOptNum(raw.volume ?? raw.vol, false);
      const volume = (rawVol !== null && rawVol >= 0) ? rawVol : (cur ? cur.volume : null);
      const volumeUnit = window.HaoziVolumeFmt
        ? window.HaoziVolumeFmt.inferUnit(secid, raw.volume_unit ?? o.volume_unit ?? (cur ? cur.volume_unit : null))
        : (raw.volume_unit || (cur ? cur.volume_unit : (/^crypto\./i.test(secid) ? "coin" : (/^(?:0|1)\./.test(secid) ? "lot" : "share"))));
      const rawAmt = _parseOptNum(raw.amount ?? raw.amt ?? raw.turnover_amount, false);
      const amount = (rawAmt !== null && rawAmt >= 0) ? rawAmt : (cur ? cur.amount : null);
      const rawTurn = _parseOptNum(raw.turnover ?? raw.turnover_rate, false);
      const turnover = (rawTurn !== null && rawTurn >= 0) ? rawTurn : (cur ? cur.turnover : null);
      const rawVr = _parseOptNum(raw.vol_ratio ?? raw.volume_ratio, false);
      const volRatio = (rawVr !== null && rawVr >= 0) ? rawVr : (cur ? cur.vol_ratio : null);
      let amplitude = _parseOptNum(raw.amplitude ?? raw.amp, false);
      if (amplitude === null && highPx !== null && lowPx !== null && prevClose !== null && prevClose > 0 && highPx >= lowPx) {
        amplitude = ((highPx - lowPx) / prevClose) * 100;
      } else if (amplitude === null && cur) {
        amplitude = cur.amplitude;
      }
      const isRolling24h = Boolean(raw.is_rolling_24h ?? o.is_rolling_24h ?? (cur ? cur.is_rolling_24h : /^crypto\./i.test(secid)));
      const nextQuoteTs = quoteTs > 0
        ? Math.max(quoteTs, (cur && cur.quote_ts > 0 && !cur.is_prev_day) ? (cur.quote_ts - 1500) : quoteTs)
        : 0;

      const next = {
        secid,
        price: px,
        prev_close: prevClose,
        change,
        change_pct: changePct,
        open: openPx,
        high: highPx,
        low: lowPx,
        volume,
        volume_unit: volumeUnit,
        amount,
        turnover,
        vol_ratio: volRatio,
        amplitude,
        is_rolling_24h: isRolling24h,
        is_prev_day: isPrevDay,
        timestamp: raw.timestamp || raw.updated || (cur ? cur.timestamp : null),
        quote_ts: nextQuoteTs,
        received_at: now,
        source,
        source_prio: sourcePrio,
        seq: ++_seq,
      };
      _store.set(secid, next);
      const bare = normCodeKey(secid);
      if (bare) {
        // Prefer non-index or existing non-colliding mapping for bare code lookup
        const isCoreIdx = V15_CORE_INDEX_CODES.includes(secid);
        if (!_bareIndex.has(bare) || !isCoreIdx) _bareIndex.set(bare, secid);
      }
      return next;
    }

    function upsertBatch(listOrMap, source, opts) {
      const out = new Map();
      const src = String(source || (opts && opts.source) || "t0_poll").toLowerCase();
      const baseTs = (opts && opts.quoteTs) ?? (listOrMap && typeof listOrMap === "object" && !Array.isArray(listOrMap) ? (listOrMap.quote_ts ?? listOrMap.ts ?? listOrMap.server_ts) : undefined);
      const basePrevDay = Boolean((opts && (opts.is_prev_day ?? opts.isPrevDay)) || (listOrMap && typeof listOrMap === "object" && !Array.isArray(listOrMap) && listOrMap.is_prev_day));

      const ingestOne = (codeHint, raw) => {
        if (!raw || typeof raw !== "object") return;
        const item = raw.secid ? raw : Object.assign({}, raw, { secid: String(codeHint || raw.code || "").trim() });
        const itemPrevDay = Boolean(raw.is_prev_day ?? raw.isPrevDay ?? raw.stale ?? raw._stale ?? basePrevDay);
        const q = upsert(item, {
          source: src,
          quoteTs: raw.quote_ts ?? raw.ts ?? raw.timestamp ?? raw.updated_at ?? baseTs,
          is_prev_day: itemPrevDay,
          force: Boolean(opts && opts.force),
        });
        if (!q) return;
        out.set(q.secid, q);
        if (codeHint && codeHint !== q.secid) out.set(String(codeHint).trim(), q);
      };

      if (!listOrMap || typeof listOrMap !== "object") return out;
      if (listOrMap instanceof Map) {
        listOrMap.forEach((v, k) => ingestOne(k, v));
        return out;
      }
      if (Array.isArray(listOrMap)) {
        listOrMap.forEach((item) => ingestOne(item && (item.secid || item.code), item));
        return out;
      }
      if (listOrMap.quotes && typeof listOrMap.quotes === "object") {
        if (Array.isArray(listOrMap.quotes)) listOrMap.quotes.forEach((item) => ingestOne(item && (item.secid || item.code), item));
        else Object.entries(listOrMap.quotes).forEach(([k, v]) => ingestOne(k, v));
        return out;
      }
      if (Array.isArray(listOrMap.items)) {
        listOrMap.items.forEach((item) => ingestOne(item && (item.secid || item.code), item));
        return out;
      }
      if (listOrMap.data && typeof listOrMap.data === "object") {
        if (Array.isArray(listOrMap.data)) listOrMap.data.forEach((item) => ingestOne(item && (item.secid || item.code), item));
        else if (listOrMap.data.price != null || listOrMap.data.last != null) ingestOne(listOrMap.data.secid || listOrMap.data.code, listOrMap.data);
        else Object.entries(listOrMap.data).forEach(([k, v]) => ingestOne(k, v));
        return out;
      }
      if (listOrMap.price != null || listOrMap.last != null || listOrMap.current != null || listOrMap.now != null) {
        ingestOne(listOrMap.secid || listOrMap.code, listOrMap);
        return out;
      }
      Object.entries(listOrMap).forEach(([k, v]) => {
        if (v && typeof v === "object") ingestOne(k, v);
      });
      return out;
    }

    function getAll() {
      const res = {};
      _store.forEach((v, k) => { res[k] = Object.assign({}, v); });
      return res;
    }

    function hydratePortfolio(todayData, holdingsData) {
      let hydratedPositions = 0;
      let totalMv = 0;
      let totalTodayPnl = 0;

      if (holdingsData && Array.isArray(holdingsData.positions) && holdingsData.positions.length) {
        const acc = holdingsData.account && typeof holdingsData.account === "object" ? holdingsData.account : null;
        if (acc && !(Number(acc._v15PeakEquity) > 0)) {
          const initEq = num(acc.total_equity, 0);
          const initDd = num(acc.drawdown_pct, 0);
          const explicitPeak = num(acc.peak_equity, 0);
          if (explicitPeak > 0) acc._v15PeakEquity = explicitPeak;
          else if (initEq > 0 && initDd <= 0 && initDd > -99) acc._v15PeakEquity = initEq / (1 + initDd / 100);
          else if (initEq > 0) acc._v15PeakEquity = initEq;
        }
        for (const p of holdingsData.positions) {
          if (!p || typeof p !== "object") continue;
          const sid = String(p.secid || p.code || "").trim();
          if (sid && Number(p.price) > 0) {
            const pTs = p.quote_ts ?? p.ts ?? p.updated_at ?? holdingsData.quote_ts ?? holdingsData.ts;
            const pPrev = Boolean(p.is_prev_day || p.stale || holdingsData.is_prev_day);
            upsert({
              secid: sid, price: p.price, prev_close: p.prev_close, change_pct: p.change_pct,
              volume: p.volume, volume_unit: p.volume_unit, amount: p.amount,
              turnover: p.turnover, vol_ratio: p.vol_ratio, amplitude: p.amplitude,
              is_rolling_24h: p.is_rolling_24h, is_prev_day: pPrev, quote_ts: pTs,
            }, { source: "t1_holdings", quoteTs: pTs, is_prev_day: pPrev });
          }
          const q = sid ? get(sid) : null;
          const px = (q && q.price > 0) ? q.price : Number(p.price || 0);
          const cost = Number(p.avg_cost || 0);
          const sh = Number(p.shares || 0);
          const stop = Number(p.stop_price || 0);
          if (q && px > 0) {
            p.price = px;
            hydratedPositions += 1;
            const _pFx = (Number(p.fx_rate) > 0 && Number.isFinite(Number(p.fx_rate))) ? Number(p.fx_rate) : (/^(?:crypto|100|105|106|107)\.|^1\.900/i.test(String(p.secid || "")) ? 7.25 : (/^(?:116|124)\.|^0\.200/i.test(String(p.secid || "")) ? 0.92 : 1.0));
            const _entFx = (Number(p.entry_fx_rate) > 0 && Number.isFinite(Number(p.entry_fx_rate))) ? Number(p.entry_fx_rate) : _pFx;
            if (cost > 0) {
              p.pnl = (px * _pFx - cost * _entFx) * sh;
              p.pnl_pct = ((px / cost) - 1) * 100;
            }
            if (stop > 0) {
              p.stop_buffer_pct = ((px - stop) / px) * 100;
              p.lamp = px <= stop ? "triggered" : (p.stop_buffer_pct <= 2.5 ? "warn" : "safe");
            }
            if (q.prev_close && q.prev_close > 0 && sh > 0) {
              p.today_pnl = (px - q.prev_close) * sh * _pFx;
            }
          }
          const _mvFx = (Number(p.fx_rate) > 0 && Number.isFinite(Number(p.fx_rate))) ? Number(p.fx_rate) : (/^(?:crypto|100|105|106|107)\.|^1\.900/i.test(String(p.secid || "")) ? 7.25 : (/^(?:116|124)\.|^0\.200/i.test(String(p.secid || "")) ? 0.92 : 1.0));
          if (Number.isFinite(px) && px > 0 && sh > 0) {
            const _posMv = px * sh * _mvFx;
            p.market_value = _posMv;
            totalMv += _posMv;
          }
          if (Number.isFinite(Number(p.today_pnl))) totalTodayPnl += Number(p.today_pnl);
        }
        const totalUnrealPnl = holdingsData.positions.reduce((s, p) => s + (p && Number.isFinite(Number(p.pnl)) ? Number(p.pnl) : 0), 0);
        if (acc && hydratedPositions > 0) {
          const cash = num(acc.cash, 0);
          const nextEq = cash + totalMv;
          acc.market_value = totalMv;
          acc.total_unreal_pnl = totalUnrealPnl;
          if (Number.isFinite(nextEq) && nextEq > 0) {
            acc.total_equity = nextEq;
            acc.today_pnl = totalTodayPnl;
            const prevEq = nextEq - totalTodayPnl;
            if (prevEq > 0) acc.today_pnl_pct = (totalTodayPnl / prevEq) * 100;
            const peak = Math.max(num(acc._v15PeakEquity, 0), nextEq);
            if (peak > 0) {
              acc._v15PeakEquity = peak;
              acc.drawdown_pct = nextEq >= peak ? 0 : ((nextEq / peak) - 1) * 100;
            }
          }
        }
      }

      if (todayData && typeof todayData === "object") {
        if (Array.isArray(todayData.holdings_preview)) {
          for (const h of todayData.holdings_preview) {
            if (!h || typeof h !== "object") continue;
            const sid = String(h.secid || h.code || "").trim();
            if (sid && Number(h.price) > 0) {
              const hTs = h.quote_ts ?? h.ts ?? h.updated_at ?? todayData.quote_ts ?? todayData.ts;
              const hPrev = Boolean(h.is_prev_day || h.stale || todayData.is_prev_day);
              upsert({
                secid: sid, price: h.price, prev_close: h.prev_close, change_pct: h.change_pct,
                volume: h.volume, volume_unit: h.volume_unit, amount: h.amount,
                is_rolling_24h: h.is_rolling_24h, is_prev_day: hPrev, quote_ts: hTs,
              }, { source: "t1_today", quoteTs: hTs, is_prev_day: hPrev });
            }
            const q = sid ? get(sid) : null;
            if (!q || !(q.price > 0)) continue;
            const px = q.price;
            const cost = Number(h.entry_price || h.avg_cost || 0);
            const stop = Number(h.stop_price || 0);
            h.price = px;
            if (cost > 0) {
              h.pnl_pct = ((px / cost) - 1) * 100;
              const _hFx = (Number(h.fx_rate) > 0 && Number.isFinite(Number(h.fx_rate))) ? Number(h.fx_rate) : (/^(?:crypto|100|105|106|107)\.|^1\.900/i.test(String(h.secid || "")) ? 7.25 : (/^(?:116|124)\.|^0\.200/i.test(String(h.secid || "")) ? 0.92 : 1.0));
              const _hEntFx = (Number(h.entry_fx_rate) > 0 && Number.isFinite(Number(h.entry_fx_rate))) ? Number(h.entry_fx_rate) : _hFx;
              if (Number(h.shares) > 0) h.pnl = (px * _hFx - cost * _hEntFx) * Number(h.shares);
            }
            if (stop > 0) {
              h.stop_buffer_pct = ((px - stop) / px) * 100;
              h.lamp = px <= stop ? "triggered" : (h.stop_buffer_pct <= 2.5 ? "warn" : "safe");
            }
          }
        }
        if (todayData.actions && typeof todayData.actions === "object") {
          const hydrateOrders = (arr) => {
            if (!Array.isArray(arr)) return;
            for (const o of arr) {
              if (!o || typeof o !== "object") continue;
              const sid = String(o.secid || o.code || "").trim();
              if (sid && Number(o.price) > 0) {
                const oTs = o.quote_ts ?? o.ts ?? o.updated_at ?? todayData.quote_ts ?? todayData.ts;
                const oPrev = Boolean(o.is_prev_day || o.stale || todayData.is_prev_day);
                upsert({ secid: sid, price: o.price, quote_ts: oTs, is_prev_day: oPrev }, { source: "t1_today", quoteTs: oTs, is_prev_day: oPrev });
              }
              const q = sid ? get(sid) : null;
              if (q && q.price > 0) o.price = q.price;
            }
          };
          hydrateOrders(todayData.actions.sell);
          hydrateOrders(todayData.actions.buy);
        }
      }

      return { hydratedPositions, totalMv, totalTodayPnl };
    }

    
    function _qsBeijingNow() {
      const now = new Date();
      return new Date(now.getTime() + now.getTimezoneOffset() * 60000 + 8 * 3600000);
    }
    function _qsBeijingHHMM() {
      const bj = _qsBeijingNow();
      return `${String(bj.getHours()).padStart(2, "0")}:${String(bj.getMinutes()).padStart(2, "0")}`;
    }
    function _qsTodayBeijingISO() {
      const bj = _qsBeijingNow();
      return `${bj.getFullYear()}-${String(bj.getMonth() + 1).padStart(2, "0")}-${String(bj.getDate()).padStart(2, "0")}`;
    }
    function _qsIsCnTradingMinute(hhmm) {
      const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || ""));
      if (!m) return false;
      const mins = Number(m[1]) * 60 + Number(m[2]);
      return (mins >= 9 * 60 + 30 && mins <= 11 * 60 + 30) || (mins >= 13 * 60 && mins <= 15 * 60);
    }
    function alignIntradayTail(intraObj, q, regionHint, nowDate) {
      if (window.HaoziIntradayEngine && typeof window.HaoziIntradayEngine.alignIntradayTail === "function") {
        return window.HaoziIntradayEngine.alignIntradayTail(intraObj, q, regionHint, nowDate);
      }
      return false;
    }
    function alignWlSparkTail(wlSparks, secid, q, hooks, nowDate) {
      if (window.HaoziIntradayEngine && typeof window.HaoziIntradayEngine.alignWlSparkTail === "function") {
        return window.HaoziIntradayEngine.alignWlSparkTail(wlSparks, secid, q, hooks, nowDate);
      }
      return false;
    }
    function syncAnalysisTailBar(analysisData, q, nowDate) {
      if (!analysisData || !q || typeof q !== "object") return false;
      const px = Number(q.price);
      if (!Number.isFinite(px) || !(px > 0)) return false;
      const secid = String(analysisData.meta?.secid || q.secid || "").trim();
      const _rawPct = q.change_pct;
      const hasPct = _rawPct !== null && _rawPct !== undefined && String(_rawPct).trim() !== "" && Number.isFinite(Number(_rawPct));
      const pct = hasPct ? Number(_rawPct) : NaN;
      if (analysisData.quote) {
        analysisData.quote.price = px;
        if (hasPct) analysisData.quote.change_pct = pct;
        const pc = Number(q.prev_close || analysisData.quote.prev_close || 0);
        if (Number.isFinite(pc) && pc > 0) {
          analysisData.quote.prev_close = pc;
          analysisData.quote.change = px - pc;
          if (!hasPct) analysisData.quote.change_pct = ((px / pc) - 1) * 100;
        }
        if (Number.isFinite(Number(q.open)) && Number(q.open) > 0) analysisData.quote.open = Number(q.open);
        if (Number.isFinite(Number(q.high)) && Number(q.high) > 0) analysisData.quote.high = Math.max(Number(analysisData.quote.high || 0), Number(q.high), px);
        else if (Number.isFinite(Number(analysisData.quote.high)) && px > Number(analysisData.quote.high)) analysisData.quote.high = px;
        if (Number.isFinite(Number(q.low)) && Number(q.low) > 0) analysisData.quote.low = Number(analysisData.quote.low) > 0 ? Math.min(Number(analysisData.quote.low), Number(q.low), px) : Math.min(Number(q.low), px);
        else if (Number.isFinite(Number(analysisData.quote.low)) && Number(analysisData.quote.low) > 0 && px < Number(analysisData.quote.low)) analysisData.quote.low = px;
        const _qVol = _parseOptNum(q.volume, false);
        const _qAmt = _parseOptNum(q.amount, false);
        const _qTurn = _parseOptNum(q.turnover, false);
        const _qVr = _parseOptNum(q.vol_ratio, false);
        const _qAmp = _parseOptNum(q.amplitude, false);
        if (_qVol !== null && _qVol >= 0) analysisData.quote.volume = _qVol;
        if (q.volume_unit) analysisData.quote.volume_unit = q.volume_unit;
        if (_qAmt !== null && _qAmt >= 0) analysisData.quote.amount = _qAmt;
        if (_qTurn !== null && _qTurn >= 0) analysisData.quote.turnover = _qTurn;
        if (_qVr !== null && _qVr >= 0) analysisData.quote.vol_ratio = _qVr;
        if (_qAmp !== null && _qAmp >= 0) analysisData.quote.amplitude = _qAmp;
        if (q.quote_ts > 0) analysisData.quote.quote_ts = q.quote_ts;
      }
      const bars = analysisData.bars;
      if (!Array.isArray(bars) || !bars.length) return false;
      const lastBar = bars[bars.length - 1];
      if (!lastBar || typeof lastBar !== "object") return false;
      const eng = window.HaoziIntradayEngine;
      const region = (eng && typeof eng.detectRegion === "function")
        ? eng.detectRegion(secid, analysisData.meta?.region)
        : (/^crypto\./i.test(secid) ? "CRYPTO" : (/^(?:100|105|106|107)\./.test(secid) ? "US" : (/^(?:116|124)\./.test(secid) ? "HK" : "CN")));
      const mktNow = (eng && typeof eng.getMarketNow === "function") ? eng.getMarketNow(region, nowDate) : null;
      const todayISO = (mktNow && mktNow.date) ? mktNow.date : _qsTodayBeijingISO();
      const isTodayBar = Boolean(analysisData.latest?.intraday) || String(lastBar.date || "").slice(0, 10) === todayISO;
      if (!isTodayBar) return false;
      lastBar.close = px;
      if (!Number.isFinite(Number(lastBar.high)) || px > Number(lastBar.high)) lastBar.high = px;
      if (!Number.isFinite(Number(lastBar.low)) || !(Number(lastBar.low) > 0) || px < Number(lastBar.low)) lastBar.low = px;
      if (Number.isFinite(Number(q.high)) && Number(q.high) > Number(lastBar.high)) lastBar.high = Number(q.high);
      if (Number.isFinite(Number(q.low)) && Number(q.low) > 0 && Number(q.low) < Number(lastBar.low)) lastBar.low = Number(q.low);
      const isRolling24h = Boolean(q.is_rolling_24h || region === "CRYPTO");
      if (!isRolling24h) {
        const _bVol = _parseOptNum(q.volume, false);
        if (_bVol !== null && _bVol >= 0) {
          const vFmt = window.HaoziVolumeFmt;
          const qUnit = vFmt ? vFmt.inferUnit(secid, q.volume_unit) : (q.volume_unit || "lot");
          const barUnit = vFmt ? vFmt.inferUnit(secid, lastBar.volume_unit || analysisData.meta?.volume_unit) : qUnit;
          let alignedVol = _bVol;
          if (qUnit === "share" && barUnit === "lot") alignedVol = alignedVol / 100;
          else if (qUnit === "lot" && barUnit === "share") alignedVol = alignedVol * 100;
          if (alignedVol > 0 || !(Number(lastBar.volume) > 0)) lastBar.volume = alignedVol;
        }
        const _bAmt = _parseOptNum(q.amount, false);
        if (_bAmt !== null && _bAmt > 0) {
          lastBar.amount = _bAmt;
        }
      }
      const barPrev = Number(q.prev_close || analysisData.quote?.prev_close || (bars.length >= 2 ? bars[bars.length - 2]?.close : lastBar.open) || 0);
      if (Number.isFinite(barPrev) && barPrev > 0) lastBar.change_pct = ((px / barPrev) - 1) * 100;
      else if (hasPct) lastBar.change_pct = pct;
      return true;
    }

    return Object.freeze({
      SOURCE_PRIO,
      get,
      getAll,
      upsert,
      upsertBatch,
      hydratePortfolio,
      alignIntradayTail,
      alignWlSparkTail,
      syncAnalysisTailBar,
    });
  })();
  window.HaoziQuoteStore = HaoziQuoteStore;

  function findQuote(qMap, code) {
    if (!code) return null;
    const raw = String(code).trim();
    const canon = normalizeCoreIndexSecid(raw);
    const fromStore = HaoziQuoteStore.get(canon) || HaoziQuoteStore.get(raw);
    if (fromStore) return fromStore;
    if (!qMap || !qMap.size) return null;
    return qMap.get(raw) || qMap.get(canon) || qMap.get(normCodeKey(raw)) || qMap.get(normCodeKey(canon)) || null;
  }

  function applyLampClass(el, lamp) {
    if (!el || !el.classList) return;
    const lmp = safeLamp(lamp);
    el.classList.toggle("is-safe", lmp === "safe");
    el.classList.toggle("is-warn", lmp === "warn");
    el.classList.toggle("is-triggered", lmp === "triggered");
  }

  // Zero-flicker local DOM patch: updates ONLY textContent, dataset & semantic classes (0 innerHTML rebuild)
  // [DO_NOT_DELETE] 零闪烁 DOM 局部补丁与跨模块实时同步入口：只改 textContent/dataset/class，禁止重建 innerHTML 造成页面抖动
  // [CONTRACT] 同步链路：HaoziQuoteStore.upsertBatch -> hydratePortfolio 重算持仓盈亏 -> window.__v15ApplyRealtimeQuote 同步内核与迷你分时 -> 顶栏三指数就地补丁
  function patchRealtimeQuotes(payload, source, opts) {
    const src = String(source || "t0_poll").toLowerCase();
    const qMap = HaoziQuoteStore.upsertBatch(payload, src, opts);
    if (!qMap.size) return 0;

    // 1. Client-side live recalculation for V15 holdings & today preview via SSOT
    HaoziQuoteStore.hydratePortfolio(_todayData, _holdingsData);
    const holdCalcMap = new Map();
    let hasHoldingsCalc = false;

    if (_holdingsData && Array.isArray(_holdingsData.positions) && _holdingsData.positions.length) {
      hasHoldingsCalc = true;
      for (const p of _holdingsData.positions) {
        if (!p || typeof p !== "object") continue;
        const sid = String(p.secid || p.code || "").trim();
        const rec = {
          price: Number(p.price),
          market_value: Number(p.market_value != null ? p.market_value : (Number(p.shares || 0) * Number(p.price || 0))),
          pnl: Number(p.pnl),
          pnl_pct: Number(p.pnl_pct),
          stop_buffer_pct: (p.stop_buffer_pct != null && String(p.stop_buffer_pct).trim() !== "") ? Number(p.stop_buffer_pct) : NaN,
          lamp: safeLamp(p.lamp),
          currency: p.currency || "",
        };
        if (sid) holdCalcMap.set(sid, rec);
        const bare = normCodeKey(sid);
        if (bare && !holdCalcMap.has(bare)) holdCalcMap.set(bare, rec);
      }
    }

    if (_todayData && Array.isArray(_todayData.holdings_preview)) {
      for (const h of _todayData.holdings_preview) {
        if (!h || typeof h !== "object") continue;
        const sid = String(h.secid || h.code || "").trim();
        if (!sid || holdCalcMap.has(sid)) continue;
        const rec = {
          price: Number(h.price),
          pnl: Number(h.pnl),
          pnl_pct: Number(h.pnl_pct),
          stop_buffer_pct: (h.stop_buffer_pct != null && String(h.stop_buffer_pct).trim() !== "") ? Number(h.stop_buffer_pct) : NaN,
          lamp: safeLamp(h.lamp),
          currency: h.currency || "",
        };
        holdCalcMap.set(sid, rec);
        const bare = normCodeKey(sid);
        if (bare && !holdCalcMap.has(bare)) holdCalcMap.set(bare, rec);
      }
    }

    // 2. Sync into app.js in-memory state (watchlist, analysis, intraday, sparkline, kline, state.overview)
    let hasCoreIndexQuote = false;
    const seenSynced = new Set();
    for (const rawQ of qMap.values()) {
      const q = HaoziQuoteStore.get(rawQ.secid) || rawQ;
      if (!q || seenSynced.has(q.secid)) continue;
      seenSynced.add(q.secid);
      const canonSid = normalizeCoreIndexSecid(q.secid);
      if (V15_CORE_INDEX_CODES.includes(q.secid) || V15_CORE_INDEX_CODES.includes(canonSid)) hasCoreIndexQuote = true;
      if (typeof window.__v15ApplyRealtimeQuote === "function") {
        try { window.__v15ApplyRealtimeQuote(q.secid, q); } catch (_) {}
      }
    }

    // 2b. Zero-flicker in-place textContent patch for top #v60PulseBar 3-slot indices
    let patched = 0;
    if (hasCoreIndexQuote) {
      if (typeof window.__v60PatchSlotsRealtime === "function") {
        try {
          window.__v60PatchSlotsRealtime();
          patched += 1;
        } catch (_) {}
      } else if (typeof document !== "undefined" && document.getElementById) {
        [0, 1, 2].forEach((idx) => {
          const pxEl = document.getElementById(`v60S${idx}Px`);
          const pctEl = document.getElementById(`v60S${idx}Pct`);
          const sid = pxEl && pxEl.dataset && pxEl.dataset.quoteSecid;
          if (!sid) return;
          const q = findQuote(qMap, normalizeCoreIndexSecid(sid)) || findQuote(qMap, sid);
          if (!q) return;
          if (Number.isFinite(Number(q.price))) {
            const _qp = Number(q.price), _qa = Math.abs(_qp);
            const _qd = _qa > 0 && _qa < 0.0001 ? 8 : (_qa > 0 && _qa < 0.01 ? Math.min(8, Math.max(6, Math.ceil(-Math.log10(_qa)) + 3)) : (_qa > 0 && _qa < 1 ? 4 : 2));
            if (setTextIfChanged(pxEl, _qp.toFixed(_qd))) patched += 1;
          }
          if (pctEl && q.change_pct !== null && q.change_pct !== undefined && Number.isFinite(Number(q.change_pct))) {
            const cp = Number(q.change_pct);
            const pTxt = `${cp > 0 ? "+" : ""}${cp.toFixed(2)}%`;
            if (setTextIfChanged(pctEl, pTxt)) patched += 1;
            pctEl.style.color = cp === 0 ? "var(--muted)" : (cp > 0 ? "var(--up)" : "var(--down)");
          }
        });
      }
    }

    // 3. Patch all [data-quote-code][data-quote-field] nodes in place from SSOT snapshot (0 innerHTML rebuild)
    if (typeof document !== "undefined" && document.querySelectorAll) {
      const nodes = document.querySelectorAll("[data-quote-code][data-quote-field]");
      nodes.forEach((el) => {
        const code = el.dataset && el.dataset.quoteCode;
        const field = el.dataset && el.dataset.quoteField;
        if (!code || !field) return;
        const q = findQuote(qMap, code);
        if (!q) return;
        const hc = holdCalcMap.get(code) || holdCalcMap.get(normCodeKey(code)) || null;
        const scope = (el.dataset && el.dataset.quoteScope) || "";

        if (field === "price") {
          const dec = el.dataset && el.dataset.quoteDecimals ? Number(el.dataset.quoteDecimals) : undefined;
          const prefix = (el.dataset && el.dataset.quotePrefix) || "";
          const txt = prefix + fmtPx(q.price, dec);
          if (setTextIfChanged(el, txt)) patched += 1;
          if (el.id === "securityPrice" && q.change_pct !== null) {
            applyUdSemanticClass(el, q.change_pct);
          }
        } else if (field === "pct") {
          if (scope === "holding" && hc && Number.isFinite(hc.pnl_pct)) {
            if (setTextIfChanged(el, fmtPct(hc.pnl_pct))) patched += 1;
            applyUdSemanticClass(el, hc.pnl_pct);
          } else if (q.change_pct !== null) {
            if (el.id === "securityChange") {
              const dec = el.dataset && el.dataset.quoteDecimals ? Number(el.dataset.quoteDecimals) : 2;
              const arr = q.change_pct > 0 ? "▲" : (q.change_pct < 0 ? "▼" : "●");
              let chgAmt = "";
              if (q.prev_close && q.prev_close > 0) {
                const diff = q.price - q.prev_close;
                chgAmt = ` (${diff > 0 ? "+" : ""}${diff.toFixed(dec)})`;
              }
              if (setTextIfChanged(el, `${arr} ${fmtPct(q.change_pct)}${chgAmt}`)) patched += 1;
            } else {
              if (setTextIfChanged(el, fmtPct(q.change_pct))) patched += 1;
            }
            applyUdSemanticClass(el, q.change_pct);
          }
        } else if (field === "mkt_val" && hc && Number.isFinite(hc.market_value)) {
          if (setTextIfChanged(el, fmtMoney(hc.market_value, "¥"))) patched += 1;
        } else if (field === "pnl" && hc && Number.isFinite(hc.pnl)) {
          if (setTextIfChanged(el, fmtMoney(hc.pnl, "¥"))) patched += 1;
          applyUdSemanticClass(el, hc.pnl);
        } else if (field === "stop_buf" && hc && Number.isFinite(hc.stop_buffer_pct)) {
          const prefix = (el.dataset && el.dataset.quotePrefix) || "";
          const suffix = (el.dataset && el.dataset.quoteSuffix) || "%";
          if (setTextIfChanged(el, `${prefix}${hc.stop_buffer_pct.toFixed(1)}${suffix}`)) patched += 1;
          const pCard = el.closest && el.closest(".v15-pos-card");
          const bfEl = pCard && pCard.querySelector(".v207-buf-fill");
          if (bfEl) {
            const br = Math.max(4, Math.min(100, Math.round((Math.max(0, hc.stop_buffer_pct) / 12) * 100)));
            bfEl.style.width = `${br}%`;
          }
        } else if (field === "open" || field === "high" || field === "low") {
          const val = Number(q[field]);
          if (Number.isFinite(val) && val > 0) {
            const dec = el.dataset && el.dataset.quoteDecimals ? Number(el.dataset.quoteDecimals) : undefined;
            if (setTextIfChanged(el, fmtPx(val, dec))) patched += 1;
          }
        } else if (field === "time") {
          const tsTxt = q.quote_ts > 0 ? _fmtFreshTime(q.quote_ts) : (q.timestamp ? String(q.timestamp) : "");
          if (tsTxt && setTextIfChanged(el, tsTxt)) patched += 1;
        } else if (field === "volume") {
          if (q.volume !== null && q.volume !== undefined && Number.isFinite(Number(q.volume)) && Number(q.volume) >= 0) {
            const txt = window.HaoziVolumeFmt
              ? window.HaoziVolumeFmt.formatVolume(q.volume, { secid: q.secid, volumeUnit: q.volume_unit })
              : String(Math.round(Number(q.volume)));
            if (setTextIfChanged(el, txt)) patched += 1;
          }
        } else if (field === "amount") {
          if (q.amount !== null && q.amount !== undefined && Number.isFinite(Number(q.amount)) && Number(q.amount) > 0) {
            const txt = window.HaoziVolumeFmt
              ? window.HaoziVolumeFmt.formatAmount(q.amount, { secid: q.secid })
              : fmtMoney(q.amount);
            if (setTextIfChanged(el, txt)) patched += 1;
          }
        } else if (field === "turnover") {
          if (q.turnover !== null && q.turnover !== undefined && Number.isFinite(Number(q.turnover))) {
            if (setTextIfChanged(el, `${Number(q.turnover).toFixed(2)}%`)) patched += 1;
          }
        } else if (field === "vol_ratio") {
          if (q.vol_ratio !== null && q.vol_ratio !== undefined && Number.isFinite(Number(q.vol_ratio)) && Number(q.vol_ratio) > 0) {
            if (setTextIfChanged(el, Number(q.vol_ratio).toFixed(2))) patched += 1;
          }
        } else if (field === "amplitude") {
          let ampVal = q.amplitude !== null && q.amplitude !== undefined ? Number(q.amplitude) : NaN;
          if (!Number.isFinite(ampVal) && Number(q.high) > 0 && Number(q.low) > 0 && Number(q.prev_close) > 0 && Number(q.high) >= Number(q.low)) {
            ampVal = ((Number(q.high) - Number(q.low)) / Number(q.prev_close)) * 100;
          }
          if (Number.isFinite(ampVal) && ampVal >= 0) {
            if (setTextIfChanged(el, `${ampVal.toFixed(2)}%`)) patched += 1;
          }
        }
      });

      // 3b. Sync status lamps (.v15-dot on Today, .v15-pos-card & .v15-lamp-tag on Holdings)
      document.querySelectorAll(".v15-hold-mini[data-v15-jump]").forEach((row) => {
        const code = row.dataset && row.dataset.v15Jump;
        const hc = code && (holdCalcMap.get(code) || holdCalcMap.get(normCodeKey(code)));
        if (!hc) return;
        const dot = row.querySelector(".v15-dot");
        if (dot) {
          applyLampClass(dot, hc.lamp);
          patched += 1;
        }
      });
      document.querySelectorAll(".v15-pos-card[data-pos-code], .v15-pos-card").forEach((card) => {
        const code = (card.dataset && card.dataset.posCode)
          || (card.querySelector("[data-quote-code]") && card.querySelector("[data-quote-code]").dataset.quoteCode)
          || "";
        const hc = code && (holdCalcMap.get(code) || holdCalcMap.get(normCodeKey(code)));
        if (!hc) return;
        const lmp = safeLamp(hc.lamp);
        applyLampClass(card, lmp);
        const tag = card.querySelector(".v15-lamp-tag");
        if (tag) {
          applyLampClass(tag, lmp);
          const lbl = lmp === "triggered" ? "已破止损" : (lmp === "warn" ? "接近止损" : "安全");
          if (setTextIfChanged(tag, lbl)) patched += 1;
        }
      });

      // 3c. Sync quick-trade button dataset.price ([data-v15-trade] & [data-v15-sell])
      document.querySelectorAll("[data-v15-trade][data-secid]").forEach((btn) => {
        const sid = btn.dataset && btn.dataset.secid;
        const q = sid ? findQuote(qMap, sid) : null;
        if (q && q.price > 0) {
          const nextStr = String(q.price);
          if (btn.dataset.price !== nextStr) {
            btn.dataset.price = nextStr;
            patched += 1;
          }
        }
      });
      document.querySelectorAll("[data-v15-sell]").forEach((btn) => {
        const sid = btn.dataset && btn.dataset.v15Sell;
        const q = sid ? findQuote(qMap, sid) : null;
        if (q && q.price > 0) {
          const nextStr = String(q.price);
          if (btn.dataset.price !== nextStr) {
            btn.dataset.price = nextStr;
            patched += 1;
          }
        }
      });
      document.querySelectorAll("[data-v23-add]").forEach((btn) => {
        const sid = btn.dataset && btn.dataset.v23Add;
        const q = sid ? findQuote(qMap, sid) : null;
        if (q && q.price > 0) {
          const nextStr = String(q.price);
          if (btn.dataset.price !== nextStr) {
            btn.dataset.price = nextStr;
            patched += 1;
          }
        }
      });

      // 3d. Patch holdings summary KPIs + drawdown_pct & .v15-brake-fill progress bar
      if (hasHoldingsCalc && _holdingsData && _holdingsData.account) {
        const acc = _holdingsData.account;
        const eqEl = document.querySelector('[data-v15-kpi="total_equity"]');
        if (eqEl && Number.isFinite(Number(acc.total_equity))) {
          if (setTextIfChanged(eqEl, fmtMoney(acc.total_equity))) patched += 1;
        }
        const mvEl = document.querySelector('[data-v15-kpi="market_value"]');
        if (mvEl && Number.isFinite(Number(acc.market_value))) {
          if (setTextIfChanged(mvEl, fmtMoney(acc.market_value))) patched += 1;
        }
        const tupEl = document.querySelector('[data-v15-kpi="total_unreal_pnl"]');
        if (tupEl && Number.isFinite(Number(acc.total_unreal_pnl))) {
          if (setTextIfChanged(tupEl, fmtMoney(acc.total_unreal_pnl))) patched += 1;
          applyUdSemanticClass(tupEl, acc.total_unreal_pnl);
        }
        const tpEl = document.querySelector('[data-v15-kpi="today_pnl"]');
        if (tpEl && Number.isFinite(Number(acc.today_pnl))) {
          if (setTextIfChanged(tpEl, `${fmtMoney(acc.today_pnl)} (${fmtPct(acc.today_pnl_pct)})`)) patched += 1;
          applyUdSemanticClass(tpEl, acc.today_pnl);
        }
        const ddEl = document.querySelector('[data-v15-kpi="drawdown_pct"]');
        if (ddEl && Number.isFinite(Number(acc.drawdown_pct))) {
          if (setTextIfChanged(ddEl, `${num(acc.drawdown_pct, 0).toFixed(1)}%`)) patched += 1;
        }
        const brakeEl = document.querySelector(".v15-brake-fill");
        if (brakeEl && Number.isFinite(Number(acc.drawdown_pct))) {
          const ddAbs = Math.min(Math.abs(num(acc.drawdown_pct, 0)), Math.abs(num(acc.brake_limit_pct, 12)));
          const ddRatio = Math.min(100, Math.round((ddAbs / Math.max(Math.abs(num(acc.brake_limit_pct, 12)), 1)) * 100));
          const nextW = `${ddRatio}%`;
          if (brakeEl.style.width !== nextW) {
            brakeEl.style.width = nextW;
            patched += 1;
          }
          if (brakeEl.classList) {
            brakeEl.classList.toggle("is-danger", ddRatio >= 85);
            brakeEl.classList.toggle("is-warn", ddRatio >= 60 && ddRatio < 85);
          }
        }
      }
    }
    return patched;
  }

  const _hzFresh = {
    status: "live",
    lastOkAt: 0,
    failStreak: 0,
    lastErr: "",
    source: "",
    cryptoSource: "",
    cryptoMode: (() => {
      try {
        const m = String(localStorage.getItem("hz_crypto_source_mode") || "auto").trim().toLowerCase();
        return ["auto", "cn_first", "global_first"].includes(m) ? m : "auto";
      } catch (_) { return "auto"; }
    })(),
    stockSource: (window.__hzAppBridge && window.__hzAppBridge.state && window.__hzAppBridge.state.settings && window.__hzAppBridge.state.settings.data_source) || "auto",
    totalCodes: 0,
    freshCount: 0,
    staleSecids: [],
    failedSecids: [],
    syncing: false,
  };
  const _V1950_SRC_LABELS = {
    tencent: "腾讯行情",
    sina: "新浪行情",
    eastmoney: "东方财富",
    sina_crypto: "新浪国内直连",
    htx: "HTX 亚太直连",
    okx_aws: "OKX 亚太镜像",
    binance: "Binance 全球",
    okx: "OKX 全球",
    gate: "Gate.io",
    cryptocompare: "CryptoCompare",
    t0_poll: "实时通道",
    sse: "盘中实时更新",
    provider: "综合行情源",
    cache: "上次保存",
    auto: "智能自动",
  };
  function _v1950SrcName(k) {
    const s = String(k || "").trim().toLowerCase();
    return _V1950_SRC_LABELS[s] || (s ? s : "智能选源");
  }
  function _fmtFreshTime(ts) {
    if (!ts) return "尚未同步";
    const d = new Date(ts);
    const pad = (n) => String(n).padStart(2, "0");
    return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  }
  function _fmtFreshAge(ts) {
    if (!ts) return "未同步";
    const sec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
    if (sec < 5) return "刚刚";
    if (sec < 60) return `${sec}秒前`;
    const min = Math.floor(sec / 60);
    return min < 60 ? `${min}分钟前` : `${Math.floor(min / 60)}小时前`;
  }
  function renderFreshnessPill() {
    if (typeof document === "undefined") return;
    const pill = document.getElementById("v1856FreshnessPill");
    const txt = document.getElementById("v1856FreshnessText");
    if (!pill || !txt) return;
    const offline = (typeof navigator !== "undefined" && navigator.onLine === false);
    const now = Date.now();
    const codes = collectActiveQuoteCodes();
    const activeSession = isTradingSessionOpen() || codes.some((c) => /^crypto\./i.test(String(c || "")));
    const ageSec = _hzFresh.lastOkAt > 0 ? Math.floor((now - _hzFresh.lastOkAt) / 1000) : 0;
    let st = "live";
    if (offline || _hzFresh.failStreak >= 2 || (activeSession && _hzFresh.lastOkAt > 0 && ageSec >= 180)) {
      st = "stale";
    } else if (_hzFresh.failStreak === 1 || (activeSession && _hzFresh.lastOkAt > 0 && ageSec >= 60)) {
      st = "delayed";
    }
    _hzFresh.status = st;
    pill.classList.remove("is-live", "is-delayed", "is-stale");
    pill.classList.add(st === "stale" ? "is-stale" : (st === "delayed" ? "is-delayed" : "is-live"));
    const label = _hzFresh.syncing
      ? "同步中"
      : (st === "stale" ? "待更新" : (st === "delayed" ? "延迟" : (activeSession ? "实时" : "最新")));
    if (window.HaoziDomPatcher) window.HaoziDomPatcher.patchText(txt, label); else setTextIfChanged(txt, label);
    const timeStr = _fmtFreshTime(_hzFresh.lastOkAt);
    const tip = st === "stale"
      ? `行情刷新失败（最后成功 ${timeStr}${_hzFresh.lastErr ? " · " + _hzFresh.lastErr : ""}）· 点击重新获取或查看连接状态`
      : (st === "delayed"
        ? `行情存在短暂延迟（最后成功 ${timeStr}）· 点击重新获取或查看连接状态`
        : `行情同步正常（${activeSession ? "实时" : "休市最新"} · 更新于 ${timeStr}）· 点击重新获取或查看连接状态`);
    if (pill.title !== tip) pill.title = tip;
    if (document.getElementById("v1950FreshPopover")) _v1950RenderFreshPopoverBody();
  }
  function markFreshnessOk(source) {
    _hzFresh.lastOkAt = Date.now();
    _hzFresh.failStreak = 0;
    _hzFresh.lastErr = "";
    if (source) _hzFresh.source = String(source);
    renderFreshnessPill();
  }
  function markFreshnessFail(reason) {
    _hzFresh.failStreak += 1;
    _hzFresh.lastErr = String(reason || "网络超时");
    renderFreshnessPill();
  }
  function _v1950CloseFreshPopover() {
    const pop = document.getElementById("v1950FreshPopover");
    if (pop) pop.remove();
    const pill = document.getElementById("v1856FreshnessPill");
    if (pill) pill.setAttribute("aria-expanded", "false");
  }
  function _v1950RenderFreshPopoverBody() {
    const pop = document.getElementById("v1950FreshPopover");
    if (!pop) return;
    const st = _hzFresh.status;
    const badgeTxt = st === "stale" ? "待更新 · 上次数据" : (st === "delayed" ? "短暂延迟" : "同步正常");
    const badgeCls = st === "stale" ? "is-stale" : (st === "delayed" ? "is-delayed" : "is-live");
    const wlTotal = (typeof window.__v15GetWatchlistSecids === "function" ? (window.__v15GetWatchlistSecids() || []).length : _hzFresh.totalCodes) || 0;
    const badList = Array.from(new Set([...(_hzFresh.staleSecids || []), ...(_hzFresh.failedSecids || [])]));
    const syncedRatio = _hzFresh.totalCodes > 0
      ? `${Math.min(_hzFresh.freshCount, _hzFresh.totalCodes)}/${_hzFresh.totalCodes}`
      : (wlTotal > 0 ? `${wlTotal}/${wlTotal}` : "--");
    const badHtml = badList.length
      ? `<div class="v1950-fp-warn">待刷新标的 (${badList.length})：${esc(badList.slice(0, 3).join("、"))}${badList.length > 3 ? " 等" : ""}</div>`
      : "";
    const errHtml = _hzFresh.lastErr
      ? `<div class="v1950-fp-warn">最近异常：${esc(_hzFresh.lastErr)}</div>`
      : "";
    const cMode = _hzFresh.cryptoMode || "auto";
    const sSrc = _hzFresh.stockSource || "auto";
    const body = pop.querySelector(".v1950-fp-body");
    if (!body) return;
    body.innerHTML = `
      <div class="v1950-fp-head">
        <span class="v1950-fp-status ${badgeCls}"><i aria-hidden="true"></i>${badgeTxt}</span>
        <span class="v1950-fp-time">${_fmtFreshTime(_hzFresh.lastOkAt)} · ${_fmtFreshAge(_hzFresh.lastOkAt)}</span>
      </div>
      <div class="v1950-fp-grid">
        <div class="v1950-fp-kv"><span>同步覆盖</span><b>${esc(syncedRatio)}</b></div>
        <div class="v1950-fp-kv"><span>股票行情源</span><b>${esc(_v1950SrcName(_hzFresh.source))}</b></div>
        <div class="v1950-fp-kv"><span>加密行情源</span><b>${esc(_v1950SrcName(_hzFresh.cryptoSource || (cMode === "global_first" ? "binance" : "sina_crypto")))}</b></div>
      </div>
      ${badHtml}
      ${errHtml}
      <div class="v1950-fp-sec">
        <div class="v1950-fp-label">加密货币数据源策略（免外网直连）</div>
        <div class="v1950-fp-seg" role="group" aria-label="加密货币源策略">
          <button type="button" class="v1950-fp-chip ${cMode === "auto" ? "active" : ""}" data-fp-cmode="auto">智能自动</button>
          <button type="button" class="v1950-fp-chip ${cMode === "cn_first" ? "active" : ""}" data-fp-cmode="cn_first">国内直连优先</button>
          <button type="button" class="v1950-fp-chip ${cMode === "global_first" ? "active" : ""}" data-fp-cmode="global_first">全球直连优先</button>
        </div>
      </div>
      <div class="v1950-fp-sec">
        <div class="v1950-fp-label">股票行情主源快速切换</div>
        <div class="v1950-fp-seg" role="group" aria-label="股票行情源">
          <button type="button" class="v1950-fp-chip ${sSrc === "auto" ? "active" : ""}" data-fp-ssrc="auto">自动</button>
          <button type="button" class="v1950-fp-chip ${sSrc === "tencent" ? "active" : ""}" data-fp-ssrc="tencent">腾讯</button>
          <button type="button" class="v1950-fp-chip ${sSrc === "sina" ? "active" : ""}" data-fp-ssrc="sina">新浪</button>
          <button type="button" class="v1950-fp-chip ${sSrc === "eastmoney" ? "active" : ""}" data-fp-ssrc="eastmoney">东财</button>
        </div>
      </div>
      <div class="v1950-fp-actions">
        <button type="button" class="primary-btn v1950-fp-btn" data-fp-act="force_all" ${_hzFresh.syncing ? "disabled" : ""}>${_hzFresh.syncing ? "正在全量同步..." : "全量强制刷新"}</button>
        <button type="button" class="secondary-btn v1950-fp-btn" data-fp-act="reset_cb">重置行情连接</button>
      </div>`;
  }
  function _v1950ToggleFreshPopover(anchorEl) {
    const existing = document.getElementById("v1950FreshPopover");
    if (existing) { _v1950CloseFreshPopover(); return; }
    if (!anchorEl || typeof document === "undefined") return;
    const pop = document.createElement("div");
    pop.id = "v1950FreshPopover";
    pop.className = "v1950-fresh-popover";
    pop.setAttribute("role", "dialog");
    pop.setAttribute("aria-label", "行情同步与数据源控制台");
    pop.__hzClose = _v1950CloseFreshPopover;
    pop.innerHTML = `<div class="v1950-fp-body"></div>`;
    document.body.appendChild(pop);
    anchorEl.setAttribute("aria-expanded", "true");
    _v1950RenderFreshPopoverBody();
    const rect = anchorEl.getBoundingClientRect();
    const popW = Math.min(320, Math.max(268, window.innerWidth - 20));
    pop.style.width = `${popW}px`;
    let left = Math.min(window.innerWidth - popW - 10, Math.max(10, rect.right - popW));
    let top = rect.bottom + 8;
    const popH = pop.offsetHeight || 260;
    if (top + popH > window.innerHeight - 10) top = Math.max(10, rect.top - popH - 8);
    pop.style.left = `${Math.round(left)}px`;
    pop.style.top = `${Math.round(top)}px`;

    pop.addEventListener("click", async (ev) => {
      const cBtn = ev.target.closest("[data-fp-cmode]");
      if (cBtn) {
        const mode = cBtn.dataset.fpCmode || "auto";
        _hzFresh.cryptoMode = mode;
        try { localStorage.setItem("hz_crypto_source_mode", mode); } catch (_) {}
        _v1950RenderFreshPopoverBody();
        await pollRealtimeQuotes(true, { resetBreakers: true, cryptoSourceMode: mode });
        showMsg("加密行情源已切换", mode === "cn_first" ? "已切换为国内直连优先（新浪财经 / HTX / OKX亚太）" : (mode === "global_first" ? "已切换为全球直连优先（Binance / OKX / Gate）" : "已切换为自动测速选源"), "info");
        return;
      }
      const sBtn = ev.target.closest("[data-fp-ssrc]");
      if (sBtn) {
        const prevSrc = _hzFresh.stockSource;
        const src = sBtn.dataset.fpSsrc || "auto";
        _hzFresh.stockSource = src;
        _v1950RenderFreshPopoverBody();
        try {
          const _res = await v15PostJsonWithCsrf("/api/settings", { settings: { data_source: src } }, 6000);
          if (_res && _res.ok === false) throw new Error(_res.error || "保存失败");
          if (window.__hzAppBridge && window.__hzAppBridge.state && window.__hzAppBridge.state.settings) {
            window.__hzAppBridge.state.settings.data_source = src;
          }
        } catch (err) {
          _hzFresh.stockSource = prevSrc;
          _v1950RenderFreshPopoverBody();
          showMsg("切换行情源失败", (err && err.message) || "请稍后重试", "error");
          return;
        }
        await pollRealtimeQuotes(true, { resetBreakers: true });
        showMsg("股票行情源已切换", `当前首选：${_v1950SrcName(src)}`, "info");
        return;
      }
      const actBtn = ev.target.closest("[data-fp-act]");
      if (!actBtn) return;
      const act = actBtn.dataset.fpAct;
      if (act === "force_all") {
        _hzFresh.syncing = true;
        _v1950RenderFreshPopoverBody();
        try {
          _sseDegradedUntil = 0;
          _sseAbnormalEndCount = 0;
          await pollRealtimeQuotes(true, { resetBreakers: true });
          if (typeof window.__v1950ForceFullSync === "function") {
            await window.__v1950ForceFullSync({ includeAnalysis: true });
          }
          showMsg("全量强制同步完成", `已同步 ${_hzFresh.freshCount}/${_hzFresh.totalCodes || _hzFresh.freshCount} 只标的与自选迷你图`, "success");
        } finally {
          _hzFresh.syncing = false;
          renderFreshnessPill();
        }
      } else if (act === "reset_cb") {
        _rtPollBusy = false;
        _sseDegradedUntil = 0;
        _sseAbnormalEndCount = 0;
        _hzFresh.failStreak = 0;
        _hzFresh.lastErr = "";
        syncSseConnection();
        await pollRealtimeQuotes(true, { resetBreakers: true });
        showMsg("已重置行情连接", "已恢复全部行情源并重新同步最新报价", "info");
      }
    });
  }
  if (typeof window !== "undefined") {
    window.addEventListener("online", () => { renderFreshnessPill(); pollRealtimeQuotes(true, { resetBreakers: true }); });
    window.addEventListener("offline", () => { markFreshnessFail("网络已断开"); });
    document.addEventListener("click", (ev) => {
      const pop = document.getElementById("v1950FreshPopover");
      if (!pop) return;
      const pill = document.getElementById("v1856FreshnessPill");
      if (pop.contains(ev.target) || (pill && pill.contains(ev.target))) return;
      _v1950CloseFreshPopover();
    });
    document.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape") {
        if (window.HaoziModalManager && typeof window.HaoziModalManager.closeTop === "function") return;
        _v1950CloseFreshPopover();
      }
    });
    const _bindFreshClick = () => {
      const p = document.getElementById("v1856FreshnessPill");
      if (p && !p.dataset.hzBound) {
        p.dataset.hzBound = "1";
        p.setAttribute("aria-haspopup", "dialog");
        p.setAttribute("aria-expanded", "false");
        p.addEventListener("click", (ev) => {
          ev.stopPropagation();
          _v1950ToggleFreshPopover(p);
        });
      }
    };
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", _bindFreshClick);
    else _bindFreshClick();
    if (window.__v970Scheduler && typeof window.__v970Scheduler.register === "function") {
      window.__v970Scheduler.register("hz_freshness_watch", () => renderFreshnessPill(), 15000);
      window.__v970Scheduler.register("v1950_wl_spark_reconcile", () => {
        if (typeof document !== "undefined" && document.hidden) return;
        if (!isTradingSessionOpen()) return;
        if (typeof window.__v1950ForceFullSync === "function") {
          try { window.__v1950ForceFullSync({ includeAnalysis: false }); } catch (_) {}
        }
      }, 60000);
    }
  }
  let _rtPollBusy = false;
  let _rtPollStartedAt = 0;
  let _rtPollSeq = 0;
  async function pollRealtimeQuotes(force, opts) {
    const o = opts && typeof opts === "object" ? opts : {};
    if (_rtPollBusy && _rtPollStartedAt > 0 && (Date.now() - _rtPollStartedAt) > 15000) {
      _rtPollBusy = false;
    }
    if (_rtPollBusy && !force) return false;
    if (!force && typeof document !== "undefined" && document.hidden) return false;
    const allCodes = collectActiveQuoteCodes();
    if (!allCodes.length) return false;
    const mktState = getActiveMarketState(allCodes);
    let targetCodes = force ? allCodes : mktState.openCodes;
    if (!force && _sseSource && _sseSource.readyState === 1 && _sseSecid && _sseLastMsgAt > 0 && (Date.now() - _sseLastMsgAt) < 15000) {
      targetCodes = targetCodes.filter((c) => c !== _sseSecid);
      if (!targetCodes.length) { renderFreshnessPill(); return false; }
    }
    if (!force && !targetCodes.length) { renderFreshnessPill(); return false; }
    _rtPollBusy = true;
    _rtPollStartedAt = Date.now();
    const mySeq = ++_rtPollSeq;
    try {
      const cMode = o.cryptoSourceMode || _hzFresh.cryptoMode || "auto";
      const qsExtra = `${force ? "&refresh=1" : ""}${o.resetBreakers ? "&reset_breakers=1" : ""}${cMode && cMode !== "auto" ? `&crypto_source_mode=${encodeURIComponent(cMode)}` : ""}`;
      const url = `/api/quotes/realtime?codes=${encodeURIComponent(targetCodes.join(","))}${qsExtra}`;
      const data = await v15FetchJson(url, { cache: "no-store" }, force ? 10500 : 8500);
      if (mySeq !== _rtPollSeq) return false;
      const qObj = (data && (data.quotes || data.data)) || data;
      const gotAny = qObj && typeof qObj === "object" && Object.keys(qObj).length > 0;
      const freshCount = (data && typeof data.fresh_count === "number")
        ? data.fresh_count
        : (gotAny ? Object.values(qObj).filter((v) => v && typeof v === "object" && !v._stale).length : 0);
      const staleList = Array.isArray(data && data.stale_secids) ? data.stale_secids : [];
      const failList = Array.isArray(data && data.failed_secids) ? data.failed_secids : [];
      _hzFresh.totalCodes = targetCodes.length;
      _hzFresh.freshCount = freshCount;
      _hzFresh.staleSecids = staleList;
      _hzFresh.failedSecids = failList;
      if (data && data.source) _hzFresh.source = String(data.source);
      if (data && data.crypto_source_status && data.crypto_source_status.last_source) {
        _hzFresh.cryptoSource = String(data.crypto_source_status.last_source);
      }
      if (data && gotAny) {
        patchRealtimeQuotes(data, "t0_poll", { force: Boolean(force) });
        const curSid = getCurrentSecid();
        const curBad = Boolean(curSid && (staleList.includes(curSid) || failList.includes(curSid) || (qObj[curSid] && qObj[curSid]._stale)));
        if (freshCount <= 0) {
          markFreshnessFail("行情源暂不可用，当前显示上次保存的数据");
          return false;
        }
        if (curBad) {
          markFreshnessFail("当前标的行情刷新失败");
          return false;
        }
        markFreshnessOk((data && data.source) || "t0_poll");
        return true;
      }
      markFreshnessFail("行情返回为空");
      return false;
    } catch (err) {
      if (mySeq !== _rtPollSeq) return false;
      markFreshnessFail((err && err.message) || "刷新超时");
      return false;
    } finally {
      if (mySeq === _rtPollSeq) _rtPollBusy = false;
    }
  }
  function resolveDefaultChartMode(secid) {
    if (/^of\./i.test(String(secid || "").trim())) return "kline";
    const reg = _v1860SecidRegion(secid);
    if (reg === "CRYPTO") return "intraday";
    const now = new Date();
    if (reg === "US") {
      const us = _v1860UsLocalClock(now);
      if (us) {
        if (us.isWeekend || _V1860_US_HOLIDAYS.has(us.ymd)) return "kline";
        const closeMins = _V1860_US_HALF_DAYS.has(us.ymd) ? (13 * 60 + 5) : (16 * 60 + 5);
        return (us.mins >= 9 * 60 + 25 && us.mins <= closeMins) ? "intraday" : "kline";
      }
      return _v1860IsRegionOpen("US") ? "intraday" : "kline";
    }
    const bj = new Date(now.getTime() + now.getTimezoneOffset() * 60000 + 8 * 3600000);
    const day = bj.getDay();
    if (day === 0 || day === 6) return "kline";
    const ymd = _v1860Ymd(bj);
    const mins = bj.getHours() * 60 + bj.getMinutes();
    if (reg === "HK") {
      if (_V1860_HK_HOLIDAYS.has(ymd)) return "kline";
      const closeMins = _V1860_HK_HALF_DAYS.has(ymd) ? (12 * 60 + 5) : (16 * 60 + 10);
      return (mins >= 9 * 60 + 15 && mins <= closeMins) ? "intraday" : "kline";
    }
    if (_V1860_CN_HOLIDAYS.has(ymd)) return "kline";
    const inCnDay = (mins >= 9 * 60 + 15 && mins <= 15 * 60 + 5);
    if (!inCnDay) return "kline";
    if (mins >= 11 * 60 + 30 && mins < 13 * 60) return "intraday";
    return _v1860IsRegionOpen("CN") ? "intraday" : "kline";
  }
  if (typeof window !== "undefined") {
    window.__v1860PollRealtimeQuotes = pollRealtimeQuotes;
    window.__v1860GetActiveMarketState = getActiveMarketState;
    window.__v1860ResolveDefaultChartMode = resolveDefaultChartMode;
  }

  function getSseOptIn() {
    try { return localStorage.getItem(LS_SSE_OPTIN_KEY) === "1"; } catch (_) { return false; }
  }

  function syncSseButtonUi() {
    const btn = document.getElementById("v15SseToggleBtn");
    if (!btn) return;
    const on = getSseOptIn();
    btn.classList.toggle("is-on", on);
    btn.setAttribute("aria-pressed", on ? "true" : "false");
    const sp = btn.querySelector("span");
    if (sp) setTextIfChanged(sp, on ? "实时推送·开" : "实时推送");
  }

  function closeSseConnection() {
    if (_sseReconnectTimer) {
      clearTimeout(_sseReconnectTimer);
      _sseReconnectTimer = null;
    }
    if (_sseSource) {
      try { _sseSource.close(); } catch (_) {}
      _sseSource = null;
    }
    _sseSecid = "";
    _sseLastMsgAt = 0;
  }

  function syncSseConnection() {
    syncSseButtonUi();
    if (!getSseOptIn()) { closeSseConnection(); return; }
    if (typeof EventSource !== "function") { closeSseConnection(); return; }
    if (typeof document !== "undefined" && document.hidden) { closeSseConnection(); return; }
    if (!isTradingSessionOpen()) { closeSseConnection(); return; }
    if (Date.now() < _sseDegradedUntil) { closeSseConnection(); return; }
    if (getActivePage() !== "analysis") { closeSseConnection(); return; }
    const secid = getCurrentSecid();
    if (!secid || /^crypto\./i.test(secid)) { closeSseConnection(); return; }
    if (_sseSource && _sseSecid === secid) return;
    closeSseConnection();
    try {
      const es = new EventSource(`/api/quotes/sse_single?secid=${encodeURIComponent(secid)}`);
      _sseSource = es;
      _sseSecid = secid;
      const onData = (ev) => {
        if (_sseSource !== es) return;
        if (!ev || !ev.data) return;
        try {
          const parsed = JSON.parse(ev.data);
          if (parsed && !parsed.secid) parsed.secid = secid;
          _sseLastMsgAt = Date.now();
          _sseAbnormalEndCount = 0;
          patchRealtimeQuotes(parsed, "sse");
          markFreshnessOk("sse");
        } catch (_) {}
      };
      let _closedByEnd = false;
      es.onmessage = onData;
      if (typeof es.addEventListener === "function") {
        es.addEventListener("quote", onData);
        es.addEventListener("end", (ev) => {
          if (_sseSource !== es) return;
          _closedByEnd = true;
          let reason = "";
          try { reason = String((JSON.parse(ev && ev.data ? ev.data : "{}") || {}).reason || "").trim().toLowerCase(); } catch (_) {}
          closeSseConnection();
          if (reason === "closed" || reason === "cn_lunch") {
            _sseAbnormalEndCount = 0;
            return;
          }
          const isNormalExpiry = (reason === "ttl" || reason === "timeout" || reason === "rotate");
          if (isNormalExpiry) {
            _sseAbnormalEndCount = 0;
          } else {
            _sseAbnormalEndCount += 1;
            if (_sseAbnormalEndCount >= 2) {
              _sseAbnormalEndCount = 0;
              _sseDegradedUntil = Date.now() + 60000;
              return;
            }
          }
          _sseReconnectTimer = setTimeout(() => {
            _sseReconnectTimer = null;
            syncSseConnection();
          }, 400);
        });
      }
      es.onerror = () => {
        if (_closedByEnd || _sseSource !== es) return;
        // Silent graceful degradation back to 2-3s Tencent polling
        closeSseConnection();
        _sseDegradedUntil = Date.now() + 60000;
      };
    } catch (_) {
      closeSseConnection();
      _sseDegradedUntil = Date.now() + 60000;
    }
  }

  function setSseOptIn(enabled) {
    const next = Boolean(enabled);
    try { localStorage.setItem(LS_SSE_OPTIN_KEY, next ? "1" : "0"); } catch (_) {}
    _sseDegradedUntil = 0;
    _sseAbnormalEndCount = 0;
    syncSseConnection();
    showMsg("个股实时更新", next ? "已开启（查看个股时优先实时更新，网络波动时自动切回定时刷新）" : "已关闭，改用默认定时刷新", "info");
    return next;
  }

  function openQuickTradeModal(preset) {
    const old = document.getElementById("v15QuickTradeBackdrop");
    if (old) { if (typeof old.__v15Close === "function") old.__v15Close(); else old.remove(); }
    const prevFocus = document.activeElement;
    const p = preset || {};
    const side = p.side === "sell" ? "sell" : "buy";
    const _isIndexSecidV25 = (sid) => /^(1\.000\d{3}|0\.399\d{3}|100\.[A-Za-z0-9._-]+|124\.HSTECH)$/i.test(String(v23NormSecid(sid || "") || sid || "").trim());
    if (side === "buy" && p.secid && _isIndexSecidV25(p.secid)) {
      if (typeof toast === "function") toast("指数标的仅支持行情查看与模拟演练，不能记入真实持仓账本");
      return;
    }
    const isCryptoSecid = (sid) => /^crypto\./i.test(String(sid || "").trim());
    const resolveShareStep = (sid) => {
      const s = String(sid || "").trim();
      if (isCryptoSecid(s)) return "any";
      if (/^(105|106|107|116|124)\./.test(s)) return 1;
      const bare = normCodeKey(s);
      if (/^(688|689)\d{3}$/.test(bare)) return 1;
      if (/^(43|83|87|92)\d{4}$/.test(bare)) return 1;
      return 100;
    };
    const isUsSecid = (sid) => /^(105|106|107)\./.test(String(sid || "").trim());
    const isHkSecid = (sid) => /^(116|124)\./.test(String(sid || "").trim());
    const resolveDefaultShares = (sid, pxVal, lotSz) => {
      const ns = v23NormSecid(sid);
      const bare = normCodeKey(ns);
      if (isCryptoSecid(ns)) {
        const px = Number(pxVal || 0);
        if (px >= 10000) return 0.01;
        if (px >= 1000) return 0.1;
        if (px >= 100) return 1;
        return 0.01;
      }
      if (isUsSecid(ns)) return 1;
      if (isHkSecid(ns)) return (Number(lotSz) > 0 ? Math.round(Number(lotSz)) : 100);
      if (/^(688|689)\d{3}$/.test(bare)) return 200;
      return 100;
    };
    const initSecid = v23NormSecid(p.secid || "");
    const initStep = resolveShareStep(initSecid);
    const initShares = Number(p.shares) > 0 ? Number(p.shares) : resolveDefaultShares(initSecid, p.price, p.lot_size);
    const bd = document.createElement("div");
    bd.id = "v15QuickTradeBackdrop";
    bd.className = "v15-modal-backdrop";
    bd.innerHTML = `
      <div class="v15-modal" role="dialog" aria-modal="true" aria-label="记录成交">
        <div class="v15-modal-head">
          <strong>${side === "buy" ? "记录买入" : "记录卖出"}</strong>
          <button type="button" class="icon-btn small" id="v15QtClose" aria-label="关闭">✕</button>
        </div>
        <div class="v15-modal-body">
          <div class="v15-field"><label>方向</label>
            <div class="v15-seg-inline">
              <button type="button" class="v15-seg-opt ${side === "buy" ? "active" : ""}" data-qt-side="buy">买入</button>
              <button type="button" class="v15-seg-opt ${side === "sell" ? "active" : ""}" data-qt-side="sell">卖出</button>
            </div>
          </div>
          <div class="v15-field"><label>代码</label><input id="v15QtSecid" type="text" value="${esc(initSecid)}" placeholder="如 1.600519 或 510300"></div>
          <div class="v15-field"><label>名称</label><input id="v15QtName" type="text" value="${esc(p.name || "")}" placeholder="标的简称"></div>
          <div class="v15-field-row">
            <div class="v15-field"><label>成交价</label><input id="v15QtPrice" type="number" step="any" value="${esc(p.price > 0 ? p.price : "")}" placeholder="现价"></div>
            <div class="v15-field"><label>股数 / 份数</label><input id="v15QtShares" type="number" step="${initStep}" value="${esc(initShares)}"></div>
          </div>
          <div class="v15-field"><label>建仓交易日（选填，分批买入可留空）</label><input id="v15QtDate" type="date" value="${esc(p.entry_date || "")}"></div>
          <div class="v15-field"><label>参考止损价（选填，留空自动按策略计算）</label><input id="v15QtStop" type="number" step="any" value="${esc(p.stop_price > 0 ? p.stop_price : "")}" placeholder="自动计算"></div>
          <div class="v15-sub-txt" style="margin-top:4px;opacity:.78;font-size:12px">实盘记账不限金额（自动适配百万级持仓）；留空日期将直接绘制持仓成本线并开启「持仓守护中」卖点监测。</div>
        </div>
        <div class="v15-modal-foot">
          <button type="button" class="secondary-btn" id="v15QtCancel">取消</button>
          <button type="button" class="primary-btn" id="v15QtSubmit">确认记账</button>
        </div>
      </div>`;
    document.body.appendChild(bd);
    let curSide = side;
    const close = () => {
      bd.remove();
      syncInert();
      try { if (prevFocus && typeof prevFocus.focus === "function") prevFocus.focus(); } catch (_) {}
    };
    bd.__v15Close = close;
    syncInert();
    bd.addEventListener("click", (e) => { if (e.target === bd) close(); });
    bd.querySelector("#v15QtClose").onclick = close;
    bd.querySelector("#v15QtCancel").onclick = close;
    bd.querySelectorAll("[data-qt-side]").forEach((btn) => {
      btn.onclick = () => {
        curSide = btn.dataset.qtSide;
        bd.querySelectorAll("[data-qt-side]").forEach((b) => b.classList.toggle("active", b === btn));
        const hd = bd.querySelector(".v15-modal-head strong");
        if (hd) hd.textContent = curSide === "sell" ? "记录卖出" : "记录买入";
      };
    });
    const secidInp = bd.querySelector("#v15QtSecid");
    const priceInp = bd.querySelector("#v15QtPrice");
    const sharesInp = bd.querySelector("#v15QtShares");
    let sharesUserEdited = Number(p.shares) > 0;
    if (sharesInp) {
      sharesInp.addEventListener("input", () => { sharesUserEdited = true; });
    }
    if (secidInp && sharesInp) {
      const syncShareMeta = (doNorm) => {
        const raw = String(secidInp.value || "").trim();
        const norm = v23NormSecid(raw);
        if (doNorm && norm && norm !== raw) secidInp.value = norm;
        sharesInp.step = String(resolveShareStep(norm || raw));
        if (!sharesUserEdited) {
          sharesInp.value = String(resolveDefaultShares(norm || raw, Number(priceInp?.value || 0), Number(p.lot_size || 0)));
        }
      };
      secidInp.addEventListener("input", () => syncShareMeta(false));
      secidInp.addEventListener("change", () => syncShareMeta(true));
      secidInp.addEventListener("blur", () => syncShareMeta(true));
      if (priceInp) priceInp.addEventListener("input", () => syncShareMeta(false));
    }
    const subBtn = bd.querySelector("#v15QtSubmit");
    bd.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.isComposing && e.target && e.target.tagName === "INPUT") { e.preventDefault(); subBtn.click(); } });
    setTimeout(() => { try { bd.querySelector("#v15QtSecid")?.focus(); } catch (_) {} }, 10);
    subBtn.onclick = async () => {
      if (subBtn.disabled) return;
      const secid = v23NormSecid(String(bd.querySelector("#v15QtSecid").value || "").trim());
      const name = String(bd.querySelector("#v15QtName").value || secid).trim();
      const price = Number(bd.querySelector("#v15QtPrice").value || 0);
      const isCryptoQt = isCryptoSecid(secid);
      const rawShQt = Number(bd.querySelector("#v15QtShares").value || 0);
      const shares = isCryptoQt ? (Math.round(rawShQt * 1e6) / 1e6) : Math.round(rawShQt);
      const dateRaw = String(bd.querySelector("#v15QtDate")?.value || "").trim().slice(0, 10);
      const stopRaw = String(bd.querySelector("#v15QtStop").value || "").trim();
      const stop_price = stopRaw !== "" ? Number(stopRaw) : null;
      if (!secid || !(price > 0) || !(shares > 0)) {
        showMsg("请检查输入", "代码、成交价与股数均须填写有效正数", "warn");
        return;
      }
      if (stopRaw !== "" && (!Number.isFinite(stop_price) || !(stop_price > 0))) {
        showMsg("请检查输入", "止损价须填写有效正数（或留空不设置）", "warn");
        return;
      }
      if (curSide === "buy" && stop_price !== null && stop_price >= price) {
        showMsg("请检查输入", "买入止损价必须低于成交价", "warn");
        return;
      }
      subBtn.disabled = true;
      subBtn.textContent = "保存中...";
      try {
        await postQuickTrade({ side: curSide, secid, name, price, shares, entry_date: dateRaw, stop_price, auto_watch: true });
        if (curSide === "buy") {
          try {
            const curH = Array.isArray(window.__v1060AutopilotHolds) ? window.__v1060AutopilotHolds.slice() : [];
            const exIdx = curH.findIndex((x) => x && (String(x.secid || "").toLowerCase() === secid.toLowerCase()));
            const nextRec = { secid, code: normCodeKey(secid), name, shares, avg_cost: price, entry_price: price, entry_date: dateRaw, stop_price: stop_price || 0, available_shares: shares };
            if (exIdx >= 0) {
              const old = curH[exIdx];
              const totSh = Number(old.shares || 0) + shares;
              const avgC = totSh > 0 ? ((Number(old.shares || 0) * Number(old.avg_cost || old.entry_price || price) + shares * price) / totSh) : price;
              curH[exIdx] = Object.assign({}, old, { shares: totSh, avg_cost: avgC, entry_price: avgC, stop_price: stop_price || old.stop_price || 0 });
            } else {
              curH.push(nextRec);
            }
            window.__v1060AutopilotHolds = curH;
          } catch (_) {}
        }
        close();
        showMsg("记账成功", `${curSide === "buy" ? "已录入持仓" : "已卖出"} ${name} ${shares} ${isCryptoQt ? "枚" : "股"}，行情页已开启「持仓守护中」`, "success");
        refreshAll();
      } catch (err) {
        showMsg("记账失败", err.message || "请稍后重试", "error");
      } finally {
        subBtn.disabled = false;
        subBtn.textContent = "确认记账";
      }
    };
  }

  function openCapitalPrompt(curCap) {
    const old = document.getElementById("v15CapBackdrop");
    if (old) { if (typeof old.__v15Close === "function") old.__v15Close(); else old.remove(); }
    const prevFocus = document.activeElement;
    const bd = document.createElement("div");
    bd.id = "v15CapBackdrop";
    bd.className = "v15-modal-backdrop";
    bd.innerHTML = `
      <div class="v15-modal" role="dialog" aria-modal="true" aria-label="设置实盘总资金">
        <div class="v15-modal-head">
          <strong>设置实盘总资金</strong>
          <button type="button" class="icon-btn small" id="v15CapClose" aria-label="关闭">✕</button>
        </div>
        <div class="v15-modal-body">
          <div class="v15-field"><label>计划投入总资金（元，最低 10,000）</label><input id="v15CapInput" type="number" step="1000" min="10000" value="${Math.round(num(curCap, 200000))}"></div>
        </div>
        <div class="v15-modal-foot">
          <button type="button" class="secondary-btn" id="v15CapCancel">取消</button>
          <button type="button" class="primary-btn" id="v15CapSubmit">保存</button>
        </div>
      </div>`;
    document.body.appendChild(bd);
    const close = () => {
      bd.remove();
      syncInert();
      try { if (prevFocus && typeof prevFocus.focus === "function") prevFocus.focus(); } catch (_) {}
    };
    bd.__v15Close = close;
    syncInert();
    bd.addEventListener("click", (e) => { if (e.target === bd) close(); });
    bd.querySelector("#v15CapClose").onclick = close;
    bd.querySelector("#v15CapCancel").onclick = close;
    const subBtn = bd.querySelector("#v15CapSubmit");
    bd.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.isComposing && e.target && e.target.tagName === "INPUT") { e.preventDefault(); subBtn.click(); } });
    setTimeout(() => { try { bd.querySelector("#v15CapInput")?.focus(); } catch (_) {} }, 10);
    subBtn.onclick = async () => {
      if (subBtn.disabled) return;
      const v = Number(String(bd.querySelector("#v15CapInput").value || "").replace(/[,\s]/g, ""));
      if (!Number.isFinite(v) || v < 10000) {
        showMsg("输入无效", "总资金须为不低于 10,000 的数字", "warn");
        return;
      }
      subBtn.disabled = true;
      subBtn.textContent = "保存中...";
      try {
        await postQuickTrade({ side: "set_capital", total_capital: v });
        try { localStorage.setItem("hz_v14_rot_capital", String(Math.round(v))); } catch (_) {}
        close();
        showMsg("资金已更新", `全站总资金已同步为 ${fmtMoney(v)}`, "success");
        refreshAll();
      } catch (err) {
        showMsg("更新失败", err.message || "请稍后重试", "error");
      } finally {
        subBtn.disabled = false;
        subBtn.textContent = "保存";
      }
    };
  }

  function openCashflowModal() {
    const old = document.getElementById("v15CfBackdrop");
    if (old) { if (typeof old.__v15Close === "function") old.__v15Close(); else old.remove(); }
    const prevFocus = document.activeElement;
    const bd = document.createElement("div");
    bd.id = "v15CfBackdrop";
    bd.className = "v15-modal-backdrop";
    bd.innerHTML = `
      <div class="v15-modal" role="dialog" aria-modal="true" aria-label="记录出入金">
        <div class="v15-modal-head">
          <strong>记录出入金（不影响真实收益率）</strong>
          <button type="button" class="icon-btn small" id="v15CfClose" aria-label="关闭">✕</button>
        </div>
        <div class="v15-modal-body">
          <div class="v15-field"><label>类型</label>
            <div class="v15-seg-inline">
              <button type="button" class="v15-seg-opt active" data-cf-side="deposit">入金（转入资金）</button>
              <button type="button" class="v15-seg-opt" data-cf-side="withdraw">出金（转出资金）</button>
            </div>
          </div>
          <div class="v15-field"><label>金额（元）</label><input id="v15CfAmt" type="number" step="1000" min="1" placeholder="如 20000"></div>
          <div class="v15-field"><label>备注（选填）</label><input id="v15CfNote" type="text" placeholder="如 发工资加仓"></div>
        </div>
        <div class="v15-modal-foot">
          <button type="button" class="secondary-btn" id="v15CfCancel">取消</button>
          <button type="button" class="primary-btn" id="v15CfSubmit">确认记录</button>
        </div>
      </div>`;
    document.body.appendChild(bd);
    let curSide = "deposit";
    const close = () => {
      bd.remove();
      syncInert();
      try { if (prevFocus && typeof prevFocus.focus === "function") prevFocus.focus(); } catch (_) {}
    };
    bd.__v15Close = close;
    syncInert();
    bd.addEventListener("click", (e) => { if (e.target === bd) close(); });
    bd.querySelector("#v15CfClose").onclick = close;
    bd.querySelector("#v15CfCancel").onclick = close;
    bd.querySelectorAll("[data-cf-side]").forEach((btn) => {
      btn.onclick = () => {
        curSide = btn.dataset.cfSide;
        bd.querySelectorAll("[data-cf-side]").forEach((b) => b.classList.toggle("active", b === btn));
      };
    });
    const subBtn = bd.querySelector("#v15CfSubmit");
    bd.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.isComposing && e.target && e.target.tagName === "INPUT") { e.preventDefault(); subBtn.click(); } });
    setTimeout(() => { try { bd.querySelector("#v15CfAmt")?.focus(); } catch (_) {} }, 10);
    subBtn.onclick = async () => {
      if (subBtn.disabled) return;
      const amount = Number(bd.querySelector("#v15CfAmt").value || 0);
      const note = String(bd.querySelector("#v15CfNote").value || "").trim();
      if (!Number.isFinite(amount) || amount <= 0) { showMsg("输入无效", "请输入大于 0 的金额", "warn"); return; }
      subBtn.disabled = true;
      subBtn.textContent = "保存中...";
      try {
        await postQuickTrade({ side: curSide, amount, note });
        close();
        showMsg("已记录", `${curSide === "deposit" ? "入金" : "出金"} ${fmtMoney(amount)} 已同步至现金与真实收益率账本`, "success");
        refreshAll();
      } catch (err) {
        showMsg("记录失败", err.message || "请稍后重试", "error");
      } finally {
        subBtn.disabled = false;
        subBtn.textContent = "确认记录";
      }
    };
  }

  /* ---------- v18.5.0 Windows UI: NAV vs HS300 SVG, Diagnostics, ATR Sizing & Alert Rules Drawer ---------- */
  function ensureV16Styles() {
    if (typeof document === "undefined" || !document.head || typeof document.createElement !== "function") return;
    if (document.getElementById("v16WinUiStyles")) return;
    const st = document.createElement("style");
    st.id = "v16WinUiStyles";
    st.textContent = `
      .v20-session-pill { margin-left: auto; font-size: 12px; font-weight: 600; padding: 2px 8px; border-radius: 999px; border: 1px solid var(--line, rgba(148,163,184,.28)); color: var(--muted, #94a3b8); background: var(--panel-2, rgba(148,163,184,.08)); white-space: nowrap; }
      .v20-session-pill.is-live { color: #38bdf8; border-color: rgba(56,189,248,.35); background: rgba(56,189,248,.10); }
      .v20-session-pill.is-tail { color: #f59e0b; border-color: rgba(245,158,11,.42); background: rgba(245,158,11,.12); }
      .v207-hero { display: flex; flex-direction: column; gap: 10px; padding: 14px 16px; }
      .v207-hero-top { display: flex; flex-direction: column; gap: 8px; }
      .v207-hero-divider { height: 1px; background: var(--line, rgba(148,163,184,.16)); }
      .v207-hero-body { display: flex; align-items: center; justify-content: space-between; gap: 14px; flex-wrap: wrap; }
      .v207-mini-l { display: flex; flex-direction: column; gap: 4px; min-width: 0; flex: 1; }
      .v207-buf-track { height: 4px; border-radius: 999px; background: rgba(148,163,184,.18); overflow: hidden; margin-top: 4px; max-width: 170px; }
      .v207-buf-fill { height: 100%; border-radius: 999px; transition: width .25s ease; background: #38bdf8; }
      .v207-buf-fill.is-warn { background: #f59e0b; }
      .v207-buf-fill.is-triggered { background: #ef4444; }
      .v208-cue { font-size: 12px; line-height: 1.45; padding: 7px 10px; border-radius: 8px; background: var(--panel-2, rgba(148,163,184,.08)); color: var(--muted, #94a3b8); border: 1px solid var(--line, rgba(148,163,184,.18)); }
      .v208-cue.is-tail { color: #f59e0b; border-color: rgba(245,158,11,.36); background: rgba(245,158,11,.10); }
      .v208-cue.is-warn { color: #f59e0b; border-color: rgba(245,158,11,.32); background: rgba(245,158,11,.08); }
      .v208-cue.is-danger { color: #ef4444; border-color: rgba(239,68,68,.38); background: rgba(239,68,68,.10); }
      .v208-cue.is-info { color: var(--text, #e2e8f0); border-color: rgba(56,189,248,.28); background: rgba(56,189,248,.07); }
      .v208-triage-bar { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; padding: 9px 12px; border-radius: 10px; margin-bottom: 10px; font-size: 12px; border: 1px solid rgba(56,189,248,.32); background: rgba(56,189,248,.08); }
      .v208-triage-bar.is-warn { border-color: rgba(245,158,11,.38); background: rgba(245,158,11,.10); }
      .v208-triage-bar.is-danger { border-color: rgba(239,68,68,.42); background: rgba(239,68,68,.11); }
      .v208-triage-txt { color: var(--text); }
      body[data-theme='light'] .v20-session-pill.is-live, html[data-theme='light'] .v20-session-pill.is-live { color: #0284c7; }
      body[data-theme='light'] .v20-session-pill.is-tail, html[data-theme='light'] .v20-session-pill.is-tail, body[data-theme='light'] .v208-cue.is-tail, html[data-theme='light'] .v208-cue.is-tail, body[data-theme='light'] .v208-cue.is-warn, html[data-theme='light'] .v208-cue.is-warn { color: #b45309; }
      body[data-theme='light'] .v208-cue.is-danger, html[data-theme='light'] .v208-cue.is-danger { color: #dc2626; }
      .v16-nav-card { padding: 14px 16px; }
      .v16-nav-card > summary { list-style: none; cursor: pointer; display: flex; align-items: center; justify-content: space-between; gap: 10px; user-select: none; }
      .v16-nav-card > summary::-webkit-details-marker { display: none; }
      .v16-nav-sum-left { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
      .v16-nav-sum-left h3 { margin: 0; font-size: 14px; font-weight: 700; color: var(--text); }
      .v16-nav-body { margin-top: 12px; display: flex; flex-direction: column; gap: 12px; }
      .v16-nav-legend { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px; font-size: 12px; color: var(--muted); }
      .v16-nav-legend-items { display: flex; align-items: center; gap: 14px; flex-wrap: wrap; }
      .v16-leg-dot { display: inline-flex; align-items: center; gap: 5px; }
      .v16-leg-swatch { width: 16px; height: 2px; display: inline-block; border-radius: 2px; background: var(--accent, #3b82f6); }
      .v16-leg-swatch.is-bench { background: transparent; border-top: 2px dashed var(--muted, #94a3b8); height: 0; }
      .v16-nav-svg-wrap { position: relative; border-radius: 10px; background: var(--panel-2); border: 1px solid var(--line); padding: 8px 10px 6px; }
      .v16-nav-svg { width: 100%; height: 142px; display: block; overflow: visible; }
      .v16-nav-axis-row { display: flex; justify-content: space-between; font-size: 12px; color: var(--muted); margin-top: 4px; font-variant-numeric: tabular-nums; }
      .v16-nav-empty { font-size: 12px; color: var(--muted); padding: 14px 12px; border-radius: 10px; background: var(--panel-2); border: 1px dashed var(--line); text-align: center; }
      .v16-diag-block { padding-top: 10px; border-top: 1px solid var(--line); display: flex; flex-direction: column; gap: 10px; }
      .v16-diag-title { font-size: 12px; font-weight: 600; color: var(--muted); display: flex; align-items: center; justify-content: space-between; gap: 8px; }
      .v16-ind-bar-list { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 8px 14px; }
      .v16-ind-row { display: flex; flex-direction: column; gap: 4px; font-size: 12px; }
      .v16-ind-head { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
      .v16-ind-name { color: var(--text); font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .v16-ind-pct { font-variant-numeric: tabular-nums; color: var(--muted); font-weight: 600; white-space: nowrap; }
      .v16-ind-row.is-overweight .v16-ind-pct { color: var(--warn, #f59e0b); }
      .v16-ind-track { height: 6px; border-radius: 999px; background: var(--panel-2); overflow: hidden; }
      .v16-ind-fill { height: 100%; border-radius: 999px; background: var(--accent, #3b82f6); }
      .v16-ind-row.is-overweight .v16-ind-fill { background: var(--warn, #f59e0b); }
      .v16-overweight-tag { font-size: 12px; font-weight: 700; padding: 1px 6px; border-radius: 999px; background: color-mix(in srgb, var(--warn, #f59e0b) 16%, transparent); color: var(--warn, #f59e0b); margin-left: 4px; }
      .v16-corr-wrap { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; }
      .v16-corr-pill { display: inline-flex; align-items: center; gap: 4px; font-size: 12px; font-weight: 600; padding: 3px 9px; border-radius: 999px; background: color-mix(in srgb, var(--warn, #f59e0b) 14%, transparent); color: var(--warn, #d97706); border: 1px solid color-mix(in srgb, var(--warn, #f59e0b) 32%, transparent); }
      .v16-corr-calm { font-size: 12px; color: var(--muted); }
      .v16-conflict-badge { display: inline-flex; align-items: center; gap: 3px; font-size: 12px; font-weight: 600; padding: 1px 7px; border-radius: 999px; background: color-mix(in srgb, var(--warn, #f59e0b) 16%, transparent); color: var(--warn, #d97706); border: 1px solid color-mix(in srgb, var(--warn, #f59e0b) 30%, transparent); }
      .v16-atr-sizing-row { margin-top: 3px; font-size: 12px; color: var(--muted); font-variant-numeric: tabular-nums; display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
      .v16-atr-tag { font-size: 12px; padding: 0 5px; border-radius: 4px; background: var(--panel-2); border: 1px solid var(--line); color: var(--muted); }
      .v16-alerts-drawer { width: min(500px, 95vw); }
      .v16-alert-form { display: flex; flex-direction: column; gap: 10px; }
      .v16-alert-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
      .v16-alert-field { display: flex; flex-direction: column; gap: 4px; font-size: 12px; color: var(--muted); }
      .v16-alert-field input, .v16-alert-field select { width: 100%; padding: 7px 9px; border-radius: 8px; border: 1px solid var(--line); background: var(--panel, var(--bg)); color: var(--text); font-size: 13px; box-sizing: border-box; }
      .v16-alert-list { display: flex; flex-direction: column; gap: 8px; }
      .v16-alert-rule-item { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 10px 12px; border-radius: 10px; background: var(--panel, var(--bg)); border: 1px solid var(--line); }
      .v16-alert-rule-item.is-disabled { opacity: 0.62; }
      .v16-alert-rule-main { min-width: 0; flex: 1; display: flex; flex-direction: column; gap: 3px; }
      .v16-alert-rule-head { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; font-size: 13px; }
      .v16-alert-rule-meta { font-size: 12px; color: var(--muted); font-variant-numeric: tabular-nums; }
      .v16-alert-status { font-size: 12px; font-weight: 700; padding: 1px 6px; border-radius: 999px; background: color-mix(in srgb, var(--ok, #16a34a) 16%, transparent); color: var(--ok, #16a34a); }
      .v16-alert-status.is-off { background: var(--panel-2); color: var(--muted); }
      .v16-alert-ops { display: flex; align-items: center; gap: 6px; flex-shrink: 0; }
      .hz-term-q { display: inline-flex; align-items: center; justify-content: center; width: 16px; height: 16px; margin-left: 4px; padding: 0; border-radius: 999px; border: 1px solid var(--line); background: var(--panel-2); color: var(--muted); font-size: 12px; font-weight: 700; line-height: 1; cursor: pointer; vertical-align: middle; transition: border-color .15s, color .15s, background .15s; }
      .hz-term-q:hover, .hz-term-q:focus-visible { border-color: var(--accent, #3b82f6); color: var(--accent, #3b82f6); outline: none; }
      .hz-term-pop { position: fixed; z-index: 720; width: min(296px, calc(100vw - 24px)); padding: 11px 13px; border-radius: 12px; background: var(--panel, #111827); color: var(--text, #f8fafc); border: 1px solid var(--line, rgba(255,255,255,.16)); box-shadow: 0 14px 36px rgba(0,0,0,.38); font-size: 12px; line-height: 1.55; }
      .hz-term-pop-hd { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 5px; }
      .hz-term-pop-hd strong { font-size: 12.5px; color: var(--text); }
      .hz-term-pop-x { border: none; background: transparent; color: var(--muted); cursor: pointer; font-size: 13px; padding: 0 2px; line-height: 1; }
      .hz-term-pop-desc { margin: 0; color: var(--muted); }
      .v17-empty-cta { display: flex; align-items: center; justify-content: center; flex-wrap: wrap; gap: 8px; margin-top: 10px; }
      .v17-term-strip { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; }
      .v17-term-chip { display: inline-flex; align-items: center; gap: 2px; font-size: 12px; padding: 2px 8px; border-radius: 999px; background: var(--panel-2); border: 1px solid var(--line); color: var(--text); }
    `;
    try { document.head.appendChild(st); } catch (_) {}
  }

  const HZ_TERM_DICT = Object.freeze({
    RSRS: { title: "RSRS（阻力支撑相对强度）", desc: "用近期最高价与最低价的斜率衡量买盘推力强弱。数值越高代表多头承接越稳，跌破零轴附近则说明上攻乏力。" },
    ER20: { title: "ER20（20日趋势顺畅度）", desc: "衡量近20个交易日里价格是干脆走单边还是来回锯齿震荡。越接近 1 趋势越顺畅，越低越容易反复假突破。" },
    ATR: { title: "ATR（平均真实波幅）", desc: "刻画标的近期每日平均波动幅度。系统用它测算单笔风险预算与止损距离：波动大的票自动轻仓，波动小的票可适当多配。" },
    TWRR: { title: "TWRR（时间加权真实收益率）", desc: "剔除中途转入、转出资金干扰后的真实投资回报率，便于与沪深300等基准公平对比选股与择时能力。" },
    SuperTrend: { title: "SuperTrend（超级趋势止损轨）", desc: "结合 ATR 动态波动率画出的跟踪止损线。上升趋势中只上移不下移，跌破轨道即触发离场保护，避免死扛深套。" },
    移动止盈: { title: "移动止盈（阶梯护利机制）", desc: "当浮盈达到 +12% / +18% / +25% 阶梯后，分批减仓或把止损线上移至成本上方锁定利润，防止盈利单变亏损单。" },
    回撤保护: { title: "回撤保护（总亏损刹车）", desc: "当账户从阶段高点回落的幅度接近设定上限时，系统自动收紧仓位或暂停新开仓，守住本金底线。" },
    相关度: { title: "相关度（持仓联动系数）", desc: "反映两只标的同涨同跌的同步程度（-1 到 +1）。高于 0.75 说明走势高度重叠，回调时容易一起跌，建议分散配置。" },
  });

  function termBadgeHtml(termKey) {
    const k = String(termKey || "").trim();
    if (!k || !HZ_TERM_DICT[k]) return "";
    return `<button type="button" class="hz-term-q" data-hz-term="${esc(k)}" aria-label="解释${esc(k)}" title="点击查看${esc(k)}白话解释">?</button>`;
  }

  let _hzTermPopEl = null;
  let _hzTermTriggerEl = null;

  function closeTermPopover() {
    if (_hzTermPopEl) {
      try { _hzTermPopEl.remove(); } catch (_) {}
      _hzTermPopEl = null;
    }
    _hzTermTriggerEl = null;
  }

  function openTermPopover(termKey, triggerEl) {
    const k = String(termKey || "").trim();
    const info = HZ_TERM_DICT[k];
    if (!info || typeof document === "undefined" || !document.body) return false;
    if (_hzTermPopEl && _hzTermTriggerEl === triggerEl) {
      closeTermPopover();
      return false;
    }
    closeTermPopover();
    ensureV16Styles();
    const pop = document.createElement("div");
    pop.id = "hzTermPopover";
    pop.className = "hz-term-pop";
    pop.setAttribute("role", "tooltip");
    pop.dataset.hzTermActive = k;
    pop.innerHTML = `<div class="hz-term-pop-hd"><strong>${esc(info.title)}</strong><button type="button" class="hz-term-pop-x" aria-label="关闭术语解释">✕</button></div><p class="hz-term-pop-desc">${esc(info.desc)}</p>`;
    document.body.appendChild(pop);
    _hzTermPopEl = pop;
    _hzTermTriggerEl = triggerEl || null;
    const xBtn = pop.querySelector(".hz-term-pop-x");
    if (xBtn) xBtn.onclick = closeTermPopover;
    if (triggerEl && typeof triggerEl.getBoundingClientRect === "function") {
      const r = triggerEl.getBoundingClientRect();
      const pw = pop.offsetWidth || 280;
      const ph = pop.offsetHeight || 96;
      const vw = typeof window !== "undefined" ? (window.innerWidth || 1280) : 1280;
      const vh = typeof window !== "undefined" ? (window.innerHeight || 720) : 720;
      const left = Math.max(12, Math.min(r.left, vw - pw - 12));
      const top = (r.bottom + 8 + ph <= vh - 12) ? (r.bottom + 8) : Math.max(12, r.top - ph - 8);
      pop.style.left = `${Math.round(left)}px`;
      pop.style.top = `${Math.round(top)}px`;
    }
    return true;
  }

  if (typeof document !== "undefined" && !document.__hzTermDictBound) {
    document.__hzTermDictBound = true;
    document.addEventListener("click", (e) => {
      const trig = e.target && typeof e.target.closest === "function" ? e.target.closest("[data-hz-term]") : null;
      if (trig) {
        e.preventDefault();
        e.stopPropagation();
        openTermPopover(trig.getAttribute("data-hz-term"), trig);
        return;
      }
      if (_hzTermPopEl && !_hzTermPopEl.contains(e.target)) closeTermPopover();
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && _hzTermPopEl) {
        if (window.HaoziModalManager && typeof window.HaoziModalManager.closeTop === "function") return;
        closeTermPopover();
        if (typeof e.stopImmediatePropagation === "function") e.stopImmediatePropagation();
      }
    });
  }

  if (typeof window !== "undefined") {
    window.HaoziTermDict = Object.freeze({
      terms: HZ_TERM_DICT,
      get: (k) => HZ_TERM_DICT[String(k || "").trim()] || null,
      badgeHtml: termBadgeHtml,
      open: openTermPopover,
      close: closeTermPopover,
    });
  }

  function bindV17EmptyCtas(container) {
    if (!container) return;
    container.querySelectorAll("[data-v17-cta]").forEach((btn) => {
      btn.onclick = () => {
        const act = btn.getAttribute("data-v17-cta");
        if (act === "go_today") {
          const nav = document.getElementById("navAutopilotBtn");
          if (nav) nav.click();
          else if (typeof window.__v1022SetPage === "function") window.__v1022SetPage("autopilot");
        } else if (act === "import_csv") {
          if (typeof window.__v1010OpenCsvImportModal === "function") window.__v1010OpenCsvImportModal();
          else showMsg("交割单导入", "请在右上角工具箱中打开「交割单成交对比」", "info");
        } else if (act === "add_alert") {
          openAlertRulesDrawer();
        } else if (act === "quick_buy") {
          openQuickTradeModal({ side: "buy" });
        }
      };
    });
  }

  async function v15RequestJsonWithCsrf(url, method, bodyObj, timeoutMs) {
    const meth = String(method || "POST").toUpperCase();
    const ms = Math.max(1000, Number(timeoutMs) || 12000);
    const doReq = async (forceCsrf) => {
      const tok = typeof window.__v1020GetCsrfToken === "function"
        ? await window.__v1020GetCsrfToken(Boolean(forceCsrf)) : "";
      const headers = {};
      if (bodyObj !== undefined && bodyObj !== null) headers["Content-Type"] = "application/json";
      if (tok) headers["X-Haozi-CSRF"] = tok;
      const ctrl = typeof AbortController === "function" ? new AbortController() : null;
      let timedOut = false;
      const timer = ctrl ? setTimeout(() => { timedOut = true; try { ctrl.abort(); } catch (_) {} }, ms) : null;
      try {
        const opts = { method: meth, cache: "no-store", headers, signal: ctrl ? ctrl.signal : undefined };
        if (bodyObj !== undefined && bodyObj !== null && meth !== "GET" && meth !== "HEAD") {
          opts.body = JSON.stringify(bodyObj);
        }
        return await fetch(url, opts);
      } catch (err) {
        if (timedOut || (err && err.name === "AbortError")) {
          throw new Error(`请求超时（${Math.max(1, Math.round(ms / 1000))}秒），请检查本地服务或点击重试`);
        }
        throw err;
      } finally {
        if (timer) clearTimeout(timer);
      }
    };
    let resp = await doReq(false);
    if (resp && resp.status === 403 && typeof window.__v1020GetCsrfToken === "function") {
      resp = await doReq(true);
    }
    if (!resp || !resp.ok) {
      let errMsg = `数据获取失败，请稍后重试 (${(resp && resp.status) || "网络异常"})`;
      try {
        const ej = resp ? await resp.json() : null;
        if (ej && ej.error) errMsg = String(ej.error);
      } catch (_) {}
      const err = new Error(errMsg);
      err.status = resp ? resp.status : 0;
      throw err;
    }
    try { return await resp.json(); } catch (_) { return { ok: true }; }
  }

  function buildNavBenchmarkChartHtml(rawSeries) {
    const list = (Array.isArray(rawSeries) ? rawSeries : []).filter((pt) => pt && typeof pt === "object" && String(pt.date || "").trim());
    if (list.length < 2) {
      return `<div class="v16-nav-empty">暂无多日净值记录（累计 ≥ 2 个交易日收盘记录后，自动绘制账户与沪深300走势对比）</div>`;
    }
    const sorted = list.slice().sort((a, b) => String(a.date || "").localeCompare(String(b.date || "")));
    let baseEq = null;
    let baseBench = null;
    for (const pt of sorted) {
      const eq = Number(pt.total_equity);
      if (baseEq === null && Number.isFinite(eq) && eq > 0) baseEq = eq;
      const bh = Number(pt.bench_hs300 ?? pt.hs300);
      if (baseBench === null && Number.isFinite(bh) && bh > 0) baseBench = bh;
    }
    const pts = [];
    for (const pt of sorted) {
      let acctRet = null;
      const preAcct = pt.nav_pct ?? pt.nav_return_pct ?? pt.return_pct ?? pt.account_return_pct;
      if (preAcct !== null && preAcct !== undefined && preAcct !== "" && Number.isFinite(Number(preAcct))) {
        acctRet = Number(preAcct);
      } else {
        const eq = Number(pt.total_equity);
        if (Number.isFinite(eq) && eq > 0 && baseEq && baseEq > 0) {
          acctRet = ((eq / baseEq) - 1) * 100;
        }
      }
      if (acctRet === null || !Number.isFinite(acctRet)) continue;
      let benchRet = null;
      const preBench = pt.bench_hs300_pct ?? pt.bench_cyb_pct ?? pt.hs300_return_pct ?? pt.bench_hs300_return_pct ?? pt.bench_return_pct ?? pt.benchmark_return_pct;
      if (preBench !== null && preBench !== undefined && preBench !== "" && Number.isFinite(Number(preBench))) {
        benchRet = Number(preBench);
      } else {
        const bh = Number(pt.bench_hs300 ?? pt.hs300);
        if (Number.isFinite(bh) && bh > 0 && baseBench && baseBench > 0) {
          benchRet = ((bh / baseBench) - 1) * 100;
        }
      }
      pts.push({ date: String(pt.date || "").slice(0, 10), acct: acctRet, bench: benchRet });
    }
    if (pts.length < 2) {
      return `<div class="v16-nav-empty">暂无多日净值记录（累计 ≥ 2 个交易日收盘记录后，自动绘制账户与沪深300走势对比）</div>`;
    }

    const vals = [0];
    pts.forEach((p) => {
      if (p.acct !== null && Number.isFinite(p.acct)) vals.push(p.acct);
      if (p.bench !== null && Number.isFinite(p.bench)) vals.push(p.bench);
    });
    const finiteVals = vals.filter((v) => Number.isFinite(v));
    let minV = finiteVals.length ? Math.min(...finiteVals) : -1;
    let maxV = finiteVals.length ? Math.max(...finiteVals) : 1;
    if (Math.abs(maxV - minV) < 0.2) {
      minV -= 1;
      maxV += 1;
    } else {
      const pad = (maxV - minV) * 0.12;
      minV -= pad;
      maxV += pad;
    }
    const W = 600, H = 148, padL = 8, padR = 8, padT = 12, padB = 12;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;
    const xOf = (i) => padL + (pts.length > 1 ? (i / (pts.length - 1)) * plotW : 0);
    const yOf = (v) => padT + ((maxV - v) / (maxV - minV)) * plotH;

    const acctPoints = pts.map((p, i) => (Number.isFinite(p.acct) ? `${xOf(i).toFixed(1)},${yOf(p.acct).toFixed(1)}` : null)).filter(Boolean).join(" ");
    const benchPairs = pts
      .map((p, i) => (p.bench !== null && Number.isFinite(p.bench) ? `${xOf(i).toFixed(1)},${yOf(p.bench).toFixed(1)}` : null))
      .filter(Boolean);
    const hasBench = benchPairs.length >= 2;
    const zeroY = yOf(0).toFixed(1);
    const lastPt = pts[pts.length - 1];
    const firstDate = pts[0].date;
    const lastDate = lastPt.date;
    const acctColor = lastPt.acct >= 0 ? "var(--up, #ef4444)" : "var(--down, #10b981)";
    const lastBenchPt = hasBench ? [...pts].reverse().find((p) => p.bench !== null && Number.isFinite(p.bench)) : null;
    const alpha = lastBenchPt ? (lastPt.acct - lastBenchPt.bench) : null;

    return `
      <div class="v16-nav-legend">
        <div class="v16-nav-legend-items">
          <span class="v16-leg-dot"><i class="v16-leg-swatch" style="background:${acctColor}"></i>账户收益 <b class="${udCls(lastPt.acct)}">${fmtPct(lastPt.acct)}</b></span>
          ${lastBenchPt ? `<span class="v16-leg-dot"><i class="v16-leg-swatch is-bench"></i>沪深300 <b class="${udCls(lastBenchPt.bench)}">${fmtPct(lastBenchPt.bench)}</b></span>` : `<span class="v16-leg-dot"><i class="v16-leg-swatch is-bench"></i>沪深300基准（待同步）</span>`}
          ${alpha !== null ? `<span class="v16-leg-dot">超额 <b class="${udCls(alpha)}">${fmtPct(alpha)}</b></span>` : ""}
        </div>
        <span>${esc(firstDate)} ~ ${esc(lastDate)}（${pts.length}日）</span>
      </div>
      <div class="v16-nav-svg-wrap">
        <svg class="v16-nav-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="账户日频收益率与沪深300基准对比曲线">
          <line x1="${padL}" y1="${zeroY}" x2="${W - padR}" y2="${zeroY}" stroke="var(--line, #475569)" stroke-width="1" stroke-dasharray="3 3" vector-effect="non-scaling-stroke" />
          ${hasBench ? `<polyline class="v16-nav-line-bench" points="${benchPairs.join(" ")}" fill="none" stroke="var(--muted, #94a3b8)" stroke-width="1.6" stroke-dasharray="5 4" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke" />` : ""}
          <polyline class="v16-nav-line-acct" points="${acctPoints}" fill="none" stroke="${acctColor}" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke" />
        </svg>
        <div class="v16-nav-axis-row">
          <span>低 ${fmtPct(minV)}</span>
          <span>0.0% 基准线</span>
          <span>高 ${fmtPct(maxV)}</span>
        </div>
      </div>`;
  }

  function buildPortfolioDiagnosticsHtml(rawDiag, posCount) {
    const diag = rawDiag && typeof rawDiag === "object" ? rawDiag : {};
    const rawInd = diag.sector_breakdown || diag.industry_weights || diag.sector_weights || diag.industries || diag.sectors || diag.industry_distribution || null;
    let indList = [];
    if (Array.isArray(rawInd)) {
      indList = rawInd.map((x) => {
        if (!x || typeof x !== "object") return null;
        const name = String(x.sector || x.industry || x.name || x.label || "").trim();
        if (!name) return null;
        const pctRaw = x.weight_pct ?? x.pct ?? x.share_pct;
        const ratioRaw = x.weight ?? x.ratio;
        let pct = NaN;
        if (pctRaw !== undefined && pctRaw !== null && pctRaw !== "") pct = Number(pctRaw);
        else if (ratioRaw !== undefined && ratioRaw !== null && ratioRaw !== "") pct = Number(ratioRaw);
        if (!Number.isFinite(pct) || pct < 0) return null;
        return { name, pct, isRatio: (pctRaw === undefined || pctRaw === null || pctRaw === "") };
      }).filter(Boolean);
    } else if (rawInd && typeof rawInd === "object") {
      indList = Object.entries(rawInd).map(([k, v]) => {
        const name = String(k || "").trim();
        const pct = Number(v);
        if (!name || !Number.isFinite(pct) || pct < 0) return null;
        return { name, pct, isRatio: true };
      }).filter(Boolean);
    }
    if (indList.length) {
      const maxRaw = Math.max(...indList.map((x) => x.pct));
      const allRatio = indList.every((x) => x.isRatio) && maxRaw <= 1.0001;
      if (allRatio) indList = indList.map((x) => ({ name: x.name, pct: x.pct * 100 }));
      indList.sort((a, b) => b.pct - a.pct);
      indList = indList.slice(0, 4);
    }

    const rawPairs = Array.isArray(diag.high_corr_pairs) ? diag.high_corr_pairs
      : (Array.isArray(diag.corr_pairs) ? diag.corr_pairs : []);
    const pairs = rawPairs.map((p) => {
      if (!p || typeof p !== "object") return null;
      const pairArr = Array.isArray(p.pair) ? p.pair : null;
      const a = String(p.name_a || p.stock_a || p.left_name || p.a || (pairArr && pairArr[0]) || p.code_a || "").trim();
      const b = String(p.name_b || p.stock_b || p.right_name || p.b || (pairArr && pairArr[1]) || p.code_b || "").trim();
      const corr = Number(p.corr ?? p.correlation ?? p.value ?? p.r);
      if (!a || !b || !Number.isFinite(corr)) return null;
      return { a, b, corr };
    }).filter(Boolean);

    if (!indList.length && !pairs.length) {
      return `<div class="v16-diag-block"><div class="v16-corr-calm">暂无行业归因与持仓相关性诊断数据（持有多只标的时自动评估集中度与相关性）</div></div>`;
    }

    const hasOverweight = indList.some((x) => x.pct > 40);
    const indHtml = indList.length ? `
      <div>
        <div class="v16-diag-title">
          <span>行业分布 Top ${indList.length}</span>
          ${hasOverweight ? `<span class="v16-overweight-tag">单行业超 40% 偏重提醒</span>` : `<span>单行业上限参考 40%</span>`}
        </div>
        <div class="v16-ind-bar-list" style="margin-top:6px;">
          ${indList.map((it) => {
            const pctClamped = Math.max(0, Math.min(100, it.pct));
            const isOver = it.pct > 40;
            return `
              <div class="v16-ind-row ${isOver ? "is-overweight" : ""}">
                <div class="v16-ind-head">
                  <span class="v16-ind-name" title="${esc(it.name)}">${esc(it.name)}${isOver ? `<span class="v16-overweight-tag">偏重</span>` : ""}</span>
                  <span class="v16-ind-pct">${it.pct.toFixed(1)}%</span>
                </div>
                <div class="v16-ind-track"><div class="v16-ind-fill" style="width:${pctClamped.toFixed(1)}%"></div></div>
              </div>`;
          }).join("")}
        </div>
      </div>` : "";

    const corrHtml = pairs.length ? `
      <div class="v16-corr-wrap">
        <span class="v16-diag-title" style="margin-right:4px;">高相关持仓对${termBadgeHtml("相关度")}</span>
        ${pairs.map((p) => `<span class="v16-corr-pill">⚡ ${esc(p.a)} × ${esc(p.b)} 相关度 ${p.corr.toFixed(2)}</span>`).join("")}
      </div>` : (posCount >= 2 ? `<div class="v16-corr-calm">持仓间暂无高相关性重叠，组合分散度良好 ${termBadgeHtml("相关度")}</div>` : "");

    return `<div class="v16-diag-block">${indHtml}${corrHtml}</div>`;
  }

  function buildConflictBadgeHtml(cw) {
    if (!cw) return "";
    const list = Array.isArray(cw) ? cw : [cw];
    const chips = list.map((item) => {
      if (!item) return "";
      if (typeof item === "string") {
        const txt = item.trim();
        return txt ? `<span class="v16-conflict-badge" title="${esc(txt)}">⚠ ${esc(txt)}</span>` : "";
      }
      if (typeof item === "object") {
        const lbl = String(item.label || item.title || item.tag || item.short || item.message || item.reason || item.type || "").trim();
        const tip = String(item.detail || item.reason || item.message || lbl).trim();
        return lbl ? `<span class="v16-conflict-badge" title="${esc(tip)}">⚠ ${esc(lbl)}</span>` : "";
      }
      return "";
    }).filter(Boolean);
    return chips.join("");
  }

  function buildAtrSizingHtml(sizing, refPx, secid) {
    if (!sizing) return "";
    if (typeof sizing === "string") {
      const txt = sizing.trim();
      return txt ? `<div class="v16-atr-sizing-row" aria-label="只读风险预算参考"><span class="v16-atr-tag">只读</span><span>${esc(txt)}</span></div>` : "";
    }
    if (typeof sizing !== "object") return "";
    const isCrypto = /^crypto\./i.test(String(secid || sizing.secid || "")) || Boolean(sizing.is_crypto) || (Number(sizing.lot_size) > 0 && Number(sizing.lot_size) < 1);
    const riskPctRaw = sizing.risk_pct ?? sizing.risk_budget_pct;
    let riskPctNum = 1;
    if (riskPctRaw !== undefined && riskPctRaw !== null && riskPctRaw !== "" && Number.isFinite(Number(riskPctRaw))) {
      riskPctNum = Number(riskPctRaw);
      if (riskPctNum > 0 && riskPctNum <= 1) riskPctNum *= 100;
    }
    const riskPctStr = Math.abs(riskPctNum - Math.round(riskPctNum)) < 1e-6 ? `${Math.round(riskPctNum)}%` : `${riskPctNum.toFixed(1)}%`;
    const sharesRaw = sizing.suggested_shares ?? sizing.shares ?? sizing.qty ?? sizing.risk_shares;
    const shares = (sharesRaw !== undefined && sharesRaw !== null && sharesRaw !== "" && Number.isFinite(Number(sharesRaw)))
      ? (isCrypto ? Math.max(0, Math.floor(Number(sharesRaw) * 10000 + 1e-9) / 10000) : Math.max(0, Math.round(Number(sharesRaw))))
      : 0;
    const amtRaw = sizing.est_cost_cny ?? sizing.est_amount ?? sizing.amount ?? sizing.position_value ?? sizing.est_cost;
    const amt = (amtRaw !== undefined && amtRaw !== null && amtRaw !== "" && Number.isFinite(Number(amtRaw))) ? Number(amtRaw) : (shares > 0 && refPx > 0 ? shares * refPx : 0);
    const amtWan = (sizing.est_amount_wan !== undefined && sizing.est_amount_wan !== null && sizing.est_amount_wan !== "" && Number.isFinite(Number(sizing.est_amount_wan)))
      ? Number(sizing.est_amount_wan) : (amt / 10000);
    const riskCnyRaw = sizing.risk_budget_cny ?? sizing.risk_amount ?? sizing.risk_cny ?? sizing.max_loss ?? sizing.single_risk_cny;
    const riskCny = (riskCnyRaw !== undefined && riskCnyRaw !== null && riskCnyRaw !== "" && Number.isFinite(Number(riskCnyRaw))) ? Math.max(0, Math.round(Number(riskCnyRaw))) : 0;

    if (shares <= 0) {
      const note = String(sizing.note || sizing.label || sizing.summary || "").trim();
      return note ? `<div class="v16-atr-sizing-row" aria-label="只读风险预算参考"><span class="v16-atr-tag">只读</span><span>${esc(note)}</span></div>` : "";
    }
    const sharesStr = isCrypto ? Number(shares.toFixed(4)).toString() : shares.toLocaleString("zh-CN");
    const unitStr = isCrypto ? "枚" : "股";
    const text = `${riskPctStr}风险预算参考：约 ${sharesStr} ${unitStr}（≈¥${amtWan.toFixed(1)}万，单笔风控 ¥${riskCny.toLocaleString("zh-CN")}）`;
    return `<div class="v16-atr-sizing-row" aria-label="只读风险预算参考"><span class="v16-atr-tag">波动风控${termBadgeHtml("ATR")}</span><span>${esc(text)}</span></div>`;
  }

  const V16_ALERT_COND_DEFS = [
    { value: "price_above", label: "突破价", unit: "元", placeholder: "如 185.50", aliases: ["breakout", "above", "price_up", "突破价"] },
    { value: "price_below", label: "跌破价", unit: "元", placeholder: "如 160.00", aliases: ["breakdown", "below", "price_down", "跌破价"] },
    { value: "ma20_pullback", label: "回踩MA20", unit: "% 偏离", placeholder: "如 1.0", aliases: ["pullback_ma20", "ma20", "回踩MA20"] },
    { value: "ma60_pullback", label: "回踩MA60", unit: "% 偏离", placeholder: "如 1.5", aliases: ["pullback_ma60", "ma60", "回踩MA60"] },
    { value: "vol_surge", label: "放量异动", unit: "倍量比", placeholder: "如 2.0", aliases: ["volume_surge", "volume", "放量异动"] },
    { value: "pct_change_above", label: "涨幅达标", unit: "% 涨幅", placeholder: "如 5.0", aliases: ["pct_up", "pct_above", "change_up", "surge_above", "涨幅达标"] },
    { value: "intraday_drop", label: "盘中急跌", unit: "% 跌幅", placeholder: "如 4.0 或 -5.0", aliases: ["rapid_drop", "flash_drop", "pct_down", "盘中急跌"] },
  ];

  function getAlertCondMeta(typeRaw) {
    const t = String(typeRaw || "").trim();
    const low = t.toLowerCase();
    for (const d of V16_ALERT_COND_DEFS) {
      if (d.value === low || d.label === t || d.aliases.includes(low) || d.aliases.includes(t)) return d;
    }
    return { value: t || "custom", label: t || "自定义条件", unit: "", placeholder: "输入阈值" };
  }

  function openAlertRulesDrawer(preset) {
    ensureV16Styles();
    const old = document.getElementById("v15AlertRulesDrawerBackdrop");
    if (old) { if (typeof old.__v15Close === "function") old.__v15Close(); else old.remove(); }
    const prevFocus = typeof document !== "undefined" ? document.activeElement : null;
    const p = preset && typeof preset === "object" ? preset : {};
    const bd = document.createElement("div");
    bd.id = "v15AlertRulesDrawerBackdrop";
    const _closeOnRoute = () => { if (bd.isConnected) { if (typeof bd.__v15Close === "function") bd.__v15Close(); else bd.remove(); } window.removeEventListener("haozi:pagechange", _closeOnRoute); window.removeEventListener("hashchange", _closeOnRoute); };
    window.addEventListener("haozi:pagechange", _closeOnRoute);
    window.addEventListener("hashchange", _closeOnRoute);
    bd.className = "v15-drawer-backdrop";
    bd.innerHTML = `
      <aside class="v15-drawer v16-alerts-drawer" role="dialog" aria-modal="true" aria-label="自定义条件预警管理">
        <div class="v15-drawer-head">
          <strong>条件预警规则管理</strong>
          <button type="button" class="icon-btn small" id="v16AlertCloseBtn" aria-label="关闭">✕</button>
        </div>
        <div class="v15-drawer-sec">
          <h4>添加新预警规则</h4>
          <form class="v16-alert-form" id="v16AlertAddForm">
            <div class="v16-alert-grid">
              <label class="v16-alert-field">标的代码
                <input id="v16AlertCode" type="text" value="${esc(p.secid || p.code || "")}" placeholder="如 300750 或 1.600519" autocomplete="off">
              </label>
              <label class="v16-alert-field">条件类型
                <select id="v16AlertType">
                  ${V16_ALERT_COND_DEFS.map((d) => `<option value="${esc(d.value)}">${esc(d.label)}</option>`).join("")}
                </select>
              </label>
            </div>
            <div class="v16-alert-grid">
              <label class="v16-alert-field"><span id="v16AlertThreshLbl">阈值（元）</span>
                <input id="v16AlertThreshold" type="number" step="any" placeholder="如 185.50">
              </label>
              <label class="v16-alert-field">备注名称（选填）
                <input id="v16AlertName" type="text" value="${esc(p.name || "")}" placeholder="如 宁德时代" autocomplete="off">
              </label>
            </div>
            <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:2px;">
              <button type="submit" class="v15-btn-primary" id="v16AlertSubmitBtn">+ 添加预警</button>
            </div>
          </form>
        </div>
        <div class="v15-drawer-sec" style="flex:1;">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
            <h4 id="v16AlertListTitle">已有条件预警</h4>
            <button type="button" class="v15-btn-ghost" id="v16AlertRefreshBtn">刷新</button>
          </div>
          <div class="v16-alert-list" id="v16AlertRulesList">
            <div class="v16-nav-empty">正在读取条件预警规则…</div>
          </div>
        </div>
      </aside>`;
    document.body.appendChild(bd);

    let closed = false;
    const close = () => {
      if (closed) return;
      closed = true;
      window.removeEventListener("haozi:pagechange", _closeOnRoute);
      window.removeEventListener("hashchange", _closeOnRoute);
      bd.remove();
      syncInert();
      try { if (prevFocus && typeof prevFocus.focus === "function") prevFocus.focus(); } catch (_) {}
    };
    bd.__v15Close = close;
    syncInert();
    bd.addEventListener("click", (e) => { if (e.target === bd) close(); });
    const closeBtn = bd.querySelector("#v16AlertCloseBtn");
    if (closeBtn) closeBtn.onclick = close;

    const typeSel = bd.querySelector("#v16AlertType");
    const threshLbl = bd.querySelector("#v16AlertThreshLbl");
    const threshIn = bd.querySelector("#v16AlertThreshold");
    const syncCondHint = () => {
      const meta = getAlertCondMeta(typeSel ? typeSel.value : "price_above");
      if (threshLbl) threshLbl.textContent = meta.unit ? `阈值（${meta.unit}）` : "阈值";
      if (threshIn) threshIn.placeholder = meta.placeholder || "输入阈值";
    };
    if (typeSel) typeSel.onchange = syncCondHint;
    syncCondHint();

    const listEl = bd.querySelector("#v16AlertRulesList");
    const titleEl = bd.querySelector("#v16AlertListTitle");

    const renderRulesList = (rules) => {
      if (closed || !listEl) return;
      const arr = (Array.isArray(rules) ? rules : []).filter((r) => r && typeof r === "object");
      if (titleEl) titleEl.textContent = `已有条件预警（${arr.length} 条）`;
      if (!arr.length) {
        listEl.innerHTML = `<div class="v16-nav-empty">暂未配置条件预警规则，可在上方添加价格突破、回踩均线或放量异动提醒。<div class="v17-empty-cta"><button type="button" class="v15-btn-primary" id="v17EmptyAddAlertCta">添加第一条预警</button></div></div>`;
        const cta = listEl.querySelector("#v17EmptyAddAlertCta");
        if (cta) cta.onclick = () => { const codeEl = bd.querySelector("#v16AlertCode"); if (codeEl) { codeEl.focus(); codeEl.scrollIntoView?.({ behavior: "smooth", block: "center" }); } };
        return;
      }
      listEl.innerHTML = arr.map((r, idx) => {
        const rid = String(r.id ?? r.rule_id ?? idx);
        const code = String(r.secid || r.code || "").trim();
        const name = String(r.name || code || "未命名标的").trim();
        const condMeta = getAlertCondMeta(r.condition || r.condition_type || r.type);
        const condLabel = String(r.condition_label || condMeta.label || "条件预警");
        const enabled = r.enabled !== false && r.active !== false && String(r.status || "").toLowerCase() !== "paused";
        const thVal = r.threshold ?? r.value ?? r.target;
        const thStr = (thVal !== undefined && thVal !== null && thVal !== "" && Number.isFinite(Number(thVal)))
          ? `${Number(thVal)}${condMeta.unit ? ` ${condMeta.unit.split(" ")[0]}` : ""}`
          : String(thVal || "--");
        return `
          <div class="v16-alert-rule-item ${enabled ? "" : "is-disabled"}" data-rule-id="${esc(rid)}">
            <div class="v16-alert-rule-main">
              <div class="v16-alert-rule-head">
                <strong>${esc(name)}</strong>
                ${code && code !== name ? `<span class="v15-code">${esc(code)}</span>` : ""}
                <span class="v16-alert-status ${enabled ? "" : "is-off"}">${enabled ? "启用中" : "已暂停"}</span>
              </div>
              <div class="v16-alert-rule-meta">${esc(condLabel)} · 阈值 <b>${esc(thStr)}</b></div>
            </div>
            <div class="v16-alert-ops">
              <button type="button" class="v15-btn-sm" data-alert-toggle="${esc(rid)}" data-next-enabled="${enabled ? "0" : "1"}">${enabled ? "暂停" : "启用"}</button>
              <button type="button" class="v15-btn-ghost" data-alert-del="${esc(rid)}">删除</button>
            </div>
          </div>`;
      }).join("");

      listEl.querySelectorAll("[data-alert-toggle]").forEach((btn) => {
        btn.onclick = async () => {
          if (btn.disabled) return;
          const rid = btn.dataset.alertToggle;
          const nextEn = btn.dataset.nextEnabled === "1";
          btn.disabled = true;
          try {
            try {
              await v15RequestJsonWithCsrf("/api/alerts/rules", "POST", { action: "toggle", id: rid, rule_id: rid, enabled: nextEn }, 10000);
            } catch (e1) {
              if (e1 && (e1.status === 404 || e1.status === 405)) {
                await v15RequestJsonWithCsrf(`/api/alerts/rules/${encodeURIComponent(rid)}`, "PATCH", { enabled: nextEn }, 10000);
              } else {
                throw e1;
              }
            }
            showMsg("规则已更新", nextEn ? "已重新启用该预警规则" : "已暂停该预警规则", "success");
            await loadRules();
            try { window.HaoziEventBus?.emit?.("alerts:changed", { source: "drawer" }); } catch (_) {}
          } catch (err) {
            showMsg("操作失败", (err && err.message) || "请稍后重试", "error");
            btn.disabled = false;
          }
        };
      });

      listEl.querySelectorAll("[data-alert-del]").forEach((btn) => {
        btn.onclick = async () => {
          if (btn.disabled) return;
          const rid = btn.dataset.alertDel;
          btn.disabled = true;
          try {
            try {
              await v15RequestJsonWithCsrf(`/api/alerts/rules/${encodeURIComponent(rid)}`, "DELETE", null, 10000);
            } catch (e1) {
              if (e1 && (e1.status === 404 || e1.status === 405)) {
                await v15RequestJsonWithCsrf("/api/alerts/rules", "POST", { action: "delete", id: rid, rule_id: rid }, 10000);
              } else {
                throw e1;
              }
            }
            showMsg("已删除", "条件预警规则已移除", "success");
            await loadRules();
            try { window.HaoziEventBus?.emit?.("alerts:changed", { source: "drawer" }); } catch (_) {}
          } catch (err) {
            showMsg("删除失败", (err && err.message) || "请稍后重试", "error");
            btn.disabled = false;
          }
        };
      });
    };

    const loadRules = async () => {
      if (closed || !listEl) return;
      try {
        const res = await v15FetchJson("/api/alerts/rules", { cache: "no-store" }, 10000);
        if (closed) return;
        const rules = Array.isArray(res) ? res : (Array.isArray(res && res.rules) ? res.rules : (Array.isArray(res && res.items) ? res.items : []));
        window.HaoziPlainUx?.syncQuickAlertRules?.(rules);
        renderRulesList(rules);
      } catch (err) {
        if (closed || !listEl) return;
        listEl.innerHTML = `<div class="v16-nav-empty">预警规则加载失败：${esc((err && err.message) || "请稍后重试")} <button type="button" class="v15-btn-sm" id="v16AlertRetryBtn">重试</button></div>`;
        const rb = listEl.querySelector("#v16AlertRetryBtn");
        if (rb) rb.onclick = () => loadRules();
      }
    };

    const refBtn = bd.querySelector("#v16AlertRefreshBtn");
    if (refBtn) refBtn.onclick = () => loadRules();

    const form = bd.querySelector("#v16AlertAddForm");
    const subBtn = bd.querySelector("#v16AlertSubmitBtn");
    if (form) {
      form.onsubmit = async (ev) => {
        ev.preventDefault();
        if (subBtn && subBtn.disabled) return;
        const rawCode = String((bd.querySelector("#v16AlertCode") && bd.querySelector("#v16AlertCode").value) || "").trim();
        const normSecid = v23NormSecid(rawCode);
        const code = normSecid || rawCode;
        const condType = String((typeSel && typeSel.value) || "price_above").trim();
        const threshRaw = String((threshIn && threshIn.value) || "").trim();
        const rawThreshold = Number(threshRaw);
        const isDropCond = condType === "intraday_drop";
        const threshold = (isDropCond && Number.isFinite(rawThreshold)) ? Math.abs(rawThreshold) : rawThreshold;
        const name = String((bd.querySelector("#v16AlertName") && bd.querySelector("#v16AlertName").value) || "").trim();
        if (!code) {
          showMsg("请检查输入", "请填写有效的标的代码（如 300750 或 1.600519）", "warn");
          return;
        }
        if (threshRaw === "" || !Number.isFinite(rawThreshold) || (isDropCond ? rawThreshold === 0 : rawThreshold <= 0)) {
          showMsg("请检查输入", isDropCond ? "请填写非 0 的有效跌幅阈值（如 5 或 -5）" : "请填写大于 0 的有效触发阈值", "warn");
          return;
        }
        if (subBtn) { subBtn.disabled = true; subBtn.textContent = "保存中…"; }
        try {
          const condMeta = getAlertCondMeta(condType);
          await v15RequestJsonWithCsrf("/api/alerts/rules", "POST", {
            action: "add",
            secid: code,
            code: normCodeKey(code) || code,
            name: name || code,
            condition: condType,
            condition_type: condType,
            condition_label: condMeta.label,
            threshold,
            enabled: true,
          }, 10000);
          if (threshIn) threshIn.value = "";
          showMsg("预警已添加", `${name || code} · ${condMeta.label}（${threshold}）已生效`, "success");
          try { window.HaoziEventBus?.emit?.("alerts:changed", { source: "drawer" }); } catch (_) {}
          await loadRules();
        } catch (err) {
          showMsg("添加失败", (err && err.message) || "请检查代码与阈值后重试", "error");
        } finally {
          if (subBtn) { subBtn.disabled = false; subBtn.textContent = "+ 添加预警"; }
        }
      };
    }

    setTimeout(() => { try { bd.querySelector("#v16AlertCode")?.focus(); } catch (_) {} }, 10);
    loadRules();
    return { close, loadRules };
  }

  function openGuideDrawer() {
    const old = document.getElementById("v15GuideDrawerBackdrop");
    if (old) { if (typeof old.__v15Close === "function") old.__v15Close(); else old.remove(); }
    const prevFocus = document.activeElement;
    const bd = document.createElement("div");
    bd.id = "v15GuideDrawerBackdrop";
    bd.className = "v15-drawer-backdrop";
    bd.innerHTML = `
      <aside class="v15-drawer" role="dialog" aria-modal="true" aria-label="策略说明">
        <div class="v15-drawer-head">
          <strong>策略说明 · 一分钟看懂怎么用</strong>
          <button type="button" class="icon-btn small" id="v15GuideClose" aria-label="关闭">✕</button>
        </div>
        <div class="v15-drawer-sec">
          <h4>三步闭环：今日 → 行情 → 持仓</h4>
          <div>1. <b>今日</b>：先选配置模式（方案1 全仓国债泊车 / 方案2 75/25 稳健杠铃），查看趋势精选买卖与防御 ETF 现金管理建议，一键记入持仓。</div>
          <div>2. <b>行情</b>：搜任意股票或 ETF，查看个股趋势买卖点、K 线止损线与筹码分布，顺手点「+ 记买入」。</div>
          <div>3. <b>持仓</b>：自动算好每只标的的止损线与 +12% / +18% 保本 / +25% 止盈进度，盘中自动盯盘提醒。</div><div class="v17-term-strip">${Object.keys(HZ_TERM_DICT).map((k) => `<span class="v17-term-chip">${esc(k)}${termBadgeHtml(k)}</span>`).join("")}</div>
        </div>
        <div class="v15-drawer-sec">
          <h4>趋势精选 + 稳健防御模式</h4>
          <div>• <b>双核驭波（默认主力）</b>：按主板与双创分轨跟踪趋势，结合大盘强弱与近期波动自动控仓（45%~100%）。</div>
          <div>• <b>磐石稳趋（稳健共振）</b>：MA20 顺势防追高 + 分批锁利（主板 +18% / 双创 +30%）+ 分轨硬底止损（主板 -7% / 双创 -8.5%）+ 大盘 3 日走弱保护（浮盈≥15%豁免）。</div>
          <div>• <b>方案 1（国债现金管理）</b>：趋势策略主攻，空仓与防御期闲置资金自动转入十年国债ETF（511260）平滑波动。</div>
          <div>• <b>方案 2（75/25 稳健杠铃）</b>：75% 进攻主仓（含国债泊车）+ 25% 永固压舱石（12.5% 十年国债 511260 + 12.5% 黄金 518880），7年实测回撤严控 -18.3%。</div>
        </div>
        <div class="v15-drawer-sec">
          <h4>风控纪律说明</h4>
          <div>• <b>自动止损线</b>：买入后自动按成本与最高价动态计算防守线，跌破红灯提醒。</div>
          <div>• <b>+18% 锁保本</b>：浮盈达 18% 后可一键将止损上移至成本上方 1.2%，保住本金和手续费。</div>
          <div>• <b>总亏损上限（-12%）</b>：账户自高点回撤接近 -12% 时自动触发减仓防守提醒。</div>
        </div>
      </aside>`;
    document.body.appendChild(bd);
    const close = () => {
      bd.remove();
      syncInert();
      try { if (prevFocus && typeof prevFocus.focus === "function") prevFocus.focus(); } catch (_) {}
    };
    bd.__v15Close = close;
    syncInert();
    bd.addEventListener("click", (e) => { if (e.target === bd) close(); });
    bd.querySelector("#v15GuideClose").onclick = close;
    setTimeout(() => { try { bd.querySelector("#v15GuideClose")?.focus(); } catch (_) {} }, 10);
  }

  function jumpToQuote(secid, name, u1Ctx) {
    let s = String(secid || "").trim();
    if (!s) return;
    if (/^sh(\d{6})$/i.test(s)) s = `1.${s.slice(2)}`;
    else if (/^sz(\d{6})$/i.test(s)) s = `0.${s.slice(2)}`;
    else if (/^\d{6}$/.test(s)) s = (/^[569]/.test(s) ? `1.${s}` : `0.${s}`);
    window.__hzU1DrillCtx = (u1Ctx && typeof u1Ctx === "object")
      ? Object.assign({}, u1Ctx, { secid: s, code: normCodeKey(s), name: name || u1Ctx.name || "" })
      : null;
    const navBtn = document.getElementById("navAnalysisBtn");
    if (navBtn) navBtn.click();
    if (typeof window.__haoziSelectSymbol === "function") {
      window.__haoziSelectSymbol(s, name);
    } else if (typeof window.selectSecurity === "function") {
      window.selectSecurity(s);
    }
  }


  /* ---------- v26.3 U1 双轨配置模式引擎（方案1 全仓国债泊车 / 方案2 75/25 稳健杠铃） ---------- */
  const HZ_ALLOC_KEY = "hz_u1_alloc_mode";
  const HZ_ALLOC_META = {
    cash_sweep: {
      id: "cash_sweep",
      shortTitle: "空仓现金管理",
      sub: "全仓优选个股，空仓期闲置资金自动转入短债/货基",
      bench: "默认开启 · 股票信号不变，空仓期自动计息",
      eqScale: 1.0,
      permBondPct: 0.0,
      permGoldPct: 0.0,
    },
    barbell_75_25: {
      id: "barbell_75_25",
      shortTitle: "股债黄金稳健配置",
      sub: "75% 优选个股 + 25% 国债与黄金常驻底仓",
      bench: "侧重控制回撤 · 适合稳健型账户",
      eqScale: 0.75,
      permBondPct: 12.5,
      permGoldPct: 12.5,
    },
  };
  function hzNormAllocMode(v) {
    const s = String(v || "").trim().toLowerCase();
    return s === "barbell_75_25" ? "barbell_75_25" : "cash_sweep";
  }
  function hzGetAllocMode() {
    try { return hzNormAllocMode(typeof localStorage !== "undefined" ? localStorage.getItem(HZ_ALLOC_KEY) : "cash_sweep"); }
    catch (_) { return "cash_sweep"; }
  }
  if (typeof window !== "undefined") window.hzGetAllocMode = hzGetAllocMode;
  function hzSetAllocMode(nextMode) {
    const m = hzNormAllocMode(nextMode);
    try {
      if (typeof localStorage !== "undefined") {
        localStorage.setItem(HZ_ALLOC_KEY, m);
        localStorage.setItem("hz_v2022_prefs_ts", String(Date.now()));
      }
    } catch (_) {}
    try {
      if (typeof fetch === "function") {
        fetch("/api/autopilot/config", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "update_settings", alloc_mode: m }),
        }).catch(() => {});
      }
    } catch (_) {}
    return m;
  }
  const HZ_BOARD_PREF_KEY = "hz_u1_board_pref";
  const HZ_BOARD_PREF_META = {
    neutral: { id: "neutral", label: "均衡优选", sub: "10cm/20cm 按质量自然排序", tip: "" },
    prefer_20cm: { id: "prefer_20cm", label: "20cm 优先", sub: "推荐 · 优先 20cm，10cm 严选补位", tip: "新开仓优先 20cm，10cm 替补启用严选门禁（≥2信号+大牛分≥66+假突破≤30）" },
    only_20cm: { id: "only_20cm", label: "纯 20cm", sub: "仅开仓双创 20cm，弱市自动泊车", tip: "仅开仓 20cm 标的，创业板走弱保护生效时自动切换国债泊车 · 波动较大" },
  };
  function hzNormBoardPref(v) {
    const s = String(v || "").trim().toLowerCase();
    return (s === "neutral" || s === "prefer_20cm" || s === "only_20cm") ? s : "prefer_20cm";
  }
  function hzGetBoardPref() {
    try { return hzNormBoardPref(typeof localStorage !== "undefined" ? localStorage.getItem(HZ_BOARD_PREF_KEY) : "prefer_20cm"); }
    catch (_) { return "prefer_20cm"; }
  }
  if (typeof window !== "undefined") window.hzGetBoardPref = hzGetBoardPref;
  function hzSetBoardPref(nextPref) {
    const bp = hzNormBoardPref(nextPref);
    try {
      if (typeof localStorage !== "undefined") {
        localStorage.setItem(HZ_BOARD_PREF_KEY, bp);
        localStorage.setItem("hz_v2022_prefs_ts", String(Date.now()));
      }
    } catch (_) {}
    try {
      if (typeof fetch === "function") {
        fetch("/api/autopilot/config", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "update_settings", board_pref: bp }),
        }).catch(() => {});
      }
    } catch (_) {}
    return bp;
  }
  function hzScaleSharesForAlloc(rawShares, code, eqScale) {
    const sh = Math.abs(Number(rawShares || 0));
    if (!(sh > 0) || eqScale >= 0.999) return Math.round(sh);
    const pure = normCodeKey(code);
    const isFrac = /^(?:crypto|105|106|107)\./i.test(String(code || ""));
    if (isFrac) return Number((sh * eqScale).toFixed(4));
    const isStar = /^(688|689)\d{3}$/.test(pure);
    const step = isStar ? 1 : 100;
    const minLot = isStar ? 200 : 100;
    const scaled = isStar ? Math.floor(sh * eqScale) : Math.floor((sh * eqScale) / step) * step;
    return scaled >= minLot ? scaled : 0;
  }
  function hzComputeAllocPlan(totalEqRaw, rawTgtExp, rawCurExp, rawPostExp, allocMode) {
    const mode = hzNormAllocMode(allocMode);
    const meta = HZ_ALLOC_META[mode];
    const totalEq = Math.max(0, Number(totalEqRaw) || 0);
    const eqScale = meta.eqScale;
    const CASH_BUF = 3.0;
    const DEADBAND = 5.0;
    const effTgtEqPct = Math.max(0, Math.min(100 * eqScale, (Number(rawTgtExp) || 0) * eqScale));
    const effCurEqPct = Math.max(0, Math.min(100, Number(rawCurExp) || 0));
    const effPostEqPct = Math.max(0, Math.min(100 * eqScale, (Number(rawPostExp) || 0) * eqScale));
    const offensiveMaxPct = 100.0 * eqScale;
    const offensiveIdlePct = Math.max(0, offensiveMaxPct - effPostEqPct);
    const rawSweepPct = Math.max(0, offensiveIdlePct - CASH_BUF);
    const sweepActive = rawSweepPct >= DEADBAND;
    const sweepBondPct = sweepActive ? rawSweepPct : 0.0;
    const totalBondPct = meta.permBondPct + sweepBondPct;
    const totalGoldPct = meta.permGoldPct;
    const defTotalPct = totalBondPct + totalGoldPct;
    const cashBufPct = Math.max(0, 100.0 - effPostEqPct - defTotalPct);
    const _dqWin = (window.__hzLastDefQuotes && typeof window.__hzLastDefQuotes === "object") ? window.__hzLastDefQuotes : {};
    const liveBondPx = Number(window.HaoziQuoteStore?.get?.("1.511260")?.price || _dqWin["511260"] || 0);
    const liveGoldPx = Number(window.HaoziQuoteStore?.get?.("1.518880")?.price || _dqWin["518880"] || 0);
    const bondAmt = totalEq * (totalBondPct / 100);
    const goldAmt = totalEq * (totalGoldPct / 100);
    const bondShares = (liveBondPx > 0 && bondAmt > 0) ? Math.floor(bondAmt / (liveBondPx * 100)) * 100 : 0;
    const goldShares = (liveGoldPx > 0 && goldAmt > 0) ? Math.floor(goldAmt / (liveGoldPx * 100)) * 100 : 0;
    const etfs = [
      {
        secid: "1.511260",
        code: "511260",
        name: "十年国债ETF",
        tag: mode === "barbell_75_25" ? (sweepActive ? "永固12.5% + 泊车" : "永固压舱 12.5%") : (sweepActive ? "闲置泊车 · T+0" : "满仓免泊"),
        pct: totalBondPct,
        amount: bondAmt,
        price: liveBondPx,
        shares: bondShares,
        active: totalBondPct >= 1.0,
        tone: "bond",
        note: sweepActive
          ? `进攻闲置 ${offensiveIdlePct.toFixed(0)}%（扣3%缓冲）自动泊车，T+0 随时切回股票`
          : (mode === "barbell_75_25" ? "永固压舱底仓，与A股进攻仓负相关（r=-0.14）" : "当前进攻仓接近满载（闲置<5%死区），无需泊车"),
      },
    ];
    if (mode === "barbell_75_25") {
      etfs.push({
        secid: "1.518880",
        code: "518880",
        name: "黄金ETF",
        tag: "永固压舱 12.5% · T+0",
        pct: totalGoldPct,
        amount: goldAmt,
        price: liveGoldPx,
        shares: goldShares,
        active: true,
        tone: "gold",
        note: "低相关抗通胀压舱石（占总资产12.5%），不随大盘宽度清仓",
      });
    }
    return {
      mode, meta, eqScale, totalEq,
      effTgtEqPct, effCurEqPct, effPostEqPct,
      offensiveIdlePct, sweepActive, sweepBondPct,
      totalBondPct, totalGoldPct, defTotalPct, cashBufPct,
      etfs,
    };
  }

  function renderV23LampRowHtml(sigFlags, sigCnt) {
    const fl = (sigFlags && typeof sigFlags === "object") ? sigFlags : {};
    const hasFlags = ("d15" in fl) || ("s1" in fl);
    const cnt = Number.isFinite(Number(sigCnt)) ? Math.max(0, Math.min(2, Math.round(Number(sigCnt)))) : 0;
    const s1On = hasFlags ? Boolean(fl.s1) : cnt >= 1;
    const d15On = hasFlags ? Boolean(fl.d15) : cnt >= 2;
    const pill = (lbl, on) => `<span class="v23-lamp ${on ? "is-on" : "is-off"}" title="${lbl} ${on ? "亮灯" : "熄灭"}"><i class="v23-lamp-dot" aria-hidden="true"></i>${lbl}</span>`;
    return `<span class="v23-lamp-row" aria-label="双核策略信号">${pill("双核", s1On)}${pill("磐石", d15On)}</span>`;
  }




  function computeTodaySig(data, sells, buys, holds, skipNotes) {
    const sm = (data && data.smart_v14) || {};
    const mw = (data && data.market_weather) || {};
    const acts = (data && data.actions) || {};
    const ordKey = (arr) => arr.map((o) => {
      const atrS = o.atr_risk_sizing ? (typeof o.atr_risk_sizing === "string" ? o.atr_risk_sizing : `${o.atr_risk_sizing.suggested_shares ?? o.atr_risk_sizing.shares ?? ""}:${o.atr_risk_sizing.risk_budget_cny ?? o.atr_risk_sizing.risk_amount ?? ""}`) : "";
      const cwS = o.conflict_warning ? (typeof o.conflict_warning === "string" ? o.conflict_warning : JSON.stringify(o.conflict_warning)) : "";
      return `${o.secid || o.code || ""}:${o.shares ?? o.delta_shares ?? ""}:${o.price ?? ""}:${o.action_label || ""}:${o.max_chase_price ?? ""}:${o.stop_price ?? ""}:${o.proven_badge || ""}:${atrS}:${cwS}`;
    }).join(",");
    const hKey = holds.map((h) => `${h.secid || ""}:${h.shares ?? ""}:${h.stop_price ?? ""}:${h.lamp || ""}:${h.name || ""}`).join(",");
    return [
      _engine,
      hzGetAllocMode(),
      JSON.stringify([data._hzStage, data.research_only, data._offline_snapshot, data.offline_fallback, hzDay(data)]),
      String((data && (data.u1_profile || (data.u1_portfolio && data.u1_portfolio.u1_profile))) || ""),
      data && data.l1_degraded ? "1" : "0",
      (data && data.degraded_warning) || "",
      `${mw.label || ""}|${mw.tone || ""}|${mw.target_pct ?? ""}|${mw.regime_code || ""}|${(data && data.session_meta && data.session_meta.session_phase) || ""}|${JSON.stringify(mw.trinity_gates || {})}`,
      `${sm.urgency || ""}|${sm.state_code || ""}|${sm.badge_label || ""}|${sm.headline || ""}|${sm.plain_reason || ""}|${(sm.veto_diagnosis && sm.veto_diagnosis.primary_code) || ""}`,
      acts.copy_text ? "1" : "0",
      ordKey(sells),
      ordKey(buys),
      skipNotes.join("|"),
      hKey,
      (() => {
        const u1 = (data && data.u1_portfolio) || ((data && data.macro_dashboard && data.today_orders) ? data : null);
        if (!u1) return "";
        const mc = u1.macro_dashboard || {};
        const detail = JSON.stringify([u1.research_only,u1.warnings,u1.funnel_stats,u1.ranked_candidates?.slice(0,5),u1.near_breakouts?.slice(0,5),u1.today_orders,u1.holdings_diagnosis]);
        const ord = u1.today_orders || {};
        const deferSells = (Array.isArray(u1.holdings_diagnosis) ? u1.holdings_diagnosis : [])
          .filter((d) => d && String(d.status || "").toUpperCase() === "DEFER_SELL")
          .map((d) => `${d.code || ""}:${d.shares ?? ""}:${d.reason || ""}`)
          .join(",");
        const top5Key = (Array.isArray(u1.ranked_candidates) ? u1.ranked_candidates.slice(0, 5) : [])
          .map((c) => `${c.code || ""}:${c.barbell_score ?? ""}:${c.selected ? 1 : 0}:${c.reject_reason || ""}`)
          .join(",");
        const wp = u1.wide_kline_progress || (data && data.wide_kline_progress) || {};
        const warmKey = `${u1.wide_kline_refreshing || (data && data.wide_kline_refreshing) ? 1 : 0}:${u1.universe_refreshing || (data && data.universe_refreshing) ? 1 : 0}:${wp.done ?? ""}/${wp.total ?? ""}:${u1.universe_count ?? ""}`;
        return `${detail}:u1:${mc.breadth40_pct ?? mc.breadth50_pct ?? ""}:${mc.port_vol_20_pct ?? ""}:${mc.vol_throttle_active ? 1 : 0}:${mc.target_exposure_pct ?? ""}:${mc.current_exposure_pct ?? ""}:${ord.summary_headline || ""}:${(ord.sells || []).length}:${(ord.buys || []).length}:${(u1.ranked_candidates || []).length}:${(u1.warnings || []).length}:w=${warmKey}:df=${deferSells}:t5=${top5Key}`;
      })(),
    ].join("||");
  }

  let _v23ScrMode = "barbell";
  let _v23ScrFilter = "all";
  let _v23ScrData = null;

  // Keep prior results together only during a refresh of the same session and profile.
  function hzPending(x) {
    return !!(x && (x.swr_refreshing || x.overlay_refreshing || x.wide_kline_refreshing || x.universe_refreshing || x.fast_first_screen));
  }
  function hzProfile() {
    return "dual_leader_4s";
  }
  function hzDay(x) {
    return String(x?.session_meta?.trading_date || x?.session_meta?.trade_date || x?.trade_date || x?.as_of_date || x?.u1_portfolio?.as_of_date || "").slice(0,10);
  }
  function hzStage(d, prev) {
    const u = d.u1_portfolio || d;
    if (!hzPending(d) && !hzPending(u)) return d;
    const old = prev?.u1_portfolio || prev;
    const keep = old && (!prev.account || !d.account || ["cash","holdings_count","total_capital"].every(k => prev.account[k] === d.account[k])) && old.ok !== false && !prev._offline_snapshot && !prev.offline_fallback &&
      (!prev._hzStage || prev._hzStage === "last") && (!prev.research_only || prev._hzStage === "last") &&
      !old.research_only && hzProfile(prev) === hzProfile(d) && hzDay(prev) === hzDay(d) &&
      prev._hzDay === new Date(Date.now()+28800000).toISOString().slice(0,10) && Array.isArray(old.ranked_candidates);
    const tag = keep ? "last" : "wait";
    const result = { ...(keep ? prev : d), _hzStage: tag, research_only:true };
    const phase = {
      wide_kline_refreshing:!!(d.wide_kline_refreshing || u.wide_kline_refreshing),
      wide_kline_progress:d.wide_kline_progress || u.wide_kline_progress,
      universe_refreshing:!!(d.universe_refreshing || u.universe_refreshing),
      overlay_refreshing:!!(d.overlay_refreshing || u.overlay_refreshing),
      swr_refreshing:!!(d.swr_refreshing || u.swr_refreshing || u.fast_first_screen)
    };
    Object.assign(result,phase);
    if (d.u1_portfolio) result.u1_portfolio = {...(keep ? old : u), ...phase, _hzStage:tag};
    return result;
  }
  function hzNotice(d) {
    if((d?.u1_portfolio||d)?.calendar_audit?.blocked)return '<div role="status" class="hz-note">基准日线不完整 · 暂停新买，详见选股</div>';
    if (!d?._hzStage) return "";
    const msg = d._lensVerify ? "正在复核今日信号，当前展示上次完整结果" : d._hzStage === "last" ? "后台正在同步最新行情，当前结果可正常参考" :
      d._hzStage === "error" ? "本次同步暂未完成，已保留上次完整结果" : "正在同步全市场最新行情…";
    return `<div role="status" class="hz-note">${msg}</div>`;
  }

  let hzTodayAt = 0;
  const hzStamp = () => new Date(Date.now()+28800000).toISOString().slice(0,10);
  function hzCurrent(x) {
    try { const want = localStorage.getItem("hz_u1_profile"); return !want || hzProfile(x) === _v25NormProf(want); }
    catch (_) { return true; }
  }
  function hzResume() {
    const pg = getActivePage();
    if (pg === "autopilot") renderToday(false);
    else if (pg === "monitor" && (!_holdingsData || Date.now() - _holdingsFetchedAt >= 20000)) renderHoldings(false);
    else if (pg === "pool") renderV23Screener(false);
  }


  function v23NormSecid(code) {
    const s = String(code || "").trim();
    if (!s) return "";
    if (/^(?:0|1|105|106|107|116|124)\./.test(s) || /^crypto\./i.test(s)) return s;
    if (/^sh(\d{6})$/i.test(s)) return `1.${s.slice(2)}`;
    if (/^sz(\d{6})$/i.test(s)) return `0.${s.slice(2)}`;
    if (/^\d{6}$/.test(s)) return /^[569]/.test(s) ? `1.${s}` : `0.${s}`;
    return s;
  }

  function v23BoardLabel(code) {
    const pure = normCodeKey(code);
    if (/^(688|689)\d{3}$/.test(pure)) return "科创板";
    if (/^(300|301)\d{3}$/.test(pure)) return "创业板";
    if (/^(51|56|58|15|16)\d{4}$/.test(pure)) return "ETF";
    if (/^(43|83|87|92)\d{4}$/.test(pure)) return "北交所";
    if (/^60\d{4}$/.test(pure)) return "沪市主板";
    if (/^00\d{4}$/.test(pure)) return "深市主板";
    return "A股";
  }

  function v23Is20cm(code) {
    return /^(300|301|688|689)\d{3}$/.test(normCodeKey(code));
  }

  function v23SyncPoolViewMode() {
    _v23ScrMode = "barbell";
    const pageEl = document.getElementById("page-pool");
    if (pageEl) {
      pageEl.classList.add("v23-scr-mode-barbell");
      pageEl.classList.remove("v23-scr-mode-radar");
    }
  }
  window.__v23SyncPoolViewMode = v23SyncPoolViewMode;

  function v23NavigateToPoolBarbell() {
    v23SyncPoolViewMode("barbell");
    const nav = document.querySelector('[data-hub-page="pool"]') || document.querySelector('[data-page="pool"]') || document.getElementById("navPoolBtn");
    if (nav) {
      nav.click();
    } else {
      if (typeof window.__v1022SetPage === "function") window.__v1022SetPage("pool");
      setTimeout(() => renderV23Screener(false), 30);
    }
  }

  function v23ExtractU1(raw) {
    if (!raw || typeof raw !== "object") return null;
    if (raw.u1_portfolio && typeof raw.u1_portfolio === "object") return raw.u1_portfolio;
    if (raw.data && typeof raw.data === "object" && (raw.data.macro_dashboard || raw.data.ranked_candidates)) return raw.data;
    if (raw.macro_dashboard || raw.ranked_candidates || raw.today_orders) return raw;
    return null;
  }

  const _v25NormProf = () => "dual_leader_4s";
  const _v25ProfMeta = {
  dual_leader_4s: { label: "趋势领涨精选", slots: 4, tip: "最多 4 只分散持仓 · 板块强弱动态配额 · 连亏降速与趋势止损" },
  balanced_6s: { label: "趋势领涨精选", slots: 4, tip: "最多 4 只分散持仓 · 板块强弱动态配额与连亏风控（旧档位已自动升级）" },
  };

  function v25ClassifyBull(v) {
    const n = Number(v);
    if (!Number.isFinite(n)) return { tone: "slate", tag: "--", full: "无数据", red: false, good: false };
    if (n >= 72) return { tone: "emerald", tag: "黄金", full: "黄金大牛胚 (≥72)", red: false, good: true };
    if (n >= 65) return { tone: "cobalt", tag: "优质", full: "优质强势区 (65–72)", red: false, good: true };
    if (n >= 58) return { tone: "sky", tag: "及格", full: "有效及格区 (58–65)", red: false, good: false };
    if (n >= 48) return { tone: "slate", tag: "噪音", full: "边缘噪音区 (48–58)", red: false, good: false };
    return { tone: "red", tag: "禁用", full: "劣质禁用区 (<48)", red: true, good: false };
  }
  function v25ClassifyFake(v) {
    const n = Number(v);
    if (!Number.isFinite(n)) return { tone: "slate", tag: "--", full: "无数据", red: false, good: false };
    if (n < 25) return { tone: "emerald", tag: "极安", full: "铁板真突破 (<25)", red: false, good: true };
    if (n < 32) return { tone: "cobalt", tag: "优良", full: "安全优良区 (25–32)", red: false, good: true };
    if (n <= 40) return { tone: "amber", tag: "警戒", full: "警戒容忍区 (32–40)", red: false, good: false };
    if (n < 58) return { tone: "orange", tag: "高危", full: "高危假突破 (40–58)", red: false, good: false };
    return { tone: "red", tag: "陷阱", full: "极端诱多陷阱 (≥58)", red: true, good: false };
  }
  function v25ClassifyRs60(v) {
    const n = Number(v);
    if (!Number.isFinite(n)) return { tone: "slate", tag: "--", full: "无数据", red: false, good: false };
    if (n >= 0 && n <= 20) return { tone: "emerald", tag: "初升", full: "黄金起爆带 (0%~+20%)", red: false, good: true };
    if (n >= -10 && n < 0) return { tone: "cobalt", tag: "首启", full: "底部首启带 (-10%~0%)", red: false, good: true };
    if (n > 20 && n <= 35) return { tone: "amber", tag: "衰减", full: "中后段衰减带 (+20%~+35%)", red: false, good: false };
    if (n >= -20 && n < -10) return { tone: "slate", tag: "弱势", full: "弱势无意义带 (-20%~-10%)", red: false, good: false };
    if (n > 35 && n < 55) return { tone: "orange", tag: "过热", full: "高位过热区 (+35%~+55%)", red: false, good: false };
    if (n >= 55) return { tone: "red", tag: "死区", full: "极端接盘死区 (≥+55%)", red: true, good: false };
    return { tone: "red", tag: "骗线", full: "弱股骗线死区 (<-20%)", red: true, good: false };
  }
  function v25ClassifyAlpha(v) {
    const n = Number(v);
    if (!Number.isFinite(n)) return { tone: "slate", tag: "--", full: "无数据" };
    if (n >= 45) return { tone: "emerald", tag: "S级", full: "S级精锐 (≥45)" };
    if (n >= 35) return { tone: "cobalt", tag: "A级", full: "A级优良 (35–45)" };
    if (n >= 15) return { tone: "slate", tag: "B级", full: "B级噪音 (15–35)" };
    return { tone: "red", tag: "C级", full: "C级淘汰 (<15)" };
  }
  function v25VerdictPillHtml(bull, fake, rs60) {
    const b = v25ClassifyBull(bull), f = v25ClassifyFake(fake), r = v25ClassifyRs60(rs60);
    if (b.red || f.red || r.red) {
      return `<span class="v25-sem-pill is-red" title="三项指标触发红线一票否决">⛔ 一票否决</span>`;
    }
    if (b.good && f.good && r.good) {
      return `<span class="v25-sem-pill is-emerald" title="大牛≥65 · 假突破<32 · RS60在-10%~+20%">★ 两绿一蓝</span>`;
    }
    return "";
  }
  function v25PillHtml(clsObj, valTxt) {
    return `<span class="v25-sem-pill is-${clsObj.tone}" title="${clsObj.full}"><em>${clsObj.tag}</em><b>${valTxt}</b></span>`;
  }
  function openV25MetricGlossary(focusKey) {
    const existing = document.getElementById("v25MetricGlossaryBackdrop");
    if (existing) existing.remove();
    const items = [
      {
        key: "alpha",
        name: "综合分",
        formula: "趋势分 − 0.80 × 风险分",
        dir: "越高越强 · 决定入选排序",
        desc: "扣除诱多风险后的综合性价比得分，用于对所有通过门禁的候选股做最终优中选优排序。",
        tiers: [
          { tone: "emerald", txt: "S级 ≥45 精锐" },
          { tone: "cobalt", txt: "A级 35–45 优良" },
          { tone: "slate", txt: "B级 15–35 噪音" },
          { tone: "red", txt: "C级 <15 淘汰" },
        ],
      },
      {
        key: "bull",
        name: "趋势分",
        formula: "0–100 · 趋势动量与结构健康度",
        dir: "越高越扎实",
        desc: "综合中期相对强弱、均线顺排、量价配合与趋势顺畅度（ER20），衡量标的处于主升结构的扎实程度。",
        tiers: [
          { tone: "emerald", txt: "黄金 ≥72" },
          { tone: "cobalt", txt: "优质 65–72" },
          { tone: "sky", txt: "及格 58–65" },
          { tone: "slate", txt: "噪音 48–58" },
          { tone: "red", txt: "禁用 <48" },
        ],
      },
      {
        key: "fake",
        name: "风险分",
        formula: "0–100 · 诱多与追高风险分",
        dir: "越低越安全",
        desc: "识别长上影、放量滞涨、短期超买与均线乖离过热。分数越低，代表真突破与后续延续概率越高。",
        tiers: [
          { tone: "emerald", txt: "极安 <25" },
          { tone: "cobalt", txt: "优良 25–32" },
          { tone: "amber", txt: "警戒 32–40" },
          { tone: "orange", txt: "高危 40–58" },
          { tone: "red", txt: "陷阱 ≥58" },
        ],
      },
      {
        key: "rs60",
        name: "60日强弱",
        formula: "近 60 交易日相对沪深 300 超额涨幅",
        dir: "-10%~+20% 为起爆甜点区",
        desc: "衡量标的处于刚起爆的甜点带，还是已经透支过多的接盘高位。过热或极端死区会自动拦截，避免高位站岗。",
        tiers: [
          { tone: "emerald", txt: "初升 0%~+20%" },
          { tone: "cobalt", txt: "首启 -10%~0%" },
          { tone: "amber", txt: "衰减 +20%~+35%" },
          { tone: "orange", txt: "过热 +35%~+55%" },
          { tone: "red", txt: "死区 ≥+55% / 骗线 <-20%" },
        ],
      },
    ];
    const fk = String(focusKey || "").toLowerCase();
    const bd = document.createElement("div");
    bd.id = "v25MetricGlossaryBackdrop";
    bd.className = "v25-glossary-backdrop";
    bd.setAttribute("role", "dialog");
    bd.setAttribute("aria-modal", "true");
    bd.setAttribute("aria-label", "核心选股指标说明");
    bd.innerHTML = `
      <div class="v25-glossary-modal">
        <div class="v25-glossary-head">
          <div>
            <div class="v25-glossary-title">核心指标怎么看</div>
            <div class="v25-glossary-sub">点击任意卡片的指标名或此处随时查阅 · 简洁看懂四维评分</div>
          </div>
          <button type="button" class="v15-btn-ghost v25-glossary-close" id="v25GlossaryCloseBtn" aria-label="关闭">关闭</button>
        </div>
        <div class="v25-glossary-body">
          ${items.map((it) => `
            <div class="v25-glossary-item ${fk === it.key ? "is-focus" : ""}">
              <div class="v25-glossary-row">
                <span class="v25-glossary-name">${esc(it.name)}</span>
                <span class="v25-glossary-formula">${esc(it.formula)}</span>
                <span class="v25-glossary-dir">${esc(it.dir)}</span>
              </div>
              <div class="v25-glossary-desc">${esc(it.desc)}</div>
              <div class="v25-glossary-tiers">
                ${it.tiers.map((t) => `<span class="v25-sem-pill is-${t.tone}"><b>${esc(t.txt)}</b></span>`).join("")}
              </div>
            </div>
          `).join("")}
          <div class="v25-glossary-foot">
            <span class="v25-sem-pill is-emerald"><b>★ 两绿一蓝</b></span>
            <span>大牛≥65 · 假突破&lt;32 · RS60 在 -10%~+20% 的高胜率起爆甜点区；</span>
            <span class="v25-sem-pill is-red"><b>⛔ 一票否决</b></span>
            <span>任一指标触及红线（大牛&lt;48 / 假突破≥58 / RS60≥+55% 或 &lt;-20%）直接拦截。</span>
          </div>
        </div>
      </div>`;
    const closeFn = () => {
      document.removeEventListener("keydown", onEsc);
      bd.remove();
    };
    const onEsc = (ev) => { if (ev.key === "Escape") closeFn(); };
    bd.addEventListener("click", (ev) => { if (ev.target === bd) closeFn(); });
    bd.querySelector("#v25GlossaryCloseBtn")?.addEventListener("click", closeFn);
    document.addEventListener("keydown", onEsc);
    document.body.appendChild(bd);
  }
  if (typeof window !== "undefined") window.openV25MetricGlossary = openV25MetricGlossary;

  if (typeof window !== "undefined") {
    window.__v25FunnelHelpers = {
      v25ClassifyBull,
      v25ClassifyFake,
      v25ClassifyRs60,
      v25ClassifyAlpha,
      v25VerdictPillHtml,
      v25PillHtml,
    };
  }

  // Stable, account-scoped publication of U1 results. Quote ticks never enter this path.
  function lensCount(u) {
    const f=u?.funnel_stats || {};
    return [Number(f.universe_count ?? u?.universe_count ?? 0),Number(f.sig_triggered_count || 0),
      Number(f.eligible_count ?? u?.ranked_candidates?.length ?? 0),Number(f.near_breakout_count ?? u?.near_breakouts?.length ?? 0)];
  }
  function lensCheck(d, previous) {
    const u=d.u1_portfolio, old=previous?.u1_portfolio;
    if (u) { delete u._lensDelta; delete u._lensVerify; }
    delete d._lensVerify; delete d._lensForced;
    if (!u || hzPending(d) || hzPending(u) || d.offline_fallback || d._offline_snapshot || u.research_only) return;
    const [pool,signals,eligible,near]=lensCount(u);
    const f=u.funnel_stats || {};
    if (![pool,signals,eligible,near].every(n=>Number.isInteger(n)&&n>=0) ||
        !Array.isArray(u.near_breakouts) || !u.today_orders || !u.macro_dashboard ||
        (f.universe_count!=null && (signals>pool || near>pool)) ||
        (f.eligible_count != null && ((eligible>0)!==!!u.ranked_candidates.length || eligible<u.ranked_candidates.length)) ||
        (f.near_breakout_count != null && near<u.near_breakouts.length) ||
        (f.sig_triggered_count!=null && eligible>signals) ||
        (f.universe_count!=null && pool===0 && old && lensCount(old)[0]>0))
      throw new Error("股票池或候选统计不完整，请核对基础包");
    if (!old || hzProfile(d)!==hzProfile(previous) || hzDay(d)!==hzDay(previous) ||
        previous._hzDay!==new Date(Date.now()+28800000).toISOString().slice(0,10) ||
        previous._offline_snapshot || previous.offline_fallback || previous._hzStage==="wait" ||
        ["cash","holdings_count","total_capital"].some(k=>previous.account?.[k]!==d.account?.[k])) return;
    const before=lensCount(old);
    if (before[2]>0 && !eligible && !previous._lensVerify) {
      d._lensVerify=true;
      d.swr_refreshing=true;
      return;
    }
    const changes=before.map((n,i)=>n===[pool,signals,eligible,near][i]?"":`${["宽池","触发","双核","观察"][i]} ${n} → ${[pool,signals,eligible,near][i]}`).filter(Boolean);
    u._lensDelta=changes.length ? changes.join("　") : (old._lensDelta || "");
    if (previous._lensVerify && !eligible) u._lensDelta="复核后仍为空　"+u._lensDelta;
  }
  function lensKey(u) {
    if(!u) return "";
    return JSON.stringify([hzProfile(u),u._hzStage,u._lensVerify,u._lensDelta,u._hzDay,u.offline_fallback,u.research_only,
      u.calendar_audit,u._q5Exit,u.data_baseline,u.snapshot_date,u.funnel_stats,u.universe_count,u.macro_dashboard,u.ranked_candidates,
      u.near_breakouts,u.dual_rejected_preview,u.stage3_filtered_preview,u.today_orders,u.warnings,u.pool_advisor],
      (k,v)=>["dist_stop_pct","unreal_pnl_pct","market_value","_basePx","_basePnlPct"].includes(k)?undefined:v);
  }
  const q5Safe=x=>String(x??"").replace(/[<>&]/g,"").slice(0,110);
  function q5Gap(u){
    const c=u.calendar_audit;
    const explain=(n,ls,d)=>ls?.length?n+" 缺 "+ls.slice(-5).map(q5Safe).join("、"):n+" 最后日期 "+(q5Safe(d)||"未知");
    return `<section class="lens-log q5-gap" role="status"><strong>指数日线待核 · 暂停新买</strong><p>${explain("沪深300",c.hs_missing,c.hs_date)}<br>${explain("创业板指",c.cy_missing,c.cy_date)}</p>请补齐基准日线后刷新。此次不判断入选数量，持仓分析仅供复核。</section>`;
  }
  function q5Record(view,u){
    if(view._hzStage||view._lensVerify||view._offline_snapshot||view.offline_fallback||u.offline_fallback||u.research_only||u.calendar_audit?.blocked||!Array.isArray(u.ranked_candidates))return;
    try{
      const key="hz.q5.log."+hzProfile(view), day=view._hzDay||new Date(Date.now()+28800000).toISOString().slice(0,10);
      const prev=JSON.parse(localStorage.getItem(key)||"null");
      const codes=u.ranked_candidates.map(x=>String(x.code)).filter(x=>/^\d{6}$/.test(x)).slice(0,50).sort();
      const last=prev?.day===day?prev:{codes:[],rows:[]};
      if(codes.join()===last.codes.join()){u._q5Exit=last.rows;return}
      const rows=[...last.rows], all=[...(u.stage3_filtered_preview||[]),...(u.dual_rejected_preview||[])];
      for(const c of last.codes)if(!codes.includes(c)){
        const match=all.find(x=>String(x.code)===c);
        const why=match?.reason||match?.reject_reason||(u.near_breakouts?.some(x=>String(x.code)===c)?"当前列入临近突破":"本轮未展示，未返回逐股原因");
        rows.unshift(u._lensTime+"　"+c+" 移出 · "+why);
      }
      for(const c of codes)if(!last.codes.includes(c))rows.unshift(u._lensTime+"　"+c+" 首次显示或重新入列");
      u._q5Exit=rows.slice(0,30);
      localStorage.setItem(key,JSON.stringify({day,codes,rows:u._q5Exit}));
    }catch{}
  }
  function lensSummary(u){
    const f=u.funnel_stats||{}, [pool,t,e,n]=lensCount(u),r=u.ranked_candidates?.length||0,p=u.near_breakouts?.length||0;
    const state=u._hzStage==="error"?"更新失败 · 仅查看":u._lensVerify?"归零复核中 · 上轮只读":u._hzStage?"行情与宽池核对中":u.research_only?"只读结果":"筛选复盘";
    const a=[...(u.stage3_filtered_preview||[]),...(u.dual_rejected_preview||[])].find(x=>Number(x.sig_cnt)>0 && x.reason);
    const steps=[["首日与涨幅排除",f.fresh_passed_count==null?null:Math.max(0,t-f.fresh_passed_count)],["基础条件排除",f.hard_excluded_count],["双核评分排除",f.dual_rejected_count??u.dual_rejected_count],["通过双核",e]];
    const brief=!t?"未触发趋势信号":!e&&f.fresh_passed_count===0?"触发后未通过首日或涨幅条件":!e?"触发后未通过后续筛选":"已通过 "+e+" 只，展示 "+r+" 只";
    return `<section class="lens-log" aria-label="选股统计">
      <div><strong>${state}</strong><span>读取 ${q5Safe(u._lensTime)} · 报价独立更新</span></div>
      <p class="q5-brief">${brief}</p>
      <dl>${steps.map(([k,v])=>`<div><dt>${k}</dt><dd>${v==null?"—":Number(v)}</dd></div>`).join("")}</dl>
      ${!e&&a?`<p>${q5Safe(a.code)} · ${q5Safe(a.reason)}</p>`:""}
      ${u._lensDelta?`<b>${q5Safe(u._lensDelta)}</b>`:""}
      <details><summary>今日名单变化 · ${u._q5Exit?.length||0}</summary>本机当前档位，按读取时刻记录最近 30 条展示变化。${(u._q5Exit||[]).map(x=>`<p>${q5Safe(x)}</p>`).join("")}</details>
      <details><summary>为什么名单会变？</summary>触发 ${t} 只，临近突破 ${n} 只，展示 ${p} 只。临近股尚未触发，拦截明细也含触发前规则与组合限额。板块只筛展示名单。行情、指数、宽池和档位均会影响结果，普通报价更新不重算选股。近期日线缺口排除 ${Number(u.calendar_audit?.stock_gaps||0)} 只。</details>
    </section>`;
  }

  function lensPublish(view, incoming) {
    const u=view.u1_portfolio;
    if(!u) return;
    view._lensVerify=!!incoming._lensVerify || !!(view._hzStage==="last" && view._lensVerify);
    u._lensVerify=view._lensVerify;
    u._hzDay=view._hzDay;
    if(!view._hzStage || !u._lensTime) u._lensTime=new Date(Date.now()+28800000).toISOString().slice(11,19);
    q5Record(view,u);
  }

  // A fixed optical stack and one low-rate particle layer. No continuous RAF.
  let lensDispose=null;
  function mountV25SandFunnelIn(container) {
    if (lensDispose) lensDispose();
    const canvas=container?.querySelector("canvas.v25-sand-canvas");
    if(!canvas) return;
    const ctx=canvas.getContext("2d"), plate=document.createElement("canvas"), g=plate.getContext("2d");
    if(!ctx || !g) return;
    const reduce=matchMedia("(prefers-reduced-motion: reduce)");
    const tau=Math.PI*2, lit=Number(canvas.dataset.elig)>0, mobile=canvas.dataset.ios==="1";
    let w,h,x,dy,y0,rad,dpr,colors,visible=false,timer=0,phase=0,stopped=false;
    const rx=[1,.79,.53,.29,.105];
    function bake(){
      const rect=canvas.getBoundingClientRect();
      if(!rect.width || !rect.height)return;
      dpr=Math.min(devicePixelRatio||1,1.6);
      w=Math.round(rect.width);h=Math.round(rect.height); x=w/2; y0=h*.13;dy=h*.178;
      rad=Math.min(x*.92,h*.76);
      canvas.width=plate.width=Math.round(w*dpr);canvas.height=plate.height=Math.round(h*dpr);
      g.setTransform(dpr,0,0,dpr,0,0);
      const a="#9d86f2", sky="#38bdf8", b="#e09f3e";
      colors=[a,a,sky,lit?b:sky];
      const oval=(r,y)=>g.ellipse(x,y,r,r*.155,0,0,tau);
      for(let k=3;k>=0;k--){
        const r=rx[k]*rad,s=rx[k+1]*rad,top=y0+k*dy,base=top+dy*.88,c=colors[k];
        let grad=g.createLinearGradient(x-r,0,x+r,0);
        for(const [at,alpha] of [[0,"78"],[.12,"2c"],[.35,"0e"],[.68,"28"],[.88,"16"],[1,"72"]])grad.addColorStop(at,c+alpha);
        g.fillStyle=grad;g.strokeStyle=c+"90";g.lineWidth=1.05;
        g.beginPath();g.moveTo(x-r,top);g.lineTo(x-s,base);
        g.ellipse(x,base,s,s*.155,0,Math.PI,0,true);g.lineTo(x+r,top);
        g.ellipse(x,top,r,r*.155,0,0,Math.PI);g.closePath();g.fill();g.stroke();
        g.beginPath();oval(r,top);g.fillStyle=c+"1a";g.fill();g.strokeStyle=c+"cc";g.lineWidth=1.1;g.stroke();
      }
      const cg=g.createRadialGradient(x,y0+4*dy,2,x,y0+4*dy,rad*.28);
      cg.addColorStop(0,(lit?b:sky)+"99");cg.addColorStop(1,(lit?b:sky)+"00");
      g.fillStyle=cg;g.beginPath();g.arc(x,y0+4*dy,rad*.28,0,tau);g.fill();
      g.beginPath();oval(rad*.125,y0+4*dy);g.fillStyle=(lit?b:sky)+"88";g.fill();
    }
    function draw(){
      if(!w || !h)return;
      ctx.setTransform(1,0,0,1,0,0);ctx.clearRect(0,0,canvas.width,canvas.height);ctx.drawImage(plate,0,0);
      ctx.setTransform(dpr,0,0,dpr,0,0);
      for(let i=0;i<(mobile?76:145);i++){
        const u=(i*.75487766+phase*(1+(i%5)*.08))%1, t=u*4,k=Math.floor(t),f=t-k;
        const angle=i*2.399963+phase*8+Math.sin(i*113)*1.7, rr=rad*(rx[k]*(1-f)+rx[k+1]*f)*(.47+.5*(i%11)/10);
        ctx.globalAlpha=.36+.6*(1+Math.sin(angle))/2;ctx.fillStyle=colors[k];
        ctx.beginPath();ctx.arc(x+rr*Math.cos(angle),y0+t*dy+rr*.145*Math.sin(angle),i%9?1.15:2,0,tau);ctx.fill();
      }
      ctx.globalAlpha=1;
    }
    function wake(){
      clearTimeout(timer);timer=0;
      if(stopped)return;
      if(!canvas.isConnected){dispose();return;}
      if(document.hidden || !visible || !canvas.getClientRects().length)return;
      draw();
      if(!reduce.matches)timer=setTimeout(()=>{phase=(phase+.011)%100;wake();},mobile?85:62);
    }
    let roTimer=0;
    const resize=()=>{bake();wake();};
    const resizeDebounced=()=>{clearTimeout(roTimer);roTimer=setTimeout(resize,100);};
    const ro=new ResizeObserver(resizeDebounced);
    const io=new IntersectionObserver(entries=>{if(!entries||!entries.length)return;visible=entries[0].isIntersecting;wake();});
    function dispose(){
      stopped=true;clearTimeout(timer);clearTimeout(roTimer);io.disconnect();ro.disconnect();
      document.removeEventListener("visibilitychange",wake);reduce.removeEventListener("change",wake);
      window.removeEventListener("lens-palette",resize);
      if(lensDispose===dispose)lensDispose=null;
    }
    lensDispose=dispose;
    document.addEventListener("visibilitychange",wake);reduce.addEventListener("change",wake);
    window.addEventListener("lens-palette",resize);
    ro.observe(canvas);io.observe(canvas);bake();draw();
  }

  function buildV25PoolScaleHtml(count,profile,minBull,maxFake) {
    const slots = 4;
    return `<div class="hz-empty">本轮宽池 ${Number(count)} 只 · 统一 ${slots} 槽 · 大牛分 ≥ ${Number(minBull)} · 假突破 ≤ ${Number(maxFake)}。扩大宽池会提升精选质量，双核通过后还需检查仓位、预算、行业与相关性限制。</div>`;
  }

  function buildV25TechFunnelHtml(opts) {
    const univ = Math.max(0, Number(opts.univ || 0));
    const above50 = Math.max(0, Number(opts.above50 || 0));
    const sigTrig = Math.max(0, Number(opts.sigTrig || 0));
    const elig = Math.max(0, Number(opts.elig || 0));
    const sel = Math.max(0, Number(opts.sel || 0));
    const near = Math.max(0, Number(opts.near || 0));
    const rej = Math.max(0, Number(opts.rej || 0));
    const activeTab = String(opts.activeTab || "eligible");
    const isIos = Boolean(opts.isIos);
    const minBull = Number(opts.minBull || 58);
    const maxFake = Number(opts.maxFake || 40);

    const pctTxt = (n) => (univ > 0 ? `${((n / univ) * 100).toFixed(n > 0 && (n / univ) < 0.01 ? 2 : 1)}%` : "0.0%");

    const trigTab = (elig > 0 && rej === 0) ? "eligible" : "rejected";
    const stages = [
      { id: "univ", tab: "", num: "01", label: isIos ? "全市场扫描" : "全市场扫描", sub: "覆盖活跃 A 股", val: `${univ}`, pct: univ > 0 ? "100%" : "0%", cls: "is-s1", zero: univ === 0 },
      { id: "ma50", tab: "", num: "02", label: isIos ? "中期走强" : "中期趋势走强", sub: "站上 40 日均线", val: `${above50}`, pct: pctTxt(above50), cls: "is-s2", zero: above50 === 0 },
      { id: "trig", tab: trigTab, num: "03", label: isIos ? "买点触发" : "趋势买点触发", sub: "满足双核突破条件", val: `${sigTrig}`, pct: pctTxt(sigTrig), cls: "is-s3", zero: sigTrig === 0 },
      { id: "core", tab: "eligible", num: "04", label: isIos ? "双核精选" : "双核风控精选", sub: elig > 0 ? `趋势≥${minBull} · 拟建仓 ${sel} 只` : `本轮暂无入选`, val: `${elig}`, pct: pctTxt(elig), cls: `is-s4${elig === 0 ? " is-zero" : ""}`, zero: elig === 0 },
    ];

    const leftRows = stages.map((st) => {
      const clickable = Boolean(st.tab);
      const tag = clickable ? "button" : "div";
      const attr = clickable ? `type="button" data-v23-scr-filter="${st.tab}" data-v23-scr-scroll="1"` : "";
      return `
        <${tag} class="v25-shud-item is-left ${st.cls} ${clickable ? "is-clickable" : ""}" ${attr}>
          <span class="v25-shud-idx">${st.num}</span>
          <div class="v25-shud-txt">
            <span class="v25-shud-lbl">${st.label}${st.id === "core" && elig > 0 ? `<i class="v25-fl-dot" aria-hidden="true"></i>` : ""}</span>
            ${!isIos ? `<span class="v25-shud-sub">${st.sub}</span>` : ""}
          </div>
        </${tag}>`;
    }).join("");

    const rightRows = stages.map((st) => {
      const clickable = Boolean(st.tab);
      const tag = clickable ? "button" : "div";
      const attr = clickable ? `type="button" data-v23-scr-filter="${st.tab}" data-v23-scr-scroll="1"` : "";
      return `
        <${tag} class="v25-shud-item is-right ${st.cls} ${st.zero ? "is-zero" : ""} ${clickable ? "is-clickable" : ""}" ${attr}>
          <strong class="v25-shud-val">${st.val}<small>只</small></strong>
          <span class="v25-shud-pct">${st.zero && st.id === "core" ? "未入选" : st.pct}</span>
        </${tag}>`;
    }).join("");

    return `
      <section class="${isIos ? "gcard ios-v15-card " : ""}v25-sand-funnel ${isIos ? "is-ios" : ""}" aria-label="立体沙粒选股漏斗">
        <div class="v25-sf-grid">
          <div class="v25-sf-col is-left">${leftRows}</div>
          <div class="v25-sf-vessel">
            <canvas class="v25-sand-canvas" data-univ="${univ}" data-above50="${above50}" data-sigtrig="${sigTrig}" data-elig="${elig}" data-ios="${isIos ? "1" : "0"}"></canvas>
            <div class="v25-sf-core-badge ${elig > 0 ? "is-lit" : "is-sealed"}">${elig > 0 ? `通过 ${elig} 只` : "本轮暂无入选"}</div>
          </div>
          <div class="v25-sf-col is-right">${rightRows}</div>
        </div>
        <div class="v25-tf-outlets">
          <button type="button" class="v25-tf-outlet is-core ${activeTab === "eligible" ? "is-active" : ""}" data-v23-scr-filter="eligible">
            <span class="v25-tfo-dot"></span>
            <span class="v25-tfo-lbl">双核名单</span>
            <strong class="v25-tfo-cnt">${opts.preview ?? elig} 只</strong>
          </button>
          <button type="button" class="v25-tf-outlet is-near ${activeTab === "near" ? "is-active" : ""}" data-v23-scr-filter="near">
            <span class="v25-tfo-dot"></span>
            <span class="v25-tfo-lbl">临近突破</span>
            <strong class="v25-tfo-cnt">${near} 只</strong>
          </button>
          <button type="button" class="v25-tf-outlet is-rej ${activeTab === "rejected" ? "is-active" : ""}" data-v23-scr-filter="rejected">
            <span class="v25-tfo-dot"></span>
            <span class="v25-tfo-lbl">拦截明细</span>
            <strong class="v25-tfo-cnt">${rej} 只</strong>
          </button>
        </div>
      </section>`;
  }
  function renderV23ScreenerDom(root, u1) {
    if (!root) return;
    const _v315PostPredownload = async () => {
      const getTok = async (force) => {
        if (typeof window.__v1020GetCsrfToken === "function") {
          try { return (await window.__v1020GetCsrfToken(Boolean(force))) || ""; } catch (_) {}
        }
        try {
          const cr = await fetch("/api/system/csrf", { cache: "no-store" });
          const cd = await cr.json().catch(() => null);
          return (cd && (cd.csrf_token || cd.token)) || "";
        } catch (_) { return ""; }
      };
      const send = async (tok) => {
        const body = tok ? { rescan: false, csrf_token: tok } : { rescan: false };
        return fetch("/api/cache/predownload", {
          method: "POST",
          headers: Object.assign({ "Content-Type": "application/json" }, tok ? { "X-Haozi-CSRF": tok } : {}),
          body: JSON.stringify(body),
        });
      };
      let tok = await getTok(false);
      let resp = await send(tok);
      if (resp && resp.status === 403) {
        tok = await getTok(true);
        resp = await send(tok);
      }
      return resp;
    };
    if(u1?.calendar_audit?.blocked){
      lensDispose?.();root._lensKey="";
      const _v316PollPredlUntilDone = async (onTick) => {
        for (let i = 0; i < 15; i++) {
          await new Promise((r) => setTimeout(r, 1200));
          try {
            const sr = await fetch("/api/cache/predownload/status", { cache: "no-store" });
            const sd = await sr.json().catch(() => null);
            if (sd && typeof onTick === "function") onTick(sd);
            if (!sd || sd.running === false) break;
          } catch (_) { break; }
        }
      };
      if (!window.__hzV315AutoHealBenchDone) {
        window.__hzV315AutoHealBenchDone = true;
        root.innerHTML = q5Gap(u1) + '<div class="lens-log" id="v316HealLog" style="margin-top:8px">正在后台自动下载补齐沪深300 / 创业板指基准日线，请稍候…</div>';
        _v315PostPredownload()
          .catch(() => null)
          .then(() => _v316PollPredlUntilDone((sd) => {
            const el = root.querySelector("#v316HealLog");
            if (el && sd && sd.stage) el.textContent = sd.stage + (sd.total ? ` (${sd.done || 0}/${sd.total})` : "");
          }))
          .finally(() => renderV23Screener(true));
        return;
      }
      root.innerHTML=q5Gap(u1)+'<button type="button" id="q5Retry" class="v15-btn-primary">立即自动补齐并重核</button>';
      root.querySelector("#q5Retry").onclick=async ()=>{
        const btn = root.querySelector("#q5Retry");
        if (btn) { btn.disabled = true; btn.textContent = "正在下载补齐基准日线…"; }
        try {
          await _v315PostPredownload();
          await _v316PollPredlUntilDone((sd) => {
            if (btn && sd && sd.total) btn.textContent = `补齐中 ${sd.done || 0}/${sd.total}…`;
          });
        } catch (_) {}
        renderV23Screener(true);
      };
      return;
    }
    window.__hzV315AutoHealBenchDone = false;
    const screenKey=JSON.stringify([lensKey(u1), _v23ScrFilter, window.__hzV25ScrBoard || "all", _todayWarmPollCapped]);
    if (root._lensKey===screenKey && root.querySelector(".v25-scr-shell")) {
      const t=root.querySelector(".lens-log span");
      if(t && u1?._lensTime)t.textContent="读取 "+u1._lensTime+" · 报价独立更新";
      return;
    }
    if (!u1 || u1.ok === false) {
      const errTxt = (u1 && u1.error) ? String(u1.error) : "选股引擎加载中，请点击刷新重试";
      root.innerHTML = `<div class="v25-scr-empty-card"><p>${esc(errTxt)}</p><button type="button" class="v15-btn-primary" id="v23ScrRetryBtn">重新加载</button></div>`;
      const rb = root.querySelector("#v23ScrRetryBtn");
      if (rb) rb.onclick = () => renderV23Screener(true);
      return;
    }

    const md = u1.macro_dashboard || {};
    const fs = u1.funnel_stats || {};
    const activeProf = _v25NormProf(u1.u1_profile || u1.profile || md.profile || (typeof localStorage !== "undefined" ? localStorage.getItem("hz_u1_profile") : ""));
    const profInfo = _v25ProfMeta[activeProf] || _v25ProfMeta.dual_leader_4s;
    const univCnt = Number(fs.universe_count != null ? fs.universe_count : (u1.universe_count || 0));
    const sigTrigCnt = Number(fs.sig_triggered_count || 0);
    const breadth = (md.breadth50_pct ?? md.breadth40_pct) != null ? Number(md.breadth50_pct ?? md.breadth40_pct) : null;
    const bTier = breadth === null ? "mid" : (breadth < 25 ? "bear" : (breadth < 45 ? "mid" : "bull"));
    const tgtExp = num(md.target_exposure_pct, 100);
    const bLabel = bTier === "bear" ? "防守0%" : (md.vol_throttle_active ? `波动降档${Math.round(tgtExp)}%` : (bTier === "mid" ? "均衡50%" : `进攻${Math.round(tgtExp)}%`));
    const minBull = Number(fs.min_bull_score || 65);
    const maxFake = Number(fs.max_fake_risk || 35);

    const buysList = Array.isArray(u1.today_orders && u1.today_orders.buys) ? u1.today_orders.buys : [];
    const buyMap = new Map();
    buysList.forEach((b) => { if (b && b.code) buyMap.set(normCodeKey(b.code), b); });

    const _v25BoardOfCode = (cd) => {
      const p = String(cd || "").replace(/^[01]\./, "");
      if (/^(300|301)/.test(p)) return "chinext";
      if (/^(688|689)/.test(p)) return "star";
      if (/^(60|00)/.test(p)) return "main";
      return "other";
    };
    const _v25CurBoard = window.__hzV25ScrBoard || "all";
    const cands = Array.isArray(u1.ranked_candidates) ? u1.ranked_candidates : [];
    const nearBreakouts = Array.isArray(u1.near_breakouts) ? u1.near_breakouts : [];
    const dualRejList = Array.isArray(u1.dual_rejected_preview) ? u1.dual_rejected_preview : [];
    const stage3FiltList = Array.isArray(u1.stage3_filtered_preview) ? u1.stage3_filtered_preview : [];

    const drillMap = new Map();
    const normCands = cands.map((c, idx) => {
      const pure = normCodeKey(c.code || c.secid);
      const sid = v23NormSecid(c.secid || pure);
      const buyObj = buyMap.get(pure);
      const isSelected = Boolean(c.selected) || Boolean(buyObj);
      const sigFlags = c.sig_flags || (buyObj && buyObj.sig_flags) || null;
      const sigCnt = Number(c.sig_cnt != null ? c.sig_cnt : (buyObj ? buyObj.sig_cnt : 0));
      const stopRef = Number(c.stop_ref != null ? c.stop_ref : (buyObj ? buyObj.stop_ref : 0));
      const px = Number(c.close != null ? c.close : (buyObj ? buyObj.price : 0));
      const shares = buyObj ? Number(buyObj.shares || 0) : (/^(688|689)\d{3}$/.test(pure) ? 200 : 100);
      if (pure) {
        drillMap.set(pure, {
          sig_flags: sigFlags, sig_cnt: sigCnt,
          stop_ref: stopRef > 0 ? stopRef : null,
          target_weight_pct: Number(c.target_weight_pct || 0) || null,
          reason: c.reject_reason || (buyObj && buyObj.reason) || "",
          name: c.name || pure,
        });
      }
      return Object.assign({}, c, { _idx: idx, _pure: pure, _secid: sid, _selected: isSelected, _sigFlags: sigFlags, _sigCnt: sigCnt, _stopRef: stopRef, _px: px, _shares: shares });
    });

    const cntElig = normCands.length;
    const cntSel = normCands.filter((c) => c._selected).length;
    const cntNear = nearBreakouts.length;
    const corrRejCands = normCands.filter((c) => !c._selected && c.reject_reason);
    const _seenRejCodes = new Set();
    const allInterceptedList = [];
    const _pushIntercepted = (item) => {
      const cKey = normCodeKey(item && item.code);
      if (!cKey || _seenRejCodes.has(cKey)) return;
      _seenRejCodes.add(cKey);
      allInterceptedList.push(item);
    };
    corrRejCands.forEach((c) => _pushIntercepted({
      code: c._pure,
      secid: c._secid,
      name: c.name || c._pure,
      industry: c.industry || "",
      close: c._px,
      bull_score_v2: c.bull_score_v2,
      fake_risk_v2: c.fake_risk_v2,
      net_alpha_v2: c.net_alpha_v2,
      rs60_pct: c.rs60_pct,
      reject_reason: c.reject_reason,
    }));
    dualRejList.forEach((r) => {
      const cKey = normCodeKey(r && r.code);
      _pushIntercepted({
        code: cKey,
        secid: v23NormSecid(r && r.code),
        name: (r && r.name) || cKey,
        industry: (r && r.industry) || "",
        close: r && r.close,
        bull_score_v2: r && r.bull_score_v2,
        fake_risk_v2: r && r.fake_risk_v2,
        net_alpha_v2: r && r.net_alpha_v2,
        rs60_pct: r && r.rs60_pct,
        reject_reason: (r && (r.reject_reason || r.reason)) || "双核门禁拦截",
      });
    });
    stage3FiltList.forEach((r) => {
      const cKey = normCodeKey(r && r.code);
      _pushIntercepted({
        code: cKey,
        secid: v23NormSecid(r && r.code),
        name: (r && r.name) || cKey,
        industry: (r && r.industry) || "",
        close: r && r.close,
        bull_score_v2: r && r.bull_score_v2,
        fake_risk_v2: r && r.fake_risk_v2,
        net_alpha_v2: r && r.net_alpha_v2,
        reject_reason: (r && (r.reason || r.reject_reason)) || "规则门禁拦截",
      });
    });
    const cntRej = allInterceptedList.length;
    const totalDualRej = Number(fs.dual_rejected_count != null ? fs.dual_rejected_count : (u1.dual_rejected_count || dualRejList.length));

    const validTabs = ["eligible", "near", "rejected"];
    if (!validTabs.includes(_v23ScrFilter)) {
      _v23ScrFilter = cntElig > 0 ? "eligible" : (cntNear > 0 ? "near" : "eligible");
    }

    const poolSyncHtml = univCnt > 0 ? buildV25PoolScaleHtml(univCnt, activeProf, minBull, maxFake, u1.pool_advisor) : "";

    const above50Cnt = Number((fs.above_ma40_count ?? fs.above_ma50_count) != null ? (fs.above_ma40_count ?? fs.above_ma50_count) : (breadth !== null && univCnt > 0 ? Math.round((breadth / 100) * univCnt) : 0));
    const funnelHtml = buildV25TechFunnelHtml({
      univ: univCnt, above50: above50Cnt, sigTrig: sigTrigCnt, elig: lensCount(u1)[2], preview: cntElig, sel: cntSel,
      near: cntNear, rej: cntRej, activeTab: _v23ScrFilter,
      isIos: false, minBull, maxFake,
    });

    const _cleanInd = (raw) => {
      const s = String(raw || "").trim();
      return (s && s.length >= 2 && !/^\d+$/.test(s)) ? s : "";
    };
    const _shortRej = (raw) => {
      const s = String(raw || "").trim();
      if (!s) return "观察";
      if (s.includes("大盘双空头")) return "空头观察 · 暂不开仓";
      if (s.includes("创业板指空头")) return "创业板空头 · 暂不开仓";
      if (s.includes("沪深300空头")) return "沪深300空头 · 暂不开仓";
      if (s.includes("动态配额已满")) return "板块配额已满";
      if (s.includes("相关性>")) return "同板块高相关跳过";
      if (s.includes("同群跟风")) return "同群非领涨跳过";
      if (s.includes("已在持仓")) return "已在持仓";
      if (s.includes("名额已满")) return "槽位已满";
      return s.length > 22 ? s.slice(0, 22) + "…" : s;
    };
    const _isDualBear = (md && md.l1_hs300_bull === false && md.l1_cyb_bull === false);
    const _bearStripHtml = (_isDualBear && _v23ScrFilter === "eligible" && normCands.length > 0)
      ? `<div class="hz-deai-notice"><span class="hz-deai-dot is-amber"></span><span>大盘双空头（沪深300 / 创业板低于均线）· 以下 ${normCands.length} 只已通过个股形态门槛，当前仅作观察，不生成开仓指令</span></div>`
      : "";

    let listHtml = "";
    if (_v23ScrFilter === "eligible") {
      listHtml = normCands.length ? `${_bearStripHtml}<div class="v25-scr-grid hz-deai-grid">${normCands.map((c) => {
        const bull = Number.isFinite(Number(c.bull_score_v2)) ? Number(c.bull_score_v2) : 0;
        const fake = Number.isFinite(Number(c.fake_risk_v2)) ? Number(c.fake_risk_v2) : 0;
        const alpha = Number.isFinite(Number(c.net_alpha_v2 != null ? c.net_alpha_v2 : c.barbell_score)) ? Number(c.net_alpha_v2 != null ? c.net_alpha_v2 : c.barbell_score) : 0;
        const rs60 = Number(c.rs60_pct);
        const tw = Number(c.target_weight_pct);
        const isRej = !c._selected && Boolean(c.reject_reason);
        const is20 = v23Is20cm(c._pure);
        const indTxt = _cleanInd(c.industry);
        const m1Lbl = Number.isFinite(Number(c.stretched_score)) ? "梯队分" : "综合分";
        const m1Val = (Number.isFinite(Number(c.stretched_score)) ? Number(c.stretched_score) : alpha).toFixed(1);
        const m2Lbl = Number.isFinite(Number(c.sortino60_rk_pct)) ? "抗跌分位" : "趋势分";
        const m2Val = Number.isFinite(Number(c.sortino60_rk_pct)) ? `${Number(c.sortino60_rk_pct).toFixed(0)}%` : bull.toFixed(1);
        const m3Lbl = Number.isFinite(Number(c.prox250_pct)) ? "年内位置" : "风险分";
        const m3Val = Number.isFinite(Number(c.prox250_pct)) ? `${Number(c.prox250_pct).toFixed(0)}%` : fake.toFixed(1);
        const rsVal = Number.isFinite(rs60) ? `${rs60 >= 0 ? "+" : ""}${rs60.toFixed(1)}%` : "--";
        const rsCls = Number.isFinite(rs60) ? (rs60 > 0 ? "is-up" : (rs60 < 0 ? "is-dn" : "")) : "";
        const dotCls = c._selected ? "is-ok" : "is-amber";
        const footStatus = c._selected
          ? (Number.isFinite(tw) && tw > 0 ? `建议建仓 · 目标仓 ${tw.toFixed(1)}%` : "建议建仓")
          : _shortRej(c.reject_reason);
        return `
          <article class="v25-stock-card hz-deai-card ${c._selected ? "is-selected" : ""}" role="button" tabindex="0" data-v23-scr-jump="${esc(c._secid)}" data-v23-scr-name="${esc(c.name || c._pure)}">
            <div class="hz-deai-head">
              <div class="hz-deai-title">
                <span class="hz-deai-rank">${String(Number(c.rank || (c._idx + 1))).padStart(2, "0")}</span>
                <strong class="hz-deai-name">${esc(c.name || c._pure)}</strong>
                <span class="hz-deai-code">${esc(c._pure)}</span>
                ${is20 ? `<span class="hz-deai-board">20cm</span>` : ""}
                ${indTxt ? `<span class="hz-deai-ind">${esc(indTxt)}</span>` : ""}
              </div>
              <div class="hz-deai-price" data-quote-code="${esc(c._secid)}" data-quote-field="price" data-quote-prefix="¥">${c._px > 0 ? `¥${fmtPx(c._px)}` : "--"}</div>
            </div>
            <div class="hz-deai-metrics">
              <div class="hz-deai-kpi"><span>${m1Lbl}</span><b>${m1Val}</b></div>
              <div class="hz-deai-kpi"><span>${m2Lbl}</span><b>${m2Val}</b></div>
              <div class="hz-deai-kpi"><span>${m3Lbl}</span><b>${m3Val}</b></div>
              <div class="hz-deai-kpi"><span>60日涨幅</span><b class="${rsCls}">${rsVal}</b></div>
            </div>
            <div class="hz-deai-foot">
              <span class="hz-deai-status"><i class="hz-deai-dot ${dotCls}"></i>${esc(footStatus)}</span>
              ${isRej
                ? `<span class="hz-deai-link">看行情 ›</span>`
                : `<button type="button" class="hz-deai-btn is-primary" data-v23-scr-buy="${esc(c._secid)}" data-name="${esc(c.name || c._pure)}" data-price="${num(c._px, 0)}" data-shares="${c._shares}" data-stop="${num(c._stopRef, 0)}">记已买</button>`}
            </div>
          </article>`;
      }).join("")}</div>` : `
        <div class="v25-scr-empty-card">
          <div class="v25-empty-title">${breadth !== null && breadth < 25 ? "大盘处于防守空仓档 (Breadth50<25%)，今日不新开仓" : "今日暂无同时通过「趋势触发 + 双核门禁」的趋势买点"}</div>
          <div class="v25-empty-sub">${sigTrigCnt} 只计入趋势触发，${totalDualRej} 只在双核评分阶段未通过。其他环节请查看上方统计与拦截明细。</div>
          <div class="v25-empty-actions">
            ${cntNear > 0 ? `<button type="button" class="v15-btn-primary" data-v23-scr-filter="near">查看临近突破 (${cntNear}只) →</button>` : ""}
            ${cntRej > 0 ? `<button type="button" class="v15-btn-ghost" data-v23-scr-filter="rejected">查看拦截明细 (${cntRej}只)</button>` : ""}
          </div>
        </div>`;
    } else if (_v23ScrFilter === "near") {
      listHtml = nearBreakouts.length ? `<div class="v25-scr-grid hz-deai-grid">${nearBreakouts.map((nb) => {
        const nCode = normCodeKey(nb.code);
        const nSid = v23NormSecid(nCode);
        const nIs20 = v23Is20cm(nCode);
        const indTxt = _cleanInd(nb.industry);
        const distPct = Number(nb.dist_trigger_pct != null ? nb.dist_trigger_pct : (nb.dist_high20_pct != null ? nb.dist_high20_pct : (nb.dist_brk20_pct || 0)));
        const trigPxTxt = nb.trigger_price ? `¥${fmtPx(nb.trigger_price)}` : "";
        const bull = Number(nb.bull_score_v2 || 0);
        const fake = Number(nb.fake_risk_v2 || 0);
        const nRs = Number(nb.rs60_pct);
        const rsCls = Number.isFinite(nRs) ? (nRs > 0 ? "is-up" : (nRs < 0 ? "is-dn" : "")) : "";
        const inWl = (typeof window.__hzGetWinWatchlist === "function" && window.__hzGetWinWatchlist().some((w) => w && w.secid === nSid));
        const gapTxt = distPct > 0 ? `距门槛 +${distPct.toFixed(1)}%` : `已触达门槛`;
        const footHint = nb.l1_blocked
          ? `${nb.board_track || (nIs20 ? "20cm轨" : "10cm轨")} · 大盘空头仅观察`
          : `${nb.board_track || (nIs20 ? "20cm轨" : "10cm轨")}${trigPxTxt ? ` · 参考线 ${trigPxTxt}` : ""}`;
        return `
          <article class="v25-stock-card hz-deai-card" role="button" tabindex="0" data-v23-scr-jump="${esc(nSid)}" data-v23-scr-name="${esc(nb.name || nCode)}">
            <div class="hz-deai-head">
              <div class="hz-deai-title">
                <strong class="hz-deai-name">${esc(nb.name || nCode)}</strong>
                <span class="hz-deai-code">${esc(nCode)}</span>
                ${nIs20 ? `<span class="hz-deai-board">20cm</span>` : ""}
                ${indTxt ? `<span class="hz-deai-ind">${esc(indTxt)}</span>` : ""}
              </div>
              <div class="hz-deai-price" data-quote-code="${esc(nSid)}" data-quote-field="price" data-quote-prefix="¥">¥${fmtPx(nb.close)}</div>
            </div>
            <div class="hz-deai-metrics">
              <div class="hz-deai-kpi"><span>综合评分</span><b>${bull > 0 ? bull.toFixed(1) : "--"}</b></div>
              <div class="hz-deai-kpi"><span>20日波动</span><b>${fake > 0 ? `${fake.toFixed(1)}%` : "--"}</b></div>
              <div class="hz-deai-kpi"><span>60日涨幅</span><b class="${rsCls}">${Number.isFinite(nRs) ? `${nRs >= 0 ? "+" : ""}${nRs.toFixed(1)}%` : "--"}</b></div>
              <div class="hz-deai-kpi"><span>20日均额</span><b>${nb.ma20_amt_wan ? `${(Number(nb.ma20_amt_wan) / 10000).toFixed(1)}亿` : "--"}</b></div>
            </div>
            <div class="hz-deai-foot">
              <span class="hz-deai-status"><i class="hz-deai-dot ${distPct <= 0 ? "is-ok" : "is-muted"}"></i>${esc(gapTxt)} · ${esc(footHint)}</span>
              ${inWl
                ? `<button type="button" class="hz-deai-btn is-muted" disabled>已在自选</button>`
                : `<button type="button" class="hz-deai-btn" data-v23-near-add="${esc(nSid)}" data-name="${esc(nb.name || nCode)}">+ 自选</button>`}
            </div>
          </article>`;
      }).join("")}</div>` : `<div class="v25-scr-empty-card"><div class="v25-empty-title">当前暂无临近突破标的</div><div class="v25-empty-sub">大盘走弱时个股普遍远离高点门槛，企稳后将自动浮现。</div></div>`;
    } else {
      const allRej = allInterceptedList;
      listHtml = allRej.length ? `<div class="v25-scr-grid hz-deai-grid">${allRej.map((r) => {
        const indTxt = _cleanInd(r.industry);
        const rIs20 = v23Is20cm(r.code);
        const rRs = Number(r.rs60_pct);
        const rsCls = Number.isFinite(rRs) ? (rRs > 0 ? "is-up" : (rRs < 0 ? "is-dn" : "")) : "";
        return `
        <article class="v25-stock-card hz-deai-card is-rejected" role="button" tabindex="0" data-v23-scr-jump="${esc(r.secid)}" data-v23-scr-name="${esc(r.name)}">
          <div class="hz-deai-head">
            <div class="hz-deai-title">
              <strong class="hz-deai-name">${esc(r.name)}</strong>
              <span class="hz-deai-code">${esc(r.code)}</span>
              ${rIs20 ? `<span class="hz-deai-board">20cm</span>` : ""}
              ${indTxt ? `<span class="hz-deai-ind">${esc(indTxt)}</span>` : ""}
            </div>
            <div class="hz-deai-price" data-quote-code="${esc(r.secid)}" data-quote-field="price" data-quote-prefix="¥">¥${fmtPx(r.close)}</div>
          </div>
          <div class="hz-deai-metrics">
            <div class="hz-deai-kpi"><span>综合评分</span><b>${Number.isFinite(Number(r.net_alpha_v2)) ? Number(r.net_alpha_v2).toFixed(1) : "--"}</b></div>
            <div class="hz-deai-kpi"><span>趋势分</span><b>${Number.isFinite(Number(r.bull_score_v2)) ? Number(r.bull_score_v2).toFixed(1) : "--"}</b></div>
            <div class="hz-deai-kpi"><span>20日波动</span><b>${Number.isFinite(Number(r.fake_risk_v2)) ? `${Number(r.fake_risk_v2).toFixed(1)}%` : "--"}</b></div>
            <div class="hz-deai-kpi"><span>60日涨幅</span><b class="${rsCls}">${Number.isFinite(rRs) ? `${rRs >= 0 ? "+" : ""}${rRs.toFixed(1)}%` : "--"}</b></div>
          </div>
          <div class="hz-deai-foot">
            <span class="hz-deai-status is-wrap"><i class="hz-deai-dot is-rose"></i>${esc(r.reject_reason || "双核门槛未达标")}</span>
            <span class="hz-deai-link">看行情 ›</span>
          </div>
        </article>`;
      }).join("")}</div>` : `<div class="v25-scr-empty-card"><div class="v25-empty-title">今日暂无触发信号被风控拦截的标的</div><div class="v25-empty-sub">当前扫描股票中暂无触发买点后被风控拦截的标的。</div></div>`;
    }

    root.innerHTML = `
      ${hzNotice(u1)}
      <div class="v25-scr-shell">
        <header class="v25-scr-head">
          <div class="v25-scr-head-main">
            <div class="v25-scr-title-line">
              <h2 class="v23-scr-title">智能选股漏斗</h2>
              <span class="v26-eng-badge">趋势领涨精选</span>
            </div>
            <div class="v25-scr-meta-line">
              <span class="v23-breadth-bar ${bTier}">市场温度 ${breadth !== null ? `${breadth.toFixed(1)}%` : "--"} · ${bLabel}</span>
              <span class="v25-meta-chip">进攻仓位 <b>${tgtExp.toFixed(0)}%</b></span>
              <span class="v25-meta-chip">精选标准 <b>趋势≥${minBull} · 风险≤${maxFake}</b></span>
              ${(() => {
                const _bl = (u1 && u1.data_baseline) || {};
                const _blTxt = _bl.label || (u1 && u1.snapshot_date ? `日线样本（${u1.snapshot_date}）` : "");
                const _h3 = md.l1_hs300_bull;
                const _cy = md.l1_cyb_bull;
                const _l1Txt = (_h3 != null || _cy != null)
                  ? ` · 滤网：沪深300(${_h3 === true ? "多头" : (_h3 === false ? "空头" : "--")}) / 创业板(${_cy === true ? "多头" : (_cy === false ? "空头" : "--")})`
                  : "";
                return _blTxt ? `<span class="v25-meta-chip v25-baseline-chip" title="当前选股结果所基于的行情时点与L1大盘滤网状态">数据基准 <b>${esc(_blTxt)}</b>${esc(_l1Txt)}</span>` : "";
              })()}
              ${(() => {
                const isWideRef = Boolean(u1 && u1.wide_kline_refreshing);
                const isUnivRef = Boolean(u1 && u1.universe_refreshing);
                if (!isWideRef && !isUnivRef) return "";
                if (_todayWarmPollCapped) {
                  return `<button type="button" class="v15-sentinel-pill v25-pool-progress-badge is-retry" id="v25ScrWarmRetryBtn" role="status">后台仍在同步 · 点此刷新</button>`;
                }
                const prog = (u1 && u1.wide_kline_progress) || null;
                const done = Number(prog && prog.done);
                const total = Number(prog && prog.total);
                let txt = "全市场股池同步中…";
                if (isWideRef) {
                  const isCd = Boolean(prog && prog.paused_cooldown);
                  if (Number.isFinite(done) && Number.isFinite(total) && total > 0) {
                    txt = isCd ? `数据源冷却中 ${done}/${total}` : `缓存补齐 ${done}/${total}`;
                  } else {
                    txt = isCd ? "数据源冷却中…" : "缓存补齐中…";
                  }
                }
                return `<span class="v15-sentinel-pill v25-pool-progress-badge" role="status"><span class="v25-pool-pulse-dot" aria-hidden="true"></span>${esc(txt)}</span>`;
              })()}
            </div>
          </div>
          <div class="v25-scr-head-actions"><button type="button" class="v15-btn-ghost v25-glossary-trigger" id="v25ScrGlossaryBtn" title="查看综合分 / 趋势分 / 风险分 / 60日强弱含义">? 指标说明</button><button type="button" class="v15-btn-ghost" id="v23ScrRefreshBtn" title="重新读取行情并核对当前档位">重新核对</button></div>
        </header>
        
        <div class="q5-analysis">${funnelHtml}${lensSummary(u1)}</div>
        ${(() => {
          const _srcList = _v23ScrFilter === "eligible" ? normCands : (_v23ScrFilter === "near" ? nearBreakouts : allInterceptedList);
          const _bc = { all: _srcList.length, main: 0, chinext: 0, star: 0 };
          _srcList.forEach((it) => { const b = _v25BoardOfCode(it && (it._pure || it.code)); if (_bc[b] != null) _bc[b] += 1; });
          const _tabs = [
            { k: "all", lbl: `全部 (${_bc.all})` },
            { k: "main", lbl: `主板 (${_bc.main})` },
            { k: "chinext", lbl: `创业板 (${_bc.chinext})` },
            { k: "star", lbl: `科创板 (${_bc.star})` },
          ];
          return `<div class="v25-board-filter-bar" role="tablist" aria-label="板块筛选" style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin:8px 0 10px;">
            <span style="font-size:12px;opacity:.7;margin-right:2px;">板块筛选：</span>
            ${_tabs.map((t) => `<button type="button" role="tab" aria-selected="${_v25CurBoard === t.k ? "true" : "false"}" class="v25-prof-btn ${_v25CurBoard === t.k ? "is-active" : ""}" data-v25-board-filter="${t.k}">${t.lbl}</button>`).join("")}
          </div>`;
        })()}
        ${listHtml}
      </div>`;
    mountV25SandFunnelIn(root);
    if (_v25CurBoard !== "all") {
      let _visCnt = 0;
      root.querySelectorAll(".v25-stock-card").forEach((card) => {
        const b = _v25BoardOfCode(card.dataset.v23ScrJump || "");
        const show = (b === _v25CurBoard);
        card.style.display = show ? "" : "none";
        if (show) _visCnt += 1;
      });
      if (_visCnt === 0) {
        const grid = root.querySelector(".v25-scr-grid");
        if (grid) {
          const emptyDiv = document.createElement("div");
          emptyDiv.className = "v25-scr-empty-card";
          emptyDiv.style.gridColumn = "1 / -1";
          const bName = _v25CurBoard === "chinext" ? "创业板" : (_v25CurBoard === "star" ? "科创板" : "主板");
          emptyDiv.innerHTML = `<div class="v25-empty-title">当前分类下暂无${bName}标的</div><div class="v25-empty-sub">可切换「全部」或其他板块查看，或点击右上角刷新同步最新行情。</div>`;
          grid.appendChild(emptyDiv);
        }
      }
    }
    root.querySelectorAll("[data-v25-board-filter]").forEach((bb) => {
      bb.onclick = () => {
        const nb = bb.dataset.v25BoardFilter || "all";
        if (nb === window.__hzV25ScrBoard) return;
        window.__hzV25ScrBoard = nb;
        renderV23ScreenerDom(root, _v23ScrData);
      };
    });

    root.querySelectorAll("[data-v23-near-add]").forEach((btn) => {
      btn.onclick = async (e) => {
        if (e && typeof e.stopPropagation === "function") e.stopPropagation();
        if (btn.disabled) return;
        const sid = btn.dataset.v23NearAdd;
        const nm = btn.dataset.name || sid;
        btn.disabled = true;
        btn.textContent = "添加中…";
        try {
          const wRes = await v15PostJsonWithCsrf("/api/watchlist", { action: "add", secid: sid, hint: { secid: sid, name: nm } }, 20000);
          if (!wRes || wRes.ok === false) throw new Error((wRes && wRes.error) || "加入自选失败");
          if (Array.isArray(wRes.watchlist) && typeof window.__hzSetWinWatchlist === "function") window.__hzSetWinWatchlist(wRes.watchlist);
          btn.textContent = "已在自选";
          btn.classList.add("is-added");
          showMsg("已加入自选", `${nm} 已加入自选列表`, "success");
        } catch (err) {
          btn.disabled = false;
          btn.textContent = "+ 自选跟踪";
          showMsg("加入自选失败", (err && err.message) || "请稍后重试", "warn");
        }
      };
    });
    const refBtn = root.querySelector("#v23ScrRefreshBtn");
    if (refBtn) refBtn.onclick = async () => {
      refBtn.disabled=true;refBtn.textContent="核对中…";
      try { await renderV23Screener(true); } finally {refBtn.disabled=false;refBtn.textContent="重新核对";}
    };
    const scrWarmRetryBtn = root.querySelector("#v25ScrWarmRetryBtn");
    if (scrWarmRetryBtn) scrWarmRetryBtn.onclick = () => {  renderV23Screener(true); };
    root.querySelectorAll("[data-v23-scr-filter]").forEach((btn) => {
      btn.onclick = () => {
        const shouldScroll = btn.dataset.v23ScrScroll === "1";
        _v23ScrFilter = btn.dataset.v23ScrFilter || "eligible";
        renderV23ScreenerDom(root, _v23ScrData || u1);
        if (shouldScroll) {
          const listEl = root.querySelector(".v25-scr-grid, .v25-scr-empty-card");
          if (listEl && typeof listEl.scrollIntoView === "function") {
            const _lr = listEl.getBoundingClientRect(); if (_lr.bottom > window.innerHeight - 12 || _lr.top < 56) listEl.scrollIntoView({ behavior: "smooth", block: "nearest" });
          }
        }
      };
    });
    root.querySelectorAll("[data-v23-scr-buy]").forEach((btn) => {
      if (u1._hzStage || u1.research_only || u1.offline_fallback) { btn.disabled = true; btn.textContent = "仅查看"; return; }
      btn.onclick = (e) => {
        if (e && typeof e.stopPropagation === "function") e.stopPropagation();
        openQuickTradeModal({
          side: "buy", secid: btn.dataset.v23ScrBuy, name: btn.dataset.name,
          price: Number(btn.dataset.price || 0), shares: Number(btn.dataset.shares || 100), stop_price: Number(btn.dataset.stop || 0),
        });
      };
    });
    root.querySelectorAll("[data-v23-scr-jump]").forEach((card) => {
      const _go = () => {
        const sid = card.dataset.v23ScrJump;
        const nm = card.dataset.v23ScrName || "";
        jumpToQuote(sid, nm, drillMap.get(normCodeKey(sid)) || null);
      };
      card.onclick = _go;
      card.onkeydown = (ev) => { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); _go(); } };
    });
    root._lensKey=JSON.stringify([lensKey(u1), _v23ScrFilter, window.__hzV25ScrBoard || "all", _todayWarmPollCapped]);
  }

  // One account-aware result for both Today and the funnel. No second U1 request.
  async function renderV23Screener(forceRefresh, opts) {
    const root=document.getElementById("v23ScreenerRoot");
    if(!root)return;
    v23SyncPoolViewMode(_v23ScrMode);
    if(_v23ScrData && hzCurrent(_v23ScrData) && _v23ScrData._hzDay===hzStamp()) {
      renderV23ScreenerDom(root,_v23ScrData);
      if(!forceRefresh && !opts?.profileSwitch && _todayWarmPollTimer)return true;
    } else if(!root.querySelector(".v25-scr-shell")) root.textContent="正在核对今日股票池…";
    return renderToday(forceRefresh,opts);
  }

  function patchTodayDynamicSlots(root, acc, acts, sells, buys, holds) {
    const qItems = [];
    const baseTs = _todayData ? (_todayData.quote_ts ?? _todayData.ts) : undefined;
    const basePrev = Boolean(_todayData && _todayData.is_prev_day);
    const pushQ = (o) => {
      if (!o) return;
      const sid = v23NormSecid(o.secid || o.code);
      const px = Number(o.price);
      if (sid && Number.isFinite(px) && px > 0) {
        qItems.push({
          secid: sid, price: px, change_pct: o.change_pct, prev_close: o.prev_close,
          volume: o.volume, volume_unit: o.volume_unit, amount: o.amount,
          quote_ts: o.quote_ts ?? o.ts ?? o.updated_at ?? baseTs,
          is_prev_day: Boolean(o.is_prev_day || o.stale || basePrev),
          is_rolling_24h: o.is_rolling_24h,
        });
      }
    };
    sells.forEach(pushQ);
    buys.forEach(pushQ);
    holds.forEach(pushQ);
    if (qItems.length) patchRealtimeQuotes({ quotes: qItems, quote_ts: baseTs, is_prev_day: basePrev }, "t1_today");
    setTextIfChanged(root.querySelector('[data-v15-today="total_capital"]'), fmtMoney(acc.total_capital));
    setTextIfChanged(root.querySelector('[data-v15-today="remaining_cash"]'), fmtMoney(acc.cash != null ? acc.cash : acts.remaining_cash));
  }

  const _WIN_TODAY_CACHE_KEY = "hz_v15_win_today_cache_v1";
  let _todayInflight = false;
  let _todayWarmPollTimer = null;
  let _todayWarmPollCount = 0;
  let _todayWarmPollCapped = false;
  const _TODAY_WARM_POLL_MAX = 12;
  const _TODAY_WARM_POLL_MS = 10000;
  function stopTodayWarmPoll(resetCount) {
    if (_todayWarmPollTimer) {
      clearTimeout(_todayWarmPollTimer);
      _todayWarmPollTimer = null;
    }
    if (resetCount) {
      _todayWarmPollCount = 0;
      _todayWarmPollCapped = false;
    }
  }
  function _readWinTodaySnapshot() {
    try {
      const raw = localStorage.getItem(_WIN_TODAY_CACHE_KEY);
      if (!raw) return null;
      const obj = JSON.parse(raw);
      if (!obj || !obj.ok || !(obj.account || obj.u1_portfolio)) return null;
      if (hzPending(obj) || hzPending(obj.u1_portfolio) || obj._hzStage) return null;
      const savedAt = Number(obj._saved_at || 0);
      if (savedAt > 0 && (Date.now() - savedAt) > 4 * 3600 * 1000) return null;
      const savedDay = String(obj._saved_day || "").slice(0, 10);
      const curDay = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
      if (savedDay && curDay && savedDay !== curDay) return null;
      const wantP = String(localStorage.getItem("hz_u1_profile") || "").trim().toLowerCase();
      const snapP = String(obj.u1_profile || (obj.u1_portfolio && obj.u1_portfolio.u1_profile) || "").trim().toLowerCase();
      if (wantP && snapP && wantP !== snapP) return null;
      return obj;
    } catch (_) { return null; }
  }
  function _writeWinTodaySnapshot(data) {
    try {
      if (!data || !data.ok) return;
      if (data.swr_refreshing || data.overlay_refreshing || (data.u1_portfolio && (data.u1_portfolio.swr_refreshing || data.u1_portfolio.overlay_refreshing))) return;
      const u1Raw = data.u1_portfolio && typeof data.u1_portfolio === "object" ? data.u1_portfolio : null;
      const _snapProf = "dual_leader_4s";
      const u1Slim = u1Raw ? {
        ok: true,
        engine: u1Raw.engine,
        u1_profile: _snapProf,
        universe_count: Number(u1Raw.universe_count || 0),
        hard_excluded_count: Number(u1Raw.hard_excluded_count || 0),
        dual_rejected_count: Number(u1Raw.dual_rejected_count || 0),
        funnel_stats: u1Raw.funnel_stats || {},
        macro_dashboard: u1Raw.macro_dashboard || {},
        today_orders: u1Raw.today_orders || {},
        ranked_candidates: Array.isArray(u1Raw.ranked_candidates) ? u1Raw.ranked_candidates.slice(0, 30) : [],
        near_breakouts: Array.isArray(u1Raw.near_breakouts) ? u1Raw.near_breakouts.slice(0, 10) : [],
        warnings: Array.isArray(u1Raw.warnings) ? u1Raw.warnings.slice(0, 5) : [],
        holdings_diagnosis: Array.isArray(u1Raw.holdings_diagnosis) ? u1Raw.holdings_diagnosis : [],
        universe_stats: u1Raw.universe_stats || {},
      } : null;
      const slim = {
        ok: true,
        _saved_at: Date.now(),
        _saved_day: new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10),
        u1_profile: _snapProf,
        active_engine: data.active_engine || _engine,
        session_meta: data.session_meta || {},
        market_weather: data.market_weather || {},
        account: data.account || {},
        smart_v14: data.smart_v14 || {},
        actions: data.actions || {},
        holdings_preview: Array.isArray(data.holdings_preview) ? data.holdings_preview : [],
        u1_portfolio: u1Slim,
      };
      localStorage.setItem(_WIN_TODAY_CACHE_KEY, JSON.stringify(slim));
    } catch (_) {}
  }

  function _renderTodayPicksBox(detail) {
    const box = document.querySelector("#v2027TodayPicksCard");
    if (!box) return;
    const latestU1 = (detail && (v23ExtractU1(detail) || (Array.isArray(detail.ranked_candidates) || Array.isArray(detail.near_breakouts) ? detail : null)))
      || v23ExtractU1(_todayData)
      || _v23ScrData
      || null;
    const cCnt = Array.isArray(latestU1 && latestU1.ranked_candidates) ? latestU1.ranked_candidates.length : 0;
    const nCnt = Array.isArray(latestU1 && latestU1.near_breakouts) ? latestU1.near_breakouts.length : 0;
    box.innerHTML = `
      <div class="v23-picks-bar">
        <span>组合选股：候选 <b>${cCnt}</b> 只 · 临近突破 <b>${nCnt}</b> 只</span>
        <button type="button" class="v15-link-btn" id="v2027TodayGoPoolBtn">选股漏斗 →</button>
      </div>`;
    const goBtn = box.querySelector("#v2027TodayGoPoolBtn");
    if (goBtn) {
      goBtn.onclick = () => {
        v23SyncPoolViewMode("barbell");
        const nav = document.querySelector('[data-hub-page="pool"]') || document.querySelector('[data-page="pool"]');
        if (nav) nav.click();
        else setTimeout(() => renderV23Screener(false), 30);
      };
    }
  }

  async function renderToday(forceRefresh, opts) {
    const root = document.getElementById("v15TodayRoot");
    if (!root) return;
    const _isProfSw = Boolean(opts && opts.profileSwitch);
    const nowTs = Date.now();
    // v23.9.0: in-flight guard — never let background timer abort an active cold-start scan (v26.0: allow instant profile switch)
    if (!forceRefresh && !_isProfSw && _todayInflight) return;
    if (!forceRefresh && !_isProfSw && _todayData && hzCurrent(_todayData) &&
        _todayData._hzDay === hzStamp() && Date.now()-hzTodayAt < (getActivePage()==="pool" ? 300000 : 55000) && _todaySig && root.querySelector(".v15-header-bar")) return;
    if (!forceRefresh && !_isProfSw && nowTs - _lastTodayTriggerTs < 180) return;
    _lastTodayTriggerTs = nowTs;
    if ((forceRefresh || _isProfSw) && _todayAbortCtrl) { try { _todayAbortCtrl.abort(); } catch (_) {} _todayAbortCtrl = null; }
    _todayAbortCtrl = typeof AbortController === "function" ? new AbortController() : null;
    _todayInflight = true;
    const reqSeq = ++_todayReqSeq;

    const _paintTodayFromData = (data, isSnap) => {
      const acc = data.account || {};
      const sm = data.smart_v14 || {};
      const acts = data.actions || {};
      const u1 = v23ExtractU1(data);
      if (u1 && !isSnap) {
        const _keepPrevScr = Boolean(_v23ScrData && _v23ScrData._hzDay === hzStamp() && Number(_v23ScrData.universe_count || 0) > 0 && Number(u1.universe_count || 0) === 0 && hzPending(data));
        if (!_keepPrevScr) {
          _v23ScrData = {...u1, _hzStage:data._hzStage, research_only:!!(u1.research_only || data.research_only || data.offline_fallback || data._offline_snapshot), _hzDay:hzStamp()};
          if(getActivePage()==="pool") renderV23ScreenerDom(document.getElementById("v23ScreenerRoot"),_v23ScrData);
        }
      }
      const u1Orders = (u1 && u1.today_orders && typeof u1.today_orders === "object") ? u1.today_orders : null;
      const u1Macro = (u1 && u1.macro_dashboard && typeof u1.macro_dashboard === "object") ? u1.macro_dashboard : {};
      const u1Cands = (u1 && Array.isArray(u1.ranked_candidates)) ? u1.ranked_candidates : [];
      const u1DiagList = (u1 && Array.isArray(u1.holdings_diagnosis)) ? u1.holdings_diagnosis : [];
      const _isDeferredSell = (o) => Boolean(o && (o.deferred || o.locked || String(o.sell_type || o.reason_code || o.status || "").toUpperCase() === "DEFER_SELL"));
      const _isCnTodayBuy = (o) => { const s = String((o && (o.secid || o.code)) || "").trim(); const pure = normCodeKey(s); return (/^(?:0|1)\.\d{6}$|^\d{6}$/.test(s) || /^(?:sh|sz)\d{6}$/i.test(s)) && !/^(43|83|87|92)\d{4}$/.test(pure); };
      const sells = (u1Orders && Array.isArray(u1Orders.sells))
        ? u1Orders.sells.filter((x) => x && typeof x === "object")
        : (Array.isArray(acts.sell) ? acts.sell : []).filter((x) => x && typeof x === "object");
      const deferSells = u1DiagList
        .filter((d) => d && String(d.status || "").toUpperCase() === "DEFER_SELL")
        .filter((d) => !sells.some((s) => normCodeKey(s.secid || s.code) === normCodeKey(d.secid || d.code)))
        .map((d) => Object.assign({}, d, { deferred: true, sell_type: "DEFER_SELL" }));
      const allSellStream = sells.concat(deferSells);
      const buys = (u1Orders && Array.isArray(u1Orders.buys))
        ? u1Orders.buys.filter((x) => x && typeof x === "object" && _isCnTodayBuy(x))
        : (Array.isArray(acts.buy) ? acts.buy : []).filter((x) => x && typeof x === "object" && _isCnTodayBuy(x));
      const holds = (Array.isArray(data.holdings_preview) ? data.holdings_preview : []).filter((x) => x && typeof x === "object");
      const skipNotes = Array.isArray(acts.skipped_notes) ? acts.skipped_notes : [];
      const nextSig = `${data._lensVerify}|${JSON.stringify([acc.cash,acc.total_capital,acc.total_equity,acc.holdings_count,u1Macro.max_slots,u1Macro.active_slots,u1Macro.target_cash_pct,u1Macro.post_rebalance_exposure_pct])}|${computeTodaySig(data, sells, buys, holds, skipNotes)}|snap:${isSnap}|cap:${_todayWarmPollCapped ? 1 : 0}`;
      const canPatch = !isSnap && !forceRefresh && Boolean(_todayData) && Boolean(_todaySig) && nextSig === _todaySig && Boolean(root.querySelector(".v15-header-bar"));
      _todayData = data; _todayFetchedAt = Date.now();
      HaoziQuoteStore.hydratePortfolio(_todayData, _holdingsData);
      const mw = data.market_weather || {};
      if (typeof window.__v60SyncWeatherFallback === "function") {
        try { window.__v60SyncWeatherFallback(mw); } catch (_) {}
      }
      if (canPatch) {
        patchTodayDynamicSlots(root, acc, acts, sells, buys, holds);
        const sb = root.querySelector(".v23-swr-sync-badge, .v15-header-bar .v20-session-pill");
        if (sb) {
          const pillHtml = formatSessionFreshnessPill(data.session_meta, _todayFetchedAt);
          if (pillHtml) sb.outerHTML = pillHtml; else sb.remove();
        }
        return true;
      }
      _todaySig = nextSig;

      ensureV16Styles();
      const todayDrillMap = new Map();

      const breadth = Number.isFinite(Number(u1Macro.breadth50_pct ?? u1Macro.breadth40_pct)) ? Number(u1Macro.breadth50_pct ?? u1Macro.breadth40_pct) : null;
      const bTier = breadth === null ? "is-balanced" : (breadth < 25 ? "is-defense" : (breadth < 45 ? "is-balanced" : "is-attack"));
      const _bTgtPct = Number.isFinite(Number(u1Macro.buy_target_exposure_pct ?? u1Macro.target_exposure_pct)) ? Math.round(Number(u1Macro.buy_target_exposure_pct ?? u1Macro.target_exposure_pct)) : (bTier === "is-defense" ? 0 : (bTier === "is-balanced" ? 50 : 100));
      const _bTrimPct = Number.isFinite(Number(u1Macro.trim_target_exposure_pct ?? u1Macro.target_exposure_pct)) ? Math.round(Number(u1Macro.trim_target_exposure_pct ?? u1Macro.target_exposure_pct)) : _bTgtPct;
      const _bChg5 = (u1Macro.breadth_chg5_pct != null && Number.isFinite(Number(u1Macro.breadth_chg5_pct))) ? Number(u1Macro.breadth_chg5_pct) : null;
      const _bmLblDesk = String(u1Macro.bm_label || "");
      const _microSkipCntDesk = Number(u1Macro.micro_trim_skipped_cnt || 0);
      const _microSkipNoteDesk = String(u1Macro.micro_trim_skipped_note || "");
      const _strict10RejDesk = Number((u1 && u1.funnel_summary && u1.funnel_summary.strict_10cm_rejected_cnt) || 0);
      const bLabel = _bmLblDesk || (breadth === null ? "宽度同步中" : (breadth < 25 ? "防守 0%" : (u1Macro.vol_throttle_active ? `波动降档 ${_bTgtPct}%` : (breadth < 45 ? `均衡 ${_bTgtPct}%` : `进攻 ${_bTgtPct}%`))));
      const bFill = breadth === null ? 0 : Math.max(4, Math.min(100, Math.round(breadth)));
      const portVol = (u1Macro.port_vol_20_pct != null && Number.isFinite(Number(u1Macro.port_vol_20_pct))) ? Number(u1Macro.port_vol_20_pct) : null;
      const volThrottled = Boolean(u1Macro.vol_throttle_active);
      const volFill = portVol !== null ? Math.max(4, Math.min(100, Math.round((portVol / 25) * 100))) : 0;
      const tgtExp = Number.isFinite(Number(u1Macro.target_exposure_pct)) ? Number(u1Macro.target_exposure_pct) : (Number.isFinite(Number(mw && mw.target_pct)) ? Number(mw.target_pct) : 0);
      const curExp = Number.isFinite(Number(u1Macro.current_exposure_pct)) ? Number(u1Macro.current_exposure_pct) : 0;
      const postExp = Number.isFinite(Number(u1Macro.post_rebalance_exposure_pct)) ? Number(u1Macro.post_rebalance_exposure_pct) : curExp;
      const activeProf = _v25NormProf(data.u1_profile || (u1 && u1.u1_profile) || u1Macro.profile || (typeof localStorage !== "undefined" ? localStorage.getItem("hz_u1_profile") : ""));
      try { if (!isSnap && typeof localStorage !== "undefined") localStorage.setItem("hz_u1_profile", activeProf); } catch (_) {}
      const profInfo = _v25ProfMeta[activeProf] || _v25ProfMeta.dual_leader_4s;
      const maxSlots = Number.isFinite(Number(u1Macro.eff_max_slots)) && Number(u1Macro.eff_max_slots) > 0 ? Number(u1Macro.eff_max_slots) : (Number.isFinite(Number(u1Macro.max_slots)) && Number(u1Macro.max_slots) > 0 ? Number(u1Macro.max_slots) : profInfo.slots);
      const activeSlots = Number.isFinite(Number(u1Macro.active_slots)) ? Number(u1Macro.active_slots) : holds.length;
      const hardExclCnt = Number(u1Macro.hard_excluded_count ?? (u1 && u1.hard_excluded_count) ?? 0) || 0;
      const dualRejCnt = Number(u1Macro.dual_rejected_count ?? (u1 && u1.dual_rejected_count) ?? 0) || 0;
      const v25FilterTotal = hardExclCnt + dualRejCnt;
      const targetCashPct = num(u1Macro.target_cash_pct != null ? u1Macro.target_cash_pct : acts.remaining_cash_pct, 0);
      const allocMode = hzGetAllocMode();
      if (u1 && u1.defensive_quotes && typeof u1.defensive_quotes === "object") window.__hzLastDefQuotes = u1.defensive_quotes;
      const totalEqVal = Number(acc.total_equity != null ? acc.total_equity : (acc.total_capital || 0));
      const _tgtExpAlreadyNorm = Boolean(u1 && u1.alloc_mode === allocMode && u1Macro && u1Macro.exposure_denominator === "total_equity");
      const _rawTgtForPlan = (_tgtExpAlreadyNorm && allocMode === "barbell_75_25") ? Math.min(100, tgtExp / 0.75) : tgtExp;
      const allocPlan = hzComputeAllocPlan(totalEqVal, _rawTgtForPlan, curExp, postExp, allocMode);
      if (u1 && u1.alloc_plan && u1.alloc_plan.mode === allocMode) {
        allocPlan.backendTrims = Array.isArray(u1.alloc_plan.barbell_trims) ? u1.alloc_plan.barbell_trims : [];
        allocPlan.t0BondLiquidMv = Number(u1.alloc_plan.t0_bond_liquid_mv || 0);
        allocPlan.bondSellForEq = Number(u1.alloc_plan.bond_sell_for_eq || 0);
        if (Number.isFinite(Number(u1.alloc_plan.cur_eq_pct))) allocPlan.effCurEqPct = Number(u1.alloc_plan.cur_eq_pct);
        if (Number.isFinite(Number(u1.alloc_plan.eff_post_eq_pct))) allocPlan.effPostEqPct = Number(u1.alloc_plan.eff_post_eq_pct);
        if (Array.isArray(u1.alloc_plan.etfs) && u1.alloc_plan.etfs.length) allocPlan.etfs = u1.alloc_plan.etfs;
      }
      const headlineTxt = (u1Orders && u1Orders.summary_headline) ? String(u1Orders.summary_headline) : String(sm.headline || "正在生成今日执行指令");
      const _hasBackendAllocMatch = Boolean(u1 && u1.alloc_plan && u1.alloc_plan.mode === allocMode);
      const _liveBarbellTrims = _hasBackendAllocMatch && Array.isArray(u1.alloc_plan.barbell_trims)
        ? u1.alloc_plan.barbell_trims.filter((t) => t && !_isDeferredSell(t) && !t.t1_locked && num(t.shares, 0) > 0 && num(t.price, 0) > 0)
        : [];
      const _liveDefActions = _hasBackendAllocMatch && Array.isArray(u1.alloc_plan.etfs)
        ? u1.alloc_plan.etfs.filter((ef) => {
            if (!ef || num(ef.price, 0) <= 0) return false;
            const act = String(ef.action || "").toUpperCase();
            if (act === "SELL") return num(ef.held_shares, 0) > 0 && num(ef.delta_shares != null ? ef.delta_shares : ef.action_shares, 0) >= 100;
            if (act === "BUY") return num(ef.delta_shares, 0) >= 100;
            return false;
          })
        : [];
      const hasActionOrders = (sells.filter((x) => !_isDeferredSell(x)).length + buys.length + _liveBarbellTrims.length + _liveDefActions.length) > 0;

      const _v15FmtTxt = (w) => {
        if (w === null || w === undefined) return "";
        if (typeof w === "string") return w;
        if (typeof w === "object") {
          const p = w.text ?? w.msg ?? w.message ?? w.label ?? w.title ?? w.detail ?? w.reason ?? w.code;
          return p != null && typeof p !== "object" ? String(p) : "";
        }
        return String(w);
      };
      const degHtml = (data.l1_degraded || data.degraded_warning)
        ? `<div class="v15-alert-strip is-warn" role="alert">⚠️ ${esc(_v15FmtTxt(data.degraded_warning) || "大盘指数数据缺失，当前为离线估算，请联网刷新后再下单")}</div>` : "";
      const univCnt = Number((u1 && u1.universe_count) || 0);
      const u1Warns = (u1 && Array.isArray(u1.warnings)) ? u1.warnings.filter(Boolean) : [];
      const _sigGate = (u1 && u1.signal_gate && u1.signal_gate.badge) ? u1.signal_gate : null;
      const _sigGateHtml = _sigGate ? `<div class="v25-sync-strip" role="status" data-sig-gate="${esc(_sigGate.phase || "")}"><span>${_sigGate.phase === "INTRADAY_PREVIEW" ? "⏳" : (_sigGate.phase === "LATE_CONFIRM" ? "🔔" : "🔒")}</span><span>${esc(_sigGate.badge)}${_sigGate.beijing_time ? `（北京时间 ${esc(_sigGate.beijing_time)}）` : ""}</span></div>` : "";
      const poolWarnHtml = _sigGateHtml + u1Warns.map((w) => `<div class="v25-sync-strip" role="status"><span>ℹ️</span><span>${esc(_v15FmtTxt(w))}</span></div>`).join("");
      const skipHtml = skipNotes.length
        ? skipNotes.map(_v15FmtTxt).filter(Boolean).map((n) => `<div class="v15-alert-strip is-info">ℹ️ ${esc(n)}</div>`).join("") : "";

      const renderStreamCard = (o, isBuy) => {
        const rawShares = o.shares != null ? o.shares : o.delta_shares;
        const sh = Math.abs(Number(rawShares || 0));
        const px = Number(o.price || 0);
        const code = v23NormSecid(o.secid || o.code || "");
        const pureCode = normCodeKey(code);
        const name = String(o.name || pureCode || code);
        const sym = currencySymbolOf(code, o.currency);
        const stopRefVal = Number(o.stop_ref != null ? o.stop_ref : (o.stop_price || 0));
        const isFracOrder = /^(?:crypto|105|106|107)\./i.test(code);
        const isStarBoard = /^(688|689)\d{3}$/.test(pureCode);
        const fracSh = Number(num(sh, 0).toFixed(8));
        const isLotInfeasible = Boolean(isBuy && o.lot_feasible === false);
        const isPureWeightOrder = Boolean(isBuy && o.pure_weight_mode === true);
        const baseOrderShares = (isLotInfeasible || isPureWeightOrder)
          ? 0
          : (isFracOrder
            ? (fracSh > 0 ? fracSh : (/^crypto\./i.test(code) ? 0.1 : 1))
            : (Math.round(num(sh, isStarBoard ? 200 : 100)) || (isStarBoard ? 200 : 100)));
        const _uiScale = (u1 && u1.alloc_mode === allocMode) ? 1.0 : allocPlan.eqScale;
        const orderShares = (isBuy && _uiScale < 0.999)
          ? hzScaleSharesForAlloc(baseOrderShares, code, _uiScale)
          : baseOrderShares;
        const estAmt = (isBuy && _uiScale < 0.999 && px > 0)
          ? (px * orderShares)
          : Number(o.est_amount || (px > 0 ? px * orderShares : 0));
        const sellType = String(o.sell_type || o.reason_code || o.status || "").toUpperCase();
        const isDeferred = Boolean(o.deferred) || sellType === "DEFER_SELL";
        const isSignalExit = !isBuy && sellType === "SIGNAL_EXIT";
        const isMacroTrim = !isBuy && sellType === "MACRO_TRIM";
        const rawTargetW = Number(o.target_weight_pct || 0);
        const targetW = isBuy ? (rawTargetW * allocPlan.eqScale) : rawTargetW;
        const _maxSlotW = Math.max(12, Math.ceil((100 * allocPlan.eqScale) / Math.max(1, maxSlots)));
        const wFill = Math.max(8, Math.min(100, Math.round((targetW / _maxSlotW) * 100)));

        const badgeHtml = isBuy
          ? `${isStarBoard ? `<span class="v23-star-tag">科创 ≥200股</span>` : `<span class="v23-lot-tag">合法整手</span>`}`
          : (isDeferred
            ? `<span class="v23-action-tag is-defer">顺延待卖</span>`
            : (isSignalExit
              ? `<span class="v23-action-tag is-signal-exit">信号离场</span>`
              : (isMacroTrim ? `<span class="v23-action-tag is-macro-trim">风控减仓</span>` : `<span class="v23-action-tag is-sell">优先卖出</span>`)));

        const lampHtml = (isBuy || o.sig_flags || o.sig_cnt != null) ? renderV23LampRowHtml(o.sig_flags, o.sig_cnt) : "";
        const provenTxt = [o.timing_label, o.proven_badge].filter(Boolean).join(" · ");
        const provenHtml = (isBuy && provenTxt) ? `<div class="v23-exec-proven v15-order-proven">${esc(provenTxt)}</div>` : "";
        const cautionHtml = (isBuy && (o.caution_breakout || o.weather_alignment === "caution_breakout"))
          ? `<div class="v23-exec-caution v15-order-caution">⚠️ ${esc(o.weather_warning || "弱势突破 · 谨防假突破，建议半仓试探")}</div>` : "";
        const conflictHtml = isBuy ? buildConflictBadgeHtml(o.conflict_warning) : "";
        const lotNoticeHtml = (isLotInfeasible && o.lot_notice) ? `<div class="v23-exec-caution v15-order-caution">💡 ${esc(o.lot_notice)}</div>` : "";

        if (pureCode) {
          todayDrillMap.set(pureCode, {
            sig_flags: o.sig_flags || null,
            sig_cnt: o.sig_cnt != null ? Number(o.sig_cnt) : null,
            stop_ref: stopRefVal > 0 ? stopRefVal : null,
            target_weight_pct: targetW > 0 ? targetW : null,
            sell_type: sellType || null,
            reason: o.reason || "",
            name,
          });
        }

        const cardCls = isBuy ? "is-buy" : (isDeferred ? "is-defer" : (isSignalExit ? "is-signal-exit" : "is-macro-trim"));
        const weightBarHtml = (isBuy && targetW > 0) ? `
          <div class="v23-weight-row">
            <span class="v23-weight-lbl">目标权重 <b>${targetW.toFixed(1)}%</b> <small>(4%–${_maxSlotW}%)</small></span>
            <span class="v23-weight-track"><span class="v23-weight-fill" style="width:${wFill}%"></span></span>
          </div>` : "";

        const actionBtnHtml = isDeferred
          ? `<span class="v23-defer-note">次日开盘顺延</span>`
          : `<button type="button" class="v23-exec-trade-btn ${isBuy ? "is-buy" : "is-sell"}" data-v15-trade="${isBuy ? "buy" : "sell"}" data-secid="${esc(code)}" data-name="${esc(name)}" data-price="${num(px, 0)}" data-shares="${orderShares}" data-stop="${num(stopRefVal, 0)}">${isBuy ? "记已买" : "记已卖"}</button>`;

        return `
          <div class="v23-exec-card ${cardCls}">
            <div class="v23-exec-card-top">
              <div class="v15-order-main" role="button" tabindex="0" data-v15-jump="${esc(code)}" data-v15-jump-name="${esc(name)}" title="点击查看 ${esc(name)} K线与双核信号">
                <div class="v23-exec-ident">
                  <strong>${esc(name)}</strong>
                  <span class="v23-scr-code">${esc(pureCode || code)}</span>
                  ${(o.industry || o.sector) ? `<span class="v25-ind-pill">${esc(o.industry || o.sector)}</span>` : ""}
                  ${isBuy && o.entry_mode === "fresh" ? `<span class="v25-mode-pill is-fresh">新仓</span>` : (isBuy && o.entry_mode === "continuation" ? `<span class="v25-mode-pill is-continuation">延续</span>` : "")}
                  ${badgeHtml}
                  ${conflictHtml}
                </div>
                <div class="v23-exec-card-mid">
                  ${lampHtml}
                  ${weightBarHtml}
                </div>
                ${lotNoticeHtml}
                <div class="v23-exec-metrics">
                  <span>参考价 <b data-quote-code="${esc(code)}" data-quote-field="price" data-quote-prefix="${esc(sym)}">${esc(sym)}${fmtPx(px)}</b></span>
                  <span>${isPureWeightOrder ? `目标权重 <b>${targetW.toFixed(1)}%</b>` : (isLotInfeasible ? `手数提示 <b>不足${o.min_lot_shares || (isStarBoard ? 200 : 100)}股（保留槽位）</b>` : `数量 <b>${isFracOrder ? orderShares : orderShares.toLocaleString("zh-CN")}股</b>`)}</span>
                  <span>预估 <b>${estAmt > 0 ? fmtMoney(estAmt, sym) : "--"}</b></span>
                  ${isBuy
                    ? `<span>止损参考 <b>${stopRefVal > 0 ? `${sym}${fmtPx(stopRefVal)}` : "动态止损"}</b></span>`
                    : `<span>浮盈 <b class="${o.unreal_pnl_pct != null ? udCls(o.unreal_pnl_pct) : ""}">${o.unreal_pnl_pct != null ? fmtPct(o.unreal_pnl_pct) : "--"}</b></span>`}
                </div>
                ${o.reason ? `<div class="v23-exec-reason">${esc(o.reason)}</div>` : ""}
                ${provenHtml}
                ${cautionHtml}
              </div>
              ${actionBtnHtml}
            </div>
          </div>`;
      };

      const top5RowsHtml = u1Cands.slice(0, 5).map((c, idx) => {
        const sid = v23NormSecid(c.secid || c.code);
        const pure = normCodeKey(sid);
        const nm = String(c.name || pure);
        const scoreNum = Number(c.barbell_score);
        const scoreTxt = Number.isFinite(scoreNum) ? (scoreNum <= 2 ? (scoreNum * 100).toFixed(1) : scoreNum.toFixed(1)) : "--";
        const bullV2 = Number.isFinite(Number(c.bull_score_v2)) ? Math.round(Number(c.bull_score_v2)) : (Number.isFinite(Number(c.leader_pct_rank)) ? Math.round(Number(c.leader_pct_rank)) : "--");
        const fakeV2 = Number.isFinite(Number(c.fake_risk_v2)) ? Math.round(Number(c.fake_risk_v2)) : null;
        const lowP = Number.isFinite(Number(c.lowvol_pct_rank)) ? Math.round(Number(c.lowvol_pct_rank)) : "--";
        const indTxt = String(c.industry || c.sector || "").trim();
        const emRaw = String(c.entry_mode || "").trim().toLowerCase();
        const emTxt = emRaw === "fresh" ? "新仓" : (emRaw === "continuation" ? "延续" : "");
        const isSel = Boolean(c.selected) || !c.reject_reason;
        const rejTxt = isSel ? "✓ 入选" : (/相关|同源/.test(String(c.reject_reason || "")) ? "相关性拦截" : "观察/满槽");
        const stCls = isSel ? "is-selected" : (/相关|同源/.test(String(c.reject_reason || "")) ? "is-corr" : "is-full");
        if (pure && !todayDrillMap.has(pure)) {
          todayDrillMap.set(pure, {
            sig_flags: c.sig_flags || null,
            sig_cnt: Number(c.sig_cnt || 0),
            stop_ref: Number(c.stop_ref || 0) || null,
            barbell_score: Number.isFinite(scoreNum) ? scoreNum : null,
            target_weight_pct: Number(c.target_weight_pct || 0) || null,
            name: nm,
          });
        }
        return `
          <div class="v23-top5-row" role="button" tabindex="0" data-v15-jump="${esc(sid)}" data-v15-jump-name="${esc(nm)}">
            <span class="v23-scr-rank">#${String(Number(c.rank || (idx + 1))).padStart(2, "0")}</span>
            <div class="v23-top5-ident">
              <strong>${esc(nm)}</strong>
              <span class="v23-scr-code">${esc(pure)}</span>
              ${indTxt ? `<span class="v25-ind-pill">${esc(indTxt)}</span>` : ""}
              ${emTxt ? `<span class="v25-mode-pill is-${esc(emRaw)}">${esc(emTxt)}</span>` : ""}
            </div>
            <span class="v23-top5-score v25-t5-pills">${v25PillHtml(v25ClassifyAlpha(scoreNum), scoreTxt)} ${v25PillHtml(v25ClassifyBull(bullV2), String(bullV2))} ${fakeV2 !== null ? v25PillHtml(v25ClassifyFake(fakeV2), String(fakeV2)) : ""}</span>
            ${renderV23LampRowHtml(c.sig_flags, c.sig_cnt)}
            <span class="v23-scr-status ${stCls}">${esc(rejTxt)}</span>
          </div>`;
      }).join("");

      const _riskH = holds.filter((h) => { const l = safeLamp(h && h.lamp); return l === "triggered" || l === "warn"; }).length;
      const _cue = buildSituationalCue(data.session_meta, sells.length, buys.length, _riskH);

      const u1Near = Array.isArray(u1 && u1.near_breakouts) ? u1.near_breakouts : [];
      const u1Fs = (u1 && u1.funnel_stats) || {};
      const nearTop5Html = u1Near.length ? u1Near.slice(0, 5).map((nb, idx) => {
        const sid = v23NormSecid(nb.code);
        const pure = normCodeKey(sid);
        const nm = String(nb.name || pure);
        const distP = Number(nb.dist_trigger_pct != null ? nb.dist_trigger_pct : (nb.dist_high20_pct || 0));
        const trigLbl = nb.trigger_label || "触发线";
        const trigPx = nb.trigger_price ? ` ¥${fmtPx(nb.trigger_price)}` : "";
        return `
          <div class="v23-top5-row" role="button" tabindex="0" data-v15-jump="${esc(sid)}" data-v15-jump-name="${esc(nm)}">
            <span class="v23-scr-rank">#${String(idx + 1).padStart(2, "0")}</span>
            <div class="v23-top5-ident">
              <strong>${esc(nm)}</strong>
              <span class="v23-scr-code">${esc(pure)}</span>
              ${nb.board_track ? `<span class="v25-tag is-20cm">${esc(nb.board_track)}</span>` : ""}
              ${nb.industry ? `<span class="v25-ind-pill">${esc(nb.industry)}</span>` : ""}
            </div>
            <span class="v23-top5-score"><b>¥${fmtPx(nb.close)}</b> <small>趋势 ${Number(nb.bull_score_v2 || 0).toFixed(0)} · 风险 ${Number(nb.fake_risk_v2 || 0).toFixed(0)}</small></span>
            <span class="v23-near-gap">${esc(trigLbl)}${trigPx} (${distP >= 0 ? `距+${distP.toFixed(1)}%` : `已触线${distP.toFixed(1)}%`})</span>
          </div>`;
      }).join("") : "";


      const defSleeveHtml = `
        <section class="v26-def-card" aria-label="防御泊车与双轨配置">
          <div class="v26-def-head">
            <div class="v26-def-title-wrap">
              <h3>${allocMode === "barbell_75_25" ? "防御压舱石与闲置泊车" : "闲置资金国债泊车"}</h3>
              <span class="v26-def-sub">${allocMode === "barbell_75_25" ? "25% 永固债金底仓 + 进攻闲置自动泊车 · 场内 T+0" : "进攻空槽 / 防御期闲置现金自动泊入十年国债 · 场内 T+0"}</span>
            </div>
            <span class="v26-def-total-pill">防御目标 <b>${allocPlan.defTotalPct.toFixed(1)}%</b>${allocPlan.totalEq > 0 ? ` · ${fmtMoney(allocPlan.totalEq * allocPlan.defTotalPct / 100)}` : ""}</span>
          </div>
          <div class="v26-def-grid ${allocPlan.etfs.length === 1 ? "is-single" : ""}">
            ${allocPlan.etfs.map((ef) => `
              <div class="v26-def-item is-${ef.tone} ${ef.active ? "is-active" : "is-idle"}">
                <div class="v26-def-item-main" role="button" tabindex="0" data-v15-jump="${esc(ef.secid)}" data-v15-jump-name="${esc(ef.name)}">
                  <div class="v26-def-item-top">
                    <span class="v26-def-dot is-${ef.tone}" aria-hidden="true"></span>
                    <strong>${esc(ef.name)}</strong>
                    <span class="v23-scr-code">${esc(ef.code)}</span>
                    <span class="v26-def-tag is-${ef.tone}">${esc(ef.tag)}</span>
                  </div>
                  <div class="v26-def-metrics">
                    <span>目标占比 <b>${ef.pct.toFixed(1)}%</b></span>
                    <span>参考金额 <b>${ef.amount > 0 ? fmtMoney(ef.amount) : "¥0"}</b></span>
                    ${ef.shares > 0 ? `<span>估算 <b>${ef.shares.toLocaleString("zh-CN")}份</b></span>` : ""}
                  </div>
                  <div class="v26-def-note">${esc(ef.note)}</div>
                </div>
                <div class="v26-def-item-ops">
                  <button type="button" class="v15-btn-ghost v26-def-btn" data-v15-jump="${esc(ef.secid)}" data-v15-jump-name="${esc(ef.name)}">看图</button>
                  ${(() => {
                    const _efAct = String(ef.action || (ef.active ? "BUY" : "HOLD")).toUpperCase();
                    if (_efAct === "HOLD" && Number(ef.held_shares || 0) > 0 && Number(ef.delta_shares || 0) === 0) {
                      return `<span class="v23-defer-note">已达标</span>`;
                    }
                    if (!ef.active && _efAct !== "SELL") return "";
                    const _isSell = _efAct === "SELL";
                    const _dSh = Number(ef.delta_shares || ef.action_shares || 0);
                    const _hSh = Number(ef.held_shares || 0);
                    const _tSh = _isSell
                      ? (_dSh > 0 ? (_hSh > 0 ? Math.min(_dSh, _hSh) : _dSh) : (_hSh > 0 ? _hSh : (Number(ef.shares || 0) || 100)))
                      : (_dSh > 0 ? _dSh : (Number(ef.shares || 0) || 100));
                    return `<button type="button" class="v23-exec-trade-btn ${_isSell ? "is-sell" : "is-buy"} v26-def-btn" data-v26-def-buy="1" data-side="${_isSell ? "sell" : "buy"}" data-secid="${esc(ef.secid)}" data-name="${esc(ef.name)}" data-price="${ef.price > 0 ? ef.price : ""}" data-shares="${_tSh}">${_isSell ? "记卖出" : "记买入"}</button>`;
                  })()}
                </div>
              </div>`).join("")}
          </div>
          <div class="v26-def-foot">保留约 3% 机动现金，偏离低于 5% 免折腾 · 国债/黄金 ETF 支持场内 T+0 随时切回股票</div>
        </section>`;

      root.innerHTML = `
        ${hzNotice(data)}
        <section class="v23-exec-hero v25-today-hero v26-today-hero ${bTier}" data-state="${esc(sm.state_code || "WAIT_FLAT")}" data-alloc-mode="${esc(allocMode)}">
          <div class="v15-header-bar v23-exec-topbar">
            <div class="v23-exec-macro-pills">
              <span class="v26-eng-badge">精选组合 · 最多4只</span>
              <span class="v23-breadth-bar ${bTier}" title="全市场站上50日均线股票比例（Breadth50）：<25% 防守 / 25%–45% 均衡 / ≥45% 进攻">
                <span>市场温度 ${breadth !== null ? `${breadth.toFixed(1)}%` : "--"} · ${bLabel}</span>
              </span>
              ${(() => {
                const isWideRef = Boolean((u1 && u1.wide_kline_refreshing) || (data && data.wide_kline_refreshing));
                const isUnivRef = Boolean((u1 && u1.universe_refreshing) || (data && data.universe_refreshing));
                if (!isWideRef && !isUnivRef) return "";
                if (_todayWarmPollCapped) {
                  return `<button type="button" class="v15-sentinel-pill v25-pool-progress-badge is-retry" id="v25TodayWarmRetryBtn" role="status">后台仍在同步 · 点此刷新</button>`;
                }
                const prog = (u1 && u1.wide_kline_progress) || (data && data.wide_kline_progress) || null;
                const done = Number(prog && prog.done);
                const total = Number(prog && prog.total);
                let txt = "全市场股池同步中…";
                if (isWideRef) {
                  const isCd = Boolean(prog && prog.paused_cooldown);
                  if (Number.isFinite(done) && Number.isFinite(total) && total > 0) {
                    txt = isCd ? `数据源冷却中 ${done}/${total}` : `缓存补齐 ${done}/${total}`;
                  } else {
                    txt = isCd ? "数据源冷却中…" : "缓存补齐中…";
                  }
                }
                return `<span class="v15-sentinel-pill v25-pool-progress-badge" role="status"><span class="v25-pool-pulse-dot" aria-hidden="true"></span>${esc(txt)}</span>`;
              })()}
              ${isSnap ? `<span class="v15-sentinel-pill v23-swr-sync-badge">同步中…</span>` : formatSessionFreshnessPill(data.session_meta, _todayFetchedAt)}
            </div>
            <div class="v15-meta-right">
              <button type="button" class="v15-cap-chip" id="v15EditCapBtn" title="点击修改全站实盘总资金">总资金 <b data-v15-today="total_capital">${fmtMoney(acc.total_capital)}</b> ✎</button>
              <button type="button" class="v15-btn-ghost" id="v15TodayAlertRulesBtn">预警</button>
              <button type="button" class="v15-btn-ghost" id="v15TodayRefreshBtn">刷新</button>
            </div>
          </div>

          <div class="v26-mode-switch" role="tablist" aria-label="今日配置模式切换">
            ${["cash_sweep", "barbell_75_25"].map((mk) => {
              const mm = HZ_ALLOC_META[mk];
              const isAct = allocMode === mk;
              return `<button type="button" role="tab" aria-selected="${isAct ? "true" : "false"}" class="v26-mode-pill ${isAct ? "is-active" : ""}" data-v26-alloc-mode="${mk}">
                <span class="v26-mode-pill-top">
                  <strong>${esc(mm.shortTitle)}</strong>
                  <span class="v26-mode-check">${isAct ? "当前" : "切换"}</span>
                </span>
                <span class="v26-mode-pill-sub">${esc(mm.sub)}</span>
                <span class="v26-mode-pill-bench">${esc(mm.bench)}</span>
              </button>`;
            }).join("")}
          </div>
          ${(() => {
            const curBp = hzGetBoardPref();
            const gateNote = String((u1 && (u1.board_pref_gate_note || (u1.macro_dashboard && u1.macro_dashboard.board_pref_gate_note))) || "");
            const bpTip = gateNote || (HZ_BOARD_PREF_META[curBp] && HZ_BOARD_PREF_META[curBp].tip) || "";
            return `<div class="v31361-bp-row" role="tablist" aria-label="选股板块偏好" style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin:8px 0 4px;">
              <span style="font-size:12px;color:var(--muted,rgba(255,255,255,0.68));font-weight:600;">选股偏好</span>
              <div style="display:inline-flex;gap:6px;flex-wrap:wrap;">
                ${["neutral", "prefer_20cm", "only_20cm"].map((bk) => {
                  const bm = HZ_BOARD_PREF_META[bk];
                  const isAct = curBp === bk;
                  return `<button type="button" role="tab" aria-selected="${isAct ? "true" : "false"}" data-v31361-board-pref="${bk}" title="${esc(bm.sub)}" style="padding:4px 10px;border-radius:999px;font-size:12px;font-weight:${isAct ? "700" : "500"};cursor:pointer;border:1px solid ${isAct ? "var(--accent,#7c6cf6)" : "var(--border,rgba(255,255,255,0.14))"};background:${isAct ? "var(--accent,#7c6cf6)" : "transparent"};color:${isAct ? "#fff" : "inherit"};transition:all .15s ease;">${esc(bm.label)}${bk === "prefer_20cm" ? " · 推荐" : ""}</button>`;
                }).join("")}
              </div>
              ${bpTip ? `<span style="font-size:11.5px;color:${gateNote ? "#f59e0b" : "var(--muted,rgba(255,255,255,0.62))"};">${esc(bpTip)}</span>` : ""}
            </div>`;
          })()}
          ${(() => {
            const _d5Str = _bChg5 != null ? ` (Δ5d ${_bChg5 >= 0 ? "+" : ""}${_bChg5.toFixed(1)}%)` : "";
            const _dualTxt = (_bTrimPct !== _bTgtPct)
              ? `新买上限 ${_bTgtPct}% · 减仓红线 ${_bTrimPct}%`
              : `双轨仓位 ${_bTgtPct}%`;
            const _pills = [];
            if (breadth !== null) _pills.push(`<span style="padding:2px 8px;border-radius:999px;background:rgba(124,108,246,0.14);font-weight:600;">Breadth50 ${breadth.toFixed(1)}%${esc(_d5Str)}</span>`);
            if (_bmLblDesk) _pills.push(`<span style="padding:2px 8px;border-radius:999px;background:rgba(16,185,129,0.14);color:#34d399;font-weight:600;">${esc(_bmLblDesk)}</span>`);
            _pills.push(`<span style="padding:2px 8px;border-radius:999px;background:rgba(255,255,255,0.06);color:var(--muted,rgba(255,255,255,0.78));">${esc(_dualTxt)}</span>`);
            if (_strict10RejDesk > 0) _pills.push(`<span style="padding:2px 8px;border-radius:999px;background:rgba(148,163,184,0.16);color:var(--muted,rgba(255,255,255,0.76));">10cm替补严选拦截 ${_strict10RejDesk} 只</span>`);
            if (_microSkipCntDesk > 0) _pills.push(`<span style="padding:2px 8px;border-radius:999px;background:rgba(245,158,11,0.16);color:#fbbf24;">${esc(_microSkipNoteDesk || `已豁免 ${_microSkipCntDesk} 笔微调碎单`)}</span>`);
            return `<div class="v31370-bm-strip" style="display:flex;flex-wrap:wrap;gap:6px;margin:4px 0 8px;font-size:11.5px;line-height:1.4;">${_pills.join("")}</div>`;
          })()}

          <div class="v23-exec-center">
            <div class="v23-exec-headline-wrap">
              <div class="v23-exec-headline ${bTier}">${esc(headlineTxt)}</div>
              <div class="v25-funnel-note">${u1?.calendar_audit?.blocked?"基准行情待同步 · 本轮暂不新开仓":`扫描 ${univCnt} 只 → 触发 ${Number(u1Fs.sig_triggered_count || 0)} 只 → 双核精选 ${Number(u1Fs.eligible_count != null ? u1Fs.eligible_count : (u1.eligible_fresh_count != null ? u1.eligible_fresh_count : u1Cands.length))} 只${_strict10RejDesk > 0 ? ` · 10cm严选拦截 ${_strict10RejDesk} 只` : ""} · 临近机会 ${u1Near.length} 只`}</div>
            </div>
            <div class="v23-exec-actions">
              ${(() => {
                const _isOffRoDesk = Boolean(isSnap || data._offline_snapshot || data.offline_fallback || data.research_only || u1.research_only);
                if (!hasActionOrders) return `<button type="button" class="v15-btn-primary" id="v15ManualTradeBtn">+ 记一笔成交</button>`;
                return _isOffRoDesk
                  ? `<button type="button" class="v15-btn-primary" id="v15BatchApplyBtn" disabled title="历史只读快照已禁止批量入账">历史只读（禁入账）</button>`
                  : `<button type="button" class="v15-btn-primary" id="v15BatchApplyBtn">一键记入持仓</button>`;
              })()}
              ${(hasActionOrders || allSellStream.length > 0 || acts.copy_text || allocPlan.defTotalPct > 0) ? `<button type="button" class="v15-btn-ghost" id="v15CopyPlanBtn">复制清单</button>` : ""}
              <button type="button" class="v15-btn-ghost" id="v23TodayGoScreenerBtn">选股漏斗 →</button>
            </div>
          </div>

          <div class="v26-alloc-ribbon" aria-label="目标资金结构">
            <div class="v26-alloc-track">
              ${allocPlan.effPostEqPct > 0.5 ? `<div class="v26-alloc-seg is-eq" style="width:${allocPlan.effPostEqPct.toFixed(1)}%" title="进攻A股 ${allocPlan.effPostEqPct.toFixed(1)}%"></div>` : ""}
              ${allocPlan.totalBondPct > 0.5 ? `<div class="v26-alloc-seg is-bond" style="width:${allocPlan.totalBondPct.toFixed(1)}%" title="十年国债ETF ${allocPlan.totalBondPct.toFixed(1)}%"></div>` : ""}
              ${allocPlan.totalGoldPct > 0.5 ? `<div class="v26-alloc-seg is-gold" style="width:${allocPlan.totalGoldPct.toFixed(1)}%" title="黄金ETF ${allocPlan.totalGoldPct.toFixed(1)}%"></div>` : ""}
              ${allocPlan.cashBufPct > 0.5 ? `<div class="v26-alloc-seg is-cash" style="width:${allocPlan.cashBufPct.toFixed(1)}%" title="流动现金 ${allocPlan.cashBufPct.toFixed(1)}%"></div>` : ""}
            </div>
            <div class="v26-alloc-legend">
              <span><i class="v26-leg-dot is-eq"></i>进攻A股 <b>${allocPlan.effPostEqPct.toFixed(0)}%</b></span>
              <span><i class="v26-leg-dot is-bond"></i>十年国债 <b>${allocPlan.totalBondPct.toFixed(1)}%</b></span>
              ${allocMode === "barbell_75_25" ? `<span><i class="v26-leg-dot is-gold"></i>黄金 <b>${allocPlan.totalGoldPct.toFixed(1)}%</b></span>` : ""}
              <span><i class="v26-leg-dot is-cash"></i>现金缓冲 <b>${allocPlan.cashBufPct.toFixed(1)}%</b></span>
            </div>
          </div>

          <div class="v23-exec-kpis v25-kpi-4">
            <div class="v23-exec-kpi">
              <span class="v23-kpi-lbl">进攻目标 / 当前</span>
              <strong class="v23-kpi-val">${allocPlan.effTgtEqPct.toFixed(0)}% <small>/ ${allocPlan.effCurEqPct.toFixed(0)}%</small></strong>
              <span class="v23-kpi-sub">${allocMode === "barbell_75_25" ? "75% 进攻轨上限" : "100% 进攻轨上限"}</span>
            </div>
            <div class="v23-exec-kpi">
              <span class="v23-kpi-lbl">防御 ETF 目标</span>
              <strong class="v23-kpi-val">${allocPlan.defTotalPct.toFixed(1)}%</strong>
              <span class="v23-kpi-sub">${allocMode === "barbell_75_25" ? "债金压舱 + 泊车" : (allocPlan.sweepActive ? "511260 自动泊车" : "满仓免泊")}</span>
            </div>
            <div class="v23-exec-kpi">
              <span class="v23-kpi-lbl">可用现金 / 持仓</span>
              <strong class="v23-kpi-val" data-v15-today="remaining_cash">${fmtMoney(acc.cash != null ? acc.cash : acts.remaining_cash)}</strong>
              <span class="v23-kpi-sub">已持 ${activeSlots}/${maxSlots} 只 · 4槽真龙头</span>
            </div>
            <div class="v23-exec-kpi">
              <span class="v23-kpi-lbl">组合波动率</span>
              <strong class="v23-kpi-val ${volThrottled ? "down" : ""}">${portVol !== null && portVol > 0 ? `${portVol.toFixed(1)}%` : "--"}</strong>
              <span class="v23-kpi-sub">${volThrottled ? "⚡ 波动偏大·自动减仓" : "上限 22% · 正常"}</span>
            </div>
          </div>
        </section>

        ${degHtml}
        ${poolWarnHtml}

        <section class="v23-exec-grid">
          <div class="v23-stream-col is-sell-col">
            ${(() => {
              const _bNeed = Number(allocPlan.bondSellForEq || 0);
              if (!(_bNeed > 100)) return "";
              const _bEf = (allocPlan.etfs || []).find((x) => x && x.code === "511260") || {};
              const _bSh = Math.round(Number(_bEf.delta_shares || _bEf.action_shares || 0) || (_bEf.price > 0 ? Math.floor(_bNeed / (_bEf.price * 100)) * 100 : 100));
              return `<div class="v25-sync-strip" role="status" style="margin-bottom:8px;display:flex;align-items:center;justify-content:space-between;gap:8px;">
                <span>⚡ <b>P1 资金筹措</b>：先 T+0 赎回十年国债ETF(511260) 约 ${fmtMoney(_bNeed)}${_bSh > 0 ? `（约 ${_bSh.toLocaleString("zh-CN")} 份）` : ""}，再买入 A 股</span>
                <button type="button" class="v23-exec-trade-btn is-sell v26-def-btn" data-v26-def-buy="1" data-side="sell" data-secid="1.511260" data-name="十年国债ETF" data-price="${_bEf.price > 0 ? _bEf.price : ""}" data-shares="${_bSh > 0 ? _bSh : 100}">先记赎回</button>
              </div>`;
            })()}
            ${(() => {
              const _sellKeys = new Set(allSellStream.map((s) => normCodeKey(s.secid || s.code)));
              const _trimCards = _liveBarbellTrims
                .filter((t) => !_sellKeys.has(normCodeKey(t.secid || t.code)))
                .map((t) => Object.assign({}, t, { sell_type: "MACRO_TRIM", action: "SELL" }));
              const _dispSells = allSellStream.concat(_trimCards);
              return `<div class="v23-stream-head">
                <h3>卖出指令${_trimCards.length ? ` <small class="v26-rail-tag">含杠铃减仓 ${_trimCards.length} 笔</small>` : ""}</h3>
                <span class="v23-stream-cnt">${_dispSells.length} 笔</span>
              </div>
              <div class="v23-stream-list">
                ${_dispSells.length ? _dispSells.map((o) => renderStreamCard(o, false)).join("") : `<div class="v23-stream-empty">今日无卖出指令 · 持仓趋势有效</div>`}
              </div>`;
            })()}
          </div>
          <div class="v23-stream-col is-buy-col">
            <div class="v23-stream-head">
              <h3>建仓指令${allocMode === "barbell_75_25" ? ` <small class="v26-rail-tag">75%进攻轨</small>` : ""}</h3>
              <span class="v23-stream-cnt">${buys.length} 笔</span>
            </div>
            <div class="v23-stream-list">
              ${buys.length ? buys.map((o) => renderStreamCard(o, true)).join("") : `<div class="v23-stream-empty">今日无新增买点（扫描 ${univCnt} 只中 ${u1Cands.length} 只通过双核精选）</div>`}
              ${skipHtml}
            </div>
          </div>
        </section>

        ${defSleeveHtml}

        ${(() => {
          const u1HoldsList = (u1Orders && Array.isArray(u1Orders.holds)) ? u1Orders.holds.filter((x) => x && typeof x === "object") : [];
          if (!u1HoldsList.length) return "";
          return `
          <section class="v23-top5-card v25-today-holds-card">
            <div class="v23-top5-head">
              <div>
                <h3>趋势续持诊断 (${u1HoldsList.length})</h3>
                <span class="v15-sec-sub">核心趋势信号有效 · 展示止损参考位与同源拥挤度</span>
              </div>
            </div>
            <div class="v23-top5-list">
              ${u1HoldsList.map((ho) => {
                const hSid = v23NormSecid(ho.secid || ho.code || "");
                const hCode = normCodeKey(hSid);
                const hName = String(ho.name || hCode);
                const hW = Number(ho.weight_pct || 0);
                const hStop = Number(ho.stop_ref || ho.stop_price || 0);
                const hMc = Number(ho.max_corr);
                return `<div class="v23-top5-row" role="button" tabindex="0" data-v15-jump="${esc(hSid)}" data-v15-jump-name="${esc(hName)}">
                  <span class="v23-top5-name"><b>${esc(hName)}</b> <small>${esc(hCode)}</small></span>
                  <span>${renderV23LampRowHtml(ho.sig_flags, ho.sig_cnt)}</span>
                  <span class="v23-top5-meta">仓位 ${hW.toFixed(1)}%${hStop > 0 ? ` · 止损 ¥${hStop.toFixed(2)}` : ""}${Number.isFinite(hMc) && hMc >= 0.70 ? ` · ⚠️拥挤 ${hMc.toFixed(2)}` : ""}</span>
                </div>`;
              }).join("")}
            </div>
          </section>`;
        })()}

        <div id="hzV325TodayLeadersMount"></div>

        <section class="v23-top5-card">
          <div class="v23-top5-head">
            <div>
              <h3>双核精选 · ${u1Cands.length}　临近突破 · ${u1Near.length}</h3>
              <span class="v15-sec-sub">按综合评分排序，临近突破仅供观察 <button type="button" class="v15-link-btn v25-glossary-inline-btn" data-v25-glossary="alpha">指标说明</button></span>
            </div>
            <div class="v23-top5-ops">
              <button type="button" class="v15-btn-ghost" id="v15GoHoldingsBtn">持仓 (${Number.isFinite(Number(acc.holdings_count)) ? Number(acc.holdings_count) : holds.length}) →</button>
              <button type="button" class="v15-btn-primary" id="v23TodayExpandTop30Btn">全部选股漏斗 →</button>
            </div>
          </div>
          <div class="v23-top5-list">
            <div class="hz-section">双核精选</div>
            ${top5RowsHtml || `<div class="hz-empty">${data._hzStage ? "等待更新" : "本轮暂无入选"}</div>`}
            <div class="hz-section">临近突破 · 观察</div>
            ${nearTop5Html || `<div class="hz-empty">${data._hzStage ? "等待更新" : "本轮暂无临近突破"}</div>`}
          </div>
        </section>

        <div id="v2027TodayPicksCard" hidden></div>`;

      _renderTodayPicksBox(u1);
      try { window.__hzLastTodayData = data; } catch (_) {}
      if (window.HaoziLeaders && typeof window.HaoziLeaders.mountTodayCard === "function") {
        window.HaoziLeaders.mountTodayCard(document.getElementById("hzV325TodayLeadersMount"));
      }
      if (!window.__hzTodayPoolEvtBound) {
        window.__hzTodayPoolEvtBound = true;
        window.addEventListener("haozi:pool-updated", (ev) => {
          const card = document.querySelector("#v2027TodayPicksCard");
          if (card) _renderTodayPicksBox(ev && ev.detail);

        });
      }

      const capBtn = root.querySelector("#v15EditCapBtn");
      if (capBtn) capBtn.onclick = () => openCapitalPrompt((_todayData && _todayData.account && _todayData.account.total_capital) ?? acc.total_capital);
      const todayAlertBtn = root.querySelector("#v15TodayAlertRulesBtn");
      if (todayAlertBtn) todayAlertBtn.onclick = () => openAlertRulesDrawer();
      const refBtn = root.querySelector("#v15TodayRefreshBtn");
      if (refBtn) refBtn.onclick = () => renderToday(true);
      const todayWarmRetryBtn = root.querySelector("#v25TodayWarmRetryBtn");
      if (todayWarmRetryBtn) todayWarmRetryBtn.onclick = () => { stopTodayWarmPoll(true); renderToday(true); };
      const copyBtn = root.querySelector("#v15CopyPlanBtn");
      if (copyBtn) copyBtn.onclick = async () => {
        const u1PlanLines = [
          `【浩子搞钱助手 ${(window.HAOZI_VERSION && window.HAOZI_VERSION.short) || 'v31.0'} · ${allocPlan.meta.shortTitle} · ${profInfo.label}】${headlineTxt}`,
          ...allSellStream.map((s) => {
            const sCode = normCodeKey(s.secid || s.code);
            const sName = String(s.name || sCode || "--");
            const sSh = Math.round(Math.abs(num(s.shares != null ? s.shares : s.delta_shares, 0)));
            const sPx = Number.isFinite(Number(s.price)) && Number(s.price) > 0 ? Number(s.price) : "--";
            const st = String(s.sell_type || s.reason_code || s.status || "SIGNAL_EXIT").toUpperCase();
            const _w2sLbl = (st === "WEAK_TO_STRONG" && Number.isFinite(Number(s.gap_score))) ? `弱换强 +${Number(s.gap_score).toFixed(1)}分` : "弱换强";
            const _stCn = { SIGNAL_EXIT: "触发清仓", COST_HARD_STOP: "硬止损", DEFER_SELL: "顺延待卖", MACRO_TRIM: "宏控减仓", WEAK_TO_STRONG: _w2sLbl, CORR_WARNING: "同源拥挤", SAFE_PROFIT: "厚垫持仓", HOLD_TREND: "趋势持有" }[st] || "优先卖出";
            const tag = _isDeferredSell(s) ? (st === "DEFER_SELL" ? "顺延待卖" : `${_stCn}·顺延`) : _stCn;
            return `卖出 ${sName}(${sCode}) ${sSh}股 @${sPx} [${tag}]`;
          }),
          ...buys.map((b) => {
            const bCode = normCodeKey(b.secid || b.code);
            const bName = String(b.name || bCode || "--");
            const bShRaw = Math.round(Math.abs(num(b.shares != null ? b.shares : b.delta_shares, 0)));
            const _cScale = (u1 && u1.alloc_mode === allocMode) ? 1.0 : allocPlan.eqScale;
            const bSh = _cScale < 0.999 ? hzScaleSharesForAlloc(bShRaw, b.secid || b.code, _cScale) : bShRaw;
            const bPx = Number.isFinite(Number(b.price)) && Number(b.price) > 0 ? Number(b.price) : "--";
            const bW = Number.isFinite(Number(b.target_weight_pct)) ? (Number(b.target_weight_pct) * _cScale).toFixed(1) : "--";
            const bSt = Number.isFinite(Number(b.stop_ref || b.stop_price)) && Number(b.stop_ref || b.stop_price) > 0 ? Number(b.stop_ref || b.stop_price) : "待同步";
            return bSh > 0 ? `买入 ${bName}(${bCode}) ${bSh}股 @${bPx} 目标${bW}% 止损${bSt}` : (b.pure_weight_mode ? `关注买入 ${bName}(${bCode}) @${bPx} 目标权重${bW}% 止损${bSt}` : (b.lot_feasible === false ? `保留槽位 ${bName}(${bCode}) @${bPx} 目标${bW}%（低于最小手数${b.min_lot_shares || 100}股）` : `跳过 ${bName}(${bCode})（按75%仓位缩放不足一手）`));
          }),
          ..._liveBarbellTrims.map((t) => `方案2杠铃减仓 ${String(t.name || t.code)} (${normCodeKey(t.secid || t.code)}) ${Math.round(num(t.shares, 0))}股 @${num(t.price, 0) > 0 ? num(t.price, 0) : "--"} [75%上限]`),
          ...allocPlan.etfs.filter((ef) => ef.active || String(ef.action || "").toUpperCase() === "SELL").map((ef) => {
            const act = String(ef.action || "").toUpperCase();
            const dSh = Math.round(num(ef.delta_shares != null ? ef.delta_shares : ef.action_shares, 0));
            if (act === "SELL" && dSh >= 100) return `防守ETF卖出 ${ef.name}(${ef.code}) ${dSh}份 @${ef.price > 0 ? ef.price : "--"} [${ef.tag || "T+0赎回"}]`;
            if (act === "BUY" && dSh >= 100) return `防守ETF买入 ${ef.name}(${ef.code}) ${dSh}份 @${ef.price > 0 ? ef.price : "--"} 目标${ef.pct.toFixed(1)}% [${ef.tag || "防御配置"}]`;
            return `防御配置 ${ef.name}(${ef.code}) 目标${ef.pct.toFixed(1)}%${ef.amount > 0 ? ` 约${Math.round(ef.amount)}元` : ""} [${ef.tag || "已达标"}]`;
          }),
        ];
        const _isRoDesk = Boolean(isSnap || data._offline_snapshot || data.offline_fallback || data.research_only || u1.research_only);
        const _rawCopyTxt = (allSellStream.length || buys.length) ? u1PlanLines.join("\n") : ((_todayData && _todayData.actions && _todayData.actions.copy_text) || "");
        const copyTxt = _rawCopyTxt ? (_isRoDesk ? `【过期/只读，仅供复盘】\n${_rawCopyTxt}` : _rawCopyTxt) : "";
        const ok = await copyTextSafe(copyTxt);
        showMsg(ok ? "已复制" : "复制失败", ok ? (_isRoDesk ? "历史只读清单已复制到剪贴板" : "今日整手下单清单已复制到剪贴板") : "浏览器未授予剪贴板权限", ok ? "success" : "warn");
      };
      const manBtn = root.querySelector("#v15ManualTradeBtn");
      if (manBtn) manBtn.onclick = () => openQuickTradeModal({ side: "buy" });
      const goScrBtn = root.querySelector("#v23TodayGoScreenerBtn");
      if (goScrBtn) goScrBtn.onclick = () => v23NavigateToPoolBarbell();
      const expTop30Btn = root.querySelector("#v23TodayExpandTop30Btn");
      if (expTop30Btn) expTop30Btn.onclick = () => v23NavigateToPoolBarbell();
      const batchBtn = root.querySelector("#v15BatchApplyBtn");
      if (batchBtn) batchBtn.onclick = async () => {
        if (batchBtn.disabled) return;
        const _tdRoD = _todayData || data || {};
        const _u1RoD = _tdRoD.u1_portfolio || u1 || {};
        if (isSnap || _tdRoD._offline_snapshot || _tdRoD.offline_fallback || _tdRoD.research_only || _u1RoD.research_only) {
          showMsg("历史只读模式", "当前页面为离线快照或研究只读模式，请先刷新实时数据后再批量入账。", "warn");
          return;
        }
        batchBtn.disabled = true;
        batchBtn.textContent = "入账中...";
        try {
          const liveActs = (_todayData && _todayData.actions) || {};
          const liveU1Ord = (_todayData && _todayData.u1_portfolio && _todayData.u1_portfolio.today_orders) || (_todayData && _todayData.today_orders) || null;
          const liveSells = (liveU1Ord && Array.isArray(liveU1Ord.sells) ? liveU1Ord.sells : (Array.isArray(liveActs.sell) ? liveActs.sell : [])).filter((x) => x && typeof x === "object" && !_isDeferredSell(x));
          const liveBuys = (liveU1Ord && Array.isArray(liveU1Ord.buys) ? liveU1Ord.buys : (Array.isArray(liveActs.buy) ? liveActs.buy : [])).filter((x) => x && typeof x === "object" && _isCnTodayBuy(x));
          const mapB = (arr, defSide) => arr.map((o) => {
            const sid = v23NormSecid(o.secid || o.code);
            const livePx = Number(window.HaoziQuoteStore?.get?.(sid)?.price);
            const price = Number.isFinite(livePx) && livePx > 0 ? livePx : num(o.price, 0);
            return {
              side: String(o.action || defSide).toLowerCase(),
              secid: sid,
              name: o.name || "",
              price,
              shares: (() => {
                const rawSh = num(o.delta_shares != null ? o.delta_shares : o.shares, 0);
                if (/^crypto\./i.test(sid)) return Math.round(Math.abs(rawSh) * 1e8) / 1e8;
                const baseSh = Math.abs(Math.round(rawSh));
                const _eScale = (u1 && u1.alloc_mode === allocMode) ? 1.0 : allocPlan.eqScale;
                return (String(o.action || defSide).toLowerCase() === "buy" && _eScale < 0.999)
                  ? hzScaleSharesForAlloc(baseSh, sid, _eScale)
                  : baseSh;
              })(),
              stop_price: Number.isFinite(Number(o.stop_price || o.stop_ref)) && Number(o.stop_price || o.stop_ref) > 0 ? Number(o.stop_price || o.stop_ref) : null,
            };
          });
          const _aSellOrds = mapB(liveSells, "sell");
          const _soldSidSet = new Set(_aSellOrds.map((x) => x.secid));
          const _trimOrds = _liveBarbellTrims
            .map((t) => {
              const sid = v23NormSecid(t.secid || t.code);
              const px = Number(window.HaoziQuoteStore?.get?.(sid)?.price) || num(t.price, 0);
              const sh = Math.abs(Math.round(num(t.shares, 0)));
              return { side: "sell", secid: sid, name: t.name || t.code || sid, price: px, shares: sh, stop_price: null };
            })
            .filter((o) => o.secid && !_soldSidSet.has(o.secid) && o.price > 0 && o.shares > 0);
          _trimOrds.forEach((o) => _soldSidSet.add(o.secid));
          const _defSellOrds = _liveDefActions
            .filter((ef) => String(ef.action || "").toUpperCase() === "SELL")
            .slice()
            .sort((a, b) => Number(a.exec_priority || a.action_priority || 9) - Number(b.exec_priority || b.action_priority || 9))
            .map((ef) => {
              const sid = v23NormSecid(ef.secid || ef.code);
              const px = Number(window.HaoziQuoteStore?.get?.(sid)?.price) || num(ef.price, 0);
              const hSh = Math.round(num(ef.held_shares, 0));
              const dSh = Math.round(num(ef.delta_shares != null ? ef.delta_shares : ef.action_shares, 0));
              // v31.3.0 #07: Never fallback dSh <= 0 to full held_shares liquidation
              const sh = (dSh >= 100 && hSh > 0) ? Math.min(dSh, hSh) : 0;
              return { side: "sell", secid: sid, name: ef.name || ef.code || sid, price: px, shares: sh, stop_price: null };
            })
            .filter((o) => o.secid && o.price > 0 && o.shares > 0);
          const _aBuyOrds = mapB(liveBuys, "buy");
          const _defBuyOrds = _liveDefActions
            .filter((ef) => String(ef.action || "").toUpperCase() === "BUY")
            .map((ef) => {
              const sid = v23NormSecid(ef.secid || ef.code);
              const px = Number(window.HaoziQuoteStore?.get?.(sid)?.price) || num(ef.price, 0);
              const sh = Math.round(num(ef.delta_shares != null ? ef.delta_shares : ef.action_shares, 0));
              return { side: "buy", secid: sid, name: ef.name || ef.code || sid, price: px, shares: sh, stop_price: null };
            })
            .filter((o) => o.secid && o.price > 0 && o.shares >= 100);
          const batchOrders = _aSellOrds.concat(_trimOrds, _defSellOrds, _aBuyOrds, _defBuyOrds);
          if (!batchOrders.length) {
            showMsg("暂无可立即入账指令", "顺延待卖（停牌/跌停/T+1锁仓）与非 A 股标的已自动过滤，次日开盘再处理", "info");
            return;
          }
          const chaseWarns = liveBuys.filter((o) => {
            const sid = v23NormSecid(o.secid || o.code);
            const lpx = Number(window.HaoziQuoteStore?.get?.(sid)?.price);
            const mcap = Number(o.max_chase_price || (Number(o.price) > 0 ? Number(o.price) * 1.03 : 0));
            return Number.isFinite(lpx) && lpx > 0 && Number.isFinite(mcap) && mcap > 0 && lpx > mcap;
          }).map((o) => `${o.name || o.code}`);
          const sCnt = batchOrders.filter((x) => x.side === "sell").length;
          const bCnt = batchOrders.filter((x) => x.side === "buy").length;
          const intradayWarnTxt = (_sigGate && _sigGate.phase === "INTRADAY_PREVIEW") ? "\n⏳ 提示：当前为 14:50 前盘中雷达期（量比已折算，仅供观察），14:50 尾盘确认后再执行！" : "";
          const warnTxt = (chaseWarns.length ? `\n⚠️ 注意：${chaseWarns.join("、")} 盘中实时价已高于追高上限(+3%)！` : "") + intradayWarnTxt;
          if (typeof window !== "undefined" && typeof window.confirm === "function") {
            if (!window.confirm(`确认批量记入实盘持仓？\n共 ${batchOrders.length} 笔（卖出 ${sCnt} 笔 · 买入 ${bCnt} 笔）${warnTxt}`)) {
              return;
            }
          }
          const r = await postQuickTrade({ side: "batch", orders: batchOrders });
          const resObj = (r && r.result && typeof r.result === "object") ? r.result : (r || {});
          const execArr = Array.isArray(resObj.executed) ? resObj.executed : [];
          const errArr = Array.isArray(resObj.errors) ? resObj.errors : [];
          if (errArr.length) showMsg("部分入账完成", `成功 ${execArr.length} 笔，${errArr.length} 笔未执行：${errArr[0]}`, "warn");
          else showMsg("已批量入账", `成功将 ${execArr.length || batchOrders.length} 笔今日行动单记入实盘持仓`, "success");
          refreshAll();
        } catch (err) {
          showMsg("批量入账失败", err.message || "请逐笔核对现金与持仓", "error");
        } finally {
          batchBtn.disabled = false;
          batchBtn.textContent = "一键记入持仓";
        }
      };
      bindV17EmptyCtas(root);
      const goHBtn = root.querySelector("#v15GoHoldingsBtn");
      if (goHBtn) goHBtn.onclick = () => { const b = document.getElementById("navMonitorBtn"); if (b) b.click(); };
      root.querySelectorAll("[data-v26-alloc-mode]").forEach((mbtn) => {
        mbtn.onclick = () => {
          const nextM = hzNormAllocMode(mbtn.dataset.v26AllocMode);
          if (nextM === allocMode) return;
          hzSetAllocMode(nextM);
          _todaySig = "";
          _paintTodayFromData(_todayData || data, isSnap);
          showMsg("已切换配置模式", `${HZ_ALLOC_META[nextM].shortTitle}（正在同步最新调仓测算…）`, "info");
          try { if (typeof refreshAll === "function") Promise.resolve(refreshAll()).catch(() => {}); } catch (_) {}
        };
      });
      root.querySelectorAll("[data-v31361-board-pref]").forEach((bbtn) => {
        bbtn.onclick = () => {
          const nextBp = hzNormBoardPref(bbtn.dataset.v31361BoardPref);
          if (nextBp === hzGetBoardPref()) return;
          hzSetBoardPref(nextBp);
          _todaySig = "";
          _paintTodayFromData(_todayData || data, isSnap);
          showMsg("已切换选股板块偏好", `${HZ_BOARD_PREF_META[nextBp].label}（正在同步最新精选排序…）`, "info");
          try { if (typeof refreshAll === "function") Promise.resolve(refreshAll()).catch(() => {}); } catch (_) {}
        };
      });
      root.querySelectorAll("[data-v26-def-buy]").forEach((dbtn) => {
        if (isSnap || data._offline_snapshot || data.offline_fallback || data.research_only || u1?.research_only) { dbtn.disabled = true; dbtn.textContent = "仅查看"; return; }
        dbtn.onclick = (ev) => {
          ev.stopPropagation();
          openQuickTradeModal({
            side: dbtn.dataset.side === "sell" ? "sell" : "buy",
            secid: dbtn.dataset.secid || "",
            name: dbtn.dataset.name || "",
            price: Number(dbtn.dataset.price || 0) || "",
            shares: Number(dbtn.dataset.shares || 100) || 100,
          });
        };
      });
      root.querySelectorAll("[data-v15-trade]").forEach((btn) => {
        if (isSnap || data._offline_snapshot || data.offline_fallback || data.research_only || u1?.research_only) { btn.disabled = true; btn.textContent = "仅查看"; return; }
        btn.onclick = (e) => {
          if (e && typeof e.stopPropagation === "function") e.stopPropagation();
          openQuickTradeModal({
            side: btn.dataset.v15Trade, secid: btn.dataset.secid, name: btn.dataset.name,
            price: Number(btn.dataset.price || 0), shares: Number(btn.dataset.shares || 0),
            stop_price: Number(btn.dataset.stop || 0),
          });
        };
      });
      root.querySelectorAll("[data-v15-jump]").forEach((row) => {
        const _go = () => {
          const sid = row.dataset.v15Jump;
          const nm = row.dataset.v15JumpName;
          const ctx = todayDrillMap.get(normCodeKey(sid)) || null;
          jumpToQuote(sid, nm, ctx);
        };
        row.onclick = _go;
        row.onkeydown = (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); _go(); } };
      });

    };

    if (!_todayData) {
      const snap = !forceRefresh ? _readWinTodaySnapshot() : null;
      if (snap) {
        try { _paintTodayFromData(snap, true); } catch (_) {
          root.innerHTML = `<div class="v15-card v15-loading">正在加载今日建议…</div>`;
        }
      } else {
        root.innerHTML = `<div class="v15-card v15-loading">正在加载今日建议…</div>`;
      }
    }
    try {
      const _reqProf = (() => { try { const s = String(localStorage.getItem("hz_u1_profile") || "").trim().toLowerCase(); return (s === "elite_4s" || s === "balanced_6s" || s === "strict_fresh" || s === "wide_1500_strict") ? s : ""; } catch (_) { return ""; } })();
      if (forceRefresh) stopTodayWarmPoll(true);
      const _reqAllocM = hzGetAllocMode();
      const data = await v15FetchJson(
        `/api/cockpit/today?engine=${encodeURIComponent(_engine)}${_reqProf ? `&profile=${encodeURIComponent(_reqProf)}` : ""}&alloc_mode=${encodeURIComponent(_reqAllocM)}&board_pref=${encodeURIComponent(hzGetBoardPref())}${forceRefresh ? "&refresh=1" : ""}`,
        { cache: "no-store", signal: _todayAbortCtrl ? _todayAbortCtrl.signal : undefined },
        60000
      );
      if (reqSeq !== _todayReqSeq) return;
      if (!data || !data.ok) throw new Error((data && data.error) || "加载失败");

      if (window.__v25TodayRetryTimer) { clearTimeout(window.__v25TodayRetryTimer); window.__v25TodayRetryTimer = null; }

      const _u1Warm = v23ExtractU1(data);
      if (data.u1_error || (!_u1Warm && _engine === "u1_barbell_v23")) throw new Error(data.degraded_warning || "组合数据暂不可用");
      if (_u1Warm && (_u1Warm.ok === false || !Array.isArray(_u1Warm.ranked_candidates))) throw new Error(_u1Warm.error || "候选数据不完整");
      if (_u1Warm && !hzCurrent(data)) throw new Error("档位尚未同步");


      lensCheck(data,_todayData);
      window.__v25TodayRetryCnt = 0;
      const _isFastSwrToday = Boolean(
        (_u1Warm && (_u1Warm.fast_first_screen || _u1Warm.swr_refreshing || _u1Warm.overlay_refreshing))
        || data.swr_refreshing
        || data.overlay_refreshing
      );
      const _isPoolWarming = Boolean(
        _isFastSwrToday
        || (_u1Warm && (_u1Warm.wide_kline_refreshing || _u1Warm.universe_refreshing))
        || data.wide_kline_refreshing
        || data.universe_refreshing
      );
      if (_isPoolWarming) {
        if (_todayWarmPollCount < _TODAY_WARM_POLL_MAX) {
          stopTodayWarmPoll(false);
          _todayWarmPollCapped = false;
          _todayWarmPollCount += 1;
          _todayWarmPollTimer = setTimeout(() => {
            _todayWarmPollTimer = null;
            if ((typeof document === "undefined" || !document.hidden) && ["autopilot","pool"].includes(getActivePage()) && !_todayInflight) {
              renderToday(Boolean(_todayData?._lensVerify && !_todayData?._lensForced));
            }
          }, Math.min(30000, (_isFastSwrToday ? 3000 : _TODAY_WARM_POLL_MS) * Math.ceil(_todayWarmPollCount/2)));
        } else {
          stopTodayWarmPoll(false);
          _todayWarmPollCapped = true;
        }
      } else {
        stopTodayWarmPoll(true);
      }
      const view = hzStage(data, _todayData);
      view._hzDay = hzStamp();
      lensPublish(view,data);
      if (forceRefresh && view._lensVerify && !data._lensVerify) view._lensForced=true;
      hzTodayAt = _isPoolWarming || view._offline_snapshot || view.offline_fallback ? 0 : Date.now();
      if (hzTodayAt && !view.research_only && !_u1Warm?.research_only) _writeWinTodaySnapshot(data);
      _paintTodayFromData(view, false);
    } catch (err) {
      if (reqSeq !== _todayReqSeq || (err && err.name === "AbortError" && !err.isTimeout)) return;
      const _bSteps = [5000, 15000, 45000];
      const _curTry = Number(window.__v25TodayRetryCnt || 0);
      const _canHeal = (typeof document === "undefined" || !document.hidden) && (typeof navigator === "undefined" || navigator.onLine !== false) && _curTry < _bSteps.length;
      let _healNote = "";
      if (_canHeal) {
        const _delayMs = _bSteps[_curTry];
        window.__v25TodayRetryCnt = _curTry + 1;
        if (window.__v25TodayRetryTimer) clearTimeout(window.__v25TodayRetryTimer);
        window.__v25TodayRetryTimer = setTimeout(() => {
          window.__v25TodayRetryTimer = null;
          if ((typeof document === "undefined" || !document.hidden) && (typeof navigator === "undefined" || navigator.onLine !== false) && ["autopilot","pool"].includes(getActivePage()) && !_todayInflight) {
            renderToday(false);
          }
        }, _delayMs);
        _healNote = ` · ${Math.round(_delayMs / 1000)}秒后自动重试`;
      }
      if (_todayData && root.querySelector(".v15-header-bar")) {
        hzTodayAt = 0;
        _paintTodayFromData({..._todayData, _offline_snapshot:true, _hzStage:"error"},false);
        const sb = root.querySelector(".v23-swr-sync-badge");
        if (sb) sb.remove();
        showMsg("今日建议暂未刷新", `${(err && err.message) || "网络连接异常，已保留当前页面内容"}${_healNote}`, "warn");
        return false;
      }
      _todaySig = "";
      if (getActivePage()==="pool") renderV23ScreenerDom(document.getElementById("v23ScreenerRoot"),{ok:false,error:"数据暂不可用，请重新核对"});
      root.innerHTML = `<div class="v15-card v15-empty">今日建议加载受阻：${esc((err && err.message) || err)}${esc(_healNote)} <button type="button" class="v15-btn-sm" id="v15RetryToday">立即重试</button></div>`;
      const rt = root.querySelector("#v15RetryToday");
      if (rt) rt.onclick = () => { window.__v25TodayRetryCnt = 0; if (window.__v25TodayRetryTimer) { clearTimeout(window.__v25TodayRetryTimer); window.__v25TodayRetryTimer = null; } renderToday(true); };
      return false;
    } finally {
      if (reqSeq === _todayReqSeq) { _todayAbortCtrl = null; _todayInflight = false; }
    }
  }

  function computeHoldingsSig(sent, pos, items, thList, wlCnt, acc, navSeries, diag, u1Diag) {
    // Wave 1: structural-only signature (excludes live-ticking prices/equity/dist_stop_pct) to prevent DOM flicker
    const pKey = pos.map((p) => `${p.secid || ""}:${p.shares ?? ""}:${p.stop_price ?? ""}:${p.avg_cost ?? ""}:${p.lamp || ""}:${p.tp12_hit ? 1 : 0}:${p.lock18_hit ? 1 : 0}:${p.pnl_pct >= 18 ? 1 : 0}:${p.tp25_hit ? 1 : 0}`).join(",");
    const itKey = items.map((it) => `${it.level || ""}:${it.secid || ""}:${it.action || ""}`).join("|");
    const thHead = thList[0] ? `${thList[0].date || ""}:${thList[0].secid || ""}` : "";
    const brakeLim = acc && acc.brake_limit_pct != null ? `${num(acc.brake_limit_pct, -12).toFixed(0)}` : "";
    const navArr = Array.isArray(navSeries) ? navSeries : [];
    const navLast = navArr.length ? navArr[navArr.length - 1] : null;
    const navKey = `${navArr.length}:${navLast ? (navLast.date || "") : ""}`;
    const diagObj = diag && typeof diag === "object" ? diag : {};
    const diagKey = JSON.stringify({
      i: diagObj.industry_weights || diagObj.sector_weights || diagObj.industries || diagObj.sectors || null,
      c: diagObj.high_corr_pairs || diagObj.corr_pairs || null,
    });
    const u1Obj = u1Diag && typeof u1Diag === "object" ? u1Diag : null;
    const u1Md = (u1Obj && u1Obj.macro_dashboard && typeof u1Obj.macro_dashboard === "object") ? u1Obj.macro_dashboard : {};
    const u1Rows = Array.isArray(u1Obj && u1Obj.holdings_diagnosis) ? u1Obj.holdings_diagnosis : [];
    const u1Key = u1Obj
      ? `u1d:${u1Md.target_exposure_pct ?? u1Obj.target_exposure_pct ?? ""}:${u1Obj.deadband_pct ?? ""}:${u1Md.profile ?? u1Obj.u1_profile ?? ""}:${u1Md.max_slots ?? u1Obj.max_slots ?? ""}:${u1Md.active_slots ?? ""}|`
        + u1Rows.map((r) => `${r.code || ""}:${r.status || ""}:${r.action || ""}:${r.sig_cnt ?? ""}`).join(",")
      : "";
    return [
      sent.running ? "1" : "0",
      sent.status_label || "",
      getCnSessionClock().session_phase || "",
      brakeLim,
      pKey,
      itKey,
      `${thList.length}:${wlCnt}:${thHead}`,
      navKey,
      diagKey,
      u1Key,
    ].join("||");
  }

  function patchHoldingsDynamicSlots(root, acc, pos) {
    const baseTs = _holdingsData ? (_holdingsData.quote_ts ?? _holdingsData.ts) : undefined;
    const basePrev = Boolean(_holdingsData && _holdingsData.is_prev_day);
    const qItems = pos
      .filter((p) => p && (p.secid || p.code) && Number.isFinite(Number(p.price)) && Number(p.price) > 0)
      .map((p) => ({
        secid: String(p.secid || p.code), price: Number(p.price), change_pct: p.change_pct, prev_close: p.prev_close,
        volume: p.volume, volume_unit: p.volume_unit, amount: p.amount,
        quote_ts: p.quote_ts ?? p.ts ?? p.updated_at ?? baseTs,
        is_prev_day: Boolean(p.is_prev_day || p.stale || basePrev),
        is_rolling_24h: p.is_rolling_24h,
      }));
    if (qItems.length) patchRealtimeQuotes({ quotes: qItems, quote_ts: baseTs, is_prev_day: basePrev }, "t1_holdings");
    setTextIfChanged(root.querySelector('[data-v15-kpi="total_equity"]'), fmtMoney(acc.total_equity));
    const mvSum = pos.reduce((s, p) => s + num(p.market_value != null ? p.market_value : (num(p.shares, 0) * num(p.price, 0)), 0), 0);
    const tupSum = pos.reduce((s, p) => s + num(p.pnl, 0), 0);
    setTextIfChanged(root.querySelector('[data-v15-kpi="market_value"]'), fmtMoney(acc.market_value != null ? acc.market_value : mvSum));
    const tupEl = root.querySelector('[data-v15-kpi="total_unreal_pnl"]');
    if (tupEl) {
      const tupVal = acc.total_unreal_pnl != null ? acc.total_unreal_pnl : tupSum;
      setTextIfChanged(tupEl, fmtMoney(tupVal));
      applyUdSemanticClass(tupEl, tupVal);
    }
    const tpEl = root.querySelector('[data-v15-kpi="today_pnl"]');
    if (tpEl) { setTextIfChanged(tpEl, `${fmtMoney(acc.today_pnl)} (${fmtPct(acc.today_pnl_pct)})`); applyUdSemanticClass(tpEl, acc.today_pnl); }
    const twEl = root.querySelector('[data-v15-kpi="twrr_pct"]');
    if (twEl) { setTextIfChanged(twEl, fmtPct(acc.twrr_pct)); applyUdSemanticClass(twEl, acc.twrr_pct); }
    setTextIfChanged(root.querySelector('[data-v15-kpi="cash"]'), fmtMoney(acc.cash));
    setTextIfChanged(root.querySelector('[data-v15-kpi="drawdown_pct"]'), `${num(acc.drawdown_pct, 0).toFixed(1)}%`);
    setTextIfChanged(root.querySelector('[data-v15-kpi="brake_limit_pct"]'), `${num(acc.brake_limit_pct, -12).toFixed(0)}%`);
    const brakeEl = root.querySelector(".v15-brake-fill");
    if (brakeEl) {
      const ddAbs = Math.min(Math.abs(num(acc.drawdown_pct, 0)), Math.abs(num(acc.brake_limit_pct, 12)));
      const ddRatio = Math.min(100, Math.round((ddAbs / Math.max(Math.abs(num(acc.brake_limit_pct, 12)), 1)) * 100));
      brakeEl.style.width = `${ddRatio}%`;
      brakeEl.classList.toggle("is-danger", ddRatio >= 85);
      brakeEl.classList.toggle("is-warn", ddRatio >= 60 && ddRatio < 85);
    }
    const posByCode = new Map(pos.map((p) => [String(p.secid || ""), p]));
    root.querySelectorAll(".v15-pos-card[data-pos-code]").forEach((card) => {
      const p = posByCode.get(card.dataset.posCode || "");
      if (!p) return;
      const bfEl = card.querySelector(".v207-buf-fill");
      if (bfEl) {
        const bv = (p.stop_buffer_pct != null && String(p.stop_buffer_pct).trim() !== "") ? Number(p.stop_buffer_pct) : NaN;
        const br = Number.isFinite(bv) ? Math.max(4, Math.min(100, Math.round((Math.max(0, bv) / 12) * 100))) : 50;
        bfEl.style.width = `${br}%`;
        applyLampClass(bfEl, p.lamp);
      }
    });
  }

  function v23HoldingUrgencyRank(p, ud) {
    const st = ud ? String(ud.status || "").toUpperCase() : "";
    if (st === "SIGNAL_EXIT" || st === "COST_HARD_STOP") return 0;
    if (st === "DEFER_SELL") return 1;
    if (st === "MACRO_TRIM") return 2;
    if (st === "WEAK_TO_STRONG") return 2.5;
    if (st === "CORR_WARNING") return 3;
    if (st === "HOLD_TREND") return 4;
    if (st === "SAFE_PROFIT") return 5;
    const lmp = safeLamp(p && p.lamp);
    if (lmp === "triggered") return 0;
    if (lmp === "warn") return 2;
    return Number(p && p.pnl_pct) >= 20 ? 5 : 4;
  }

  function v23HoldingStatusMeta(p, ud) {
    const st = ud ? String(ud.status || "").toUpperCase() : "";
    if (st === "COST_HARD_STOP") return { code: "COST_HARD_STOP", badge: "硬止损", label: "硬止损", tone: "danger", cardTone: "v23-tone-danger" };
    if (st === "SIGNAL_EXIT") return { code: "SIGNAL_EXIT", badge: "触发清仓", label: "触发清仓", tone: "danger", cardTone: "v23-tone-danger" };
    if (st === "DEFER_SELL") return { code: "DEFER_SELL", badge: "顺延待卖", label: "顺延待卖", tone: "warn", cardTone: "v23-tone-warn" };
    if (st === "MACRO_TRIM") return { code: "MACRO_TRIM", badge: "宏控减仓", label: "宏控减仓", tone: "warn", cardTone: "v23-tone-warn" };
    if (st === "WEAK_TO_STRONG") {
      const _g = (ud && Number.isFinite(Number(ud.gap_score))) ? `弱换强 +${Number(ud.gap_score).toFixed(1)}分` : "弱换强";
      return { code: "WEAK_TO_STRONG", badge: _g, label: _g, tone: "warn", cardTone: "v23-tone-warn" };
    }
    if (st === "CORR_WARNING") return { code: "CORR_WARNING", badge: "同源拥挤", label: "同源拥挤", tone: "warn", cardTone: "v23-tone-warn" };
    if (st === "SAFE_PROFIT") return { code: "SAFE_PROFIT", badge: "厚垫持仓", label: "厚垫持仓", tone: "hold", cardTone: "v23-tone-indigo" };
    if (st === "HOLD_TREND") return { code: "HOLD_TREND", badge: "持仓守护中", label: "持仓守护中", tone: "hold", cardTone: "v23-tone-indigo" };
    if (st === "DATA_MISSING") return { code: "DATA_MISSING", badge: "持仓守护中", label: "持仓守护中", tone: "hold", cardTone: "v23-tone-indigo" };
    const lmp = safeLamp(p && p.lamp);
    if (lmp === "triggered") return { code: "SIGNAL_EXIT", badge: "已破止损", label: "已破止损", tone: "danger", cardTone: "v23-tone-danger" };
    if (lmp === "warn") return { code: "MACRO_TRIM", badge: "接近止损", label: "接近止损", tone: "warn", cardTone: "v23-tone-warn" };
    return Number(p && p.pnl_pct) >= 20
      ? { code: "SAFE_PROFIT", badge: "厚垫持仓", label: "厚垫持仓", tone: "hold", cardTone: "v23-tone-indigo" }
      : { code: "HOLD_TREND", badge: "持仓守护中", label: "持仓守护中", tone: "hold", cardTone: "v23-tone-indigo" };
  }

  const _WIN_HOLD_CACHE_KEY = "hz_v15_win_portfolio_cache_v1";
  let _holdInflight = false;
  function _readWinHoldSnapshot() {
    try {
      const raw = localStorage.getItem(_WIN_HOLD_CACHE_KEY);
      if (!raw) return null;
      const obj = JSON.parse(raw);
      return (obj && obj.ok && obj.account) ? obj : null;
    } catch (_) { return null; }
  }
  function _writeWinHoldSnapshot(data) {
    try {
      if (!data || !data.ok) return;
      const slim = {
        ok: true,
        account: data.account || {},
        session_meta: data.session_meta || {},
        positions: Array.isArray(data.positions) ? data.positions : [],
        trade_history: Array.isArray(data.trade_history) ? data.trade_history.slice(0, 20) : [],
        watchlist_count: data.watchlist_count || 0,
        daily_nav_series: Array.isArray(data.daily_nav_series) ? data.daily_nav_series.slice(-60) : [],
        portfolio_diagnostics: data.portfolio_diagnostics || {},
        u1_diagnosis: data.u1_diagnosis || null,
        sentinel: data.sentinel || {},
      };
      localStorage.setItem(_WIN_HOLD_CACHE_KEY, JSON.stringify(slim));
    } catch (_) {}
  }

  async function renderHoldings(forceRefresh) {
    const root = document.getElementById("v15HoldingsRoot");
    if (!root) return;
    const nowTs = Date.now();
    // Wave 1: in-flight guard — never let 25s background timer abort() an active request
    if (!forceRefresh && _holdInflight) return;
    if (!forceRefresh && nowTs - _lastHoldTriggerTs < 180) return;
    _lastHoldTriggerTs = nowTs;
    if (forceRefresh && _holdAbortCtrl) { try { _holdAbortCtrl.abort(); } catch (_) {} _holdAbortCtrl = null; }
    _holdAbortCtrl = typeof AbortController === "function" ? new AbortController() : null;
    _holdInflight = true;
    const reqSeq = ++_holdReqSeq;
    // v23.9.0: True SWR instant full-card paint (<50ms) from localStorage snapshot on cold open
    const _paintHoldingsFromData = (data, isSnap) => {
      const acc = data.account || {};
      const pos = (Array.isArray(data.positions) ? data.positions : []).filter((x) => x && typeof x === "object");
      window.__v1060AutopilotHolds = pos;
      const sent = data.sentinel || {};
      const items = (Array.isArray(sent.items) ? sent.items : []).filter((x) => x && typeof x === "object");
      const thList = (Array.isArray(data.trade_history) ? data.trade_history : []).filter((x) => x && typeof x === "object");
      const wlCnt = Math.max(0, Math.round(num(data.watchlist_count, 0)));
      const navSeries = Array.isArray(data.daily_nav_series) ? data.daily_nav_series
        : (Array.isArray(acc.daily_nav_series) ? acc.daily_nav_series : []);
      const diag = (data.portfolio_diagnostics && typeof data.portfolio_diagnostics === "object")
        ? data.portfolio_diagnostics
        : ((acc.portfolio_diagnostics && typeof acc.portfolio_diagnostics === "object") ? acc.portfolio_diagnostics : {});

      if (!isSnap && pos.length > 0 && !sent.running && !_autoMonTried) {
        _autoMonTried = true;
        v15PostJsonWithCsrf("/api/monitor/start", {}, 12000).then((r) => {
          if (r && r.ok !== false) emitBus("monitor:changed", { running: true, source: "auto_start" });
        }).catch(() => {});
      }

      const nextSig = computeHoldingsSig(sent, pos, items, thList, wlCnt, acc, navSeries, diag, data.u1_diagnosis);
      const canPatch = !isSnap && !forceRefresh && Boolean(_holdingsData) && Boolean(_holdSig) && nextSig === _holdSig && Boolean(root.querySelector(".v15-status-bar"));
      _holdingsData = data; _holdingsFetchedAt = Date.now();
      HaoziQuoteStore.hydratePortfolio(_todayData, _holdingsData);
      if (canPatch) {
        patchHoldingsDynamicSlots(root, acc, pos);
        const sb = root.querySelector(".v23-swr-sync-badge");
        if (sb) {
          const pillHtml = formatSessionFreshnessPill(data.session_meta, _holdingsFetchedAt);
          if (pillHtml) sb.outerHTML = pillHtml; else sb.remove();
        }
        return true;
      }
      _holdSig = nextSig;

      const ddAbs = Math.min(Math.abs(num(acc.drawdown_pct, 0)), Math.abs(num(acc.brake_limit_pct, 12)));
      const ddRatio = Math.min(100, Math.round((ddAbs / Math.max(Math.abs(num(acc.brake_limit_pct, 12)), 1)) * 100));
      const brakeCls = ddRatio >= 85 ? "is-danger" : (ddRatio >= 60 ? "is-warn" : "");
      const u1DiagObj = (data.u1_diagnosis && typeof data.u1_diagnosis === "object")
        ? data.u1_diagnosis
        : (v23ExtractU1(_todayData) || _v23ScrData || null);
      const u1MacroH = (u1DiagObj && u1DiagObj.macro_dashboard && typeof u1DiagObj.macro_dashboard === "object")
        ? u1DiagObj.macro_dashboard : {};
      const u1DiagByCode = new Map();
      const _mergeU1Row = (row) => {
        if (!row || typeof row !== "object") return;
        const k = normCodeKey(row.secid || row.code);
        if (!k) return;
        const prev = u1DiagByCode.get(k) || {};
        u1DiagByCode.set(k, Object.assign({}, prev, row, {
          sig_flags: row.sig_flags || prev.sig_flags || null,
          max_corr_with_book: row.max_corr_with_book != null ? row.max_corr_with_book : (row.max_corr != null ? row.max_corr : prev.max_corr_with_book),
          max_corr_peer: row.max_corr_peer || prev.max_corr_peer || "",
          dist_stop_pct: row.dist_stop_pct != null ? row.dist_stop_pct : prev.dist_stop_pct,
        }));
      };
      if (u1DiagObj && u1DiagObj.today_orders && Array.isArray(u1DiagObj.today_orders.holds)) {
        u1DiagObj.today_orders.holds.forEach(_mergeU1Row);
      }
      const u1DiagArr = Array.isArray(u1DiagObj && u1DiagObj.holdings_diagnosis)
        ? u1DiagObj.holdings_diagnosis
        : (Array.isArray(data.holdings_diagnosis) ? data.holdings_diagnosis : []);
      u1DiagArr.forEach(_mergeU1Row);

      const totalEq = num(acc.total_equity, 0);
      const cashVal = num(acc.cash, 0);
      const _isDefEtfPos = (p) => { const k = normCodeKey(p && (p.secid || p.code)); return k === "511260" || k === "518880"; };
      const aSharePos = pos.filter((p) => !_isDefEtfPos(p));
      const mktValSum = aSharePos.reduce((s, p) => s + num(p.market_value != null ? p.market_value : (num(p.shares, 0) * num(p.price, 0)), 0), 0);
      const totalUnrealPnl = pos.reduce((s, p) => s + num(p.pnl, 0), 0);
      const calcCurExp = totalEq > 0 ? Math.max(0, Math.min(100, (mktValSum / totalEq) * 100)) : 0;
      const curExp = Number.isFinite(Number(u1MacroH.current_exposure_pct)) ? Number(u1MacroH.current_exposure_pct) : calcCurExp;
      const hasTgtExp = u1MacroH.target_exposure_pct != null && u1MacroH.target_exposure_pct !== "" && Number.isFinite(Number(u1MacroH.target_exposure_pct));
      const tgtExp = hasTgtExp ? Number(u1MacroH.target_exposure_pct) : 100;
      const deadbandLine = Math.min(100, tgtExp + 12);
      const overDeadband = hasTgtExp && (curExp > deadbandLine);
      const holdProf = "dual_leader_4s";
      const _hProfLabels = { dual_leader_4s: "4槽真龙头", balanced_6s: "4槽真龙头" };
      const maxSlots = Number.isFinite(Number(u1MacroH.max_slots)) && Number(u1MacroH.max_slots) > 0 ? Math.min(6, Number(u1MacroH.max_slots)) : 6;
      const usedSlots = Math.max(0, Number.isFinite(Number(u1MacroH.active_slots)) ? Number(u1MacroH.active_slots) : aSharePos.length);
      const slotCellsHtml = Array.from({ length: maxSlots }, (_, i) => {
        const cls = i < usedSlots ? (overDeadband ? "is-warn" : "is-used") : "";
        return `<span class="v23-slot-pill ${cls}" title="槽位 ${i + 1}/${maxSlots}"></span>`;
      }).join("");

      const sortedPos = pos.slice().sort((a, b) => {
        const ua = u1DiagByCode.get(normCodeKey(a.secid || a.code)) || null;
        const ub = u1DiagByCode.get(normCodeKey(b.secid || b.code)) || null;
        const ra = v23HoldingUrgencyRank(a, ua);
        const rb = v23HoldingUrgencyRank(b, ub);
        if (ra !== rb) return ra - rb;
        return num(a.stop_buffer_pct, 99) - num(b.stop_buffer_pct, 99);
      });

      const holdDrillMap = new Map();
      ensureV16Styles();

      const cardsHtml = sortedPos.length ? sortedPos.map((p) => {
        const lmp = safeLamp(p.lamp);
        const sym = currencySymbolOf(p.secid || p.code, p.currency);
        const pKey = normCodeKey(p.secid || p.code);
        const isDefEtf = pKey === "511260" || pKey === "518880";
        const ud = isDefEtf ? null : (u1DiagByCode.get(pKey) || null);
        const meta = isDefEtf
          ? { tone: "hold", badge: pKey === "511260" ? "防御泊车 · T+0" : "黄金压舱 · T+0", label: pKey === "511260" ? "国债避风港" : "永固压舱石" }
          : v23HoldingStatusMeta(p, ud);
        const effStop = (ud && Number(ud.stop_ref) > 0) ? Number(ud.stop_ref) : Number(p.stop_price || 0);
        const effBufPct = (ud && ud.dist_stop_pct != null && Number.isFinite(Number(ud.dist_stop_pct)))
          ? Number(ud.dist_stop_pct) : num(p.stop_buffer_pct, 0);
        const bufBarW = Math.max(4, Math.min(100, Math.round((Math.max(0, effBufPct) / 12) * 100)));
        const mktVal = num(p.market_value != null ? p.market_value : (num(p.shares, 0) * num(p.price, 0)), 0);
        const weightPct = (ud && Number.isFinite(Number(ud.weight_pct))) ? Number(ud.weight_pct) : (totalEq > 0 ? (mktVal / totalEq) * 100 : 0);
        const corrVal = ud ? Number(ud.max_corr_with_book != null ? ud.max_corr_with_book : ud.max_corr) : NaN;
        const corrWarnHtml = (Number.isFinite(corrVal) && corrVal >= 0.70)
          ? `<span class="v23-corr-warn" title="与组合内其他持仓60日相关系数达 ${corrVal.toFixed(2)}">⚠️ 同源拥挤 ${corrVal.toFixed(2)}${ud && ud.max_corr_peer ? ` (${esc(ud.max_corr_peer)})` : ""}</span>` : "";
        const isStar = /^(688|689)\d{3}$/.test(pKey);
        const isCrypto = /^crypto\./i.test(String(p.secid || ""));
        const shTxt = isCrypto ? `${Number(num(p.shares, 0).toFixed(4))}枚` : `${Math.round(num(p.shares, 0)).toLocaleString("zh-CN")}股`;
        const sellSh = isCrypto ? Number(num(p.shares, 0).toFixed(6)) : Math.round(num(p.shares, 0));

        if (pKey) {
          holdDrillMap.set(pKey, {
            secid: p.secid, code: p.code || pKey, name: p.name,
            holding: {
              shares: num(p.shares, 0), avg_cost: num(p.avg_cost, 0), price: num(p.price, 0),
              pnl: num(p.pnl, 0), pnl_pct: num(p.pnl_pct, 0), stop_price: effStop,
              stop_buffer_pct: effBufPct, lamp: lmp, status_label: meta.label,
            },
            u1: ud || null,
          });
        }
        return `
          <article class="v23-hold-card is-${meta.tone}" data-holding-code="${esc(pKey)}" data-lamp="${lmp}">
            <div class="v23-hold-head">
              <div class="v23-hold-id" role="button" tabindex="0" data-v15-jump="${esc(p.secid)}" data-v15-jump-name="${esc(p.name)}">
                <span class="v23-hold-badge is-${meta.tone}">${esc(meta.badge)}</span>
                <strong>${esc(p.name)}</strong>
                <span class="v15-code">${esc(p.code || pKey)}</span>
                ${(p.industry || (ud && ud.industry) || p.sector) ? `<span class="v25-ind-pill">${esc(p.industry || (ud && ud.industry) || p.sector)}</span>` : ""}
                ${(window.HaoziLeaders && typeof window.HaoziLeaders.getHoldingBadgeHtml === "function") ? window.HaoziLeaders.getHoldingBadgeHtml(p.secid || p.code || pKey) : ""}
              </div>
              <div class="v23-hold-pnl ${udCls(p.pnl)}">
                <b data-quote-code="${esc(p.secid)}" data-quote-field="pnl_pct">${fmtPct(p.pnl_pct)}</b>
                <span data-quote-code="${esc(p.secid)}" data-quote-field="pnl">${fmtMoney(p.pnl, sym)}</span>
              </div>
            </div>

            <div class="v23-hold-subrow">
              <span class="v23-hold-weight">仓位 <b>${weightPct.toFixed(1)}%</b></span>
              ${isDefEtf ? `<span class="v23-lamp is-ok">${pKey === "511260" ? "国债避风港 · 免个股止损" : "永固压舱石 · 免个股止损"}</span>` : (ud ? renderV23LampRowHtml(ud.sig_flags, ud.sig_cnt) : `<span class="v23-lamp is-off">待扫描</span>`)}
              ${isDefEtf ? "" : corrWarnHtml}
            </div>

            <div class="v23-hold-stop">
              ${isDefEtf
                ? `<div class="v23-stop-bar-box"><div class="v23-stop-labels"><span>🛡️ 防御 ETF（T+0）：不参与个股止损与大盘熔断清仓，随双轨模式自动调仓</span></div></div>`
                : `<div class="v23-stop-bar-box">
                    <div class="v23-stop-labels">
                      <span>止损参考 <b>${effStop > 0 ? `${esc(sym)}${fmtPx(effStop)}` : "—"}</b></span>
                      <span class="${effBufPct <= 3 ? "is-danger" : ""}">${effStop > 0 ? `安全垫 ${effBufPct >= 0 ? "+" : ""}${effBufPct.toFixed(1)}%` : "待同步"}</span>
                    </div>
                    <div class="v23-stop-track"><span class="v207-buf-fill is-${lmp}" style="width:${bufBarW}%"></span></div>
                  </div>`}
            </div>

            <div class="v23-hold-metrics">
              <div class="v23-hm-cell"><span>持仓股数</span><b>${shTxt}</b></div>
              <div class="v23-hm-cell"><span>持仓成本</span><b>${esc(sym)}${fmtPx(p.avg_cost)}</b></div>
              <div class="v23-hm-cell"><span>最新现价</span><b data-quote-code="${esc(p.secid)}" data-quote-field="price" data-quote-prefix="${esc(sym)}">${esc(sym)}${fmtPx(p.price)}</b></div>
              <div class="v23-hm-cell"><span>持仓市值</span><b data-quote-code="${esc(p.secid)}" data-quote-field="mkt_val">${fmtMoney(mktVal, "¥")}</b></div>
            </div>

            <div class="v23-hold-actions">
              <button type="button" class="v15-btn-ghost" data-v15-jump="${esc(p.secid)}" data-v15-jump-name="${esc(p.name)}">看K线</button>
              <button type="button" class="v15-btn-ghost" data-v23-add="${esc(p.secid)}" data-name="${esc(p.name)}" data-price="${num(p.price, 0)}" data-shares="${isCrypto ? (num(p.price, 0) >= 10000 ? 0.01 : (num(p.price, 0) >= 1000 ? 0.1 : (num(p.price, 0) >= 100 ? 1 : 0.01))) : (/^(105|106|107)\./.test(String(p.secid || "")) ? 1 : (/^(116|124)\./.test(String(p.secid || "")) ? (Number(p.lot_size) > 0 ? Math.round(Number(p.lot_size)) : 100) : (isStar ? 200 : 100)))}" data-stop="${num(effStop, 0)}">加仓</button>
              <button type="button" class="v15-btn-ghost" data-v15-sell="${esc(p.secid)}" data-name="${esc(p.name)}" data-price="${num(p.price, 0)}" data-shares="${sellSh}">减仓</button>
              <button type="button" class="v15-btn-ghost" data-v23-stop="${esc(p.secid)}" data-code="${esc(p.code || pKey)}" data-name="${esc(p.name)}">设止损</button>
              ${p.lock18_hit ? `<button type="button" class="v15-btn-sm is-accent" data-v15-lock="${esc(p.secid)}" data-name="${esc(p.name)}">锁保本</button>` : ""}
              <button type="button" class="v15-btn-ghost v23-btn-del" data-v23-del="${esc(p.secid)}" data-name="${esc(p.name)}" title="直接删除该条持仓记录">删除</button>
            </div>
          </article>`;
      }).join("") : `<div class="v23-scr-empty">暂无实盘持仓。点击上方「+ 记买入」或「导入交割单」即可自动接管组合止损与风险诊断。</div>`;

      root.innerHTML = `
        <section class="v23-hold-hero">
          <div class="v15-status-bar v23-hold-topbar">
            <div class="v15-status-left">
              <span class="v15-sentinel-pill ${sent.running ? "is-live" : ""}">● ${esc(sent.status_label || "盘中自动盯盘中")}</span>
              ${isSnap ? `<span class="v15-sentinel-pill v23-swr-sync-badge">正在同步最新行情…</span>` : formatSessionFreshnessPill(data.session_meta, _holdingsFetchedAt)}
              <span class="v23-brake-inline">回撤 <b data-v15-kpi="drawdown_pct">${num(acc.drawdown_pct, 0).toFixed(1)}%</b>/<b data-v15-kpi="brake_limit_pct">${num(acc.brake_limit_pct, -12).toFixed(0)}%</b> <span class="v23-brake-mini-track"><span class="v15-brake-fill ${brakeCls}" style="width:${ddRatio}%"></span></span></span>
            </div>
            <div class="v15-meta-right">
              <button type="button" class="v15-btn-primary" id="v15HAddBtn">+ 记买入</button>
              <button type="button" class="v15-btn-ghost" data-v17-cta="import_csv">导入交割单</button>
              <button type="button" class="v15-btn-ghost" id="v15HAlertRulesBtn">盘中盯盘</button>
              <button type="button" class="v15-btn-ghost" id="v15CashflowBtn">出入金</button>
              <button type="button" class="v15-btn-ghost" id="v15HRefreshBtn">刷新</button>
            </div>
          </div>

          <div class="v23-hold-kpis">
            <div class="v23-exec-kpi">
              <span class="v23-kpi-lbl">总资产</span>
              <strong class="v23-kpi-val" data-v15-kpi="total_equity">${fmtMoney(acc.total_equity)}</strong>
              <span class="v23-kpi-sub">真实收益率 <b class="${udCls(acc.twrr_pct)}" data-v15-kpi="twrr_pct">${fmtPct(acc.twrr_pct)}</b></span>
            </div>
            <div class="v23-exec-kpi">
              <span class="v23-kpi-lbl">累计浮盈亏</span>
              <strong class="v23-kpi-val ${udCls(totalUnrealPnl)}" data-v15-kpi="total_unreal_pnl">${fmtMoney(totalUnrealPnl)}</strong>
              <span class="v23-kpi-sub">今日 <b class="${udCls(acc.today_pnl)}" data-v15-kpi="today_pnl">${fmtMoney(acc.today_pnl)} (${fmtPct(acc.today_pnl_pct)})</b></span>
            </div>
            <div class="v23-exec-kpi">
              <span class="v23-kpi-lbl">持仓市值</span>
              <strong class="v23-kpi-val" data-v15-kpi="market_value">${fmtMoney(mktValSum)}</strong>
              <span class="v23-kpi-sub">当前仓位 ${curExp.toFixed(1)}% · ${pos.length} 只标的</span>
            </div>
            <div class="v23-exec-kpi">
              <span class="v23-kpi-lbl">可用现金</span>
              <strong class="v23-kpi-val" data-v15-kpi="cash">${fmtMoney(acc.cash)}</strong>
              <span class="v23-kpi-sub">现金占比 ${(totalEq > 0 ? Math.max(0, (cashVal / totalEq) * 100) : 0).toFixed(1)}%</span>
            </div>
          </div>

          <div class="v23-slot-dashboard" data-v23-slot-meter="1">
            <div class="v23-slot-meter-head">
              <strong>${esc(_hProfLabels[holdProf] || "4槽真龙头")} · ${maxSlots} 槽位仪表盘</strong>
              <span>已占 <b>${usedSlots} / ${maxSlots}</b> 槽 · 当前 <b>${curExp.toFixed(1)}%</b> / 目标 <b>${hasTgtExp ? `${tgtExp.toFixed(1)}%` : "待同步"}</b></span>
            </div>
            <div class="v23-slot-pills" aria-label="${maxSlots}槽仓位占用">${slotCellsHtml}</div>
            <div class="v23-exp-bar-wrap">
              <div class="v23-exp-track">
                <span class="v23-exp-fill ${overDeadband ? "is-over" : ""}" style="width:${Math.max(2, Math.min(100, curExp)).toFixed(1)}%"></span>
                ${hasTgtExp ? `<span class="v23-exp-marker is-target" style="left:${Math.max(2, Math.min(98, tgtExp)).toFixed(1)}%" title="目标仓位 ${tgtExp.toFixed(1)}%"></span>` : ""}
                ${hasTgtExp ? `<span class="v23-exp-marker is-deadband" style="left:${Math.max(2, Math.min(99, deadbandLine)).toFixed(1)}%" title="+12% 宏观减仓死区线 ${deadbandLine.toFixed(1)}%"></span>` : ""}
              </div>
              <div class="v23-slot-deadband ${overDeadband ? "is-over" : ""}">
                <span>${hasTgtExp ? `目标仓位标线 ${tgtExp.toFixed(0)}% · +12% 宏观减仓死区线 ${deadbandLine.toFixed(0)}%` : "目标仓位待同步（进入「今日」页后自动更新）"}</span>
                <span>${!hasTgtExp ? "零排名踢出保护生效中" : (overDeadband ? "⚠️ 已超出目标 +12% 死区，触发宏控降仓" : "✓ 处于目标 +12% 死区保护内，零排名踢出持续生效")}</span>
              </div>
            </div>
          </div>
        </section>
        ${buildHoldingsTriageHtml(pos)}

        <section class="v23-hold-sec">
          <div class="v23-stream-head">
            <h3>组合风险诊断卡片（${pos.length}）</h3>
            <span class="v15-sec-sub">按 触发清仓 → 顺延待卖 → 宏控减仓 → 同源拥挤 → 趋势持有 → 厚垫持仓 排序</span>
          </div>
          <div class="v23-hold-grid">${cardsHtml}</div>
        </section>

        <div class="v23-hold-footer-grid">
          <details class="v15-card v23-hold-fold">
            <summary>
              <div>
                <strong>今日风控提醒（${items.length}）与历史平仓复盘（${thList.length} 笔）</strong>
                <span class="v15-sec-sub">自选关注 ${wlCnt} 只 · 点击展开</span>
              </div>
              <span class="v15-fold-arrow">▾</span>
            </summary>
            <div class="v23-hold-fold-body">
              <div class="v15-timeline">
                ${items.length ? items.map((it) => `
                  <div class="v15-tl-item is-${safeSev(it.level)}">
                    <div class="v15-tl-title"><strong>${esc(it.title)}</strong></div>
                    <div class="v15-tl-desc">${esc(it.detail)}</div>
                  </div>`).join("") : `<div class="v15-sub-txt">当前所有持仓运行平稳，暂无新增风险提醒。</div>`}
              </div>
              <div class="v15-fold-list" style="margin-top:10px;">
                ${thList.length ? thList.slice(0, 10).map((t) => {
                  const tp = Number(t.pnl_pct || 0);
                  return `<div class="v15-hist-row"><span><b>${esc(t.name || t.secid)}</b> <span class="v15-code">${esc(t.date || "")}</span></span><b class="${udCls(tp)}">${fmtPct(tp)}</b></div>`;
                }).join("") : `<div class="v15-sub-txt">暂无历史已平仓记录</div>`}
              </div>
            </div>
          </details>

          <details class="v15-card v16-nav-card v23-hold-fold">
            <summary>
              <div class="v16-nav-sum-left">
                <strong>净值曲线与风险归因</strong>
                <span class="v15-sec-sub">${navSeries.length >= 2 ? `近 ${navSeries.length} 日净值 vs 沪深300` : "账户收益与相关性诊断"}（点击展开）</span>
              </div>
              <span class="v15-fold-arrow">▾</span>
            </summary>
            <div class="v16-nav-body">
              ${buildNavBenchmarkChartHtml(navSeries)}
              ${buildPortfolioDiagnosticsHtml(diag, pos.length)}
            </div>
          </details>
        </div>`;

      bindV17EmptyCtas(root);
      const addBtn = root.querySelector("#v15HAddBtn");
      if (addBtn) addBtn.onclick = () => openQuickTradeModal({ side: "buy" });
      const cfBtn = root.querySelector("#v15CashflowBtn");
      if (cfBtn) cfBtn.onclick = () => openCashflowModal();
      const hAlertBtn = root.querySelector("#v15HAlertRulesBtn");
      if (hAlertBtn) hAlertBtn.onclick = () => openAlertRulesDrawer();
      const refBtn = root.querySelector("#v15HRefreshBtn");
      if (refBtn) refBtn.onclick = () => renderHoldings(true);
      const batchLockBtn = root.querySelector("#v208BatchLockBtn");
      if (batchLockBtn) {
        batchLockBtn.onclick = async () => {
          if (batchLockBtn.disabled) return;
          const sids = String(batchLockBtn.dataset.lockSecids || "").split(",").map((x) => x.trim()).filter(Boolean);
          if (!sids.length) return;
          batchLockBtn.disabled = true;
          let okCnt = 0;
          try {
            for (const sid of sids) {
              try {
                await postQuickTrade({ side: "lock_breakeven", secid: sid });
                okCnt += 1;
              } catch (_) {}
            }
            if (okCnt > 0) {
              showMsg("保本线已批量锁定", `已将 ${okCnt} 只持仓止损上移至成本上方 1.2%`, "success");
              refreshAll();
            } else {
              showMsg("操作未完成", "批量锁保本失败，请稍后重试", "error");
            }
          } finally {
            batchLockBtn.disabled = false;
          }
        };
      }

      root.querySelectorAll("[data-v15-lock]").forEach((btn) => {
        btn.onclick = async () => {
          if (btn.disabled) return;
          btn.disabled = true;
          try {
            await postQuickTrade({ side: "lock_breakeven", secid: btn.dataset.v15Lock });
            showMsg("保本线已锁定", `${btn.dataset.name} 止损已上移至成本上方 1.2%`, "success");
            refreshAll();
          } catch (e) { showMsg("操作失败", e.message || "请重试", "error"); }
          finally { btn.disabled = false; }
        };
      });
      root.querySelectorAll("[data-v23-add]").forEach((btn) => {
        btn.onclick = () => openQuickTradeModal({
          side: "buy", secid: btn.dataset.v23Add, name: btn.dataset.name,
          price: Number(btn.dataset.price || 0), shares: Number(btn.dataset.shares || 0),
          stop_price: Number(btn.dataset.stop || 0),
        });
      });
      root.querySelectorAll("[data-v15-sell]").forEach((btn) => {
        btn.onclick = () => openQuickTradeModal({
          side: "sell", secid: btn.dataset.v15Sell, name: btn.dataset.name,
          price: Number(btn.dataset.price || 0), shares: Number(btn.dataset.shares || 0),
        });
      });
      root.querySelectorAll("[data-v23-stop]").forEach((btn) => {
        btn.onclick = () => openAlertRulesDrawer({
          secid: btn.dataset.v23Stop, code: btn.dataset.code, name: btn.dataset.name,
        });
      });
      root.querySelectorAll("[data-v23-del]").forEach((btn) => {
        btn.onclick = async (ev) => {
          if (ev) { ev.preventDefault(); ev.stopPropagation(); }
          const sid = String(btn.dataset.v23Del || "").trim();
          const nm = String(btn.dataset.name || sid);
          if (!sid || btn.disabled) return;
          if (btn.dataset.delArmed !== "1") {
            btn.dataset.delArmed = "1";
            btn.classList.add("is-armed");
            btn.textContent = "确认删除";
            if (btn._delTimer) clearTimeout(btn._delTimer);
            btn._delTimer = setTimeout(() => {
              btn.dataset.delArmed = "";
              btn.classList.remove("is-armed");
              if (!btn.disabled) btn.textContent = "删除";
            }, 4000);
            return;
          }
          if (btn._delTimer) { clearTimeout(btn._delTimer); btn._delTimer = null; }
          btn.dataset.delArmed = "";
          btn.classList.remove("is-armed");
          btn.disabled = true;
          btn.textContent = "删除中…";
          try {
            const j = await v15PostJsonWithCsrf("/api/autopilot/config", { action: "remove_holding", secid: sid }, 12000);
            if (j && j.error) throw new Error(j.error);
            const _rmKey = normCodeKey(sid);
            try {
              if (Array.isArray(window.__v1060AutopilotHolds)) {
                window.__v1060AutopilotHolds = window.__v1060AutopilotHolds.filter((h) => {
                  const hs = String((h && (h.secid || h.code)) || "");
                  return hs !== sid && normCodeKey(hs) !== _rmKey;
                });
              }
            } catch (_) {}
            _holdingsData = null;
            _holdSig = "";
            _todayData = null;
            try { localStorage.removeItem(_WIN_HOLD_CACHE_KEY); } catch (_) {}
            try { if (window.HaoziEventBus) window.HaoziEventBus.emit("portfolio:changed", { source: "v23_delete", side: "delete", secid: sid }); } catch (_) {}
            try { if (window.HaoziEventBus) window.HaoziEventBus.emit("watchlist:changed", { source: "v23_delete", side: "delete", secid: sid }); } catch (_) {}
            showMsg("已删除持仓", `已移除 ${nm} 的持仓记录并返还对应资金`, "success");
            await renderHoldings(true);
          } catch (e) {
            showMsg("删除失败", String((e && e.message) || e || "网络异常"), "error");
            btn.disabled = false;
            btn.textContent = "删除";
          }
        };
      });
      root.querySelectorAll("[data-v15-jump]").forEach((btn) => {
        btn.onclick = () => {
          const sid = btn.dataset.v15Jump;
          const nm = btn.dataset.v15JumpName || "";
          const ctx = holdDrillMap.get(normCodeKey(sid)) || null;
          jumpToQuote(sid, nm, ctx);
        };
      });
      return true;
    };

    if (!_holdingsData) {
      const snap = _readWinHoldSnapshot();
      if (snap) {
        try { _paintHoldingsFromData(snap, true); } catch (_) {}
      } else {
        root.innerHTML = `<div class="v15-card v15-loading">正在同步实盘持仓…</div>`;
      }
    }
    try {
      const _hReqProf = (() => { try { const s = String(localStorage.getItem("hz_u1_profile") || "").trim().toLowerCase(); return (s === "elite_4s" || s === "balanced_6s" || s === "strict_fresh" || s === "wide_1500_strict") ? s : ""; } catch (_) { return ""; } })();
      const _hQs = [_hReqProf ? `profile=${encodeURIComponent(_hReqProf)}` : "", forceRefresh ? "refresh=1" : ""].filter(Boolean).join("&");
      const data = await v15FetchJson(
        _hQs ? `/api/portfolio/unified?${_hQs}` : "/api/portfolio/unified",
        { cache: "no-store", signal: _holdAbortCtrl ? _holdAbortCtrl.signal : undefined },
        15000
      );
      if (reqSeq !== _holdReqSeq) return;
      if (!data || !data.ok) throw new Error((data && data.error) || "加载失败");
      window.__v25HoldRetryCnt = 0;
      if (window.__v25HoldRetryTimer) { clearTimeout(window.__v25HoldRetryTimer); window.__v25HoldRetryTimer = null; }
      _writeWinHoldSnapshot(data);
      _paintHoldingsFromData(data, false);
    } catch (err) {
      if (reqSeq !== _holdReqSeq || (err && err.name === "AbortError" && !err.isTimeout)) return;
      const _bSteps = [5000, 15000, 45000];
      const _curTry = Number(window.__v25HoldRetryCnt || 0);
      const _canHeal = (typeof document === "undefined" || !document.hidden) && (typeof navigator === "undefined" || navigator.onLine !== false) && _curTry < _bSteps.length;
      let _healNote = "";
      if (_canHeal) {
        const _delayMs = _bSteps[_curTry];
        window.__v25HoldRetryCnt = _curTry + 1;
        if (window.__v25HoldRetryTimer) clearTimeout(window.__v25HoldRetryTimer);
        window.__v25HoldRetryTimer = setTimeout(() => {
          window.__v25HoldRetryTimer = null;
          if ((typeof document === "undefined" || !document.hidden) && (typeof navigator === "undefined" || navigator.onLine !== false) && getActivePage() === "monitor" && !_holdInflight) {
            renderHoldings(false);
          }
        }, _delayMs);
        _healNote = ` · ${Math.round(_delayMs / 1000)}秒后自动重试`;
      }
      const _fallbackSnap = _holdingsData || _readWinHoldSnapshot();
      if (_fallbackSnap && _fallbackSnap.ok !== false) {
        if (!root.querySelector(".v15-status-bar")) {
          try { _paintHoldingsFromData(_fallbackSnap, true); } catch (_) {}
        }
        const sb = root.querySelector(".v23-swr-sync-badge");
        if (sb) sb.remove();
        showMsg("持仓暂未刷新", `${(err && err.message) || "已保留上次持仓快照"}${_healNote}`, "warn");
        return false;
      }
      _holdSig = "";
      root.innerHTML = `<div class="v15-card v15-empty">持仓账本读取受阻：${esc((err && err.message) || err)}${esc(_healNote)} <button type="button" class="v15-btn-sm" id="v15RetryHoldings">立即重试</button></div>`;
      const rt = root.querySelector("#v15RetryHoldings");
      if (rt) rt.onclick = () => { window.__v25HoldRetryCnt = 0; if (window.__v25HoldRetryTimer) { clearTimeout(window.__v25HoldRetryTimer); window.__v25HoldRetryTimer = null; } renderHoldings(true); };
      return false;
    } finally {
      if (reqSeq === _holdReqSeq) { _holdAbortCtrl = null; _holdInflight = false; }
    }
  }

  function refreshAll() {
    _v23ScrData = null;
    renderToday(true);
    renderHoldings(true);

  }

  window.__v25InvalidateTodayAndScreenerCache = function (triggerReload) {
    _todayData = null;
    _todaySig = "";
    _todayFetchedAt = 0;
    _v23ScrData = null;
    ++_todayReqSeq; _todayInflight = false; hzTodayAt = 0;
    stopTodayWarmPoll(true);
    
    try { localStorage.removeItem(_WIN_TODAY_CACHE_KEY); } catch (_) {}
    try { localStorage.removeItem("hz_v23_today_snap"); } catch (_) {}
    try {
      if (typeof localStorage !== "undefined") {
        for (let i = localStorage.length - 1; i >= 0; i--) {
          const k = localStorage.key(i);
          if (k && (k.startsWith("hz_v23_today") || k.startsWith("hz_v15_win_today_cache"))) {
            try { localStorage.removeItem(k); } catch (_) {}
          }
        }
      }
    } catch (_) {}
    if (triggerReload) {
      const pg = getActivePage();
      if (pg === "pool") {
        renderV23Screener(true);
      } else if (pg === "autopilot" || pg === "today") {
        renderToday(true);
      }
    }
  };

  function handlePageActivated(page) {
    const pg = String(page || getActivePage()).replace(/^#/, "");
    if (pg !== "autopilot" && pg !== "pool") {
      // v26.1: Never abort an in-flight /api/cockpit/today computation on tab switch; let it finish & populate cache/DOM cleanly
      if (window.__v25TodayRetryTimer) { clearTimeout(window.__v25TodayRetryTimer); window.__v25TodayRetryTimer = null; }
      stopTodayWarmPoll(true);
    }
    if (pg !== "monitor") {
      if (_holdAbortCtrl) { try { _holdAbortCtrl.abort(); } catch (_) {} _holdAbortCtrl = null; _holdInflight = false; }
      if (window.__v25HoldRetryTimer) { clearTimeout(window.__v25HoldRetryTimer); window.__v25HoldRetryTimer = null; }
    }

    if (pg === "autopilot") renderToday(false);
    else if (pg === "monitor") renderHoldings(false);
    else if (pg === "pool") renderV23Screener(false);
    syncSseConnection();
  }

  function registerRealtimeSchedules() {
    const sched = window.__v970Scheduler;
    if (!sched || typeof sched.register !== "function") return;
    sched.register("v15_t0_realtime_quotes", () => pollRealtimeQuotes(), 3000);
    if (typeof window.__v60BindSchedulerRot === "function" && typeof window.__v60TickRot === "function") {
      window.__v60BindSchedulerRot();
      sched.register("v60_cockpit_rot", () => window.__v60TickRot(), 5000);
    }
    sched.register("v15_t0_intraday", () => {
      if (typeof document !== "undefined" && document.hidden) return;
      if (!isTradingSessionOpen()) return;
      if (typeof window.__v15IsIntradayMode === "function" && window.__v15IsIntradayMode()) {
        if (typeof window.__v15RefreshIntradaySilently === "function") {
          window.__v15RefreshIntradaySilently();
        }
      }
    }, 12000);
    sched.register("v15_t1_bff_refresh", () => {
      if (typeof document !== "undefined" && document.hidden) return;
      checkCnDayAndCheckpoints(false);
      if (!isTradingSessionOpen()) return;
      if (getActivePage() !== "pool" && !_todayWarmPollTimer) hzResume();
    }, 60000);
    if (typeof sched.setLifecycleHooks === "function") {
      sched.setLifecycleHooks("v15_realtime", {
        onHide: () => { stopTodayWarmPoll(false);  closeSseConnection(); },
        onShow: () => {
          checkCnDayAndCheckpoints(true);
          hzResume();
          syncSseConnection();
        },
      });
    }
  }

  try { window.__v15CloseSse = closeSseConnection; window.__v15SyncSse = syncSseConnection; } catch (_) {}

  function boot() {
    ensureV16Styles();
    if (document.body) document.body.classList.add("v15-clean-mode");
    if (!window.__v25GlossaryDelegated) {
      window.__v25GlossaryDelegated = true;
      document.addEventListener("click", (ev) => {
        const t = ev.target;
        if (!t || typeof t.closest !== "function") return;
        const btn = t.closest("#v25ScrGlossaryBtn, [data-v25-glossary]");
        if (btn) {
          ev.preventDefault();
          ev.stopPropagation();
          openV25MetricGlossary(btn.dataset ? btn.dataset.v25Glossary : "");
          return;
        }
        const dmItem = t.closest(".v25-dm-item");
        if (dmItem && t.tagName === "SPAN" && t === dmItem.firstElementChild) {
          const lbl = String(t.textContent || "").trim();
          const map = { "净Alpha": "alpha", "大牛分": "bull", "假突破": "fake", "RS60": "rs60" };
          if (map[lbl]) {
            ev.preventDefault();
            ev.stopPropagation();
            openV25MetricGlossary(map[lbl]);
          }
        }
      });
    }
    const qBuy = document.getElementById("v15QuoteQuickBuyBtn");
    const _syncQuoteBuyGuard = () => {
      if (!qBuy) return;
      const ctx = typeof window.__haoziGetChartCtx === "function" ? window.__haoziGetChartCtx() : {};
      const sid = v23NormSecid(ctx.secid || "");
      const isIdx = /^(1\.000\d{3}|0\.399\d{3}|100\.[A-Za-z0-9._-]+|124\.HSTECH)$/i.test(sid);
      qBuy.disabled = isIdx;
      qBuy.classList.toggle("is-index-readonly", isIdx);
      qBuy.textContent = isIdx ? "指数仅看盘" : "+ 记买入";
      qBuy.title = isIdx ? "指数标的仅支持行情查看与模拟演练，不能记入真实持仓" : "按当前价格记一笔买入并自动开启止损跟踪";
    };
    if (qBuy) {
      qBuy.onclick = () => {
        const ctx = typeof window.__haoziGetChartCtx === "function" ? window.__haoziGetChartCtx() : {};
        const sid = v23NormSecid(ctx.secid || "");
        if (/^(1\.000\d{3}|0\.399\d{3}|100\.[A-Za-z0-9._-]+|124\.HSTECH)$/i.test(sid)) {
          if (typeof toast === "function") toast("指数标的仅支持行情查看与模拟演练，不能记入真实持仓账本");
          return;
        }
        const pxTxt = (document.getElementById("securityPrice")?.textContent || "").replace(/[^\d.]/g, "");
        openQuickTradeModal({ side: "buy", secid: sid, name: ctx.name || "", price: Number(pxTxt) || 0 });
      };
      _syncQuoteBuyGuard();
      const _codeEl = document.getElementById("securityCode");
      if (_codeEl && typeof MutationObserver !== "undefined") {
        new MutationObserver(_syncQuoteBuyGuard).observe(_codeEl, { childList: true, characterData: true, subtree: true });
      }
    }

    const sseBtn = document.getElementById("v15SseToggleBtn");
    if (sseBtn && !sseBtn.dataset.v15SseBound) {
      sseBtn.dataset.v15SseBound = "1";
      syncSseButtonUi();
      sseBtn.addEventListener("click", () => setSseOptIn(!getSseOptIn()));
    }
    if (typeof document !== "undefined") {
      document.addEventListener("click", (e) => {
        const t = e && e.target && typeof e.target.closest === "function"
          ? e.target.closest('[data-hub-page="pool"], [data-page="pool"], #navPoolBtn')
          : null;
        if (t) setTimeout(() => renderV23Screener(false), 30);
      });
    }
    if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
      window.addEventListener("hashchange", () => {
        const h = String((typeof location !== "undefined" && location.hash) || "").replace(/^#/, "");
        if (h === "autopilot" || h === "monitor" || h === "analysis" || h === "pool") handlePageActivated(h);
        if (typeof window.triggerV184Stagger === "function") requestAnimationFrame(() => window.triggerV184Stagger());
      });
      window.addEventListener("haozi:pagechange", (ev) => {
        handlePageActivated(ev && ev.detail && ev.detail.page);
        if (typeof window.triggerV184Stagger === "function") requestAnimationFrame(() => window.triggerV184Stagger());
      });
      window.addEventListener("haozi:symbolchange", () => {
        syncSseConnection();
      });
      window.addEventListener("beforeunload", () => {
        stopTodayWarmPoll(true);
        
      });
      window.addEventListener("haozi:quote-guardian-wake", (ev) => {
        window.__v25TodayRetryCnt = 0;
        window.__v25HoldRetryCnt = 0;
        if (window.__v25TodayRetryTimer) { clearTimeout(window.__v25TodayRetryTimer); window.__v25TodayRetryTimer = null; }
        if (window.__v25HoldRetryTimer) { clearTimeout(window.__v25HoldRetryTimer); window.__v25HoldRetryTimer = null; }
        const reason = String((ev && ev.detail && ev.detail.reason) || "");
        const pg = getActivePage();
        const isOnlineHeal = reason === "network_online";
        if (!isOnlineHeal) { if (!document.hidden) hzResume(); syncSseConnection(); return; }
        if (pg === "autopilot") renderToday(isOnlineHeal);
        else if (pg === "monitor") renderHoldings(isOnlineHeal);
        else if (pg === "pool") renderV23Screener(isOnlineHeal);
        else if (isOnlineHeal) {
          if (_todayData && _todayData.ok === false) renderToday(true);
          if (_holdingsData && _holdingsData.ok === false) renderHoldings(true);
        }
        syncSseConnection();
      });
    }

    const bus = window.HaoziEventBus;
    if (bus && typeof bus.on === "function") {
      bus.on("portfolio:changed", (detail) => {
        _todaySig = "";
        _holdSig = "";
        _v23ScrData = null;
        if (detail && detail._v15Self) return;
        const pg = getActivePage();
        if (pg === "autopilot") renderToday(true);
        else if (pg === "monitor") renderHoldings(true);
        else if (pg === "pool") renderV23Screener(true);
        else { _todayData = null; }
      });
      bus.on("watchlist:changed", (ev) => {
        if (ev && (ev.action === "reorder" || ev.preserveData === true)) return;
        _holdSig = "";
        if (getActivePage() === "monitor") renderHoldings(true);
      });
      bus.on("settings:changed", () => {
        _todaySig = "";
        _holdSig = "";
        _v23ScrData = null;
        const pg = getActivePage();
        if (pg === "autopilot") renderToday(true);
        else if (pg === "monitor") renderHoldings(true);
        else if (pg === "pool") renderV23Screener(true);
        else { _todayData = null; _holdingsData = null; }
      });
    }

    registerRealtimeSchedules();
    v23SyncPoolViewMode(_v23ScrMode);
    if (!document.hidden) hzResume();
    syncSseConnection();
  }

  window.HaoziV15UI = {
    renderToday,
    renderHoldings,
    renderV23Screener,
    openQuickTradeModal,
    closeSseConnection,
    openCapitalPrompt,
    openCashflowModal,
    openGuideDrawer,
    openAlertRulesDrawer,
    buildNavBenchmarkChartHtml,
    buildPortfolioDiagnosticsHtml,
    buildAtrSizingHtml,
    buildConflictBadgeHtml,
    jumpToQuote,
    refreshAll,
    v15FetchJson,
    patchRealtimeQuotes,
    hydratePortfolioCache: () => HaoziQuoteStore.hydratePortfolio(_todayData, _holdingsData),
    isTradingSessionOpen,
    collectActiveQuoteCodes,
    getSseOptIn,
    setSseOptIn,
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();

/* ==========================================================================
   v18.5.0: Modularized UI Engines (migrated from app.js)
   - initV60Cockpit, initV70Autopilot, V91ThemeDock
   ========================================================================== */
(function initV1570MigratedModules() {
  const _b = (typeof window !== "undefined" && window.__hzAppBridge) || {};
  const $ = _b.$ || ((sel, root = document) => root.querySelector(sel));
  const esc = _b.esc || ((value) => String(value ?? "").replace(/[&<>"']/g, (ch) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[ch])));
  const icon = _b.icon || ((name, cls = "") => `<svg class="${cls}"><use href="#i-${name}"/></svg>`);
  const state = _b.state || (typeof window !== "undefined" && window.__HAOZI_APP__) || {};
  const getRadarState = _b.getRadarState || (() => null);
  const api = (...args) => (_b.api ? _b.api(...args) : Promise.reject(new Error("api bridge unavailable")));
  const setPage = (...args) => (_b.setPage ? _b.setPage(...args) : undefined);
  const selectSymbol = (...args) => (_b.selectSymbol ? _b.selectSymbol(...args) : undefined);
  const renderWatchlist = (...args) => (_b.renderWatchlist ? _b.renderWatchlist(...args) : undefined);
  const toast = (...args) => (_b.toast ? _b.toast(...args) : undefined);
  const closeModal = (...args) => (_b.closeModal ? _b.closeModal(...args) : undefined);
  const showCustomModal = (...args) => (_b.showCustomModal ? _b.showCustomModal(...args) : undefined);
  const triggerRadarRefresh = (...args) => (_b.triggerRadarRefresh ? _b.triggerRadarRefresh(...args) : undefined);
  const clearChartColorsCache = () => { if (_b.clearChartColorsCache) _b.clearChartColorsCache(); };
  const rerenderVisibleCharts = (...args) => (_b.rerenderVisibleCharts ? _b.rerenderVisibleCharts(...args) : undefined);
  const debounce = _b.debounce || ((fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; });
  const triggerV91ThemeTransition = (...args) => (_b.triggerV91ThemeTransition ? _b.triggerV91ThemeTransition(...args) : undefined);
  const syncV91ThemeModeButtons = (...args) => (_b.syncV91ThemeModeButtons ? _b.syncV91ThemeModeButtons(...args) : undefined);
  const applyTheme = (...args) => (_b.applyTheme ? _b.applyTheme(...args) : undefined);

  (function initV60Cockpit() {
    const SLOT_DEFS = [
      [{ secid: "1.000001", name: "上证指数" }],
      [
        { secid: "0.399006", name: "创业板指" },
        { secid: "1.000688", name: "科创50" },
      ],
      [
        { secid: "1.000300", name: "沪深300" },
        { secid: "0.399001", name: "深证成指" },
        { secid: "124.HSTECH", name: "恒生科技" },
        { secid: "100.NDX", name: "纳斯达克" },
      ],
    ];
    const slotCur = [0, 0, 0];
    const lastPxMap = {};
    let hoverPaused = false;

    function pulseDigit(el, isUp) {
      if (!el || document.visibilityState !== "visible") return;
      el.classList.remove("v60-tick-up", "v60-tick-down");
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          if (el.isConnected) el.classList.add(isUp ? "v60-tick-up" : "v60-tick-down");
        });
      });
    }

    const IDX_ALIASES = {
      "124.HSTECH": ["116.HSTECH", "HSTECH", "恒生科技指数"],
      "100.NDX": ["105.NDX", "100.IXIC", "NDX", "IXIC", "纳斯达克综合", "纳斯达克指数"],
    };
    function findIdxQuote(secid, fallbackName) {
      const ov = Array.isArray(state.overview) ? state.overview : [];
      const als = IDX_ALIASES[secid] || [];
      const hit = ov.find((x) => x && (
        x.secid === secid || x.name === fallbackName ||
        als.includes(x.secid) || als.includes(x.code) || als.includes(x.name)
      ));
      return hit || null;
    }

    function openSlotKline(sIdx) {
      const def = SLOT_DEFS[sIdx] && SLOT_DEFS[sIdx][slotCur[sIdx]];
      if (!def) return;
      const q = findIdxQuote(def.secid, def.name);
      const sid = (q && q.secid) || def.secid;
      const nm = (q && q.name) || def.name;
      const navBtn = document.getElementById("navAnalysisBtn");
      if (navBtn) navBtn.click();
      if (typeof window.__haoziSelectSymbol === "function") {
        window.__haoziSelectSymbol(sid, nm);
      }
    }

    function renderV60Slot(sIdx, slide) {
      const def = SLOT_DEFS[sIdx][slotCur[sIdx]];
      const q = findIdxQuote(def.secid, def.name);
      const nameEl = document.getElementById(`v60S${sIdx}Name`);
      const pxEl = document.getElementById(`v60S${sIdx}Px`);
      const pctEl = document.getElementById(`v60S${sIdx}Pct`);
      const bodyEl = document.getElementById(`v60S${sIdx}Body`);
      if (!nameEl || !pxEl || !pctEl) return;
      const nextName = (q && q.name) || def.name;
      if (nameEl.textContent !== nextName) nameEl.textContent = nextName;
      if (pxEl.dataset) pxEl.dataset.quoteSecid = def.secid;
      if (pctEl.dataset) pctEl.dataset.quoteSecid = def.secid;
      const px = q && q.price !== null && q.price !== undefined && q.price !== "" && Number.isFinite(Number(q.price)) && Number(q.price) > 0 ? Number(q.price) : null;
      const pct = q && q.change_pct !== null && q.change_pct !== undefined && q.change_pct !== "" && Number.isFinite(Number(q.change_pct)) ? Number(q.change_pct) : null;
      const prevPx = lastPxMap[def.secid];
      const nextPxTxt = px !== null ? (() => { const av = Math.abs(px); const d = av > 0 && av < 0.0001 ? 8 : (av > 0 && av < 0.01 ? Math.min(8, Math.max(6, Math.ceil(-Math.log10(av)) + 3)) : (av > 0 && av < 1 ? 4 : 2)); return px.toFixed(d); })() : "--";
      const nextPctTxt = pct !== null ? `${pct > 0 ? "+" : ""}${pct.toFixed(2)}%` : "--";
      const nextColor = (pct === null || pct === 0) ? "var(--muted)" : (pct > 0 ? "var(--up)" : "var(--down)");
      if (pxEl.textContent !== nextPxTxt) pxEl.textContent = nextPxTxt;
      if (pctEl.textContent !== nextPctTxt) pctEl.textContent = nextPctTxt;
      if (pctEl.style.color !== nextColor) pctEl.style.color = nextColor;
      if (slide && bodyEl) {
        bodyEl.classList.remove("v60-slot-slide");
        
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            
            if (bodyEl.isConnected) bodyEl.classList.add("v60-slot-slide");
          });
        });
      } else if (px !== null && prevPx !== undefined && px !== prevPx) {
        pulseDigit(pxEl, px > prevPx);
        pulseDigit(pctEl, px > prevPx);
      }
      if (px !== null) lastPxMap[def.secid] = px;
    }

    function syncV60Weather() {
      const pill = document.getElementById("v60WeatherPill");
      const titleEl = document.getElementById("v60WeatherTitle");
      const kickerEl = pill ? pill.querySelector(".v60-weather-kicker") : null;
      if (!pill || pill.hidden || !titleEl) return;
      const _rs = getRadarState(); const rd = (_rs && _rs.data) ? _rs.data : null;
      const m = rd && (rd.market_m || rd.market_filter || rd.m_factor) ? (rd.market_m || rd.market_filter || rd.m_factor) : null;
      const meta = (rd && rd.meta) || {};
      const code = String((m && (m.regime_code || m.status || m.state)) || "").toUpperCase();
      const sEl = document.getElementById("v60ChipScore");
      const bEl = document.getElementById("v60ChipBreadth");
      const slEl = document.getElementById("v60ChipSlots");

      const mktIconEl = document.getElementById("v63MktIcon");
      const syncStockWeatherChip = () => {
        const stChip = document.getElementById("v63StockWeatherChip");
        if (!stChip) return;
        const curA = state.analysis;
        const curW = curA && curA.latest && curA.latest.weather;
        const curNm = (curA && curA.meta && curA.meta.name) || (state.selected && state.selected.name) || "";
        if (curW && curW.icon) {
          const sl = curW.short_label || curW.label || "多云";
          const sc = (curW.score !== null && curW.score !== undefined && curW.score !== "" && Number.isFinite(Number(curW.score))) ? Number(curW.score) : 50;
          stChip.hidden = false;
          stChip.dataset.wlevel = curW.level || "cloudy";
          stChip.textContent = `${curW.icon} ${curNm ? curNm + " " : ""}${sl} ${sc}分`;
          stChip.title = `${curW.label || sl}（${sc}/100）：${curW.summary || ""}`;
        } else {
          stChip.hidden = true;
        }
      };
      const _scanSt = String((rd && rd.scan_status && rd.scan_status.status) || "").toLowerCase();
      if (!m || (!code && !meta.as_of_date) || code === "IDLE") {
        pill.dataset.regime = "caution";
        if (mktIconEl) mktIconEl.textContent = "⛅";
        titleEl.textContent = (_scanSt === "error" && !meta.as_of_date)
          ? "上次天气扫描异常（点击重试）"
          : "点击进入今日页查看大盘与操作建议";
        if (kickerEl) kickerEl.textContent = "股票天气 · 大盘与个股晴雨表 · 点击查看完整报告";
        if (sEl) sEl.textContent = "趋势 --";
        if (bEl) bEl.textContent = "全市场强势占比 --";
        if (slEl) slEl.textContent = "建议仓位 --";
        syncStockWeatherChip();
        return;
      }

      const consec = Number(m.consec_m_zero ?? m.consec_weak_days ?? m.consec_days ?? m.weak_days ?? 0) || 0;
      const s6 = m.index_score_6 ?? m.s6 ?? m.score;
      const brRaw = m.breadth_ma50_pct ?? (m.breadth_ma50 != null ? Number(m.breadth_ma50) * 100 : m.breadth_pct);
      const buySlots = m.allowed_buy_slots ?? m.buy_slots ?? m.slots;
      const maxSlots = m.max_slots ?? (getRadarState() && getRadarState().config ? getRadarState().config.top_k : 8) ?? 8;

      let regime = "caution";
      let mktIcon = "⛅";
      let headline = m.headline || m.label || m.summary || "市场状态已更新";
      if (code === "ATTACK") {
        regime = "bull";
        mktIcon = "☀️";
        headline = "大盘晴朗 · 市场偏强（可按计划建仓）";
      } else if (code === "HALF") {
        regime = "caution";
        mktIcon = "🌤️";
        headline = "大盘多云转晴 · 震荡半仓（精选龙头）";
      } else if (code === "WARN_DAY1") {
        regime = "caution";
        mktIcon = "🌧️";
        headline = "大盘小雨 · 防误判确认（暂不新买）";
      } else if (code === "MELTDOWN") {
        regime = "fuse";
        mktIcon = "⛈️";
        headline = `大盘雷暴 · 弱市紧急避险（第 ${Math.max(1, consec)} 天，建议空仓）`;
      } else if (code === "DATA_INSUFFICIENT" || code === "DATA_EMPTY") {
        regime = "caution";
        mktIcon = "⛅";
        headline = "大盘多云 · 行情数据不足（暂缓出手）";
      } else if (buySlots != null && buySlots !== "" && Number.isFinite(Number(buySlots)) && Number(buySlots) === 0) {
        regime = "fuse";
        mktIcon = "⛈️";
      } else if (buySlots != null && buySlots !== "" && Number.isFinite(Number(buySlots)) && Number(buySlots) >= 4) {
        regime = "bull";
        mktIcon = "☀️";
      }
      if (_scanSt === "error" && !meta.as_of_date) {
        regime = "caution";
        mktIcon = "⛅";
        headline = "上次天气扫描异常（点击重试）";
      }

      pill.dataset.regime = regime;
      titleEl.textContent = headline;
      if (mktIconEl) mktIconEl.textContent = mktIcon;
      syncStockWeatherChip();
      if (kickerEl) {
        const dStr = String(meta.as_of_date || meta.scan_date || meta.trade_date || m.date || "").slice(0, 10);
        const modeTag = (meta.is_market_closed === false || meta.is_preview || meta.is_intraday) ? "盘中预估" : "收盘确认";
        const kTxt = dStr
          ? `大盘操作建议 · ${modeTag} ${dStr} · 点击查看详情`
          : "大盘股票天气 · 点击查看今日建议";
        kickerEl.textContent = kTxt;
        pill.title = `${headline}（${kTxt}）`;
      }
      const _s6n = s6 != null && Number.isFinite(Number(s6)) ? Number(s6) : null;
      const _brn = brRaw != null && Number.isFinite(Number(brRaw)) ? Number(brRaw) : null;
      const _sln = buySlots != null && Number.isFinite(Number(buySlots)) ? Number(buySlots) : null;
      const _s6t = _s6n == null ? "--" : (_s6n >= 5 ? "强势" : _s6n >= 3 ? "偏强" : _s6n >= 1 ? "偏弱" : "极弱");
      const _brt = _brn == null ? "--" : (_brn >= 60 ? "普涨" : _brn >= 45 ? "温和" : _brn >= 32 ? "偏冷" : "冰点");
      if (sEl) sEl.textContent = _s6n != null ? `趋势${_s6t} ${_s6n}/6` : "趋势 --";
      if (bEl) bEl.textContent = _brn != null ? `全市场强势占比${_brt} ${_brn.toFixed(0)}%` : "全市场强势占比 --";
      if (slEl) slEl.textContent = _sln != null ? (_sln <= 0 ? `建议空仓 0/${maxSlots}` : `可买 ${_sln}/${maxSlots} 仓`) : `建议仓位 --`;
    }
    window.__v60SyncWeather = syncV60Weather;
    window.__v60SyncWeatherFallback = (mw) => {
      if (!mw || typeof mw !== "object") return;
      const _rs = getRadarState(); const rd = (_rs && _rs.data) ? _rs.data : null;
      const m = rd && (rd.market_m || rd.market_filter || rd.m_factor);
      const code = String((m && (m.regime_code || m.status || m.state)) || "").toUpperCase();
      if (m && code && code !== "IDLE") return;
      const pill = document.getElementById("v60WeatherPill");
      const titleEl = document.getElementById("v60WeatherTitle");
      const iconEl = document.getElementById("v63MktIcon");
      if (!pill || !titleEl) return;
      const tone = String(mw.tone || "").toLowerCase();
      const regime = tone === "ok" ? "bull" : (tone === "danger" ? "fuse" : "caution");
      pill.dataset.regime = regime;
      if (iconEl) iconEl.textContent = regime === "bull" ? "☀️" : (regime === "fuse" ? "⛈️" : "⛅");
      if (mw.label && titleEl.textContent !== mw.label) titleEl.textContent = mw.label;
      pill.title = `${mw.label || "大盘观察中"} · 点击查看今日大盘或策略说明`;
    };
    window.__v60PatchSlotsRealtime = () => {
      renderV60Slot(0, false);
      renderV60Slot(1, false);
      renderV60Slot(2, false);
    };
    window.__v60SyncCockpit = () => {
      renderV60Slot(0, false);
      renderV60Slot(1, false);
      renderV60Slot(2, false);
      syncV60Weather();
    };

    document.getElementById("v60WeatherPill")?.addEventListener("click", () => {
      const apPage = document.getElementById("page-autopilot");
      const onToday = Boolean(apPage && !apPage.hidden);
      if (onToday && window.HaoziV15UI && typeof window.HaoziV15UI.openGuideDrawer === "function") {
        window.HaoziV15UI.openGuideDrawer();
        return;
      }
      const btn = document.getElementById("navAutopilotBtn");
      if (btn) btn.click();
    });

    const strip = document.getElementById("v60IdxStrip");
    if (strip) {
      strip.addEventListener("mouseenter", () => { hoverPaused = true; });
      strip.addEventListener("mouseleave", () => { hoverPaused = false; });
      strip.querySelectorAll("[data-v60-slot]").forEach((el) => {
        const sIdx = Number(el.dataset.v60Slot);
        const nameEl = document.getElementById(`v60S${sIdx}Name`);
        if (nameEl) {
          nameEl.addEventListener("click", (ev) => {
            ev.stopPropagation();
            openSlotKline(sIdx);
          });
        }
        let _slotClkTimer = null;
        el.addEventListener("dblclick", (ev) => {
          ev.stopPropagation();
          if (_slotClkTimer) { clearTimeout(_slotClkTimer); _slotClkTimer = null; }
          openSlotKline(sIdx);
        });
        el.addEventListener("click", () => {
          if (sIdx > 0) {
            if (_slotClkTimer) clearTimeout(_slotClkTimer);
            _slotClkTimer = setTimeout(() => {
              _slotClkTimer = null;
              slotCur[sIdx] = (slotCur[sIdx] + 1) % SLOT_DEFS[sIdx].length;
              renderV60Slot(sIdx, true);
            }, 220);
          } else {
            renderV60Slot(0, false);
          }
        });
      });
    }

    // Visibility-aware GPU & Timer Hibernation (zero background idle spinning)
    let rotStep = 0;
    let rotTimer = null;
    let rotManagedByScheduler = false;
    function tickCockpitRot() {
      if (document.hidden || document.visibilityState !== "visible" || hoverPaused || !Object.keys(lastPxMap).length) return;
      rotStep++;
      const sIdx = rotStep % 2 === 1 ? 1 : 2;
      slotCur[sIdx] = (slotCur[sIdx] + 1) % SLOT_DEFS[sIdx].length;
      renderV60Slot(sIdx, true);
    }
    function stopCockpitRot() {
      if (rotTimer) {
        clearInterval(rotTimer);
        if (Array.isArray(state._intervals)) {
          const idx = state._intervals.indexOf(rotTimer);
          if (idx >= 0) state._intervals.splice(idx, 1);
        }
        rotTimer = null;
      }
    }
    function startCockpitRot() {
      stopCockpitRot();
      if (rotManagedByScheduler || document.hidden || document.visibilityState !== "visible") return;
      rotTimer = setInterval(tickCockpitRot, 5000);
      state._intervals = state._intervals || [];
      state._intervals.push(rotTimer);
    }
    let blurPauseTimer = null;
    function onWinBlurPause() {
      if (blurPauseTimer) clearTimeout(blurPauseTimer);
      blurPauseTimer = setTimeout(() => {
        blurPauseTimer = null;
        if (typeof document.hasFocus === "function" ? !document.hasFocus() : true) {
          document.body.classList.add("v60-page-blurred");
        }
      }, 5000);
    }
    function onWinFocusResume() {
      if (blurPauseTimer) { clearTimeout(blurPauseTimer); blurPauseTimer = null; }
      document.body.classList.remove("v60-page-blurred");
    }
    function syncVis() {
      const hidden = Boolean(document.hidden || document.visibilityState !== "visible");
      document.body.classList.toggle("v60-page-hidden", hidden);
      if (!hidden && (typeof document.hasFocus !== "function" || document.hasFocus())) {
        onWinFocusResume();
      }
      if (hidden) stopCockpitRot();
      else if (!rotManagedByScheduler) startCockpitRot();
    }
    document.addEventListener("visibilitychange", syncVis);
    window.addEventListener("blur", onWinBlurPause);
    window.addEventListener("focus", onWinFocusResume);
    window.__v60TickRot = tickCockpitRot;
    window.__v60BindSchedulerRot = () => {
      rotManagedByScheduler = true;
      stopCockpitRot();
    };
    window.__v73RestartCockpitRot = startCockpitRot;
    syncVis();
    setTimeout(() => {
      renderV60Slot(0, false);
      renderV60Slot(1, false);
      renderV60Slot(2, false);
      syncV60Weather();
    }, 1200);
  })();


  /* ---------- v9.0.0 Smart AutoPilot (V9 Minimalist 3-Section Cockpit) ---------- */
  (function initV70Autopilot() {
    let apPlan = null;
    let apBusy = false;
    let apLoading = false;
    let apReqSeq = 0;
    let apShowWhy = false;
    let apInlineSyncKey = ""; // "sell:<sid>" or "buy:<sid>"

    function fmtMoney(v) {
      const n = Number(v || 0);
      return Number.isFinite(n) ? Math.round(n).toLocaleString() : "0";
    }
    function fmtApPx(v) {
      const n = Number(v || 0);
      if (!Number.isFinite(n)) return "0.00";
      const av = Math.abs(n);
      const d = av > 0 && av < 0.0001 ? 8 : (av > 0 && av < 0.01 ? Math.min(8, Math.max(6, Math.ceil(-Math.log10(av)) + 3)) : (av > 0 && av < 1 ? 4 : 2));
      return n.toFixed(d);
    }

    function buildCopyText(plan) {
      if (!plan) return "";
      const mv = plan.market_verdict || {};
      const sm = plan.summary || {};
      const sells = plan.sell_orders || [];
      const buys = plan.buy_orders || [];
      const adds = plan.add_orders || [];
      const holds = plan.hold_plans || [];
      const addSummarySeg = adds.length ? ` · 加 ${adds.length} 只` : "";
      const lines = [
        `【浩子搞钱助手 · 智能领航指令单】${plan.as_of_date || ""}`,
        `大盘判断：${mv.headline || "待评估"}`,
        `概况：卖 ${sm.sell_count || 0} 只 · 买 ${sm.buy_count || 0} 只${addSummarySeg} · 持 ${sm.hold_count || 0} 只 · 可用现金 ¥${fmtMoney(sm.projected_cash)}`,
      ];
      if (sells.length) {
        lines.push("", "【先卖】");
        sells.forEach((o, i) => lines.push(`${i + 1}. ${o.name}(${o.code}) ${o.action_label} ${o.sell_shares}股(${o.sell_lots}手) 参考¥${fmtApPx(o.current_price)}`));
      }
      if (buys.length) {
        lines.push("", "【再买】");
        buys.forEach((o, i) => lines.push(`${i + 1}. ${o.name}(${o.code}) 买${o.buy_shares}股(${o.buy_lots}手/${o.weight_pct}%仓) 参考¥${fmtApPx(o.ref_price)} 超过¥${fmtApPx(o.max_chase_price)}不追 跌破¥${fmtApPx(o.init_stop_price)}止损`));
      }
      if (adds.length) {
        lines.push("", "【确认加仓】");
        adds.forEach((a, i) => {
          const lots = a.buy_lots || Math.floor(Number(a.buy_shares || 0) / 100);
          lines.push(`${i + 1}. ${a.name}(${a.code}) 加买${a.buy_shares}股(${lots}手) 参考¥${fmtApPx(a.ref_price)} 超过¥${fmtApPx(a.max_chase_price)}不追`);
        });
      }
      if (holds.length) {
        lines.push("", "【现有持仓】");
        holds.forEach((h, i) => lines.push(`${i + 1}. ${h.name}(${h.code}) ${h.shares}股 现价¥${fmtApPx(h.current_price)} 跌破¥${fmtApPx(h.stop_price)}卖出`));
      }
      return lines.join("\n");
    }

    async function copyPlanText(text) {
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          await navigator.clipboard.writeText(text);
          toast("已复制清单", "可直接对照券商 App 执行", "success");
          return;
        }
      } catch (_) {}
      try {
        const ta = document.createElement("textarea");
        ta.value = text;
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        document.body.removeChild(ta);
        toast("已复制清单", "可直接对照券商 App 执行", "success");
      } catch (_) {
        toast("复制失败", "当前环境暂不支持自动剪贴板写入", "warn");
      }
    }

    function jumpToStockChart(secid, code, name) {
      if (!secid) return;
      try {
        if (typeof setPage === "function") setPage("analysis");
        if (typeof selectSymbol === "function") {
          selectSymbol({ secid, code: code || (secid.includes(".") ? secid.slice(secid.indexOf(".") + 1) : secid), name: name || code || secid });
        }
      } catch (_) {}
    }

    function syncBadge(res) {
      const bdg = document.getElementById("autopilotBadge");
      const _safeCnt = (v) => {
        if (v === undefined || v === null || typeof v === "boolean") return null;
        if (typeof v === "string" && !v.trim()) return null;
        const n = Number(v);
        return Number.isFinite(n) ? Math.max(0, Math.floor(n)) : null;
      };
      const parsedAdd = _safeCnt(res?.summary?.add_count);
      const addCnt = parsedAdd !== null ? parsedAdd : (Array.isArray(res?.add_orders) ? res.add_orders.length : 0);
      const sellCnt = _safeCnt(res?.summary?.sell_count) || 0;
      const buyCnt = _safeCnt(res?.summary?.buy_count) || 0;
      const cnt = sellCnt + buyCnt + addCnt;
      if (bdg) { bdg.textContent = String(cnt); bdg.hidden = cnt <= 0; }
    }

    async function loadAutopilot(forceRefresh) {
      const host = document.getElementById("autopilotView");
      if (!host || apBusy) return;
      if (apLoading && !forceRefresh) return;
      const seq = ++apReqSeq;
      apLoading = true;
      const rbtn = document.getElementById("apRefreshBtn");
      if (rbtn) { rbtn.disabled = true; rbtn.textContent = "刷新中…"; }
      if (!apPlan) {
        host.innerHTML = `<div class="card ap9-hero"><div class="ap9-eyebrow">智能领航 · 每日 30 秒决策清单</div><h2 class="ap9-headline">正在生成今日操作建议…</h2><div class="ap-skel-grid"><div class="ap-skel"></div><div class="ap-skel"></div></div></div>`;
      }
      try {
        const res = await api(`/api/autopilot/plan${forceRefresh ? "?refresh=1" : ""}`, { timeout: 25000 });
        if (seq !== apReqSeq) return;
        if (res && res.ok) {
          apPlan = res;
          try {
            const _um = res.u1_macro || res.macro || (res.market_verdict && res.market_verdict.u1_macro) || null;
            const _br = _um ? (_um.breadth40_pct ?? _um.breadth50_pct ?? _um.breadth40 ?? _um.breadth20) : null;
            if (_br != null && Number.isFinite(Number(_br))) window.__hzLiveBreadthRatio = Number(_br) > 1 ? Number(_br) / 100 : Number(_br);
          } catch (_) {}
          apInlineSyncKey = "";
          renderAutopilot();
          syncBadge(res);
        } else {
          throw new Error(res?.error || "领航数据获取异常");
        }
      } catch (err) {
        if (seq !== apReqSeq) return;
        if (!apPlan) {
          host.innerHTML = `<div class="card ap9-hero"><div class="ap9-hero-top"><div><div class="ap9-eyebrow">智能领航</div><h2 class="ap9-headline">决策暂未生成</h2><p class="ap9-sub">${esc(err?.message || "网络或数据源波动，请稍后重试")}</p></div><button type="button" class="primary-btn" id="apRetryBtn">重新生成</button></div></div>`;
          document.getElementById("apRetryBtn")?.addEventListener("click", () => loadAutopilot(true));
        } else {
          toast("刷新失败", err?.message || "请稍后重试", "error");
          if (rbtn) { rbtn.disabled = false; rbtn.textContent = "刷新"; }
        }
      } finally {
        if (seq === apReqSeq) apLoading = false;
      }
    }

    async function postAp(payload, okMsg) {
      if (apBusy) { toast("提示", "正在同步上一笔操作，请稍候", "info"); return false; }
      const seq = ++apReqSeq;
      apBusy = true;
      apLoading = false;
      try {
        const res = await api("/api/autopilot/config", { method: "POST", body: payload, timeout: 25000 });
        if (seq !== apReqSeq) return false;
        if (res && res.ok) {
          apPlan = res;
          apInlineSyncKey = "";
          renderAutopilot();
          syncBadge(res);
          try {
            const evName = (payload && payload.action === "update_settings") ? "settings:changed" : "portfolio:changed";
            window.HaoziEventBus && typeof window.HaoziEventBus.emit === "function" && window.HaoziEventBus.emit(evName, { source: "autopilot", action: payload && payload.action });
          } catch (_) {}
          if (okMsg) toast("智能领航", okMsg, "success");
          return true;
        } else if (res && res.error) {
          toast("提示", String(res.error), "warn");
          return false;
        }
        return false;
      } catch (err) {
        toast("操作失败", err?.message || "请稍后重试", "error");
        return false;
      } finally {
        apBusy = false;
      }
    }

    function openAccountModal(focusAddHold) {
      if (!apPlan) return;
      const cfg = apPlan.config || {};
      const holds = apPlan.hold_plans || [];
      window.__v1060AutopilotHolds = holds;
      try { if (typeof renderWatchlist === "function") renderWatchlist(); } catch (_) {}
      const _rawMaxSlots = Number(cfg.max_slots);
      const maxSlots = [3, 4, 5].includes(_rawMaxSlots) ? _rawMaxSlots : 5;
      const cush = Number(cfg.cushion_pct || 8);
      let confirmClear = false;
      const holdListHtml = holds.length ? holds.map((h) => `
        <div class="ap9-modal-hrow">
          <span><b>${esc(h.name)}</b> <span class="mono dim">${esc(h.code)} · ${h.shares}股 · 成本¥${fmtApPx(h.entry_price)}</span></span>
          <button type="button" class="secondary-btn sm ap9-modal-rm" data-sid="${esc(h.secid)}">移除</button>
        </div>
      `).join("") : `<div class="dim" style="padding:6px 0">当前暂无持仓记录</div>`;

      const html = `
        <div class="ap9-modal-body">
          <div class="ap9-modal-sec">
            <div class="ap9-modal-hd">账户与策略偏好</div>
            <div class="ap9-form-grid">
              <label class="ap-lbl">总资金（元）<input type="number" id="apMCap" class="ap-in" value="${Math.round(cfg.total_capital || 200000)}" min="10000" step="10000"></label>
              <label class="ap-lbl">可用现金（元）<input type="number" id="apMCash" class="ap-in" value="${Math.round(cfg.cash || 0)}" min="0" step="1000"></label>
              <label class="ap-lbl">持股上限
                <select id="apMSlots" class="ap-in" disabled>
                  <option value="4" selected>统一最多持 4 只（趋势领涨精选）</option>
                </select>
              </label>
              <label class="ap-lbl">利润安全垫（%）
                <select id="apMCush" class="ap-in">
                  <option value="6" ${cush === 6 ? "selected" : ""}>6% 较早开启</option>
                  <option value="8" ${cush === 8 ? "selected" : ""}>8% 推荐默认</option>
                  <option value="10" ${cush === 10 ? "selected" : ""}>10% 较宽保护</option>
                </select>
              </label>
            </div>
            <button type="button" class="primary-btn" id="apMSaveBtn" style="margin-top:10px">保存账户设置</button>
          </div>
          <div class="ap9-modal-sec">
            <div class="ap9-modal-hd">手动录入已有持仓</div>
            <div class="ap9-form-grid">
              <input type="text" id="apMCode" class="ap-in" placeholder="股票代码如 300502">
              <input type="text" id="apMName" class="ap-in" placeholder="简称（可不填，自动获取）">
              <input type="number" id="apMSh" class="ap-in" placeholder="股数（100倍数）" step="100" min="100">
              <input type="number" id="apMPx" class="ap-in" placeholder="成本价（元）" step="0.01" min="0.01">
              <input type="date" id="apMDate" class="ap-in" title="建仓日期（选填：老仓位留空，今日新买选今天自动启用T+1锁仓）" style="grid-column:1/-1">
            </div>
            <button type="button" class="secondary-btn" id="apMAddBtn" style="margin-top:10px">+ 录入持仓</button>
          </div>
          <div class="ap9-modal-sec">
            <div class="ap9-modal-hd" style="display:flex;justify-content:space-between;align-items:center">
              <span>已记录持仓（${holds.length} 只）</span>
              ${holds.length ? `<button type="button" class="secondary-btn sm" id="apMClearBtn">清空全部持仓</button>` : ""}
            </div>
            <div class="ap9-modal-hlist">${holdListHtml}</div>
          </div>
        </div>
      `;
      const initCashStr = String(Math.round(cfg.cash || 0));
      if (typeof showCustomModal === "function") {
        showCustomModal(`<div class="modal-card" style="max-width:560px;"><div class="modal-head"><h3>智能领航 · 账户与持仓管理</h3><button type="button" data-close-modal class="icon-btn" aria-label="关闭">✕</button></div>${html}</div>`);
      } else {
        const root = $("#modalRoot");
        if (!root) return;
        root.hidden = false;
        root.innerHTML = `<div class="modal" role="dialog" aria-modal="true" aria-labelledby="hzConfirmModalTitle"><h3 id="hzConfirmModalTitle">智能领航 · 账户与持仓管理</h3>${html}<div class="modal-actions"><button type="button" class="secondary-btn" id="apMCloseBtn">关闭</button></div></div>`;
        document.getElementById("apMCloseBtn")?.addEventListener("click", () => { root.hidden = true; });
      }
      if (focusAddHold) setTimeout(() => document.getElementById("apMCode")?.focus(), 40);
      document.getElementById("apMSaveBtn")?.addEventListener("click", async () => {
        const cap = Number(document.getElementById("apMCap")?.value || 0);
        const rawCash = String(document.getElementById("apMCash")?.value ?? "").trim();
        const slots = Number(document.getElementById("apMSlots")?.value || 5);
        const cVal = Number(document.getElementById("apMCush")?.value || 8);
        if (!Number.isFinite(cap) || cap < 0 || cap > 1e12) return toast("提示", "总资金须为有效非负数", "warn");
        const payload = { action: "update_settings", total_capital: cap, max_slots: slots, cushion_pct: cVal };
        if (rawCash !== "") {
          const cashNum = Number(rawCash);
          if (!Number.isFinite(cashNum) || cashNum < 0 || cashNum > 1e12) return toast("提示", "可用现金须为有效非负数", "warn");
          if (cashNum > cap) return toast("提示", "可用现金不能大于总资金", "warn");
          if (rawCash !== initCashStr) payload.cash = cashNum;
        }
        const ok = await postAp(payload, "账户设置已更新");
        if (ok && typeof closeModal === "function") closeModal();
      });
      document.getElementById("apMAddBtn")?.addEventListener("click", async () => {
        const code = (document.getElementById("apMCode")?.value || "").trim();
        const name = (document.getElementById("apMName")?.value || "").trim();
        const sh = Number(document.getElementById("apMSh")?.value || 0);
        const px = Number(document.getElementById("apMPx")?.value || 0);
        if (!code || !Number.isFinite(sh) || !Number.isInteger(sh) || sh <= 0 || sh > 1e8 || !Number.isFinite(px) || px <= 0 || px > 1e6) {
          return toast("提示", "请填写有效股票代码、整数股数（1 ~ 1亿）与成本价（0.01 ~ 100万）", "warn");
        }
        const ed = (document.getElementById("apMDate")?.value || "").trim().slice(0, 10);
        const addPayload = { action: "add_holding", code, name, shares: sh, entry_price: px };
        if (ed) addPayload.entry_date = ed;
        const ok = await postAp(addPayload, `已录入持仓 ${name || code}`);
        if (ok && typeof closeModal === "function") closeModal();
      });
      document.querySelectorAll(".ap9-modal-rm").forEach((b) => {
        b.addEventListener("click", async () => {
          if (b.dataset.rmConfirm !== "1") {
            b.dataset.rmConfirm = "1";
            b.textContent = "确认移除?";
            b.classList.add("is-danger-confirm");
            return;
          }
          const ok = await postAp({ action: "remove_holding", secid: b.dataset.sid }, "已移除该持仓");
          if (ok && typeof closeModal === "function") closeModal();
        });
      });
      document.getElementById("apMClearBtn")?.addEventListener("click", async (e) => {
        const btn = e.currentTarget;
        if (!confirmClear) {
          confirmClear = true;
          btn.textContent = "再次点击确认清空";
          btn.classList.add("is-danger-confirm");
          return;
        }
        const ok = await postAp({ action: "clear_holdings" }, "已清空全部持仓并恢复现金");
        if (ok && typeof closeModal === "function") closeModal();
      });
    }

    window.__v70RenderAutopilot = function () { if (typeof renderAutopilot === "function") renderAutopilot(); };
    function renderAutopilot() {
      const host = document.getElementById("autopilotView");
      if (!host || !apPlan) return;
      const mv = apPlan.market_verdict || {};
      const sm = apPlan.summary || {};
      const cfg = apPlan.config || {};
      if (Number.isFinite(Number(cfg.total_capital)) && Number(cfg.total_capital) >= 10000) {
        window.__v14AutopilotCapital = Number(cfg.total_capital);
        try {
          if (!localStorage.getItem("hz_v14_rot_capital")) {
            const _rotCapEl = document.getElementById("v14RotCapital");
            if (_rotCapEl) _rotCapEl.value = String(Math.round(Number(cfg.total_capital)));
          }
        } catch (_) {}
      }
      const sells = apPlan.sell_orders || [];
      const buys = apPlan.buy_orders || [];
      const adds = apPlan.add_orders || [];
      const holds = apPlan.hold_plans || [];
      const sl7 = apPlan.seven_layer || null;
      const execMode = (sl7 && sl7.exec_mode) || cfg.exec_mode || "d14a_real_champ";
      const maxSlots = Number(cfg.max_slots) <= 3 ? 3 : (Number(cfg.max_slots) === 4 ? 4 : 5);
      const targetSlots = Math.max(0, Math.min(maxSlots, Number(mv.target_slots ?? maxSlots)));
      const cushionPct = Number(cfg.cushion_pct || 8.0);
      const todoCount = sells.length + buys.length + adds.length;
      const _pillsExpanded = Boolean(window.__v14PillsExpanded);
      const _dailyUsed = sl7?.l7_compliance?.daily_orders_used ?? 0;
      const _dailyCap = sl7?.l7_compliance?.daily_orders_cap ?? 4;
      const _riskSummaryTxt = sl7
        ? (sl7.l1_perception?.is_stale
            ? `行情数据偏旧请刷新 · 今日下单限额 ${_dailyUsed}/${_dailyCap} 笔`
            : (sl7.l4_risk?.equity_brake_active
                ? `回撤保护已触发（暂停加仓）· 今日下单限额 ${_dailyUsed}/${_dailyCap} 笔`
                : `风控保护运行中 · 今日下单限额 ${_dailyUsed}/${_dailyCap} 笔`))
        : "";
      const _layerPillsHtml = !sl7 ? "" : (!_pillsExpanded
        ? `<span class="v80-pill ${sl7?.l1_perception?.is_stale || sl7?.l4_risk?.equity_brake_active ? "warn" : "ok"}">${esc(_riskSummaryTxt)}</span>
            <button type="button" class="v80-mode-btn" id="v14TogglePillsBtn" aria-expanded="false">展开7层详情 ▾</button>`
        : `<span class="v80-pill ${sl7?.l1_perception?.ok && !sl7?.l1_perception?.is_stale ? "ok" : "warn"}" title="${esc(sl7?.l1_perception?.stale_reason || "")}">行情数据：${esc(sl7?.l1_perception?.is_stale ? "偏旧请刷新" : (sl7?.l1_perception?.status || "正常"))}</span>
            <span class="v80-pill ok">选股标准：顺势主升过滤</span>
            <span class="v80-pill ok">成交估算：含交易费用</span>
            <span class="v80-pill ${sl7?.l4_risk?.equity_brake_active ? "warn" : "ok"}">${sl7?.l4_risk?.equity_brake_active ? "回撤保护：已触发" : "分散风控：同板块最多2只"}</span>
            <span class="v80-pill ${sl7?.l5_evolution?.throttled ? "warn" : "ok"}">策略状态：${esc(sl7?.l5_evolution?.health_status || "健康")}</span>
            <span class="v80-pill ok">防重复下单：已开启</span>
            <span class="v80-pill ${sl7?.l7_compliance?.status === "PASS" ? "ok" : "warn"}">今日限额：${_dailyUsed}/${_dailyCap} 笔</span>
            <button type="button" class="v80-mode-btn" id="v14TogglePillsBtn" aria-expanded="true">收起详情 ▴</button>`);
      const v80StripHtml = sl7 ? `
        <div class="card v80-cockpit-bar">
          <div class="v80-layer-strip"><svg class="v91-orb-badge" viewBox="0 0 48 48" aria-hidden="true"><circle cx="24" cy="24" r="20" fill="none" stroke="var(--line-strong)" stroke-width="1"/><g class="v91-orb-cw"><circle cx="24" cy="24" r="16" fill="none" stroke="var(--teal)" stroke-width="2" stroke-dasharray="28 74" stroke-linecap="round"/></g><g class="v91-orb-ccw"><circle cx="24" cy="24" r="10" fill="none" stroke="var(--teal-2)" stroke-width="1.4" stroke-dasharray="16 48" stroke-linecap="round"/></g><circle class="v91-orb-pulse" cx="24" cy="24" r="4" fill="var(--teal)"/></svg>
            ${_layerPillsHtml}
          </div>
          <div class="v80-mode-bar">
            <span class="v80-mode-label">操作风格</span>
            <span class="v80-mode-label">持仓架构</span>
            <span class="v80-mode-btn active" style="cursor:default;">趋势领涨精选（最多 4 只 · 板块动态配额 · 连亏与净值风控）</span>
          </div>
        </div>` : "";

      // Compact inline slot pips
      const pips = [];
      holds.forEach((h) => pips.push(h.cushion_active ? "is-cushion" : "is-hold"));
      buys.forEach(() => pips.push("is-buy"));
      while (pips.length < maxSlots) {
        pips.push((!mv.should_trade || pips.length >= targetSlots) ? "is-locked" : "is-free");
      }
      const pipsHtml = pips.slice(0, Math.max(maxSlots, holds.length)).map((c) => `<i class="ap9-pip ${c}"></i>`).join("");

      const whyText = [
        mv.index_score_6 != null ? `大盘趋势 ${mv.index_score_6}/6` : null,
        mv.breadth_ma50_pct != null ? `全市场强势占比 ${Number(mv.breadth_ma50_pct).toFixed(0)}%` : null,
        `建议最多持 ${targetSlots}/${maxSlots} 只`,
        `利润安全垫 ${cushionPct}%`,
      ].filter(Boolean).join(" · ");

      // Section 2: Unified Today's Todo (or 48px calm single-line banner if 0 actions)
      let todoSectionHtml = "";
      if (todoCount === 0) {
        const needScan = Boolean(mv.need_r6_scan || mv.level === "idle");
        const calmMsg = needScan
          ? "今日尚未更新全市场扫描，暂不发新买单；先扫描一次获取实时市场状态与强势候选。"
          : (mv.should_trade ? "今日无需买卖，守好下方持仓止损线即可。" : "大盘偏弱，今日暂停新买，守好现有持仓底线即可。");
        const calmBtn = needScan
          ? `<button type="button" class="primary-btn sm" id="apScanR6Btn">扫描全市场候选股</button>`
          : (holds.length ? `<button type="button" class="secondary-btn sm" id="apCopyBtn">复制持仓底线</button>` : "");
        todoSectionHtml = `
          <div class="card ap9-calm-banner">
            <span class="ap9-calm-icon">${needScan ? "🔍" : (mv.should_trade ? "✓" : "⏸")}</span>
            <span class="ap9-calm-text">${esc(calmMsg)}</span>
            ${calmBtn}
          </div>`;
      } else {
        const sellRows = sells.map((o) => {
          const ikey = `sell:${o.secid}`;
          const open = apInlineSyncKey === ikey;
          return `
            <article class="ap9-row">
              <div class="ap9-row-main">
                <div class="ap9-row-head">
                  <span class="ap9-tag is-sell">先卖 · ${esc(o.action === "SELL_HALF" ? "卖一半" : "清仓")}</span>
                  <button type="button" class="ap-stock-link" data-jump-sid="${esc(o.secid)}" data-jump-code="${esc(o.code)}" data-jump-name="${esc(o.name)}"><strong>${esc(o.name)}</strong> <span class="mono dim">${esc(o.code)}</span></button>
                </div>
                <p class="ap9-reason">${esc(o.reason)}</p>
              </div>
              <div class="ap9-row-metric mono">
                <div class="ap9-qty">卖 <b>${o.sell_shares} 股</b> <span class="dim">(${o.sell_lots}手)</span></div>
                <div class="dim">参考 ¥${Number(o.current_price || 0).toFixed((/^(1\.5|0\.15|0\.16)/.test(String(o.secid || "")) || /^(51|56|58|15|16)\d{4}$/.test(String(o.code || ""))) ? 3 : 2)} · 回笼 ¥${fmtMoney(o.est_proceeds)}</div>
              </div>
              <button type="button" class="secondary-btn ap9-sync-open" data-ikey="${esc(ikey)}">${open ? "收起" : "记一笔已卖"}</button>
              ${open ? `
                <div class="ap9-inline-confirm">
                  <label class="ap-lbl">实际成交价<input type="number" class="ap-in sm ap9-cf-px" value="${Number(o.current_price || 0).toFixed((/^(1\.5|0\.15|0\.16)/.test(String(o.secid || "")) || /^(51|56|58|15|16)\d{4}$/.test(String(o.code || ""))) ? 3 : 2)}" step="${(/^(1\.5|0\.15|0\.16)/.test(String(o.secid || "")) || /^(51|56|58|15|16)\d{4}$/.test(String(o.code || ""))) ? "0.001" : "any"}"></label>
                  <label class="ap-lbl">卖出股数<input type="number" class="ap-in sm ap9-cf-sh" value="${o.sell_shares}" step="100"></label>
                  <button type="button" class="primary-btn sm ap9-cf-go" data-mode="sell" data-action="${esc(o.action || "")}" data-sid="${esc(o.secid)}" data-name="${esc(o.name)}">确认已卖</button>
                  <button type="button" class="secondary-btn sm ap9-cf-cancel">取消</button>
                </div>` : ""}
            </article>`;
        }).join("");

        const dividerHtml = (sells.length && (buys.length || adds.length))
          ? `<div class="ap9-flow-divider">先卖回笼约 ¥${fmtMoney(sm.est_sell_proceeds)}，再按以下计划买入/加仓</div>` : "";

        const buyRows = buys.map((o) => {
          const ikey = `buy:${o.secid}`;
          const open = apInlineSyncKey === ikey;
          return `
            <article class="ap9-row">
              <div class="ap9-row-main">
                <div class="ap9-row-head">
                  <span class="ap9-tag is-buy">再买 · ${o.weight_pct}% 仓</span>
                  <button type="button" class="ap-stock-link" data-jump-sid="${esc(o.secid)}" data-jump-code="${esc(o.code)}" data-jump-name="${esc(o.name)}"><strong>${esc(o.name)}</strong> <span class="mono dim">${esc(o.code)}</span></button>
                  ${o.sector_fit && o.sector_fit.label ? `<span class="v90-sector-pill is-${esc(o.sector_fit.level || 'mid')}" title="${esc(o.sector_fit.tip || '')}">${esc(o.sector_fit.label)}</span>` : ""}
                </div>
                <p class="ap9-reason">${esc(o.reason)}</p>
                <div class="ap9-guardrails mono">
                  <span>参考 ¥${Number(o.ref_price || 0).toFixed((/^(1\.5|0\.15|0\.16)/.test(String(o.secid || "")) || /^(51|56|58|15|16)\d{4}$/.test(String(o.code || ""))) ? 3 : 2)}</span>
                  <span>超过 ¥${Number(o.max_chase_price || 0).toFixed((/^(1\.5|0\.15|0\.16)/.test(String(o.secid || "")) || /^(51|56|58|15|16)\d{4}$/.test(String(o.code || ""))) ? 3 : 2)} 不追</span>
                  <span>跌破 ¥${Number(o.init_stop_price || 0).toFixed((/^(1\.5|0\.15|0\.16)/.test(String(o.secid || "")) || /^(51|56|58|15|16)\d{4}$/.test(String(o.code || ""))) ? 3 : 2)} 止损</span>
                </div>
              </div>
              <div class="ap9-row-metric mono">
                <div class="ap9-qty">买 <b>${o.buy_shares} 股</b> <span class="dim">(${o.buy_lots}手)</span></div>
                <div class="dim">预计 ¥${fmtMoney(o.est_cost)}</div>
              </div>
              <button type="button" class="primary-btn ap9-sync-open" data-ikey="${esc(ikey)}">${open ? "收起" : "记一笔已买"}</button>
              ${open ? `
                <div class="ap9-inline-confirm">
                  <label class="ap-lbl">实际成交价<input type="number" class="ap-in sm ap9-cf-px" value="${Number(o.ref_price || 0).toFixed((/^(1\.5|0\.15|0\.16)/.test(String(o.secid || "")) || /^(51|56|58|15|16)\d{4}$/.test(String(o.code || ""))) ? 3 : 2)}" step="${(/^(1\.5|0\.15|0\.16)/.test(String(o.secid || "")) || /^(51|56|58|15|16)\d{4}$/.test(String(o.code || ""))) ? "0.001" : "any"}"></label>
                  <label class="ap-lbl">买入股数<input type="number" class="ap-in sm ap9-cf-sh" value="${o.buy_shares}" step="100"></label>
                  <button type="button" class="primary-btn sm ap9-cf-go" data-mode="buy" data-sid="${esc(o.secid)}" data-name="${esc(o.name)}">确认已买</button>
                  <button type="button" class="secondary-btn sm ap9-cf-cancel">取消</button>
                </div>` : ""}
            </article>`;
        }).join("");

        const addRows = adds.map((a) => {
          const ikey = `add:${a.secid}`;
          const open = apInlineSyncKey === ikey;
          const lots = a.buy_lots || Math.floor(Number(a.buy_shares || 0) / 100);
          return `
            <article class="ap9-row ${open ? "is-open" : ""}">
              <div class="ap9-row-main">
                <div class="ap9-row-head">
                  <span class="ap9-tag is-buy">确认加仓</span>
                  <button type="button" class="ap-stock-link" data-jump-sid="${esc(a.secid)}" data-jump-code="${esc(a.code)}" data-jump-name="${esc(a.name)}"><strong>${esc(a.name)}</strong> <span class="mono dim">${esc(a.code)}</span></button>
                </div>
                <p class="ap9-reason">${esc(a.reason || "走势确认补齐仓位")}</p>
                <div class="ap9-guardrails mono">
                  <span>参考 ¥${Number(a.ref_price || 0).toFixed((/^(1\.5|0\.15|0\.16)/.test(String(a.secid || "")) || /^(51|56|58|15|16)\d{4}$/.test(String(a.code || ""))) ? 3 : 2)}</span>
                  <span>超过 ¥${Number(a.max_chase_price || 0).toFixed((/^(1\.5|0\.15|0\.16)/.test(String(a.secid || "")) || /^(51|56|58|15|16)\d{4}$/.test(String(a.code || ""))) ? 3 : 2)} 不追</span>
                </div>
              </div>
              <div class="ap9-row-metric mono">
                <div class="ap9-qty">加买 <b>${a.buy_shares} 股</b> <span class="dim">(${lots}手)</span></div>
                <div class="dim">预计 ¥${fmtMoney(a.est_cost)}</div>
              </div>
              <button type="button" class="primary-btn ap9-sync-open" data-ikey="${esc(ikey)}">${open ? "收起" : "记一笔已加仓"}</button>
              ${open ? `
                <div class="ap9-inline-confirm">
                  <label class="ap-lbl">实际成交价<input type="number" class="ap-in sm ap9-cf-px" value="${Number(a.ref_price || 0).toFixed((/^(1\.5|0\.15|0\.16)/.test(String(a.secid || "")) || /^(51|56|58|15|16)\d{4}$/.test(String(a.code || ""))) ? 3 : 2)}" step="${(/^(1\.5|0\.15|0\.16)/.test(String(a.secid || "")) || /^(51|56|58|15|16)\d{4}$/.test(String(a.code || ""))) ? "0.001" : "any"}"></label>
                  <label class="ap-lbl">加仓股数<input type="number" class="ap-in sm ap9-cf-sh" value="${a.buy_shares}" step="100"></label>
                  <button type="button" class="primary-btn sm ap9-cf-go" data-mode="buy" data-action="add" data-sid="${esc(a.secid)}" data-name="${esc(a.name)}">确认已加仓</button>
                  <button type="button" class="secondary-btn sm ap9-cf-cancel">取消</button>
                </div>` : ""}
            </article>`;
        }).join("");

        todoSectionHtml = `
          <section class="card ap9-section">
            <header class="ap9-sec-hd">
              <div class="ap9-sec-title"><h3>今日待办</h3><span class="ap9-count-pill">${todoCount} 笔</span></div>
              <button type="button" class="secondary-btn sm" id="apCopyBtn">复制清单</button>
            </header>
            <div class="ap9-list">${sellRows}${dividerHtml}${buyRows}${addRows}</div>
          </section>`;
      }

      // EFF-03: Collapsible risk-filtered bar (overheat + sector cap)
      const _skOverheat = Array.isArray(apPlan.skipped_overheat) ? apPlan.skipped_overheat
        : (Array.isArray(sl7?.l3_execution?.skipped_overheat) ? sl7.l3_execution.skipped_overheat
          : (Array.isArray(sl7?.l4_risk?.skipped_overheat) ? sl7.l4_risk.skipped_overheat : []));
      const _skSector = Array.isArray(apPlan.skipped_sector_cap) ? apPlan.skipped_sector_cap
        : (Array.isArray(sl7?.l4_risk?.skipped_sector_cap) ? sl7.l4_risk.skipped_sector_cap : []);
      const _filteredCount = _skOverheat.length + _skSector.length;
      const filteredBarHtml = _filteredCount ? `
        <details class="card ap9-filtered-box">
          <summary>🛡️ 风控已自动过滤（防追高 ${_skOverheat.length} · 同板块上限 ${_skSector.length}）</summary>
          <div class="ap9-filtered-list">
            ${_skOverheat.map((x) => `<div class="ap9-filtered-item"><span class="ap9-mini-tag is-warn">防追高</span><b>${esc(x.name || x.code)}</b> <span class="mono dim">${esc(x.code || "")}</span><span class="dim">${esc(x.detail || "触发防追高拦截")}</span></div>`).join("")}
            ${_skSector.map((x) => `<div class="ap9-filtered-item"><span class="ap9-mini-tag">同板块上限</span><b>${esc(x.name || x.code)}</b> <span class="mono dim">${esc(x.code || "")}</span><span class="dim">${esc(x.detail || "同板块持仓已达上限")}</span></div>`).join("")}
          </div>
        </details>` : "";

      // Section 3: My Holdings (PnL / Stop Line / Safety Cushion / Health & Risk Alerts)
      const holdRows = holds.length ? holds.map((h) => {
        const curPx = Number(h.current_price || 0);
        const stopPx = Number(h.stop_price || 0);
        const entryPx = Number(h.entry_price || 0);
        const pnlPct = Number(h.pnl_pct || 0);
        const safeDist = curPx > 0 && stopPx > 0 ? ((curPx - stopPx) / curPx) * 100 : 0;
        const cProg = Math.max(0, Math.min(100, Number(h.cushion_progress_pct || 0)));
        const hScore = h.health_score != null && Number.isFinite(Number(h.health_score)) ? Number(h.health_score) : null;
        const hScoreCls = hScore == null ? "" : (hScore >= 75 ? "is-good" : (hScore >= 55 ? "is-warn" : "is-danger"));
        const hAlerts = Array.isArray(h.risk_alerts) ? h.risk_alerts : [];
        const tags = [
          hScore != null ? `<span class="ap9-health-pill ${hScoreCls}" title="持仓健康评分（0-100）">健康 ${hScore}</span>` : "",
          h.halved ? `<span class="ap9-mini-tag is-ok">已锁利减半</span>` : "",
          h.t1_locked ? `<span class="ap9-mini-tag">T+1</span>` : "",
          h.suspended ? `<span class="ap9-mini-tag is-warn">停牌</span>` : "",
        ].join("");
        const _ap9Fmt = (a) => (typeof a === "string" ? a : (a && typeof a === "object" ? String(a.label ?? a.title ?? a.text ?? a.msg ?? a.message ?? a.code ?? "") : String(a ?? "")));
        const alertsHtml = hAlerts.length
          ? `<div class="ap9-hold-alerts">${hAlerts.map((a) => { const _t = _ap9Fmt(a); const _lv = (a && typeof a === "object") ? String(a.level || "medium").toLowerCase() : "medium"; const _dt = (a && typeof a === "object") ? String(a.detail ?? a.message ?? a.text ?? _t) : _t; return _t ? `<span class="ap9-risk-chip is-${esc(_lv)}" title="${esc(_dt)}">${esc(_t)}</span>` : ""; }).join("")}</div>`
          : "";
        return `
          <article class="ap9-hold-row">
            <div class="ap9-hold-id">
              <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
                <button type="button" class="ap-stock-link" data-jump-sid="${esc(h.secid)}" data-jump-code="${esc(h.code)}" data-jump-name="${esc(h.name)}"><strong>${esc(h.name)}</strong> <span class="mono dim">${esc(h.code)}</span></button>
                ${tags}
              </div>
              <div class="mono dim" style="font-size:12px">${h.shares} 股 · 成本 ¥${fmtApPx(entryPx)}</div>
              ${alertsHtml}
            </div>
            <div class="ap9-hold-pnl mono">
              <strong class="${pnlPct >= 0 ? "up" : "down"}">${pnlPct >= 0 ? "+" : ""}${pnlPct.toFixed(2)}%</strong>
              <span class="dim">现价 ¥${fmtApPx(curPx)}</span>
            </div>
            <div class="ap9-hold-stop mono">
              <div>跌破 <b>¥${fmtApPx(stopPx)}</b> 卖出</div>
              <span class="dim ${safeDist < 3 ? "down" : ""}">安全空间 ${safeDist >= 0 ? "+" : ""}${safeDist.toFixed(1)}%</span>
            </div>
            <div class="ap9-hold-cushion">
              <div class="ap9-bar"><i class="${h.cushion_active ? "is-active" : ""}" style="width:${cProg}%"></i></div>
              <span class="ap9-cush-lbl ${h.cushion_active ? "is-active" : ""}">${h.cushion_active ? "安全垫已开 · 扛震荡" : `再涨 +${Math.max(0, cushionPct - pnlPct).toFixed(1)}% 开启安全垫`}</span>
            </div>
          </article>`;
      }).join("") : `
        <div class="ap9-empty-hold">
          <span>还没有记录实盘持仓，点右侧按钮快速录入，或在上方买单点击「记一笔已买」。</span>
          <button type="button" class="secondary-btn sm" id="apEmptyAddBtn">+ 录入已有持仓</button>
        </div>`;

      const _execPhase = (window.__v1020ExecutionWindow && typeof window.__v1020ExecutionWindow.evaluate === "function")
        ? window.__v1020ExecutionWindow.evaluate()
        : { label: "日常复盘", advice: "严守止损与防追高纪律" };
      const _nearStopHold = holds.find((h) => Array.isArray(h.risk_alerts) && h.risk_alerts.some((a) => a.code === "NEAR_STOP"))
        || holds.find((h) => Number(h.current_price || 0) > 0 && Number(h.stop_price || 0) > 0 && ((Number(h.current_price) - Number(h.stop_price)) / Number(h.current_price)) <= 0.03);
      let _top1Tone = "ok", _top1Title = "此刻无需频繁操作，守好持仓底线", _top1Desc = `${_execPhase.label} · ${_execPhase.advice}`, _top1BtnHtml = `<button type="button" class="secondary-btn sm" id="apTop1RefreshBtn">刷新领航</button>`;
      if (sells.length > 0) {
        const _s0 = sells[0];
        _top1Tone = "danger";
        _top1Title = `优先处理卖单：${_s0.name}（${_s0.action === "SELL_HALF" ? "卖一半锁利" : "清仓止损"} ${sells.length} 笔）`;
        _top1Desc = `${_execPhase.label} · ${_s0.reason || "已触发卖出/止损条件，请优先执行防守"}`;
        _top1BtnHtml = `<button type="button" class="primary-btn sm ap-stock-link" data-jump-sid="${esc(_s0.secid)}" data-jump-code="${esc(_s0.code)}" data-jump-name="${esc(_s0.name)}">立即查看 ${esc(_s0.name)}</button>`;
      } else if (_nearStopHold) {
        _top1Tone = "warn";
        _top1Title = `高度警惕逼近止损：${_nearStopHold.name}（健康分 ${_nearStopHold.health_score ?? "--"}）`;
        const _nsDp = (/^(1\.5|0\.15|0\.16)/.test(String(_nearStopHold.secid || "")) || /^(51|56|58|15|16)\d{4}$/.test(String(_nearStopHold.code || ""))) ? 3 : 2;
        _top1Desc = `${_execPhase.label} · 现价 ¥${Number(_nearStopHold.current_price || 0).toFixed(_nsDp)} 紧贴止损线 ¥${Number(_nearStopHold.stop_price || 0).toFixed(_nsDp)}，请密切盯盘`;
        _top1BtnHtml = `<button type="button" class="primary-btn sm ap-stock-link" data-jump-sid="${esc(_nearStopHold.secid)}" data-jump-code="${esc(_nearStopHold.code)}" data-jump-name="${esc(_nearStopHold.name)}">查看持仓走势</button>`;
      } else if (sl7?.l1_perception?.is_stale || mv.need_r6_scan) {
        _top1Tone = "warn";
        _top1Title = "先刷新全市场候选筛选数据";
        _top1Desc = sl7?.l1_perception?.stale_reason || "今日尚未完成全市场扫描，刷新后自动生成真实买单与风控建议。";
        _top1BtnHtml = `<button type="button" class="primary-btn sm" id="apTop1ScanBtn">立即扫描候选股</button>`;
      } else if (buys.length > 0 || adds.length > 0) {
        const _b0 = buys[0] || adds[0];
        _top1Tone = "buy";
        _top1Title = `${buys.length ? "按计划关注买点" : "走势确认加仓"}：${_b0.name}（待办 ${buys.length + adds.length} 笔）`;
        const _b0Dp = (/^(1\.5|0\.15|0\.16)/.test(String(_b0.secid || "")) || /^(51|56|58|15|16)\d{4}$/.test(String(_b0.code || ""))) ? 3 : 2;
        _top1Desc = `${_execPhase.label} · 参考 ¥${Number(_b0.ref_price || 0).toFixed(_b0Dp)}，超过 ¥${Number(_b0.max_chase_price || 0).toFixed(_b0Dp)} 严禁追高`;
        _top1BtnHtml = `<button type="button" class="primary-btn sm ap-stock-link" data-jump-sid="${esc(_b0.secid)}" data-jump-code="${esc(_b0.code)}" data-jump-name="${esc(_b0.name)}">一键看盘 ${esc(_b0.name)}</button>`;
      }
      const _top1CardHtml = `
        <section class="card v1060-top1-action is-${_top1Tone}">
          <div class="v1060-top1-main">
            <div class="v1060-top1-kicker">🎯 此刻最优先行动</div>
            <div class="v1060-top1-title">${esc(_top1Title)}</div>
            <div class="v1060-top1-desc">${esc(_top1Desc)}</div>
          </div>
          <div class="v1060-top1-ops">${_top1BtnHtml}</div>
        </section>`;
      host.innerHTML = _top1CardHtml + `
        <section class="card ap9-hero" data-aplevel="${esc(mv.level || "idle")}">
          <div class="ap9-hero-top">
            <div>
              <div class="ap9-eyebrow">
                <span>${esc(mv.weather_icon || "⛅")} 智能领航 · ${esc(apPlan.as_of_date || "")}</span>
                <button type="button" class="ap9-why-btn" id="apToggleWhyBtn">${apShowWhy ? "收起依据 ▴" : "查看依据 ▾"}</button>
              </div>
              <h2 class="ap9-headline">${esc(mv.headline || "智能领航已就绪")}</h2>
              <p class="ap9-sub">${esc(mv.sub || "")}</p>
            </div>
            <div class="ap9-hero-ops">
              <button type="button" class="secondary-btn" id="apOpenSettingsBtn">账户设置</button>
              <button type="button" class="primary-btn" id="apRefreshBtn">刷新</button>
            </div>
          </div>
          <div class="ap9-why-panel mono" ${apShowWhy ? "" : "hidden"}>${esc(whyText)}</div>
          <div class="ap9-summary-strip mono">
            <span>总资金 <b>¥${fmtMoney(cfg.total_capital)}</b></span>
            <span class="ap9-dot-sep">·</span>
            <span>可用现金 <b>¥${fmtMoney(sm.projected_cash)}</b></span>
            <span class="ap9-dot-sep">·</span>
            <span class="ap9-slots-inline">持仓 <b>${holds.length}/${maxSlots}</b> 只 ${pipsHtml}</span>
          </div>
        </section>

        ${v80StripHtml}${todoSectionHtml}${filteredBarHtml}

        <section class="card ap9-section">
          <header class="ap9-sec-hd">
            <div class="ap9-sec-title"><h3>我的持仓</h3><span class="dim">${holds.length} 只${sm.cushion_protected_count ? ` · ${sm.cushion_protected_count} 只安全垫已开` : ""}</span></div>
            <button type="button" class="secondary-btn sm" id="apOpenAddBtn">+ 录持仓</button>
          </header>
          <div class="ap9-list">${holdRows}</div>
        </section>
      `;

      document.getElementById("apRefreshBtn")?.addEventListener("click", () => loadAutopilot(true));
      document.getElementById("apCopyBtn")?.addEventListener("click", () => copyPlanText(buildCopyText(apPlan)));
      document.getElementById("apToggleWhyBtn")?.addEventListener("click", () => { apShowWhy = !apShowWhy; renderAutopilot(); });
      host.querySelectorAll("[data-v80-mode]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const m = btn.dataset.v80Mode;
          if (!m || m === execMode) return;
          const modeLabelMap = {
            d14a_real_champ: "标准进攻（最多3只，赚18%保本）",
            d14b_low_dd: "趋势领涨精选（板块动态配额 · 连亏与净值风控）",
            r20c_pyramid: "趋势领涨精选（最多持 4 只）",
          };
          postAp({ action: "update_settings", exec_mode: m }, `已切换操作风格：${modeLabelMap[m] || m}`);
        });
      });
      host.querySelectorAll("[data-v80-slots]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const s = Number(btn.dataset.v80Slots);
          if (!s || s === maxSlots) return;
          postAp({ action: "update_settings", max_slots: s }, `持仓上限已更新：最多同时持有 ${s} 只（宁缺毋滥）`);
        });
      });
      document.getElementById("apScanR6Btn")?.addEventListener("click", () => {
        window.__v23SyncPoolViewMode?.("barbell");
        setPage("pool", true);
      });
      document.getElementById("apTop1ScanBtn")?.addEventListener("click", () => {
        window.__v23SyncPoolViewMode?.("barbell");
        setPage("pool", true);
      });
      document.getElementById("apTop1RefreshBtn")?.addEventListener("click", () => loadAutopilot(true));
      document.getElementById("apOpenSettingsBtn")?.addEventListener("click", () => openAccountModal(false));
      document.getElementById("apOpenAddBtn")?.addEventListener("click", () => openAccountModal(true));
      document.getElementById("apEmptyAddBtn")?.addEventListener("click", () => openAccountModal(true));

      host.querySelectorAll(".ap-stock-link").forEach((b) => {
        b.addEventListener("click", () => jumpToStockChart(b.dataset.jumpSid, b.dataset.jumpCode, b.dataset.jumpName));
      });
      host.querySelectorAll(".ap9-sync-open").forEach((b) => {
        b.addEventListener("click", () => {
          apInlineSyncKey = (apInlineSyncKey === b.dataset.ikey) ? "" : b.dataset.ikey;
          renderAutopilot();
        });
      });
      host.querySelector("#v14TogglePillsBtn")?.addEventListener("click", () => {
        window.__v14PillsExpanded = !window.__v14PillsExpanded;
        renderAutopilot();
      });
      host.querySelectorAll(".ap9-cf-cancel").forEach((b) => {
        b.addEventListener("click", () => { apInlineSyncKey = ""; renderAutopilot(); });
      });
      host.querySelectorAll(".ap9-cf-go").forEach((b) => {
        b.addEventListener("click", () => {
          const box = b.closest(".ap9-inline-confirm");
          const px = Number(box?.querySelector(".ap9-cf-px")?.value || 0);
          const sh = Number(box?.querySelector(".ap9-cf-sh")?.value || 0);
          if (!Number.isFinite(px) || !(px > 0) || !Number.isFinite(sh) || !Number.isInteger(sh) || !(sh > 0)) {
            return toast("提示", "请填写有效的成交价与正整数股数", "warn");
          }
          if (b.dataset.mode === "sell") {
            const _hMatch = (apPlan?.hold_plans || []).find((h) => h && h.secid === b.dataset.sid)
              || (apPlan?.sell_orders || []).find((o) => o && o.secid === b.dataset.sid);
            const _maxSh = Number(_hMatch?.shares || _hMatch?.current_shares || _hMatch?.sell_shares || 0);
            if (_maxSh > 0 && sh > _maxSh) {
              return toast("提示", `卖出股数不能超过当前持仓（${_maxSh} 股）`, "warn");
            }
            const _sellPayload = { action: "execute_sell", secid: b.dataset.sid, shares: sh, price: px };
            if (b.dataset.action === "SELL_HALF") _sellPayload.halved = true;
            postAp(_sellPayload, `已记一笔卖出 ${b.dataset.name}`);
          } else {
            postAp({ action: "execute_buy", secid: b.dataset.sid, name: b.dataset.name, shares: sh, price: px }, `已记一笔${b.dataset.action === "add" ? "加仓" : "买入"} ${b.dataset.name}`);
          }
        });
      });
    }

    window.__v70LoadAutopilot = loadAutopilot;
  })();

  /* ==========================================================================
     v18.5.0 10-Theme High-Personality Clash Switcher + Unified Swatches + Live Favicon
     ========================================================================== */
// [DO_NOT_DELETE] 10 套旗舰皮肤元数据单一真相源 (window.V91_SCHEMES)：必须与 boot_theme.js (__v91BootBgMap) 及 styles.css (data-v91-scheme) 保持 10/10 一致
// [CONTRACT] 皮肤切换入口 applyV91Scheme 支持预览模式 (previewOnly)、旧皮肤 ID 自动迁移与跨端 (Windows/iOS) 皮肤同步事件派发
  const V91_THEMES = [
  {
    "id": "obsidian_glass",
    "name": "黑曜流金",
    "iconName": "流金",
    "badge": "深邃黑曜×流金",
    "motionTag": "深邃黑曜×流金",
    "tag": "黑曜流金 · 深邃黑曜×流金",
    "fullTag": "黑曜流金 · 深邃黑曜×流金",
    "icoRadius": "14px",
    "darkBg": "#05080e",
    "lightBg": "#ebf2f7",
    "nativeBg": {
      "dark": "#05080e",
      "light": "#ebf2f7"
    },
    "swatches": [
      "#05080e",
      "#e5a93c",
      "#f45b69",
      "#b8740a"
    ],
    "bg": "linear-gradient(150deg,#0e141b,#05080e)",
    "bgLight": "#ebf2f7",
    "previewDark": {
      "canvas": "#05080e",
      "card": "#0e141b",
      "border": "1px solid #e5a93c42",
      "r": "14px",
      "c1": "#e5a93c",
      "c2": "#f45b69"
    },
    "previewLight": {
      "canvas": "#ebf2f7",
      "card": "#fbfdfe",
      "border": "1px solid #b8740a42",
      "r": "14px",
      "c1": "#b8740a",
      "c2": "#dc2626"
    },
    "svg": "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 28 28\" width=\"20\" height=\"20\" fill=\"none\"><polygon points=\"14,3 24.5,10.5 20.5,24 7.5,24 3.5,10.5\" stroke=\"#93baff\" stroke-width=\"1.9\"/><polygon points=\"14,8 19.5,14 14,20 8.5,14\" fill=\"#74d3c5\"/></svg>",
    "svgLight": "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 28 28\" width=\"20\" height=\"20\" fill=\"none\"><polygon points=\"14,3 24.5,10.5 20.5,24 7.5,24 3.5,10.5\" stroke=\"#2356b0\" stroke-width=\"1.9\"/><polygon points=\"14,8 19.5,14 14,20 8.5,14\" fill=\"#006d68\"/></svg>"
  },
  {
    "id": "cyber_monolith",
    "name": "燃点",
    "iconName": "燃点",
    "badge": "朱砂×浅蓝",
    "motionTag": "朱砂×浅蓝",
    "tag": "燃点 · 朱砂×浅蓝",
    "fullTag": "燃点 · 朱砂×浅蓝",
    "icoRadius": "8px",
    "darkBg": "#090a0c",
    "lightBg": "#f3f5f8",
    "nativeBg": {
      "dark": "#090a0c",
      "light": "#f3f5f8"
    },
    "swatches": [
      "#090a0c",
      "#ff957c",
      "#91bcff",
      "#a93421"
    ],
    "bg": "linear-gradient(150deg,#141519,#090a0c)",
    "bgLight": "#f3f5f8",
    "previewDark": {
      "canvas": "#090a0c",
      "card": "#141519",
      "border": "1px solid #ff957c42",
      "r": "8px",
      "c1": "#ff957c",
      "c2": "#91bcff"
    },
    "previewLight": {
      "canvas": "#f3f5f8",
      "card": "#ffffff",
      "border": "1px solid #a9342142",
      "r": "8px",
      "c1": "#a93421",
      "c2": "#2856a6"
    },
    "svg": "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 28 28\" width=\"20\" height=\"20\" fill=\"none\"><rect x=\"4\" y=\"4\" width=\"20\" height=\"20\" rx=\"2\" stroke=\"#ff957c\" stroke-width=\"1.9\"/><path d=\"M14 2v4M14 22v4M2 14h4M22 14h4\" stroke=\"#91bcff\" stroke-width=\"2\" stroke-linecap=\"round\"/><rect x=\"11\" y=\"11\" width=\"6\" height=\"6\" rx=\"1\" fill=\"#91bcff\"/></svg>",
    "svgLight": "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 28 28\" width=\"20\" height=\"20\" fill=\"none\"><rect x=\"4\" y=\"4\" width=\"20\" height=\"20\" rx=\"2\" stroke=\"#a93421\" stroke-width=\"1.9\"/><path d=\"M14 2v4M14 22v4M2 14h4M22 14h4\" stroke=\"#2856a6\" stroke-width=\"2\" stroke-linecap=\"round\"/><rect x=\"11\" y=\"11\" width=\"6\" height=\"6\" rx=\"1\" fill=\"#2856a6\"/></svg>"
  },
  {
    "id": "carbon_telemetry",
    "name": "碳晶",
    "iconName": "碳晶",
    "badge": "嫩绿×雾蓝",
    "motionTag": "嫩绿×雾蓝",
    "tag": "碳晶 · 嫩绿×雾蓝",
    "fullTag": "碳晶 · 嫩绿×雾蓝",
    "icoRadius": "10px",
    "darkBg": "#090b0c",
    "lightBg": "#f3f5f8",
    "nativeBg": {
      "dark": "#090b0c",
      "light": "#f3f5f8"
    },
    "swatches": [
      "#090b0c",
      "#b6d797",
      "#9fbcfa",
      "#416923"
    ],
    "bg": "linear-gradient(150deg,#131619,#090b0c)",
    "bgLight": "#f3f5f8",
    "previewDark": {
      "canvas": "#090b0c",
      "card": "#131619",
      "border": "1px solid #b6d79742",
      "r": "10px",
      "c1": "#b6d797",
      "c2": "#9fbcfa"
    },
    "previewLight": {
      "canvas": "#f3f5f8",
      "card": "#ffffff",
      "border": "1px solid #41692342",
      "r": "10px",
      "c1": "#416923",
      "c2": "#2d55a3"
    },
    "svg": "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 28 28\" width=\"20\" height=\"20\" fill=\"none\"><circle cx=\"14\" cy=\"14\" r=\"9.5\" stroke=\"#b6d797\" stroke-width=\"2\"/><path d=\"M14 14L20.5 9.5\" stroke=\"#9fbcfa\" stroke-width=\"2.2\" stroke-linecap=\"round\"/><circle cx=\"14\" cy=\"14\" r=\"2.3\" fill=\"#9fbcfa\"/></svg>",
    "svgLight": "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 28 28\" width=\"20\" height=\"20\" fill=\"none\"><circle cx=\"14\" cy=\"14\" r=\"9.5\" stroke=\"#416923\" stroke-width=\"2\"/><path d=\"M14 14L20.5 9.5\" stroke=\"#2d55a3\" stroke-width=\"2.2\" stroke-linecap=\"round\"/><circle cx=\"14\" cy=\"14\" r=\"2.3\" fill=\"#2d55a3\"/></svg>"
  },
  {
    "id": "titanium_synth",
    "name": "白钛",
    "iconName": "白钛",
    "badge": "银蓝×蜜柑",
    "motionTag": "银蓝×蜜柑",
    "tag": "白钛 · 银蓝×蜜柑",
    "fullTag": "白钛 · 银蓝×蜜柑",
    "icoRadius": "10px",
    "darkBg": "#080a0d",
    "lightBg": "#f3f5f8",
    "nativeBg": {
      "dark": "#080a0d",
      "light": "#f3f5f8"
    },
    "swatches": [
      "#080a0d",
      "#b6cced",
      "#f9b18b",
      "#395b87"
    ],
    "bg": "linear-gradient(150deg,#12161c,#080a0d)",
    "bgLight": "#f3f5f8",
    "previewDark": {
      "canvas": "#080a0d",
      "card": "#12161c",
      "border": "1px solid #b6cced42",
      "r": "10px",
      "c1": "#b6cced",
      "c2": "#f9b18b"
    },
    "previewLight": {
      "canvas": "#f3f5f8",
      "card": "#ffffff",
      "border": "1px solid #395b8742",
      "r": "10px",
      "c1": "#395b87",
      "c2": "#a13e1d"
    },
    "svg": "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 28 28\" width=\"20\" height=\"20\" fill=\"none\"><rect x=\"4\" y=\"11\" width=\"3.5\" height=\"6\" rx=\"1.2\" fill=\"#b6cced\"/><rect x=\"9.5\" y=\"6\" width=\"3.5\" height=\"16\" rx=\"1.2\" fill=\"#f9b18b\"/><rect x=\"15\" y=\"8.5\" width=\"3.5\" height=\"11\" rx=\"1.2\" fill=\"#b6cced\"/><rect x=\"20.5\" y=\"4.5\" width=\"3.5\" height=\"19\" rx=\"1.2\" fill=\"#f9b18b\"/></svg>",
    "svgLight": "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 28 28\" width=\"20\" height=\"20\" fill=\"none\"><rect x=\"4\" y=\"11\" width=\"3.5\" height=\"6\" rx=\"1.2\" fill=\"#395b87\"/><rect x=\"9.5\" y=\"6\" width=\"3.5\" height=\"16\" rx=\"1.2\" fill=\"#a13e1d\"/><rect x=\"15\" y=\"8.5\" width=\"3.5\" height=\"11\" rx=\"1.2\" fill=\"#395b87\"/><rect x=\"20.5\" y=\"4.5\" width=\"3.5\" height=\"19\" rx=\"1.2\" fill=\"#a13e1d\"/></svg>"
  },
  {
    "id": "neon_biosphere",
    "name": "京都森翠",
    "iconName": "森翠",
    "badge": "松林深绿×翡翠碧",
    "motionTag": "松林深绿×翡翠碧",
    "tag": "京都森翠 · 松林深绿×翡翠碧",
    "fullTag": "京都森翠 · 松林深绿×翡翠碧",
    "icoRadius": "17px",
    "darkBg": "#010b05",
    "lightBg": "#e9f5ec",
    "nativeBg": {
      "dark": "#010b05",
      "light": "#e9f5ec"
    },
    "swatches": [
      "#010b05",
      "#2ad18b",
      "#f59e0b",
      "#059669"
    ],
    "bg": "linear-gradient(150deg,#07170e,#010b05)",
    "bgLight": "#e9f5ec",
    "previewDark": {
      "canvas": "#010b05",
      "card": "#07170e",
      "border": "1px solid #2ad18b42",
      "r": "17px",
      "c1": "#2ad18b",
      "c2": "#f59e0b"
    },
    "previewLight": {
      "canvas": "#e9f5ec",
      "card": "#fafdfb",
      "border": "1px solid #05966942",
      "r": "17px",
      "c1": "#059669",
      "c2": "#b45309"
    },
    "svg": "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 28 28\" width=\"20\" height=\"20\" fill=\"none\"><circle cx=\"11\" cy=\"14\" r=\"6.3\" stroke=\"#78d5c4\" stroke-width=\"2\"/><circle cx=\"17\" cy=\"14\" r=\"6.3\" stroke=\"#c0acff\" stroke-width=\"2\"/></svg>",
    "svgLight": "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 28 28\" width=\"20\" height=\"20\" fill=\"none\"><circle cx=\"11\" cy=\"14\" r=\"6.3\" stroke=\"#006b60\" stroke-width=\"2\"/><circle cx=\"17\" cy=\"14\" r=\"6.3\" stroke=\"#6942ad\" stroke-width=\"2\"/></svg>"
  },
  {
    "id": "aurora_neural",
    "name": "液态极光",
    "iconName": "极光",
    "badge": "靛蓝夜空×极光紫",
    "motionTag": "靛蓝夜空×极光紫",
    "tag": "液态极光 · 靛蓝夜空×极光紫",
    "fullTag": "液态极光 · 靛蓝夜空×极光紫",
    "icoRadius": "16px",
    "darkBg": "#040617",
    "lightBg": "#ecf1fe",
    "nativeBg": {
      "dark": "#040617",
      "light": "#ecf1fe"
    },
    "swatches": [
      "#040617",
      "#8b7cf6",
      "#38bdf8",
      "#6d28d9"
    ],
    "bg": "linear-gradient(150deg,#0e1126,#040617)",
    "bgLight": "#ecf1fe",
    "previewDark": {
      "canvas": "#040617",
      "card": "#0e1126",
      "border": "1px solid #8b7cf642",
      "r": "16px",
      "c1": "#8b7cf6",
      "c2": "#38bdf8"
    },
    "previewLight": {
      "canvas": "#ecf1fe",
      "card": "#fbfcff",
      "border": "1px solid #6d28d942",
      "r": "16px",
      "c1": "#6d28d9",
      "c2": "#0284c7"
    },
    "svg": "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 28 28\" width=\"20\" height=\"20\" fill=\"none\"><polygon points=\"14,3 24,9 24,19 14,25 4,19 4,9\" stroke=\"#b9a6ff\" stroke-width=\"1.9\"/><rect x=\"11\" y=\"11\" width=\"6\" height=\"6\" rx=\"1\" fill=\"#80cee9\"/></svg>",
    "svgLight": "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 28 28\" width=\"20\" height=\"20\" fill=\"none\"><polygon points=\"14,3 24,9 24,19 14,25 4,19 4,9\" stroke=\"#6342b8\" stroke-width=\"1.9\"/><rect x=\"11\" y=\"11\" width=\"6\" height=\"6\" rx=\"1\" fill=\"#086583\"/></svg>"
  },
  {
    "id": "nothing_mono",
    "name": "极净素影",
    "iconName": "素影",
    "badge": "徕卡纯黑×画廊白",
    "motionTag": "徕卡纯黑×画廊白",
    "tag": "极净素影 · 徕卡纯黑×画廊白",
    "fullTag": "极净素影 · 徕卡纯黑×画廊白",
    "icoRadius": "6px",
    "darkBg": "#080808",
    "lightBg": "#f4f5f7",
    "nativeBg": {
      "dark": "#080808",
      "light": "#f4f5f7"
    },
    "swatches": [
      "#080808",
      "#e5e7eb",
      "#f45b69",
      "#0f172a"
    ],
    "bg": "linear-gradient(150deg,#131313,#080808)",
    "bgLight": "#f4f5f7",
    "previewDark": {
      "canvas": "#080808",
      "card": "#131313",
      "border": "1px solid #e5e7eb42",
      "r": "6px",
      "c1": "#e5e7eb",
      "c2": "#f45b69"
    },
    "previewLight": {
      "canvas": "#f4f5f7",
      "card": "#ffffff",
      "border": "1px solid #0f172a42",
      "r": "6px",
      "c1": "#0f172a",
      "c2": "#dc2626"
    },
    "svg": "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 28 28\" width=\"20\" height=\"20\" fill=\"none\"><rect x=\"4\" y=\"4\" width=\"20\" height=\"20\" rx=\"2\" stroke=\"#e2e4e8\" stroke-width=\"1.8\" stroke-dasharray=\"3 2\"/><circle cx=\"18.5\" cy=\"9.5\" r=\"3.2\" fill=\"#ff8287\"/><circle cx=\"10\" cy=\"18\" r=\"2.2\" fill=\"#e2e4e8\"/></svg>",
    "svgLight": "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 28 28\" width=\"20\" height=\"20\" fill=\"none\"><rect x=\"4\" y=\"4\" width=\"20\" height=\"20\" rx=\"2\" stroke=\"#22262c\" stroke-width=\"1.8\" stroke-dasharray=\"3 2\"/><circle cx=\"18.5\" cy=\"9.5\" r=\"3.2\" fill=\"#ae283d\"/><circle cx=\"10\" cy=\"18\" r=\"2.2\" fill=\"#22262c\"/></svg>"
  },
  {
    "id": "nordic_frost",
    "name": "北欧冰川",
    "iconName": "冰川",
    "badge": "冰川深蓝×晴空青",
    "motionTag": "冰川深蓝×晴空青",
    "tag": "北欧冰川 · 冰川深蓝×晴空青",
    "fullTag": "北欧冰川 · 冰川深蓝×晴空青",
    "icoRadius": "12px",
    "darkBg": "#000912",
    "lightBg": "#e5f4fb",
    "nativeBg": {
      "dark": "#000912",
      "light": "#e5f4fb"
    },
    "swatches": [
      "#000912",
      "#38bdf8",
      "#1ec98b",
      "#0284c7"
    ],
    "bg": "linear-gradient(150deg,#021621,#000912)",
    "bgLight": "#e5f4fb",
    "previewDark": {
      "canvas": "#000912",
      "card": "#021621",
      "border": "1px solid #38bdf842",
      "r": "12px",
      "c1": "#38bdf8",
      "c2": "#1ec98b"
    },
    "previewLight": {
      "canvas": "#e5f4fb",
      "card": "#f9fdff",
      "border": "1px solid #0284c742",
      "r": "12px",
      "c1": "#0284c7",
      "c2": "#059669"
    },
    "svg": "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 28 28\" width=\"20\" height=\"20\" fill=\"none\"><polygon points=\"14,3 24,14 14,25 4,14\" stroke=\"#89d4ef\" stroke-width=\"1.9\"/><circle cx=\"14\" cy=\"14\" r=\"3.2\" fill=\"#f6ba91\"/></svg>",
    "svgLight": "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 28 28\" width=\"20\" height=\"20\" fill=\"none\"><polygon points=\"14,3 24,14 14,25 4,14\" stroke=\"#00617d\" stroke-width=\"1.9\"/><circle cx=\"14\" cy=\"14\" r=\"3.2\" fill=\"#984615\"/></svg>"
  },
  {
    "id": "midnight_indigo",
    "name": "蓝调",
    "iconName": "蓝调",
    "badge": "蓝紫×薄荷",
    "motionTag": "蓝紫×薄荷",
    "tag": "蓝调 · 蓝紫×薄荷",
    "fullTag": "蓝调 · 蓝紫×薄荷",
    "icoRadius": "13px",
    "darkBg": "#070914",
    "lightBg": "#f3f5f8",
    "nativeBg": {
      "dark": "#070914",
      "light": "#f3f5f8"
    },
    "swatches": [
      "#070914",
      "#99adff",
      "#80ddcb",
      "#3b50be"
    ],
    "bg": "linear-gradient(150deg,#111522,#070914)",
    "bgLight": "#f3f5f8",
    "previewDark": {
      "canvas": "#070914",
      "card": "#111522",
      "border": "1px solid #99adff42",
      "r": "13px",
      "c1": "#99adff",
      "c2": "#80ddcb"
    },
    "previewLight": {
      "canvas": "#f3f5f8",
      "card": "#ffffff",
      "border": "1px solid #3b50be42",
      "r": "13px",
      "c1": "#3b50be",
      "c2": "#006b60"
    },
    "svg": "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 28 28\" width=\"20\" height=\"20\" fill=\"none\"><rect x=\"4\" y=\"4\" width=\"20\" height=\"20\" rx=\"3\" stroke=\"#99adff\" stroke-width=\"1.9\"/><rect x=\"9.5\" y=\"9.5\" width=\"9\" height=\"9\" rx=\"1.5\" fill=\"#80ddcb\"/></svg>",
    "svgLight": "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 28 28\" width=\"20\" height=\"20\" fill=\"none\"><rect x=\"4\" y=\"4\" width=\"20\" height=\"20\" rx=\"3\" stroke=\"#3b50be\" stroke-width=\"1.9\"/><rect x=\"9.5\" y=\"9.5\" width=\"9\" height=\"9\" rx=\"1.5\" fill=\"#006b60\"/></svg>"
  },
  {
    "id": "graphite_amber",
    "name": "暖陶琥珀",
    "iconName": "暖陶",
    "badge": "温润陶褐×赤陶金",
    "motionTag": "温润陶褐×赤陶金",
    "tag": "暖陶琥珀 · 温润陶褐×赤陶金",
    "fullTag": "暖陶琥珀 · 温润陶褐×赤陶金",
    "icoRadius": "11px",
    "darkBg": "#0e0602",
    "lightBg": "#fcefe1",
    "nativeBg": {
      "dark": "#0e0602",
      "light": "#fcefe1"
    },
    "swatches": [
      "#0e0602",
      "#d98334",
      "#f45b69",
      "#c2512d"
    ],
    "bg": "linear-gradient(150deg,#1c1008,#0e0602)",
    "bgLight": "#fcefe1",
    "previewDark": {
      "canvas": "#0e0602",
      "card": "#1c1008",
      "border": "1px solid #d9833442",
      "r": "11px",
      "c1": "#d98334",
      "c2": "#f45b69"
    },
    "previewLight": {
      "canvas": "#fcefe1",
      "card": "#fffcf8",
      "border": "1px solid #c2512d42",
      "r": "11px",
      "c1": "#c2512d",
      "c2": "#dc2626"
    },
    "svg": "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 28 28\" width=\"20\" height=\"20\" fill=\"none\"><rect x=\"4\" y=\"6\" width=\"20\" height=\"16\" rx=\"2.5\" stroke=\"#f8ba88\" stroke-width=\"1.8\"/><circle cx=\"10.5\" cy=\"14\" r=\"3\" stroke=\"#90cada\" stroke-width=\"1.9\"/><line x1=\"16\" y1=\"11.5\" x2=\"21\" y2=\"11.5\" stroke=\"#f8ba88\" stroke-width=\"1.8\" stroke-linecap=\"round\"/><line x1=\"16\" y1=\"16.5\" x2=\"20\" y2=\"16.5\" stroke=\"#90cada\" stroke-width=\"1.8\" stroke-linecap=\"round\"/></svg>",
    "svgLight": "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 28 28\" width=\"20\" height=\"20\" fill=\"none\"><rect x=\"4\" y=\"6\" width=\"20\" height=\"16\" rx=\"2.5\" stroke=\"#974606\" stroke-width=\"1.8\"/><circle cx=\"10.5\" cy=\"14\" r=\"3\" stroke=\"#186078\" stroke-width=\"1.9\"/><line x1=\"16\" y1=\"11.5\" x2=\"21\" y2=\"11.5\" stroke=\"#974606\" stroke-width=\"1.8\" stroke-linecap=\"round\"/><line x1=\"16\" y1=\"16.5\" x2=\"20\" y2=\"16.5\" stroke=\"#186078\" stroke-width=\"1.8\" stroke-linecap=\"round\"/></svg>"
  }
];
  const _v313FlagshipOrder = ["cyber_monolith", "neon_biosphere", "midnight_indigo", "graphite_amber", "aurora_neural", "nordic_frost", "carbon_telemetry", "nothing_mono"];
  const _v313FlagshipMeta = {"cyber_monolith": {"name": "赛博霓虹", "en": "Cyberpunk Neon", "iconName": "霓虹", "badge": "霓虹洋红×全息青", "motionTag": "霓虹洋红×全息青", "tag": "赛博霓虹 · 霓虹洋红×全息青", "fullTag": "赛博朋克 · 霓虹洋红×全息青", "bgDark": "#070614", "cardDark": "#110d28", "bgLight": "#f3effc", "cardLight": "#fcfbff", "primary": "#ff2e93", "lightPrimary": "#c81e6e", "secondary": "#00f0ff", "lightSecondary": "#0284c7", "icoBgDark": "linear-gradient(145deg,#180e33,#070614)", "icoBgLight": "linear-gradient(135deg,#ffffff,#efe7fb)", "svgDark": "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 28 28\" width=\"20\" height=\"20\" fill=\"none\"><rect x=\"4\" y=\"4\" width=\"20\" height=\"20\" rx=\"5\" stroke=\"#ff2e93\" stroke-width=\"1.9\"/><path d=\"M9 14h10M14 9v10\" stroke=\"#00f0ff\" stroke-width=\"1.9\" stroke-linecap=\"round\"/><circle cx=\"14\" cy=\"14\" r=\"2.2\" fill=\"#ff2e93\"/></svg>", "svgLight": "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 28 28\" width=\"20\" height=\"20\" fill=\"none\"><rect x=\"4\" y=\"4\" width=\"20\" height=\"20\" rx=\"5\" stroke=\"#c81e6e\" stroke-width=\"1.9\"/><path d=\"M9 14h10M14 9v10\" stroke=\"#0284c7\" stroke-width=\"1.9\" stroke-linecap=\"round\"/><circle cx=\"14\" cy=\"14\" r=\"2.2\" fill=\"#c81e6e\"/></svg>"}, "neon_biosphere": {"name": "生物荧光", "en": "Bioluminescent Abyss", "iconName": "电光", "badge": "深海电蓝×水母紫光", "motionTag": "深海电蓝×水母紫光", "tag": "生物荧光 · 深海电蓝×水母紫光", "fullTag": "深海电光 · 深海电蓝×水母紫光", "bgDark": "#040a16", "cardDark": "#0a152b", "bgLight": "#edf6fc", "cardLight": "#f8fcff", "primary": "#00e5ff", "lightPrimary": "#0369a1", "secondary": "#a855f7", "lightSecondary": "#7e22ce", "icoBgDark": "linear-gradient(145deg,#0b1c3a,#040a16)", "icoBgLight": "linear-gradient(135deg,#ffffff,#e3f2fd)", "svgDark": "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 28 28\" width=\"20\" height=\"20\" fill=\"none\"><path d=\"M6.5 14.5a7.5 7.5 0 0 1 15 0c0 1.4-1.2 2.2-2.6 2.2H9.1c-1.4 0-2.6-.8-2.6-2.2Z\" stroke=\"#00e5ff\" stroke-width=\"1.8\"/><path d=\"M10.5 17v5M14 17v6M17.5 17v5\" stroke=\"#a855f7\" stroke-width=\"1.8\" stroke-linecap=\"round\"/><circle cx=\"14\" cy=\"12\" r=\"2\" fill=\"#00e5ff\"/></svg>", "svgLight": "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 28 28\" width=\"20\" height=\"20\" fill=\"none\"><path d=\"M6.5 14.5a7.5 7.5 0 0 1 15 0c0 1.4-1.2 2.2-2.6 2.2H9.1c-1.4 0-2.6-.8-2.6-2.2Z\" stroke=\"#0369a1\" stroke-width=\"1.8\"/><path d=\"M10.5 17v5M14 17v6M17.5 17v5\" stroke=\"#7e22ce\" stroke-width=\"1.8\" stroke-linecap=\"round\"/><circle cx=\"14\" cy=\"12\" r=\"2\" fill=\"#0369a1\"/></svg>"}, "midnight_indigo": {"name": "暗黑梦幻", "en": "Dark Dreamscape", "iconName": "星梦", "badge": "暮光紫晶×星尘玫", "motionTag": "暮光紫晶×星尘玫", "tag": "暗黑梦幻 · 暮光紫晶×星尘玫", "fullTag": "暗黑幻想 · 暮光紫晶×星尘玫", "bgDark": "#0b0718", "cardDark": "#150e2b", "bgLight": "#f4effe", "cardLight": "#fcfaff", "primary": "#c06bff", "lightPrimary": "#7c3aed", "secondary": "#ff7ac6", "lightSecondary": "#db2777", "icoBgDark": "linear-gradient(145deg,#1d123b,#0b0718)", "icoBgLight": "linear-gradient(135deg,#ffffff,#efe7fd)", "svgDark": "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 28 28\" width=\"20\" height=\"20\" fill=\"none\"><path d=\"M18.5 6.5A8 8 0 1 0 21.5 18 6.4 6.4 0 0 1 18.5 6.5Z\" stroke=\"#c06bff\" stroke-width=\"1.9\" stroke-linejoin=\"round\"/><circle cx=\"19.5\" cy=\"9.5\" r=\"1.8\" fill=\"#ff7ac6\"/></svg>", "svgLight": "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 28 28\" width=\"20\" height=\"20\" fill=\"none\"><path d=\"M18.5 6.5A8 8 0 1 0 21.5 18 6.4 6.4 0 0 1 18.5 6.5Z\" stroke=\"#7c3aed\" stroke-width=\"1.9\" stroke-linejoin=\"round\"/><circle cx=\"19.5\" cy=\"9.5\" r=\"1.8\" fill=\"#db2777\"/></svg>"}, "graphite_amber": {"name": "克苏鲁深渊", "en": "Eldritch Bloodmoon", "iconName": "血月", "badge": "禁忌猩红×苍月骨金", "motionTag": "禁忌猩红×苍月骨金", "tag": "克苏鲁深渊 · 禁忌猩红×苍月骨金", "fullTag": "血月古神 · 禁忌猩红×苍月骨金", "bgDark": "#0b0608", "cardDark": "#170d11", "bgLight": "#faf0f2", "cardLight": "#fffafc", "primary": "#ff3b5c", "lightPrimary": "#be123c", "secondary": "#d4b483", "lightSecondary": "#7c5c2e", "icoBgDark": "linear-gradient(145deg,#260d15,#0b0608)", "icoBgLight": "linear-gradient(135deg,#ffffff,#f7e7ea)", "svgDark": "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 28 28\" width=\"20\" height=\"20\" fill=\"none\"><path d=\"M4.5 14C7.2 9.5 10.5 7.5 14 7.5s6.8 2 9.5 6.5c-2.7 4.5-6 6.5-9.5 6.5s-6.8-2-9.5-6.5Z\" stroke=\"#d4b483\" stroke-width=\"1.8\"/><ellipse cx=\"14\" cy=\"14\" rx=\"2.1\" ry=\"4.4\" fill=\"#ff3b5c\"/><circle cx=\"14\" cy=\"14\" r=\"0.9\" fill=\"#0b0608\"/></svg>", "svgLight": "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 28 28\" width=\"20\" height=\"20\" fill=\"none\"><path d=\"M4.5 14C7.2 9.5 10.5 7.5 14 7.5s6.8 2 9.5 6.5c-2.7 4.5-6 6.5-9.5 6.5s-6.8-2-9.5-6.5Z\" stroke=\"#7c5c2e\" stroke-width=\"1.8\"/><ellipse cx=\"14\" cy=\"14\" rx=\"2.1\" ry=\"4.4\" fill=\"#be123c\"/><circle cx=\"14\" cy=\"14\" r=\"0.9\" fill=\"#fffafc\"/></svg>"}, "aurora_neural": {"name": "液态极光", "en": "Liquid Aurora", "iconName": "极光", "badge": "极地鸢尾×冰川流光", "motionTag": "极地鸢尾×冰川流光", "tag": "液态极光 · 极地鸢尾×冰川流光", "fullTag": "极地幻彩 · 极地鸢尾×冰川流光", "bgDark": "#0c1026", "cardDark": "#141b3c", "bgLight": "#eef1fe", "cardLight": "#fafbff", "primary": "#8b7cf6", "lightPrimary": "#6d28d9", "secondary": "#38bdf8", "lightSecondary": "#0284c7", "icoBgDark": "linear-gradient(145deg,#19214a,#0c1026)", "icoBgLight": "linear-gradient(135deg,#ffffff,#e7ecfd)", "svgDark": "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 28 28\" width=\"20\" height=\"20\" fill=\"none\"><polygon points=\"14,3.5 23,8.7 23,19.3 14,24.5 5,19.3 5,8.7\" stroke=\"#8b7cf6\" stroke-width=\"1.9\"/><circle cx=\"14\" cy=\"14\" r=\"3.2\" fill=\"#38bdf8\"/></svg>", "svgLight": "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 28 28\" width=\"20\" height=\"20\" fill=\"none\"><polygon points=\"14,3.5 23,8.7 23,19.3 14,24.5 5,19.3 5,8.7\" stroke=\"#6d28d9\" stroke-width=\"1.9\"/><circle cx=\"14\" cy=\"14\" r=\"3.2\" fill=\"#0284c7\"/></svg>"}, "nordic_frost": {"name": "北欧冰川", "en": "Nordic Glacier", "iconName": "冰川", "badge": "冰川蔚蓝×薄荷微光", "motionTag": "冰川蔚蓝×薄荷微光", "tag": "北欧冰川 · 冰川蔚蓝×薄荷微光", "fullTag": "冰川通透 · 冰川蔚蓝×薄荷微光", "bgDark": "#07131e", "cardDark": "#0e2030", "bgLight": "#e8f4fb", "cardLight": "#f7fbfe", "primary": "#38bdf8", "lightPrimary": "#0284c7", "secondary": "#2dd4bf", "lightSecondary": "#0d9488", "icoBgDark": "linear-gradient(145deg,#0f273c,#07131e)", "icoBgLight": "linear-gradient(135deg,#ffffff,#e1f1fa)", "svgDark": "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 28 28\" width=\"20\" height=\"20\" fill=\"none\"><polygon points=\"14,4 24,14 14,24 4,14\" stroke=\"#38bdf8\" stroke-width=\"1.9\"/><polygon points=\"14,9.5 18.5,14 14,18.5 9.5,14\" fill=\"#2dd4bf\"/></svg>", "svgLight": "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 28 28\" width=\"20\" height=\"20\" fill=\"none\"><polygon points=\"14,4 24,14 14,24 4,14\" stroke=\"#0284c7\" stroke-width=\"1.9\"/><polygon points=\"14,9.5 18.5,14 14,18.5 9.5,14\" fill=\"#0d9488\"/></svg>"}, "carbon_telemetry": {"name": "赤焰黑曜", "en": "Obsidian Ember", "iconName": "赤焰", "badge": "火山黑曜×炽焰朱红", "motionTag": "火山黑曜×炽焰朱红", "tag": "赤焰黑曜 · 火山黑曜×炽焰朱红", "fullTag": "超跑熔岩 · 火山黑曜×炽焰朱红", "bgDark": "#0d080a", "cardDark": "#1b1014", "bgLight": "#fbf0ec", "cardLight": "#fffaf8", "primary": "#ff5a36", "lightPrimary": "#c83214", "secondary": "#f59e0b", "lightSecondary": "#b45309", "icoBgDark": "linear-gradient(145deg,#261217,#0d080a)", "icoBgLight": "linear-gradient(135deg,#ffffff,#f9eae4)", "svgDark": "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 28 28\" width=\"20\" height=\"20\" fill=\"none\"><circle cx=\"14\" cy=\"14\" r=\"9\" stroke=\"#ff5a36\" stroke-width=\"1.9\"/><path d=\"M14 14l5.2-4.2\" stroke=\"#f59e0b\" stroke-width=\"2\" stroke-linecap=\"round\"/><circle cx=\"14\" cy=\"14\" r=\"2.2\" fill=\"#ff5a36\"/></svg>", "svgLight": "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 28 28\" width=\"20\" height=\"20\" fill=\"none\"><circle cx=\"14\" cy=\"14\" r=\"9\" stroke=\"#c83214\" stroke-width=\"1.9\"/><path d=\"M14 14l5.2-4.2\" stroke=\"#b45309\" stroke-width=\"2\" stroke-linecap=\"round\"/><circle cx=\"14\" cy=\"14\" r=\"2.2\" fill=\"#c83214\"/></svg>"}, "nothing_mono": {"name": "极净素影", "en": "Nothing Mono", "iconName": "素影", "badge": "纯粹石墨×精工红点", "motionTag": "纯粹石墨×精工红点", "tag": "极净素影 · 纯粹石墨×精工红点", "fullTag": "包豪斯极简 · 纯粹石墨×精工红点", "bgDark": "#080808", "cardDark": "#141416", "bgLight": "#f4f5f7", "cardLight": "#ffffff", "primary": "#f1f5f9", "lightPrimary": "#0f172a", "secondary": "#f43f5e", "lightSecondary": "#e11d48", "icoBgDark": "linear-gradient(145deg,#1c1c1f,#080808)", "icoBgLight": "linear-gradient(135deg,#ffffff,#eaedf2)", "svgDark": "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 28 28\" width=\"20\" height=\"20\" fill=\"none\"><rect x=\"4.5\" y=\"4.5\" width=\"19\" height=\"19\" rx=\"4.5\" stroke=\"#f1f5f9\" stroke-width=\"1.8\"/><circle cx=\"10.5\" cy=\"10.5\" r=\"1.8\" fill=\"#f1f5f9\"/><circle cx=\"17.5\" cy=\"10.5\" r=\"2.2\" fill=\"#f43f5e\"/><circle cx=\"10.5\" cy=\"17.5\" r=\"1.8\" fill=\"#f1f5f9\"/><circle cx=\"17.5\" cy=\"17.5\" r=\"1.8\" fill=\"#f1f5f9\"/></svg>", "svgLight": "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 28 28\" width=\"20\" height=\"20\" fill=\"none\"><rect x=\"4.5\" y=\"4.5\" width=\"19\" height=\"19\" rx=\"4.5\" stroke=\"#0f172a\" stroke-width=\"1.8\"/><circle cx=\"10.5\" cy=\"10.5\" r=\"1.8\" fill=\"#0f172a\"/><circle cx=\"17.5\" cy=\"10.5\" r=\"2.2\" fill=\"#e11d48\"/><circle cx=\"10.5\" cy=\"17.5\" r=\"1.8\" fill=\"#0f172a\"/><circle cx=\"17.5\" cy=\"17.5\" r=\"1.8\" fill=\"#0f172a\"/></svg>"}};
  const _v313KeptSkins = new Set(_v313FlagshipOrder);
  for (let _i = V91_THEMES.length - 1; _i >= 0; _i--) {
    const _t = V91_THEMES[_i];
    if (!_v313KeptSkins.has(_t.id)) { V91_THEMES.splice(_i, 1); continue; }
    const _m = _v313FlagshipMeta[_t.id];
    if (_m) {
      _t.name = _m.name;
      _t.en = _m.en;
      _t.iconName = _m.iconName;
      _t.badge = _m.badge;
      _t.motionTag = _m.motionTag;
      _t.tag = _m.tag;
      _t.fullTag = _m.fullTag;
      _t.darkBg = _m.bgDark;
      _t.lightBg = _m.bgLight;
      _t.nativeBg = { dark: _m.bgDark, light: _m.bgLight };
      _t.swatches = [_m.bgDark, _m.primary, _m.secondary, _m.lightPrimary];
      _t.swatchesLight = [_m.bgLight, _m.lightPrimary, _m.lightSecondary, _m.primary];
      _t.bg = _m.icoBgDark;
      _t.bgLight = _m.icoBgLight;
      _t.svg = _m.svgDark;
      _t.svgLight = _m.svgLight;
      _t.previewDark = { canvas: _m.bgDark, card: _m.cardDark, border: "1px solid " + _m.primary + "42", r: _t.icoRadius || "14px", c1: _m.primary, c2: _m.secondary };
      _t.previewLight = { canvas: _m.bgLight, card: _m.cardLight, border: "1px solid " + _m.lightPrimary + "42", r: _t.icoRadius || "14px", c1: _m.lightPrimary, c2: _m.lightSecondary };
    }
  }
  V91_THEMES.sort((a, b) => _v313FlagshipOrder.indexOf(a.id) - _v313FlagshipOrder.indexOf(b.id));
  window.V91_SCHEMES = V91_THEMES;

  let _v184SwitchTimer = null;
  let _v184StaggerClearTimer = null;
  let _v184StaggerLastPage = null;
  let _v184StaggerLastAt = 0;
  function triggerV184Stagger(rootEl) {
    if (typeof document === "undefined") return;
    const pageEl = rootEl || document.querySelector("section.page:not([hidden])") || document.querySelector(".view.active, .tab-pane.active, main, .main-content");
    if (!pageEl) return;
    const now = Date.now();
    if (!rootEl && pageEl === _v184StaggerLastPage && (now - _v184StaggerLastAt) < 120) return;
    _v184StaggerLastPage = pageEl;
    _v184StaggerLastAt = now;
    const candidates = Array.from(pageEl.querySelectorAll(".card, .kpi-card, .v15-card, .v15-hero-card, .v15-pos-card")).filter((el) => {
      if (!el || el.hidden || el.closest("[hidden]")) return false;
      if (el.offsetParent !== null) return true;
      try { return getComputedStyle(el).display !== "none"; } catch (_) { return true; }
    });
    const items = candidates.slice(0, 6);
    if (!items.length) return;
    if (_v184StaggerClearTimer) {
      clearTimeout(_v184StaggerClearTimer);
      _v184StaggerClearTimer = null;
    }
    document.querySelectorAll(".v184-stagger-enter").forEach((el) => el.classList.remove("v184-stagger-enter"));
    items.forEach((el, idx) => {
      el.style.setProperty("--stagger-i", String(idx));
    });
    void pageEl.offsetWidth;
    items.forEach((el) => {
      el.classList.add("v184-stagger-enter");
    });
    _v184StaggerClearTimer = setTimeout(() => {
      document.querySelectorAll(".v184-stagger-enter").forEach((el) => el.classList.remove("v184-stagger-enter"));
      _v184StaggerClearTimer = null;
    }, 540);
  }
  window.triggerV184Stagger = triggerV184Stagger;
  if (typeof window !== "undefined" && typeof document !== "undefined" && !window.__v184StaggerListenersBound) {
    window.__v184StaggerListenersBound = true;
    document.addEventListener("click", (ev) => {
      const nav = ev && ev.target && typeof ev.target.closest === "function" ? ev.target.closest(".nav-item") : null;
      if (!nav) return;
      requestAnimationFrame(() => requestAnimationFrame(() => triggerV184Stagger()));
    });
    window.addEventListener("haozi:pagechange", () => {
      requestAnimationFrame(() => triggerV184Stagger());
    });
    window.addEventListener("hashchange", () => {
      requestAnimationFrame(() => triggerV184Stagger());
    });
  }

  function applyV91Scheme(id, silent, opts) {
    const V91_LEGACY_SKIN_MAP = { swiss_bauhaus: "nothing_mono", champagne_horology: "carbon_telemetry", jade_porcelain: "neon_biosphere", obsidian_glass: "carbon_telemetry", titanium_synth: "nordic_frost" };
    if (V91_LEGACY_SKIN_MAP[id]) { id = V91_LEGACY_SKIN_MAP[id]; try { localStorage.setItem("hz_v91_scheme", id); } catch (_) {} }
    const previewOnly = Boolean(opts && opts.previewOnly);
    const t = V91_THEMES.find((x) => x.id === id) || V91_THEMES[0];
    if (!silent || previewOnly) {
      if (typeof triggerV91ThemeTransition === "function") triggerV91ThemeTransition();
    }
    if (!silent && !previewOnly) {
      if (_v184SwitchTimer) { clearTimeout(_v184SwitchTimer); _v184SwitchTimer = null; }
      document.documentElement.dataset.v184Switching = "1";
      _v184SwitchTimer = setTimeout(() => {
        delete document.documentElement.dataset.v184Switching;
        _v184SwitchTimer = null;
      }, 340);
    }
    document.documentElement.dataset.v91Scheme = t.id;
    if (window.HaoziChroma && typeof window.HaoziChroma.syncFromDom === "function") { try { window.HaoziChroma.syncFromDom(true); } catch (_) {} }
    queueMicrotask(()=>window.dispatchEvent(new Event("lens-palette")));
    const _syncBgLt = document.documentElement.dataset.theme === "light";
    const _syncBgOled = document.documentElement.dataset.oled === "1";
    document.documentElement.style.backgroundColor = (!_syncBgLt && _syncBgOled) ? "#000000" : (_syncBgLt ? (t.lightBg || "#F3F5F9") : (t.darkBg || "#07090E"));
    document.documentElement.style.colorScheme = _syncBgLt ? "light" : "dark";
    const ico = document.getElementById("v91BrandIcon");
    const _isLightNow = document.documentElement.dataset.theme === "light";
    const _useBg = (_isLightNow && t.bgLight) ? t.bgLight : t.bg;
    const _useSvg = (_isLightNow && t.svgLight) ? t.svgLight : t.svg;
    if (ico) { ico.style.background = _useBg; ico.innerHTML = _useSvg; ico.title = `当前联动图标：${t.iconName || t.name}（${_isLightNow ? "日间" : "夜间"}）`; }
    if (previewOnly) {
      clearChartColorsCache();
      return;
    }
    try { localStorage.setItem("hz_v91_scheme", t.id); } catch (_) {}
    if (!silent && !previewOnly && !(opts && opts.fromSync)) {
      const _wMeta = { scheme: t.id, theme: document.documentElement.dataset.theme || localStorage.getItem("hz_theme") || "dark", updated_at: Date.now(), explicit: true, source: "Windows" };
      try { localStorage.setItem("hz_v2022_skin_meta", JSON.stringify(_wMeta)); } catch (_) {}
      try { window.dispatchEvent(new CustomEvent("haozi:win-skin-changed", { detail: _wMeta })); } catch (_) {}
    }
    const fav = document.querySelector('link[rel="icon"]');
    if (fav) {
      try { fav.href = "data:image/svg+xml," + encodeURIComponent(_useSvg); } catch (_) {}
    }
    const pop = document.getElementById("v91ThemePopover");
    if (pop) {
      pop.querySelectorAll(".v91-topt").forEach((b) => {
        const isAct = b.dataset.v91Id === t.id;
        b.classList.toggle("active", isAct);
        b.setAttribute("aria-pressed", isAct ? "true" : "false");
      });
    }
    const drawerGrid = document.getElementById("palettePickerDrawer");
    if (drawerGrid) {
      drawerGrid.querySelectorAll("[data-v91-scheme-pick]").forEach((b) => {
        const isAct = b.dataset.v91SchemePick === t.id;
        b.classList.toggle("active", isAct);
        b.setAttribute("aria-checked", isAct ? "true" : "false");
      });
    }
    if (typeof clearChartColorsCache === "function") clearChartColorsCache();
    if (!silent && typeof rerenderVisibleCharts === "function") rerenderVisibleCharts();
    if (!silent && typeof toast === "function") toast("已切换外观主题", `${t.name} · 联动图标：${t.iconName || t.name}`, "ok", 2800);
  }

  function ensureV17OledStyles() {
    if (typeof document === "undefined" || !document.head || document.getElementById("v17OledStyles")) return;
    const st = document.createElement("style");
    st.id = "v17OledStyles";
    st.textContent = `
      :root[data-oled="1"]:not([data-theme="light"]) { --bg: #000000; --bg-0: #000000; --canvas: #000000; --panel: #07080a; --panel-2: #0f1116; --surface: #07080a; --card: #07080a; --line: rgba(255,255,255,0.12); }
      :root[data-oled="1"]:not([data-theme="light"]) body { background-color: #000000 !important; }
      .v91-oled-row { grid-column: 1 / -1; margin: 2px 0 4px; }
      .v91-oled-btn { width: 100%; display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 7px 10px; border-radius: 9px; border: 1px solid var(--line, rgba(255,255,255,.14)); background: var(--panel-2, rgba(255,255,255,.04)); color: var(--text, #e2e8f0); font-size: 12px; font-weight: 600; cursor: pointer; }
      .v91-oled-btn.active { border-color: var(--accent, #3b82f6); background: color-mix(in srgb, var(--accent, #3b82f6) 16%, #000000); }
      .v91-oled-state { font-size: 12px; opacity: .82; }
    `;
    try { document.head.appendChild(st); } catch (_) {}
  }

  function applyV17Oled(enabled, silent) {
    ensureV17OledStyles();
    const on = Boolean(enabled);
    document.documentElement.dataset.oled = on ? "1" : "0";
    document.documentElement.classList.toggle("v1020-oled-black", on);
    if (window.HaoziChroma && typeof window.HaoziChroma.syncFromDom === "function") { try { window.HaoziChroma.syncFromDom(true); } catch (_) {} }
    const _oledLt = document.documentElement.dataset.theme === "light";
    const _oledCur = V91_THEMES.find((x) => x.id === document.documentElement.dataset.v91Scheme) || V91_THEMES[0];
    document.documentElement.style.backgroundColor = (!_oledLt && on) ? "#000000" : (_oledLt ? (_oledCur.lightBg || "#F3F5F9") : (_oledCur.darkBg || "#07090E"));
    try { localStorage.setItem("hz_win_oled", on ? "1" : "0"); } catch (_) {}
    const oledBtn = document.getElementById("v91OledToggleBtn");
    if (oledBtn) {
      oledBtn.classList.toggle("active", on);
      oledBtn.setAttribute("aria-pressed", on ? "true" : "false");
      const stEl = oledBtn.querySelector(".v91-oled-state");
      if (stEl) stEl.textContent = on ? "已开启" : "已关闭";
    }
    if (typeof clearChartColorsCache === "function") clearChartColorsCache();
    if (!silent && typeof rerenderVisibleCharts === "function") rerenderVisibleCharts();
    if (!silent && typeof toast === "function") toast("OLED 纯黑模式", on ? "已切换为 OLED 纯黑省电画布" : "已恢复默认暗色画布", "ok", 2400);
  }

  function initV91ThemeDock() {
    ensureV17OledStyles();
    const btn = document.getElementById("v91ThemePickerBtn");
    const pop = document.getElementById("v91ThemePopover");
    let confirmedScheme = "cyber_monolith";
    let isPreviewing = false;
    let savedOled = false;
    try { confirmedScheme = localStorage.getItem("hz_v91_scheme") || "cyber_monolith"; } catch (_) {}
    try { savedOled = localStorage.getItem("hz_win_oled") === "1"; } catch (_) {}

    const positionPopover = () => {
      if (!btn || !pop || pop.hidden) return;
      const rect = btn.getBoundingClientRect();
      const popW = pop.offsetWidth || 348;
      const popH = pop.offsetHeight || 320;
      const left = Math.max(12, Math.min(rect.right - popW, window.innerWidth - popW - 12));
      const top = Math.max(12, Math.min(rect.bottom + 8, window.innerHeight - popH - 12));
      pop.style.left = `${Math.round(left)}px`;
      pop.style.top = `${Math.round(top)}px`;
      pop.style.right = "auto";
    };

    if (pop && pop.parentElement !== document.body) {
      document.body.appendChild(pop);
    }

    const setPopoverOpen = (open) => {
      if (!pop) return;
      const topbar = document.querySelector(".topbar");
      if (topbar) topbar.classList.toggle("is-popover-open", Boolean(open));
      pop.hidden = !open;
      if (btn) btn.setAttribute("aria-expanded", open ? "true" : "false");
      if (open) {
        if (typeof window.__hzCloseTopMorePop === "function") window.__hzCloseTopMorePop();
        try { confirmedScheme = localStorage.getItem("hz_v91_scheme") || confirmedScheme; } catch (_) {}
        syncV91ThemeModeButtons(document.documentElement.dataset.theme || "dark");
        positionPopover();
      } else if (isPreviewing) {
        isPreviewing = false;
        applyV91Scheme(confirmedScheme, true, { previewOnly: true });
      }
    };
    window.__v91CloseThemePopover = () => setPopoverOpen(false);

    if (pop) {
      pop.innerHTML =
        `<div class="v91-pop-head"><span class="v91-pop-title">精选主题（${V91_THEMES.length}套）</span><span class="v91-pop-hint">悬停预览 · 点击锁定</span></div>` +
        `<div class="v91-wmode-row"><button type="button" class="v91-wmode-btn" data-v91-wmode="dark">夜间模式</button><button type="button" class="v91-wmode-btn" data-v91-wmode="light">日间模式</button></div>` +
        `<div class="v91-oled-row"><button type="button" class="v91-oled-btn" id="v91OledToggleBtn" data-v91-oled="toggle" aria-pressed="false"><span>OLED 纯黑模式</span><span class="v91-oled-state">已关闭</span></button></div>` +
        V91_THEMES.map((t) => {
          const isLt = document.documentElement.dataset.theme === "light";
          const icoBg = (isLt && t.bgLight) ? t.bgLight : t.bg;
          const icoSvg = (isLt && t.svgLight) ? t.svgLight : t.svg;
          return `
        <button type="button" class="v91-topt" data-v91-id="${t.id}" aria-pressed="false" title="${t.tag || t.badge || "外观主题"}">
          <span class="v91-topt-top">
            <span class="v91-topt-ico" style="background:${icoBg};border-radius:${t.icoRadius || "6px"}">${icoSvg}</span>
            <span class="v91-topt-meta"><span class="v91-topt-name">${t.name}</span><span class="v91-topt-badge" title="${t.tag || t.badge || "外观主题"}">${t.badge || String(t.tag || "外观主题").split("·")[0].trim()}</span></span>
          </span>
          <span class="v91-swatches" title="夜底 / 夜主色 / 夜撞色 / 日主色">${t.swatches.map((c) => `<i style="background:${c};box-shadow:inset 0 0 0 0.5px rgba(128,128,128,0.28)"></i>`).join("")}</span>
        </button>`;
        }).join("");

      const syncPopSkinIcons = () => {
        const isLt = document.documentElement.dataset.theme === "light";
        pop.querySelectorAll(".v91-topt[data-v91-id]").forEach((el) => {
          const item = V91_THEMES.find((x) => x.id === el.dataset.v91Id);
          const icoEl = el.querySelector(".v91-topt-ico");
          if (item && icoEl) {
            icoEl.style.background = (isLt && item.bgLight) ? item.bgLight : item.bg;
            icoEl.innerHTML = (isLt && item.svgLight) ? item.svgLight : item.svg;
          }
        });
      };

      pop.querySelectorAll(".v91-topt").forEach((optBtn) => {
        optBtn.addEventListener("pointerenter", () => {
          const id = optBtn.dataset.v91Id;
          if (!id || id === document.documentElement.dataset.v91Scheme) return;
          isPreviewing = true;
          applyV91Scheme(id, true, { previewOnly: true });
        });
      });

      pop.addEventListener("pointerleave", () => {
        if (!isPreviewing) return;
        isPreviewing = false;
        applyV91Scheme(confirmedScheme, true, { previewOnly: true });
      });

      pop.addEventListener("click", (e) => {
        const ob = e.target.closest("button[data-v91-oled]");
        if (ob) {
          const nextOled = document.documentElement.dataset.oled !== "1";
          applyV17Oled(nextOled, false);
          return;
        }
        const mb = e.target.closest("button[data-v91-wmode]");
        if (mb && typeof applyTheme === "function") {
          const nextMode = mb.dataset.v91Wmode === "light" ? "light" : "dark";
          applyTheme(nextMode);
          syncV91ThemeModeButtons(nextMode);
          syncPopSkinIcons();
          try {
            const _meta = {
              scheme: document.documentElement.dataset.v91Scheme || localStorage.getItem("hz_v91_scheme") || "cyber_monolith",
              theme: nextMode,
              updated_at: Date.now(),
              explicit: true,
              source: "Windows",
            };
            localStorage.setItem("hz_v2022_skin_meta", JSON.stringify(_meta));
            window.dispatchEvent(new CustomEvent("haozi:win-skin-changed", { detail: _meta }));
          } catch (_) {}
          return;
        }
        const b = e.target.closest("button[data-v91-id]");
        if (!b) return;
        confirmedScheme = b.dataset.v91Id;
        isPreviewing = false;
        applyV91Scheme(confirmedScheme, false);
      });

      document.addEventListener("keydown", (e) => {
        if (e.key === "Escape" && !pop.hidden) {
          if (document.activeElement?.tagName === "SELECT") return;
          if (document.querySelector(".v1070-modal-backdrop") || (document.getElementById("modalRoot") && !document.getElementById("modalRoot").hidden)) return;
          setPopoverOpen(false);
          e.stopImmediatePropagation();
        }
      });
      window.addEventListener("resize", debounce(() => { if (!pop.hidden) positionPopover(); }, 100));
    }
    if (btn && pop) {
      btn.addEventListener("click", (e) => { e.stopPropagation(); setPopoverOpen(pop.hidden); });
      document.addEventListener("click", (e) => { if (!pop.hidden && !pop.contains(e.target) && !btn.contains(e.target)) setPopoverOpen(false); });
    }
    applyV91Scheme(confirmedScheme, true);
    syncV91ThemeModeButtons(document.documentElement.dataset.theme || "dark");
    applyV17Oled(savedOled, true);
  }
  window.applyV91Scheme = applyV91Scheme;
  window.applyV17Oled = applyV17Oled;
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", initV91ThemeDock);
  else initV91ThemeDock();

})();


/* ==========================================================================
   v18.5.0 WinUI 3 Fluent Desktop: Ctrl+K Command Palette, Shortcuts,
   Native Context Menu & Win11 DWM Titlebar Theme Sync
   ========================================================================== */
function initV182FluentDesktop() {
  if (window.__v182FluentDesktopInited) return;
  window.__v182FluentDesktopInited = true;

  const esc = (s) => String(s == null ? "" : s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

  const isEditableTarget = (el) => {
    if (!el) return false;
    const tag = (el.tagName || "").toUpperCase();
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
    if (el.isContentEditable) return true;
    return false;
  };

  const bareCodeOf = (secid) => {
    const s = String(secid || "").trim();
    const idx = s.indexOf(".");
    return idx >= 0 ? s.slice(idx + 1) : s;
  };

  const notify = (title, msg, type) => {
    try {
      if (typeof window.toast === "function") {
        window.toast(title, msg, type || "ok", 2220);
        return;
      }
    } catch (_) {}
  };

  const jumpToStock = (secid) => {
    const sid = String(secid || "").trim();
    if (!sid) return;
    try {
      if (window.HaoziV15UI && typeof window.HaoziV15UI.jumpToQuote === "function") {
        window.HaoziV15UI.jumpToQuote(sid);
        return;
      }
    } catch (_) {}
    const navBtn = document.getElementById("navAnalysisBtn");
    if (navBtn) navBtn.click();
    if (typeof window.__haoziSelectSymbol === "function") {
      window.__haoziSelectSymbol(sid);
    } else if (typeof window.selectSecurity === "function") {
      window.selectSecurity(sid);
    }
  };

  const copyTextSafe = (text) => {
    const val = String(text || "").trim();
    if (!val) return;
    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      navigator.clipboard.writeText(val)
        .then(() => notify("已复制代码", val, "ok"))
        .catch(() => fallbackCopy(val));
      return;
    }
    fallbackCopy(val);
  };

  const fallbackCopy = (val) => {
    try {
      const ta = document.createElement("textarea");
      ta.value = val;
      ta.setAttribute("readonly", "");
      ta.style.position = "fixed";
      ta.style.left = "-9999px";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      ta.remove();
      notify("已复制代码", val, "ok");
    } catch (_) {
      notify("复制失败", "请手动选中代码复制", "warn");
    }
  };

  /* ---------- 1. Win11 Native DWM Titlebar Theme Sync ---------- */
  let _dwmSyncTimer = null;
  let _lastSentDark = null;

  const postWin11Theme = (isDark, force) => {
    const darkBool = Boolean(isDark);
    if (!force && _lastSentDark === darkBool) return;
    _lastSentDark = darkBool;
    try {
      if (typeof window.apiWithCsrf === "function") {
        window.apiWithCsrf("/api/ui/window_theme", {
          method: "POST",
          body: JSON.stringify({ dark: darkBool }),
        }).catch(() => {});
      } else {
        fetch("/api/ui/window_theme", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ dark: darkBool }),
          credentials: "same-origin",
          keepalive: false,
        }).catch(() => {});
      }
    } catch (_) {}
  };

  const scheduleWin11ThemeSync = (delayMs, force) => {
    if (_dwmSyncTimer) clearTimeout(_dwmSyncTimer);
    _dwmSyncTimer = setTimeout(() => {
      _dwmSyncTimer = null;
      const isDark = document.documentElement.dataset.theme !== "light";
      postWin11Theme(isDark, force);
    }, typeof delayMs === "number" ? delayMs : 150);
  };

  try {
    const themeMo = new MutationObserver((mutations) => {
      for (const m of mutations) {
        if (m.type === "attributes" && m.attributeName === "data-theme") {
          scheduleWin11ThemeSync(120, false);
          break;
        }
      }
    });
    themeMo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  } catch (_) {}
  scheduleWin11ThemeSync(350, true);

  /* ---------- 2. Topbar Compact ⌘K Entry Button ---------- */
  const mountTopbarCmdButton = () => {
    const _oldCmd = document.getElementById("v182CmdBtn");
    if (_oldCmd && _oldCmd.parentNode) _oldCmd.parentNode.removeChild(_oldCmd);
    return;
    if (document.getElementById("v182CmdBtn")) return;
    const actions = document.querySelector(".topbar-actions");
    if (!actions) return;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.id = "v182CmdBtn";
    btn.className = "v182-cmd-trigger";
    btn.title = "打开全局命令面板 (Ctrl+K / ⌘K)";
    btn.setAttribute("aria-label", "打开全局命令面板");
    const _isMacOs = typeof navigator !== "undefined" && /Mac|iPhone|iPad|iPod/i.test(String(navigator.platform || navigator.userAgent || ""));
    btn.innerHTML = `<span class="v182-cmd-trigger-label">命令</span><kbd class="v182-cmd-kbd">${_isMacOs ? "⌘K" : "Ctrl+K"}</kbd>`;
    btn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      openPalette();
    });
    const refreshBtn = document.getElementById("refreshBtn");
    if (refreshBtn && refreshBtn.parentElement === actions) {
      actions.insertBefore(btn, refreshBtn);
    } else {
      actions.prepend(btn);
    }
  };
  mountTopbarCmdButton();

  /* ---------- 3. Global Ctrl+K / ⌘K Fluent Command Palette ---------- */
  let paletteEl = null;
  let paletteInput = null;
  let paletteList = null;
  let paletteItems = [];
  let activeIndex = 0;
  let prevFocusEl = null;

  const readWatchlistEntries = () => {
    const out = [];
    const seen = new Set();
    document.querySelectorAll("#watchlist .watch-item[data-secid], .watch-item[data-secid]").forEach((node) => {
      const secid = String(node.dataset.secid || "").trim();
      if (!secid || seen.has(secid)) return;
      seen.add(secid);
      const nameEl = node.querySelector(".watch-name em") || node.querySelector(".watch-name");
      const rawName = (nameEl ? nameEl.textContent : "").replace(/\s+/g, " ").trim();
      const priceTxt = (node.querySelector(".watch-price")?.textContent || "").trim();
      const pctTxt = (node.querySelector(".watch-pct")?.textContent || "").trim();
      const code = bareCodeOf(secid);
      out.push({
        secid,
        code,
        name: rawName || code,
        priceTxt,
        pctTxt,
      });
    });
    return out;
  };

  const buildCommandCatalog = () => {
    const isLight = document.documentElement.dataset.theme === "light";
    const isOled = document.documentElement.dataset.oled === "1";
    const isFocus = document.documentElement.dataset.focus === "1";
    const curScheme = document.documentElement.dataset.v91Scheme || "";
    const cmds = [];

    // 1. Navigation
    cmds.push(
      {
        id: "nav-today",
        group: "导航直达",
        icon: "◎",
        title: "今日建议",
        subtitle: "切换到今日操作建议与持仓概览",
        shortcut: "Alt+1",
        keywords: "today autopilot 今日 建议 信号 驾驶舱 alt1",
        run: () => document.getElementById("navAutopilotBtn")?.click(),
      },
      {
        id: "nav-analysis",
        group: "导航直达",
        icon: "◈",
        title: "行情分析",
        subtitle: "切换到 K 线图表与个股深度量化分析",
        shortcut: "Alt+2",
        keywords: "analysis quote chart 行情 分析 k线 个股 alt2",
        run: () => document.getElementById("navAnalysisBtn")?.click(),
      },
      {
        id: "nav-holdings",
        group: "导航直达",
        icon: "◉",
        title: "我的持仓",
        subtitle: "切换到实盘持仓、止损灯与收益归因",
        shortcut: "Alt+3",
        keywords: "monitor holdings portfolio 持仓 账户 止损 alt3",
        run: () => document.getElementById("navMonitorBtn")?.click(),
      }
    );

    // 2. Quick Actions
    cmds.push(
      {
        id: "act-theme-mode",
        group: "快捷操作",
        icon: isLight ? "☾" : "☀",
        title: "切深色 / 浅色模式",
        subtitle: isLight ? "当前为浅色模式，点击切换深色模式" : "当前为深色模式，点击切换浅色模式",
        shortcut: "",
        keywords: "theme dark light 深色 浅色 明暗 模式 主题",
        run: () => {
          const tb = document.getElementById("themeBtn");
          if (tb) tb.click();
          else {
            document.documentElement.dataset.theme = isLight ? "dark" : "light";
            scheduleWin11ThemeSync(80, false);
          }
        },
      },
      {
        id: "act-oled",
        group: "快捷操作",
        icon: "●",
        title: "切换 OLED 纯黑",
        subtitle: isOled ? "当前已开启 OLED 纯黑，点击恢复默认暗色画布" : "开启 OLED 纯黑省电深邃画布",
        shortcut: isOled ? "已开启" : "",
        keywords: "oled black 纯黑 省电 暗黑",
        run: () => {
          if (typeof window.applyV17Oled === "function") {
            window.applyV17Oled(!isOled, false);
          } else {
            document.documentElement.dataset.oled = isOled ? "0" : "1";
          }
        },
      },
      {
        id: "act-focus",
        group: "快捷操作",
        icon: "⤢",
        title: "切换专注看盘",
        subtitle: isFocus ? "当前为全宽专注模式，点击恢复侧栏" : "隐藏侧栏进入全宽专注看盘视图",
        shortcut: isFocus ? "已开启" : "",
        keywords: "focus zen 专注 看盘 全宽 侧栏",
        run: () => {
          const fb = document.getElementById("v114FocusBtn");
          if (fb) fb.click();
          else document.documentElement.dataset.focus = isFocus ? "0" : "1";
        },
      },
      {
        id: "act-quick-trade",
        group: "快捷操作",
        icon: "＋",
        title: "打开快速记买卖",
        subtitle: "快速记录一笔实盘买入或卖出成交",
        shortcut: "",
        keywords: "trade buy sell 记买卖 成交 买入 卖出 账本",
        run: () => {
          if (window.HaoziV15UI && typeof window.HaoziV15UI.openQuickTradeModal === "function") {
            window.HaoziV15UI.openQuickTradeModal({ side: "buy" });
          } else {
            document.getElementById("myTradesBtn")?.click();
          }
        },
      },
      {
        id: "act-refresh",
        group: "快捷操作",
        icon: "↻",
        title: "刷新当前行情",
        subtitle: "立即刷新实时行情、今日建议与持仓数据",
        shortcut: "",
        keywords: "refresh reload 刷新 行情 更新",
        run: () => {
          const rb = document.getElementById("refreshBtn");
          if (rb) rb.click();
          if (window.HaoziV15UI && typeof window.HaoziV15UI.refreshAll === "function") {
            try { window.HaoziV15UI.refreshAll(); } catch (_) {}
          }
        },
      }
    );

    // 3. 10 Flagship Skins from window.V91_SCHEMES
    const schemes = Array.isArray(window.V91_SCHEMES) ? window.V91_SCHEMES : [];
    schemes.forEach((s) => {
      if (!s || !s.id) return;
      const swatch = Array.isArray(s.swatches) && s.swatches[1] ? s.swatches[1] : "var(--accent)";
      const isCur = curScheme === s.id;
      cmds.push({
        id: `skin-${s.id}`,
        group: "外观主题切换",
        swatch,
        title: s.name || s.id,
        subtitle: s.tag || s.badge || "切换界面配色主题",
        shortcut: isCur ? "当前" : "",
        keywords: `skin theme 皮肤 配色 ${s.id} ${s.name || ""} ${s.badge || ""} ${s.tag || ""}`,
        run: () => {
          if (typeof window.applyV91Scheme === "function") {
            window.applyV91Scheme(s.id, false);
          } else {
            const pick = document.querySelector(`button[data-v91-id="${s.id}"], button[data-v91-scheme-pick="${s.id}"]`);
            if (pick) pick.click();
          }
        },
      });
    });

    // 4. Watchlist Fast Jump
    const wl = readWatchlistEntries();
    wl.forEach((w) => {
      const subParts = [w.code];
      if (w.priceTxt) subParts.push(w.priceTxt);
      if (w.pctTxt) subParts.push(w.pctTxt);
      cmds.push({
        id: `wl-${w.secid}`,
        group: "自选股直达",
        icon: "★",
        title: w.name,
        subtitle: subParts.join(" · "),
        shortcut: w.code,
        keywords: `watch stock 自选 股票 行情 ${w.secid} ${w.code} ${w.name}`,
        run: () => jumpToStock(w.secid),
      });
    });

    return cmds;
  };

  const fuzzyScore = (query, item) => {
    const q = String(query || "").trim().toLowerCase();
    if (!q) return 1;
    const title = String(item.title || "").toLowerCase();
    const sub = String(item.subtitle || "").toLowerCase();
    const kw = String(item.keywords || "").toLowerCase();
    const hay = `${title} ${sub} ${kw}`;

    if (title === q) return 120;
    if (title.startsWith(q)) return 100;
    if (title.includes(q)) return 85;
    if (sub.includes(q)) return 70;
    if (kw.includes(q)) return 55;

    // Multi-token match
    const tokens = q.split(/\s+/).filter(Boolean);
    if (tokens.length > 1 && tokens.every((tk) => hay.includes(tk))) {
      return 65;
    }

    // Subsequence fuzzy match
    let qi = 0;
    for (let i = 0; i < hay.length && qi < q.length; i++) {
      if (hay[i] === q[qi]) qi++;
    }
    return qi === q.length ? 30 : 0;
  };

  const ensurePaletteDom = () => {
    if (paletteEl && paletteEl.isConnected) return paletteEl;
    const wrap = document.createElement("div");
    wrap.id = "v182CmdPalette";
    wrap.className = "v182-cmd-backdrop";
    wrap.hidden = true;
    wrap.setAttribute("role", "dialog");
    wrap.setAttribute("aria-modal", "true");
    wrap.setAttribute("aria-label", "全局命令面板");
    wrap.innerHTML = `
      <div class="v182-cmd-panel">
        <div class="v182-cmd-head">
          <span class="v182-cmd-search-ico" aria-hidden="true">⌕</span>
          <input id="v182CmdInput" class="v182-cmd-input" type="text" autocomplete="off" spellcheck="false" placeholder="搜索命令、切换皮肤、或输入自选股代码/名称…" aria-label="搜索命令或自选股">
          <kbd class="v182-cmd-kbd">Esc</kbd>
        </div>
        <div id="v182CmdList" class="v182-cmd-list" role="listbox" aria-label="命令列表"></div>
        <div class="v182-cmd-foot">
          <span><kbd>↑</kbd><kbd>↓</kbd> 选择</span>
          <span><kbd>Enter</kbd> 执行</span>
          <span><kbd>Alt+1/2/3</kbd> 快速切页</span>
        </div>
      </div>
    `;
    document.body.appendChild(wrap);
    paletteEl = wrap;
    paletteInput = wrap.querySelector("#v182CmdInput");
    paletteList = wrap.querySelector("#v182CmdList");

    wrap.addEventListener("mousedown", (e) => {
      if (e.target === wrap) closePalette();
    });

    paletteInput.addEventListener("input", () => {
      activeIndex = 0;
      renderPaletteList(paletteInput.value);
    });

    paletteInput.addEventListener("keydown", (e) => {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        if (paletteItems.length) {
          activeIndex = (activeIndex + 1) % paletteItems.length;
          syncPaletteSelection();
        }
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        if (paletteItems.length) {
          activeIndex = (activeIndex - 1 + paletteItems.length) % paletteItems.length;
          syncPaletteSelection();
        }
      } else if (e.key === "Enter") {
        e.preventDefault();
        executePaletteIndex(activeIndex);
      } else if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        closePalette();
      }
    });

    paletteList.addEventListener("mousemove", (e) => {
      const row = e.target.closest(".v182-cmd-item[data-idx]");
      if (!row) return;
      const idx = Number(row.dataset.idx);
      if (Number.isFinite(idx) && idx !== activeIndex) {
        activeIndex = idx;
        syncPaletteSelection(false);
      }
    });

    paletteList.addEventListener("click", (e) => {
      const row = e.target.closest(".v182-cmd-item[data-idx]");
      if (!row) return;
      const idx = Number(row.dataset.idx);
      if (Number.isFinite(idx)) executePaletteIndex(idx);
    });

    return wrap;
  };

  let _cachedCatalog = [];

  const renderPaletteList = (query) => {
    if (!paletteList) return;
    const q = String(query || "").trim();
    const scored = [];
    _cachedCatalog.forEach((item, order) => {
      const sc = fuzzyScore(q, item);
      if (sc > 0) scored.push({ item, sc, order });
    });
    if (q) {
      scored.sort((a, b) => b.sc - a.sc || a.order - b.order);
    }
    paletteItems = scored.map((x) => x.item);
    if (activeIndex >= paletteItems.length) activeIndex = 0;

    if (!paletteItems.length) {
      paletteList.innerHTML = `<div class="v182-cmd-empty">未找到匹配「${esc(q)}」的命令或自选股</div>`;
      return;
    }

    let html = "";
    let lastGroup = "";
    paletteItems.forEach((item, idx) => {
      if (!q && item.group !== lastGroup) {
        lastGroup = item.group;
        html += `<div class="v182-cmd-group">${esc(lastGroup)}</div>`;
      }
      const badgeHtml = item.shortcut
        ? `<span class="v182-cmd-badge">${esc(item.shortcut)}</span>`
        : (q ? `<span class="v182-cmd-badge is-group">${esc(item.group)}</span>` : "");
      const leadHtml = item.swatch
        ? `<span class="v182-cmd-swatch" style="background:${esc(item.swatch)}"></span>`
        : `<span class="v182-cmd-ico" aria-hidden="true">${esc(item.icon || "•")}</span>`;
      html += `
        <button type="button" class="v182-cmd-item${idx === activeIndex ? " is-active" : ""}" role="option" aria-selected="${idx === activeIndex ? "true" : "false"}" data-idx="${idx}">
          ${leadHtml}
          <span class="v182-cmd-main">
            <span class="v182-cmd-title">${esc(item.title)}</span>
            <span class="v182-cmd-sub">${esc(item.subtitle || "")}</span>
          </span>
          ${badgeHtml}
        </button>`;
    });
    paletteList.innerHTML = html;
  };

  const syncPaletteSelection = (doScroll = true) => {
    if (!paletteList) return;
    const rows = paletteList.querySelectorAll(".v182-cmd-item");
    rows.forEach((row) => {
      const isAct = Number(row.dataset.idx) === activeIndex;
      row.classList.toggle("is-active", isAct);
      row.setAttribute("aria-selected", isAct ? "true" : "false");
      if (isAct && doScroll) {
        try { row.scrollIntoView({ block: "nearest" }); } catch (_) {}
      }
    });
  };

  const executePaletteIndex = (idx) => {
    const item = paletteItems[idx];
    if (!item) return;
    closePalette(false);
    try {
      if (typeof item.run === "function") item.run();
    } catch (_) {}
  };

  const openPalette = () => {
    closeCtxMenu();
    ensurePaletteDom();
    prevFocusEl = document.activeElement;
    _cachedCatalog = buildCommandCatalog();
    activeIndex = 0;
    paletteInput.value = "";
    renderPaletteList("");
    paletteEl.hidden = false;
    if (window.HaoziModalManager && typeof window.HaoziModalManager.syncInert === "function") {
      window.HaoziModalManager.syncInert();
    }
    requestAnimationFrame(() => {
      if (!paletteEl || paletteEl.hidden) return;
      paletteEl.classList.add("is-open");
      try { paletteInput.focus(); } catch (_) {}
    });
  };

  const closePalette = (restoreFocus = true) => {
    if (!paletteEl || paletteEl.hidden) return;
    paletteEl.classList.remove("is-open");
    paletteEl.hidden = true;
    if (window.HaoziModalManager && typeof window.HaoziModalManager.syncInert === "function") {
      window.HaoziModalManager.syncInert();
    }
    if (restoreFocus && prevFocusEl && prevFocusEl.isConnected && typeof prevFocusEl.focus === "function") {
      try { prevFocusEl.focus(); } catch (_) {}
    }
    prevFocusEl = null;
  };

  /* ---------- 4. Native-Feel Fluent Context Menu (#v182CtxMenu) ---------- */
  let ctxEl = null;
  let ctxTargetInfo = null;

  const ensureCtxDom = () => {
    if (ctxEl && ctxEl.isConnected) return ctxEl;
    const menu = document.createElement("div");
    menu.id = "v182CtxMenu";
    menu.className = "v182-ctx-menu";
    menu.hidden = true;
    menu.setAttribute("role", "menu");
    menu.setAttribute("aria-label", "快捷操作菜单");
    document.body.appendChild(menu);
    ctxEl = menu;

    menu.addEventListener("click", (e) => {
      const btn = e.target.closest(".v182-ctx-item[data-ctx-act]");
      if (!btn || !ctxTargetInfo) return;
      const act = btn.dataset.ctxAct;
      const info = { ...ctxTargetInfo };
      closeCtxMenu();
      runCtxAction(act, info);
    });

    menu.addEventListener("keydown", (e) => {
      const items = Array.from(menu.querySelectorAll(".v182-ctx-item"));
      if (!items.length) return;
      const curIdx = items.indexOf(document.activeElement);
      if (e.key === "ArrowDown") {
        e.preventDefault();
        items[(curIdx + 1 + items.length) % items.length].focus();
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        items[(curIdx - 1 + items.length) % items.length].focus();
      } else if (e.key === "Escape") {
        e.preventDefault();
        closeCtxMenu();
      }
    });

    return menu;
  };

  const runCtxAction = (act, info) => {
    const { secid, code, name } = info;
    if (act === "quote") {
      jumpToStock(secid);
    } else if (act === "buy") {
      if (window.HaoziV15UI && typeof window.HaoziV15UI.openQuickTradeModal === "function") {
        window.HaoziV15UI.openQuickTradeModal({ side: "buy", secid, name });
      }
    } else if (act === "sell") {
      if (window.HaoziV15UI && typeof window.HaoziV15UI.openQuickTradeModal === "function") {
        window.HaoziV15UI.openQuickTradeModal({ side: "sell", secid, name });
      }
    } else if (act === "alert") {
      if (window.HaoziV15UI && typeof window.HaoziV15UI.openAlertRulesDrawer === "function") {
        window.HaoziV15UI.openAlertRulesDrawer({ secid, code, name });
      }
    } else if (act === "copy") {
      copyTextSafe(code || secid);
    }
  };

  const extractStockTarget = (el) => {
    if (!el) return null;
    if (el.matches(".watch-item")) {
      const secid = String(el.dataset.secid || "").trim();
      if (!secid) return null;
      const name = (el.querySelector(".watch-name em")?.textContent || el.querySelector(".watch-name")?.textContent || "").replace(/\s+/g, " ").trim();
      return { secid, code: bareCodeOf(secid), name: name || bareCodeOf(secid) };
    }
    if (el.matches(".v15-pos-card")) {
      const secid = String(el.dataset.posCode || "").trim();
      if (!secid) return null;
      const name = (el.querySelector("strong")?.textContent || "").replace(/\s+/g, " ").trim();
      return { secid, code: bareCodeOf(secid), name: name || bareCodeOf(secid) };
    }
    if (el.matches(".v15-hold-mini")) {
      const secid = String(el.dataset.v15Jump || "").trim();
      if (!secid) return null;
      const name = (el.querySelector("strong")?.textContent || "").replace(/\s+/g, " ").trim();
      return { secid, code: bareCodeOf(secid), name: name || bareCodeOf(secid) };
    }
    return null;
  };

  const openCtxMenu = (x, y, info) => {
    closePalette(false);
    const menu = ensureCtxDom();
    ctxTargetInfo = info;
    menu.innerHTML = `
      <div class="v182-ctx-head">
        <span class="v182-ctx-name">${esc(info.name)}</span>
        <span class="v182-ctx-code">${esc(info.code)}</span>
      </div>
      <div class="v182-ctx-sep" role="separator"></div>
      <button type="button" class="v182-ctx-item" role="menuitem" data-ctx-act="quote">
        <span class="v182-ctx-ico" aria-hidden="true">◈</span><span>查看行情</span>
      </button>
      <button type="button" class="v182-ctx-item" role="menuitem" data-ctx-act="buy">
        <span class="v182-ctx-ico is-buy" aria-hidden="true">＋</span><span>记买入</span>
      </button>
      <button type="button" class="v182-ctx-item" role="menuitem" data-ctx-act="sell">
        <span class="v182-ctx-ico is-sell" aria-hidden="true">－</span><span>记卖出</span>
      </button>
      <button type="button" class="v182-ctx-item" role="menuitem" data-ctx-act="alert">
        <span class="v182-ctx-ico" aria-hidden="true">⚡</span><span>设价格预警</span>
      </button>
      <div class="v182-ctx-sep" role="separator"></div>
      <button type="button" class="v182-ctx-item" role="menuitem" data-ctx-act="copy">
        <span class="v182-ctx-ico" aria-hidden="true">⧉</span><span>复制代码</span>
      </button>
    `;
    menu.classList.remove("is-open");
    menu.style.left = "0px";
    menu.style.top = "0px";
    menu.hidden = false;

    const rect = menu.getBoundingClientRect();
    const mw = rect.width || 196;
    const mh = rect.height || 236;
    const pad = 10;
    const left = Math.max(pad, Math.min(x, window.innerWidth - mw - pad));
    const top = Math.max(pad, Math.min(y, window.innerHeight - mh - pad));
    menu.style.left = `${Math.round(left)}px`;
    menu.style.top = `${Math.round(top)}px`;

    requestAnimationFrame(() => {
      if (ctxEl && !ctxEl.hidden) ctxEl.classList.add("is-open");
    });
  };

  const closeCtxMenu = () => {
    if (!ctxEl || ctxEl.hidden) return;
    ctxEl.classList.remove("is-open");
    ctxEl.hidden = true;
    ctxTargetInfo = null;
  };

  document.addEventListener("contextmenu", (e) => {
    const targetCard = e.target && e.target.closest
      ? e.target.closest(".watch-item, .v15-pos-card, .v15-hold-mini")
      : null;
    if (!targetCard) {
      closeCtxMenu();
      return;
    }
    const info = extractStockTarget(targetCard);
    if (!info) return;
    e.preventDefault();
    e.stopPropagation();
    openCtxMenu(e.clientX, e.clientY, info);
  });

  document.addEventListener("mousedown", (e) => {
    if (ctxEl && !ctxEl.hidden && !ctxEl.contains(e.target)) {
      closeCtxMenu();
    }
  });
  window.addEventListener("scroll", closeCtxMenu, { capture: true, passive: true });
  window.addEventListener("resize", closeCtxMenu);
  window.addEventListener("blur", closeCtxMenu);

  /* ---------- 5. Global Desktop Keyboard Shortcuts ---------- */
  document.addEventListener("keydown", (e) => {
    const key = String(e.key || "").toLowerCase();

    // Ctrl+K / Meta+K -> Command Palette (yield to HaoziCmdK when active)
    if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && key === "k") {
      if (window.HaoziCmdK && typeof window.HaoziCmdK.open === "function") return;
      if (paletteEl && !paletteEl.hidden) {
        e.preventDefault();
        e.stopPropagation();
        closePalette();
        return;
      }
      const exitedOv = document.getElementById("appExitedOverlay");
      if (exitedOv && !exitedOv.hidden) return;
      if (window.HaoziModalManager && typeof window.HaoziModalManager.hasBlockingOverlay === "function" && window.HaoziModalManager.hasBlockingOverlay()) return;
      e.preventDefault();
      e.stopPropagation();
      openPalette();
      return;
    }

    if (e.key === "Escape") {
      if (window.HaoziModalManager && typeof window.HaoziModalManager.closeTop === "function") {
        if (document.activeElement?.tagName !== "SELECT" && window.HaoziModalManager.closeTop()) {
          e.preventDefault();
          e.stopPropagation();
          return;
        }
      } else {
        if (ctxEl && !ctxEl.hidden) {
          e.preventDefault();
          e.stopPropagation();
          closeCtxMenu();
          return;
        }
        if (paletteEl && !paletteEl.hidden) {
          e.preventDefault();
          e.stopPropagation();
          closePalette();
          return;
        }
      }
    }

    // Alt+1 / Alt+2 / Alt+3 when not typing in input
    if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && !isEditableTarget(e.target)) {
      if (window.HaoziModalManager?.hasBlockingOverlay?.()) return;
      if (paletteEl && !paletteEl.hidden) return;
      if (e.key === "1") {
        e.preventDefault();
        document.getElementById("navAutopilotBtn")?.click();
      } else if (e.key === "2") {
        e.preventDefault();
        document.getElementById("navAnalysisBtn")?.click();
      } else if (e.key === "3") {
        e.preventDefault();
        document.getElementById("navMonitorBtn")?.click();
      }
    }
  }, true);

  window.HaoziV182Desktop = {
    openPalette,
    closePalette,
    closeCtxMenu,
    syncWin11Theme: () => scheduleWin11ThemeSync(0, true),
  };
}

window.initV182FluentDesktop = initV182FluentDesktop;
if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initV182FluentDesktop, { once: true });
} else {
  initV182FluentDesktop();
}
/* ---------- Stage A: Unified Plain-Language & Anti-Conflict Adapter ---------- */
(function initHaoziPlainUx() {
  if (typeof window === "undefined" || window.HaoziPlainUx) return;
  const isCrypto = (sid) => /^crypto\./i.test(String(sid || "").trim());
  const isNonCn = (sid) => /^(crypto\.|100\.|105\.|106\.|107\.|116\.|124\.)/i.test(String(sid || "").trim());
  const MA60_CN_RE = /(大盘MA60校验|(沪深300|创业板指)站上MA60)/;
  function isWeakNoBuy(latest, isNoBuy) {
    if (!isNoBuy || !latest) return false;
    const reg = String(latest.regime || "").toUpperCase();
    const px = Number(latest.close || latest.price || 0);
    const ma20 = Number(latest.ma20 || 0);
    return reg === "WEAK" || (px > 0 && ma20 > 0 && px < ma20);
  }
  function consensusBadgeText(res) {
    if (!res || typeof res !== "object") return "";
    if (res.label) return String(res.label);
    if (res.bullish_count != null) return `${Number(res.bullish_count)}/${Number(res.total || (Array.isArray(res.signals) ? res.signals.length : 3) || 3)} 策略看多`;
    return "";
  }
  function sanitizeAlertText(txt) {
    return String(txt || "").replace(/(?:历史)?策略可信度/g, "历史回测把握");
  }
  function sanitizeCheck(c, secid, latest) {
    if (!c || typeof c !== "object") return null;
    let label = sanitizeAlertText(c.label || "");
    let ok = Boolean(c.ok);
    const crypto = isCrypto(secid);
    const nonCn = isNonCn(secid);
    if ((crypto || nonCn) && MA60_CN_RE.test(label)) return null;
    if (crypto && /(10cm主板|20cm双创)防追高/.test(label)) {
      label = label.replace(/(10cm主板|20cm双创)防追高/g, "加密货币防追高");
    } else if (nonCn && /(10cm主板|20cm双创)防追高/.test(label)) {
      label = label.replace(/(10cm主板|20cm双创)防追高/g, "短线防追高");
    }
    const px = Number((latest && (latest.close || latest.price)) || 0);
    const ma20 = Number((latest && latest.ma20) || 0);
    const belowMa20 = (px > 0 && ma20 > 0 && px < ma20) || String((latest && latest.regime) || "").toUpperCase() === "WEAK";
    if (ok && /走势顺畅度达标/.test(label) && belowMa20) {
      ok = false;
      label = "走势顺畅但方向向下（空头趋势，非买点）";
    }
    return { ok, label };
  }
  function sanitizeText(txt, secid, latest) {
    const raw = String(txt || "").trim();
    if (!raw) return "";
    const out = sanitizeCheck({ ok: false, label: raw }, secid, latest);
    if (!out) return "";
    let s = out.label;
    const crypto = isCrypto(secid);
    const nonCn = isNonCn(secid);
    if (crypto) s = s.replace(/10cm主板|20cm双创|主板10%|双创20%/g, "加密货币");
    else if (nonCn) s = s.replace(/10cm主板|20cm双创|主板10%|双创20%/g, "海外市场");
    const px = Number((latest && (latest.close || latest.price)) || 0);
    const ma20 = Number((latest && latest.ma20) || 0);
    const belowMa20 = (px > 0 && ma20 > 0 && px < ma20) || String((latest && latest.regime) || "").toUpperCase() === "WEAK";
    if (belowMa20 && /走势顺畅度达标/.test(s)) {
      s = "走势顺畅但方向向下（空头趋势，非买点）";
    }
    return s;
  }
  function sanitizeBoardLabel(lbl, secid) {
    if (isCrypto(secid)) return "加密货币 7×24";
    if (isNonCn(secid)) return "海外市场";
    return String(lbl || "—");
  }
  function fmtCompactPx(val, dec) {
    const n = Number(val);
    if (!Number.isFinite(n) || n <= 0) return "--";
    if (n >= 10000) return Math.round(n).toLocaleString("en-US");
    if (n >= 1000) return n.toFixed(1);
    const d = Number.isFinite(Number(dec)) ? Number(dec) : 2;
    const fd = n < 0.0001
      ? Math.max(d, 8)
      : (n < 0.01 ? Math.max(d, Math.min(8, Math.max(6, Math.ceil(-Math.log10(n)) + 3))) : (n < 1 ? Math.max(d, 4) : d));
    return n.toFixed(fd);
  }
  function buildTraffic3(r5d, latest, weakNoBuy) {
    const items = (r5d && Array.isArray(r5d.items)) ? r5d.items : [];
    const byKey = {};
    items.forEach((it) => { if (it && it.key) byKey[it.key] = it; });
    const tr = byKey.trend || null;
    const ch = byKey.chase || null;
    const rr = byKey.rr || null;
    const dd = byKey.drawdown || null;
    const normTone = (t) => (t === "ok" ? "ok" : (t === "warn" ? "warn" : "bad"));
    const px = Number((latest && (latest.close || latest.price)) || 0);
    const ma20 = Number((latest && latest.ma20) || 0);
    const trendTone = tr ? normTone(tr.tone) : (weakNoBuy ? "bad" : (px > 0 && ma20 > 0 && px >= ma20 ? "ok" : "warn"));
    const trendLabel = tr
      ? (tr.tone === "ok" ? "趋势走强" : (tr.tone === "warn" ? "震荡整固" : "空头压制"))
      : (trendTone === "ok" ? "站稳20日线" : "弱势压制");
    const posTone = ch ? normTone(ch.tone) : (weakNoBuy ? "bad" : "warn");
    const posLabel = ch
      ? (ch.tone === "ok" ? "位置安全" : (/过热|追高/.test(String(ch.metric || ch.desc || "")) ? "偏高防追" : "深跌待稳"))
      : (weakNoBuy ? "深跌待稳" : "位置中性");
    const rrTone = weakNoBuy ? "warn" : (rr ? normTone(rr.tone) : (dd ? normTone(dd.tone) : "warn"));
    const rrLabel = weakNoBuy
      ? "暂不评估"
      : (rr && rr.metric ? String(rr.metric).replace(/^([0-9]+(?:\.[0-9]+)?)\s*:\s*1/, "亏1赚$1") : (dd && dd.tone === "ok" ? "风控良好" : "严控仓位"));
    return [
      { key: "trend", title: "趋势", tone: trendTone, label: trendLabel },
      { key: "pos", title: "位置", tone: posTone, label: posLabel },
      { key: "rr", title: "赔率风控", tone: rrTone, label: rrLabel },
    ];
  }


  function _escPlainHtml(v) {
    return String(v == null ? "" : v)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function _normHoldingKey(s) {
    return String(s || "").trim().toLowerCase();
  }

  function _bareCodeOf(s) {
    const raw = _normHoldingKey(s);
    if (!raw) return "";
    const idx = raw.lastIndexOf(".");
    return idx >= 0 ? raw.slice(idx + 1) : raw;
  }

  function findUserHolding(secid, lists) {
    const targetKey = _normHoldingKey(secid);
    if (!targetKey) return null;
    const targetBare = _bareCodeOf(targetKey);
    const arrs = Array.isArray(lists) ? lists : [];
    for (let i = 0; i < arrs.length; i++) {
      const list = arrs[i];
      if (!Array.isArray(list)) continue;
      for (let j = 0; j < list.length; j++) {
        const item = list[j];
        if (!item || typeof item !== "object") continue;
        const itemSid = _normHoldingKey(item.secid || "");
        const itemCode = _bareCodeOf(item.code || item.symbol || itemSid);
        const matched = (itemSid && itemSid === targetKey) || (targetBare && itemCode && itemCode === targetBare && (!itemSid || itemSid.split(".")[0] === targetKey.split(".")[0] || !targetKey.includes(".")));
        if (!matched) continue;
        const qty = Number(item.shares ?? item.qty ?? item.quantity ?? item.amount ?? 0);
        if (!Number.isFinite(qty) || qty <= 0) continue;
        const cost = Number(item.entry_price ?? item.avg_cost ?? item.cost_price ?? item.cost ?? item.buy_price ?? 0);
        const stp = Number(item.stop_price ?? item.stop ?? 0);
        return {
          secid: String(item.secid || secid || ""),
          name: String(item.name || ""),
          qty,
          cost: Number.isFinite(cost) && cost > 0 ? cost : 0,
          stop_price: Number.isFinite(stp) && stp > 0 ? stp : 0,
        };
      }
    }
    return null;
  }

  function buildGuardianHtml(holding, closeV, stopV, cur, dec, esc, isCryptoAsset) {
    // v31.28.0: Custody guardian is organically docked inside the K-line readout bar (#hzCustodyKlineDock); do not render a separate full-width strip below the strategy bar.
    return "";
    if (!holding || !Number.isFinite(holding.qty) || holding.qty <= 0) return "";
    const e = typeof esc === "function" ? esc : _escPlainHtml;
    const c = Number(closeV || 0);
    const s = Number(stopV || 0);
    const cost = Number(holding.cost || 0);
    const unit = isCryptoAsset ? "枚" : "股";
    const qtyStr = isCryptoAsset
      ? (holding.qty < 1 ? holding.qty.toFixed(6).replace(/\.?0+$/, "") : holding.qty.toFixed(2).replace(/\.?0+$/, ""))
      : String(Math.round(holding.qty));
    const pnlPct = (Number.isFinite(cost) && cost > 0 && Number.isFinite(c) && c > 0) ? ((c - cost) / cost) * 100 : null;
    const bufPct = (Number.isFinite(s) && s > 0 && Number.isFinite(c) && c > 0) ? ((c - s) / c) * 100 : null;
    let tone = "ok";
    let cue = "当前处于安全区间，按持仓纪律持有即可。";
    if (bufPct !== null && bufPct < 0) {
      tone = "bad";
      cue = `已跌破参考止损 ${Math.abs(bufPct).toFixed(1)}%，请优先按纪律核对止损或减仓。`;
    } else if (bufPct !== null && bufPct < 3) {
      tone = "warn";
      cue = `距参考止损仅剩 ${bufPct.toFixed(1)}%，建议密切盯防止损位。`;
    } else if (bufPct !== null) {
      cue = `止损安全垫 +${bufPct.toFixed(1)}%，暂无需频繁操作，守好止损即可。`;
    }
    const pnlTxt = pnlPct === null ? "--" : `${pnlPct >= 0 ? "+" : ""}${pnlPct.toFixed(1)}%`;
    const bufTxt = bufPct === null ? "--" : (bufPct < 0 ? `已跌破 ${Math.abs(bufPct).toFixed(1)}%` : `+${bufPct.toFixed(1)}%`);
    const costTxt = cost > 0 ? `${e(cur || "¥")}${e(fmtCompactPx(cost, dec))}` : "--";
    return `<div class="hz-guardian-strip is-${tone}" data-cost="${Number.isFinite(cost) && cost > 0 ? cost : ""}" data-stop="${Number.isFinite(s) && s > 0 ? s : ""}" aria-label="持仓守护模式">`
      + `<div class="hz-gd-head"><span class="hz-gd-badge">🛡 持仓守护中</span><span class="hz-gd-meta mono">${e(qtyStr)}${unit} · 成本 ${costTxt}</span></div>`
      + `<div class="hz-gd-metrics"><span>实时浮盈亏 <b class="mono" data-gd-pnl>${e(pnlTxt)}</b></span><span>止损安全垫 <b class="mono" data-gd-buf>${e(bufTxt)}</b></span></div>`
      + `<div class="hz-gd-cue" data-gd-cue>${e(cue)}</div>`
      + `</div>`;
  }

  const _quickAlertKeys = new Set();
  function _qaKey(secid, target) {
    const s = String(secid || "").trim().toLowerCase();
    const n = Number(target);
    if (!s || !Number.isFinite(n) || n <= 0) return "";
    return `${s}|${n.toFixed(n < 0.01 ? 6 : (n < 1 ? 4 : 2))}`;
  }
  function markQuickAlertSet(secid, target) {
    const k = _qaKey(secid, target);
    if (k) _quickAlertKeys.add(k);
  }
  function hasQuickAlertSet(secid, target) {
    const k = _qaKey(secid, target);
    return Boolean(k && _quickAlertKeys.has(k));
  }
  function clearQuickAlertSet(secid, target) {
    if (!secid) { _quickAlertKeys.clear(); return; }
    const s = String(secid || "").trim().toLowerCase();
    if (target != null && Number(target) > 0) {
      const k = _qaKey(s, target);
      if (k) _quickAlertKeys.delete(k);
      return;
    }
    const prefix = `${s}|`;
    Array.from(_quickAlertKeys).forEach((k) => { if (k.startsWith(prefix)) _quickAlertKeys.delete(k); });
  }
  function syncQuickAlertRules(rules) {
    _quickAlertKeys.clear();
    if (Array.isArray(rules)) {
      rules.forEach((r) => {
        if (!r || r.enabled === false) return;
        const cond = String(r.condition || r.condition_type || "").trim().toLowerCase();
        if (cond === "price_above") markQuickAlertSet(r.secid || r.code, r.threshold);
      });
    }
    try {
      const btn = typeof document !== "undefined" ? document.getElementById("btnWinQuickAlert") : null;
      if (btn && btn.dataset) {
        const sid = btn.dataset.secid || "";
        const tgt = Number(btn.dataset.target || 0);
        const cur = btn.dataset.cur || "¥";
        const dec = Number(btn.dataset.dec || 2);
        const lbl = btn.dataset.label || "突破位";
        if (sid && tgt > 0) {
          const done = hasQuickAlertSet(sid, tgt);
          btn.disabled = done;
          btn.classList.toggle("is-done", done);
          btn.textContent = done ? `✓ 已设 ${cur}${fmtCompactPx(tgt, dec)} 提醒` : `🔔 上破${lbl} ${cur}${fmtCompactPx(tgt, dec)} 时提醒我`;
        }
      }
    } catch (_) {}
  }

  function buildWatchDistHtml(opts) {
    const o = opts || {};
    const e = typeof o.esc === "function" ? o.esc : _escPlainHtml;
    const c = Number(o.closeV || 0);
    const s = Number(o.stopV || 0);
    const m20 = Number(o.ma20V || 0);
    const brk = Number(o.brkV || 0);
    if (!Number.isFinite(c) || c <= 0) return "";
    const parts = [];
    if (Number.isFinite(s) && s > 0) {
      const ds = ((c - s) / c) * 100;
      parts.push(ds < 0 ? `已破止损 ${Math.abs(ds).toFixed(1)}%` : `距止损 -${ds.toFixed(1)}%`);
    }
    if (Number.isFinite(m20) && m20 > 0) {
      const dm = ((c - m20) / m20) * 100;
      parts.push(dm >= 0 ? `站上20日线 +${dm.toFixed(1)}%` : `距20日线 +${(((m20 - c) / c) * 100).toFixed(1)}%`);
    }
    if (Number.isFinite(brk) && brk > 0) {
      const db = ((brk - c) / c) * 100;
      parts.push(db <= 0 ? `已过突破位` : `距突破位 +${db.toFixed(1)}%`);
    }
    if (!parts.length) return "";
    const cur = String(o.cur || "¥");
    const dec = Number.isFinite(Number(o.dec)) ? Number(o.dec) : 2;
    let verdict = "";
    let targetVal = 0;
    let targetLabel = "";
    if (!o.isHolding && o.isWaiting) {
      if (Number.isFinite(brk) && brk > c) {
        targetVal = brk;
        targetLabel = "突破位";
      } else if (Number.isFinite(m20) && m20 > c) {
        targetVal = m20;
        targetLabel = "20日线";
      }
      if (targetVal > c) {
        const distPct = ((targetVal - c) / c) * 100;
        if (distPct > 12) verdict = `离买点较远（还差 +${distPct.toFixed(1)}%），设好提醒即可，近期无需盯盘。`;
        else if (distPct > 3) verdict = `距离触发位还差 +${distPct.toFixed(1)}%，可设提醒耐心等待。`;
        else verdict = `已临近触发位（仅差 +${distPct.toFixed(1)}%），建议设提醒重点留意。`;
      } else if ((Number.isFinite(brk) && brk > 0) || (Number.isFinite(m20) && m20 > 0)) {
        verdict = `价格已过参考位，等待收盘与风控条件同步确认。`;
      }
    }
    const btnId = String(o.btnId || "");
    const tDec = targetVal > 0 ? (targetVal < 0.01 ? 6 : (targetVal < 1 ? Math.max(dec, 4) : dec)) : dec;
    const alreadySet = targetVal > c && hasQuickAlertSet(o.secid, targetVal);
    const btnHtml = (btnId && targetVal > c && !o.isHolding && o.isWaiting)
      ? `<button type="button" class="hz-quick-alert-btn${alreadySet ? " is-done" : ""}" id="${e(btnId)}"${alreadySet ? " disabled" : ""} data-secid="${e(o.secid || "")}" data-name="${e(o.name || "")}" data-target="${e(targetVal.toFixed(tDec))}" data-close="${e(c.toFixed(tDec))}" data-label="${e(targetLabel)}" data-cur="${e(cur)}" data-dec="${e(String(tDec))}">${alreadySet ? `✓ 已设 ${e(cur)}${e(fmtCompactPx(targetVal, tDec))} 提醒` : `🔔 上破${e(targetLabel)} ${e(cur)}${e(fmtCompactPx(targetVal, tDec))} 时提醒我`}</button>`
      : "";
    return `<div class="hz-watch-dist-bar" data-stop="${Number.isFinite(s) && s > 0 ? s : ""}" data-ma20="${Number.isFinite(m20) && m20 > 0 ? m20 : ""}" data-brk="${Number.isFinite(brk) && brk > 0 ? brk : ""}" aria-label="关键价位距离与一键提醒">`
      + `<div class="hz-wd-pills mono">${parts.map((p) => `<span class="hz-wd-pill">${e(p)}</span>`).join("")}</div>`
      + (verdict ? `<div class="hz-wd-verdict">${e(verdict)}</div>` : "")
      + btnHtml
      + `</div>`;
  }

  function renderWinTraffic3Html(r5d, latest, weakNoBuy, esc) {
    const e = typeof esc === "function" ? esc : (v) => String(v == null ? "" : v).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
    const rows = buildTraffic3(r5d, latest, weakNoBuy);
    return `<div class="hz-win-traffic-3" aria-label="三项核心状态">${rows.map((t) => `<div class="hz-wtf-pill is-${t.tone}"><span class="hz-wtf-dot" aria-hidden="true"></span><span class="hz-wtf-k">${e(t.title)}</span><b class="hz-wtf-v">${e(t.label)}</b></div>`).join("")}</div>`;
  }

  /* ---------- Stage B: Windows Floating Sticky Live Quote Bar on Scroll ---------- */
  let _winStickyHasData = false;
  let _winStickyBound = false;
  let _winStickyRaf = 0;

  function _getWinScrollHost() {
    return document.querySelector(".main-content") || document.scrollingElement || document.documentElement;
  }

  function _ensureWinStickyEl() {
    let el = document.getElementById("hzWinStickyQuote");
    if (el) return el;
    if (!document.body) return null;
    el = document.createElement("div");
    el.id = "hzWinStickyQuote";
    el.className = "hz-win-sticky-quote";
    el.setAttribute("role", "button");
    el.setAttribute("tabindex", "0");
    el.setAttribute("aria-label", "实时行情悬浮条，点击返回顶部");
    el.hidden = true;
    el.title = "点击返回顶部";
    el.innerHTML = `
      <span class="hz-wsq-name" data-wsq-name>--</span>
      <span class="hz-wsq-code num" data-wsq-code hidden></span>
      <span class="hz-wsq-sep" aria-hidden="true"></span>
      <span class="hz-wsq-price num" data-wsq-price>--</span>
      <span class="hz-wsq-pct num" data-wsq-pct>--</span>
      <span class="hz-wsq-act" data-wsq-act></span>
    `;
    const scrollToTop = () => {
      const host = _getWinScrollHost();
      if (host && typeof host.scrollTo === "function") host.scrollTo({ top: 0, behavior: "smooth" });
      else window.scrollTo({ top: 0, behavior: "smooth" });
    };
    el.addEventListener("click", scrollToTop);
    el.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); scrollToTop(); }
    });
    document.body.appendChild(el);
    return el;
  }

  function _updateWinStickyVisibility() {
    const el = document.getElementById("hzWinStickyQuote");
    if (!el) return;
    const page = document.getElementById("page-analysis");
    const bodyEl = document.getElementById("analysisBody");
    if (!_winStickyHasData || !page || page.hidden || (bodyEl && bodyEl.hidden)) {
      el.classList.remove("is-visible");
      el.hidden = true;
      return;
    }
    const host = _getWinScrollHost();
    const hero = page.querySelector(".security-main") || document.getElementById("securityPrice");
    if (!host || !hero) {
      el.classList.remove("is-visible");
      el.hidden = true;
      return;
    }
    const hostRect = host.getBoundingClientRect ? host.getBoundingClientRect() : { top: 0, left: 0, width: window.innerWidth || 1000 };
    const heroRect = hero.getBoundingClientRect();
    const shouldShow = (heroRect.bottom < hostRect.top + 8) || ((host.scrollTop || window.scrollY || 0) > 150);
    if (shouldShow) {
      const centerX = Math.round(hostRect.left + hostRect.width / 2);
      el.style.top = `${Math.max(10, Math.round(hostRect.top) + 10)}px`;
      el.style.left = `${centerX}px`;
      el.style.width = "";
      el.hidden = false;
      requestAnimationFrame(() => {
        const p2 = document.getElementById("page-analysis");
        if (_winStickyHasData && p2 && !p2.hidden) el.classList.add("is-visible");
      });
    } else {
      el.classList.remove("is-visible");
      el.hidden = true;
    }
  }

  function _bindWinStickyScroll() {
    if (_winStickyBound) return;
    const host = document.querySelector(".main-content");
    if (!host) return;
    _winStickyBound = true;
    const onScrollOrResize = () => {
      if (_winStickyRaf) return;
      _winStickyRaf = requestAnimationFrame(() => {
        _winStickyRaf = 0;
        _updateWinStickyVisibility();
      });
    };
    host.addEventListener("scroll", onScrollOrResize, { passive: true });
    window.addEventListener("scroll", onScrollOrResize, { passive: true });
    window.addEventListener("resize", onScrollOrResize, { passive: true });
  }

  function syncWinStickyQuote(info) {
    const el = _ensureWinStickyEl();
    if (!el) return;
    _bindWinStickyScroll();
    if (!info || !info.active) {
      _updateWinStickyVisibility();
      return;
    }
    _winStickyHasData = true;
    const nm = el.querySelector("[data-wsq-name]");
    const cd = el.querySelector("[data-wsq-code]");
    const px = el.querySelector("[data-wsq-price]");
    const pc = el.querySelector("[data-wsq-pct]");
    const ac = el.querySelector("[data-wsq-act]");
    if (nm) nm.textContent = info.name || "--";
    if (cd) cd.textContent = info.code || "";
    if (px) {
      px.textContent = info.priceText || "--";
      px.className = `hz-wsq-price num ${info.dirCls || ""}`;
    }
    if (pc) {
      pc.textContent = info.pctText || "--";
      pc.className = `hz-wsq-pct num ${info.dirCls || ""}`;
    }
    if (ac) {
      ac.textContent = info.actionLabel || "";
      ac.className = `hz-wsq-act tone-${info.toneCls || "neutral"}`;
      ac.hidden = !info.actionLabel;
    }
    _updateWinStickyVisibility();
  }

  function patchWinCoreCardLivePrice(px) {
    const c = Number(px);
    if (!Number.isFinite(c) || c <= 0) return;
    const root = document.getElementById("signalContent");
    if (!root) return;
    const gd = root.querySelector(".hz-guardian-strip");
    if (gd) {
      const cost = Number(gd.dataset.cost || 0);
      const s = Number(gd.dataset.stop || 0);
      const pnlPct = (Number.isFinite(cost) && cost > 0) ? ((c - cost) / cost) * 100 : null;
      const bufPct = (Number.isFinite(s) && s > 0) ? ((c - s) / c) * 100 : null;
      let tone = "ok";
      let cue = "当前处于安全区间，按持仓纪律持有即可。";
      if (bufPct !== null && bufPct < 0) {
        tone = "bad";
        cue = `已跌破参考止损 ${Math.abs(bufPct).toFixed(1)}%，请优先按纪律核对止损或减仓。`;
      } else if (bufPct !== null && bufPct < 3) {
        tone = "warn";
        cue = `距参考止损仅剩 ${bufPct.toFixed(1)}%，建议密切盯防止损位。`;
      } else if (bufPct !== null) {
        cue = `止损安全垫 +${bufPct.toFixed(1)}%，暂无需频繁操作，守好止损即可。`;
      }
      gd.classList.remove("is-ok", "is-warn", "is-bad");
      gd.classList.add(`is-${tone}`);
      const pnlEl = gd.querySelector("[data-gd-pnl]");
      const bufEl = gd.querySelector("[data-gd-buf]");
      const cueEl = gd.querySelector("[data-gd-cue]");
      if (pnlEl && pnlPct !== null) pnlEl.textContent = `${pnlPct >= 0 ? "+" : ""}${pnlPct.toFixed(1)}%`;
      if (bufEl && bufPct !== null) bufEl.textContent = bufPct < 0 ? `已跌破 ${Math.abs(bufPct).toFixed(1)}%` : `+${bufPct.toFixed(1)}%`;
      if (cueEl) cueEl.textContent = cue;
    }
    const wd = root.querySelector(".hz-watch-dist-bar");
    if (wd) {
      const s = Number(wd.dataset.stop || 0);
      const m = Number(wd.dataset.ma20 || 0);
      const b = Number(wd.dataset.brk || 0);
      const pillsEl = wd.querySelector(".hz-wd-pills");
      if (pillsEl) {
        const parts = [];
        if (Number.isFinite(s) && s > 0) {
          const dS = ((c - s) / c) * 100;
          parts.push(dS < 0 ? `已破止损 ${Math.abs(dS).toFixed(1)}%` : `距止损 -${dS.toFixed(1)}%`);
        }
        if (Number.isFinite(m) && m > 0) {
          const dM = ((c - m) / m) * 100;
          parts.push(dM >= 0 ? `站上20日线 +${dM.toFixed(1)}%` : `距20日线 +${(((m - c) / c) * 100).toFixed(1)}%`);
        }
        if (Number.isFinite(b) && b > 0) {
          const dB = ((b - c) / c) * 100;
          parts.push(dB <= 0 ? "已过突破位" : `距突破位 +${dB.toFixed(1)}%`);
        }
        if (parts.length) {
          pillsEl.textContent = "";
          parts.forEach((p) => {
            const sp = document.createElement("span");
            sp.className = "hz-wd-pill";
            sp.textContent = p;
            pillsEl.appendChild(sp);
          });
        }
      }
      const qaBtn = wd.querySelector("#btnWinQuickAlert");
      if (qaBtn) {
        const dNum = Number(qaBtn.dataset.dec || 2);
        qaBtn.dataset.close = c.toFixed(c < 0.01 ? 6 : (c < 1 ? Math.max(dNum, 4) : dNum));
      }
    }
    const rulerBox = root.querySelector(".price-ruler-box");
    if (rulerBox) {
      const stopV = Number(rulerBox.dataset.stop || 0);
      const ma20V = Number(rulerBox.dataset.ma20 || 0);
      const brkV = Number(rulerBox.dataset.brk || 0);
      const dec = Number(rulerBox.dataset.dec || 2);
      const pxDec = c < 0.01 ? 6 : (c < 1 ? Math.max(dec, 4) : dec);
      const pxTxt = c.toFixed(pxDec);
      const subEl = rulerBox.querySelector(".price-ruler-head .sub");
      if (subEl) subEl.textContent = `当前价 ${pxTxt}`;
      const vals = [stopV, ma20V, c, brkV].filter((v) => Number.isFinite(v) && v > 0);
      if (vals.length) {
        const minP = Math.min(...vals) * 0.99;
        const maxP = Math.max(...vals) * 1.01;
        const span = Math.max(maxP - minP, Math.max(c * 1e-4, 1e-9));
        const pctOf = (v) => Math.max(4, Math.min(96, ((v - minP) / span) * 100));
        const setPin = (sel, v, titleTxt) => {
          const pin = rulerBox.querySelector(sel);
          if (!pin || !(v > 0)) return;
          pin.style.left = `${pctOf(v)}%`;
          if (titleTxt) pin.title = titleTxt;
        };
        setPin(".ruler-pin.stop", stopV);
        setPin(".ruler-pin.ma20", ma20V);
        setPin(".ruler-pin.brk", brkV);
        setPin(".ruler-pin.now", c, `当前价 ${pxTxt}`);
      }
      const stopDistEl = rulerBox.querySelector(".stop-cell .dist");
      if (stopDistEl && stopV > 0) {
        const ds = ((c - stopV) / c) * 100;
        stopDistEl.innerHTML = ds < 0
          ? `<b class="down">已跌破 ${Math.abs(ds).toFixed(1)}%</b>`
          : `距现价 -${ds.toFixed(1)}%`;
      }
      const ma20DistEl = rulerBox.querySelector(".ma20-cell .dist");
      if (ma20DistEl && ma20V > 0) {
        ma20DistEl.textContent = c >= ma20V ? "站稳线上" : "位于线下";
      }
      const brkDistEl = rulerBox.querySelector(".brk-cell .dist");
      if (brkDistEl && brkV > 0) {
        const db = ((brkV - c) / c) * 100;
        brkDistEl.textContent = db <= 0 ? `已突破 +${Math.abs(db).toFixed(1)}%` : `距现价 +${db.toFixed(1)}%`;
      }
    }
    const allinBar = root.querySelector(".allin-calc-bar");
    if (allinBar) {
      allinBar.dataset.allinPx = String(c);
      if (typeof window.__v19UpdateAllinCalc === "function") {
        try { window.__v19UpdateAllinCalc(allinBar); } catch (_) {}
      }
    }
    if (window.HaoziAltitudeGauge && typeof window.HaoziAltitudeGauge.updateLivePrice === "function") {
      try { window.HaoziAltitudeGauge.updateLivePrice(c); } catch (_) {}
    }
  }

  function hideWinStickyQuote() {
    const el = document.getElementById("hzWinStickyQuote");
    if (el) {
      el.classList.remove("is-visible");
      el.hidden = true;
    }
  }

  window.HaoziPlainUx = Object.freeze({
    isCrypto,
    isNonCn,
    isWeakNoBuy,
    consensusBadgeText,
    sanitizeAlertText,
    sanitizeCheck,
    sanitizeText,
    sanitizeBoardLabel,
    fmtCompactPx,
    buildTraffic3,
    findUserHolding,
    buildGuardianHtml,
    markQuickAlertSet,
    hasQuickAlertSet,
    clearQuickAlertSet,
    syncQuickAlertRules,
    buildWatchDistHtml,
    renderWinTraffic3Html,
    syncWinStickyQuote,
    patchWinCoreCardLivePrice,
    hideWinStickyQuote,
  });
})();
/* ==========================================================================
   v20.5.0 Global Anti-Truncation (HaoziSmartText) & Quant Tech FX (HaoziTechFx)
   ========================================================================== */
(function () {
  "use strict";
  if (window.HaoziSmartText && window.HaoziSmartText.__v19Init) return;

  var VERSION = (window.HAOZI_VERSION && window.HAOZI_VERSION.full) || "32.15.2";

  var TRUNC_SELECTOR = [
    ".watch-name em",
    ".search-item-name em",
    ".kpi-sub",
    ".monitor-symbol h4",
    ".v5-metric span",
    ".radar-v6-holding-id strong",
    ".v91-topt-name",
    ".v91-topt-badge",
    ".wl-matrix-name em",
    ".v15-order-title strong",
    ".v182-cmd-title",
    ".trade-reason",
    ".v16-ind-name",
    ".v11-r5-q",
    ".hz-wsq-name",
    ".mid-table td",
    ".v15-hold-mini > div:first-child",
    ".v60-weather-title",
    ".v60-idx-name",
    ".v182-cmd-sub",
    ".v182-ctx-name",
    ".desktop-status-bar",
    ".topbar-title h1",
    "#securityName"
  ].join(", ");

  var EXPAND_SELECTOR = [
    "#v14SmartReason",
    "#v14SmartDefense",
    "#heroSummary",
    "#page-analysis .bh-verdict-banner .bh-verdict-sub",
    ".signal-sub",
    ".v15-conc-reason"
  ].join(", ");

  var SCOPED_OBSERVE_IDS = [
    "page-analysis",
    "signalContent",
    "watchlist",
    "v14SmartReason",
    "v14SmartDefense",
    "heroSummary",
    "kpiGrid",
    "tradesBody",
    "v15TodayRoot",
    "v15HoldingsRoot",
    "monitorCards",
    "page-pool",
    "page-aisim",
    "v1010JList",
    "securityName"
  ];

  var CARD_GLOW_SELECTOR = ".card, .kpi-card, .signal-card, .v15-card";
  var EXPAND_THRESHOLD_PX = 74;
  var TIP_ID = "hzTruncTip";

  function isReducedMotion() {
    return !!(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  }

  function isOledDark() {
    var root = document.documentElement;
    return root.getAttribute("data-oled") === "1" && root.getAttribute("data-theme") !== "light";
  }

  function isForcedColors() {
    return !!(window.matchMedia && window.matchMedia("(forced-colors: active)").matches);
  }

  function pulseElement(el) {
    if (!el || isReducedMotion()) return false;
    el.classList.remove("hz-data-pulse");
    // Force reflow so rapid updates replay the pulse cleanly.
    void el.offsetWidth;
    el.classList.add("hz-data-pulse");
    return true;
  }

  /* ---------- System 1: window.HaoziSmartText ---------- */
  var tipEl = null;
  var activeTarget = null;
  var scanTimer = null;
  var scanForcePending = false;
  var smartInited = false;
  var expIdSeq = 0;

  function ensureTip() {
    if (tipEl && tipEl.isConnected) return tipEl;
    tipEl = document.createElement("div");
    tipEl.id = TIP_ID;
    tipEl.className = "hz-trunc-tip";
    tipEl.setAttribute("role", "tooltip");
    tipEl.setAttribute("aria-hidden", "true");
    document.body.appendChild(tipEl);
    return tipEl;
  }

  function isOverflowing(el) {
    if (!el || el.nodeType !== 1 || !el.isConnected) return false;
    return el.scrollWidth > el.clientWidth + 1;
  }

  function isNaturallyFocusable(el) {
    if (!el || el.nodeType !== 1) return false;
    var tag = el.tagName;
    if (tag === "BUTTON" || tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA" || tag === "SUMMARY") {
      return true;
    }
    if (tag === "A" && el.hasAttribute("href")) return true;
    if (el.isContentEditable) return true;
    return false;
  }

  function ensureTruncFocusable(el) {
    if (!el || el.nodeType !== 1) return;
    if (!isNaturallyFocusable(el) && !el.hasAttribute("tabindex")) {
      el.setAttribute("tabindex", "0");
      el.setAttribute("data-hz-trunc-tab", "1");
    }
  }

  function clearTipAria(el) {
    if (!el) return;
    if (el.getAttribute("aria-describedby") === TIP_ID) {
      el.removeAttribute("aria-describedby");
    }
  }

  function hideTip() {
    if (activeTarget) {
      clearTipAria(activeTarget);
      activeTarget = null;
    }
    if (!tipEl) return;
    tipEl.classList.remove("is-visible");
    tipEl.setAttribute("aria-hidden", "true");
  }

  function guardActiveTarget() {
    if (activeTarget && !activeTarget.isConnected) {
      hideTip();
    }
  }

  function showTipFor(el) {
    guardActiveTarget();
    if (!el || !el.isConnected || !isOverflowing(el)) {
      hideTip();
      return false;
    }
    var text = (el.getAttribute("data-full-text") || el.textContent || "").trim();
    if (!text) {
      hideTip();
      return false;
    }
    if (activeTarget && activeTarget !== el) {
      clearTipAria(activeTarget);
    }
    ensureTruncFocusable(el);

    var tip = ensureTip();
    tip.textContent = text;
    tip.style.left = "-9999px";
    tip.style.top = "-9999px";
    tip.classList.add("is-visible");
    tip.setAttribute("aria-hidden", "false");

    var rect = el.getBoundingClientRect();
    var tipRect = tip.getBoundingClientRect();
    var vw = window.innerWidth || document.documentElement.clientWidth;
    var vh = window.innerHeight || document.documentElement.clientHeight;
    var pad = 10;

    var left = rect.left + (rect.width - tipRect.width) / 2;
    if (left < pad) left = pad;
    if (left + tipRect.width > vw - pad) left = Math.max(pad, vw - pad - tipRect.width);

    var top = rect.top - tipRect.height - 8;
    if (top < pad) {
      top = Math.min(vh - pad - tipRect.height, rect.bottom + 8);
    }

    tip.style.left = Math.round(left) + "px";
    tip.style.top = Math.round(Math.max(pad, top)) + "px";
    el.setAttribute("aria-describedby", TIP_ID);
    activeTarget = el;
    return true;
  }

  function matchTruncTarget(node) {
    if (!node || node.nodeType !== 1 || !node.closest) return null;
    return node.closest(TRUNC_SELECTOR);
  }

  function onSmartEnter(e) {
    guardActiveTarget();
    var target = matchTruncTarget(e.target);
    if (!target) return;
    if (isOverflowing(target)) {
      showTipFor(target);
    } else if (activeTarget === target) {
      hideTip();
    }
  }

  function onSmartLeave(e) {
    if (!activeTarget) return;
    if (!activeTarget.isConnected) {
      hideTip();
      return;
    }
    if (e.target === activeTarget) {
      hideTip();
    }
  }

  function syncTruncAccessibility(root) {
    var scope = root && root.querySelectorAll ? root : document;
    var nodes = scope.querySelectorAll(TRUNC_SELECTOR);
    for (var i = 0; i < nodes.length; i += 1) {
      var el = nodes[i];
      if (isOverflowing(el)) {
        ensureTruncFocusable(el);
      } else if (el.getAttribute("data-hz-trunc-tab") === "1") {
        el.removeAttribute("tabindex");
        el.removeAttribute("data-hz-trunc-tab");
      }
    }
  }

  function findExpButton(el) {
    var expId = el.getAttribute("data-hz-exp-id");
    if (!expId) return null;
    var next = el.nextElementSibling;
    if (next && next.classList.contains("hz-exp-btn") && next.getAttribute("data-hz-exp-for") === expId) {
      return next;
    }
    return document.querySelector('.hz-exp-btn[data-hz-exp-for="' + expId + '"]');
  }

  function removeExpandable(el) {
    el.classList.remove("hz-expandable", "is-collapsed", "is-expanded");
    el.removeAttribute("data-hz-exp-sig");
    var btn = findExpButton(el);
    if (btn && btn.parentNode) btn.parentNode.removeChild(btn);
  }

  function ensureExpButton(el) {
    var expId = el.getAttribute("data-hz-exp-id");
    if (!expId) {
      expIdSeq += 1;
      expId = "hzexp" + expIdSeq;
      el.setAttribute("data-hz-exp-id", expId);
    }
    if (!el.id) {
      el.id = expId;
    }
    var btn = findExpButton(el);
    if (!btn) {
      btn = document.createElement("button");
      btn.type = "button";
      btn.className = "hz-exp-btn";
      btn.setAttribute("data-hz-exp-for", expId);
      btn.setAttribute("aria-controls", el.id);
      btn.addEventListener("click", function () {
        var collapsed = el.classList.contains("is-collapsed");
        if (collapsed) {
          el.classList.remove("is-collapsed");
          el.classList.add("is-expanded");
          el.setAttribute("data-hz-user-expanded", "1");
          btn.textContent = "收起 ▴";
          btn.setAttribute("aria-expanded", "true");
        } else {
          el.classList.remove("is-expanded");
          el.classList.add("is-collapsed");
          el.removeAttribute("data-hz-user-expanded");
          btn.textContent = "展开全文 ▾";
          btn.setAttribute("aria-expanded", "false");
        }
      });
      if (el.parentNode) {
        el.parentNode.insertBefore(btn, el.nextSibling);
      }
    } else if (btn.getAttribute("aria-controls") !== el.id) {
      btn.setAttribute("aria-controls", el.id);
    }
    return btn;
  }

  function scanExpandables(root, force) {
    guardActiveTarget();
    var scope = root && root.querySelectorAll ? root : document;
    var nodes = scope.querySelectorAll(EXPAND_SELECTOR);
    var count = 0;

    for (var i = 0; i < nodes.length; i += 1) {
      var el = nodes[i];
      var text = (el.textContent || "").trim();
      if (el.hidden || !text) {
        el.removeAttribute("data-hz-exp-checked");
        removeExpandable(el);
        continue;
      }

      var sig = String(text.length) + ":" + text.slice(0, 32);
      var prevSig = el.getAttribute("data-hz-exp-sig");
      var checkedSig = el.getAttribute("data-hz-exp-checked");

      if (!force && prevSig === sig && el.classList.contains("hz-expandable")) {
        count += 1;
        continue;
      }
      if (!force && checkedSig === sig && !el.classList.contains("hz-expandable")) {
        continue;
      }

      var visible = el.getClientRects && el.getClientRects().length > 0;
      if (!visible) {
        el.removeAttribute("data-hz-exp-checked");
        removeExpandable(el);
        continue;
      }

      var wasCollapsed = el.classList.contains("is-collapsed");
      var userExpanded = prevSig === sig && el.getAttribute("data-hz-user-expanded") === "1";

      if (wasCollapsed) {
        el.classList.remove("is-collapsed");
      }
      var fullHeight = el.scrollHeight;

      if (fullHeight > EXPAND_THRESHOLD_PX) {
        el.classList.add("hz-expandable");
        el.setAttribute("data-hz-exp-sig", sig);
        el.setAttribute("data-hz-exp-checked", sig);
        var btn = ensureExpButton(el);
        if (userExpanded) {
          el.classList.remove("is-collapsed");
          el.classList.add("is-expanded");
          btn.textContent = "收起 ▴";
          btn.setAttribute("aria-expanded", "true");
        } else {
          el.classList.remove("is-expanded");
          el.classList.add("is-collapsed");
          el.removeAttribute("data-hz-user-expanded");
          btn.textContent = "展开全文 ▾";
          btn.setAttribute("aria-expanded", "false");
        }
        count += 1;
      } else {
        removeExpandable(el);
        el.setAttribute("data-hz-exp-checked", sig);
      }
    }
    return count;
  }

  function scanAll(root, force) {
    var count = scanExpandables(root, force);
    syncTruncAccessibility(root);
    return count;
  }

  function scheduleScan(arg) {
    var force = arg === true;
    var delay = typeof arg === "number" && arg >= 0 ? arg : 90;
    if (force) scanForcePending = true;
    if (scanTimer) return;
    scanTimer = window.setTimeout(function () {
      var shouldForce = scanForcePending;
      scanTimer = null;
      scanForcePending = false;
      scanAll(document, shouldForce);
    }, delay);
  }

  function attachScopedObservers() {
    if (typeof MutationObserver === "undefined") return;
    var scopedObs = new MutationObserver(function () {
      guardActiveTarget();
      scheduleScan(false);
    });
    for (var i = 0; i < SCOPED_OBSERVE_IDS.length; i += 1) {
      var panel = document.getElementById(SCOPED_OBSERVE_IDS[i]);
      if (panel) {
        scopedObs.observe(panel, { childList: true, characterData: true, subtree: false });
      }
    }
  }

  function initSmartText() {
    if (smartInited) return;
    smartInited = true;

    document.addEventListener("pointerenter", onSmartEnter, true);
    document.addEventListener("pointerleave", onSmartLeave, true);
    document.addEventListener("focusin", onSmartEnter, true);
    document.addEventListener("focusout", onSmartLeave, true);
    document.addEventListener("pointerdown", hideTip, true);
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape") {
        hideTip();
      }
    }, true);
    document.addEventListener("scroll", hideTip, { capture: true, passive: true });
    document.addEventListener("click", function (e) {
      var target = e.target && e.target.closest
        ? e.target.closest(".nav-item, .v74-hub-tab, .watch-item, .range-tab, [role='tab'], .v80-mode-btn, button")
        : null;
      if (target && !target.classList.contains("hz-exp-btn")) {
        scheduleScan(false);
      }
    }, { passive: true });

    window.addEventListener("resize", function () {
      hideTip();
      scheduleScan(true);
    }, { passive: true });

    attachScopedObservers();
    scanAll(document, false);
  }

  window.HaoziSmartText = Object.freeze({
    __v19Init: true,
    version: VERSION,
    TRUNC_SELECTOR: TRUNC_SELECTOR,
    EXPAND_SELECTOR: EXPAND_SELECTOR,
    isOverflowing: isOverflowing,
    showTipFor: showTipFor,
    hideTip: hideTip,
    showTruncTip: showTipFor,
    hideTruncTip: hideTip,
    mountTelemetry: mountTelemetry,
    scanExpandables: scanExpandables,
    scan: scanAll,
    scheduleScan: scheduleScan,
    pulse: pulseElement,
    init: initSmartText
  });

  /* ---------- System 2: window.HaoziTechFx ---------- */
  var fxInited = false;
  var glowRaf = 0;
  var lastGlowCard = null;
  var cachedGlowCard = null;
  var cachedGlowRect = null;
  var pendingPointer = null;
  var lastSecurityPriceText = "";

  function invalidateGlowRect() {
    cachedGlowCard = null;
    cachedGlowRect = null;
  }

  function clearGlow(card) {
    var target = card || lastGlowCard;
    if (target && target.classList) {
      target.classList.remove("is-glow-active");
    }
    if (!card || card === lastGlowCard) {
      lastGlowCard = null;
      invalidateGlowRect();
    }
  }

  function onGlowCardEnter(e) {
    var card = e.target && e.target.closest ? e.target.closest(CARD_GLOW_SELECTOR) : null;
    if (!card || card === cachedGlowCard) return;
    cachedGlowCard = card;
    cachedGlowRect = card.getBoundingClientRect();
  }

  function flushPointerGlow() {
    glowRaf = 0;
    var evt = pendingPointer;
    pendingPointer = null;
    if (!evt || isReducedMotion() || isOledDark() || isForcedColors()) {
      clearGlow();
      return;
    }
    var card = evt.target && evt.target.closest ? evt.target.closest(CARD_GLOW_SELECTOR) : null;
    if (!card) {
      clearGlow();
      return;
    }
    if (lastGlowCard && lastGlowCard !== card) {
      clearGlow(lastGlowCard);
    }
    if (cachedGlowCard !== card || !cachedGlowRect) {
      cachedGlowCard = card;
      cachedGlowRect = card.getBoundingClientRect();
    }
    var rect = cachedGlowRect;
    card.style.setProperty("--hz-mx", (evt.clientX - rect.left).toFixed(1) + "px");
    card.style.setProperty("--hz-my", (evt.clientY - rect.top).toFixed(1) + "px");
    card.classList.add("is-glow-active");
    lastGlowCard = card;
  }

  function onPointerMove(e) {
    if (e.pointerType === "touch") return;
    pendingPointer = {
      target: e.target,
      clientX: e.clientX,
      clientY: e.clientY
    };
    if (!glowRaf) {
      glowRaf = window.requestAnimationFrame(flushPointerGlow);
    }
  }

  function mountTelemetry() {
    var head = document.querySelector("#signalContent .signal-head");
    if (!head) return false;
    var existing = head.querySelector(".hz-engine-telemetry");
    if (existing) {
      if (existing.getAttribute("role") !== "status") existing.setAttribute("role", "status");
      if (!existing.getAttribute("aria-label")) existing.setAttribute("aria-label", "实时买卖策略引擎运行中");
      return true;
    }

    var badge = document.createElement("span");
    badge.className = "hz-engine-telemetry";
    badge.setAttribute("data-hz-telemetry", "1");
    badge.setAttribute("role", "status");
    badge.setAttribute("aria-label", "实时买卖策略引擎运行中");
    badge.title = "实时买卖策略引擎运行中";

    var dot = document.createElement("i");
    dot.className = "hz-telemetry-dot";
    dot.setAttribute("aria-hidden", "true");

    var label = document.createElement("span");
    label.textContent = "QUANT ENGINE";

    badge.appendChild(dot);
    badge.appendChild(label);

    var dateEl = head.querySelector(".signal-date");
    if (dateEl && dateEl.parentNode === head) {
      head.insertBefore(badge, dateEl);
    } else {
      head.appendChild(badge);
    }
    return true;
  }

  function bindPricePulse() {
    var priceEl = document.getElementById("securityPrice");
    if (!priceEl || typeof MutationObserver === "undefined") return;
    lastSecurityPriceText = (priceEl.textContent || "").trim();
    var priceObs = new MutationObserver(function () {
      var nextText = (priceEl.textContent || "").trim();
      if (!nextText || nextText === "--" || nextText === "—" || nextText === lastSecurityPriceText) {
        return;
      }
      lastSecurityPriceText = nextText;
      pulseElement(priceEl);
    });
    priceObs.observe(priceEl, { childList: true, characterData: true, subtree: false });
  }

  function initTechFx() {
    if (fxInited) return;
    fxInited = true;

    document.addEventListener("pointerenter", onGlowCardEnter, true);
    document.addEventListener("pointermove", onPointerMove, { passive: true });
    document.addEventListener("scroll", invalidateGlowRect, { capture: true, passive: true });
    window.addEventListener("resize", invalidateGlowRect, { passive: true });
    document.documentElement.addEventListener("pointerleave", function () {
      clearGlow();
    });

    mountTelemetry();
    bindPricePulse();

    var sigRoot = document.getElementById("signalContent");
    if (sigRoot && typeof MutationObserver !== "undefined") {
      var sigObs = new MutationObserver(function () {
        mountTelemetry();
      });
      sigObs.observe(sigRoot, { childList: true, subtree: false });
    }
  }

  window.HaoziTechFx = Object.freeze({
    version: VERSION,
    mountTelemetry: mountTelemetry,
    pulseElement: pulseElement,
    pulse: pulseElement,
    clearGlow: clearGlow,
    init: initTechFx
  });

  function bootAll() {
    initSmartText();
    initTechFx();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", bootAll, { once: true });
  } else {
    bootAll();
  }
})();


// [DO_NOT_DELETE] 四市场分时对齐与迷你分时图 (Sparkline) 同步引擎：严格遵循 CN/HK/US/CRYPTO 市场时钟并与实时行情尾点保持一致
/* ============================================================================
 * HaoziIntradayEngine v20.5.0 — Unified Real Intraday Alignment & Visual Engine
 * 4-Market Clock (CN / HK / US America/New_York / CRYPTO 5m), Strict Guards,
 * Dual-Color Watershed ECharts Main Chart & 4-State SVG Mini Sparklines
 * ============================================================================ */
(function () {
  "use strict";

  const ENGINE_VERSION = (window.HAOZI_VERSION && window.HAOZI_VERSION.full) || "32.15.2";
  const CHAMPAGNE_AVG_COLOR = "#E8C682";

  function clampNum(v, lo, hi) {
    return Math.max(lo, Math.min(hi, v));
  }

  function escHtml(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function detectRegion(secid, regionHint) {
    const h = String(regionHint || "").trim().toUpperCase();
    if (h === "CN" || h === "HK" || h === "US" || h === "CRYPTO") return h;
    const s = String(secid || "").trim().toUpperCase();
    if (s.startsWith("CRYPTO.")) return "CRYPTO";
    if (/^(100|105|106|107)\./.test(s)) return "US";
    if (/^(116|124)\./.test(s)) return "HK";
    return "CN";
  }

  function isIndexSecid(secid) {
    const s = String(secid || "").trim().toUpperCase();
    if (!s) return false;
    if (/^(100|124)\./.test(s)) return true;
    if (/^1\.000\d{3}$/.test(s)) return true;
    if (/^0\.399\d{3}$/.test(s)) return true;
    if (s === "105.NDX" || s === "107.NDX" || s === "100.SPX" || s === "100.DJIA" || s === "100.HSI") return true;
    return false;
  }

  function normalizeDateISO(raw) {
    const s = String(raw || "").trim();
    if (!s) return "";
    if (/^\d{8}$/.test(s)) return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
    const m = /^(\d{4}-\d{2}-\d{2})/.exec(s);
    return m ? m[1] : "";
  }

  function extractHHMM(raw) {
    const s = String(raw == null ? "" : raw).trim();
    if (!s) return "";
    const m = s.match(/(\d{1,2}):(\d{2})/);
    if (m) return `${m[1].padStart(2, "0")}:${m[2]}`;
    const d34 = s.match(/^(\d{1,2})(\d{2})$/);
    if (d34) {
      const hh = Number(d34[1]);
      const mm = Number(d34[2]);
      if (hh <= 23 && mm <= 59) return `${d34[1].padStart(2, "0")}:${d34[2]}`;
    }
    return s.slice(-5);
  }

  function hhmmToMins(hhmm) {
    const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || "").trim());
    if (!m) return null;
    const hh = Number(m[1]);
    const mm = Number(m[2]);
    if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return null;
    return hh * 60 + mm;
  }

  function getMarketNow(region, nowDate) {
    const reg = detectRegion("", region);
    const dt = nowDate instanceof Date ? nowDate : new Date();
    const tz = reg === "US" ? "America/New_York" : "Asia/Shanghai";
    try {
      const parts = new Intl.DateTimeFormat("en-CA", {
        timeZone: tz,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      }).formatToParts(dt);
      const map = {};
      for (let i = 0; i < parts.length; i += 1) map[parts[i].type] = parts[i].value;
      const hRaw = Number(map.hour);
      const hh = Number.isFinite(hRaw) ? (hRaw === 24 ? 0 : hRaw) : 0;
      const mm = Number(map.minute) || 0;
      const dateStr = `${map.year}-${map.month}-${map.day}`;
      const hhmm = `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
      const bMin = Math.floor(mm / 5) * 5;
      const bucket5m = `${String(hh).padStart(2, "0")}:${String(bMin).padStart(2, "0")}`;
      return { date: dateStr, hhmm, mins: hh * 60 + mm, bucket5m, bucket5mMins: hh * 60 + bMin };
    } catch (_) {
      const offsetMs = (reg === "US" ? -5 : 8) * 3600000;
      const f = new Date(dt.getTime() + offsetMs);
      const y = f.getUTCFullYear();
      const mo = String(f.getUTCMonth() + 1).padStart(2, "0");
      const da = String(f.getUTCDate()).padStart(2, "0");
      const hh = f.getUTCHours();
      const mm = f.getUTCMinutes();
      const bMin = Math.floor(mm / 5) * 5;
      return {
        date: `${y}-${mo}-${da}`,
        hhmm: `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`,
        mins: hh * 60 + mm,
        bucket5m: `${String(hh).padStart(2, "0")}:${String(bMin).padStart(2, "0")}`,
        bucket5mMins: hh * 60 + bMin,
      };
    }
  }

  function isTradingMinute(region, hhmm, isHalfDay) {
    const mins = hhmmToMins(hhmm);
    if (mins === null) return false;
    const reg = detectRegion("", region);
    if (reg === "CRYPTO") return true;
    if (reg === "US") return mins >= 570 && mins <= (isHalfDay ? 780 : 960);
    if (reg === "HK") {
      if (isHalfDay) return mins >= 570 && mins <= 720;
      return (mins >= 570 && mins <= 720) || (mins >= 780 && mins <= 960);
    }
    return (mins >= 570 && mins <= 690) || (mins >= 780 && mins <= 900);
  }

  function defaultTotalSlots(region, isHalfDay) {
    const reg = detectRegion("", region);
    if (reg === "CRYPTO") return 288;
    if (reg === "US") return isHalfDay ? 211 : 391;
    if (reg === "HK") return isHalfDay ? 151 : 331;
    return 241;
  }

  function timeToSlot(region, hhmm, totalSlots, isHalfDay) {
    const mins = hhmmToMins(hhmm);
    if (mins === null) return null;
    const reg = detectRegion("", region);
    if (reg === "CRYPTO") return clampNum(Math.floor(mins / 5), 0, 287);
    if (reg === "US") {
      const maxS = totalSlots > 1 ? totalSlots - 1 : (isHalfDay ? 210 : 390);
      return clampNum(mins - 570, 0, maxS);
    }
    if (reg === "HK") {
      if (mins <= 720) return clampNum(mins - 570, 0, 150);
      if (isHalfDay || (totalSlots > 0 && totalSlots <= 160)) return 150;
      if (mins < 780) return 150;
      return clampNum(150 + (mins - 780), 150, 330);
    }
    if (mins <= 690) return clampNum(mins - 570, 0, 120);
    if (mins < 780) return 120;
    return clampNum(120 + (mins - 780), 120, 240);
  }

  function readMarketOpen(obj) {
    if (!obj || typeof obj !== "object") return undefined;
    if (typeof obj.market_open === "boolean") return obj.market_open;
    if (typeof obj.is_open === "boolean") return obj.is_open;
    return undefined;
  }

  function resolveStatus(obj) {
    if (!obj || typeof obj !== "object") return "unavailable";
    if (obj._empty) return "unavailable";
    const s = String(obj.status || "").trim().toLowerCase();
    if (s === "live" || s === "prev_day" || s === "unavailable" || s === "loading") return s;
    const pts = Array.isArray(obj.points) ? obj.points : (Array.isArray(obj.p) ? obj.p : []);
    if (!pts.length) return "unavailable";
    if (obj.stale || obj.is_prev_day || readMarketOpen(obj) === false) return "prev_day";
    return "live";
  }

  function canMutateLiveIntraday(obj, region, nowDate) {
    if (!obj || typeof obj !== "object") return false;
    if (obj._empty || obj.stale === true || obj.is_prev_day === true) return false;
    if (obj.mode === "daily_fallback" || obj.mode === "20d") return false;
    const status = resolveStatus(obj);
    if (status !== "live") return false;
    if (readMarketOpen(obj) === false) return false;
    if (region === "CRYPTO") return true;
    const tradeDate = normalizeDateISO(obj.trade_date || obj.date || obj.d);
    const mktNow = getMarketNow(region, nowDate);
    return Boolean(tradeDate && mktNow.date && tradeDate === mktNow.date);
  }

  function alignIntradayTail(intraObj, q, regionHint, nowDate) {
    if (!intraObj || !Array.isArray(intraObj.points) || !intraObj.points.length || !q) return false;
    const px = Number(q.price);
    if (!Number.isFinite(px) || !(px > 0)) return false;
    const region = detectRegion(intraObj.secid || q.secid, intraObj.region || regionHint);
    if (!canMutateLiveIntraday(intraObj, region, nowDate)) return false;

    const pc = Number(q.prev_close);
    if (Number.isFinite(pc) && pc > 0 && !(Number(intraObj.prev_close) > 0)) {
      intraObj.prev_close = pc;
    }

    const pts = intraObj.points;
    const isIdx = isIndexSecid(intraObj.secid || q.secid);
    const mktNow = getMarketNow(region, nowDate);
    const lastPt = pts[pts.length - 1];
    if (!lastPt || typeof lastPt !== "object") {
      pts[pts.length - 1] = { t: region === "CRYPTO" ? mktNow.bucket5m : mktNow.hhmm, p: px, avg: isIdx ? null : null, v: 0, vol: 0 };
      return true;
    }

    const secid = String(intraObj.secid || q.secid || "");
    const isRolling24h = Boolean(q.is_rolling_24h || intraObj.is_rolling_24h || region === "CRYPTO");
    let qVolAligned = NaN;
    if (!isRolling24h && q.volume !== null && q.volume !== undefined && Number.isFinite(Number(q.volume)) && Number(q.volume) >= 0) {
      const vFmt = window.HaoziVolumeFmt;
      const qUnit = vFmt ? vFmt.inferUnit(secid, q.volume_unit) : (q.volume_unit || "lot");
      const iUnit = vFmt ? vFmt.inferUnit(secid, intraObj.volume_unit) : qUnit;
      qVolAligned = Number(q.volume);
      if (qUnit === "share" && iUnit === "lot") qVolAligned = qVolAligned / 100;
      else if (qUnit === "lot" && iUnit === "share") qVolAligned = qVolAligned * 100;
    }
    const sumPtsVol = (endExclusive) => {
      let total = 0;
      for (let i = 0; i < endExclusive; i += 1) {
        const pt = pts[i];
        if (!pt || typeof pt !== "object") continue;
        const pv = Number(pt.v != null ? pt.v : (pt.vol != null ? pt.vol : (pt.volume || 0)));
        if (Number.isFinite(pv) && pv > 0) total += pv;
      }
      return total;
    };

    const lastT = extractHHMM(lastPt.t || lastPt.time || "");
    const nextAvg = isIdx ? null : (lastPt.avg != null && Number.isFinite(Number(lastPt.avg)) && Number(lastPt.avg) > 0 ? Number(lastPt.avg) : null);
    if (region === "CRYPTO") {
      const lastMins = hhmmToMins(lastT);
      const curMins = mktNow.bucket5mMins;
      const fwdDiff = lastMins !== null ? ((curMins - lastMins + 1440) % 1440) : 0;
      if (lastMins !== null && fwdDiff > 0 && fwdDiff <= 720) {
        pts.push({ t: mktNow.bucket5m, p: px, avg: nextAvg, v: 0, vol: 0 });
        if (pts.length > 288) pts.shift();
      } else {
        lastPt.p = px;
        if (isIdx) lastPt.avg = null;
      }
    } else {
      const isHalfDay = Boolean(intraObj.is_half_day);
      const curHHMM = mktNow.hhmm;
      if (isTradingMinute(region, curHHMM, isHalfDay) && lastT && lastT.includes(":") && curHHMM > lastT) {
        const prevSumVol = Number.isFinite(qVolAligned) ? sumPtsVol(pts.length) : 0;
        const incVol = Number.isFinite(qVolAligned) ? Math.max(0, qVolAligned - prevSumVol) : 0;
        pts.push({ t: curHHMM, p: px, avg: nextAvg, v: incVol, vol: incVol });
      } else {
        lastPt.p = px;
        if (isIdx) lastPt.avg = null;
        if (Number.isFinite(qVolAligned)) {
          const prevSumVol = sumPtsVol(pts.length - 1);
          const curLastV = Number(lastPt.v != null ? lastPt.v : (lastPt.vol != null ? lastPt.vol : (lastPt.volume || 0)));
          const nextLastV = Math.max(Number.isFinite(curLastV) ? curLastV : 0, Math.max(0, qVolAligned - prevSumVol));
          lastPt.v = nextLastV;
          lastPt.vol = nextLastV;
        }
      }
    }
    if (Number.isFinite(qVolAligned)) intraObj.volume = qVolAligned;
    if (Number.isFinite(Number(q.amount)) && Number(q.amount) > 0) intraObj.amount = Number(q.amount);
    intraObj.latest = px;
    if (Number(intraObj.prev_close) > 0) {
      intraObj.change_pct = Number((((px / Number(intraObj.prev_close)) - 1) * 100).toFixed(2));
    }
    return true;
  }

  function alignWlSparkTail(wlSparks, secid, q, hooks, nowDate) {
    if (!secid || !q || !wlSparks) return false;
    let raw = wlSparks[secid];
    if (!raw || raw._empty) return false;
    const px = Number(q.price);
    if (!Number.isFinite(px) || !(px > 0)) return false;
    if (Array.isArray(raw)) return false;
    const region = detectRegion(secid, raw.region || (hooks && typeof hooks.region === "function" ? hooks.region(secid) : ""));
    const _liveOverride = Boolean(!q.is_prev_day && Number(q.source_prio || 0) >= 4 && raw.mode !== "daily_fallback" && raw.mode !== "20d");
    if (!canMutateLiveIntraday(raw, region, nowDate) && !_liveOverride) return false;

    const pc = Number(q.prev_close);
    if (Number.isFinite(pc) && pc > 0) {
      raw.prev_close = pc;
      if (raw.pc != null) raw.pc = pc;
    }
    const pts = Array.isArray(raw.points) ? raw.points : (Array.isArray(raw.p) ? raw.p : (Array.isArray(raw.prices) ? raw.prices : null));
    if (!pts || !pts.length) return false;

    const mktNow = getMarketNow(region, nowDate);
    const isHalfDay = Boolean(raw.is_half_day);
    const totalSlots = Number(raw.total_slots) > 0 ? Number(raw.total_slots) : defaultTotalSlots(region, isHalfDay);
    const last = pts[pts.length - 1];

    if (typeof last === "number") {
      pts[pts.length - 1] = px;
    } else if (Array.isArray(last) && last.length >= 2) {
      last[1] = px;
    } else if (last && typeof last === "object") {
      const lastT = extractHHMM(last.t != null ? last.t : (last.time || ""));
      if (region === "CRYPTO") {
        const lastMins = hhmmToMins(lastT);
        const curMins = mktNow.bucket5mMins;
        const fwdDiff = lastMins !== null ? ((curMins - lastMins + 1440) % 1440) : 0;
        if (lastMins !== null && fwdDiff > 0 && fwdDiff <= 720) {
          pts.push({ t: mktNow.bucket5m, p: px });
          if (pts.length > 288) pts.shift();
          raw.last_t = mktNow.bucket5m;
          raw.raw_count = pts.length;
          raw.progress = 1;
        } else {
          last.p = px;
        }
      } else {
        const curHHMM = mktNow.hhmm;
        const canAppend = isTradingMinute(region, curHHMM, isHalfDay) && lastT && lastT.includes(":") && curHHMM > lastT;
        if (canAppend) {
          pts.push({ t: curHHMM, p: px });
          raw.last_t = curHHMM;
          raw.raw_count = Math.max(Number(raw.raw_count || 0) + 1, pts.length);
          const slot = timeToSlot(region, curHHMM, totalSlots, isHalfDay);
          if (slot !== null && totalSlots > 1) {
            raw.progress = Number(clampNum(slot / (totalSlots - 1), 0, 1).toFixed(4));
          }
        } else if (Object.prototype.hasOwnProperty.call(last, "p") || (!Object.prototype.hasOwnProperty.call(last, "price") && !Object.prototype.hasOwnProperty.call(last, "c") && !Object.prototype.hasOwnProperty.call(last, "close"))) {
          last.p = px;
        } else if (Object.prototype.hasOwnProperty.call(last, "price")) {
          last.price = px;
        } else if (Object.prototype.hasOwnProperty.call(last, "c")) {
          last.c = px;
        } else {
          last.close = px;
        }
      }
    }
    if (Array.isArray(raw.p) && raw.p !== pts && raw.p.length) {
      if (typeof raw.p[raw.p.length - 1] === "number") raw.p[raw.p.length - 1] = px;
    }
    if (Number.isFinite(raw.min)) raw.min = Math.min(raw.min, px);
    if (Number.isFinite(raw.max)) raw.max = Math.max(raw.max, px);
    raw.latest = px;
    raw.ts = Date.now();
    return true;
  }

  function formatVolHuman(v, opts) {
    if (window.HaoziVolumeFmt) return window.HaoziVolumeFmt.formatVolume(v, opts);
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0) return "--";
    if (n >= 1e8) return `${(n / 1e8).toFixed(2)}亿`;
    if (n >= 1e4) return `${(n / 1e4).toFixed(2)}万`;
    return Math.round(n).toLocaleString();
  }

  function formatStatusHtml(d, opts) {
    const o = opts || {};
    const fmtPrice = o.fmtPrice || ((v, dec) => (Number.isFinite(Number(v)) ? Number(v).toFixed(dec != null ? dec : 2) : "--"));
    const fmtPct = o.fmtPct || ((v) => (Number.isFinite(Number(v)) ? `${Number(v) >= 0 ? "+" : ""}${Number(v).toFixed(2)}%` : "--"));
    const dec = Number.isFinite(Number(o.decimals)) ? Number(o.decimals) : 2;

    if (o.loading) {
      return `<span class="hz-intra-status is-loading"><span class="hz-intra-dot" aria-hidden="true"></span>分时获取中…</span>`;
    }
    if (!d || !Array.isArray(d.points) || !d.points.length) {
      return `<span class="hz-intra-status is-unavailable"><span class="hz-intra-dot" aria-hidden="true"></span>暂无实时分时</span><button type="button" class="hz-intra-retry-btn" data-hz-intra-retry="1">重新获取</button>`;
    }
    const status = resolveStatus(d);
    const region = detectRegion(d.secid, d.region);
    const tradeDate = normalizeDateISO(d.trade_date || d.date || d.d);
    const mmdd = tradeDate ? tradeDate.slice(5, 10) : "";
    const isLive = status === "live" && readMarketOpen(d) !== false;
    const prev = Number(o.prev);
    const last = Number(o.last);
    const pctStr = prev > 0 && Number.isFinite(last) ? fmtPct(((last / prev) - 1) * 100) : "--";
    const storeQ = (d.secid && window.HaoziQuoteStore && typeof window.HaoziQuoteStore.get === "function") ? window.HaoziQuoteStore.get(d.secid) : null;
    const ptSumVol = d.points.reduce((acc, pt) => {
      const pv = Number(pt && (pt.v != null ? pt.v : (pt.vol != null ? pt.vol : (pt.volume || 0))));
      return acc + (Number.isFinite(pv) && pv > 0 ? pv : 0);
    }, 0);
    const totVol = (o.totalVol != null && Number(o.totalVol) > 0)
      ? Number(o.totalVol)
      : (Number(d.volume) > 0 ? Number(d.volume) : (ptSumVol > 0 ? ptSumVol : Number(storeQ && storeQ.volume)));
    const totAmt = (o.totalAmt != null && Number(o.totalAmt) > 0)
      ? Number(o.totalAmt)
      : (Number(d.amount) > 0 ? Number(d.amount) : Number(storeQ && storeQ.amount));
    const volUnit = d.volume_unit || (storeQ && storeQ.volume_unit) || undefined;
    const volPart = (Number.isFinite(totVol) && totVol > 0) ? ` · 量 ${formatVolHuman(totVol, { secid: d.secid, volumeUnit: volUnit })}` : "";
    const amtPart = (Number.isFinite(totAmt) && totAmt > 0 && window.HaoziVolumeFmt) ? ` · 额 ${window.HaoziVolumeFmt.formatAmount(totAmt, { secid: d.secid })}` : "";
    const metaText = `昨收 ${fmtPrice(prev, dec)} · 最新 ${fmtPrice(last, dec)} (${pctStr})${volPart}${amtPart}`;

    if (isLive) {
      const badge = region === "CRYPTO" ? `24H 实时分时${mmdd ? ` · ${mmdd}` : ""}` : `${mmdd || "今日"} 实时分时`;
      return `<span class="hz-intra-status is-live"><span class="hz-intra-dot" aria-hidden="true"></span>${escHtml(badge)}</span><span class="hz-intra-meta">${escHtml(metaText)}</span>`;
    }
    const _bjW = new Date(Date.now() + 8 * 3600000);
    const _bjDateW = `${_bjW.getUTCFullYear()}-${String(_bjW.getUTCMonth() + 1).padStart(2, "0")}-${String(_bjW.getUTCDate()).padStart(2, "0")}`;
    const _bjWkW = _bjW.getUTCDay();
    const _bjHmW = _bjW.getUTCHours() * 100 + _bjW.getUTCMinutes();
    const _tdW = String(d.trade_date || "").slice(0, 10);
    const _isTodayW = Boolean(_tdW && _tdW === _bjDateW);
    const _isLunchW = status === "lunch" || (_isTodayW && _bjWkW >= 1 && _bjWkW <= 5 && ((region === "HK" && _bjHmW >= 1200 && _bjHmW < 1300) || (region !== "HK" && region !== "US" && _bjHmW >= 1130 && _bjHmW < 1300)));
    const _isAuctionW = status === "auction" || (_isTodayW && _bjWkW >= 1 && _bjWkW <= 5 && region !== "US" && _bjHmW >= 915 && _bjHmW < 930);
    const prevLabel = _isLunchW
      ? `午间休市 · ${mmdd || "今日"} 早盘分时`
      : (_isAuctionW
        ? `集合竞价 · ${mmdd || "今日"} 分时`
        : (_isTodayW || status === "post_close"
          ? `今日已收盘 · ${mmdd || "今日"} 分时`
          : `休市 · 上一交易日 ${mmdd || "--"} 真实分时`));
    return `<span class="hz-intra-status is-prev-day"><span class="hz-intra-dot" aria-hidden="true"></span>${escHtml(prevLabel)}</span><span class="hz-intra-meta">${escHtml(metaText)}</span>`;
  }

  function hexOrCssToRgba(colorStr, alpha) {
    const s = String(colorStr || "").trim();
    const a = clampNum(Number(alpha), 0, 1);
    const mHex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(s);
    if (mHex) {
      let h = mHex[1];
      if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
      const r = parseInt(h.slice(0, 2), 16);
      const g = parseInt(h.slice(2, 4), 16);
      const b = parseInt(h.slice(4, 6), 16);
      return `rgba(${r},${g},${b},${a})`;
    }
    const mRgb = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/i.exec(s);
    if (mRgb) return `rgba(${mRgb[1]},${mRgb[2]},${mRgb[3]},${a})`;
    return s || `rgba(148,163,184,${a})`;
  }

  function renderMainChart(ctx) {
    const {
      chart,
      subEl,
      v94SubEl,
      data: d,
      loading,
      secid: secidIn,
      colors,
      decimals,
      glassTooltipCss,
      buildSkeleton,
      fmtPrice,
      fmtPct,
      lastSecid,
    } = ctx;

    if (!chart) return null;

    if (loading && (!d || !Array.isArray(d.points) || !d.points.length)) {
      if (!lastSecid || lastSecid !== String((d && d.secid) || secidIn || "")) {
        chart.clear();
        chart.__hzIntradayRenderSig = "";
      }
      const loadHtml = formatStatusHtml(null, { loading: true });
      if (subEl) subEl.innerHTML = loadHtml;
      if (v94SubEl) v94SubEl.innerHTML = loadHtml;
      return { cleared: true, loading: true, lastSecid: "" };
    }

    const pts = (d && Array.isArray(d.points)) ? d.points : [];
    if (!pts.length) {
      chart.clear();
      const emptyHtml = formatStatusHtml(null, { loading: false });
      if (subEl) subEl.innerHTML = emptyHtml;
      if (v94SubEl) v94SubEl.innerHTML = emptyHtml;
      return { cleared: true, loading: false, lastSecid: "" };
    }

    const secid = String((d && d.secid) || secidIn || "");
    const region = detectRegion(secid, d && d.region);
    const isIdx = isIndexSecid(secid);
    const skel = typeof buildSkeleton === "function" ? buildSkeleton(secid) : { slots: [] };
    const toPosNum = (v) => {
      const n = (v === null || v === undefined || v === "") ? NaN : Number(v);
      return (Number.isFinite(n) && n > 0) ? n : null;
    };

    const ptMap = new Map();
    for (let i = 0; i < pts.length; i += 1) {
      const p = pts[i];
      const t = extractHHMM(p && p.t);
      if (t) ptMap.set(t, p);
    }

    const useSkeleton = Array.isArray(skel.slots) && skel.slots.length > 0 && pts.some((p) => skel.slots.includes(extractHHMM(p && p.t)));
    const times = useSkeleton ? skel.slots : pts.map((p) => extractHHMM(p && p.t) || (p && p.t) || "");
    const prices = useSkeleton
      ? times.map((t) => (ptMap.has(t) ? toPosNum(ptMap.get(t).p) : null))
      : pts.map((p) => toPosNum(p && p.p));
    const avgs = isIdx
      ? times.map(() => null)
      : (useSkeleton
        ? times.map((t) => (ptMap.has(t) ? toPosNum(ptMap.get(t).avg) : null))
        : pts.map((p) => toPosNum(p && p.avg)));

    const rawPrices = pts
      .map((p) => toPosNum(p && p.p))
      .filter((v) => v !== null);
    if (!rawPrices.length) {
      chart.clear();
      const emptyHtml = formatStatusHtml(null, { loading: false });
      if (subEl) subEl.innerHTML = emptyHtml;
      if (v94SubEl) v94SubEl.innerHTML = emptyHtml;
      return { cleared: true, loading: false, lastSecid: "" };
    }

    const prev = (Number(d.prev_close) > 0) ? Number(d.prev_close) : Number(rawPrices[0] || 0);
    const last = Number(rawPrices[rawPrices.length - 1] || 0);
    const up = last >= prev;
    const _baseDec = Number.isFinite(Number(decimals)) ? Number(decimals) : 2;
    const _refPx = Math.abs(prev > 0 ? prev : last);
    const dec = _refPx > 0 && _refPx < 0.0001
      ? Math.max(_baseDec, 8)
      : (_refPx > 0 && _refPx < 0.01
        ? Math.max(_baseDec, Math.min(8, Math.max(6, Math.ceil(-Math.log10(_refPx)) + 3)))
        : (_refPx > 0 && _refPx < 1 ? Math.max(_baseDec, 4) : _baseDec));
    const status = resolveStatus(d);
    const isLivePulse = status === "live" && readMarketOpen(d) !== false;
    const hasAvgSeries = !isIdx && avgs.some((v) => v !== null);
    const ma15Intra = prices.map((_, idx) => {
      if (prices[idx] === null) return null;
      let sum = 0, cnt = 0;
      for (let j = Math.max(0, idx - 14); j <= idx; j += 1) {
        if (prices[j] !== null) { sum += prices[j]; cnt += 1; }
      }
      return cnt >= 3 ? Number((sum / cnt).toFixed(4)) : null;
    });
    const benchObj = (!isIdx && d && d.benchmark_intraday && Array.isArray(d.benchmark_intraday.points) && Number(d.benchmark_intraday.prev_close) > 0 && prev > 0)
      ? d.benchmark_intraday
      : null;
    const benchName = benchObj ? String(benchObj.name || "大盘指数") : "";
    const benchSeries = (() => {
      if (!benchObj) return [];
      const bMap = new Map();
      const bPrev = Number(benchObj.prev_close);
      for (let i = 0; i < benchObj.points.length; i += 1) {
        const bp = benchObj.points[i];
        const bt = extractHHMM(bp && bp.t);
        const bv = toPosNum(bp && bp.p);
        if (bt && bv !== null) bMap.set(bt, prev * (bv / bPrev));
      }
      return times.map((t, idx) => (prices[idx] !== null && bMap.has(t) ? Number(bMap.get(t).toFixed(4)) : null));
    })();
    const hasBenchSeries = benchSeries.some((v) => v !== null);

    const statusHtml = formatStatusHtml(d, { loading: false, prev, last, decimals: dec, fmtPrice, fmtPct });
    if (subEl) subEl.innerHTML = statusHtml;
    if (v94SubEl) v94SubEl.innerHTML = statusHtml;

    const yDec = prev > 0 && prev < 0.01 ? 8 : (prev > 0 && prev < 1 ? 6 : 4);
    const _validPrices = rawPrices.filter((v) => Number.isFinite(v) && v > 0);
    const _baseArr = _validPrices.length ? _validPrices : (prev > 0 ? [prev] : [1]);
    const dataMin = prev > 0 ? Math.min(prev, ..._baseArr) : Math.min(..._baseArr);
    const dataMax = prev > 0 ? Math.max(prev, ..._baseArr) : Math.max(..._baseArr);
    const rawSpan = Math.max(0, dataMax - dataMin);
    const minTickStep = Math.pow(10, -dec);
    let yMin, yMax, pctMin, pctMax, yInterval, pctInterval;
    if (prev > 0 && Number.isFinite(prev)) {
      if (rawSpan < Math.max(prev * 1e-6, 1e-12) && Math.abs(dataMax - prev) < Math.max(prev * 1e-6, 1e-12)) {
        const half = Math.max(prev * 0.01, minTickStep * 2, Math.pow(10, -yDec) * 4);
        yMin = Math.max(0, prev - half);
        yMax = prev + half;
      } else {
        const pad = Math.max(rawSpan * 0.10, prev * 0.004, minTickStep * 2, Math.pow(10, -yDec) * 4);
        yMin = Math.max(0, dataMin - pad);
        yMax = dataMax + pad;
      }
      if (!(yMax > yMin) || !Number.isFinite(yMax - yMin)) {
        const fbHalf = Math.max(prev * 0.01, 1e-4);
        yMin = Math.max(0, prev - fbHalf);
        yMax = prev + fbHalf;
      }
      pctMin = ((yMin - prev) / prev) * 100;
      pctMax = ((yMax - prev) / prev) * 100;
      yInterval = (yMax - yMin) / 4;
      pctInterval = (pctMax - pctMin) / 4;
    }

    // === v31.25.0 Smart Near-Cost Intraday Overlay + Dual-Y-Axis Sync ===
    let _intraCostOv = null;
    try {
      const _cEng = window.HaoziCustodyEngine || null;
      const _cHold = _cEng ? _cEng.findHoldingWithMeta(secid, Array.isArray(ctx.holdings) ? ctx.holdings : [window.__v1060AutopilotHolds]) : null;
      const _lastValidTmp = rawPrices.length ? rawPrices[rawPrices.length - 1] : prev;
      if (_cEng && _cHold && prev > 0) {
        _intraCostOv = _cEng.buildIntradayCostOverlay(
          { prevClose: prev, lastPrice: _lastValidTmp, yMin, yMax },
          _cHold,
          { secid, decimals: dec, isLight: Boolean(ctx.isLight), isIndex: Boolean(isIdx) }
        );
        if (_intraCostOv && _intraCostOv.showLine && _intraCostOv.syncedAxis) {
          yMin = _intraCostOv.syncedAxis.yMin;
          yMax = _intraCostOv.syncedAxis.yMax;
          yInterval = _intraCostOv.syncedAxis.yInterval;
          pctMin = _intraCostOv.syncedAxis.pctMin;
          pctMax = _intraCostOv.syncedAxis.pctMax;
          pctInterval = _intraCostOv.syncedAxis.pctInterval;
        }
      }
    } catch (_) {}

    let lastIdx = -1;
    let lastVal = NaN;
    let hiIdx = -1;
    let hiVal = -Infinity;
    let loIdx = -1;
    let loVal = Infinity;
    for (let i = 0; i < prices.length; i += 1) {
      const pv = prices[i];
      if (pv === null) continue;
      lastIdx = i;
      lastVal = pv;
      if (pv > hiVal) { hiVal = pv; hiIdx = i; }
      if (pv < loVal) { loVal = pv; loIdx = i; }
    }
    if (lastIdx >= 0) {
      for (let i = lastIdx + 1; i < prices.length; i += 1) {
        prices[i] = null;
        avgs[i] = null;
      }
    }

    const upColor = colors.up || "#ff5f6d";
    const downColor = colors.down || "#2bd4a2";
    const tailColor = up ? upColor : downColor;

    const mpData = [];
    if (hiIdx >= 0) {
      mpData.push({
        name: "最高",
        coord: [times[hiIdx], hiVal],
        symbol: "circle",
        symbolSize: 5,
        itemStyle: { color: upColor },
        label: {
          show: true, position: "top", distance: 3,
          formatter: () => `高 ${fmtPrice(hiVal, dec)}`,
          color: upColor, fontSize: 10, fontFamily: colors.fontMono,
          backgroundColor: colors.tooltipBg, borderColor: upColor, borderWidth: 1, borderRadius: 3, padding: [1, 4],
        },
      });
    }
    if (loIdx >= 0 && loIdx !== hiIdx) {
      mpData.push({
        name: "最低",
        coord: [times[loIdx], loVal],
        symbol: "circle",
        symbolSize: 5,
        itemStyle: { color: downColor },
        label: {
          show: true, position: "bottom", distance: 3,
          formatter: () => `低 ${fmtPrice(loVal, dec)}`,
          color: downColor, fontSize: 10, fontFamily: colors.fontMono,
          backgroundColor: colors.tooltipBg, borderColor: downColor, borderWidth: 1, borderRadius: 3, padding: [1, 4],
        },
      });
    }

    const isCnSkel = useSkeleton && region === "CN";
    const xKeySet = new Set(["09:30", "11:30", "12:00", "15:00", "16:00"]);
    const rawVols = useSkeleton
      ? times.map((t) => (ptMap.has(t) ? Number(ptMap.get(t).v != null ? ptMap.get(t).v : (ptMap.get(t).vol != null ? ptMap.get(t).vol : (ptMap.get(t).volume || 0))) : null))
      : pts.map((p) => Number(p && p.v != null ? p.v : (p && p.vol != null ? p.vol : (p && p.volume || 0))));
    const vols = rawVols.map((v, idx) => {
      if (v === null || !Number.isFinite(v)) return null;
      const curP = prices[idx] != null ? Number(prices[idx]) : prev;
      const refP = idx > 0 && prices[idx - 1] != null ? Number(prices[idx - 1]) : prev;
      return { value: v, itemStyle: { color: curP >= refP ? upColor : downColor, opacity: 0.72 } };
    });

    const isSinglePoint = rawPrices.length === 1;
    const hasBounds = Number.isFinite(hiVal) && Number.isFinite(loVal) && hiVal >= loVal;
    const isFlatLine = !hasBounds || Math.abs(hiVal - loVal) < 1e-12;
    let lineColor = tailColor;
    let areaGrad;
    if (prev > 0 && hasBounds) {
      if (loVal >= prev) {
        lineColor = upColor;
        areaGrad = new window.echarts.graphic.LinearGradient(0, 0, 0, 1, [
          { offset: 0, color: hexOrCssToRgba(upColor, 0.22) },
          { offset: 1, color: hexOrCssToRgba(upColor, 0.02) },
        ]);
      } else if (hiVal <= prev) {
        lineColor = downColor;
        areaGrad = new window.echarts.graphic.LinearGradient(0, 0, 0, 1, [
          { offset: 0, color: hexOrCssToRgba(downColor, 0.02) },
          { offset: 1, color: hexOrCssToRgba(downColor, 0.2) },
        ]);
      } else {
        const _prevStop = Math.max(0, Math.min(1, (hiVal - prev) / Math.max(1e-9, hiVal - loVal)));
        const _areaStop = Math.min(0.98, Math.max(0.02, _prevStop));
        lineColor = new window.echarts.graphic.LinearGradient(0, 0, 0, 1, [
          { offset: 0, color: upColor },
          { offset: _prevStop, color: upColor },
          { offset: Math.min(0.9999, _prevStop + 0.0001), color: downColor },
          { offset: 1, color: downColor },
        ]);
        areaGrad = new window.echarts.graphic.LinearGradient(0, 0, 0, 1, [
          { offset: 0, color: hexOrCssToRgba(upColor, 0.22) },
          { offset: Math.max(0.01, _areaStop - 0.02), color: hexOrCssToRgba(upColor, 0.03) },
          { offset: _areaStop, color: "rgba(0,0,0,0)" },
          { offset: Math.min(0.99, _areaStop + 0.02), color: hexOrCssToRgba(downColor, 0.03) },
          { offset: 1, color: hexOrCssToRgba(downColor, 0.2) },
        ]);
      }
    } else {
      const _prevStop = (prev > 0 && yMax > yMin) ? Math.min(0.98, Math.max(0.02, (yMax - prev) / (yMax - yMin))) : 0.5;
      areaGrad = new window.echarts.graphic.LinearGradient(0, 0, 0, 1, [
        { offset: 0, color: hexOrCssToRgba(upColor, 0.22) },
        { offset: Math.max(0.01, _prevStop - 0.02), color: hexOrCssToRgba(upColor, 0.03) },
        { offset: _prevStop, color: "rgba(0,0,0,0)" },
        { offset: Math.min(0.99, _prevStop + 0.02), color: hexOrCssToRgba(downColor, 0.03) },
        { offset: 1, color: hexOrCssToRgba(downColor, 0.2) },
      ]);
    }

    const option = {
      animation: false,
      axisPointer: {
        link: [{ xAxisIndex: "all" }],
        lineStyle: { color: colors.muted, width: 1, type: "dashed" },
      },
      legend: {
        show: true,
        top: 2,
        left: dec >= 6 ? 78 : 58,
        right: dec >= 6 ? 78 : 58,
        itemWidth: 14,
        itemHeight: 3,
        itemGap: 16,
        icon: "roundRect",
        selectedMode: true,
        textStyle: { color: colors.text, fontSize: 12, fontWeight: 500, fontFamily: colors.fontUi },
        inactiveColor: colors.muted,
        data: [
          { name: "分时", itemStyle: { color: tailColor } },
          ...(hasAvgSeries ? [{ name: "均价", itemStyle: { color: CHAMPAGNE_AVG_COLOR } }] : []),
          { name: "分时15均", itemStyle: { color: "#b794f4" } },
          ...(hasBenchSeries && benchName ? [{ name: benchName, itemStyle: { color: "#60a5fa" } }] : []),
        ],
      },
      grid: [
        { left: dec >= 6 ? 80 : 62, right: dec >= 6 ? 80 : 62, top: 30, height: "62%", containLabel: false },
        { left: dec >= 6 ? 80 : 62, right: dec >= 6 ? 80 : 62, top: "73%", height: "23%", containLabel: false },
      ],
      tooltip: {
        trigger: "axis",
        confine: true,
        hideDelay: 15000,
        enterable: true,
        backgroundColor: colors.tooltipBg,
        borderColor: colors.tooltipBorder,
        borderWidth: 1,
        textStyle: { color: colors.tooltipText, fontSize: 11, fontFamily: colors.fontUi },
        extraCssText: glassTooltipCss || "",
        formatter: (arr) => {
          const p = (arr || []).find((x) => x.seriesName === "分时") || (arr && arr[0]);
          if (!p || p.data === null || p.data === undefined) return "";
          const pv = Number(typeof p.data === "object" ? p.data.value : p.data);
          if (!Number.isFinite(pv)) return "";
          const pct = prev > 0 ? ((pv / prev) - 1) * 100 : null;
          const pctCol = pct === null ? colors.muted : (pct >= 0 ? upColor : downColor);
          const pctHtml = pct !== null ? `<span style="color:${pctCol};font-weight:700;margin-left:6px">${escHtml(fmtPct(pct))}</span>` : "";
          const a = (arr || []).find((x) => x.seriesName === "均价");
          const av = a && a.data != null ? Number(typeof a.data === "object" ? a.data.value : a.data) : NaN;
          let avgLine = "";
          if (hasAvgSeries && Number.isFinite(av) && av > 0) {
            const devPct = ((pv / av) - 1) * 100;
            const devCol = devPct >= 0 ? upColor : downColor;
            avgLine = `<div style="display:flex;justify-content:space-between;gap:12px;margin-top:2px"><span style="color:${CHAMPAGNE_AVG_COLOR}">均价</span><span style="font-family:${colors.fontMono}">${escHtml(fmtPrice(av, dec))} <span style="color:${devCol}">(偏离 ${escHtml(fmtPct(devPct))})</span></span></div>`;
          }
          const vIt = (arr || []).find((x) => x.seriesName === "成交量");
          const vv = vIt && vIt.data != null ? Number(typeof vIt.data === "object" ? vIt.data.value : vIt.data) : NaN;
          const _vStoreQ = (secid && window.HaoziQuoteStore && typeof window.HaoziQuoteStore.get === "function") ? window.HaoziQuoteStore.get(secid) : null;
          const _vUnit = (d && d.volume_unit) || (_vStoreQ && _vStoreQ.volume_unit) || undefined;
          const volLine = Number.isFinite(vv) && vv >= 0
            ? `<div style="display:flex;justify-content:space-between;gap:12px;margin-top:2px"><span style="color:${colors.muted}">成交量</span><span style="font-family:${colors.fontMono}">${escHtml(formatVolHuman(vv, { secid, volumeUnit: _vUnit }))}</span></div>`
            : "";
          const bIt = (arr || []).find((x) => benchName && x.seriesName === benchName);
          const bv = bIt && bIt.data != null ? Number(typeof bIt.data === "object" ? bIt.data.value : bIt.data) : NaN;
          let benchLine = "";
          if (hasBenchSeries && Number.isFinite(bv) && prev > 0) {
            const bPct = ((bv / prev) - 1) * 100;
            const bCol = bPct >= 0 ? upColor : downColor;
            const relStr = pct !== null ? ` (强弱 ${escHtml(fmtPct(pct - bPct))})` : "";
            benchLine = `<div style="display:flex;justify-content:space-between;gap:12px;margin-top:2px"><span style="color:#60a5fa">${escHtml(benchName)}</span><span style="font-family:${colors.fontMono};color:${bCol}">${escHtml(fmtPct(bPct))}${relStr}</span></div>`;
          }
          const m15It = (arr || []).find((x) => x.seriesName === "分时15均");
          const m15v = m15It && m15It.data != null ? Number(typeof m15It.data === "object" ? m15It.data.value : m15It.data) : NaN;
          const m15Line = Number.isFinite(m15v) && m15v > 0
            ? `<div style="display:flex;justify-content:space-between;gap:12px;margin-top:2px"><span style="color:#b794f4">分时15均</span><span style="font-family:${colors.fontMono}">${escHtml(fmtPrice(m15v, dec))}</span></div>`
            : "";
          return `<div style="min-width:190px;font-size:12px;line-height:1.55"><div style="font-weight:700;margin-bottom:5px;font-family:${colors.fontMono};color:${colors.text}">${escHtml(p.axisValue)}</div><div style="display:flex;justify-content:space-between;gap:12px"><span style="color:${colors.muted}">现价</span><span style="font-family:${colors.fontMono};font-weight:700">${escHtml(fmtPrice(pv, dec))}${pctHtml}</span></div>${avgLine}${m15Line}${benchLine}${volLine}</div>`;
        },
      },
      xAxis: [
        {
          type: "category", gridIndex: 0, data: times, boundaryGap: true,
          axisLine: { lineStyle: { color: colors.line } },
          axisTick: { show: false },
          axisLabel: {
            color: colors.muted, fontSize: 10, fontFamily: colors.fontMono,
            interval: isCnSkel ? 0 : "auto", showMinLabel: true, showMaxLabel: true, hideOverlap: true,
            formatter: (val) => {
              const s = String(val || "");
              if (isCnSkel) {
                if (s === "13:00") return "";
                if (s === "11:30") return "{key|11:30/13:00}";
                if (s === "09:30" || s === "15:00") return `{key|${s}}`;
                if (s === "10:30" || s === "14:00") return `{norm|${s}}`;
                return "";
              }
              return xKeySet.has(s) ? `{key|${s}}` : s;
            },
            rich: {
              key: { color: colors.text, fontWeight: 700, fontSize: 11.5, fontFamily: colors.fontMono },
              norm: { color: colors.muted, fontSize: 11, fontFamily: colors.fontMono },
            },
          },
        },
        {
          type: "category", gridIndex: 1, data: times, boundaryGap: true,
          axisLine: { show: false }, axisTick: { show: false }, axisLabel: { show: false },
        },
      ],
      yAxis: [
        {
          type: "value", gridIndex: 0, scale: true, min: yMin, max: yMax, interval: yInterval,
          axisLabel: { color: colors.muted, fontSize: 11, fontFamily: colors.fontMono, formatter: (v) => fmtPrice(v, dec) },
          splitLine: { lineStyle: { color: colors.grid, type: "dashed" } },
        },
        {
          type: "value", gridIndex: 1, splitNumber: 2,
          min: 0, max: (v) => (v && v.max > 0 ? v.max : 1),
          axisLabel: { show: false }, splitLine: { show: false },
        },
        {
          type: "value", gridIndex: 0, position: "right", min: pctMin, max: pctMax, interval: pctInterval,
          axisLine: { show: false }, axisTick: { show: false }, splitLine: { show: false },
          axisLabel: {
            show: prev > 0, fontSize: 11, fontFamily: colors.fontMono,
            color: (v) => {
              const n = Number(v);
              return (!Number.isFinite(n) || Math.abs(n) < 0.005) ? colors.muted : (n > 0 ? upColor : downColor);
            },
            formatter: (v) => {
              const n = Number(v);
              if (!Number.isFinite(n)) return "";
              return Math.abs(n) < 0.005 ? "0.00%" : `${n > 0 ? "+" : ""}${n.toFixed(2)}%`;
            },
          },
        },
      ],
      series: [
        {
          name: "分时", type: "line", xAxisIndex: 0, yAxisIndex: 0, data: prices,
          smooth: 0.12,
          showSymbol: isSinglePoint, symbol: isSinglePoint ? "circle" : "emptyCircle", symbolSize: isSinglePoint ? 6 : 4,
          itemStyle: { color: tailColor },
          connectNulls: true, lineStyle: { width: 2.25, color: lineColor, cap: "round", join: "round", shadowBlur: 6, shadowColor: hexOrCssToRgba(tailColor, 0.28) },
          areaStyle: { color: areaGrad, origin: prev > 0 ? prev : "auto" },
          markLine: {
            silent: true, symbol: "none", animation: false,
            data: [
              ...(_intraCostOv && _intraCostOv.showLine && _intraCostOv.markLineItem ? [_intraCostOv.markLineItem] : []),
              ...(prev > 0 ? [{
                yAxis: prev,
                lineStyle: { color: colors.muted, type: [4, 4], width: 1.1, opacity: 0.72 },
                label: {
                  show: true, position: "insideStartTop", distance: 4,
                  formatter: () => `昨收 ${fmtPrice(prev, dec)}`,
                  color: colors.muted, fontSize: 10, fontWeight: 600, fontFamily: colors.fontMono,
                  backgroundColor: colors.tooltipBg, borderColor: colors.line, borderWidth: 1, borderRadius: 4, padding: [1, 5],
                },
              }] : []),
              ...(lastIdx >= 0 && Number.isFinite(lastVal) ? [{
                yAxis: lastVal,
                lineStyle: { color: hexOrCssToRgba(tailColor, 0.52), type: "dotted", width: 1.1 },
                label: {
                  show: true, position: "end", distance: 4,
                  formatter: () => fmtPrice(lastVal, dec),
                  color: "#ffffff", backgroundColor: tailColor, borderRadius: 4, padding: [2, 6],
                  fontSize: 10, fontWeight: 700, fontFamily: colors.fontMono,
                },
              }] : []),
            ],
          },
          markPoint: { silent: true, animation: false, data: mpData },
        },
        {
          name: "均价", type: "line", xAxisIndex: 0, yAxisIndex: 0,
          data: hasAvgSeries ? avgs : [],
          smooth: 0.18,
          showSymbol: false, connectNulls: true,
          lineStyle: { color: CHAMPAGNE_AVG_COLOR, width: 1.75, opacity: 0.96, cap: "round" },
        },
        {
          name: "分时15均", type: "line", xAxisIndex: 0, yAxisIndex: 0,
          data: ma15Intra,
          smooth: 0.24,
          showSymbol: false, connectNulls: true,
          lineStyle: {
            color: (() => {
              try {
                const s = getComputedStyle(document.documentElement).getPropertyValue("--lx").trim();
                return s || "#b794f4";
              } catch (_) { return "#b794f4"; }
            })(),
            width: 1.35, type: [4, 3], opacity: 0.80, cap: "round",
          },
        },
        ...(hasBenchSeries ? [{
          name: benchName, type: "line", xAxisIndex: 0, yAxisIndex: 0,
          data: benchSeries,
          smooth: 0.18,
          showSymbol: false, connectNulls: true,
          lineStyle: { color: "#60a5fa", width: 1.35, type: [2, 3], opacity: 0.88, cap: "round" },
        }] : []),
        {
          name: "最新价脉冲", type: "effectScatter", coordinateSystem: "cartesian2d", xAxisIndex: 0, yAxisIndex: 0,
          silent: true, z: 12, showEffectOn: "render",
          rippleEffect: { brushType: "stroke", scale: 3.2, period: 2.4 },
          symbolSize: 7, itemStyle: { color: tailColor, shadowBlur: 8, shadowColor: tailColor },
          label: {
            show: lastIdx >= 0 && Number.isFinite(lastVal),
            position: (lastIdx >= 0 && times.length > 0 && lastIdx > times.length * 0.56) ? "left" : "right",
            distance: 10,
            formatter: () => {
              if (!(lastIdx >= 0 && Number.isFinite(lastVal))) return "";
              const pct = prev > 0 ? ((lastVal / prev) - 1) * 100 : null;
              const arrow = pct === null ? "" : (pct >= 0 ? "▲" : "▼");
              const pctStr = pct !== null ? ` ${fmtPct(pct)}` : "";
              return ` ${arrow} ${fmtPrice(lastVal, dec)}${pctStr}  `;
            },
            color: tailColor,
            fontSize: 10.5,
            fontWeight: 600,
            fontFamily: "-apple-system, BlinkMacSystemFont, 'SF Mono', Menlo, Consolas, monospace",
            backgroundColor: colors.tooltipBg,
            borderColor: tailColor,
            borderWidth: 1,
            borderRadius: 999,
            padding: [3, 10, 3, 9],
            shadowBlur: 10,
            shadowColor: "rgba(0,0,0,0.28)",
          },
          data: (lastIdx >= 0 && Number.isFinite(lastVal)) ? [[times[lastIdx], lastVal]] : [],
        },
        {
          name: "成交量", type: "bar", xAxisIndex: 1, yAxisIndex: 1, data: vols, barMaxWidth: 5,
          markLine: (() => {
            const _posV = (vols || []).map((v) => Number((v && typeof v === "object") ? v.value : v)).filter((n) => Number.isFinite(n) && n > 0);
            if (_posV.length < 5) return undefined;
            const _avgV = _posV.reduce((a, b) => a + b, 0) / _posV.length;
            return {
              silent: true,
              symbol: ["none", "none"],
              animation: false,
              lineStyle: { color: colors.muted || "#94a3b8", type: "dashed", width: 1, opacity: 0.48 },
              label: { show: true, position: "insideEndTop", formatter: "均量", color: colors.muted || "#94a3b8", fontSize: 10, distance: 2 },
              data: [{ yAxis: _avgV }],
            };
          })(),
        },
      ],
    };

    const _holdSigI = _intraCostOv ? `${_intraCostOv.showLine ? 1 : 0}:${_intraCostOv.cost || ""}:${_intraCostOv.badgeText || ""}` : "0";
    const _rSig = `${secid}|${pts.length}|${Number.isFinite(lastVal) ? lastVal : ""}|${prev}|${status}|${colors.up || ""}|${colors.down || ""}|${decimals}|${_holdSigI}`;
    if (!(lastSecid && lastSecid === secid && chart.__hzIntradayRenderSig === _rSig)) {
      chart.__hzIntradayRenderSig = _rSig;
      chart.setOption(option, (lastSecid && lastSecid === secid) ? { notMerge: false, lazyUpdate: true } : { notMerge: true });
      if (window.HaoziCustodyEngine && typeof chart.getDom === "function") {
        window.HaoziCustodyEngine.mountDockedCostPill(
          chart.getDom(),
          (_intraCostOv && !_intraCostOv.showLine && _intraCostOv.badgeText)
            ? { position: "intra-far", text: _intraCostOv.badgeText }
            : null
        );
      }
    }

    return {
      cleared: false,
      lastSecid: secid,
      meta: {
        secid, times, useSkeleton, prev, yMin, yMax,
        isMarketOpen: isLivePulse,
        status,
        hasAvgSeries,
        isUp: Number.isFinite(lastVal) ? (lastVal >= prev) : up,
        maxVal: Number.isFinite(hiVal) ? hiVal : -Infinity,
        minVal: Number.isFinite(loVal) ? loVal : Infinity,
        len: times.length,
      },
      intradayKey: `${secid}|${pts.length}|${status}`,
    };
  }

  function normalizeSparkEntry(raw, secid, fallbackPrev, marketIsOpen) {
    if (!raw) return null;
    if (raw._empty || resolveStatus(raw) === "unavailable") {
      return { status: "unavailable", points: [], prev_close: 0, progress: 0, market_open: false, mode: "intraday", region: detectRegion(secid, raw.region) };
    }
    const ptsRaw = Array.isArray(raw) ? raw : (Array.isArray(raw.points) ? raw.points : (Array.isArray(raw.p) ? raw.p : (Array.isArray(raw.prices) ? raw.prices : [])));
    const region = detectRegion(secid, raw && raw.region);
    const isHalfDay = Boolean(raw && raw.is_half_day);
    let totalSlots = defaultTotalSlots(region, isHalfDay);
    let prev = 0;
    let progress = null;
    let marketOpen = null;
    let rawCount = 0;
    let lastT = "";
    const status = resolveStatus(raw);
    if (raw && typeof raw === "object" && !Array.isArray(raw)) {
      const rawPrev = Number(raw.prev_close != null ? raw.prev_close : (raw.pre_close != null ? raw.pre_close : raw.pc));
      if (Number.isFinite(rawPrev) && rawPrev > 0) prev = rawPrev;
      if (Number(raw.total_slots) > 0) totalSlots = Number(raw.total_slots);
      if (raw.progress !== undefined && raw.progress !== null && Number.isFinite(Number(raw.progress))) {
        progress = clampNum(Number(raw.progress), 0, 1);
      }
      const rawMktOpen = readMarketOpen(raw);
      if (typeof rawMktOpen === "boolean") marketOpen = rawMktOpen;
      if (Number(raw.raw_count) > 0) rawCount = Number(raw.raw_count);
      if (typeof raw.last_t === "string") lastT = raw.last_t;
    }

    const rawTimes = (raw && typeof raw === "object" && !Array.isArray(raw) && Array.isArray(raw.t)) ? raw.t : null;
    const points = [];
    for (let i = 0; i < ptsRaw.length; i += 1) {
      const pt = ptsRaw[i];
      if (typeof pt === "number" && Number.isFinite(pt) && pt > 0) {
        const tVal = rawTimes && i < rawTimes.length ? extractHHMM(rawTimes[i]) : "";
        points.push({ t: tVal, p: pt });
      } else if (Array.isArray(pt) && pt.length >= 2) {
        const pVal = Number(pt[1]);
        if (Number.isFinite(pVal) && pVal > 0) points.push({ t: extractHHMM(pt[0]), p: pVal });
      } else if (pt && typeof pt === "object") {
        const pVal = Number(pt.p != null ? pt.p : (pt.price != null ? pt.price : (pt.c != null ? pt.c : pt.close)));
        if (Number.isFinite(pVal) && pVal > 0) points.push({ t: extractHHMM(pt.t != null ? pt.t : pt.time), p: pVal });
      }
    }
    if (!points.length) {
      return { status: "unavailable", points: [], prev_close: 0, progress: 0, market_open: false, mode: "intraday", region };
    }
    if (!(prev > 0)) prev = Number(fallbackPrev) > 0 ? Number(fallbackPrev) : points[0].p;
    if (!lastT) {
      for (let i = points.length - 1; i >= 0; i -= 1) {
        if (points[i].t && points[i].t.includes(":")) { lastT = points[i].t; break; }
      }
    }
    if (marketOpen === null) {
      if (region === "CRYPTO") marketOpen = true;
      else if (region === "CN" && typeof marketIsOpen === "boolean") marketOpen = marketIsOpen;
      else marketOpen = false;
    }
    if (status === "prev_day") marketOpen = false;
    if (progress === null) {
      const slot = timeToSlot(region, lastT, totalSlots, isHalfDay);
      if (slot !== null && totalSlots > 1) progress = clampNum(slot / (totalSlots - 1), 0, 1);
      else if (rawCount > 0 && totalSlots > 1) progress = clampNum((rawCount - 1) / (totalSlots - 1), 0, 1);
      else progress = 1;
    }
    return {
      status,
      points,
      prev_close: prev,
      total_slots: totalSlots,
      progress,
      market_open: marketOpen,
      mode: "intraday",
      region,
      is_half_day: isHalfDay,
      trade_date: normalizeDateISO(raw.trade_date || raw.date || raw.d),
    };
  }

  function buildSparkSvg(ctx) {
    const {
      secid,
      raw,
      item,
      width = 190,
      height = 24,
      uidPrefix = "wlg",
      marketIsOpen,
      metaMap,
    } = ctx;

    const fallbackPrev = (() => {
      const px = Number(item && item.price);
      const pct = Number(item && item.change_pct);
      if (Number.isFinite(px) && px > 0 && Number.isFinite(pct) && pct > -99) {
        return px / (1 + pct / 100);
      }
      return 0;
    })();

    const padLeft = 3;
    const padRight = height >= 48 ? 10 : 7;
    const padY = height >= 48 ? 6 : 3;
    const innerW = Math.max(10, width - padLeft - padRight);
    const innerH = Math.max(6, height - padY * 2);
    const midY = padY + innerH / 2;

    if (!raw) {
      if (metaMap) metaMap.delete(secid);
      return `<div class="wl-spark-loading spark-shimmer" aria-hidden="true"></div>`;
    }

    const norm = normalizeSparkEntry(raw, secid, fallbackPrev, marketIsOpen);
    if (!norm || norm.status === "unavailable" || !norm.points.length) {
      if (metaMap) metaMap.delete(secid);
      return `<svg class="wl-spark-svg is-unavailable" viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" aria-label="暂无实时分时">
        <line class="wl-spark-base" x1="${padLeft}" y1="${midY.toFixed(1)}" x2="${(width - padRight).toFixed(1)}" y2="${midY.toFixed(1)}" vector-effect="non-scaling-stroke"/>
      </svg>`;
    }

    const { points, prev_close: _normPrev, progress, mode, total_slots: totalSlots, region, status, is_half_day: isHalfDay } = norm;
    let prev = _normPrev;
    // v20.5.0 SSOT lock: ensure sparkline baseline & tail point color/position ALWAYS match live quote text (prevents red dot + green pct mismatch)
    if (item && Number(item.price) > 0 && points.length > 0 && status !== "prev_day") {
      const _itPx = Number(item.price);
      const _itPc = Number(item.prev_close);
      const _itPct = Number(item.change_pct);
      if (Number.isFinite(_itPc) && _itPc > 0) {
        prev = _itPc;
      } else if (Number.isFinite(_itPct) && _itPct > -99 && !(prev > 0)) {
        prev = _itPx / (1 + _itPct / 100);
      }
      const _lastPt = points[points.length - 1];
      if (_lastPt && Math.abs(Number(_lastPt.p) - _itPx) > 1e-6) {
        points[points.length - 1] = Object.assign({}, _lastPt, { p: _itPx });
      }
    }
    let maxDiff = prev * 0.004;
    for (let i = 0; i < points.length; i += 1) {
      const df = Math.abs(points[i].p - prev);
      if (df > maxDiff) maxDiff = df;
    }
    const scaleY = (innerH / 2) / Math.max(maxDiff, 1e-6);
    const isCryptoSpark = region === "CRYPTO";
    const effActiveW = isCryptoSpark ? innerW : Math.max(4, innerW * progress);
    const denom = Math.max(1, points.length - 1);

    let useTimeSlots = !isCryptoSpark && totalSlots > 1 && points.length > 1 && points.every((pt) => pt.t && pt.t.includes(":"));
    let parsedSlots = null;
    if (useTimeSlots) {
      parsedSlots = points.map((pt) => timeToSlot(region, pt.t, totalSlots, isHalfDay));
      let prevSl = -1;
      for (let i = 0; i < parsedSlots.length; i += 1) {
        const sl = parsedSlots[i];
        if (sl === null || (prevSl >= 0 && sl < prevSl - 3)) {
          useTimeSlots = false;
          break;
        }
        prevSl = sl;
      }
    }

    let coords;
    if (points.length === 1) {
      const y = clampNum(midY - (points[0].p - prev) * scaleY, padY, padY + innerH);
      coords = [[padLeft, y], [padLeft + Math.max(4, Math.min(innerW, effActiveW)), y]];
    } else if (useTimeSlots && parsedSlots) {
      coords = points.map((pt, idx) => {
        const slot = parsedSlots[idx];
        const ratio = slot !== null ? (slot / (totalSlots - 1)) : ((idx / denom) * progress);
        const x = padLeft + Math.min(innerW, Math.max(0, ratio * innerW));
        const y = clampNum(midY - (pt.p - prev) * scaleY, padY, padY + innerH);
        return [x, y];
      });
      if (progress >= 0.999 && coords.length && coords[coords.length - 1][0] < padLeft + innerW - 1) {
        coords.push([padLeft + innerW, coords[coords.length - 1][1]]);
      }
    } else {
      coords = points.map((pt, idx) => {
        const x = padLeft + (idx / denom) * effActiveW;
        const y = clampNum(midY - (pt.p - prev) * scaleY, padY, padY + innerH);
        return [x, y];
      });
    }

    const xRatios = coords.slice(0, points.length).map(([cx]) => cx / Math.max(1, width));
    if (metaMap) metaMap.set(secid, { points, prev, progress, item, mode, status, xRatios });

    const lastPt = points[points.length - 1];
    const lastCoord = coords[coords.length - 1];
    const delta = lastPt.p - prev;
    const toneCls = Math.abs(delta) < 1e-6 ? "is-flat" : (delta > 0 ? "is-up" : "is-down");
    const safeUid = `${uidPrefix}-${String(secid).replace(/[^a-zA-Z0-9_-]/g, "_")}`;
    const strokeUid = `${safeUid}-st`;
    const isLive = status === "live" && readMarketOpen(norm) !== false;
    const stateCls = isLive ? "is-live" : "is-prev-day";

    const polyPts = coords.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
    const areaD = `M ${coords[0][0].toFixed(1)} ${midY.toFixed(1)} `
      + coords.map(([x, y]) => `L ${x.toFixed(1)} ${y.toFixed(1)}`).join(" ")
      + ` L ${lastCoord[0].toFixed(1)} ${midY.toFixed(1)} Z`;

    const dotLeftPct = clampNum((lastCoord[0] / width) * 100, 0.5, 99.5).toFixed(2);
    const dotTopPct = clampNum((lastCoord[1] / height) * 100, 4, 96).toFixed(2);
    const sizeCls = height >= 48 ? "is-lg" : "";
    const pulseHtml = isLive
      ? `<span class="wl-spark-pulse-el wl-spark-pulse ${toneCls} ${sizeCls}" style="left:${dotLeftPct}%;top:${dotTopPct}%" aria-hidden="true"></span>`
      : "";
    const dotHtml = `<span class="wl-spark-dot-el wl-spark-dot ${toneCls} ${sizeCls}" style="left:${dotLeftPct}%;top:${dotTopPct}%" aria-hidden="true"></span>`;

    return `<svg class="wl-spark-svg ${stateCls}" viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" aria-hidden="true">
      <defs>
        <linearGradient id="${safeUid}" gradientUnits="userSpaceOnUse" x1="0" y1="${padY}" x2="0" y2="${(padY + innerH).toFixed(1)}">
          <stop offset="0%" style="stop-color:var(--up);stop-opacity:0.24"/>
          <stop offset="50%" style="stop-color:var(--up);stop-opacity:0.02"/>
          <stop offset="50%" style="stop-color:var(--down);stop-opacity:0.02"/>
          <stop offset="100%" style="stop-color:var(--down);stop-opacity:0.22"/>
        </linearGradient>
        <linearGradient id="${strokeUid}" gradientUnits="userSpaceOnUse" x1="0" y1="${padY}" x2="0" y2="${(padY + innerH).toFixed(1)}">
          <stop offset="0%" style="stop-color:var(--up);stop-opacity:1"/>
          <stop offset="50%" style="stop-color:var(--up);stop-opacity:1"/>
          <stop offset="50%" style="stop-color:var(--down);stop-opacity:1"/>
          <stop offset="100%" style="stop-color:var(--down);stop-opacity:1"/>
        </linearGradient>
      </defs>
      <line class="wl-spark-base" x1="${padLeft}" y1="${midY.toFixed(1)}" x2="${(width - padRight).toFixed(1)}" y2="${midY.toFixed(1)}" vector-effect="non-scaling-stroke"/>
      <path class="wl-spark-area" d="${areaD}" fill="url(#${safeUid})"/>
      <polyline class="wl-spark-line ${toneCls}" style="stroke:url(#${strokeUid})" points="${polyPts}" vector-effect="non-scaling-stroke"/>
    </svg>${pulseHtml}${dotHtml}`;
  }

  window.HaoziIntradayEngine = Object.freeze({
    version: ENGINE_VERSION,
    detectRegion,
    isIndexSecid,
    normalizeDateISO,
    getMarketNow,
    isTradingMinute,
    defaultTotalSlots,
    timeToSlot,
    resolveStatus,
    canMutateLiveIntraday,
    alignIntradayTail,
    alignWlSparkTail,
    formatStatusHtml,
    renderMainChart,
    normalizeSparkEntry,
    buildSparkSvg,
  });
})();


/* ============================================================================
 * v20.5.0 — Windows Unified Strategy × Range × K-Line Signal Comparison Workbench
 * ========================================================================== */
// [DO_NOT_DELETE] 多策略 × 区间 × K 线信号对比工作台：前端消费后端 STRATEGY_REGISTRY 策略清单与 CacheRegistry 缓存回测结果的统一视图
// [TROUBLESHOOTING] 策略对比表为空或指标缺失时，核对后端 /api/analyze 返回的策略键名是否与 STRATEGY_REGISTRY 定义一致
(function initHaoziWinStrategyWorkbench() {
  if (typeof window === "undefined") return;

  const CORE_STRATS = [
    { k: "s1_vol_tgt", l: "双核驭波", desc: "20cm MA35 / 10cm MA40 · 下行控仓45%~100%" },
    { k: "d14a", l: "磐石稳趋", desc: "20cm(-8.5%/+30%) · 10cm(-7%/+18%)自动分轨" },
  ];

  const RANGE_LABELS = {
    "3m": "近3月", "6m": "近6月", "1y": "近1年",
    "2y": "近2年", "3y": "近3年", "all": "全部历史", "custom": "自定义区间",
  };

  function _esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;")
      .replace(/>/g, "&gt;").replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function _fmtPct(v, digits) {
    if (v === null || v === undefined || !Number.isFinite(Number(v))) return "--";
    const n = Number(v);
    const d = digits == null ? 2 : digits;
    if (Math.abs(n) < 0.005) return `${(0).toFixed(d)}%`;
    return `${n > 0 ? "+" : ""}${n.toFixed(d)}%`;
  }

  function _fmtDd(v) {
    if (v === null || v === undefined || !Number.isFinite(Number(v))) return "--";
    return `${Number(v).toFixed(1)}%`;
  }

  function _signCls(v) {
    if (v === null || v === undefined || !Number.isFinite(Number(v))) return "";
    const n = Number(v);
    if (Math.abs(n) < 0.005) return "";
    return n > 0 ? "up" : "down";
  }

  function _actMeta(act) {
    const s = String(act || "").toUpperCase();
    if (s === "BUY") return { txt: "买入", short: "买", cls: "is-buy" };
    if (s === "HOLD") return { txt: "持仓", short: "持", cls: "is-hold" };
    if (s === "SELL" || s === "SELL_HALF") return { txt: "卖出", short: "卖", cls: "is-sell" };
    if (s === "WAIT") return { txt: "观望", short: "观", cls: "is-wait" };
    return null;
  }

  function _countSignals(data) {
    const trades = Array.isArray(data && data.trades) ? data.trades : [];
    let buyCnt = 0;
    let sellCnt = 0;
    let hasForcedEntry = false;
    const seenEntries = new Set();
    for (let i = 0; i < trades.length; i++) {
      const t = trades[i];
      if (!t) continue;
      if (t.entry_date) {
        const eKey = t.entry_idx != null ? `idx:${t.entry_idx}` : (t.entry_id != null ? `id:${t.entry_id}` : `${String(t.entry_date).slice(0, 10)}@${t.entry_price ?? i}`);
        if (!seenEntries.has(eKey)) {
          seenEntries.add(eKey);
          buyCnt++;
        }
        if (t.forced) hasForcedEntry = true;
      }
      if (!t.forced && t.exit_date) sellCnt++;
    }
    const op = data && data.open_position;
    if (!hasForcedEntry && op && op.entry_date) {
      const bars = Array.isArray(data && data.bars) ? data.bars : [];
      const firstDate = bars.length && bars[0] && bars[0].date ? String(bars[0].date).slice(0, 10) : "";
      const opDate = String(op.entry_date).slice(0, 10);
      if (!firstDate || opDate >= firstDate) buyCnt++;
    }
    return { buyCnt, sellCnt };
  }

  function render(data, state) {
    const host = document.getElementById("hzStrategyBenchStrip");
    if (!host || !data) return;
    host.hidden = Boolean(state && state.chartMode === "intraday");

    const cmp = data.comparison || {};
    const m = data.metrics || {};
    const ab = data.auto_best || {};
    const rankArr = Array.isArray(ab.ranking) ? ab.ranking : [];
    const rankByMode = {};
    rankArr.forEach((r) => { if (r && r.mode) rankByMode[r.mode] = r; });
    const resArr = Array.isArray(data.resonance_signals) ? data.resonance_signals : [];
    const resByMode = {};
    resArr.forEach((r) => { if (r && r.mode) resByMode[r.mode] = r; });

    const reqMode = String((state && state.mode) || data.requested_mode || "s1_vol_tgt");
    const effMode = String(data.effective_mode || data.mode || (reqMode === "auto_best" ? "s1_vol_tgt" : reqMode));
    const wfMode = String(ab.best_mode || ab.wf_mode || ab.selected_mode || (reqMode === "auto_best" ? effMode : ""));
    const wfMeta = CORE_STRATS.find((s) => s.k === wfMode);

    const bhObj = cmp.buy_hold || {};
    const bhRet = bhObj.total_return_pct != null ? Number(bhObj.total_return_pct) : (m.benchmark_return_pct != null ? Number(m.benchmark_return_pct) : null);
    const bhDd = bhObj.max_drawdown_pct != null ? Number(bhObj.max_drawdown_pct) : (m.benchmark_max_drawdown_pct != null ? Number(m.benchmark_max_drawdown_pct) : null);

    const items = CORE_STRATS.map((s) => {
      const c = cmp[s.k] || (s.k === "v3_b" ? (cmp.v7_dk_pro || cmp.v7) : (s.k === "s1_vol_tgt" ? (cmp.s1_pure || cmp.dk_swing) : null)) || {};
      const rk = rankByMode[s.k] || {};
      const rs = resByMode[s.k] || {};
      const ret = c.total_return_pct != null ? Number(c.total_return_pct) : (rk.total_return_pct != null ? Number(rk.total_return_pct) : null);
      const dd = c.max_drawdown_pct != null ? Number(c.max_drawdown_pct) : (rk.max_drawdown_pct != null ? Number(rk.max_drawdown_pct) : null);
      const wr = c.win_rate_pct != null ? Number(c.win_rate_pct) : (rk.win_rate_pct != null ? Number(rk.win_rate_pct) : null);
      const tr = c.trade_count != null ? Number(c.trade_count) : (c.trades != null ? Number(c.trades) : (rk.trade_count != null ? Number(rk.trade_count) : null));
      const act = rs.action || rk.action || (s.k === effMode && data.latest ? data.latest.action : "");
      return { ...s, ret, dd, wr, tr, act, isWf: Boolean(rk.is_wf_selected || (wfMode && wfMode === s.k)) };
    });

    const finiteRets = items.map((x) => x.ret).filter((v) => v !== null && Number.isFinite(v));
    const maxRet = finiteRets.length ? Math.max(...finiteRets) : null;
    const allSame = finiteRets.length > 1 && finiteRets.every((v) => Math.abs(v - finiteRets[0]) < 1e-6);
    const maxAbs = Math.max(1, ...finiteRets.map((v) => Math.abs(v)), bhRet !== null && Number.isFinite(bhRet) ? Math.abs(bhRet) : 0);

    const rangeKey = String((state && state.range) || (data.range && data.range.key) || "1y");
    const rangeLbl = rangeKey === "custom" && data.range && data.range.display_start && data.range.display_end
      ? `${data.range.display_start} ~ ${data.range.display_end}`
      : (RANGE_LABELS[rangeKey] || "当前区间");

    const sigCounts = _countSignals(data);
    const isAutoActive = reqMode === "auto_best";
    const autoSub = wfMeta ? `→ ${wfMeta.l}` : "自动优选";
    const effMeta = items.find((x) => x.k === effMode) || items[0] || { l: "当前策略" };
    const resObj = (data && data.latest && data.latest.resonance) || null;
    const _actItems = Array.isArray(items) ? items : [];
    const resTot = _actItems.length > 0 ? _actItems.length : (resObj ? Number(resObj.total ?? 2) : 2);
    const resBull = _actItems.length > 0
      ? _actItems.filter((x) => { const a = String(x.act || "").toUpperCase(); return a === "BUY" || a === "HOLD" || a === "ADD" || a === "STRONG_BUY"; }).length
      : (resObj ? Math.min(resTot, Number(resObj.bullish_count ?? 0)) : null);
    const consensusTxt = (resBull === null || !Number.isFinite(resBull))
      ? ""
      : (resBull <= 0 ? `${resTot}套策略均观望` : (resBull >= resTot ? `${resTot}套策略一致看多` : `${resBull}/${resTot} 策略看多`));
    const consensusCls = (resBull !== null && resBull >= 2) ? "is-bull" : ((resBull !== null && resBull > 0) ? "is-mid" : "is-wait");

    const _pGate = (data && data.purify_gate && typeof data.purify_gate === "object") ? data.purify_gate : null;
    const _sFit = (data && data.strategy_fitness && typeof data.strategy_fitness === "object") ? data.strategy_fitness : null;
    const _fitMap = (_sFit && _sFit.by_mode) ? _sFit.by_mode : {};
    const _pGateHtml = _pGate && _pGate.badge
      ? `<span class="hzp-gate-pill tone-${_esc(_pGate.tone || "neutral")}" title="${_esc(_pGate.reason || "")}">${_pGate.intercepted ? "⛔ " : (_pGate.status === "confirmed" ? "✓ " : "")}${_esc(_pGate.badge)}</span>`
      : "";
    const _fitStripHtml = _sFit && _sFit.summary_text
      ? `<div class="hzp-fitness-strip tone-${_esc(_sFit.recommended_tone || "neutral")}"><span class="hzp-fit-lbl">${_pGate && _pGate.intercepted ? "净水把关" : "风格体检"}</span><span class="hzp-fit-txt">${_esc(_sFit.summary_text)}</span></div>`
      : "";

    const cardsHtml = items.map((it) => {
      const _fitObj = _fitMap[it.k] || null;
      const _fitTagHtml = _fitObj
        ? `<span class="hzp-fit-badge tone-${_esc(_fitObj.tone || "neutral")}" title="近期风格有效性评分 ${_esc(_fitObj.score)} 分">${_esc(_fitObj.status)}</span>`
        : "";
      const _gatedTagHtml = (_fitObj && _fitObj.gated)
        ? `<span class="hzp-gated-tag" title="AlphaPurify 已对此策略看多信号触发防跟风/排雷拦截">已拦截</span>`
        : "";
      const isDirectActive = reqMode === it.k;
      const isEffActive = effMode === it.k;
      const isBest = !allSame && maxRet !== null && it.ret !== null && Math.abs(it.ret - maxRet) < 1e-6 && (it.tr == null || it.tr > 0 || it.ret !== 0);
      const alpha = (it.ret !== null && bhRet !== null && Number.isFinite(it.ret) && Number.isFinite(bhRet)) ? (it.ret - bhRet) : null;
      const barW = (it.ret !== null && Number.isFinite(it.ret)) ? Math.max(6, Math.min(100, Math.round((Math.abs(it.ret) / maxAbs) * 100))) : 0;
      const barCls = it.ret === null || Math.abs(it.ret) < 0.005 ? "is-flat" : (it.ret > 0 ? "is-up" : "is-down");
      const actObj = _actMeta(it.act);
      const activeCls = isDirectActive ? "is-active" : (isEffActive && isAutoActive ? "is-eff-active" : "");

      return `
        <button type="button" class="hz-sw-card ${activeCls}" data-bench-mode="${it.k}" aria-pressed="${isDirectActive ? "true" : "false"}" title="点击切换至「${_esc(it.l)}」并在下方日K图同步查看买卖点信号">
          <div class="hz-sw-top">
            <span class="hz-sw-name">${_esc(it.l)}</span>
            <span class="hz-sw-tags">
              ${isBest ? '<span class="hz-sw-pill is-best">最高</span>' : ""}
              ${isEffActive ? '<span class="hz-sw-pill is-cur">当前</span>' : (it.isWf ? '<span class="hz-sw-pill is-wf">智选</span>' : "")}
              ${_fitTagHtml}${_gatedTagHtml}${actObj ? `<span class="hz-sw-sig ${actObj.cls}">${actObj.short}</span>` : ""}
            </span>
          </div>
          <div class="hz-sw-ret-row">
            <span class="hz-sw-ret ${_signCls(it.ret)}">${_fmtPct(it.ret, 2)}</span>
            ${alpha !== null ? `<span class="hz-sw-alpha ${_signCls(alpha)}">超额 ${_fmtPct(alpha, 1)}</span>` : ""}
          </div>
          <div class="hz-sw-bar"><i class="${barCls}" style="width:${barW}%"></i></div>
          <div class="hz-sw-foot">
            <span>回撤 ${_fmtDd(it.dd)}</span>
            <span>${it.wr !== null && Number.isFinite(it.wr) ? `胜率 ${Math.round(it.wr)}%` : "胜率 --"} · ${it.tr !== null ? `${it.tr}笔` : "--"}</span>
          </div>
        </button>
      `;
    }).join("");

    const _curSid = String((data.meta && data.meta.secid) || data.secid || "").trim();
    const _curCode = _curSid.replace(/^(?:\d+\.|sh|sz|bj)/i, "");
    const _u1Ctx = (typeof window !== "undefined" && window.__hzU1DrillCtx && typeof window.__hzU1DrillCtx === "object")
      ? window.__hzU1DrillCtx : null;
    const _ctxMatched = Boolean(_u1Ctx && ((_curSid && _u1Ctx.secid === _curSid) || (_curCode && _u1Ctx.code === _curCode)));
    const _sigFlagsSrc = (data.sig_flags && typeof data.sig_flags === "object")
      ? data.sig_flags
      : ((data.latest && data.latest.sig_flags && typeof data.latest.sig_flags === "object")
        ? data.latest.sig_flags
        : ((_ctxMatched && _u1Ctx.sig_flags && typeof _u1Ctx.sig_flags === "object") ? _u1Ctx.sig_flags : null));
    const _isBullAct = (a) => { const s = String(a || "").toUpperCase(); return s === "BUY" || s === "HOLD"; };
    const _d15On = _sigFlagsSrc ? Boolean(_sigFlagsSrc.d15) : _isBullAct(resByMode.d14a && resByMode.d14a.action);
    const _s1On = _sigFlagsSrc ? Boolean(_sigFlagsSrc.s1) : _isBullAct(resByMode.s1_vol_tgt && resByMode.s1_vol_tgt.action);
    const _v3bOn = _sigFlagsSrc ? Boolean(_sigFlagsSrc.v3b) : _isBullAct(resByMode.v3_b && resByMode.v3_b.action);
    const _u1StopRef = (() => {
      const cands = [data.u1_stop_ref, _ctxMatched ? _u1Ctx.stop_ref : null, data.latest && data.latest.pre_levels && data.latest.pre_levels.stop_ref];
      for (const v of cands) {
        const n = Number(v);
        if (Number.isFinite(n) && n > 0) return n;
      }
      return null;
    })();
    const _lampPill = (codeLbl, nameLbl, on) =>
      `<span class="v23-lamp ${on ? "is-on" : "is-off"}"><i class="v23-lamp-dot" aria-hidden="true"></i>${codeLbl ? codeLbl + " " : ""}${nameLbl}</span>`;
    const _u1TrinityHtml = `
      <div class="v23-trinity-bar" data-v23-trinity="1">
        <div class="v23-lamp-row">
          <span class="v23-trinity-title">U1 双核信号状态</span>
          ${_lampPill("", "磐石稳趋", _d15On)}
          ${_lampPill("", "双核驭波", _s1On)}
        </div>
        ${_u1StopRef !== null ? `<span class="v23-trinity-stop">组合止损参考价 ¥${_u1StopRef.toFixed(2)}</span>` : ""}
      </div>`;

    host.innerHTML = `
      <div class="hz-sw-head">
        <div class="hz-sw-head-left">
          <span class="hz-sw-range-tag">${_esc(rangeLbl)} · 策略对比</span>
          ${consensusTxt ? `<span class="hz-sw-consensus ${consensusCls}">${_esc(consensusTxt)}</span>` : ""}
          ${_pGateHtml}
          <span class="hz-sw-bh">一直持仓基准 <b class="${_signCls(bhRet)}">${_fmtPct(bhRet, 2)}</b>${bhDd !== null ? ` (回撤 ${_fmtDd(bhDd)})` : ""}</span>
          <button type="button" class="hz-sw-kline-sync" data-win-jump-kline="1" title="点击切回K线并显示买卖点">当前策略「${_esc(effMeta.l)}」：<b>买 ${sigCounts.buyCnt} 次</b> · <b>卖 ${sigCounts.sellCnt} 次</b></button>
        </div>
        <span class="hz-sw-auto-sub" style="opacity:.75;font-size:12px">默认主力：双核驭波 · 10/20cm自动分轨</span>
      </div>
      ${_u1TrinityHtml}
      ${_fitStripHtml}
      <div class="hz-sw-grid">${cardsHtml}</div>
    `;

    window.HaoziWinScrollAnchor?.restore?.();
    if (!host._hzBenchBound) {
      host._hzBenchBound = true;
      host.addEventListener("click", (ev) => {
        const jBtn = ev.target && ev.target.closest ? ev.target.closest("[data-win-jump-kline]") : null;
        if (jBtn) {
          const kBtn = document.querySelector('#v94ChartModeSeg button[data-cmode="kline"]');
          if (kBtn && !kBtn.classList.contains("active")) kBtn.click();
          const hideBtn = document.querySelector('#klineSignalSeg button[data-sigmode="hide"].active');
          if (hideBtn) {
            const autoBtn = document.querySelector('#klineSignalSeg button[data-sigmode="auto"]');
            if (autoBtn) autoBtn.click();
          }
          return;
        }
        const btn = ev.target && ev.target.closest ? ev.target.closest("[data-bench-mode]") : null;
        if (!btn) return;
        const nextMode = btn.dataset.benchMode;
        const sel = document.getElementById("modeSelect");
        if (!sel || !nextMode) return;
        if (sel.value === nextMode) return;
        window.HaoziWinScrollAnchor?.capture?.(btn, "#hzStrategyBenchStrip");
        // Optimistic 0ms highlight before async loadAnalysis completes
        if (typeof host.querySelectorAll === "function") {
          host.querySelectorAll("[data-bench-mode]").forEach((el) => {
            const act = el.dataset.benchMode === nextMode;
            el.classList.toggle("is-active", act);
            if (nextMode !== "auto_best") el.classList.remove("is-eff-active");
            el.setAttribute("aria-pressed", act ? "true" : "false");
          });
        }
        sel.value = nextMode;
        sel.dispatchEvent(new Event("change", { bubbles: true }));
      });
    }
  }

  window.HaoziWinStrategyWorkbench = Object.freeze({ render });
})();


/* ==========================================================================
   v20.5.0 Windows 局域网自动同步监听与手机端自选变更确认弹窗
   - 排序变更：后台自动静默同步并无感刷新自选列表（零弹窗）
   - 增删股票：检测手机端推送的变更提议，在用户空闲时弹出人性化勾选确认框
   ========================================================================== */
(function initV2010WindowsLanAutoSync() {
  if (typeof window === "undefined" || window.__v2010WinLanSyncInstalled) return;
  window.__v2010WinLanSyncInstalled = true;

  const rt = {
    lastRev: 0,
    lastOrderSyncTs: 0,
    lastOrderToastTs: 0,
    activeProposalId: "",
    pendingProposal: null,
    localDismissed: new Set(),
    pollTimer: null,
    deferTimer: null,
    skinApplyTimer: null,
    prevFocusEl: null,
  };

  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function isUserBusyWin() {
    if (document.hidden) return true;
    const ae = document.activeElement;
    if (ae && /^(INPUT|TEXTAREA|SELECT)$/i.test(ae.tagName || "")) return true;
    // Do not interrupt if another modal dialog is currently visible
    if (window.HaoziModalManager?.hasBlockingOverlay?.()) return true;
    const openModals = document.querySelectorAll(".modal-backdrop.open, .modal.open, dialog[open], #settingsModal:not(.hidden)");
    for (const m of openModals) {
      if (m.id === "hzWinLanProposalModal") continue;
      const st = window.getComputedStyle ? window.getComputedStyle(m) : null;
      if (!st || (st.display !== "none" && st.visibility !== "hidden" && Number(st.opacity || 1) > 0.05)) {
        return true;
      }
    }
    if (document.body && (document.body.classList.contains("dragging") || document.body.classList.contains("wl-dragging"))) {
      return true;
    }
    return false;
  }

  function notifyWin(title, body, type) {
    if (typeof window.__hzToast === "function") {
      window.__hzToast(title, body, type || "info", 4200);
    }
  }

  async function apiWin(url, opts) {
    if (typeof window.__hzApi === "function") {
      return await window.__hzApi(url, opts);
    }
    const resp = await fetch(url, {
      method: (opts && opts.method) || "GET",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: opts && opts.body ? (typeof opts.body === "string" ? opts.body : JSON.stringify(opts.body)) : undefined,
    });
    return await resp.json();
  }

  function closeProposalModal() {
    const el = document.getElementById("hzWinLanProposalModal");
    if (el) el.remove();
    rt.activeProposalId = "";
    if (window.HaoziModalManager && typeof window.HaoziModalManager.syncInert === "function") {
      window.HaoziModalManager.syncInert();
    }
    const prevFocus = rt.prevFocusEl;
    rt.prevFocusEl = null;
    if (prevFocus && prevFocus.isConnected && typeof prevFocus.focus === "function") {
      try { prevFocus.focus(); } catch (_) {}
    }
  }

  function showProposalModal(prop) {
    if (!prop || !prop.proposal_id) return;
    if (rt.activeProposalId === prop.proposal_id) return;
    if (isUserBusyWin()) {
      rt.pendingProposal = prop;
      if (!rt.deferTimer) {
        rt.deferTimer = setTimeout(() => {
          rt.deferTimer = null;
          if (rt.pendingProposal && !isUserBusyWin()) {
            const p = rt.pendingProposal;
            rt.pendingProposal = null;
            showProposalModal(p);
          }
        }, 3500);
      }
      return;
    }

    const savedFocus = (document.activeElement instanceof HTMLElement && !document.getElementById("hzWinLanProposalModal")?.contains(document.activeElement))
      ? document.activeElement
      : rt.prevFocusEl;
    closeProposalModal();
    rt.prevFocusEl = savedFocus || null;
    rt.activeProposalId = prop.proposal_id;
    const adds = Array.isArray(prop.add_items) ? prop.add_items : [];
    const rems = Array.isArray(prop.remove_items) ? prop.remove_items : [];
    const addSel = new Set(adds.filter((x) => !x.locally_deleted).map((x) => x.secid));
    const remSel = new Set(rems.filter((x) => Boolean(x.active_deleted)).map((x) => x.secid));
    if (addSel.size === 0 && remSel.size === 0) { rt.activeProposalId = ""; rt.prevFocusEl = null; return; }

    const overlay = document.createElement("div");
    overlay.id = "hzWinLanProposalModal";
    overlay.className = "hz-lan-prop-overlay";
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");
    overlay.setAttribute("aria-labelledby", "hzWpModalTitle");
    overlay.style.cssText = "position:fixed;inset:0;z-index:13100;background:rgba(8,10,16,0.62);backdrop-filter:blur(8px);display:flex;align-items:center;justify-content:center;padding:16px;";

    const card = document.createElement("div");
    card.className = "hz-lan-prop-card";
    card.style.cssText = "width:min(460px,94vw);max-height:82vh;overflow:auto;border-radius:16px;padding:18px 20px;background:var(--panel);color:var(--text);border:1px solid var(--line);box-shadow:0 20px 56px rgba(0,0,0,0.45);";
    overlay.appendChild(card);

    const doDismiss = async () => {
      rt.localDismissed.add(prop.proposal_id);
      closeProposalModal();
      try {
        await apiWin("/api/lan/resolve_proposal", {
          method: "POST",
          body: { proposal_id: prop.proposal_id, action: "dismiss" },
        });
      } catch (_) {}
    };

    const syncApplyButton = () => {
      const selTotal = addSel.size + remSel.size;
      const btnApply = card.querySelector("#hzWpApplyBtn");
      if (btnApply) {
        btnApply.disabled = selTotal === 0;
        btnApply.textContent = `确认同步 (${selTotal})`;
      }
    };

    function renderCard() {
      const selTotal = addSel.size + remSel.size;
      const addRows = adds.length
        ? `<div class="hz-lan-prop-sec-title is-add">手机端新增（勾选加入电脑自选）· ${adds.length} 只</div>
           <div class="hz-lan-prop-list">${adds.map((it) => `
             <label class="hz-lan-prop-row">
               <span class="hz-lan-prop-row-main">
                 <input type="checkbox" data-wp-add="${esc(it.secid)}" ${addSel.has(it.secid) ? "checked" : ""}>
                 <span class="hz-lan-prop-name">${esc(it.name || it.secid)}</span>
                 <span class="hz-lan-prop-code">${esc(it.code || it.secid)}</span>
               </span>
               ${it.locally_deleted ? `<span class="hz-lan-prop-badge is-muted">本端曾删除·默认不勾</span>` : `<span class="hz-lan-prop-badge is-add">新增</span>`}
             </label>`).join("")}</div>`
        : "";
      const remRows = rems.length
        ? `<div class="hz-lan-prop-sec-title is-rem">手机端已删减（勾选从电脑移除）· ${rems.length} 只</div>
           <div class="hz-lan-prop-list">${rems.map((it) => `
             <label class="hz-lan-prop-row">
               <span class="hz-lan-prop-row-main">
                 <input type="checkbox" data-wp-rem="${esc(it.secid)}" ${remSel.has(it.secid) ? "checked" : ""}>
                 <span class="hz-lan-prop-name">${esc(it.name || it.secid)}</span>
                 <span class="hz-lan-prop-code">${esc(it.code || it.secid)}</span>
               </span>
               ${it.active_deleted ? `<span class="hz-lan-prop-badge is-rem">对方主动删除</span>` : `<span class="hz-lan-prop-badge is-muted">对方未收录·默认保留</span>`}
             </label>`).join("")}</div>`
        : "";

      card.innerHTML = `
        <div class="hz-lan-prop-head">
          <div id="hzWpModalTitle" class="hz-lan-prop-title">局域网自选股同步确认</div>
          <button type="button" id="hzWpCloseX" class="hz-lan-prop-close" aria-label="关闭">×</button>
        </div>
        <div class="hz-lan-prop-desc">
          检测到 <b>${esc(prop.device_name || "手机端")}</b> 自选股发生变动（排序已自动静默同步），请确认需要同步的股票：
        </div>
        ${addRows}
        ${remRows}
        <div class="hz-lan-prop-actions">
          <button type="button" class="secondary-btn" id="hzWpSkipBtn" style="padding:7px 14px;">暂不同步</button>
          <button type="button" class="primary-btn" id="hzWpApplyBtn" style="padding:7px 16px;" ${selTotal === 0 ? "disabled" : ""}>确认同步 (${selTotal})</button>
        </div>
      `;

      card.querySelectorAll("[data-wp-add]").forEach((el) => {
        el.onchange = () => {
          const sid = el.dataset.wpAdd || "";
          if (el.checked) addSel.add(sid);
          else addSel.delete(sid);
          syncApplyButton();
        };
      });
      card.querySelectorAll("[data-wp-rem]").forEach((el) => {
        el.onchange = () => {
          const sid = el.dataset.wpRem || "";
          if (el.checked) remSel.add(sid);
          else remSel.delete(sid);
          syncApplyButton();
        };
      });

      const btnX = card.querySelector("#hzWpCloseX");
      const btnSkip = card.querySelector("#hzWpSkipBtn");
      if (btnX) btnX.onclick = doDismiss;
      if (btnSkip) btnSkip.onclick = doDismiss;

      const btnApply = card.querySelector("#hzWpApplyBtn");
      if (btnApply) {
        btnApply.onclick = async () => {
          btnApply.disabled = true;
          btnApply.textContent = "同步中…";
          try {
            const chosenAdds = adds.filter((x) => addSel.has(x.secid));
            const chosenRems = rems.filter((x) => remSel.has(x.secid)).map((x) => x.secid);
            const res = await apiWin("/api/lan/resolve_proposal", {
              method: "POST",
              body: {
                proposal_id: prop.proposal_id,
                action: "apply",
                add_items: chosenAdds,
                remove_secids: chosenRems,
              },
            });
            if (!res || res.ok === false) {
              throw new Error((res && res.error) || "同步失败");
            }
            rt.localDismissed.add(prop.proposal_id);
            closeProposalModal();
            if (typeof window.__hzRefreshWatchlist === "function") {
              await window.__hzRefreshWatchlist({ forceDefaultSort: true });
            }
            const parts = [];
            if (chosenAdds.length) parts.push(`新增 ${chosenAdds.length} 只`);
            if (chosenRems.length) parts.push(`删减 ${chosenRems.length} 只`);
            notifyWin("已同步手机端自选变更", parts.join("，") || "自选股已更新", "success");
          } catch (err) {
            btnApply.disabled = false;
            btnApply.textContent = "重试同步";
            notifyWin("自选同步失败", (err && err.message) || "请稍后重试", "warn");
          }
        };
      }
    }

    overlay.__hzClose = doDismiss;
    renderCard();
    document.body.appendChild(overlay);
    if (window.HaoziModalManager && typeof window.HaoziModalManager.syncInert === "function") {
      window.HaoziModalManager.syncInert();
    }
    const firstFocus = card.querySelector('input[type="checkbox"], #hzWpApplyBtn, #hzWpSkipBtn, #hzWpCloseX');
    if (firstFocus && typeof firstFocus.focus === "function") {
      try { firstFocus.focus(); } catch (_) {}
    }
  }

  async function pollAutoSyncState() {
    if (document.hidden) return;
    try {
      const data = await apiWin("/api/lan/auto_sync_state", { method: "GET" });
      if (!data || !data.ok) return;
      if (data.lan_auto_sync === false) return;

      const rev = Number(data.watchlist_rev || 0);
      const orderTs = Number(data.last_order_sync_ts || 0);
      if (rt.lastRev > 0 && rev > rt.lastRev && orderTs > rt.lastOrderSyncTs) {
        rt.lastOrderSyncTs = orderTs;
        if (!document.body.classList.contains("dragging") && typeof window.__hzRefreshWatchlist === "function") {
          window.__hzRefreshWatchlist({ forceDefaultSort: true }).catch(() => {});
        }
        const now = Date.now();
        if (now - rt.lastOrderToastTs > 15000) {
          rt.lastOrderToastTs = now;
          notifyWin("自选排序已自动同步", `已同步来自${data.last_order_sync_source || "手机端"}的自选股顺序`, "info");
        }
      }
      if (rev > rt.lastRev) rt.lastRev = rev;
      if (orderTs > rt.lastOrderSyncTs) rt.lastOrderSyncTs = orderTs;

      const props = Array.isArray(data.pending_proposals) ? data.pending_proposals : [];
      const nextProp = props.find((p) => p && p.proposal_id && !rt.localDismissed.has(p.proposal_id));
      if (nextProp) {
        showProposalModal(nextProp);
      }
      // v23.0.0: Skin & high-value prefs sync on Windows
      const sk = data.skin_state;
      if (sk && sk.scheme && sk.source && sk.source !== "Windows") {
        let localMeta = { scheme: localStorage.getItem("hz_v91_scheme") || "cyber_monolith", theme: document.documentElement.dataset.theme || "dark", updated_at: 0, explicit: false };
        try { const raw = JSON.parse(localStorage.getItem("hz_v2022_skin_meta") || "null"); if (raw && typeof raw === "object") localMeta = Object.assign(localMeta, raw); } catch (_) {}
        const curScheme = localStorage.getItem("hz_v91_scheme") || "cyber_monolith";
        const curTheme = document.documentElement.dataset.theme || localStorage.getItem("hz_theme") || "dark";
        const diffSkin = sk.scheme !== curScheme || (sk.theme && sk.theme !== "auto" && sk.theme !== curTheme);
        const skFp = `${sk.scheme}|${sk.theme || ""}|${sk.updated_at || 0}`;
        if (diffSkin && !rt.localDismissed.has("skin:" + skFp)) {
          if (sk.explicit && Number(sk.updated_at || 0) > Number(localMeta.updated_at || 0)) {
            rt.localDismissed.add("skin:" + skFp);
            const prevScheme = curScheme, prevTheme = curTheme;
            clearTimeout(rt.skinApplyTimer);
            rt.skinApplyTimer = setTimeout(() => {
              try {
                let _appliedAny = false;
                if (typeof window.applyV91Scheme === "function") { window.applyV91Scheme(sk.scheme, false, { fromSync: true }); _appliedAny = true; }
                const _applyThemeAuto = (window.__hzAppBridge && window.__hzAppBridge.applyTheme) || window.applyTheme;
                let _themeApplied = !(sk.theme && sk.theme !== "auto");
                if (sk.theme && sk.theme !== "auto" && typeof _applyThemeAuto === "function") { _applyThemeAuto(sk.theme, true, true); _themeApplied = true; _appliedAny = true; }
                if (_appliedAny && _themeApplied) {
                  localStorage.setItem("hz_v2022_skin_meta", JSON.stringify({ scheme: sk.scheme, theme: sk.theme || curTheme, updated_at: sk.updated_at, explicit: true, source: sk.source }));
                  const _skName = (Array.isArray(window.V91_SCHEMES) && (window.V91_SCHEMES.find((x) => x.id === sk.scheme) || {}).name) || "专属皮肤";
                  notifyWin("已自动同步手机端皮肤", `已跟随切换至「${_skName}」（若需恢复可在右上角切换）`, "info");
                }
              } catch (_) {}
            }, 2500);
          } else if (!sk.explicit && !document.getElementById("hzWinSkinPromptBar")) {
            rt.localDismissed.add("skin:" + skFp);
            const _skName = (Array.isArray(window.V91_SCHEMES) && (window.V91_SCHEMES.find((x) => x.id === sk.scheme) || {}).name) || "专属皮肤";
            const bar = document.createElement("div");
            bar.id = "hzWinSkinPromptBar";
            bar.style.cssText = "position:fixed;right:20px;bottom:20px;z-index:9996;display:flex;align-items:center;gap:10px;padding:10px 14px;border-radius:12px;background:var(--panel);color:var(--text);border:1px solid var(--line);box-shadow:0 12px 32px rgba(0,0,0,0.42);font-size:12.5px;";
            bar.innerHTML = `<span>检测到手机端使用「<b>${esc(_skName)}</b>」皮肤，是否同步？</span><button type="button" class="primary-btn" id="hzWspYes" style="padding:4px 10px;font-size:12px;">同步</button><button type="button" class="secondary-btn" id="hzWspNo" style="padding:4px 10px;font-size:12px;">保持当前</button>`;
            document.body.appendChild(bar);
            bar.querySelector("#hzWspYes").onclick = () => {
              if (typeof window.applyV91Scheme === "function") window.applyV91Scheme(sk.scheme, false, { fromSync: true });
              const _applyThemeBtn = (window.__hzAppBridge && window.__hzAppBridge.applyTheme) || window.applyTheme;
              if (sk.theme && sk.theme !== "auto" && typeof _applyThemeBtn === "function") _applyThemeBtn(sk.theme, true, true);
              try { localStorage.setItem("hz_v2022_skin_meta", JSON.stringify({ scheme: sk.scheme, theme: sk.theme || curTheme, updated_at: Date.now(), explicit: true, source: "Windows" })); } catch (_) {}
              bar.remove();
            };
            bar.querySelector("#hzWspNo").onclick = () => bar.remove();
            setTimeout(() => { try { bar.remove(); } catch (_) {} }, 18000);
          }
        }
      }
      const pf = data.prefs_state;
      if (pf && pf.updated_at && pf.source && pf.source !== "Windows") {
        const lastPfTs = Number(localStorage.getItem("hz_v2022_prefs_ts") || 0);
        if (Number(pf.updated_at) > lastPfTs) {
          try {
            localStorage.setItem("hz_v2022_prefs_ts", String(pf.updated_at));
            if (pf.kline_ma_prefs && typeof pf.kline_ma_prefs === "object") {
              localStorage.setItem("hz_kline_ma_prefs", JSON.stringify(pf.kline_ma_prefs));
              try { window.dispatchEvent(new CustomEvent("haozi:kline-ma-prefs-synced", { detail: pf.kline_ma_prefs })); } catch (_) {}
            }
          } catch (_) {}
        }
      }
    } catch (_) {}
  }

  function pushWinSkinToBackend(meta) {
    if (!meta || !meta.scheme) return;
    apiWin("/api/lan/prefs_sync", { method: "POST", body: { source: "Windows", skin_meta: meta } }).catch(() => {});
  }
  function startWinLanSync() {
    if (rt.pollTimer) return;
    // Seed current Windows skin state to backend once on boot (explicit=false unless previously set explicitly)
    setTimeout(() => {
      let m = null;
      try { m = JSON.parse(localStorage.getItem("hz_v2022_skin_meta") || "null"); } catch (_) {}
      const seed = (m && m.scheme) ? m : { scheme: localStorage.getItem("hz_v91_scheme") || "cyber_monolith", theme: document.documentElement.dataset.theme || localStorage.getItem("hz_theme") || "dark", updated_at: 0, explicit: false, source: "Windows" };
      pushWinSkinToBackend(seed);
    }, 1500);
    if (!rt.skinBound) {
      rt.skinBound = true;
      window.addEventListener("haozi:win-skin-changed", (ev) => {
        if (ev && ev.detail) pushWinSkinToBackend(ev.detail);
      });
    }
    setTimeout(pollAutoSyncState, 2220);
    rt.pollTimer = setInterval(() => { if (document.hidden) return; pollAutoSyncState(); }, 6000);
  }

  function fmtWinSyncTime(ts) {
    const d = new Date(ts || Date.now());
    return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  }

  async function oneClickSyncNow() {
    const btn = document.getElementById("btnWinOneClickSync");
    const stEl = document.getElementById("winLanSyncStatusText");
    if (btn) { btn.disabled = true; btn.textContent = "正在一键同步…"; }
    if (stEl) stEl.textContent = "正在广播并检测手机端变更…";
    try {
      let m = null;
      try { m = JSON.parse(localStorage.getItem("hz_v2022_skin_meta") || "null"); } catch (_) {}
      const seed = (m && m.scheme) ? m : { scheme: localStorage.getItem("hz_v91_scheme") || "cyber_monolith", theme: document.documentElement.dataset.theme || localStorage.getItem("hz_theme") || "dark", updated_at: Date.now(), explicit: false, source: "Windows" };
      pushWinSkinToBackend(seed);
      try {
        const disc = await apiWin("/api/lan/discovery");
        if (disc && disc.ok && disc.url) {
          const ipInp = document.getElementById("sLanSyncUrl");
          if (ipInp && !ipInp.value) ipInp.value = disc.url;
        }
      } catch (_) {}
      await pollAutoSyncState();
      const tStr = fmtWinSyncTime(Date.now());
      if (stEl) stEl.textContent = `已同步就绪 · ${tStr}`;
      notifyWin("一键同步已完成", "已刷新电脑同步数据并检查手机端变更（手机连上同一 Wi-Fi 即自动同步）", "success");
      return { ok: true, ts: Date.now() };
    } catch (e) {
      if (stEl) stEl.textContent = "同步检查异常，请稍后重试";
      notifyWin("同步失败", (e && e.message) || "请确认本机服务运行正常", "error");
      return { ok: false };
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = "⚡ 一键同步（推送最新数据 · 检查手机变更）"; }
    }
  }

  function bindWinOneClickBtn() {
    const btn = document.getElementById("btnWinOneClickSync");
    if (btn && !btn._hzBoundOneClick) {
      btn._hzBoundOneClick = true;
      btn.addEventListener("click", () => { oneClickSyncNow(); });
    }
  }

  function stopWinLanSync() {
    if (rt.pollTimer) { clearInterval(rt.pollTimer); rt.pollTimer = null; }
    if (rt.deferTimer) { clearTimeout(rt.deferTimer); rt.deferTimer = null; }
    if (rt.skinApplyTimer) { clearTimeout(rt.skinApplyTimer); rt.skinApplyTimer = null; }
  }
  window.HaoziWinLanAutoSync = { pollNow: pollAutoSyncState, oneClickSyncNow, closeProposalModal, start: () => { bindWinOneClickBtn(); startWinLanSync(); }, stop: stopWinLanSync };
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => { bindWinOneClickBtn(); startWinLanSync(); });
  } else {
    bindWinOneClickBtn();
    startWinLanSync();
  }
})();


/* ==========================================================================
   v20.5.0 Windows 智能操作建议卡 (12-State Precision Decision Cockpit)
   覆盖指数/板块、持仓/空仓、破位/贴近防线/安全买点/短线偏高/均线弱势/临近突破/待收盘确认等全场景
   ========================================================================== */
(function initV2030WinCockpit() {
  if (typeof window === "undefined") return;

  function renderWinCockpitHtml(ctx) {
    const {
      data, l, pre, closeV, stopV, ma20V, brkV, dec, cur,
      isWinHolding, isIdxOrBoard, weakNoBuyW, rAlerts, esc, fmtPrice, fmtWarnText,
    } = ctx;

    const act = String((l && l.action) || "WAIT").toUpperCase();
    const isNoBuy = act === "WAIT" || act === "SELL";
    const isIndex = Boolean(isIdxOrBoard || /^(index|board)$/i.test(String((data && data.meta && data.meta.asset_type) || "")));
    const holding = !isIndex && Boolean(isWinHolding);

    const stopStr = (Number.isFinite(stopV) && stopV > 0) ? `${cur}${fmtPrice(stopV, dec)}` : "--";
    const ma20Str = (Number.isFinite(ma20V) && ma20V > 0) ? `${cur}${fmtPrice(ma20V, dec)}` : "--";
    const brkStr = (Number.isFinite(brkV) && brkV > 0) ? `${cur}${fmtPrice(brkV, dec)}` : "--";
    const nowStr = (Number.isFinite(closeV) && closeV > 0) ? `${cur}${fmtPrice(closeV, dec)}` : "--";

    const stopDistPct = (closeV > 0 && stopV > 0) ? (((closeV - stopV) / closeV) * 100) : null;
    const ma20DistPct = (closeV > 0 && ma20V > 0) ? (((closeV - ma20V) / ma20V) * 100) : null;
    const brkDistPct = (closeV > 0 && brkV > 0) ? (((brkV - closeV) / closeV) * 100) : null;

    // 3-Dimension Health Meters
    let trendScore = 50, trendLabel = "震荡整理", trendTone = "warn";
    if (ma20DistPct !== null) {
      if (ma20DistPct >= 3) { trendScore = 86; trendLabel = "多头向上"; trendTone = "ok"; }
      else if (ma20DistPct >= 0) { trendScore = 68; trendLabel = "站稳均线"; trendTone = "ok"; }
      else if (ma20DistPct >= -4) { trendScore = 40; trendLabel = "略弱震荡"; trendTone = "warn"; }
      else { trendScore = 20; trendLabel = "偏弱下行"; trendTone = "bad"; }
    }
    const rsrsV = l && l.rsrs != null ? Number(l.rsrs) : NaN;
    const resBull = l && l.resonance ? Number(l.resonance.bullish_count || 0) : 0;
    let momScore = 50, momLabel = "动能温和", momTone = "warn";
    if (Number.isFinite(rsrsV)) {
      if (rsrsV >= 0.7 || resBull >= 3) { momScore = 88; momLabel = "买盘活跃"; momTone = "ok"; }
      else if (rsrsV >= 0.1 || resBull >= 2) { momScore = 66; momLabel = "动能平稳"; momTone = "ok"; }
      else if (rsrsV >= -0.4) { momScore = 42; momLabel = "偏淡观望"; momTone = "warn"; }
      else { momScore = 22; momLabel = "买盘偏弱"; momTone = "bad"; }
    } else if (resBull >= 3) { momScore = 84; momLabel = "多策略看多"; momTone = "ok"; }
    else if (resBull <= 0) { momScore = 30; momLabel = "信号偏淡"; momTone = "warn"; }

    let safeScore = 55, safeLabel = "风险可控", safeTone = "warn";
    if (stopDistPct !== null) {
      if (stopDistPct < 0) { safeScore = 15; safeLabel = "已破防线"; safeTone = "bad"; }
      else if (stopDistPct < 2.5) { safeScore = 36; safeLabel = "贴近防线"; safeTone = "warn"; }
      else if (stopDistPct <= 11) { safeScore = 84; safeLabel = "安全垫足"; safeTone = "ok"; }
      else { safeScore = 64; safeLabel = "远离防线"; safeTone = "warn"; }
    }

    const r5d = data && data.readiness_5d;
    const baseR5 = (r5d && Number.isFinite(Number(r5d.overall_score))) ? Number(r5d.overall_score) : null;
    let totalScore = Math.round(trendScore * 0.4 + momScore * 0.35 + safeScore * 0.25);
    if (baseR5 !== null) totalScore = Math.round(totalScore * 0.65 + baseR5 * 0.35);
    if (!isIndex && (act === "SELL" || (stopDistPct !== null && stopDistPct < 0))) totalScore = Math.min(totalScore, 34);
    else if (weakNoBuyW) totalScore = Math.min(totalScore, 48);
    totalScore = Math.max(8, Math.min(98, totalScore));
    const scoreLabel = totalScore >= 72 ? "状态偏强" : (totalScore >= 50 ? "蓄势观察" : "防守为主");

    const posAdv = l && l.position_advice;
    const posTxt = (posAdv && fmtWarnText(posAdv.tier_label || posAdv.label)) ? fmtWarnText(posAdv.tier_label || posAdv.label) : "分批轻仓";
    const isOverheated = ma20DistPct !== null && ma20DistPct > 12;
    const nearStop = stopDistPct !== null && stopDistPct >= 0 && stopDistPct < 2.5;
    const nearBrk = brkDistPct !== null && brkDistPct > 0 && brkDistPct <= 3.5;

    let scenario = "wait_neutral";
    let tone = "neutral", headline = "趋势平稳，等待买点信号", subline = "当前未触发买卖点，保持耐心即可。";
    let stepNow = "暂不操作，耐心等待收盘确认。";
    let stepRisk = stopV > 0 ? `预设防守线 ${stopStr}（跌破说明短线走弱）。` : "结合自身仓位做好风险控制。";
    const brkHint = (brkDistPct !== null && brkDistPct > 0)
      ? `上破 ${brkStr}（还差 +${brkDistPct.toFixed(1)}%）时重点留意启动信号。`
      : (ma20DistPct !== null && ma20DistPct < 0 ? `先看能否重新站稳 20 日均线 ${ma20Str}。` : "继续跟踪每日收盘信号变化。");
    let stepNext = brkHint;

    if (isIndex) {
      if (act === "SELL" || (ma20DistPct !== null && ma20DistPct < -2) || totalScore < 42) {
        scenario = "index_weak";
        tone = "sell";
        headline = "指数走势偏弱，宜控仓防守";
        subline = ma20V > 0 ? `位于 20 日均线（${ma20Str}）下方，个股操作建议收紧仓位、少追高。` : "大盘整体偏弱，个股介入需更加谨慎。";
        stepNow = "降低整体仓位预期，不轻易追涨弱势品种。";
        stepRisk = stopV > 0 ? `留意下方支撑参考 ${stopStr}，失守则防守优先。` : "控制总仓位，避免逆势重仓。";
        stepNext = ma20V > 0 ? `等待重新站稳 20 日均线 ${ma20Str} 再提高风险偏好。` : "关注成交量回暖与均线修复。";
      } else if (act === "BUY" || (ma20DistPct !== null && ma20DistPct >= 2 && totalScore >= 65)) {
        scenario = "index_strong";
        tone = "buy";
        headline = "指数走势偏强，多头占优";
        subline = ma20V > 0 ? `站稳 20 日均线（${ma20Str}）上方，可重点留意强势板块与个股机会。` : "市场氛围偏暖，适合顺势关注领涨方向。";
        stepNow = "顺势关注主线板块及趋势走强的优质个股。";
        stepRisk = stopV > 0 ? `以 ${stopStr} 作为强弱分界参考，不破则维持偏多判断。` : "避免情绪化追高，按个股纪律执行。";
        stepNext = brkDistPct !== null && brkDistPct > 0 ? `关注能否有效突破压力参考 ${brkStr}（+${brkDistPct.toFixed(1)}%）。` : "跟踪领涨主线的持续性与量能配合。";
      } else {
        scenario = "index_range";
        tone = "neutral";
        headline = "指数震荡整理，结构分化";
        subline = ma20V > 0 ? `围绕 20 日均线（${ma20Str}）运行，优先关注走势强于大盘的个股。` : "市场呈箱体震荡格局，精选结构性机会为主。";
        stepNow = "控制节奏，高抛低吸或只做趋势明确的个股。";
        stepRisk = stopV > 0 ? `下方支撑参考 ${stopStr}，跌破则转入防守节奏。` : "震荡市切忌追涨杀跌。";
        stepNext = brkDistPct !== null && brkDistPct > 0 ? `观察上方压力参考 ${brkStr}（+${brkDistPct.toFixed(1)}%）的突破情况。` : "等待方向选择后再放大仓位。";
      }
    } else if (act === "SELL" || (stopDistPct !== null && stopDistPct < 0)) {
      tone = "sell";
      if (holding) {
        scenario = "hold_stop_breached";
        headline = "已破防守线，建议减仓或离场";
        subline = stopV > 0 ? `现价 ${nowStr} 跌破防守线 ${stopStr}，先守住本金，等重新站稳再看。` : "当前趋势转弱并触发卖出风控，优先保护本金。";
        stepNow = "按纪律减仓或离场，避免小亏拖成深套。";
        stepRisk = stopV > 0 ? `防守线 ${stopStr} 已失守，切忌继续硬扛。` : "严格控制回撤，等待重新走稳。";
        stepNext = ma20V > 0 ? `需重新放量站回 ${ma20Str} 上方再考虑重新观察。` : "等待新的明确买点信号出现。";
      } else {
        scenario = "empty_stop_breached";
        headline = "走势破位偏弱，暂不逢低买入";
        subline = stopV > 0 ? `现价 ${nowStr} 低于防守参考 ${stopStr}，短线风险未释放，保持观望。` : "当前处于走弱阶段，保持空仓更稳妥。";
        stepNow = "保持空仓观望，不急着在下跌途中接盘。";
        stepRisk = stopV > 0 ? `下方尚未企稳（参考线 ${stopStr}），过早介入容易承压。` : "弱势阶段以保护本金为先。";
        stepNext = ma20V > 0 ? `等股价重新站稳 20 日均线 ${ma20Str} 再纳入观察。` : "等待止跌企稳与新买点信号。";
      }
    } else if (act === "BUY" && !isNoBuy) {
      tone = "buy";
      if (isOverheated) {
        scenario = "buy_overheated";
        headline = "买点有效但短线偏高，注意控仓";
        subline = `现价已高于 20 日均线 +${ma20DistPct.toFixed(1)}%，不建议一次性重仓追高，可小仓试探或等回踩。`;
        stepNow = `可先小仓试探（参考：${posTxt}减半），或等回踩均线再分批加。`;
        stepRisk = stopV > 0 && stopDistPct !== null ? `防守线设在 ${stopStr}（距现价 -${stopDistPct.toFixed(1)}%），跌破果断止损。` : "短线波动较大，严格设好止损位。";
        stepNext = ma20V > 0 ? `留意回踩 ${ma20Str} 附近的承接力度，不破再顺势持有。` : "入场后每天收盘核对防守线。";
      } else {
        scenario = holding ? "hold_buy_add" : "empty_buy_safe";
        headline = holding ? "趋势走强，可按计划持有或择机加仓" : "买点已触发，可分批关注";
        subline = `趋势与买盘同步走强，建议 ${posTxt}；防守线设在 ${stopStr}。`;
        stepNow = holding ? `继续持有底仓，可按计划择机小幅加仓（参考：${posTxt}）。` : `按计划分批介入（参考仓位：${posTxt}）。`;
        stepRisk = stopV > 0 && stopDistPct !== null ? `跌破 ${stopStr}（距现价 -${stopDistPct.toFixed(1)}%）果断止损，控制单笔亏损。` : "设置好止损位后再入场。";
        stepNext = "入场后每天收盘看一眼防守线，不破就安心拿着。";
      }
    } else if (act === "HOLD" || holding) {
      tone = "hold";
      if (nearStop) {
        scenario = "hold_near_stop";
        headline = "贴近防守线，收盘重点盯防";
        subline = `现价距防守线 ${stopStr} 仅剩 +${stopDistPct.toFixed(1)}%，收盘不破继续拿着，跌破则果断减仓。`;
        stepNow = "暂不加仓，收盘前重点确认是否守住防守线。";
        stepRisk = `把 ${stopStr} 作为刚性底线：有效跌破即执行减仓或止损。`;
        stepNext = ma20V > 0 ? `若能缩量企稳并重回 ${ma20Str} 上方，再恢复正常持有。` : "守住底线后再观察反弹力度。";
      } else {
        scenario = "hold_healthy";
        headline = "趋势完好，安心持有";
        subline = stopDistPct !== null ? `当前在防守线上方 +${stopDistPct.toFixed(1)}%，收盘不破 ${stopStr} 就稳住仓位，少折腾。` : "目前处于持股区间，按纪律跟踪防守线即可。";
        stepNow = "继续持有现有仓位，减少盘中情绪化操作。";
        stepRisk = stopV > 0 ? `把 ${stopStr} 当作底线：收盘不破就拿着，跌破就减仓。` : "密切留意跌破均线的风险。";
        stepNext = brkDistPct !== null && brkDistPct > 0 ? `若放量突破 ${brkStr}（+${brkDistPct.toFixed(1)}%），有望打开新一波空间。` : "顺势持有，让利润继续奔跑。";
      }
    } else if (weakNoBuyW) {
      scenario = "empty_weak_below_ma20";
      tone = "neutral";
      headline = "均线下方偏弱，继续观望";
      subline = `现价仍在 20 日均线（${ma20Str}）下方，还没走出弱势区间，耐心等站稳。`;
      stepNow = "保持耐心不提前介入，保留现金等待更稳的机会。";
      stepRisk = stopV > 0 ? `下方防守参考 ${stopStr}，弱势阶段切忌重仓博反弹。` : "弱势震荡期优先保护本金。";
      stepNext = ma20V > 0 ? `等股价重新站稳 ${ma20Str} 上方，或突破 ${brkStr} 再看。` : "等待趋势转强信号。";
    } else if (nearBrk) {
      scenario = "empty_near_breakout";
      tone = "neutral";
      headline = "临近突破位，重点留意启动";
      subline = `距突破位 ${brkStr} 仅差 +${brkDistPct.toFixed(1)}%，突破并站稳后可按计划跟进。`;
      stepNow = "放进重点观察，等突破确认再入场，不提前抢跑。";
      stepRisk = stopV > 0 ? `预设防守线 ${stopStr}，若跌破说明蓄势失败。` : "严格按信号执行，控制节奏。";
      stepNext = `放量站上 ${brkStr} 且收盘确认时，按计划分批介入。`;
    } else if (brkDistPct !== null && brkDistPct <= 0) {
      scenario = "empty_above_brk_pending";
      tone = "neutral";
      headline = "已站上参考位，等待收盘确认";
      subline = `盘中已过参考位 ${brkStr}，但尚未满足全部买入条件，等收盘确认后再动手。`;
      stepNow = "暂不急于追单，等待收盘后策略信号正式确认。";
      stepRisk = stopV > 0 ? `若冲高回落跌破 ${stopStr} 则放弃本次机会。` : "谨防盘中冲高回落。";
      stepNext = "收盘后若正式触发买点，再按计划分批执行。";
    } else {
      scenario = "empty_wait_neutral";
      tone = "neutral";
      headline = "趋势平稳，等待买点信号";
      subline = (brkDistPct !== null && brkDistPct > 0) ? `距突破位 ${brkStr} 还差 +${brkDistPct.toFixed(1)}%，暂不抢跑，等信号明确再入场。` : "已站上均线但尚未满足全部买入条件，等收盘确认。";
      stepNow = "先放进观察，等触发明确买点再入场，不追高也不抢跑。";
      stepRisk = stopV > 0 ? `预设防守线 ${stopStr}（跌破说明短线走弱）。` : "控制节奏，严格按信号执行。";
      stepNext = brkHint;
    }

    const pts = [stopV, ma20V, brkV, closeV].filter((v) => Number.isFinite(v) && v > 0);
    const minP = pts.length ? Math.min(...pts) * 0.985 : 0;
    const maxP = pts.length ? Math.max(...pts) * 1.015 : 1;
    const spanP = Math.max(1e-12, maxP - minP);
    const pctOf = (v) => (Number.isFinite(v) && v > 0) ? Math.max(4, Math.min(96, Math.round(((v - minP) / spanP) * 100))) : -1;
    const pStop = pctOf(stopV), pMa20 = pctOf(ma20V), pBrk = pctOf(brkV), pNow = pctOf(closeV);

    const ringC = 2 * Math.PI * 19;
    const ringOff = (ringC * (1 - totalScore / 100)).toFixed(1);
    const stopDistTxt = stopDistPct === null ? "--" : (stopDistPct < 0 ? `已破 ${Math.abs(stopDistPct).toFixed(1)}%` : `安全垫 +${stopDistPct.toFixed(1)}%`);
    const ma20DistTxt = ma20DistPct === null ? "--" : (ma20DistPct >= 0 ? `线上 +${ma20DistPct.toFixed(1)}%` : `线下 ${ma20DistPct.toFixed(1)}%`);
    const brkDistTxt = brkDistPct === null ? "--" : (brkDistPct <= 0 ? "已过参考位" : `还差 +${brkDistPct.toFixed(1)}%`);

    const meters = [
      { k: "趋势方向", v: trendLabel, s: trendScore, tone: trendTone },
      { k: "买盘动能", v: momLabel, s: momScore, tone: momTone },
      { k: "防守安全", v: safeLabel, s: safeScore, tone: safeTone },
    ];
    const steps = isIndex
      ? [
          { n: "1", k: "应对思路", v: stepNow },
          { n: "2", k: "防守参考", v: stepRisk },
          { n: "3", k: "重点观察", v: stepNext },
        ]
      : [
          { n: "1", k: "现在怎么做", v: stepNow },
          { n: "2", k: "底线在哪儿", v: stepRisk },
          { n: "3", k: "下一步看啥", v: stepNext },
        ];

    const cleanAlerts = (Array.isArray(rAlerts) ? rAlerts : []).slice(0, 2).map((ra) => {
      const txt = (ra && typeof ra === "object") ? fmtWarnText(ra.title || ra.label || ra.text || ra.msg || "") : fmtWarnText(ra);
      const lvl = (ra && typeof ra === "object" && ra.level) ? String(ra.level).toLowerCase() : "warn";
      return txt ? { txt, lvl } : null;
    }).filter(Boolean);

    const modeName = (l && l.mode_label) || (data && data.mode_label) || "双核驭波";
    const eyebrow = `${modeName} · ${isIndex ? "走势研判" : "操作建议"}${l && l.date ? ` · ${l.date}` : ""}`;
    const stopAncLbl = isIndex ? "支撑参考" : (pre && pre.stop_is_active ? "追踪止损" : "止损线");
    const brkAncLbl = isIndex ? "压力参考" : "突破位";

    return `
      <div class="hz-wck-hero is-${esc(tone)}" data-scenario="${esc(scenario)}">
        <div class="hz-wck-hero-main">
          <div class="hz-wck-eyebrow">${esc(eyebrow)}</div>
          <div class="hz-wck-headline">${esc(headline)}</div>
          <div class="hz-wck-subline">${esc(subline)}</div>
        </div>
        <div class="hz-wck-ring-wrap" title="综合状态评分 ${totalScore}/100">
          <svg viewBox="0 0 46 46" class="hz-wck-ring-svg">
            <circle cx="23" cy="23" r="19" class="hz-wck-ring-bg"/>
            <circle cx="23" cy="23" r="19" class="hz-wck-ring-fg is-${esc(tone)}" stroke-dasharray="${ringC.toFixed(1)}" stroke-dashoffset="${ringOff}"/>
          </svg>
          <div class="hz-wck-ring-val">${totalScore}</div>
          <div class="hz-wck-ring-lbl">${esc(scoreLabel)}</div>
        </div>
      </div>

      ${pts.length >= 2 ? `
        <div class="hz-wck-gauge price-ruler-box" data-stop="${stopV}" data-ma20="${ma20V}" data-brk="${brkV}" data-dec="${dec}">
          <div class="hz-wck-gauge-hd">
            <span>当前价位位置</span>
            <span>现价 <b>${esc(nowStr)}</b></span>
          </div>
          <div class="hz-wck-track">
            <span class="hz-wck-zone is-stop"></span>
            <span class="hz-wck-zone is-mid"></span>
            <span class="hz-wck-zone is-brk"></span>
            ${pStop >= 0 ? `<i class="ruler-pin stop" style="left:${pStop}%" title="${esc(stopAncLbl)} ${esc(stopStr)}"></i>` : ""}
            ${pMa20 >= 0 ? `<i class="ruler-pin ma20" style="left:${pMa20}%" title="20日均线 ${esc(ma20Str)}"></i>` : ""}
            ${pBrk >= 0 ? `<i class="ruler-pin brk" style="left:${pBrk}%" title="${esc(brkAncLbl)} ${esc(brkStr)}"></i>` : ""}
            ${pNow >= 0 ? `<i class="ruler-pin now" style="left:${pNow}%" title="当前价 ${esc(nowStr)}"></i>` : ""}
          </div>
          <div class="hz-wck-anchors">
            <div class="hz-wck-anc">
              <span class="hz-wck-anc-k">${esc(stopAncLbl)}</span>
              <span class="hz-wck-anc-v down">${esc(stopStr)}</span>
              <span class="hz-wck-anc-d">${esc(stopDistTxt)}</span>
            </div>
            <div class="hz-wck-anc">
              <span class="hz-wck-anc-k">20日均线</span>
              <span class="hz-wck-anc-v">${esc(ma20Str)}</span>
              <span class="hz-wck-anc-d">${esc(ma20DistTxt)}</span>
            </div>
            <div class="hz-wck-anc">
              <span class="hz-wck-anc-k">${esc(brkAncLbl)}</span>
              <span class="hz-wck-anc-v up">${esc(brkStr)}</span>
              <span class="hz-wck-anc-d">${esc(brkDistTxt)}</span>
            </div>
          </div>
        </div>
      ` : ""}

      <div class="hz-wck-meters">
        ${meters.map((mt) => `
          <div class="hz-wck-meter is-${mt.tone}">
            <div class="hz-wck-meter-top"><span>${esc(mt.k)}</span><b>${esc(mt.v)}</b></div>
            <div class="hz-wck-meter-bar"><i style="width:${mt.s}%"></i></div>
          </div>
        `).join("")}
      </div>

      <div class="hz-wck-steps">
        ${steps.map((st) => `
          <div class="hz-wck-step">
            <span class="hz-wck-step-num">${st.n}</span>
            <div class="hz-wck-step-body"><b>${esc(st.k)}：</b><span>${esc(st.v)}</span></div>
          </div>
        `).join("")}
      </div>

      ${cleanAlerts.length ? `<div class="hz-wck-alerts">${cleanAlerts.map((ra) => `<span class="hz-wck-alert is-${esc(ra.lvl)}">${ra.lvl === "danger" || ra.lvl === "high" ? "注意：" : "提示："}${esc(ra.txt)}</span>`).join("")}</div>` : ""}
    `;
  }

  window.HaoziWinCockpit = Object.freeze({ renderHtml: renderWinCockpitHtml });
})();

/* ==========================================================================
   v23.0.0 Phase B: Unified MarketClock (CN Session & Visibility Scheduler)
   ========================================================================== */
(function () {
  if (window.HaoziMarketClock) return;
  function getBeijingParts(dateObj) {
    const d = dateObj instanceof Date ? dateObj : new Date();
    const bj = new Date(d.getTime() + 8 * 3600000);
    const h = bj.getUTCHours(), m = bj.getUTCMinutes();
    return { day: bj.getUTCDay(), hour: h, min: m, hhmm: h * 100 + m };
  }
  function getSession(dateObj) {
    const p = getBeijingParts(dateObj);
    if (p.day === 0 || p.day === 6) {
      return { phase: "closed", label: "周末休市", active: false, trading: false };
    }
    const t = p.hhmm;
    if (t >= 915 && t < 930) return { phase: "pre_open", label: "盘前竞价", active: true, trading: false };
    if ((t >= 930 && t <= 1130) || (t >= 1300 && t <= 1500)) return { phase: "trading", label: "盘中交易", active: true, trading: true };
    if (t > 1130 && t < 1300) return { phase: "lunch", label: "午间休市", active: false, trading: false };
    if (t > 1500 && t <= 1530) return { phase: "after_close", label: "盘后整理", active: false, trading: false };
    return { phase: "closed", label: "已休市", active: false, trading: false };
  }
  function shouldPoll(kind, dateObj) {
    if (typeof document !== "undefined" && document.hidden) return false;
    const s = getSession(dateObj);
    if (kind === "lan" || kind === "ui") return true;
    if (kind === "radar") return s.active || s.phase === "after_close";
    return s.active;
  }
  function recommendedIntervalMs(baseMs, opts) {
    const o = opts || {};
    const b = Math.max(2000, Number(baseMs) || 15000);
    if (typeof document !== "undefined" && document.hidden) return 0;
    const s = getSession(o.now);
    if (s.active) return b;
    if (s.phase === "lunch" || s.phase === "after_close") return Math.max(b * 3, 60000);
    return o.allowClosed ? Math.max(b * 6, 180000) : 0;
  }
  window.HaoziMarketClock = Object.freeze({
    getSession,
    isActive: (d) => getSession(d).active,
    shouldPoll,
    recommendedIntervalMs,
  });
})();

/* ==========================================================================
   v23.0.0 Phase C: Lightweight DOM Anti-Thrash Patcher & Managed Listeners
   ========================================================================== */
(function () {
  if (window.HaoziDomPatcher) return;
  const _disposers = [];
  function patchText(el, val) {
    if (!el) return false;
    const s = val == null ? "" : String(val);
    if (el.textContent === s) return false;
    el.textContent = s;
    return true;
  }
  function patchAttr(el, attr, val) {
    if (!el || !attr) return false;
    const s = val == null ? "" : String(val);
    if (el.getAttribute(attr) === s) return false;
    el.setAttribute(attr, s);
    return true;
  }
  function onManaged(target, evt, fn, opts) {
    if (!target || typeof target.addEventListener !== "function") return function () {};
    target.addEventListener(evt, fn, opts);
    let active = true;
    const off = function () {
      if (!active) return;
      active = false;
      try { target.removeEventListener(evt, fn, opts); } catch (_) {}
    };
    _disposers.push(off);
    return off;
  }
  function disposeAll() {
    while (_disposers.length) {
      const fn = _disposers.pop();
      try { fn(); } catch (_) {}
    }
  }
  if (typeof window.addEventListener === "function") {
    window.addEventListener("pagehide", disposeAll);
  }
  window.HaoziDomPatcher = Object.freeze({
    patchText,
    patchAttr,
    onManaged,
    disposeAll,
    managedCount: () => _disposers.length,
  });
})();


/* ==================== v23.0.0: Windows OTC Mutual Fund Rule Card & K-Line Lock ==================== */
window.__hzRenderOtcFundCard = function (data) {
  try {
    const sid = String((data && data.meta && data.meta.secid) || "").trim().toLowerCase();
    const isOtc = Boolean((data && (data.is_otc_fund || (data.meta && data.meta.asset_type === "otc_fund"))) || sid.startsWith("of."));
    const intraBtn = document.querySelector('#v94ChartModeSeg button[data-cmode="intraday"]');
    const klineBtn = document.querySelector('#v94ChartModeSeg button[data-cmode="kline"]');
    if (intraBtn) intraBtn.hidden = isOtc;
    if (isOtc && intraBtn && intraBtn.classList.contains("active") && klineBtn) {
      klineBtn.click();
    }
    const existing = document.getElementById("hzOtcFundRuleCard");
    if (existing) existing.remove();
  } catch (_) {}
};


/* ==========================================================================
   v23.9.1 Universal Windows Viewport Scroll-Anchor (悬停锁位引擎)
   ========================================================================== */
(function () {
  if (typeof window === "undefined" || window.HaoziWinScrollAnchor) return;
  let _anc = null;
  let _timers = [];
  let _userScrolled = false;
  function _clearT() { for (let i = 0; i < _timers.length; i++) clearTimeout(_timers[i]); _timers = []; }
  window.addEventListener("wheel", () => { _userScrolled = true; _clearT(); }, { passive: true, capture: true });
  window.addEventListener("touchstart", () => { _userScrolled = true; _clearT(); }, { passive: true, capture: true });

  function _getScroller() {
    const cands = [document.querySelector(".main-scroll"), document.querySelector(".app-main"), document.querySelector("main")];
    for (let i = 0; i < cands.length; i++) {
      const c = cands[i];
      if (c && c.scrollHeight > c.clientHeight + 2) return c;
    }
    return null;
  }
  function capture(el, selector) {
    _clearT();
    _userScrolled = false;
    let aEl = null;
    if (selector) {
      try { aEl = (el && el.closest && el.closest(selector)) || document.querySelector(selector); } catch (_) {}
    }
    if (!aEl) aEl = el || null;
    const sc = _getScroller();
    const scTop = sc ? sc.getBoundingClientRect().top : 0;
    const relTop = aEl ? (aEl.getBoundingClientRect().top - scTop) : null;
    _anc = { selector: selector || "", relTop, scrollY: sc ? sc.scrollTop : (window.scrollY || document.documentElement.scrollTop || 0), ts: Date.now() };
  }
  function _apply(snap) {
    if (!snap || _userScrolled) return;
    const sc = _getScroller();
    const scTop = sc ? sc.getBoundingClientRect().top : 0;
    let el = null;
    if (snap.selector) { try { el = document.querySelector(snap.selector); } catch (_) {} }
    if (el && snap.relTop != null && Number.isFinite(snap.relTop)) {
      const delta = (el.getBoundingClientRect().top - scTop) - snap.relTop;
      if (Math.abs(delta) > 0.5) {
        if (sc) sc.scrollTop = Math.max(0, sc.scrollTop + delta);
        else window.scrollBy(0, delta);
      }
    } else if (Number.isFinite(snap.scrollY)) {
      if (sc) sc.scrollTop = Math.max(0, snap.scrollY);
      else window.scrollTo(0, Math.max(0, snap.scrollY));
    }
  }
  function restore() {
    if (!_anc || (Date.now() - _anc.ts) > 12000) { _anc = null; return; }
    const snap = _anc;
    _anc = null;
    _clearT();
    _userScrolled = false;
    _apply(snap);
    requestAnimationFrame(() => {
      _apply(snap);
      _timers.push(setTimeout(() => _apply(snap), 80));
      _timers.push(setTimeout(() => _apply(snap), 220));
    });
  }
  document.addEventListener("click", (ev) => {
    const t = ev.target && ev.target.closest
      ? ev.target.closest(".range-tab[data-range],#v94ChartModeSeg button[data-cmode],[data-pfilter],[data-tfilter],[data-filter],.v23-fchip")
      : null;
    if (!t) return;
    let sel = "";
    if (t.closest("#v94ChartModeSeg")) sel = "#v94ChartModeSeg";
    else if (t.matches(".range-tab[data-range]")) sel = `.range-tab[data-range="${t.dataset.range}"]`;
    else if (t.dataset.pfilter) sel = `[data-pfilter="${t.dataset.pfilter}"]`;
    else if (t.dataset.tfilter) sel = `[data-tfilter="${t.dataset.tfilter}"]`;
    else if (t.dataset.filter) sel = `[data-filter="${t.dataset.filter}"]`;
    else if (t.classList.contains("v23-fchip")) sel = ".v23-fchip";
    if (!sel) return;
    capture(t, sel);
    setTimeout(restore, 60);
    setTimeout(restore, 220);
  }, true);

  window.HaoziWinScrollAnchor = Object.freeze({ capture, restore });
})();


/* ==========================================================================
   v24.3.0 Windows 行情守护监控与按需自适应更新控制器 (HaoziQuoteGuardian)
   - 与 iOS QuoteHubEngine 同构：多市场交易时段感知 + 断网恢复/回前台按需补拉
   ========================================================================== */
// [DO_NOT_DELETE] 统一 BFF 行情守护监控器 (HaoziQuoteGuardian)：多市场开盘感知 + 断网重连/回前台按需补拉，防止休市空转
(function initV2430WinQuoteGuardian() {
  if (typeof window === "undefined" || window.HaoziQuoteGuardian) return;
  let lastHiddenAt = 0;
  let wakeTimer = null;

  function computeAdaptiveRefreshMs({ secid = "", watchlist = [], marketStatus = null, baseSec = 15, isHidden = false, isOnline = true } = {}) {
    if (isHidden || !isOnline) return 0;
    const baseMs = Math.max(5, Math.min(3600, Number(baseSec || 15))) * 1000;
    const sid = String(secid || "").trim();
    const sids = [sid, ...(Array.isArray(watchlist) ? watchlist.map((w) => (w && (w.secid || w.code)) || "") : [])].filter(Boolean);
    if (/^of\.\d{6}$/i.test(sid)) return 600000;
    if (sids.some((s) => /^crypto\./i.test(s))) return baseMs;
    const bj = new Date(Date.now() + 8 * 3600000);
    const wk = bj.getUTCDay();
    const hm = bj.getUTCHours() * 100 + bj.getUTCMinutes();
    const isWeekday = wk >= 1 && wk <= 5;
    const hasUS = sids.some((s) => /^(105|106|107)\./.test(s));
    const hasHK = sids.some((s) => /^116\./.test(s));
    const cnActive = isWeekday && ((hm >= 915 && hm <= 1132) || (hm >= 1258 && hm <= 1505));
    const cnLunch = isWeekday && (hm > 1132 && hm < 1258);
    const hkActive = hasHK && isWeekday && ((hm >= 915 && hm <= 1205) || (hm >= 1258 && hm <= 1610));
    const usActive = hasUS && ((isWeekday && hm >= 2125) || ((wk >= 2 && wk <= 6) && hm <= 510));
    if (cnActive || hkActive || usActive || (marketStatus && marketStatus.is_open === true)) return baseMs;
    if (cnLunch) return Math.max(baseMs, 60000);
    return 600000;
  }

  function triggerOnDemandRefresh(reason) {
    if (document.hidden || (typeof navigator !== "undefined" && navigator.onLine === false)) return;
    clearTimeout(wakeTimer);
    wakeTimer = setTimeout(() => {
      if (document.hidden) return;
      try {
        window.dispatchEvent(new CustomEvent("haozi:quote-guardian-wake", { detail: { reason, ts: Date.now() } }));
        if (window.__hzAppBridge && typeof window.__hzAppBridge.refreshWatchlistQuotes === "function") {
          window.__hzAppBridge.refreshWatchlistQuotes(true);
        }
      } catch (_) {}
    }, 900);
  }

  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      clearTimeout(wakeTimer);
      wakeTimer = null;
      lastHiddenAt = Date.now();
    } else if (lastHiddenAt && (Date.now() - lastHiddenAt) > 45000) {
      triggerOnDemandRefresh("foreground_return");
    }
  });
  window.addEventListener("online", () => triggerOnDemandRefresh("network_online"));

  window.HaoziQuoteGuardian = {
    computeAdaptiveRefreshMs,
    triggerOnDemandRefresh,
  };
})();

// ============================================================================
// v25.3.1: Windows Settings Pool Cache Manager (v25_pool_cache_v1)
// ============================================================================
// [DO_NOT_DELETE] v25.3.1 设置页全市场基础包缓存管理器 (v25_pool_cache_v1)
// [CONTRACT] 状态栏必须清晰呈现 L1 覆盖数、存储引擎 (SQLite压缩 / 32分片zlib压缩) 容量占比及 ex_dividend_alerts 除权变动预警提示
// [TROUBLESHOOTING] 除权预警未显示或容量显示 0MB 时，在 Network 检查 GET /api/pool_cache/status 返回的 pack_size_mb、budget_mb 与 ex_dividend_alerts 字段
(function initWinV25PoolCacheUi() {
  let _poolCacheReqSeq = 0;
  let _pcPollTimer = null;
  let _pcWasRunning = false;
  let _pcIsRunning = false;
  let _pcSpeedRef = { ts: 0, done: 0 };

  function isSettingsDrawerOpen() {
    const dr = document.getElementById("settingsDrawer");
    if (!dr) return false;
    return dr.classList.contains("open") || (!dr.hasAttribute("inert") && dr.getAttribute("aria-hidden") !== "true");
  }
  function setPoolCacheActionButtonsDisabled(disabled) {
    ["v25RescanPoolCacheBtn", "v25DeltaPoolCacheBtn", "v25ClearPoolCacheBtn", "v25ImportPoolCacheBtn"].forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.disabled = Boolean(disabled);
    });
  }
  function stopPoolCachePoll() {
    if (_pcPollTimer) {
      clearTimeout(_pcPollTimer);
      _pcPollTimer = null;
    }
  }
  function schedulePoolCachePoll(delayMs) {
    stopPoolCachePoll();
    if (!isSettingsDrawerOpen()) return;
    const ms = Number.isFinite(Number(delayMs)) && Number(delayMs) > 0 ? Number(delayMs) : 1800;
    _pcPollTimer = setTimeout(() => {
      _pcPollTimer = null;
      if (!isSettingsDrawerOpen()) return;
      refreshPoolCacheMeta();
    }, ms);
  }
  function formatEtaSec(sec) {
    const s = Math.max(1, Math.round(sec));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return m > 0 ? `${m}分${String(r).padStart(2, "0")}秒` : `${r}秒`;
  }
  function invalidateWinCaches(triggerReload) {
    try {
      if (typeof window.__v25InvalidateTodayAndScreenerCache === "function") {
        window.__v25InvalidateTodayAndScreenerCache(Boolean(triggerReload));
      }
    } catch (_) {}
  }
  function renderPoolProgress(st) {
    const wrapEl = document.getElementById("v25PcProgressWrap");
    const txtEl = document.getElementById("v25PcProgressText");
    const barEl = document.getElementById("v25PcProgressBar");
    if (!wrapEl || !txtEl || !barEl) return false;
    const isRunning = Boolean(
      st && typeof st === "object" && (
        st.running === true ||
        String(st.status || "").trim().toLowerCase() === "running"
      )
    );
    _pcIsRunning = isRunning;
    setPoolCacheActionButtonsDisabled(isRunning);
    if (!isRunning) {
      wrapEl.hidden = true;
      barEl.style.width = "0%";
      _pcSpeedRef = { ts: 0, done: 0 };
      stopPoolCachePoll();
      if (_pcWasRunning) {
        _pcWasRunning = false;
        invalidateWinCaches(true);
      }
      return false;
    }
    _pcWasRunning = true;
    wrapEl.hidden = false;
    const pr = (st.progress && typeof st.progress === "object") ? st.progress : st;
    const done = Math.max(0, Number(pr.done ?? st.done ?? 0) || 0);
    const total = Math.max(0, Number(pr.total ?? st.total ?? 0) || 0);
    const stage = String(pr.stage || st.stage || "加速下载全市场基础包").trim();
    const nowTs = Date.now();
    let speed = Number(pr.speed ?? st.speed ?? st.rate ?? 0) || 0;
    if (speed <= 0 && done > 0) {
      if (_pcSpeedRef.ts > 0 && done > _pcSpeedRef.done) {
        const dtSec = (nowTs - _pcSpeedRef.ts) / 1000;
        if (dtSec >= 0.8) speed = (done - _pcSpeedRef.done) / dtSec;
      } else if (_pcSpeedRef.ts === 0 || done < _pcSpeedRef.done) {
        _pcSpeedRef = { ts: nowTs, done };
      }
    }
    let etaSec = Number(pr.eta_sec ?? st.eta_sec ?? pr.eta ?? st.eta ?? 0) || 0;
    if (etaSec <= 0 && speed > 0 && total > done) {
      etaSec = (total - done) / speed;
    }
    const pct = total > 0 ? Math.max(2, Math.min(100, Math.round((done / total) * 100))) : 15;
    barEl.style.width = `${pct}%`;
    if (total > 0) {
      const cleanStage = stage.replace(/\s*[（(][^）)]*[）)]/g, "").replace(/[:：]+$/, "");
      const etaPart = etaSec > 0 ? ` · 约 ${formatEtaSec(etaSec)}` : "";
      txtEl.textContent = `${cleanStage} · ${done.toLocaleString()} / ${total.toLocaleString()} (${pct}%)${etaPart}`;
    } else {
      txtEl.textContent = `${stage}…`;
    }
    schedulePoolCachePoll();
    return true;
  }

  async function refreshPoolCacheMeta() {
    const _reqSeq = ++_poolCacheReqSeq;
    const cntEl = document.getElementById("v25PcL1Cnt");
    const detEl = document.getElementById("v25PcDetail");
    if (!cntEl || !detEl) return;
    try {
      const r = await fetch("/api/pool_cache/status", { cache: "no-store" });
      const d = await r.json();
      if (_reqSeq !== _poolCacheReqSeq) return;
      if (!d || !d.ok) throw new Error((d && d.error) || "状态异常");
      const bc = d.board_counts || {};
      const qa = (d.qa_health && typeof d.qa_health === "object") ? d.qa_health : {};
      window.__hzLastQaHealth = qa;
      const dotEl = document.getElementById("v3215HealthDot");
      const headEl = document.getElementById("v3215HealthHeadline");
      const sizeEl = document.getElementById("v3215PackSize");
      const qaEl = document.getElementById("v3215QaMeta");
      const latestD = d.kline_latest_date || qa.trade_date || "";
      const isRunning = Boolean((d.scan_status && d.scan_status.running) || (d.wide_refresh_status && d.wide_refresh_status.running) || qa.running);
      const qStatus = isRunning ? "healing" : (qa.status || (d.kline_cached_count > 0 ? "healthy" : "attention"));
      if (dotEl) {
        dotEl.className = "hz-health-dot " + (qStatus === "healthy" ? "hz-dot-healthy" : (qStatus === "healing" ? "hz-dot-healing" : "hz-dot-attention"));
      }
      if (headEl) {
        if (isRunning) headEl.textContent = "正在更新并体检本地行情…";
        else if (qa.headline && qa.checked_at) headEl.textContent = qa.headline;
        else if (d.kline_cached_count > 0) headEl.textContent = latestD ? `数据健康 · 已更新至 ${latestD}` : "数据健康";
        else headEl.textContent = "尚未建立本地行情库，点击下方一键更新";
      }
      cntEl.textContent = d.kline_cached_count > 0 ? `${d.kline_cached_count.toLocaleString()} 只` : (d.l1_count > 0 ? `${d.l1_count.toLocaleString()} 只` : "待建立");
      if (sizeEl) sizeEl.textContent = d.pack_size_mb != null ? `${Number(d.pack_size_mb).toFixed(1)} MB` : "--";
      if (qaEl) {
        if (qa.checked_at) {
          const hhmm = String(qa.checked_at).slice(11, 16);
          const repN = Number(qa.repaired_count || 0);
          qaEl.textContent = repN > 0 ? `${hhmm} 自动修 ${repN} 项` : `${hhmm} 通过`;
        } else {
          qaEl.textContent = "盘后自动巡检";
        }
      }
      const exCnt = Array.isArray(d.ex_dividend_alerts) ? d.ex_dividend_alerts.length : 0;
      const exTxt = exCnt > 0 ? ` · 发现 ${exCnt} 只除权变动已自动校准` : "";
      detEl.textContent = `主板 ${bc.main || 0} · 创业板 ${bc.chinext || 0} · 科创板 ${bc.star || 0}${latestD ? ` · 最新 ${latestD}` : ""}${exTxt}`;
      try {
        const _kc = Math.max(0, Number(d.kline_cached_count || 0));
        const _rawSnap = (_kc >= 800) ? localStorage.getItem("hz_v15_win_today_cache_v1") : null;
        if (_rawSnap) {
          const _ps = JSON.parse(_rawSnap);
          const _sd = (_ps && _ps.data) ? _ps.data : _ps;
          const _su1 = _sd && (_sd.u1_portfolio || _sd.u1_barbell || _sd);
          const _scnt = Number((_su1 && (_su1.universe_count || (_su1.macro_dashboard && _su1.macro_dashboard.universe_count))) || 0);
          if (_scnt > 0 && _kc > _scnt + 200) {
            invalidateWinCaches(true);
          }
        }
      } catch (_) {}
      const st = (d.scan_status && typeof d.scan_status === "object")
        ? d.scan_status
        : ((d.wide_refresh_status && typeof d.wide_refresh_status === "object") ? d.wide_refresh_status : null);
      renderPoolProgress(st);
    } catch (_) {
      if (_reqSeq !== _poolCacheReqSeq) return;
      cntEl.textContent = "读取失败";
      detEl.textContent = "无法读取缓存状态，请检查本地服务后重新打开设置或点击增量更新重试";
      const wrapEl = document.getElementById("v25PcProgressWrap");
      const barEl = document.getElementById("v25PcProgressBar");
      if (wrapEl) wrapEl.hidden = true;
      if (barEl) barEl.style.width = "0%";
      _pcWasRunning = false;
      _pcIsRunning = false;
      setPoolCacheActionButtonsDisabled(false);
      stopPoolCachePoll();
    }
  }
  // [DO_NOT_DELETE] 基础包写操作专用 CSRF 注入包装器：同时在 Header (X-Haozi-CSRF) 与 JSON Body (csrf_token) 写入令牌，确保清库/增量/分片导入通过安全校验
  async function postPoolCache(url, bodyObj) {
    const fetchCsrf = async (forceRefresh) => {
      if (typeof window.__v1020GetCsrfToken === "function") {
        try { return (await window.__v1020GetCsrfToken(Boolean(forceRefresh))) || ""; } catch (_) {}
      }
      try {
        const cr = await fetch("/api/system/csrf", { cache: "no-store" });
        const cd = await cr.json().catch(() => null);
        return (cd && (cd.csrf_token || cd.token)) || "";
      } catch (_) { return ""; }
    };
    const sendOnce = async (csrf) => {
      const payload = Object.assign({}, bodyObj || {});
      if (csrf) payload.csrf_token = csrf;
      return fetch(url, {
        method: "POST",
        headers: Object.assign({ "Content-Type": "application/json" }, csrf ? { "X-Haozi-CSRF": csrf } : {}),
        body: JSON.stringify(payload),
      });
    };
    let csrf = await fetchCsrf(false);
    let r = await sendOnce(csrf);
    if (r.status === 403) {
      csrf = await fetchCsrf(true);
      r = await sendOnce(csrf);
    }
    const j = await r.json().catch(() => null);
    if (!r.ok) {
      return { ok: false, error: (j && j.error) || ("HTTP " + r.status) };
    }
    return j || { ok: false, error: "响应格式无效" };
  }
  function bindWinPoolCacheUi() {
    const deltaBtn = document.getElementById("v25DeltaPoolCacheBtn");
    const clrBtn = document.getElementById("v25ClearPoolCacheBtn");
    const resBtn = document.getElementById("v25RescanPoolCacheBtn");
    const expBtn = document.getElementById("v25ExportPoolCacheBtn");
    const impBtn = document.getElementById("v25ImportPoolCacheBtn");
    const impFile = document.getElementById("v25ImportPoolCacheFile");
    const openBtn = document.getElementById("sidebarSettingsBtn");
    if (openBtn && !openBtn.__v25PcBound) {
      openBtn.__v25PcBound = true;
      openBtn.addEventListener("click", () => setTimeout(refreshPoolCacheMeta, 120));
    }
    ["drawerCancel", "drawerClose", "saveSettingsBtn"].forEach((cid) => {
      const cel = document.getElementById(cid);
      if (cel && !cel.__v25PcCloseBound) {
        cel.__v25PcCloseBound = true;
        cel.addEventListener("click", stopPoolCachePoll);
      }
    });
    const drawerEl = document.getElementById("settingsDrawer");
    if (drawerEl && !drawerEl.__v25PcMoBound && typeof MutationObserver !== "undefined") {
      drawerEl.__v25PcMoBound = true;
      const pcDrawerMo = new MutationObserver(() => {
        if (!isSettingsDrawerOpen()) stopPoolCachePoll();
      });
      pcDrawerMo.observe(drawerEl, { attributes: true, attributeFilter: ["class", "aria-hidden"], subtree: false });
    }
    if (deltaBtn && !deltaBtn.__v25PcBound) {
      deltaBtn.__v25PcBound = true;
      deltaBtn.addEventListener("click", async () => {
        deltaBtn.disabled = true;
        try {
          const res = await postPoolCache("/api/pool_cache/qa", { run_update: true });
          if (res && res.ok) {
            const rep = res.qa_health || {};
            const repN = Number(rep.repaired_count || 0);
            const msg = repN > 0 ? `已自动修复 ${repN} 项异常，正在极速补齐最新行情` : "已完成本地体检，正在极速补齐最新行情";
            if (typeof window.toast === "function") window.toast("数据健康", msg, "success");
            invalidateWinCaches(true);
            _pcSpeedRef = { ts: 0, done: 0 };
            renderPoolProgress({ running: true, progress: { done: 0, total: 0, stage: "正在极速补齐最新行情" } });
            schedulePoolCachePoll(450);
          } else {
            if (typeof window.toast === "function") window.toast("数据健康", (res && res.error) || "触发更新与体检失败", "error");
          }
        } catch (_) {
          if (typeof window.toast === "function") window.toast("离线数据包", "触发增量更新失败", "error");
        } finally { if (!_pcIsRunning) deltaBtn.disabled = false; }
      });
    }
    const lanSyncBtn = document.getElementById("v3215LanSyncBtn");
    if (lanSyncBtn && !lanSyncBtn.__v3215Bound) {
      lanSyncBtn.__v3215Bound = true;
      lanSyncBtn.addEventListener("click", () => {
        const topSync = document.getElementById("btnWinOneClickSync");
        if (topSync) {
          topSync.click();
          if (typeof window.toast === "function") window.toast("双端同步", "已触发局域网增量同步", "success");
        } else if (typeof window.toast === "function") {
          window.toast("双端同步", "请确保电脑与手机连接同一 Wi-Fi", "info");
        }
      });
    }
    const qaLogBtn = document.getElementById("v3215ViewQaLogBtn");
    if (qaLogBtn && !qaLogBtn.__v3215Bound) {
      qaLogBtn.__v3215Bound = true;
      qaLogBtn.addEventListener("click", () => {
        const panel = document.getElementById("v3215QaPanel");
        if (!panel) return;
        if (!panel.hidden) {
          panel.hidden = true;
          return;
        }
        const qa = window.__hzLastQaHealth || {};
        const hist = Array.isArray(qa.history) ? qa.history : [];
        const issues = Array.isArray(qa.issues) ? qa.issues : [];
        const esc = (t) => String(t || "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
        let html = `<div class="hz-qa-panel-hd"><span>最近体检记录</span><button type="button" class="hz-qa-panel-close" id="v3215QaPanelClose">收起</button></div>`;
        if (issues.length) {
          html += `<div style="margin-bottom:6px;color:#f59e0b">待处理：${esc(issues.join("；"))}</div>`;
        }
        if (hist.length) {
          hist.slice(0, 6).forEach((h) => {
            const tm = String(h.checked_at || "").replace("T", " ").slice(5, 16);
            const rep = Number(h.repaired_count || 0);
            const tag = rep > 0 ? `修复 ${rep} 项` : "正常";
            html += `<div class="hz-qa-row"><span>${esc(h.headline || "体检完成")}（${tag}）</span><span class="hz-qa-time">${esc(tm)}</span></div>`;
          });
        } else {
          html += `<div style="opacity:.72">暂无历史记录，盘后 15:15 后或点击「一键更新与体检」会自动生成。</div>`;
        }
        panel.innerHTML = html;
        panel.hidden = false;
        const closeBtn = document.getElementById("v3215QaPanelClose");
        if (closeBtn) closeBtn.onclick = () => { panel.hidden = true; };
      });
    }
    const v315ResetBtn = document.getElementById("v315ResetKeepWatchlistBtn");
    const v315PredlBtn = document.getElementById("v315PredownloadBtn");
    if (v315ResetBtn && !v315ResetBtn.__v315Bound) {
      v315ResetBtn.__v315Bound = true;
      v315ResetBtn.addEventListener("click", async () => {
        if (typeof window.confirm === "function" && !window.confirm("确认一键清空所有缓存与历史记录（严格保留自选股与皮肤主题），并立即在后台自动重新下载最新基准指数与自选股数据吗？")) return;
        v315ResetBtn.disabled = true;
        try {
          // v31.9.0: 完整清理前端 localStorage / sessionStorage / IndexedDB，严格保留自选股、皮肤主题与局域网同步配对
          const keepKeys = new Set([
            "hz_v91_scheme", "hz_theme", "hz_oled", "hz_watchlist",
            "hz_scheme", "hz_color_mode", "hz_v2022_skin_meta",
            "hz_lan_host", "hz_v2010_lan_auto_sync", "hz_reset_epoch",
          ]);
          try {
            Object.keys(localStorage).forEach((k) => {
              if (!keepKeys.has(k) && /^(hz[._-]|haozi[._-]|v15|v25|v970|intra|kline|radar|sim|exdiv)/i.test(k)) {
                localStorage.removeItem(k);
              }
            });
          } catch (_) {}
          try { if (typeof sessionStorage !== "undefined") sessionStorage.clear(); } catch (_) {}
          try {
            if (typeof indexedDB !== "undefined" && typeof indexedDB.deleteDatabase === "function") {
              ["HaoziV25PoolDB", "hz_v25_pool_cache_v1", "haozi_cache_db"].forEach((dbName) => {
                try { indexedDB.deleteDatabase(dbName); } catch (_) {}
              });
            }
          } catch (_) {}
          const res = await postPoolCache("/api/cache/reset_keep_watchlist", { auto_rebuild: true });
          if (res && res.ok) {
            if (typeof window.toast === "function") window.toast("已重置并重建", "已清空全部缓存与历史（自选股已保留），后台正在自动下载最新数据", "success");
            invalidateWinCaches(true);
            _pcSpeedRef = { ts: 0, done: 0 };
            renderPoolProgress({ running: true, progress: { done: 0, total: 0, stage: "正在后台重新拉取全市场行情与大盘基准" } });
            schedulePoolCachePoll(450);
          } else {
            if (typeof window.toast === "function") window.toast("重置失败", (res && res.error) || "请稍后重试", "error");
          }
        } catch (_) {
          if (typeof window.toast === "function") window.toast("重置失败", "网络或服务异常，请重试", "error");
        } finally { v315ResetBtn.disabled = false; }
      });
    }
    if (v315PredlBtn && !v315PredlBtn.__v315Bound) {
      v315PredlBtn.__v315Bound = true;
      v315PredlBtn.addEventListener("click", async () => {
        v315PredlBtn.disabled = true;
        try {
          const res = await postPoolCache("/api/cache/predownload", { rescan: false });
          if (res && res.ok) {
            if (typeof window.toast === "function") window.toast("后台预下载", "已开始后台自动补齐基准指数与全部自选股最新数据", "success");
            invalidateWinCaches(true);
          }
        } catch (_) {} finally { setTimeout(() => { v315PredlBtn.disabled = false; }, 1200); }
      });
    }
    if (clrBtn && !clrBtn.__v25PcBound) {
      clrBtn.__v25PcBound = true;
      clrBtn.addEventListener("click", async () => {
        if (typeof window.confirm === "function" && !window.confirm("日常无需清空行情缓存（平时点「一键更新与体检」即可）。确认清空本地行情缓存吗？你的自选股和持仓不会被删除。")) return;
        clrBtn.disabled = true;
        try {
          const res = await postPoolCache("/api/pool_cache/clear", { mode: "full", rescan: false });
          if (res && res.ok) {
            if (typeof window.toast === "function") window.toast("数据健康", `已清空行情缓存（清理 ${res.removed_files || 0} 个文件）`, "success");
            invalidateWinCaches(true);
            refreshPoolCacheMeta();
          } else {
            if (typeof window.toast === "function") window.toast("数据健康", (res && res.error) || "清空行情缓存失败", "error");
          }
        } catch (_) {
          if (typeof window.toast === "function") window.toast("数据健康", "清空行情缓存失败，请重试", "error");
        } finally { if (!_pcIsRunning) clrBtn.disabled = false; }
      });
    }
    if (resBtn && !resBtn.__v25PcBound) {
      resBtn.__v25PcBound = true;
      resBtn.addEventListener("click", async () => {
        if (typeof window.confirm === "function" && !window.confirm("确认彻底重建全市场行情数据吗？（会一步拉齐近 2.6 年深度，平时无需执行）")) return;
        resBtn.disabled = true;
        try {
          const res = await postPoolCache("/api/pool_cache/clear", { mode: "full", rescan: true });
          if (res && res.ok) {
            if (typeof window.toast === "function") window.toast("数据健康", "已清空旧缓存，正在重新拉取全市场行情", "success");
            invalidateWinCaches(true);
            _pcSpeedRef = { ts: 0, done: 0 };
            renderPoolProgress({ running: true, progress: { done: 0, total: 0, stage: "正在重新拉取全市场行情" } });
            schedulePoolCachePoll(450);
          } else {
            if (typeof window.toast === "function") window.toast("数据健康", (res && res.error) || "启动重建失败", "error");
          }
        } catch (_) {
          if (typeof window.toast === "function") window.toast("数据健康", "启动重建失败，请重试", "error");
        } finally { if (!_pcIsRunning) resBtn.disabled = false; }
      });
    }
    if (expBtn && !expBtn.__v25PcBound) {
      expBtn.__v25PcBound = true;
      expBtn.addEventListener("click", async () => {
        expBtn.disabled = true;
        try {
          const r = await fetch("/api/pool_cache/bundle?include_klines=1", { cache: "no-store" });
          const d = await r.json();
          if (!d || !d.ok) throw new Error("导出失败");
          const blob = new Blob([JSON.stringify(d)], { type: "application/json" });
          const a = document.createElement("a");
          a.href = URL.createObjectURL(blob);
          a.download = `haozi_pool_pack_v2_${(d.status && d.status.l1_updated_at) || "v25"}.json`;
          a.click();
          setTimeout(() => URL.revokeObjectURL(a.href), 1500);
          if (typeof window.toast === "function") window.toast("离线数据包", `已导出双端基础包（${(d.l1_universe && d.l1_universe.count) || 0} 股 / ${d.kline_count || 0} 份K线）`, "success");
        } catch (_) {
          if (typeof window.toast === "function") window.toast("离线数据包", "导出基础包失败", "error");
        } finally { expBtn.disabled = false; }
      });
    }
    if (impBtn && impFile && !impBtn.__v25PcBound) {
      impBtn.__v25PcBound = true;
      impBtn.addEventListener("click", () => impFile.click());
      impFile.addEventListener("change", async () => {
        const f = impFile.files && impFile.files[0];
        impFile.value = "";
        if (!f) return;
        impBtn.disabled = true;
        try {
          let parsed;
          try {
            const txt = await f.text();
            parsed = JSON.parse(txt);
          } catch (_) {
            if (typeof window.toast === "function") window.toast("离线数据包", "数据包文件格式不对，无法读取", "error");
            return;
          }
          try {
            const kbase = parsed && parsed.kline_base && typeof parsed.kline_base === "object" ? parsed.kline_base : null;
            const kKeys = kbase ? Object.keys(kbase) : [];
            let totalStocks = 0, totalKlines = 0, lastRes = null;
            // [DO_NOT_DELETE] 250 股分片导入协议 (Build Gate 红线)：当 kline_base 超过 250 只股票时强制按 CHUNK=250 顺序分片 POST /api/pool_cache/import
            // [CONTRACT] 仅首片 (off === 0) 携带 l1_universe 与 l2_l4_snapshot，后续分片仅传 kline_base 子集与 chunk 元信息，避免大包超时或触发请求体上限
            // [TROUBLESHOOTING] 导入大基础包中途报错时，在 Network 观察每个 /api/pool_cache/import 分片的 chunk.offset 与返回 ok/error
            if (kKeys.length > 250) {
              const CHUNK = 250;
              for (let off = 0; off < kKeys.length; off += CHUNK) {
                const sliceKeys = kKeys.slice(off, off + CHUNK);
                const subK = {};
                for (const k of sliceKeys) subK[k] = kbase[k];
                const hasMore = (off + CHUNK) < kKeys.length;
                const part = {
                  schema_version: parsed.schema_version || "v25_pool_pack_v2",
                  kline_base: subK,
                  chunk: { offset: off, limit: CHUNK, total_klines: kKeys.length, has_more: hasMore },
                };
                if (off === 0) {
                  part.l1_universe = parsed.l1_universe;
                  part.l2_l4_snapshot = parsed.l2_l4_snapshot;
                }
                const rPart = await postPoolCache("/api/pool_cache/import", part);
                lastRes = rPart;
                if (!rPart || !rPart.ok) break;
                totalStocks = Math.max(totalStocks, Number(rPart.imported_stocks || 0));
                totalKlines += Number(rPart.imported_klines || 0);
              }
            } else {
              lastRes = await postPoolCache("/api/pool_cache/import", parsed);
              if (lastRes && lastRes.ok) {
                totalStocks = Number(lastRes.imported_stocks || 0);
                totalKlines = Number(lastRes.imported_klines || 0);
              }
            }
            if (lastRes && lastRes.ok) {
              if (typeof window.toast === "function") window.toast("离线数据包", `已导入双端基础包（${totalStocks} 股 / ${totalKlines} 份K线）`, "success");
              invalidateWinCaches(true);
              refreshPoolCacheMeta();
            } else {
              if (typeof window.toast === "function") window.toast("离线数据包", (lastRes && lastRes.error) || "导入格式无效", "error");
            }
          } catch (err) {
            if (typeof window.toast === "function") window.toast("离线数据包", "导入数据包失败：" + ((err && err.message) || String(err || "网络异常")), "error");
          }
        } finally { if (!_pcIsRunning) impBtn.disabled = false; }
      });
    }
    refreshPoolCacheMeta();
  }
  if (typeof document !== "undefined") {
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", bindWinPoolCacheUi, { once: true });
    else bindWinPoolCacheUi();
  }
})();

// v25.3.1 Phase 2: Safe HTML escaping & tagged template guard
// [DO_NOT_DELETE] 全局 XSS 安全转义守卫 (v25.3.1 Phase 2 红线)：提供 window.hzEscHtml 与带标签模板 window.hzSafeHtml
// [CONTRACT] 所有动态拼接用户输入、股票名称、后端错误文案至 innerHTML 的场景均须经由 hzEscHtml / hzSafeHtml 转义 5 类危险字符 (& < > " ')
// [TROUBLESHOOTING] 若发现页面文案出现原始 HTML 实体，检查是否对同一字符串重复调用了两次 hzEscHtml
if (typeof window !== "undefined" && typeof window.hzEscHtml !== "function") {
  window.hzEscHtml = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  window.hzSafeHtml = (strings, ...vals) => strings.reduce((acc, str, i) => acc + str + (i < vals.length ? window.hzEscHtml(vals[i]) : ""), "");
}

/* ==========================================================================
   v25.3.1: HaoziAltitudeGauge — Zero-Dependency High-DPI Canvas Precision
   Takeoff Altitude Instrument (7-State Engine + Holding Cost + Index Degrade
   + 10-Skin Light/Dark + Intl Color + Low-Power Lifecycle)
   ========================================================================== */
(function () {
  if (typeof window !== "undefined" && window.HaoziAltitudeGauge) return;

  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const fin = (v, fb = 0) => {
    if (v === null || v === undefined || v === "") return fb;
    const n = Number(v);
    return Number.isFinite(n) ? n : fb;
  };

  function niceStep(span) {
    const s = Math.abs(fin(span, 0));
    if (!Number.isFinite(s) || s <= 0) return 1;
    const raw = s / 6;
    if (raw <= 0 || !Number.isFinite(raw)) return 1;
    const pow = Math.pow(10, Math.floor(Math.log10(raw)));
    const n = raw / pow;
    const step = (n < 1.5 ? 1 : n < 3.5 ? 2 : n < 7.5 ? 5 : 10) * pow;
    return Number.isFinite(step) && step > 0 ? step : 1;
  }

  function adaptiveDecimals(price, baseDec = 2) {
    const p = Math.abs(fin(price, 0));
    const d = Math.max(0, Math.min(6, Math.round(fin(baseDec, 2))));
    if (p > 0 && p < 0.001) return Math.max(d, 6);
    if (p > 0 && p < 0.01) return Math.max(d, 5);
    if (p > 0 && p < 1) return Math.max(d, 4);
    return d;
  }

  function formatPrice(val, currency = "¥", decimals = 2) {
    const n = fin(val, NaN);
    if (!Number.isFinite(n)) return "--";
    const dec = adaptiveDecimals(n, decimals);
    return `${currency || "¥"}${n.toFixed(dec)}`;
  }

  function formatTickLabel(val, step, decimals) {
    const n = fin(val, 0);
    if (step < 0.001) return n.toFixed(Math.max(4, Math.min(6, decimals)));
    if (step < 0.01) return n.toFixed(Math.max(3, Math.min(5, decimals)));
    if (step < 0.1) return n.toFixed(Math.max(2, Math.min(4, decimals)));
    if (step < 1) return n.toFixed(Math.max(1, Math.min(2, decimals)));
    return Math.round(n).toString();
  }

  function computeDomain(model) {
    const m = model || {};
    const vals = [];
    if (fin(m.price, 0) > 0) vals.push(fin(m.price));
    if (fin(m.ma20, 0) > 0) vals.push(fin(m.ma20));
    if (!m.trendOnly && fin(m.breakout, 0) > 0) vals.push(fin(m.breakout));
    if (fin(m.stop, 0) > 0) vals.push(fin(m.stop));
    if (fin(m.holdingCost, 0) > 0) vals.push(fin(m.holdingCost));
    if (!vals.length) return { pMin: 0, pMax: 100 };
    const hi = Math.max(...vals);
    const lo = Math.min(...vals);
    const span = Math.max(hi - lo, Math.max(hi * 0.10, 1e-6));
    const pMin = Math.max(lo - span * 0.16, lo > 0 ? lo * 0.05 : lo - span * 0.16);
    const pMax = hi + span * 0.22;
    return { pMin, pMax: pMax > pMin ? pMax : pMin + 1 };
  }

  function parseColorRgb(str) {
    const s = String(str || "").trim();
    if (!s) return null;
    if (s.startsWith("#")) {
      let h = s.slice(1);
      if (h.length === 3 || h.length === 4) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
      if (h.length >= 6) {
        const n = parseInt(h.slice(0, 6), 16);
        if (Number.isFinite(n)) return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
      }
    }
    const m = s.match(/rgba?\(\s*(\d+(?:\.\d+)?)\s*[,\s]\s*(\d+(?:\.\d+)?)\s*[,\s]\s*(\d+(?:\.\d+)?)/i);
    if (m) return [Math.round(Number(m[1])), Math.round(Number(m[2])), Math.round(Number(m[3]))];
    return null;
  }

  function relLuminance(rgb) {
    if (!rgb) return null;
    const toLin = (c) => {
      const v = clamp(c / 255, 0, 1);
      return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * toLin(rgb[0]) + 0.7152 * toLin(rgb[1]) + 0.0722 * toLin(rgb[2]);
  }

  function rgbaFromColor(str, alpha, fallbackRgb) {
    const rgb = parseColorRgb(str) || fallbackRgb || [148, 163, 184];
    return `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${alpha})`;
  }

  function readThemePalette() {
    const isBrowser = typeof document !== "undefined" && typeof window !== "undefined";
    let isLight = false;
    let isIntl = false;
    let cssBg = "";
    let cssPanel = "";
    let cssPanel2 = "";
    let cssLine = "";
    let cssText = "";
    let cssMuted = "";
    let cssAccent = "";
    let cssUp = "";
    let cssDown = "";
    let cssWarn = "";

    if (isBrowser) {
      const root = document.documentElement;
      const dt = String(root.getAttribute("data-theme") || "").toLowerCase();
      if (dt === "light") {
        isLight = true;
      } else if (dt === "auto" || !dt) {
        try {
          isLight = Boolean(window.matchMedia && window.matchMedia("(prefers-color-scheme: light)").matches);
        } catch (_) {}
      }
      isIntl = root.dataset.colorMode === "intl" || (document.body && document.body.classList.contains("intl-color"));
      try {
        const cs = window.getComputedStyle(root);
        const bcs = document.body ? window.getComputedStyle(document.body) : cs;
        cssBg = (cs.getPropertyValue("--lb") || cs.getPropertyValue("--bg") || "").trim();
        cssPanel = (cs.getPropertyValue("--lp") || cs.getPropertyValue("--panel") || "").trim();
        cssPanel2 = (cs.getPropertyValue("--panel-2") || "").trim();
        cssLine = (cs.getPropertyValue("--hair") || cs.getPropertyValue("--line") || cs.getPropertyValue("--border") || "").trim();
        cssText = (cs.getPropertyValue("--fg") || cs.getPropertyValue("--text") || "").trim();
        cssMuted = (cs.getPropertyValue("--secondary") || cs.getPropertyValue("--muted") || cs.getPropertyValue("--text-2") || "").trim();
        cssAccent = (cs.getPropertyValue("--lx") || cs.getPropertyValue("--accent") || cs.getPropertyValue("--hz-accent") || cs.getPropertyValue("--teal") || "").trim();
        cssUp = (bcs.getPropertyValue("--up") || cs.getPropertyValue("--up") || "").trim();
        cssDown = (bcs.getPropertyValue("--down") || cs.getPropertyValue("--down") || "").trim();
        cssWarn = (cs.getPropertyValue("--warn") || cs.getPropertyValue("--warning") || "").trim();
        const surfaceLum = relLuminance(parseColorRgb(cssBg) || parseColorRgb(cssPanel));
        if (surfaceLum !== null) isLight = surfaceLum > 0.42;
      } catch (_) {}
    }

    const fallbackUp = isIntl
      ? (isLight ? "#047857" : "#10B981")
      : (isLight ? "#B91C1C" : "#EF4444");
    const fallbackDown = isIntl
      ? (isLight ? "#B91C1C" : "#EF4444")
      : (isLight ? "#065F46" : "#34D399");
    const upColor = parseColorRgb(cssUp) ? cssUp : fallbackUp;
    const downColor = parseColorRgb(cssDown) ? cssDown : fallbackDown;
    let _cssLy = "", _gBg = "", _gWarn = "", _gPwr = [];
    if (isBrowser) {
      try {
        const _rcs = window.getComputedStyle(document.documentElement);
        _cssLy = (_rcs.getPropertyValue("--hz-gauge-accent-2") || _rcs.getPropertyValue("--ly") || "").trim();
        _gBg = (_rcs.getPropertyValue("--hz-gauge-bg") || "").trim();
        _gWarn = (_rcs.getPropertyValue("--hz-gauge-warn") || "").trim();
        for (let _pi = 1; _pi <= 5; _pi++) {
          const _pv = (_rcs.getPropertyValue(`--hz-gauge-pwr-${_pi}`) || "").trim();
          if (_pv) _gPwr.push(_pv);
        }
      } catch (_) {}
    }
    const amber = parseColorRgb(_gWarn) ? _gWarn : (parseColorRgb(cssWarn) ? cssWarn : (isLight ? "#B45309" : "#E5A93B"));
    const accent = parseColorRgb(cssAccent) ? cssAccent : (isLight ? "#6D28D9" : "#D8A24A");
    const cyan = parseColorRgb(_cssLy) ? _cssLy : accent;
    const orange = amber;
    const violet = accent;

    const canvasBg = parseColorRgb(_gBg) ? _gBg : (parseColorRgb(cssBg) ? cssBg : (isLight ? "#F6F7FA" : "#0D0C14"));
    const panelBg = parseColorRgb(cssPanel) ? cssPanel : (isLight ? "#FFFFFF" : "#14121E");
    const panel2Bg = parseColorRgb(cssPanel2) ? cssPanel2 : (isLight ? "#EEF1F6" : "#1C1929");
    const textCol = parseColorRgb(cssText) ? cssText : (isLight ? "#0F172A" : "#F4F3F8");
    const mutedCol = parseColorRgb(cssMuted) ? cssMuted : (isLight ? "#475569" : "#9C96B3");
    const borderCol = cssLine || (isLight ? "rgba(15, 23, 42, 0.12)" : "rgba(255, 255, 255, 0.10)");
    const neutral = mutedCol;
    const textRgb = parseColorRgb(textCol) || (isLight ? [15, 23, 42] : [244, 243, 248]);
    const panelBgRgb = parseColorRgb(panelBg) || (isLight ? [255, 255, 255] : [20, 18, 30]);
    const panel2Rgb = parseColorRgb(panel2Bg) || (isLight ? [238, 241, 246] : [28, 25, 41]);
    const lineRgb = parseColorRgb(borderCol) || textRgb;

    const powerColors = _gPwr.length === 5 ? _gPwr : [rgbaFromColor(mutedCol, 0.55), rgbaFromColor(accent, 0.48), rgbaFromColor(accent, 0.72), accent, upColor];

    return {
      isLight,
      isIntl,
      up: upColor,
      down: downColor,
      amber,
      orange,
      cyan,
      violet,
      neutral,
      powerColors,
      canvasBg,
      panelBg,
      panel2Bg,
      text: textCol,
      muted: mutedCol,
      faint: rgbaFromColor(mutedCol, isLight ? 0.86 : 0.78, textRgb),
      border: borderCol,
      accent,
      launchZone: rgbaFromColor(upColor, isLight ? 0.065 : 0.06, [239, 68, 68]),
      stopTrench: isLight
        ? rgbaFromColor(textCol, 0.045, textRgb)
        : rgbaFromColor(panel2Bg, 0.58, panel2Rgb),
      dotMatrix: rgbaFromColor(textCol, isLight ? 0.085 : 0.065, textRgb),
      axisLine: rgbaFromColor(borderCol, isLight ? 0.72 : 0.58, lineRgb),
      tickLine: rgbaFromColor(textCol, isLight ? 0.28 : 0.20, textRgb),
      spineLine: rgbaFromColor(textCol, isLight ? 0.10 : 0.08, textRgb),
      scanLine: rgbaFromColor(textCol, isLight ? 0.26 : 0.22, textRgb),
      wingLine: rgbaFromColor(textCol, isLight ? 0.62 : 0.68, textRgb),
      coreFill: panelBg,
      coreStroke: textCol,
      pillBg: rgbaFromColor(panelBg, 0.95, panelBgRgb),
      pillLeader: rgbaFromColor(textCol, 0.30, textRgb),
      ledOffBg: panel2Bg,
      ledOffBorder: borderCol,
    };
  }

  function evaluate(price, power, model, palette) {
    const pal = palette || readThemePalette();
    const s = model || {};
    const p = fin(price, fin(s.price, 0));
    const pw = clamp(Math.round(fin(power, fin(s.power, 3))), 1, 5);
    const cur = s.currency || "¥";
    const dec = adaptiveDecimals(p || s.price || 1, s.decimals ?? 2);
    const fp = (v) => formatPrice(v, cur, dec);
    if (!Number.isFinite(p) || p <= 0) {
      return {
        stateKey: "waiting_quote",
        badge: "等",
        color: pal.neutral,
        title: "等待行情数据",
        plain: "暂未获取到有效最新价，待行情同步后自动更新海拔定位。",
        trend: "等待数据",
        dir: 0,
      };
    }
    const ma20 = fin(s.ma20, 0);
    const stop = fin(s.stop, 0);
    const breakout = fin(s.breakout, 0);
    const holdCost = fin(s.holdingCost, 0);
    const qty = fin(s.holdingQty, fin(s.qty, 0));
    const brkLabel = s.breakoutLabel || "起飞线";

    // Mode A: Index / Board / OTC Fund trend-altitude degradation (4-state iOS 1:1 spec)
    if (s.trendOnly) {
      const hasStop = stop > 0;
      const hasMa20 = ma20 > 0;
      const bias = hasMa20 ? ((p - ma20) / ma20) * 100 : 0;
      if (hasStop && p < stop) {
        return {
          id: "special_weak",
          stateKey: "special_weak",
          badge: "警",
          color: pal.amber,
          title: "跌破防守底线 · 趋势偏弱",
          plain: `已跌破参考底线 ${fp(stop)}，短线结构走弱，注意防守观望。`,
          trend: "趋势偏弱",
          dir: -1,
        };
      }
      if (hasMa20 && p < ma20) {
        return {
          id: "special_weak",
          stateKey: "special_weak",
          badge: "看",
          color: pal.orange,
          title: "位于20日线下 · 趋势偏弱",
          plain: `位于20日均线 ${fp(ma20)} 下方（${bias.toFixed(1)}%），等待重新站上均线转强。`,
          trend: "线下观望",
          dir: -1,
        };
      }
      if (hasMa20 && bias >= 2) {
        return {
          id: "special_strong",
          stateKey: "special_strong",
          badge: "看",
          color: pal.up,
          title: "站稳20日线 · 趋势偏强",
          plain: `高于20日均线 ${fp(ma20)}（+${bias.toFixed(1)}%），趋势结构偏强，顺势跟踪观察。`,
          trend: "多头趋势",
          dir: 1,
        };
      }
      return {
        id: "special_neutral",
        stateKey: "special_neutral",
        badge: "看",
        color: pal.cyan,
        title: "趋势中性 · 持续观察",
        plain: hasMa20
          ? `紧贴20日均线 ${fp(ma20)}（${bias >= 0 ? "+" : ""}${bias.toFixed(1)}%），趋势暂偏中性，以跟踪观察为主。`
          : "该标的为指数/板块或场外基金，当前以趋势跟踪为主，不设突破买入信号。",
        trend: "趋势观察",
        dir: 0,
      };
    }

    const bias = ma20 > 0 ? ((p - ma20) / ma20) * 100 : 0;
    const cushion = (p > 0 && stop > 0) ? ((p - stop) / p) * 100 : 0;
    const gap = (p > 0 && breakout > 0) ? ((breakout - p) / p) * 100 : 0;
    const gate = s.strategyGate || {};
    const stCode = String(gate.stateCode || "");
    const wAlign = String(gate.weatherAlign || "");
    const vCode = String(gate.vetoCode || "");
    const vReason = String(gate.vetoReason || s.l1Reason || "开仓条件尚未满足");

    // Extreme & hard-discipline states (100% aligned with top Hero Banner)
    if (stCode === "SUSPENDED") {
      return {
        stateKey: "suspended",
        badge: "停",
        color: pal.neutral,
        title: "标的停牌 · 信号暂停",
        plain: "当前停牌中，买卖与止损判断暂停，复牌后重新评估。",
        trend: "停牌",
        dir: 0,
      };
    }
    if (stCode === "LIMIT_DOWN_LOCKED") {
      return {
        stateKey: "limit_down_locked",
        badge: "锁",
        color: pal.amber,
        title: "跌停封板 · 待开板离场",
        plain: "已触发离场条件但跌停无法成交，开板后优先卖出。",
        trend: "跌停待卖",
        dir: -1,
      };
    }
    if (stCode === "T1_LOCKED_TODAY") {
      return {
        stateKey: "t1_locked_today",
        badge: "锁",
        color: pal.orange,
        title: "当日买入 · 次日按纪律处理",
        plain: "A 股当日买入次日可卖，已触及风控条件，明日开盘处理。",
        trend: "次日处理",
        dir: -1,
      };
    }
    if (stCode === "PLAN_SELL_T1") {
      return {
        stateKey: "plan_sell_t1",
        badge: "撤",
        color: pal.amber,
        title: "触发离场条件 · 计划次日卖出",
        plain: `${stop > 0 ? `参考底线 ${fp(stop)}，` : ""}策略已触发离场，明日开盘按纪律卖出。`,
        trend: "计划离场",
        dir: -1,
      };
    }

    // Mode B: User holds this stock (qty > 0 || holdingCost > 0) — 7-state iOS-aligned spec
    if (qty > 0 || holdCost > 0) {
      const hasCost = holdCost > 0;
      const pnlPct = hasCost ? ((p - holdCost) / holdCost) * 100 : 0;
      const pnlTxt = `${pnlPct >= 0 ? "+" : ""}${pnlPct.toFixed(1)}%`;
      const pnlNote = hasCost ? `（持仓浮盈 ${pnlTxt}）` : "";
      const stopBufTxt = stop > 0 ? `距 ${fp(stop)} 底线剩 +${Math.max(0, cushion).toFixed(1)}% 缓冲` : "暂未设安全底线，注意控仓";
      if (stop > 0 && p < stop) {
        return {
          stateKey: "hold_breakdown",
          badge: "撤",
          color: pal.amber,
          title: "跌破安全底线 · 建议止损离场",
          plain: `已破 ${fp(stop)} 底线${pnlNote}，按纪律止损保护本金。`,
          trend: "破位止损",
          dir: -1,
        };
      }
      if (ma20 > 0 && p < ma20) {
        if (pw <= 2) {
          return {
            stateKey: "hold_reduce",
            badge: "减",
            color: pal.orange,
            title: "跌破20日线且买盘偏弱 · 考虑减仓",
            plain: `落至20日线下方且推力仅 ${pw}/5，${stopBufTxt}${pnlNote}。`,
            trend: "持仓转弱",
            dir: -1,
          };
        }
        return {
          stateKey: "hold_alert",
          badge: "警",
          color: pal.orange,
          title: "跌破20日线 · 紧盯安全底线",
          plain: `${stopBufTxt}${pnlNote}，破线即撤。`,
          trend: "持仓警戒",
          dir: -1,
        };
      }
      if (ma20 > 0 && bias > 12.0 && pw <= 2) {
        return {
          stateKey: "hold_lock",
          badge: "减",
          color: pal.orange,
          title: "偏离20日线过高 · 可分批锁利",
          plain: `偏离20日线 +${bias.toFixed(1)}% 且推力回落至 ${pw}/5${pnlNote}，注意防回吐。`,
          trend: "高位防回",
          dir: 0,
        };
      }
      if (breakout > 0 && p >= breakout && pw >= 3) {
        return {
          stateKey: "hold_breakout",
          badge: "冲",
          color: pal.up,
          title: "顺势突破前高 · 守底线续持",
          plain: `已过${brkLabel} ${fp(breakout)} 且买盘配合（${pw}/5）${pnlNote}，守好底线继续持有。`,
          trend: "顺势走强",
          dir: 1,
        };
      }
      if (ma20 > 0 && bias <= 4.0 && pw >= 3) {
        if (s.l1Blocked || wAlign === "defend_hold" || stCode === "WAIT_FLAT" || vCode) {
          return {
            stateKey: "hold_steady_defend",
            badge: "持",
            color: pal.cyan,
            title: "回踩20日线 · 防守期暂不加仓",
            plain: `贴近20日线（+${bias.toFixed(1)}%）${pnlNote}，但当前处于防守期，守好底线暂不加仓。`,
            trend: "防守持有",
            dir: 0,
          };
        }
        return {
          stateKey: "hold_add",
          badge: "加",
          color: pal.cyan,
          title: "回踩20日线企稳 · 可稳持或轻加",
          plain: `贴近20日线（+${bias.toFixed(1)}%）且推力 ${pw}/5${pnlNote}，结构稳健可稳持或逢低轻加。`,
          trend: "加/稳",
          dir: 1,
        };
      }
      return {
        stateKey: "hold_steady",
        badge: "持",
        color: pal.cyan,
        title: "趋势平稳 · 守好底线持有",
        plain: `${hasCost ? `成本 ${fp(holdCost)}（浮盈 ${pnlTxt}），` : ""}${stop > 0 ? `距底线安全垫 +${Math.max(0, cushion).toFixed(1)}%，` : ""}收盘不破底线继续持有。`,
        trend: "持仓稳健",
        dir: 1,
      };
    }

    // Mode C: Standard Watching Engine (Flat / Empty Position)
    if (stCode === "LIMIT_UP_BLOCKED") {
      return {
        stateKey: "limit_up_blocked",
        badge: "等",
        color: pal.amber,
        title: "涨停封板 · 不追高顺延观察",
        plain: "已触发关注但涨停难以成交，按纪律不追高，下个交易日再看。",
        trend: "涨停观望",
        dir: 0,
      };
    }
    if (stCode === "COOLDOWN") {
      return {
        stateKey: "cooldown",
        badge: "休",
        color: pal.neutral,
        title: "止损冷静期 · 暂不重新开仓",
        plain: "刚执行止损，冷静期内暂不反复进出，结束后自动恢复监测。",
        trend: "冷静期",
        dir: 0,
      };
    }
    if (stop > 0 && p < stop) {
      return {
        stateKey: "breakdown",
        badge: "避",
        color: pal.amber,
        title: "跌破安全底线 · 暂不介入",
        plain: `已破 ${fp(stop)} 底线，短线走弱，保护本金不盲目抄底。`,
        trend: "短线破位",
        dir: -1,
      };
    }
    if (ma20 > 0 && p < ma20) {
      return {
        stateKey: "below_ma20",
        badge: "警",
        color: pal.orange,
        title: "跌破20日线 · 暂不介入",
        plain: stop > 0 ? `落到20日线下方，距底线仅剩 +${Math.max(0, cushion).toFixed(1)}% 缓冲。` : "落到20日线下方，短线偏弱，以观望防守为主。",
        trend: "线上转弱",
        dir: -1,
      };
    }
    // Mandatory market & anti-chase gate precedence — 100% aligned with top Hero Banner
    if (s.l1Blocked) {
      const mktDesc = s.l1Reason || "大盘在60日线下方";
      if (breakout > 0 && p >= breakout) {
        return {
          stateKey: "l1_blocked_breakout",
          badge: "拦",
          color: pal.amber,
          title: "个股已过前高 · 大盘偏弱暂不开仓",
          plain: `已过${brkLabel} ${fp(breakout)}（推力 ${pw}/5），但${mktDesc}，按纪律空仓观望。`,
          trend: "大盘偏弱",
          dir: 0,
        };
      }
      if (ma20 > 0 && bias <= 4.0) {
        return {
          stateKey: "l1_blocked_pullback",
          badge: "拦",
          color: pal.amber,
          title: "贴近20日线 · 大盘偏弱暂不开仓",
          plain: `偏离20日线 +${bias.toFixed(1)}%（推力 ${pw}/5），但${mktDesc}，等大盘转强再看。`,
          trend: "大盘偏弱",
          dir: 0,
        };
      }
      const gapTxt = breakout > 0 ? `距前高 ${fp(breakout)} 差 +${Math.max(0, gap).toFixed(1)}%，` : "";
      return {
        stateKey: "l1_blocked_wait",
        badge: "拦",
        color: pal.amber,
        title: "大盘偏弱 · 空仓观望",
        plain: `${mktDesc}；${gapTxt}暂不新开仓，等大盘重回60日线上方。`,
        trend: "大盘偏弱",
        dir: 0,
      };
    }
    if (stCode === "WAIT_FLAT" && (vCode === "DAY_CAP" || vCode === "BIAS_CAP")) {
      return {
        stateKey: "chase_blocked",
        badge: "拦",
        color: pal.amber,
        title: "短线涨幅偏高 · 暂不追高",
        plain: `${vReason}，按纪律不追高介入，观察后续回踩承接。`,
        trend: "暂不追高",
        dir: 0,
      };
    }
    const otherVeto = stCode === "WAIT_FLAT" && Boolean(vCode);
    if (otherVeto && ((breakout > 0 && p >= breakout) || (ma20 > 0 && bias <= 4.0))) {
      return {
        stateKey: "gate_wait",
        badge: "等",
        color: pal.amber,
        title: "条件未全满足 · 暂不开仓",
        plain: `${vReason}，虽接近参考位，仍按纪律空仓等待确认。`,
        trend: "等待确认",
        dir: 0,
      };
    }
    if (breakout > 0 && p >= breakout && pw >= 4) {
      if (wAlign === "caution_breakout") {
        return {
          stateKey: "breakout_caution",
          badge: "慎",
          color: pal.orange,
          title: "过前高但趋势偏弱 · 谨慎轻仓",
          plain: `已过${brkLabel} ${fp(breakout)}（推力 ${pw}/5），但综合趋势偏弱，防假突破。`,
          trend: "谨慎试探",
          dir: 1,
        };
      }
      return {
        stateKey: "breakout_go",
        badge: "买",
        color: pal.up,
        title: "突破前高 · 买盘配合可关注",
        plain: `已过${brkLabel} ${fp(breakout)} 且买盘推力充足（${pw}/5），顺势走强。`,
        trend: "多头加速",
        dir: 1,
      };
    }
    if (breakout > 0 && p >= breakout) {
      return {
        stateKey: "breakout_weak",
        badge: "等",
        color: pal.orange,
        title: "过前高但推力不足 · 防假突破",
        plain: `虽过${brkLabel} ${fp(breakout)}，但推力仅 ${pw}/5，等资金补量确认。`,
        trend: "过线缺量",
        dir: 1,
      };
    }
    if (ma20 > 0 && bias <= 4.0 && pw >= 3) {
      return {
        stateKey: "pullback_buy",
        badge: "接",
        color: pal.cyan,
        title: "回踩20日线企稳 · 性价比提升",
        plain: `偏离20日线已收敛（+${bias.toFixed(1)}%），买盘稳住（${pw}/5），比追高更稳妥。`,
        trend: "回踩企稳",
        dir: 1,
      };
    }
    if (ma20 > 0 && bias <= 4.0) {
      return {
        stateKey: "pullback_weak",
        badge: "看",
        color: pal.neutral,
        title: "贴近20日线但买盘弱 · 等企稳",
        plain: `推力仅 ${pw}/5 尚未止跌，等买盘回到 3 档以上再看。`,
        trend: "回踩偏弱",
        dir: 0,
      };
    }
    if (pw >= 4) {
      const gapSeg = breakout > 0 ? `距前高仅差 +${Math.max(0, gap).toFixed(1)}%，` : "";
      const biasSeg = ma20 > 0 ? `当前偏离20日线 +${bias.toFixed(1)}%，` : "";
      return {
        stateKey: "charging",
        badge: "等",
        color: pal.orange,
        title: "买盘走强 · 等突破前高",
        plain: `${gapSeg}${biasSeg}过线再确认。`,
        trend: "向上蓄力",
        dir: 1,
      };
    }
    const waitParts = [];
    if (breakout > 0) waitParts.push(`突破 ${fp(breakout)}`);
    if (ma20 > 0) waitParts.push(`回踩 ${fp(ma20)}`);
    const waitAction = waitParts.length ? `等${waitParts.join("或")}` : "待关键价位确认后再看";
    return {
      stateKey: "wait_mid",
      badge: "等",
      color: pal.amber,
      title: "暂先观望 · 等关键位确认",
      plain: `买盘推力不足（${pw}/5）${ma20 > 0 ? `且离20日线偏远（+${bias.toFixed(1)}%）` : ""}，${waitAction}。`,
      trend: "向上顺风",
      dir: 1,
    };
  }

  function mapRegime(quad) {
    const raw = String((quad && (quad.key || quad.code)) || "").toLowerCase();
    if (raw === "expansion" || raw === "accel") {
      return { regime: "accel", regimePill: (quad && quad.title) ? `风大浪急 · ${quad.title}` : "风大浪急 · 放量加速" };
    }
    if (raw === "golden") {
      return { regime: "golden", regimePill: (quad && quad.title) ? `微风托举 · ${quad.title}` : "微风托举 · 黄金反转" };
    }
    if (raw === "bear" || raw === "down") {
      return { regime: "down", regimePill: (quad && quad.title) ? `逆风下沉 · ${quad.title}` : "逆风下沉 · 杀跌收缩" };
    }
    return { regime: "quiet", regimePill: (quad && quad.title) ? `缩量整固 · ${quad.title}` : "微风蓄势 · 缩量整固" };
  }

  function buildModel(data, opts = {}) {
    const d = data || {};
    const l = d.latest || {};
    const pre = l.pre_levels || {};
    const q = d.quote || {};
    const m = d.metrics || {};
    const meta = d.meta || {};
    const bars = Array.isArray(d.bars) ? d.bars : [];
    const lastBar = bars.length ? bars[bars.length - 1] : {};

    const assetType = String(meta.asset_type || opts.assetType || "stock").toLowerCase();
    const price = fin(q.price, fin(pre.close, fin(l.close, fin(lastBar.close, 0))));
    const ma20 = fin(l.ma20, fin(pre.support_ma20, fin(lastBar.ma20, 0)));
    const rawStop = fin(pre.stop_ref, fin(l.stop_price, fin(l.position && l.position.stop_price, 0)));
    let rawBrk = fin(pre.breakout_20, 0);
    let breakoutLabel = "起飞线";
    if (bars.length) {
      const _nowCn = new Date(Date.now() + 8 * 3600 * 1000);
      const _todayCn = _nowCn.toISOString().slice(0, 10);
      const _lastDt = String((lastBar && lastBar.date) || "").slice(0, 10);
      const _isTodayIntraday = Boolean(
        (lastBar && lastBar._synthesized_t0)
        || (_lastDt && _lastDt >= _todayCn)
        || Boolean(d.intraday || (q && q.is_open))
      );
      const _seenDt = new Set();
      const _doneHighs = [];
      for (let _bi = bars.length - 1; _bi >= 0 && _doneHighs.length < 20; _bi -= 1) {
        const _b = bars[_bi];
        if (!_b) continue;
        const _bdt = String(_b.date || "").slice(0, 10);
        if (_isTodayIntraday) {
          if (_lastDt && _bdt && _bdt >= _lastDt) continue;
          if (!_bdt && _bi === bars.length - 1 && bars.length >= 2) continue;
        }
        if (_bdt) {
          if (_seenDt.has(_bdt)) continue;
          _seenDt.add(_bdt);
        }
        const _hv = fin(_b.high, fin(_b.close, 0));
        if (_hv > 0) _doneHighs.push(_hv);
      }
      const _completedPrev20High = _doneHighs.length ? Math.max(..._doneHighs) : 0;
      if (!(rawBrk > 0) && _completedPrev20High > 0) {
        rawBrk = _completedPrev20High;
        breakoutLabel = "20日前高";
      } else if (rawBrk > 0 && _doneHighs.length >= 20 && _completedPrev20High > 0 && rawBrk > _completedPrev20High * 1.0005) {
        // v31.25.0 guard: prevent stale/legacy backend or intraday high from pushing 起飞线 above completed prior-20-day high
        rawBrk = _completedPrev20High;
      }
    }

    const rawSecid = String(meta.secid || opts.secid || "").trim();
    const isSpecialAsset = ["index", "board", "fund", "otc_fund"].includes(assetType)
      || Boolean(d.is_otc_fund)
      || /^(?:100\.|124\.|90\.|of)/i.test(rawSecid);
    const trendOnly = isSpecialAsset;

    const rsrs = fin(l.rsrs, NaN);
    const buyT = fin(l.thresholds && l.thresholds.buy, fin(d.params && d.params.buy_threshold, 0.7));
    const sellT = fin(l.thresholds && l.thresholds.sell, fin(d.params && d.params.sell_threshold, -0.55));
    const derivedPow = Number.isFinite(rsrs)
      ? (rsrs >= buyT ? 5 : rsrs >= 0.35 ? 4 : rsrs >= 0 ? 3 : rsrs >= sellT ? 2 : 1)
      : 3;
    const power = clamp(Math.round(fin(opts.momLevel, fin(pre.momentum_level, derivedPow))), 1, 5);

    const reg = mapRegime(l.quadrant || {});
    const currency = opts.currency || "¥";
    const decimals = adaptiveDecimals(price || ma20 || 1, fin(meta.decimals, 2));

    const rrVal = fin(m.payoff_ratio, fin(l.signal_quality && l.signal_quality.rr_ratio, 0));
    const payoff = trendOnly ? "趋势跟踪" : (rrVal > 0 ? `亏1赚${rrVal.toFixed(1)}` : "--");

    const sRet = fin(m.total_return_pct, NaN);
    const bRet = fin(m.benchmark_return_pct, NaN);
    const sDD = Math.abs(fin(m.max_drawdown_pct, NaN));
    const bDD = Math.abs(fin(m.benchmark_max_drawdown_pct, NaN));
    let edge = "--";
    if (Number.isFinite(sRet) && Number.isFinite(bRet)) {
      const alpha = sRet - bRet;
      const alphaStr = alpha >= 0 ? `多赚+${alpha.toFixed(0)}%` : `落后${alpha.toFixed(0)}%`;
      if (Number.isFinite(sDD) && Number.isFinite(bDD)) {
        const saved = bDD - sDD;
        const ddStr = saved >= 0 ? `少亏${saved.toFixed(0)}%` : `多亏${Math.abs(saved).toFixed(0)}%`;
        edge = `${alphaStr} · ${ddStr}`;
      } else {
        edge = alphaStr;
      }
    }

    // 3 Funnel Metrics (bull_score_v2, fake_risk_v2, rs60_pct) with lightweight client-side fallback from bars
    let bullScoreV2 = Number.isFinite(Number(l.bull_score_v2)) ? Number(l.bull_score_v2) : null;
    let fakeRiskV2 = Number.isFinite(Number(l.fake_risk_v2)) ? Number(l.fake_risk_v2) : null;
    let rs60Pct = Number.isFinite(Number(l.rs60_pct)) ? Number(l.rs60_pct) : null;
    if (!trendOnly && (bullScoreV2 === null || fakeRiskV2 === null || rs60Pct === null) && bars.length >= 61) {
      const nB = bars.length;
      const cNow = fin(bars[nB - 1] && bars[nB - 1].close, price);
      const c60 = fin(bars[nB - 61] && bars[nB - 61].close, 0);
      const c20 = fin(bars[nB - 21] && bars[nB - 21].close, 0);
      const c5 = fin(bars[nB - 6] && bars[nB - 6].close, 0);
      if (rs60Pct === null && cNow > 0 && c60 > 0) {
        rs60Pct = ((cNow / c60) - 1) * 100;
      }
      if (bullScoreV2 === null && cNow > 0) {
        const sl20 = bars.slice(-20);
        const sl50 = bars.slice(-50);
        const avg20 = sl20.reduce((a, b) => a + fin(b && b.close, 0), 0) / Math.max(1, sl20.length);
        const avg50 = sl50.reduce((a, b) => a + fin(b && b.close, 0), 0) / Math.max(1, sl50.length);
        let pathSum = 0;
        for (let i = nB - 20; i < nB; i += 1) {
          pathSum += Math.abs(fin(bars[i] && bars[i].close, 0) - fin(bars[i - 1] && bars[i - 1].close, 0));
        }
        const er = pathSum > 0 && c20 > 0 ? Math.abs(cNow - c20) / pathSum : 0.25;
        const r20 = c20 > 0 ? ((cNow / c20) - 1) * 100 : 0;
        const r60 = c60 > 0 ? ((cNow / c60) - 1) * 100 : 0;
        let bs = 48;
        if (avg20 > 0 && cNow >= avg20) bs += 10;
        if (avg50 > 0 && cNow >= avg50) bs += 10;
        if (avg20 > 0 && avg50 > 0 && avg20 >= avg50) bs += 6;
        bs += clamp(r20 * 0.55, -14, 14);
        bs += clamp(r60 * 0.22, -10, 12);
        bs += clamp((er - 0.22) * 28, -8, 12);
        bullScoreV2 = Math.round(clamp(bs, 8, 95) * 10) / 10;
      }
      if (fakeRiskV2 === null && cNow > 0) {
        const last5 = bars.slice(-5);
        const wickAvg = last5.reduce((acc, b) => {
          const h = fin(b && b.high, 0), loB = fin(b && b.low, 0), o = fin(b && b.open, 0), c = fin(b && b.close, 0);
          const rng = Math.max(h - loB, 1e-6);
          const upWick = Math.max(0, h - Math.max(o, c));
          return acc + upWick / rng;
        }, 0) / Math.max(1, last5.length);
        const bias20 = ma20 > 0 ? ((cNow - ma20) / ma20) * 100 : 0;
        const r5 = c5 > 0 ? ((cNow / c5) - 1) * 100 : 0;
        let fr = 24 + wickAvg * 34;
        if (bias20 > 8) fr += (bias20 - 8) * 1.4;
        if (r5 > 10) fr += (r5 - 10) * 1.2;
        if (bias20 < -3) fr += Math.min(18, Math.abs(bias20 + 3) * 1.6);
        fakeRiskV2 = Math.round(clamp(fr, 8, 92) * 10) / 10;
      }
    }

    const quadRaw = l.quadrant || {};
    const quadCode = String(quadRaw.code || quadRaw.key || "").toLowerCase();
    const quadTitle = String(quadRaw.title || "");
    const vol20 = Number.isFinite(Number(l.vol20)) ? Number(l.vol20) : null;
    const turn20 = Number.isFinite(Number(l.turn20)) ? Number(l.turn20) : null;

    const _sv14 = (l && l.smart_v14) || {};
    const _vdiag = _sv14.veto_diagnosis || (pre && pre.wait_veto_diagnosis) || null;
    const _l1Item = (_vdiag && Array.isArray(_vdiag.items)) ? _vdiag.items.find((it) => it && it.code === "L1_MKT") : null;
    const _bLbl = String(_sv14.badge_label || "");
    const l1Blocked = !trendOnly && Boolean(
      (_vdiag && _vdiag.has_veto && (_vdiag.primary_code === "L1_MKT" || (_l1Item && !_l1Item.ok)))
      || _bLbl.includes("大盘防守") || _bLbl.includes("大盘滤网拦截")
    );
    const _rawL1Lbl = String((_vdiag && _vdiag.primary_code === "L1_MKT" && _vdiag.primary_reason) || (_l1Item && _l1Item.label) || (_vdiag && _vdiag.primary_label) || "");
    const l1Reason = _rawL1Lbl.includes("创业板指")
      ? "创业板指在60日线下方"
      : (_rawL1Lbl.includes("沪深300") ? "沪深300在60日线下方" : "大盘在60日线下方");
    const strategyGate = {
      stateCode: String(_sv14.state_code || ""),
      weatherAlign: String(_sv14.weather_alignment || ""),
      vetoCode: String((_vdiag && _vdiag.has_veto && _vdiag.primary_code) || ""),
      vetoReason: String((_vdiag && _vdiag.primary_reason) || (l1Blocked ? l1Reason : "")),
    };

    return {
      secid: String(meta.secid || opts.secid || ""),
      name: String(meta.name || ""),
      assetType,
      trendOnly,
      l1Blocked,
      l1Reason,
      strategyGate,
      price,
      ma20,
      breakout: trendOnly ? 0 : rawBrk,
      breakoutLabel,
      stop: rawStop,
      power,
      regime: reg.regime,
      regimePill: reg.regimePill,
      quadCode,
      quadTitle,
      vol20,
      turn20,
      bullScoreV2,
      fakeRiskV2,
      rs60Pct,
      currency,
      decimals,
      holdingCost: trendOnly ? 0 : fin(opts.holdingCost, 0),
      holdingQty: trendOnly ? 0 : fin(opts.holdingQty, fin(opts.qty, 0)),
      payoff,
      edge,
    };
  }

  let _activeInstance = null;

  function createInstance(container, initialModel, callbacks = {}) {
    let model = initialModel;
    let domain = computeDomain(model);
    let palette = readThemePalette();
    let state = {
      price: model.price,
      targetPrice: model.price,
      power: model.power,
    };

    container.innerHTML = `
      <div class="hz-alt-wrap">
        <div class="hz-alt-head">
          <div class="hz-alt-head-main">
            <div class="hz-alt-head-left">
              <div class="hz-alt-badge" data-alt-badge>等</div>
              <div class="hz-alt-copy">
                <div class="hz-alt-title" data-alt-title>等待信号加载</div>
                <div class="hz-alt-plain" data-alt-plain></div>
              </div>
            </div>
            <div class="hz-alt-head-right">
              <span class="hz-alt-live-pill" data-alt-live>
                <span class="hz-alt-live-dot" data-alt-live-dot aria-hidden="true"></span>
                <span>实时追踪</span>
              </span>
            </div>
          </div>
          <div class="hz-alt-funnel-row" data-alt-funnel hidden></div>
        </div>
        <div class="hz-alt-stage">
          <canvas class="hz-alt-canvas" data-alt-canvas aria-label="一图看懂实时智能指示"></canvas>
          <div class="hz-alt-thrust" data-alt-thrust aria-label="实时买盘推力"${model.trendOnly ? ' hidden style="display:none"' : ""}>
            <span class="hz-alt-thrust-lbl">推力</span>
            <div class="hz-alt-led-col" aria-hidden="true">
              <span class="hz-alt-led" data-level="1"></span>
              <span class="hz-alt-led" data-level="2"></span>
              <span class="hz-alt-led" data-level="3"></span>
              <span class="hz-alt-led" data-level="4"></span>
              <span class="hz-alt-led" data-level="5"></span>
            </div>
            <span class="hz-alt-thrust-val" data-alt-tval>3/5</span>
          </div>
        </div>
        <div class="hz-alt-quad" data-alt-quad></div>
        <div class="hz-alt-foot">
          <div class="hz-alt-tele">
            <span>方向 <strong data-alt-trend>--</strong></span>
            <span class="hz-alt-sep">|</span>
            <span>赔率 <strong data-alt-payoff>--</strong></span>
            <span class="hz-alt-sep">|</span>
            <span>战绩 <strong data-alt-edge>--</strong></span>
          </div>
          <button type="button" class="hz-alt-pro-link" data-alt-pro>专业参数 ▾</button>
        </div>
      </div>`;

    const badgeEl = container.querySelector("[data-alt-badge]");
    const titleEl = container.querySelector("[data-alt-title]");
    const plainEl = container.querySelector("[data-alt-plain]");
    const liveDotEl = container.querySelector("[data-alt-live-dot]");
    const funnelEl = container.querySelector("[data-alt-funnel]");
    const quadEl = container.querySelector("[data-alt-quad]");
    const stageEl = container.querySelector(".hz-alt-stage");
    const canvas = container.querySelector("[data-alt-canvas]");
    const thrustEl = container.querySelector("[data-alt-thrust]");
    const tvalEl = container.querySelector("[data-alt-tval]");
    const ledBars = Array.from(container.querySelectorAll(".hz-alt-led"));
    const trendEl = container.querySelector("[data-alt-trend]");
    const payoffEl = container.querySelector("[data-alt-payoff]");
    const edgeEl = container.querySelector("[data-alt-edge]");
    const proBtn = container.querySelector("[data-alt-pro]");
    const ctx = canvas.getContext("2d");

    let W = 360;
    let H = 292;
    let dpr = 1;
    let rafId = null;
    let isVisible = true;
    let isPageActive = true;
    let isDocVisible = typeof document !== "undefined" ? !document.hidden : true;
    let reducedMotion = false;
    try {
      reducedMotion = Boolean(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
    } catch (_) {}

    function priceToY(p) {
      const topPad = 32;
      const botPad = 24;
      const span = Math.max(domain.pMax - domain.pMin, 1e-9);
      return topPad + ((domain.pMax - clamp(p, domain.pMin, domain.pMax)) / span) * (H - topPad - botPad);
    }

    function resize(roEntry) {
      const cw = canvas.clientWidth || (stageEl ? stageEl.clientWidth : 0);
      const ch = canvas.clientHeight || (stageEl ? stageEl.clientHeight : 0);
      const rect = canvas.getBoundingClientRect();
      const nextW = cw >= 40 ? cw : (rect ? rect.width : 0);
      const nextH = ch >= 40 ? ch : (rect ? rect.height : 0);
      if (nextW < 40 || nextH < 40) return;
      const rawDpr = Math.min(window.devicePixelRatio || 1, 3);
      let pxW = Math.round(nextW * rawDpr);
      let pxH = Math.round(nextH * rawDpr);
      if (roEntry && roEntry.devicePixelContentBoxSize && roEntry.devicePixelContentBoxSize[0]) {
        const dpBox = roEntry.devicePixelContentBoxSize[0];
        if (dpBox.inlineSize >= 40 && dpBox.blockSize >= 40) {
          pxW = Math.round(dpBox.inlineSize);
          pxH = Math.round(dpBox.blockSize);
        }
      }
      dpr = pxW / nextW;
      W = nextW;
      H = nextH;
      if (canvas.width !== pxW || canvas.height !== pxH) {
        canvas.width = pxW;
        canvas.height = pxH;
      }
      ctx.setTransform(pxW / nextW, 0, 0, pxH / nextH, 0, 0);
      ctx.imageSmoothingEnabled = true;
      drawFrame(performance.now());
    }

    function syncUI() {
      const res = evaluate(state.targetPrice, state.power, model, palette);
      if (badgeEl) {
        badgeEl.textContent = res.badge;
        badgeEl.style.color = res.color;
        badgeEl.style.borderColor = res.color;
        badgeEl.style.backgroundColor = palette.isLight ? `${res.color}16` : `${res.color}22`;
      }
      if (titleEl) titleEl.textContent = res.title;
      if (plainEl) plainEl.textContent = res.plain;
      if (liveDotEl) {
        liveDotEl.style.backgroundColor = res.color;
        liveDotEl.style.boxShadow = `0 0 6px ${res.color}88`;
      }

      if (trendEl) {
        trendEl.textContent = res.trend;
        trendEl.style.color = (res.dir > 0 && (res.stateKey === "breakout_go" || res.stateKey === "wait_mid" || res.stateKey === "charging" || res.stateKey === "hold_breakout"))
          ? palette.up
          : res.color;
      }
      if (payoffEl) payoffEl.textContent = model.payoff || "--";
      if (edgeEl) edgeEl.textContent = model.edge || "--";

      if (thrustEl) {
        thrustEl.hidden = Boolean(model.trendOnly);
        thrustEl.style.display = model.trendOnly ? "none" : "";
      }
      ledBars.forEach((bar) => {
        const lv = parseInt(bar.dataset.level, 10);
        const on = lv <= state.power;
        if (on) {
          const c = palette.powerColors[lv - 1] || palette.amber;
          bar.style.backgroundColor = c;
          bar.style.borderColor = c;
          bar.style.boxShadow = palette.isLight ? `0 0 5px ${c}44` : `0 0 8px ${c}66`;
          bar.style.opacity = "1";
        } else {
          bar.style.backgroundColor = palette.ledOffBg;
          bar.style.borderColor = palette.ledOffBorder;
          bar.style.boxShadow = "none";
          bar.style.opacity = "0.55";
        }
      });
      if (tvalEl) {
        tvalEl.textContent = `${state.power}/5`;
        tvalEl.style.color = palette.powerColors[state.power - 1] || palette.amber;
      }

      if (funnelEl) {
        const fh = typeof window !== "undefined" ? window.__v25FunnelHelpers : null;
        const hasAny = !model.trendOnly && (model.bullScoreV2 !== null || model.fakeRiskV2 !== null || model.rs60Pct !== null);
        if (hasAny && fh) {
          const bVal = model.bullScoreV2;
          const fVal = model.fakeRiskV2;
          const rVal = model.rs60Pct;
          const bCls = fh.v25ClassifyBull(bVal);
          const fCls = fh.v25ClassifyFake(fVal);
          const rCls = fh.v25ClassifyRs60(rVal);
          const bTxt = bVal !== null ? Number(bVal).toFixed(0) : "--";
          const fTxt = fVal !== null ? Number(fVal).toFixed(0) : "--";
          const rTxt = rVal !== null ? `${Number(rVal) >= 0 ? "+" : ""}${Number(rVal).toFixed(1)}%` : "--";
          let verdictHtml = "";
          if (bVal !== null && fVal !== null && rVal !== null) {
            if (bCls.red || fCls.red || rCls.red) {
              verdictHtml = `<span class="v25-sem-pill is-red" title="三项指标触发红线一票否决">⛔ 否决</span>`;
            } else if (bCls.good && fCls.good && rCls.good) {
              verdictHtml = `<span class="v25-sem-pill is-emerald" title="大牛≥65 · 假突破<32 · RS60在-10%~+20%">★ 优选</span>`;
            }
          }
          funnelEl.innerHTML = `
            <div class="hz-alt-funnel-metrics">
              <span class="v25-sem-pill is-${bCls.tone}" title="大牛分 · ${bCls.tag} ${bTxt}（${bCls.full}）"><em>大牛</em><b>${bTxt}</b></span>
              <span class="v25-sem-pill is-${fCls.tone}" title="假突破 · ${fCls.tag} ${fTxt}（${fCls.full}）"><em>假破</em><b>${fTxt}</b></span>
              <span class="v25-sem-pill is-${rCls.tone}" title="RS60 · ${rCls.tag} ${rTxt}（${rCls.full}）"><em>RS60</em><b>${rTxt}</b></span>
            </div>
            ${verdictHtml ? `<div class="hz-alt-fm-verdict">${verdictHtml}</div>` : ""}`;
          funnelEl.hidden = false;
        } else {
          funnelEl.innerHTML = "";
          funnelEl.hidden = true;
        }
      }

      if (quadEl) {
        const activeQ = model.quadCode || (model.regime === "accel" ? "expansion" : (model.regime === "golden" ? "golden" : (model.regime === "down" ? "bear" : "coiling")));
        const qItems = [
          { key: "golden", axis: "波动↓ · 换手↑", name: "黄金反转区", desc: "低波放量 · 资金吸筹", tone: "golden" },
          { key: "coiling", axis: "波动↓ · 换手↓", name: "缩量整固区", desc: "缩量收敛 · 变盘蓄势", tone: "coiling" },
          { key: "expansion", axis: "波动↑ · 换手↑", name: "放量加速区", desc: "高波放量 · 顺势博弈", tone: "expansion" },
          { key: "bear", axis: "波动↑ · 换手↓", name: "杀跌收缩区", desc: "高波缩量 · 防守观望", tone: "bear" },
        ];
        const activeObj = qItems.find((q) => q.key === activeQ) || qItems[1];
        const badgeText = model.quadTitle || activeObj.name;
        const liveParts = [];
        if (model.vol20 !== null) liveParts.push(`波动 ${model.vol20.toFixed(1)}%`);
        if (model.turn20 !== null) liveParts.push(`换手 ${model.turn20.toFixed(2)}%`);
        quadEl.classList.add("hzp-quad-collapsible");
        if (quadEl.dataset.hzpQuadOpen === "0") {
          quadEl.classList.add("is-collapsed");
        } else {
          quadEl.dataset.hzpQuadOpen = "1";
          quadEl.classList.remove("is-collapsed");
        }
        quadEl.innerHTML = `
          <div class="hz-alt-quad-head" role="button" tabindex="0" title="点击展开或收起波动/换手四象限">
            <div class="hz-alt-quad-title-grp">
              <span class="hz-alt-quad-title">波动 / 换手四象限</span>
              ${liveParts.length ? `<span class="hz-alt-quad-live">${liveParts.join(" · ")}</span>` : ""}
            </div>
            <span class="hz-alt-quad-badge is-tone-${activeObj.tone}">${badgeText} <i class="hzp-quad-caret" aria-hidden="true">▾</i></span>
          </div>
          <div class="hz-alt-quad-matrix">
            ${qItems.map((q) => {
              const isAct = q.key === activeQ;
              return `<div class="hz-alt-qtile is-tone-${q.tone}${isAct ? " is-active" : ""}">
                <div class="hz-alt-qtile-top">
                  <span class="hz-alt-qtile-axis">${q.axis}</span>
                  ${isAct ? '<span class="hz-alt-qtile-dot" aria-hidden="true"></span>' : ""}
                </div>
                <div class="hz-alt-qtile-name">${q.name}</div>
                <div class="hz-alt-qtile-desc">${q.desc}</div>
              </div>`;
            }).join("")}
          </div>`;
      }
      if (reducedMotion) drawFrame(performance.now());
    }

    function drawRoundedRect(x, y, w, h, r) {
      ctx.beginPath();
      ctx.moveTo(x + r, y);
      ctx.arcTo(x + w, y, x + w, y + h, r);
      ctx.arcTo(x + w, y + h, x, y + h, r);
      ctx.arcTo(x, y + h, x, y, r);
      ctx.arcTo(x, y, x + w, y, r);
      ctx.closePath();
    }

    function drawFrame(now) {
      if (W < 40 || H < 40) return;
      const t = (now || 0) * 0.001;
      if (reducedMotion) {
        state.price = state.targetPrice;
      } else {
        state.price += (state.targetPrice - state.price) * 0.42;
      }

      const p = state.price;
      const pw = state.power;
      const pal = palette;
      const res = evaluate(p, pw, model, pal);
      const cur = model.currency || "¥";
      const dec = adaptiveDecimals(p || model.price || 1, model.decimals ?? 2);
      const fp = (v) => formatPrice(v, cur, dec);

      const isNarrow = W < 380;
      const leftAxisX = Math.round(W < 360 ? 56 : 64);
      const rightEdge = Math.round(model.trendOnly ? (W - 14) : (W - 56));
      const cx = Math.round(leftAxisX + (rightEdge - leftAxisX) * (isNarrow ? 0.36 : 0.41));
      const snapLine = (v) => Math.floor(v) + 0.5;
      const pillBackBg = pal.isLight ? "rgba(255, 255, 255, 0.90)" : "rgba(13, 14, 22, 0.84)";
      const crispTickCol = pal.isLight ? "rgba(30, 41, 59, 0.78)" : "rgba(216, 222, 238, 0.76)";
      const crispSubCol = pal.isLight ? "rgba(51, 65, 85, 0.88)" : "rgba(216, 222, 238, 0.86)";

      const hasBreak = !model.trendOnly && model.breakout > 0;
      const hasMa20 = model.ma20 > 0;
      const hasStop = model.stop > 0;
      const hasHold = model.holdingCost > 0;

      const yBreak = hasBreak ? priceToY(model.breakout) : 0;
      const yMa20 = hasMa20 ? priceToY(model.ma20) : 0;
      const yStop = hasStop ? priceToY(model.stop) : H;
      const yHold = hasHold ? priceToY(model.holdingCost) : 0;
      const yCraft = priceToY(p);

      const gapBreak = (hasBreak && p > 0) ? ((model.breakout - p) / p) * 100 : 0;
      const biasMa20 = (hasMa20 && model.ma20 > 0) ? ((p - model.ma20) / model.ma20) * 100 : 0;
      const cushionStop = (hasStop && p > 0) ? ((p - model.stop) / p) * 100 : 0;

      // 1. Clean Architectural Canvas Base
      ctx.fillStyle = pal.canvasBg;
      ctx.fillRect(0, 0, W, H);

      // Soft vertical atmospheric zone fades (no boxy fills, no visual clutter)
      if (hasBreak && yBreak > 4) {
        const gTop = ctx.createLinearGradient(0, 0, 0, yBreak);
        gTop.addColorStop(0, pal.launchZone);
        gTop.addColorStop(1, "rgba(0,0,0,0)");
        ctx.fillStyle = gTop;
        ctx.fillRect(leftAxisX, 0, rightEdge - leftAxisX, yBreak);
      }
      if (hasStop && H - yStop > 4) {
        const gBot = ctx.createLinearGradient(0, yStop, 0, H);
        gBot.addColorStop(0, "rgba(0,0,0,0)");
        gBot.addColorStop(1, pal.stopTrench);
        ctx.fillStyle = gBot;
        ctx.fillRect(leftAxisX, yStop, rightEdge - leftAxisX, H - yStop);
      }

      // 2. Precision Left Vernier Scale (major + hairline minor ticks)
      const axisX = snapLine(leftAxisX);
      ctx.strokeStyle = pal.axisLine;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(axisX, 16);
      ctx.lineTo(axisX, H - 16);
      ctx.stroke();

      const step = niceStep(domain.pMax - domain.pMin);
      const firstTick = Math.ceil(domain.pMin / step) * step;
      ctx.font = '600 10.5px "SF Mono", "JetBrains Mono", "Consolas", "Microsoft YaHei UI", monospace';
      ctx.textAlign = "right";
      let guardTicks = 0;
      for (let val = firstTick; val <= domain.pMax + step * 0.01 && guardTicks < 40; val += step, guardTicks += 1) {
        const ty = snapLine(priceToY(val));
        if (ty >= 24 && ty <= H - 20) {
          ctx.strokeStyle = pal.tickLine;
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(axisX - 5, ty);
          ctx.lineTo(axisX, ty);
          ctx.stroke();
          ctx.fillStyle = crispTickCol;
          ctx.fillText(formatTickLabel(val, step, dec), leftAxisX - 8, Math.round(ty + 3.5));
        }
        const halfY = snapLine(priceToY(val + step * 0.5));
        if (halfY >= 24 && halfY <= H - 20) {
          ctx.strokeStyle = pal.tickLine;
          ctx.globalAlpha = 0.42;
          ctx.beginPath();
          ctx.moveTo(axisX - 3, halfY);
          ctx.lineTo(axisX, halfY);
          ctx.stroke();
          ctx.globalAlpha = 1;
        }
      }

      ctx.fillStyle = crispTickCol;
      ctx.textAlign = "right";
      ctx.font = '600 10.5px "SF Mono", "Microsoft YaHei UI", sans-serif';
      ctx.fillText(cur, leftAxisX - 8, 16);

      // Subtle vertical gradient center telemetry spine
      const spineGrad = ctx.createLinearGradient(0, 18, 0, H - 18);
      spineGrad.addColorStop(0, "rgba(148,163,184,0)");
      spineGrad.addColorStop(0.18, pal.spineLine);
      spineGrad.addColorStop(0.82, pal.spineLine);
      spineGrad.addColorStop(1, "rgba(148,163,184,0)");
      ctx.strokeStyle = spineGrad;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(cx, 18);
      ctx.lineTo(cx, H - 18);
      ctx.stroke();

      // Precompute Live Telemetry Price Capsule geometry so right-side labels never collide with it
      const priceText = fp(p);
      const _g = model.strategyGate || {};
      const _gSt = String(_g.stateCode || "");
      const _gVc = String(_g.vetoCode || "");
      const subText = model.trendOnly
        ? (hasMa20 ? `均线偏离 ${biasMa20 >= 0 ? "+" : ""}${biasMa20.toFixed(1)}%` : "实时趋势")
        : (_gSt === "SUSPENDED" ? "停牌 · 信号暂停"
          : _gSt === "LIMIT_DOWN_LOCKED" ? "跌停封板 · 待开板"
          : _gSt === "LIMIT_UP_BLOCKED" ? "涨停封板 · 不追高"
          : _gSt === "T1_LOCKED_TODAY" ? "当日买入 · T+1锁仓"
          : _gSt === "COOLDOWN" ? "冷静期 · 暂不开仓"
          : model.l1Blocked ? `买盘 ${pw}/5 · 大盘防守`
          : (_gSt === "WAIT_FLAT" && (_gVc === "DAY_CAP" || _gVc === "BIAS_CAP")) ? `买盘 ${pw}/5 · 暂不追高`
          : `买盘 ${pw}/5 · ${hasBreak ? (gapBreak > 0 ? `距破 +${gapBreak.toFixed(1)}%` : "已过前高") : "实时追踪"}`);
      const tagW = Math.round(Math.min(156, Math.max(isNarrow ? 114 : 130, rightEdge - cx - 26)));
      const tagH = 40;
      const tagX = Math.round(Math.max(cx + 24, Math.min(cx + 28, rightEdge - tagW - 2)));
      const tagY = Math.round(clamp(yCraft - tagH * 0.5, 26, H - tagH - 6));
      const collidesRightTag = (ly) => (ly >= tagY - 6 && ly <= tagY + tagH + 12);

      // 3. Top-left minimal regime pill
      const regKey = model.regime || "quiet";
      const regColor = regKey === "accel" ? pal.orange : (regKey === "golden" ? pal.cyan : pal.neutral);
      const chipText = model.trendOnly ? `趋势模式 · ${model.regimePill}` : `${model.regimePill}`;
      ctx.font = '600 10.5px "PingFang SC", "Microsoft YaHei UI", "Inter", sans-serif';
      const chipW = Math.round(Math.min(rightEdge - leftAxisX - 18, ctx.measureText(chipText).width + 22));
      drawRoundedRect(leftAxisX + 10, 7, chipW, 20, 10);
      ctx.fillStyle = pal.isLight ? "rgba(15,23,42,0.05)" : "rgba(255,255,255,0.055)";
      ctx.fill();
      ctx.fillStyle = regColor;
      ctx.beginPath();
      ctx.arc(leftAxisX + 19, 17, 2.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.textAlign = "left";
      ctx.fillText(chipText, leftAxisX + 26, 21);

      const placedLabelYs = [27];
      const resolveLabelY = (desiredY) => {
        let y = Math.round(clamp(desiredY, 37, H - 8));
        for (let iter = 0; iter < 5; iter += 1) {
          const hit = placedLabelYs.find((py) => Math.abs(py - y) < 15);
          if (hit === undefined) break;
          y = y >= hit ? hit + 15 : hit - 15;
          y = Math.round(clamp(y, 37, H - 8));
        }
        placedLabelYs.push(y);
        return y;
      };

      // 4. Key Level Horizons (Breakout / MA20 / Stop / Holding Cost)
      if (hasBreak) {
        const yBrkSnap = snapLine(yBreak);
        ctx.save();
        ctx.setLineDash([4, 4]);
        ctx.strokeStyle = pal.up;
        ctx.globalAlpha = p >= model.breakout ? 0.94 : 0.70;
        ctx.lineWidth = p >= model.breakout ? 1.5 : 1;
        ctx.beginPath();
        ctx.moveTo(leftAxisX, yBrkSnap);
        ctx.lineTo(rightEdge, yBrkSnap);
        ctx.stroke();
        ctx.restore();

        // Precision gate ticks flanking the spine
        ctx.fillStyle = pal.up;
        ctx.globalAlpha = 0.88;
        ctx.fillRect(cx - 32, Math.round(yBreak - 3), 2, 6);
        ctx.fillRect(cx + 30, Math.round(yBreak - 3), 2, 6);
        ctx.globalAlpha = 1;

        const brkNearPrice = Number.isFinite(yCraft) && Math.abs(yBreak - yCraft) < 34;
        const rawBrkY = brkNearPrice ? (yCraft <= yBreak ? yBreak + 15 : yBreak - 14) : (yBreak - 6);
        const brkLblY = resolveLabelY(rawBrkY);
        const brkTxt = `${model.breakoutLabel || "起飞线"} ${fp(model.breakout)}`;
        ctx.font = '600 11px "PingFang SC", "Microsoft YaHei UI", "SF Mono", sans-serif';
        const brkTw = ctx.measureText(brkTxt).width;
        ctx.fillStyle = pillBackBg;
        drawRoundedRect(leftAxisX + 7, brkLblY - 11, Math.round(brkTw + 10), 15, 4);
        ctx.fill();
        ctx.textAlign = "left";
        ctx.fillStyle = pal.up;
        ctx.fillText(brkTxt, leftAxisX + 12, brkLblY);
        if (!collidesRightTag(brkLblY)) {
          ctx.textAlign = "right";
          ctx.fillStyle = crispSubCol;
          ctx.font = '600 10.5px "SF Mono", "Microsoft YaHei UI", monospace';
          ctx.fillText(gapBreak > 0 ? `距突破 +${gapBreak.toFixed(1)}%` : `已突破 +${Math.abs(gapBreak).toFixed(1)}%`, rightEdge - 4, brkLblY);
        }
      }

      if (hasMa20) {
        const yMaSnap = snapLine(yMa20);
        ctx.strokeStyle = pal.cyan;
        ctx.globalAlpha = pal.isLight ? 0.68 : 0.56;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(leftAxisX, yMaSnap);
        ctx.lineTo(rightEdge, yMaSnap);
        ctx.stroke();
        ctx.globalAlpha = 1;

        const nearPrice = Number.isFinite(yCraft) && Math.abs(yMa20 - yCraft) < 28;
        const rawMaY = nearPrice ? (yCraft >= yMa20 ? yMa20 - 12 : yMa20 + 18) : ((hasStop && yMa20 <= yStop) ? yMa20 - 7 : yMa20 + 15);
        const maLblY = resolveLabelY(rawMaY);
        const maText = `20日线 ${fp(model.ma20)}`;
        ctx.font = '600 11px "PingFang SC", "Microsoft YaHei UI", "SF Mono", sans-serif';
        const maTw = ctx.measureText(maText).width;
        ctx.fillStyle = pillBackBg;
        drawRoundedRect(leftAxisX + 7, maLblY - 11, Math.round(maTw + 10), 15, 4);
        ctx.fill();
        ctx.textAlign = "left";
        ctx.fillStyle = pal.cyan;
        ctx.fillText(maText, leftAxisX + 12, maLblY);
        if (Number.isFinite(biasMa20) && Math.abs(yMa20 - yCraft) > 12) {
          const aboveMa = yCraft < yMa20;
          const tenseMa = Math.abs(biasMa20) > 6.0;
          const biasCol = aboveMa ? (tenseMa ? pal.orange : pal.cyan) : pal.amber;
          const biasTxt = aboveMa ? `${tenseMa ? "偏高" : "均线"} +${biasMa20.toFixed(1)}%` : `线下 ${biasMa20.toFixed(1)}%`;
          const biasY = !collidesRightTag(maLblY) ? maLblY : (!collidesRightTag(yMa20 + 15) ? yMa20 + 15 : null);
          if (biasY !== null) {
            ctx.textAlign = "right";
            ctx.fillStyle = biasCol;
            ctx.font = '600 10.5px "SF Mono", "Microsoft YaHei UI", monospace';
            ctx.fillText(biasTxt, rightEdge - 4, biasY);
          }
        }
      }

      if (hasStop) {
        const yStopSnap = snapLine(yStop);
        ctx.strokeStyle = pal.amber;
        ctx.globalAlpha = 0.88;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(leftAxisX, yStopSnap);
        ctx.lineTo(rightEdge, yStopSnap);
        ctx.stroke();
        ctx.globalAlpha = 1;

        const stopLblY = resolveLabelY((hasMa20 && yStop >= yMa20) ? yStop + 15 : yStop - 6);
        const stopTxt = `安全底线 ${fp(model.stop)}`;
        ctx.font = '600 11px "PingFang SC", "Microsoft YaHei UI", "SF Mono", sans-serif';
        const stopTw = ctx.measureText(stopTxt).width;
        ctx.fillStyle = pillBackBg;
        drawRoundedRect(leftAxisX + 7, stopLblY - 11, Math.round(stopTw + 10), 15, 4);
        ctx.fill();
        ctx.textAlign = "left";
        ctx.fillStyle = pal.amber;
        ctx.fillText(stopTxt, leftAxisX + 12, stopLblY);
        if (!collidesRightTag(stopLblY)) {
          ctx.textAlign = "right";
          ctx.fillStyle = crispSubCol;
          ctx.font = '600 10.5px "SF Mono", "Microsoft YaHei UI", monospace';
          ctx.fillText(cushionStop >= 0 ? `安全垫 +${cushionStop.toFixed(1)}%` : `已破 ${cushionStop.toFixed(1)}%`, rightEdge - 4, stopLblY);
        }
      }

      if (hasHold) {
        const yHoldSnap = snapLine(yHold);
        ctx.save();
        ctx.setLineDash([2, 3]);
        ctx.strokeStyle = pal.violet;
        ctx.lineWidth = 1.25;
        ctx.beginPath();
        ctx.moveTo(leftAxisX, yHoldSnap);
        ctx.lineTo(rightEdge, yHoldSnap);
        ctx.stroke();
        ctx.restore();

        const holdPnl = ((p - model.holdingCost) / model.holdingCost) * 100;
        const holdLblY = resolveLabelY(yHold - 6);
        ctx.textAlign = "left";
        ctx.fillStyle = pal.violet;
        ctx.font = '600 11px "PingFang SC", "Microsoft YaHei UI", "SF Mono", sans-serif';
        ctx.fillText(`我的成本 ${fp(model.holdingCost)}`, leftAxisX + 12, holdLblY);
        if (!collidesRightTag(holdLblY)) {
          ctx.textAlign = "right";
          ctx.fillStyle = holdPnl >= 0 ? pal.up : pal.down;
          ctx.font = '600 10.5px "SF Mono", "Microsoft YaHei UI", monospace';
          ctx.fillText(`浮盈 ${holdPnl >= 0 ? "+" : ""}${holdPnl.toFixed(1)}%`, rightEdge - 4, holdLblY);
        }
      }

      // 5. Edge-hugging MA20 Tension Rail (hugging left axis so it NEVER crosses any price pill)
      if (hasMa20 && Math.abs(yMa20 - yCraft) > 18) {
        const above = yCraft < yMa20;
        const tense = Math.abs(biasMa20) > 6.0;
        const col = above ? (tense ? pal.orange : pal.cyan) : pal.amber;
        const railX = snapLine(leftAxisX + 2);
        ctx.strokeStyle = col;
        ctx.globalAlpha = 0.78;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(railX, snapLine(yCraft));
        ctx.lineTo(railX, snapLine(yMa20));
        ctx.stroke();
        ctx.globalAlpha = 1;
      }

      // 6. Horizontal Axis Lock-On Scanline + Left Vernier Pointer
      ctx.strokeStyle = pal.scanLine;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(leftAxisX, yCraft);
      ctx.lineTo(cx - 21, yCraft);
      ctx.stroke();

      ctx.fillStyle = res.color;
      ctx.beginPath();
      ctx.moveTo(leftAxisX + 1, yCraft);
      ctx.lineTo(leftAxisX - 5, yCraft - 3.5);
      ctx.lineTo(leftAxisX - 5, yCraft + 3.5);
      ctx.closePath();
      ctx.fill();

      // 7. High-Craft Precision Smart Reticle (calm, tech-forward focal point)
      const pulse = reducedMotion ? 0 : Math.sin(t * 2.2);
      ctx.save();
      ctx.translate(cx, yCraft);

      // Soft breathing radial halo
      const haloR = 24 + pulse * 3;
      const haloGrad = ctx.createRadialGradient(0, 0, 6, 0, 0, haloR);
      haloGrad.addColorStop(0, pal.isLight ? `${res.color}28` : `${res.color}30`);
      haloGrad.addColorStop(1, "rgba(0,0,0,0)");
      ctx.fillStyle = haloGrad;
      ctx.beginPath();
      ctx.arc(0, 0, haloR, 0, Math.PI * 2);
      ctx.fill();

      // Slow dignified dual-arc precision scanner
      ctx.save();
      ctx.rotate(reducedMotion ? 0.35 : t * 0.22);
      ctx.strokeStyle = res.color;
      ctx.globalAlpha = pal.isLight ? 0.58 : 0.50;
      ctx.lineWidth = 1.2;
      for (let a = 0; a < 2; a += 1) {
        const start = a * Math.PI + 0.38;
        const end = start + Math.PI * 0.42;
        ctx.beginPath();
        ctx.arc(0, 0, 19.5, start, end);
        ctx.stroke();
      }
      ctx.restore();

      // Crisp architectural hairline outer ring + 4 cardinal ticks
      ctx.strokeStyle = pal.wingLine;
      ctx.globalAlpha = 0.65;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(0, 0, 15.5, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(-21, 0); ctx.lineTo(-15.5, 0);
      ctx.moveTo(15.5, 0); ctx.lineTo(21, 0);
      ctx.moveTo(0, -18.5); ctx.lineTo(0, -15.5);
      ctx.moveTo(0, 15.5); ctx.lineTo(0, 18.5);
      ctx.stroke();
      ctx.globalAlpha = 1;

      // Precision Core Lens
      ctx.fillStyle = pal.coreFill;
      ctx.strokeStyle = res.color;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(0, 0, 10.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      // Razor-sharp directional indicator inside lens
      ctx.fillStyle = res.color;
      ctx.beginPath();
      if (res.dir > 0) {
        ctx.moveTo(0, -5);
        ctx.lineTo(4.3, 2.8);
        ctx.lineTo(0, 0.9);
        ctx.lineTo(-4.3, 2.8);
      } else if (res.dir < 0) {
        ctx.moveTo(0, 5);
        ctx.lineTo(4.3, -2.8);
        ctx.lineTo(0, -0.9);
        ctx.lineTo(-4.3, -2.8);
      } else {
        ctx.moveTo(0, -3.5);
        ctx.lineTo(3.5, 0);
        ctx.lineTo(0, 3.5);
        ctx.lineTo(-3.5, 0);
      }
      ctx.closePath();
      ctx.fill();
      ctx.restore();

      // 8. Glassmorphic Live Telemetry Price Capsule
      // Crisp horizontal leader + node
      ctx.strokeStyle = pal.pillLeader;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(cx + 21, snapLine(yCraft));
      ctx.lineTo(tagX, snapLine(tagY + tagH * 0.5));
      ctx.stroke();

      // Pill body
      drawRoundedRect(snapLine(tagX), snapLine(tagY), tagW, tagH, 10);
      ctx.fillStyle = pal.pillBg;
      ctx.fill();
      ctx.strokeStyle = res.color;
      ctx.globalAlpha = pal.isLight ? 0.65 : 0.62;
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.globalAlpha = 1;

      // Precision left accent bar inside pill
      drawRoundedRect(tagX + 5, tagY + 7, 3, tagH - 14, 1.5);
      ctx.fillStyle = res.color;
      ctx.fill();

      // Live Price + Telemetry Subtext
      ctx.textAlign = "left";
      ctx.fillStyle = pal.text;
      ctx.font = '700 14px "SF Mono", "JetBrains Mono", "Consolas", "Microsoft YaHei UI", monospace';
      ctx.fillText(priceText, tagX + 14, tagY + 18);

      ctx.fillStyle = crispSubCol;
      ctx.font = '600 10.5px "PingFang SC", "Microsoft YaHei UI", "SF Mono", sans-serif';
      ctx.fillText(subText, tagX + 14, tagY + 32.5);
    }

    function canRunLoop() {
      return !reducedMotion && isVisible && isPageActive && isDocVisible;
    }

    let lastDrawAt = 0;
    function startLoop() {
      if (reducedMotion) {
        drawFrame(performance.now());
        return;
      }
      if (!canRunLoop() || rafId !== null) return;
      let frames = 0;
      rafId = requestAnimationFrame(function tick(now) {
        rafId = null;
        if (!canRunLoop()) return;
        if (W < 40 || H < 40) return;
        if (lastDrawAt && now - lastDrawAt < 31 && state.price !== state.targetPrice) {
          rafId = requestAnimationFrame(tick);
          return;
        }
        if (Math.abs(state.targetPrice - state.price) <= 1e-4 || ++frames >= 10) state.price = state.targetPrice;
        lastDrawAt = now;
        drawFrame(now);
        if (state.price !== state.targetPrice) rafId = requestAnimationFrame(tick);
      });
    }

    function stopLoop() {
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
    }

    const proDrawer = document.getElementById("hzWinProDrawer");
    const syncProBtnLabel = () => {
      const isOpen = Boolean(proDrawer && proDrawer.open);
      if (proBtn) {
        proBtn.textContent = isOpen ? "收起参数 ▴" : "专业参数 ▾";
        proBtn.setAttribute("aria-expanded", isOpen ? "true" : "false");
      }
      const metaEl = document.getElementById("hzWinProSummaryMeta");
      if (metaEl) {
        const prefix = metaEl.dataset.prefix || "";
        metaEl.textContent = `${prefix}${isOpen ? "收起 ▴" : "展开 ▾"}`;
      }
    };
    if (proBtn) {
      syncProBtnLabel();
      proBtn.addEventListener("click", () => {
        if (typeof callbacks.onOpenProDrawer === "function") {
          callbacks.onOpenProDrawer();
        } else if (proDrawer) {
          proDrawer.open = !proDrawer.open;
          if (proDrawer.open) { const _r = proDrawer.getBoundingClientRect(); if (_r.bottom > window.innerHeight - 12 || _r.top < 56) proDrawer.scrollIntoView({ behavior: "smooth", block: "nearest" }); }
        }
        syncProBtnLabel();
      });
    }
    if (proDrawer) {
      proDrawer.addEventListener("toggle", syncProBtnLabel);
    }

    let ro = null;
    if (typeof ResizeObserver !== "undefined") {
      ro = new ResizeObserver((entries) => {
        const entry = entries && entries[0] ? entries[0] : null;
        resize(entry);
      });
      try {
        ro.observe(canvas, { box: "device-pixel-content-box" });
      } catch (_) {
        ro.observe(canvas);
      }
    }
    let io = null;
    if (typeof IntersectionObserver !== "undefined") {
      io = new IntersectionObserver((entries) => {
        isVisible = entries.some((en) => en.isIntersecting);
        if (isVisible) startLoop();
        else stopLoop();
      }, { threshold: 0.02 });
      io.observe(container);
    }
    const onVisChange = () => {
      isDocVisible = !document.hidden;
      if (isDocVisible) startLoop();
      else stopLoop();
    };
    document.addEventListener("visibilitychange", onVisChange);

    const pageEl = document.getElementById("page-analysis");
    let pageMo = null;
    if (pageEl && typeof MutationObserver !== "undefined") {
      isPageActive = !pageEl.hidden;
      pageMo = new MutationObserver(() => {
        isPageActive = !pageEl.hidden;
        if (isPageActive) {
          resize();
          startLoop();
        } else {
          stopLoop();
        }
      });
      pageMo.observe(pageEl, { attributes: true, attributeFilter: ["hidden"] });
    }

    const refreshPalette = () => {
      palette = readThemePalette();
      syncUI();
      drawFrame(performance.now());
    };
    let rootMo = null;
    let bodyMo = null;
    if (typeof MutationObserver !== "undefined") {
      rootMo = new MutationObserver(refreshPalette);
      rootMo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "data-v91-scheme", "data-skin", "data-color-mode", "data-oled", "class", "style"] });
      if (document.body) {
        bodyMo = new MutationObserver(refreshPalette);
        bodyMo.observe(document.body, { attributes: true, attributeFilter: ["class"] });
      }
    }
    const mqScheme = window.matchMedia ? window.matchMedia("(prefers-color-scheme: light)") : null;
    const mqMotion = window.matchMedia ? window.matchMedia("(prefers-reduced-motion: reduce)") : null;
    const onSchemeChange = () => refreshPalette();
    const onMotionChange = (ev) => {
      reducedMotion = Boolean(ev && ev.matches);
      if (reducedMotion) { stopLoop(); drawFrame(performance.now()); }
      else startLoop();
    };
    window.addEventListener("haozi:skin-changed", onSchemeChange);
    if (mqScheme && mqScheme.addEventListener) mqScheme.addEventListener("change", onSchemeChange);
    if (mqMotion && mqMotion.addEventListener) mqMotion.addEventListener("change", onMotionChange);

    syncUI();
    resize();
    startLoop();

    return {
      container,
      update(nextModel, nextCallbacks) {
        if (nextCallbacks) callbacks = nextCallbacks;
        const sameStock = nextModel && model && nextModel.secid === model.secid;
        model = nextModel;
        domain = computeDomain(model);
        palette = readThemePalette();
        if (!sameStock) {
          state.price = model.price;
        }
        state.targetPrice = model.price;
        state.power = model.power;
        syncUI();
        resize();
        startLoop();
      },
      updateLivePrice(px, secid) {
        if (secid && model && model.secid && String(secid).trim() !== String(model.secid).trim()) return;
        const v = fin(px, 0);
        if (!(v > 0) || v === state.targetPrice) return;
        model.price = v;
        domain = computeDomain(model);
        state.targetPrice = v;
        lastDrawAt = 0;
        syncUI();
        startLoop();
      },
      pause() {
        isPageActive = false;
        stopLoop();
      },
      resume() {
        isPageActive = true;
        resize();
        startLoop();
      },
      destroy() {
        stopLoop();
        if (proDrawer) proDrawer.removeEventListener("toggle", syncProBtnLabel);
        document.removeEventListener("visibilitychange", onVisChange);
        if (ro) ro.disconnect();
        if (io) io.disconnect();
        if (pageMo) pageMo.disconnect();
        if (rootMo) rootMo.disconnect();
        if (bodyMo) bodyMo.disconnect();
        window.removeEventListener("haozi:skin-changed", onSchemeChange);
        if (mqScheme && mqScheme.removeEventListener) mqScheme.removeEventListener("change", onSchemeChange);
        if (mqMotion && mqMotion.removeEventListener) mqMotion.removeEventListener("change", onMotionChange);
      },
    };
  }

  function mount(container, dataOrModel, opts = {}) {
    if (!container) return null;
    const model = (dataOrModel && typeof dataOrModel.price === "number" && dataOrModel.regime !== undefined)
      ? dataOrModel
      : buildModel(dataOrModel, opts);
    if (_activeInstance && _activeInstance.container === container) {
      _activeInstance.update(model, opts);
      return _activeInstance;
    }
    if (_activeInstance) {
      try { _activeInstance.destroy(); } catch (_) {}
      _activeInstance = null;
    }
    _activeInstance = createInstance(container, model, opts);
    return _activeInstance;
  }

  const apiObj = Object.freeze({
    mount,
    buildModel,
    evaluate,
    niceStep,
    computeDomain,
    formatPrice,
    adaptiveDecimals,
    readThemePalette,
    updateLivePrice(px, secid) {
      if (_activeInstance) _activeInstance.updateLivePrice(px, secid);
    },
    pause() {
      if (_activeInstance) _activeInstance.pause();
    },
    resume() {
      if (_activeInstance) _activeInstance.resume();
    },
    destroy() {
      if (_activeInstance) {
        _activeInstance.destroy();
        _activeInstance = null;
      }
    },
  });

  if (typeof window !== "undefined") window.HaoziAltitudeGauge = apiObj;
  if (typeof globalThis !== "undefined") globalThis.HaoziAltitudeGauge = apiObj;
})();

/* ==========================================================================
   v25.3.1 Stage-2 Trades Renderer (window.__v2510RenderTrades)
   ========================================================================== */
(function initV2510RenderTrades() {
  if (typeof window === "undefined") return;
  const esc = (v) => String(v ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

  const resolveCurSym = (meta) => {
    const sid = String((meta && meta.secid) || "").trim();
    const cur = String((meta && meta.currency) || "").toUpperCase();
    if (cur === "USD" || /^(?:105|106|107)\./.test(sid)) return "$";
    if (cur === "HKD" || /^(?:116|118)\./.test(sid)) return "HK$";
    return "¥";
  };

  window.__v2510RenderTrades = function renderTrades(data) {
    const tbody = document.getElementById("tradesBody");
    if (!tbody) return;
    const emptyEl = document.getElementById("tradesEmpty");
    const footEl = document.getElementById("tradesFoot");
    const d = data || {};
    const trades = Array.isArray(d.trades) ? d.trades : [];
    const meta = d.meta || {};
    const m = d.metrics || {};
    const decRaw = Number(meta.decimals);
    const dec = Number.isFinite(decRaw) && decRaw >= 0 && decRaw <= 6 ? decRaw : 2;
    const curSym = resolveCurSym(meta);

    if (!trades.length) {
      tbody.innerHTML = '<tr><td colspan="10" class="table-empty">所选区间内暂无触发交易记录</td></tr>';
      if (emptyEl) emptyEl.hidden = true;
      if (footEl) footEl.textContent = "共 0 笔交易";
      return;
    }

    if (emptyEl) emptyEl.hidden = true;
    const activeFilterBtn = document.querySelector("#tradeFilterSeg .hz-ov-btn.active");
    const activeFilter = (activeFilterBtn && activeFilterBtn.dataset && activeFilterBtn.dataset.tfilter) || "all";

    let winCnt = 0;
    let lossCnt = 0;
    let holdCnt = 0;

    const rowsHtml = trades.map((t, idx) => {
      const tr = t || {};
      const seq = tr.seq ?? (idx + 1);
      const isForced = Boolean(tr.forced);
      const ret = Number(tr.net_return_pct);
      const pnl = Number(tr.pnl);
      const hasRet = Number.isFinite(ret);
      const hasPnl = Number.isFinite(pnl);
      let outcome = "flat";
      if (isForced) {
        outcome = "hold";
        holdCnt += 1;
      } else if ((hasRet && ret > 0) || (!hasRet && hasPnl && pnl > 0)) {
        outcome = "win";
        winCnt += 1;
      } else if ((hasRet && ret < 0) || (!hasRet && hasPnl && pnl < 0)) {
        outcome = "loss";
        lossCnt += 1;
      }
      const retCls = hasRet ? (ret > 0 ? "up" : (ret < 0 ? "down" : "flat")) : "flat";
      const pnlCls = hasPnl ? (pnl > 0 ? "up" : (pnl < 0 ? "down" : "flat")) : retCls;
      const entryDate = String(tr.entry_date || "—").slice(0, 10);
      const exitDate = isForced ? "持仓中" : String(tr.exit_date || "—").slice(0, 10);
      const entryPx = Number.isFinite(Number(tr.entry_price)) ? Number(tr.entry_price).toFixed(dec) : "—";
      const exitPx = Number.isFinite(Number(tr.exit_price)) ? Number(tr.exit_price).toFixed(dec) : "—";
      const holdDays = Number.isFinite(Number(tr.hold_days)) ? `${Math.round(Number(tr.hold_days))}天` : "—";
      const retTxt = hasRet ? `${ret > 0 ? "+" : ""}${ret.toFixed(2)}%` : "—";
      const pnlTxt = hasPnl
        ? `${pnl > 0 ? "+" : (pnl < 0 ? "-" : "")}${curSym}${Math.abs(pnl).toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
        : "—";
      const reason = isForced ? "持仓跟踪中(未卖出)" : String(tr.exit_reason || "—");
      const isHidden = (activeFilter === "win" && outcome !== "win") || (activeFilter === "loss" && outcome !== "loss");

      return `<tr data-outcome="${esc(outcome)}"${isHidden ? " hidden" : ""}>` +
        `<td>${esc(seq)}</td>` +
        `<td>${esc(entryDate)}</td>` +
        `<td>${esc(entryPx)}</td>` +
        `<td>${esc(exitDate)}</td>` +
        `<td>${esc(exitPx)}</td>` +
        `<td>${esc(holdDays)}</td>` +
        `<td class="${retCls}">${esc(retTxt)}</td>` +
        `<td class="${pnlCls}">${esc(pnlTxt)}</td>` +
        `<td class="trade-reason" title="${esc(reason)}">${esc(reason)}</td>` +
        `<td><button type="button" class="locate-btn" data-locate="${esc(seq)}">定位</button></td>` +
        `</tr>`;
    }).join("");

    tbody.innerHTML = rowsHtml;
    if (footEl) {
      const parts = [`共 ${trades.length} 笔交易`, `盈利 ${winCnt} 笔`, `亏损 ${lossCnt} 笔`];
      if (holdCnt > 0) parts.push(`持仓中 ${holdCnt} 笔`);
      footEl.textContent = parts.join(" · ");
    }
  };
})();


/* === v25.3.1: Windows Client Problem Log Ring Buffer & One-Click Export === */
(function () {
  "use strict";
  if (typeof window === "undefined" || window.HaoziClientLog) return;

  const MAX_ENTRIES = 150;
  const DEDUPE_MS = 5000;
  const ring = [];

  function safeSerialize(val) {
    if (val === undefined || val === null) return "";
    if (typeof val === "string") return val;
    if (typeof val === "object") {
      if (val.stack) return String(val.stack);
      if (val.message) return String(val.message);
      try {
        return JSON.stringify(val);
      } catch (_) {
        return String(val);
      }
    }
    return String(val);
  }

  function redact(val, maxLen) {
    let s = safeSerialize(val).replace(/\s+/g, " ").trim();
    s = s.replace(/(token|key|secret|password|authorization|webhook)=[^&\s"']+/gi, "$1=[REDACTED]");
    s = s.replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]{6,}/gi, "$1[REDACTED]");
    s = s.replace(/https?:\/\/[^\s"']*(?:qyapi\.weixin|oapi\.dingtalk|open\.feishu)[^\s"']*/gi, "[WEBHOOK_REDACTED]");
    return s.length > maxLen ? s.slice(0, maxLen) : s;
  }

  function refreshMetaLabel() {
    try {
      const metaEl = document.getElementById("v253DiagLogMeta");
      if (!metaEl) return;
      const s = summary();
      metaEl.textContent = `已记录 ${s.total_events} 条运行记录（异常 ${s.error_count} / 提示 ${s.warn_count}），导出时会自动隐藏金额与密码等隐私信息。`;
    } catch (_) {}
  }

  function record(scope, level, code, detail) {
    try {
      const now = Date.now();
      const sc = redact(scope || "ui", 36);
      const lv = redact(level || "WARN", 12).toUpperCase();
      const cd = redact(code || "EVENT", 48);
      const dt = redact(detail, 240);
      for (let i = ring.length - 1; i >= Math.max(0, ring.length - 12); i--) {
        const c = ring[i];
        if (!c || (now - c.last_ts) > DEDUPE_MS) break;
        if (c.scope === sc && c.code === cd && c.detail === dt) {
          c.count += 1;
          c.last_ts = now;
          refreshMetaLabel();
          return c;
        }
      }
      const entry = {
        ts: now,
        time: new Date(now).toISOString(),
        last_ts: now,
        scope: sc,
        level: lv,
        code: cd,
        detail: dt,
        count: 1,
      };
      ring.push(entry);
      if (ring.length > MAX_ENTRIES) ring.shift();
      refreshMetaLabel();
      return entry;
    } catch (_) {
      return null;
    }
  }

  function list(limit) {
    const n = Math.max(1, Math.min(MAX_ENTRIES, Number(limit) || MAX_ENTRIES));
    return ring.slice(-n).reverse().map((x) => Object.assign({}, x));
  }

  function summary() {
    let errors = 0, warns = 0;
    for (const x of ring) {
      if (x.level === "ERROR" || x.level === "FATAL") errors += x.count;
      else if (x.level === "WARN") warns += x.count;
    }
    return { total_events: ring.length, error_count: errors, warn_count: warns };
  }

  // Non-invasive global runtime hooks
  try {
    window.addEventListener("error", (ev) => {
      const msg = (ev && ev.message) || "ScriptError";
      const loc = ev && ev.filename ? `${String(ev.filename).split("/").pop()}:${ev.lineno || 0}:${ev.colno || 0}` : "";
      record("window", "ERROR", "JS_ERROR", loc ? `${msg} @ ${loc}` : msg);
    });
    window.addEventListener("unhandledrejection", (ev) => {
      const r = ev && ev.reason;
      record("promise", "ERROR", "UNHANDLED_REJECTION", (r && (r.stack || r.message)) || String(r || "rejected"));
    });
    const origErr = console.error;
    if (typeof origErr === "function") {
      console.error = function (...args) {
        try {
          record("console", "ERROR", "CONSOLE_ERROR", args.map(safeSerialize).join(" "));
        } catch (_) {}
        return origErr.apply(console, args);
      };
    }
    const origWarn = console.warn;
    if (typeof origWarn === "function") {
      console.warn = function (...args) {
        try {
          record("console", "WARN", "CONSOLE_WARN", args.map(safeSerialize).join(" "));
        } catch (_) {}
        return origWarn.apply(console, args);
      };
    }
    const origFetch = window.fetch;
    if (typeof origFetch === "function") {
      window.fetch = function (input, init) {
        const t0 = Date.now();
        const rawUrl = typeof input === "string" ? input : (input && input.url ? input.url : "");
        const isApi = rawUrl.includes("/api/");
        const pathOnly = rawUrl.split("?")[0];
        const method = String((init && init.method) || "GET").toUpperCase();
        return origFetch.apply(this, arguments).then(
          (resp) => {
            if (isApi && resp && resp.status >= 400) {
              record("api", resp.status >= 500 ? "ERROR" : "WARN", `HTTP_${resp.status}`, `${method} ${pathOnly} (${Date.now() - t0}ms)`);
            }
            return resp;
          },
          (err) => {
            if (isApi) {
              record("api", "ERROR", "FETCH_FAIL", `${method} ${pathOnly} (${Date.now() - t0}ms): ${(err && err.message) || err}`);
            }
            throw err;
          }
        );
      };
    }
  } catch (_) {}

  function formatStamp() {
    const d = new Date();
    const p = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
  }

  async function buildBundle() {
    let backend = null;
    try {
      const r = await fetch("/api/system/diagnostics?full=1", { cache: "no-store" });
      if (r && r.ok) backend = await r.json();
    } catch (e) {
      record("diag", "WARN", "DIAG_FETCH_FAIL", (e && e.message) || e);
    }
    return {
      schema: "haozi_diag_log_v1",
      platform: "Windows",
      app_version: (window.HAOZI_VERSION && window.HAOZI_VERSION.full) || (window.HaoziChroma && window.HaoziChroma.VERSION) || (backend && backend.runtime && backend.runtime.version) || "32.15.2",
      exported_at: new Date().toISOString(),
      privacy_note: "已自动隐藏持仓金额、密码与推送密钥，可放心发送排查",
      client_env: {
        user_agent: navigator.userAgent,
        viewport: `${window.innerWidth}x${window.innerHeight}`,
        dpr: window.devicePixelRatio || 1,
        online: navigator.onLine,
        hash: String(window.location && window.location.hash || ""),
        scheme: (window.localStorage && window.localStorage.getItem("hz_v91_scheme")) || "",
        theme: (window.localStorage && window.localStorage.getItem("hz_theme")) || "",
      },
      client_summary: summary(),
      client_logs: list(MAX_ENTRIES),
      backend_diagnostics: backend,
    };
  }

  function buildTextSummary(bundle) {
    const cs = bundle.client_summary || {};
    const bd = bundle.backend_diagnostics || {};
    const rt = bd.runtime || {};
    const lines = [
      `【浩子搞钱助手 问题诊断摘要】`,
      `版本: v${bundle.app_version} (${bundle.platform}) | 导出时间: ${bundle.exported_at}`,
      `运行环境: Windows (${rt.platform || "-"}) | 屏幕尺寸 ${bundle.client_env.viewport}`,
      `运行记录: ${cs.total_events || 0} 条 (异常 ${cs.error_count || 0} / 提示 ${cs.warn_count || 0})`,
      `后端软错误: ${bd.soft_errors_count || 0} 条`,
    ];
    const recentClient = (bundle.client_logs || []).slice(0, 8);
    if (recentClient.length) {
      lines.push("最近异常记录:");
      for (const e of recentClient) {
        lines.push(`- [${e.level}][${e.scope}/${e.code}] x${e.count} ${e.detail}`);
      }
    }
    const recentSoft = (bd.soft_errors || []).slice(-8);
    if (recentSoft.length) {
      lines.push("最近后端软错误:");
      for (const e of recentSoft) {
        lines.push(`- [${e.scope}/${e.type}] ${e.msg}`);
      }
    }
    return lines.join("\n");
  }

  async function exportDiagFile() {
    const bundle = await buildBundle();
    const jsonText = JSON.stringify(bundle, null, 2);
    const fname = `haozi_win_diag_v${bundle.app_version}_${formatStamp()}.json`;
    const blob = new Blob([jsonText], { type: "application/json;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = fname;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1500);
    return { filename: fname, bundle };
  }

  async function copyDiagSummary() {
    const bundle = await buildBundle();
    const txt = buildTextSummary(bundle);
    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      await navigator.clipboard.writeText(txt);
    } else {
      const ta = document.createElement("textarea");
      ta.value = txt;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      document.body.removeChild(ta);
    }
    return txt;
  }

  function bindUi() {
    const expBtn = document.getElementById("v253ExportDiagLogBtn");
    const copyBtn = document.getElementById("v253CopyDiagLogBtn");
    const clearBtn = document.getElementById("v253ClearDiagLogBtn");
    refreshMetaLabel();
    if (clearBtn && !clearBtn.__v253Bound) {
      clearBtn.__v253Bound = true;
      clearBtn.addEventListener("click", () => {
        ring.length = 0;
        refreshMetaLabel();
        if (typeof window.toast === "function") window.toast("问题日志", "已清空问题日志", "success");
      });
    }
    if (expBtn && !expBtn.__v253Bound) {
      expBtn.__v253Bound = true;
      expBtn.addEventListener("click", async () => {
        expBtn.disabled = true;
        try {
          const { filename, bundle } = await exportDiagFile();
          const cnt = (bundle.client_logs ? bundle.client_logs.length : 0) + ((bundle.backend_diagnostics && bundle.backend_diagnostics.soft_errors) ? bundle.backend_diagnostics.soft_errors.length : 0);
          if (typeof window.toast === "function") window.toast("问题日志", `已导出 ${filename}（共 ${cnt} 条日志）`, "success");
        } catch (err) {
          if (typeof window.toast === "function") window.toast("问题日志", "导出问题日志失败：" + ((err && err.message) || err), "error");
        } finally {
          expBtn.disabled = false;
        }
      });
    }
    if (copyBtn && !copyBtn.__v253Bound) {
      copyBtn.__v253Bound = true;
      copyBtn.addEventListener("click", async () => {
        copyBtn.disabled = true;
        try {
          await copyDiagSummary();
          if (typeof window.toast === "function") window.toast("问题日志", "已复制问题摘要，可直接粘贴反馈", "success");
        } catch (err) {
          if (typeof window.toast === "function") window.toast("问题日志", "复制失败：" + ((err && err.message) || err), "error");
        } finally {
          copyBtn.disabled = false;
        }
      });
    }
  }

  window.HaoziClientLog = Object.freeze({ record, list, summary, buildBundle, exportDiagFile, copyDiagSummary, clear: () => { ring.length = 0; refreshMetaLabel(); } });
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", bindUi);
  } else {
    bindUi();
  }
})();

// A single reflection per deliberate selection, independent of quote updates.
(() => {
  const reduce = matchMedia("(prefers-reduced-motion: reduce)");
  const attrs = ["data-v25-board-filter","data-v15-tsub","data-v15-hsub","data-hub-page","data-cm","data-tab","data-v23-scr-filter","data-range","data-wl-filter"];
  const selector = attrs.map(a=>"button["+a+"]").join(",");
  let last=null,frame=0;
  function stop(){
    cancelAnimationFrame(frame);
    last?.classList.remove("hz-q4-echo");
    last=null;
  }
  document.addEventListener("click", ev=>{
    if(document.hidden || reduce.matches || !ev.isTrusted)return;
    const btn=ev.target.closest?.(selector);
    if(!btn || btn.disabled || btn.matches(".is-active,.active,[aria-selected=true]"))return;
    const attr=attrs.find(a=>btn.hasAttribute(a));
    const value=btn.getAttribute(attr);
    stop();
    frame=requestAnimationFrame(()=>{
      if(document.hidden || reduce.matches)return;
      const el=btn.isConnected?btn:[...document.querySelectorAll("button["+attr+"]")].find(n=>n.getAttribute(attr)===value && n.offsetWidth);
      if(!el || !el.offsetWidth)return;
      last=el;
      el.classList.add("hz-q4-echo");
    });
  },true);
  document.addEventListener("animationend",ev=>{
    if(ev.animationName==="hzQ4Glint" && ev.target===last)stop();
  });
  document.addEventListener("visibilitychange",stop);
  reduce.addEventListener("change",stop);
})();


;(function(){ if (typeof window !== "undefined") { window.addEventListener("DOMContentLoaded", function(){ var m = document.getElementById("page-monitor"); if (m && window.HaoziLeaders) window.HaoziLeaders.bindHoldingPeersDelegates(m); }); window.addEventListener("haozi:leaders-updated", function(){ try { var m = document.getElementById("page-monitor"); if (m && !m.hidden && typeof renderHoldings === "function") renderHoldings(false); } catch (_) {} }); } })();
