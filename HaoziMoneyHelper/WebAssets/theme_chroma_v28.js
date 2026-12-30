/* ============================================================================
 * @MODULE: theme_chroma_v28.js — Haozi Money Helper Phase-1 OKLCH Global Color SSOT
 * @RESPONSIBILITY:
 *   1. Uses offline chroma.js v3.1.2 in OKLCH perceptual space to derive
 *      distinct, vibrant yet restrained Tonal Elevation surfaces, high-translucency
 *      glass tokens, specular highlights, and harmonized trading/indicator palettes
 *      across all 10 canonical skins (6 flagship + 4 extended) × (Dark / OLED / Light) × (CN / INTL).
 *   2. Enforces APCA perceptual contrast gates (chroma.contrastAPCA) 60/60 PASS:
 *        - --hz-fg on --hz-surface:            |Lc| >= 80
 *        - --hz-fg-secondary on --hz-surface:  |Lc| >= 60
 *        - --hz-fg-muted on --hz-surface:      |Lc| >= 45
 *        - --hz-primary-fg on --hz-primary:    |Lc| >= 60
 *        - --hz-trade-up/down on --hz-surface: |Lc| >= 50
 *        - --hz-warn on --hz-surface:          |Lc| >= 48
 *   3. Enforces the 3-Layer Semantic Color Budget:
 *        - Layer 1 (85%): Skin atmospheric canvas/surface/glass/neutral chips
 *        - Layer 2 (10%): Single primary brand accent + soft tint
 *        - Layer 3 (<=5%): Isolated trading up/down + defense amber
 *   4. Bridges all 65+ legacy Windows & iOS CSS variables (--hzp-*, --hzv26-*,
 *      --v18-glow-rgb, --bg, --panel, --accent, --warn, --up, --down) so every
 *      module obeys 100% of the active skin with zero per-module color drift.
 * @CONSTRAINTS:
 *   - Zero DOM-observer loops (Track 9 Build Gate compliant)
 *   - Byte-identical across Windows (_internal/static/) and iOS (WebAssets/)
 * ============================================================================ */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory(typeof globalThis !== "undefined" && globalThis.chroma ? globalThis.chroma : null);
  } else {
    root.HaoziChroma = factory(root.chroma || null);
  }
})(typeof window !== "undefined" ? window : globalThis, function (injectedChroma) {
  "use strict";

  // 8 Artistic Flagship Skins + 2 Legacy-Compatible Skins
  var SKIN_SEEDS = {
    cyber_monolith  : { bg: "#070614", darkH: 286, darkC: 0.044, lightH: 292, lightC: 0.018, primary: "#ff2e93", lightPrimary: "#c81e6e", glassDark: 0.64, glassLight: 0.70, mono: false },
    neon_biosphere  : { bg: "#040a16", darkH: 222, darkC: 0.036, lightH: 215, lightC: 0.018, primary: "#00e5ff", lightPrimary: "#0369a1", glassDark: 0.66, glassLight: 0.72, mono: false },
    midnight_indigo : { bg: "#0b0718", darkH: 296, darkC: 0.046, lightH: 296, lightC: 0.020, primary: "#c06bff", lightPrimary: "#7c3aed", glassDark: 0.64, glassLight: 0.70, mono: false },
    graphite_amber  : { bg: "#0b0608", darkH: 352, darkC: 0.024, lightH: 350, lightC: 0.012, primary: "#ff3b5c", lightPrimary: "#be123c", glassDark: 0.70, glassLight: 0.74, mono: false },
    aurora_neural   : { bg: "#0c1026", darkH: 274, darkC: 0.038, lightH: 272, lightC: 0.018, primary: "#8b7cf6", lightPrimary: "#6d28d9", glassDark: 0.62, glassLight: 0.68, mono: false },
    nordic_frost    : { bg: "#07131e", darkH: 234, darkC: 0.032, lightH: 226, lightC: 0.018, primary: "#38bdf8", lightPrimary: "#0284c7", glassDark: 0.68, glassLight: 0.70, mono: false },
    carbon_telemetry: { bg: "#0d080a", darkH:  24, darkC: 0.024, lightH:  32, lightC: 0.018, primary: "#ff5a36", lightPrimary: "#c83217", glassDark: 0.72, glassLight: 0.72, mono: false },
    nothing_mono    : { bg: "#080808", darkH:   0, darkC: 0.000, lightH:   0, lightC: 0.000, primary: "#f1f5f9", lightPrimary: "#0f172a", glassDark: 0.76, glassLight: 0.78, mono: true },
    obsidian_glass  : { bg: "#0d080a", darkH:  24, darkC: 0.024, lightH:  32, lightC: 0.018, primary: "#ff5a36", lightPrimary: "#c83217", glassDark: 0.72, glassLight: 0.72, mono: false },
    titanium_synth  : { bg: "#0d1017", darkH: 248, darkC: 0.022, lightH: 230, lightC: 0.012, primary: "#4f8df7", lightPrimary: "#2563eb", glassDark: 0.74, glassLight: 0.74, mono: false }
  };

  var SKIN_IDS = Object.keys(SKIN_SEEDS);
  var _cyqScaleCache = {};
  var _lastAppliedKey = "";

  function getChroma(overrideChroma) {
    if (overrideChroma && typeof overrideChroma.oklch === "function") return overrideChroma;
    if (injectedChroma && typeof injectedChroma.oklch === "function") return injectedChroma;
    if (typeof window !== "undefined" && window.chroma && typeof window.chroma.oklch === "function") return window.chroma;
    if (typeof globalThis !== "undefined" && globalThis.chroma && typeof globalThis.chroma.oklch === "function") return globalThis.chroma;
    return null;
  }

  function clamp(v, lo, hi) {
    return v < lo ? lo : (v > hi ? hi : v);
  }

  function toRgba(colorObj, alpha) {
    var rgb = colorObj.rgb();
    var a = clamp(Number(alpha), 0, 1);
    return "rgba(" + Math.round(rgb[0]) + "," + Math.round(rgb[1]) + "," + Math.round(rgb[2]) + "," + Number(a.toFixed(3)) + ")";
  }

  function toRgbTriplet(colorObj) {
    var rgb = colorObj.rgb();
    return Math.round(rgb[0]) + "," + Math.round(rgb[1]) + "," + Math.round(rgb[2]);
  }

  function apcaAbs(ch, fg, bg) {
    try {
      return Math.abs(ch.contrastAPCA(fg, bg));
    } catch (_) {
      return 0;
    }
  }

  function ensureApca(ch, colorHex, bgHex, minLc, isDarkBg) {
    var cur = ch(colorHex);
    if (apcaAbs(ch, cur.hex(), bgHex) >= minLc) return cur.hex();
    var lch = cur.oklch();
    var L = Number.isFinite(lch[0]) ? lch[0] : (isDarkBg ? 0.74 : 0.42);
    var C = Number.isFinite(lch[1]) ? lch[1] : 0;
    var H = Number.isFinite(lch[2]) ? lch[2] : 0;
    var step = isDarkBg ? 0.022 : -0.022;
    for (var i = 0; i < 40; i++) {
      L = clamp(L + step, 0.04, 0.98);
      var adjC = (L > 0.90 || L < 0.16) ? Math.min(C, 0.04) : C;
      var cand = ch.oklch(L, adjC, H).hex();
      if (apcaAbs(ch, cand, bgHex) >= minLc) return cand;
    }
    return isDarkBg ? "#f8fafc" : "#0f172a";
  }

  function calibratePrimaryPair(ch, primaryHex, isLightMode, isMono, minLc) {
    if (isMono) {
      return isLightMode
        ? { primary: "#0f172a", hover: "#1e293b", fg: "#ffffff", ring: "#334155" }
        : { primary: "#e5e7eb", hover: "#ffffff", fg: "#090b10", ring: "#f3f4f6" };
    }
    var p = ch(primaryHex);
    var lch = p.oklch();
    var L = Number.isFinite(lch[0]) ? lch[0] : (isLightMode ? 0.50 : 0.72);
    var C = Number.isFinite(lch[1]) ? lch[1] : 0.15;
    var H = Number.isFinite(lch[2]) ? lch[2] : 250;

    var fgLight = "#ffffff";
    var fgDark = "#090b10";
    var lcWhite = apcaAbs(ch, fgLight, p.hex());
    var lcDark = apcaAbs(ch, fgDark, p.hex());
    var chosenFg = lcWhite >= lcDark ? fgLight : fgDark;
    var chosenHex = p.hex();

    if (Math.max(lcWhite, lcDark) < minLc) {
      var dir = (chosenFg === fgLight) ? -0.022 : 0.022;
      for (var i = 0; i < 24; i++) {
        L = clamp(L + dir, 0.22, 0.88);
        chosenHex = ch.oklch(L, C, H).hex();
        if (apcaAbs(ch, chosenFg, chosenHex) >= minLc) break;
      }
    }

    var hoverL = isLightMode ? clamp(L - 0.06, 0.18, 0.84) : clamp(L + 0.06, 0.26, 0.90);
    var hoverHex = ch.oklch(hoverL, C, H).hex();
    var ringL = isLightMode ? clamp(L, 0.42, 0.62) : clamp(L + 0.08, 0.55, 0.80);
    var ringHex = ch.oklch(ringL, Math.min(C, 0.20), H).hex();
    return { primary: chosenHex, hover: hoverHex, fg: chosenFg, ring: ringHex };
  }

  function derivePalette(scheme, theme, isOled, colorMode, overrideChroma) {
    var ch = getChroma(overrideChroma);
    var sid = SKIN_SEEDS[scheme] ? scheme : "obsidian_glass";
    var seed = SKIN_SEEDS[sid];
    var isLight = theme === "light";
    var oledActive = Boolean(isOled) && !isLight;
    var isIntl = colorMode === "intl";

    if (!ch) return null;

    var bgH = seed.mono ? 0 : (isLight ? seed.lightH : seed.darkH);
    var bgC = seed.mono ? 0 : (isLight ? seed.lightC : seed.darkC);

    var bg, surface, surfaceElevated, surfaceHover, border, borderStrong;
    var fg, fgSecondary, fgMuted;
    var specular, shadowCard, shadowFloat, glassBg, glassBorder, glassSurfaceGrad;
    var chipBg, chipBorder, chipFg;

    if (isLight) {
      bg              = seed.mono ? "#f4f5f7" : ch.oklch(0.958, bgC * 1.05, bgH).hex();
      surface         = seed.mono ? "#ffffff" : ch.oklch(0.992, bgC * 0.30, bgH).hex();
      surfaceElevated = seed.mono ? "#eef0f4" : ch.oklch(0.936, bgC * 1.15, bgH).hex();
      surfaceHover    = seed.mono ? "#e5e8ee" : ch.oklch(0.908, bgC * 1.25, bgH).hex();
      border          = seed.mono ? "#dfe3ea" : ch.oklch(0.878, bgC * 1.20, bgH).hex();
      borderStrong    = seed.mono ? "#c4cbd6" : ch.oklch(0.785, bgC * 1.30, bgH).hex();

      var fgRaw  = seed.mono ? "#111318" : ch.oklch(0.18, Math.min(bgC, 0.012), bgH).hex();
      var secRaw = seed.mono ? "#3f4450" : ch.oklch(0.38, Math.min(bgC, 0.014), bgH).hex();
      var mutRaw = seed.mono ? "#5e6573" : ch.oklch(0.50, Math.min(bgC, 0.012), bgH).hex();
      fg          = ensureApca(ch, fgRaw,  surface, 82, false);
      fgSecondary = ensureApca(ch, secRaw, surface, 62, false);
      fgMuted     = ensureApca(ch, mutRaw, surface, 48, false);

      specular         = "rgba(255,255,255,0.95)";
      shadowCard       = "0 6px 24px -10px rgba(15,23,42,0.08), 0 1px 2px rgba(15,23,42,0.04), inset 0 1px 0 rgba(255,255,255,0.94)";
      shadowFloat      = "0 18px 42px -10px rgba(15,23,42,0.16), 0 0 0 1px rgba(15,23,42,0.06), inset 0 1px 0 rgba(255,255,255,0.95)";
      glassBg          = toRgba(ch(surface), 0.64);
      glassBorder      = "rgba(15,23,42,0.09)";
      glassSurfaceGrad = "none";

      chipBg     = toRgba(ch(surfaceElevated), 0.85);
      chipBorder = border;
      chipFg     = fgSecondary;
    } else if (oledActive) {
      var oledC = Math.min(bgC * 0.42, 0.014);
      bg              = "#000000";
      surface         = ch.oklch(0.115, oledC * 0.80, bgH).hex();
      surfaceElevated = ch.oklch(0.152, oledC * 0.92, bgH).hex();
      surfaceHover    = ch.oklch(0.192, oledC * 1.05, bgH).hex();
      border          = ch.oklch(0.215, oledC * 1.00, bgH).hex();
      borderStrong    = ch.oklch(0.290, oledC * 1.10, bgH).hex();

      fg          = ensureApca(ch, "#f4f5f8", surface, 82, true);
      fgSecondary = ensureApca(ch, "#aeb4c2", surface, 62, true);
      fgMuted     = ensureApca(ch, "#7d8494", surface, 48, true);

      specular         = "rgba(255,255,255,0.135)";
      shadowCard       = "inset 0 1px 0 rgba(255,255,255,0.13), inset 0 -1px 0 rgba(0,0,0,0.35), 0 10px 30px -12px rgba(0,0,0,0.72)";
      shadowFloat      = "0 20px 48px rgba(0,0,0,0.82), inset 0 1px 0 rgba(255,255,255,0.16)";
      glassBg          = toRgba(ch(surface), 0.38);
      glassBorder      = "rgba(255,255,255,0.105)";
      glassSurfaceGrad = "none";

      chipBg     = "rgba(255,255,255,0.05)";
      chipBorder = "rgba(255,255,255,0.10)";
      chipFg     = fgSecondary;
    } else {
      // v31.28.0: Deep obsidian-calibrated dark canvas across all 10 skins (restrained chroma, zero large-area glare)
      var baseL = 0.092;
      var calmC = Math.min(bgC * 0.45, 0.016);
      bg              = ch.oklch(baseL, calmC * 0.85, bgH).hex();
      surface         = ch.oklch(baseL + 0.036, calmC * 0.95, bgH).hex();
      surfaceElevated = ch.oklch(baseL + 0.064, calmC * 1.05, bgH).hex();
      surfaceHover    = ch.oklch(baseL + 0.092, calmC * 1.12, bgH).hex();
      border          = ch.oklch(baseL + 0.108, calmC * 1.05, bgH).hex();
      borderStrong    = ch.oklch(baseL + 0.172, calmC * 1.15, bgH).hex();

      var dfgRaw  = seed.mono ? "#f4f5f7" : ch.oklch(0.96, Math.min(bgC * 0.35, 0.010), bgH).hex();
      var dsecRaw = seed.mono ? "#adb3bf" : ch.oklch(0.76, Math.min(bgC * 0.55, 0.018), bgH).hex();
      var dmutRaw = seed.mono ? "#808694" : ch.oklch(0.62, Math.min(bgC * 0.50, 0.016), bgH).hex();
      fg          = ensureApca(ch, dfgRaw,  surface, 82, true);
      fgSecondary = ensureApca(ch, dsecRaw, surface, 62, true);
      fgMuted     = ensureApca(ch, dmutRaw, surface, 48, true);

      specular         = "rgba(255,255,255,0.145)";
      shadowCard       = "inset 0 1px 0 rgba(255,255,255,0.14), inset 0 -1px 0 rgba(0,0,0,0.28), 0 10px 32px -12px rgba(0,0,0,0.54)";
      shadowFloat      = "0 22px 48px -10px rgba(0,0,0,0.68), inset 0 1px 0 rgba(255,255,255,0.17)";
      glassBg          = toRgba(ch(surface), 0.44);
      glassBorder      = "rgba(255,255,255,0.10)";
      glassSurfaceGrad = "none";

      chipBg     = toRgba(ch(surfaceElevated), 0.78);
      chipBorder = border;
      chipFg     = fgSecondary;
    }

    var rawPrimary = isLight ? (seed.lightPrimary || seed.primary) : seed.primary;
    var pri = calibratePrimaryPair(ch, rawPrimary, isLight, seed.mono, 60);
    var priTriplet = toRgbTriplet(ch(pri.primary));
    var btnPriGrad = "linear-gradient(180deg, " + pri.hover + " 0%, " + pri.primary + " 100%)";

    // Layer 3: Isolated Trading Semantics (APCA >= 50)
    var rawRed   = isLight ? "#dc2626" : "#f45b69";
    var rawGreen = isLight ? "#059669" : "#1ec98b";
    var calRed   = ensureApca(ch, rawRed,   surface, 52, !isLight);
    var calGreen = ensureApca(ch, rawGreen, surface, 52, !isLight);
    var tradeUp   = isIntl ? calGreen : calRed;
    var tradeDown = isIntl ? calRed   : calGreen;
    var tradeFlat = ensureApca(ch, isLight ? "#64748b" : "#94a3b8", surface, 45, !isLight);

    var warnColor   = ensureApca(ch, isLight ? "#b45309" : "#f59e0b", surface, 48, !isLight);
    var okColor     = ensureApca(ch, isLight ? "#059669" : "#22c58b", surface, 48, !isLight);
    var dangerColor = ensureApca(ch, isLight ? "#dc2626" : "#f45b69", surface, 50, !isLight);

    var primarySoft   = toRgba(ch(pri.primary), isLight ? 0.11 : 0.17);
    var tradeUpSoft   = toRgba(ch(tradeUp), isLight ? 0.10 : 0.16);
    var tradeDownSoft = toRgba(ch(tradeDown), isLight ? 0.10 : 0.16);
    var warnSoft      = toRgba(ch(warnColor), isLight ? 0.11 : 0.16);
    var warnBorder    = toRgba(ch(warnColor), isLight ? 0.34 : 0.42);
    var okSoft        = toRgba(ch(okColor), isLight ? 0.10 : 0.15);
    var okBorder      = toRgba(ch(okColor), isLight ? 0.32 : 0.40);
    var dangerSoft    = toRgba(ch(dangerColor), isLight ? 0.10 : 0.16);
    var dangerBorder  = toRgba(ch(dangerColor), isLight ? 0.32 : 0.42);

    var upTriplet   = toRgbTriplet(ch(tradeUp));
    var downTriplet = toRgbTriplet(ch(tradeDown));
    var warnTriplet = toRgbTriplet(ch(warnColor));

    // Harmonious secondary accent (+28deg OKLCH) & specular highlight
    var priLch = ch(pri.primary).oklch();
    var secAccentRaw = seed.mono
      ? (isLight ? "#52525b" : "#a1a1aa")
      : ch.oklch(
          clamp(Number.isFinite(priLch[0]) ? priLch[0] : (isLight ? 0.48 : 0.74), isLight ? 0.38 : 0.64, isLight ? 0.56 : 0.82),
          clamp((Number.isFinite(priLch[1]) ? priLch[1] : 0.10) * 0.82, 0.04, 0.14),
          ((Number.isFinite(priLch[2]) ? priLch[2] : 220) + 28) % 360
        ).hex();
    var secAccent   = ensureApca(ch, secAccentRaw, surface, 48, !isLight);
    var specularTop = seed.mono
      ? (isLight ? "rgba(255,255,255,0.94)" : "rgba(255,255,255,0.12)")
      : toRgba(ch(pri.primary), isLight ? 0.22 : 0.24);
    var ambientGlow = seed.mono
      ? (isLight ? "rgba(15,23,42,0.03)" : "rgba(255,255,255,0.045)")
      : toRgba(ch(pri.primary), isLight ? 0.065 : 0.11);

    var gaugeBg   = isLight ? surfaceElevated : ch.oklch(clamp((oledActive ? 0.10 : (baseL + 0.025)), 0.06, 0.96), bgC * 1.1, bgH).hex();
    var gaugePwr1 = toRgba(ch(fgMuted), isLight ? 0.58 : 0.52);
    var gaugePwr2 = toRgba(ch(pri.primary), isLight ? 0.45 : 0.48);
    var gaugePwr3 = toRgba(ch(pri.primary), isLight ? 0.68 : 0.72);
    var gaugePwr4 = pri.primary;
    var gaugePwr5 = tradeUp;

    // Harmonized K-Line MA & marker palette
    var ma5  = isLight ? "#c27803" : "#eab308";
    var ma10 = isLight ? "#6d28d9" : "#a78bfa";
    var ma20 = isLight ? "#0284c7" : "#38bdf8";
    var ma60 = isLight ? "#475569" : "#94a3b8";

    var cyqProfitLow  = isIntl ? (isLight ? "#6ee7b7" : "#0f4c3a") : (isLight ? "#fda4af" : "#6e1d2b");
    var cyqProfitHigh = isIntl ? (isLight ? "#059669" : "#1ec98b") : (isLight ? "#dc2626" : "#f45b69");
    var cyqTrapLow    = isLight ? "#93c5fd" : "#1b344d";
    var cyqTrapHigh   = isLight ? "#2563a6" : "#5ba4e6";
    var cyqPeak       = warnColor;

    var tokens = {
      "--hz-bg": bg,
      "--hz-surface": surface,
      "--hz-surface-elevated": surfaceElevated,
      "--hz-surface-hover": surfaceHover,
      "--hz-fg": fg,
      "--hz-fg-secondary": fgSecondary,
      "--hz-fg-muted": fgMuted,
      "--hz-border": border,
      "--hz-border-strong": borderStrong,
      "--hz-ring": pri.ring,
      "--hz-primary": pri.primary,
      "--hz-primary-hover": pri.hover,
      "--hz-primary-fg": pri.fg,
      "--hz-primary-soft": primarySoft,
      "--hz-primary-rgb": priTriplet,
      "--hz-trade-up": tradeUp,
      "--hz-trade-down": tradeDown,
      "--hz-trade-flat": tradeFlat,
      "--hz-trade-up-soft": tradeUpSoft,
      "--hz-trade-down-soft": tradeDownSoft,
      "--hz-up-rgb": upTriplet,
      "--hz-down-rgb": downTriplet,
      "--hz-warn": warnColor,
      "--hz-warn-soft": warnSoft,
      "--hz-warn-border": warnBorder,
      "--hz-warn-rgb": warnTriplet,
      "--hz-ok": okColor,
      "--hz-ok-soft": okSoft,
      "--hz-ok-border": okBorder,
      "--hz-danger": dangerColor,
      "--hz-danger-soft": dangerSoft,
      "--hz-danger-border": dangerBorder,
      "--hz-chip-bg": chipBg,
      "--hz-chip-border": chipBorder,
      "--hz-chip-fg": chipFg,
      "--hz-ma5": ma5,
      "--hz-ma10": ma10,
      "--hz-ma20": ma20,
      "--hz-ma60": ma60,
      "--hz-brk": pri.primary,
      "--hz-stop": warnColor,
      "--hz-cyq-profit-low": cyqProfitLow,
      "--hz-cyq-profit-high": cyqProfitHigh,
      "--hz-cyq-trap-low": cyqTrapLow,
      "--hz-cyq-trap-high": cyqTrapHigh,
      "--hz-cyq-peak": cyqPeak,
      "--hz-specular": specular,
      "--hz-specular-top": specularTop,
      "--hz-ambient-glow": ambientGlow,
      "--hz-secondary-accent": secAccent,
      "--hz-gauge-bg": gaugeBg,
      "--hz-gauge-accent": pri.primary,
      "--hz-gauge-accent-2": secAccent,
      "--hz-gauge-warn": warnColor,
      "--hz-gauge-pwr-1": gaugePwr1,
      "--hz-gauge-pwr-2": gaugePwr2,
      "--hz-gauge-pwr-3": gaugePwr3,
      "--hz-gauge-pwr-4": gaugePwr4,
      "--hz-gauge-pwr-5": gaugePwr5,
      "--hz-shadow-card": shadowCard,
      "--hz-shadow-float": shadowFloat,
      "--hz-glass-bg": glassBg,
      "--hz-glass-border": glassBorder,
      "--hz-glass-specular": specularTop,
      "--hz-glass-blur": isLight ? "blur(12px) saturate(155%)" : "blur(11px) saturate(168%) brightness(1.04)",
      "--card-blur": isLight ? "blur(12px) saturate(155%)" : "blur(11px) saturate(168%)",
      "--hz-primary-rgb": priTriplet,
      "--v91-ambient": "none",
      "--hz-skin-tex": "none",
      "--hz-skin-card-tex": "none"
    };

    var legacyBridge = {
      "--bg": bg,
      "--bg-0": bg,
      "--bg-canvas": bg,
      "--bg-page": bg,
      "--bg-2": surfaceElevated,
      "--bg-surface": surface,
      "--bg-elevated": surfaceElevated,
      "--sidebar": surface,
      "--surface": surface,
      "--surface-2": surfaceElevated,
      "--card": surface,
      "--card-2": surfaceElevated,
      "--glass-elevated-bg": glassBg,
      "--accent-soft": primarySoft,
      "--blue": pri.primary,
      "--lb": bg,
      "--panel": surface,
      "--lp": surface,
      "--panel-2": surfaceElevated,
      "--glass-surface-bg": surface,
      "--glass-well-bg": surfaceElevated,
      "--glass-surface": glassSurfaceGrad,
      "--line": border,
      "--line-strong": borderStrong,
      "--border": border,
      "--border-subtle": border,
      "--glass-well-border": "transparent",
      "--rim-side": "transparent",
      "--rim-top": specular,
      "--shadow-card": shadowCard,
      "--text": fg,
      "--text-primary": fg,
      "--fg": fg,
      "--text-2": fgSecondary,
      "--text-secondary": fgSecondary,
      "--secondary": fgSecondary,
      "--muted": fgMuted,
      "--text-muted": fgMuted,
      "--faint": fgMuted,
      "--accent": pri.primary,
      "--hz-accent": pri.primary,
      "--lx": pri.primary,
      "--ly": secAccent,
      "--warn": warnColor,
      "--danger": dangerColor,
      "--ok": okColor,
      "--teal": pri.primary,
      "--teal-soft": primarySoft,
      "--q4-rgb": priTriplet,
      "--v18-glow-rgb": priTriplet,
      "--ink-on": pri.fg,
      "--btn-pri": btnPriGrad,
      "--btn-pri-fg": pri.fg,
      "--up": tradeUp,
      "--down": tradeDown,
      // Bridge haozi_purify_enhance.css & haozi_v26_ui.css namespaces 100% into active skin
      "--hzp-bg": bg,
      "--hzp-card": surface,
      "--hzp-card2": surfaceElevated,
      "--hzp-soft": chipBg,
      "--hzp-line": border,
      "--hzp-text": fg,
      "--hzp-sub": fgSecondary,
      "--hzp-muted": fgMuted,
      "--hzp-accent": pri.primary,
      "--hzp-accent-rgb": priTriplet,
      "--hzp-up": tradeUp,
      "--hzp-up-soft": tradeUpSoft,
      "--hzp-down": tradeDown,
      "--hzp-down-soft": tradeDownSoft,
      "--hzp-amber": warnColor,
      "--hzp-amber-soft": warnSoft,
      "--hzv26-accent": pri.primary,
      "--radius": "10px",
      "--lr": "10px",
      "--radius-card": "16px",
      "--radius-well": "8px",
      "--radius-row": "0px"
    };

    return {
      meta: {
        scheme: sid,
        theme: isLight ? "light" : "dark",
        oled: oledActive,
        colorMode: isIntl ? "intl" : "cn"
      },
      tokens: tokens,
      legacyBridge: legacyBridge,
      apca: {
        fgOnSurface:        Number(apcaAbs(ch, fg, surface).toFixed(1)),
        secondaryOnSurface: Number(apcaAbs(ch, fgSecondary, surface).toFixed(1)),
        mutedOnSurface:     Number(apcaAbs(ch, fgMuted, surface).toFixed(1)),
        primaryFgOnPrimary: Number(apcaAbs(ch, pri.fg, pri.primary).toFixed(1)),
        tradeUpOnSurface:   Number(apcaAbs(ch, tradeUp, surface).toFixed(1)),
        tradeDownOnSurface: Number(apcaAbs(ch, tradeDown, surface).toFixed(1)),
        warnOnSurface:      Number(apcaAbs(ch, warnColor, surface).toFixed(1))
      }
    };
  }

  function readDomState() {
    if (typeof document === "undefined" || !document.documentElement) {
      return { scheme: "obsidian_glass", theme: "dark", oled: false, colorMode: "cn" };
    }
    var de = document.documentElement;
    var body = document.body;
    var scheme = de.getAttribute("data-v91-scheme") ||
      (typeof localStorage !== "undefined" && localStorage.getItem("hz_v91_scheme")) ||
      "obsidian_glass";
    var theme = de.getAttribute("data-theme") === "light" ? "light" : "dark";
    var oled = theme !== "light" && (
      de.getAttribute("data-oled") === "1" ||
      de.classList.contains("v1020-oled-black") ||
      Boolean(body && body.classList.contains("v1020-oled-black"))
    );
    var colorAttr = de.getAttribute("data-color") || de.getAttribute("data-color-mode") || "cn";
    var colorMode = colorAttr === "intl" ? "intl" : "cn";
    return { scheme: scheme, theme: theme, oled: oled, colorMode: colorMode };
  }

  function applyPaletteToDom(pal) {
    if (!pal || !pal.tokens || typeof document === "undefined" || !document.documentElement) return pal;
    var style = document.documentElement.style;
    var tKeys = Object.keys(pal.tokens);
    for (var i = 0; i < tKeys.length; i++) {
      style.setProperty(tKeys[i], pal.tokens[tKeys[i]]);
    }
    if (pal.legacyBridge) {
      var bKeys = Object.keys(pal.legacyBridge);
      for (var j = 0; j < bKeys.length; j++) {
        style.setProperty(bKeys[j], pal.legacyBridge[bKeys[j]]);
      }
    }
    return pal;
  }

  function syncFromDom(force) {
    var st = readDomState();
    var key = st.scheme + "|" + st.theme + "|" + (st.oled ? "1" : "0") + "|" + st.colorMode;
    if (!force && key === _lastAppliedKey) return null;
    var pal = derivePalette(st.scheme, st.theme, st.oled, st.colorMode);
    if (!pal) return null;
    _lastAppliedKey = key;
    return applyPaletteToDom(pal);
  }

  function getCyqScaleBundle(isLightSkin, colorModeOverride, overrideChroma) {
    var ch = getChroma(overrideChroma);
    if (!ch) return null;
    var st = readDomState();
    var colorMode = colorModeOverride || st.colorMode;
    var isIntl = colorMode === "intl";
    var key = (isLightSkin ? "L" : "D") + "|" + (isIntl ? "I" : "C");
    if (_cyqScaleCache[key]) return _cyqScaleCache[key];

    var profitStops = isIntl
      ? (isLightSkin ? ["#6ee7b7", "#10b981", "#047857"] : ["#065f46", "#10b981", "#34d399"])
      : (isLightSkin ? ["#fda4af", "#f43f5e", "#be123c"] : ["#881337", "#f43f5e", "#fb7185"]);
    var trapStops = isLightSkin
      ? ["#93c5fd", "#2563a6", "#0369a1"]
      : ["#1e3a5f", "#2563a6", "#38bdf8"];

    var bundle = {
      profit: ch.scale(profitStops).mode("oklch"),
      trapped: ch.scale(trapStops).mode("oklch"),
      peak: isLightSkin ? "#d97706" : "#fbbf24"
    };
    _cyqScaleCache[key] = bundle;
    return bundle;
  }

  function getCyqBarColor(ratio, isProfit, isPeak, isLightSkin, colorModeOverride, overrideChroma) {
    var ch = getChroma(overrideChroma);
    var r = clamp(Number(ratio) || 0, 0, 1);
    var bundle = getCyqScaleBundle(Boolean(isLightSkin), colorModeOverride, ch);
    if (!bundle || !ch) {
      if (isPeak) return "rgba(245,158,11,0.92)";
      return isProfit
        ? "rgba(244,63,94," + Math.min(0.78, 0.34 + r * 0.38).toFixed(3) + ")"
        : "rgba(56,189,248," + Math.min(0.70, 0.28 + r * 0.34).toFixed(3) + ")";
    }
    if (isPeak) {
      return toRgba(ch(bundle.peak), isLightSkin ? 0.94 : 0.92);
    }
    var base = isProfit ? bundle.profit(r) : bundle.trapped(r);
    var alpha = isProfit
      ? clamp(0.36 + r * 0.44, 0.36, 0.80)
      : clamp(0.30 + r * 0.40, 0.30, 0.70);
    return toRgba(base, alpha);
  }

  function getCyqEnvelopeColor(isProfit, isLightSkin, colorModeOverride, overrideChroma) {
    var ch = getChroma(overrideChroma);
    var bundle = getCyqScaleBundle(Boolean(isLightSkin), colorModeOverride, ch);
    if (!bundle || !ch) {
      return isProfit ? "rgba(244,63,94,0.15)" : "rgba(56,189,248,0.13)";
    }
    var mid = isProfit ? bundle.profit(0.65) : bundle.trapped(0.65);
    return toRgba(mid, isLightSkin ? 0.13 : 0.16);
  }

  function auditAllSkins(overrideChroma) {
    var ch = getChroma(overrideChroma);
    if (!ch) return { ok: false, error: "chroma_unavailable", results: [] };
    var modes = [
      { theme: "dark",  oled: false },
      { theme: "dark",  oled: true  },
      { theme: "light", oled: false }
    ];
    var colorModes = ["cn", "intl"];
    var results = [];
    var failures = [];

    for (var s = 0; s < SKIN_IDS.length; s++) {
      for (var m = 0; m < modes.length; m++) {
        for (var c = 0; c < colorModes.length; c++) {
          var pal = derivePalette(SKIN_IDS[s], modes[m].theme, modes[m].oled, colorModes[c], ch);
          var a = pal.apca;
          var pass =
            a.fgOnSurface >= 80 &&
            a.secondaryOnSurface >= 60 &&
            a.mutedOnSurface >= 45 &&
            a.primaryFgOnPrimary >= 60 &&
            a.tradeUpOnSurface >= 50 &&
            a.tradeDownOnSurface >= 50 &&
            a.warnOnSurface >= 48;
          var entry = {
            scheme: SKIN_IDS[s],
            mode: modes[m].oled ? "oled" : modes[m].theme,
            colorMode: colorModes[c],
            pass: pass,
            apca: a
          };
          results.push(entry);
          if (!pass) failures.push(entry);
        }
      }
    }
    return {
      ok: failures.length === 0,
      total: results.length,
      passed: results.length - failures.length,
      failed: failures.length,
      failures: failures,
      results: results
    };
  }

  // === v31.30.2: Unified Optical Lighting Runtime (Interactive + Ambient + Data Refresh) ===
  function createOpticalFx() {
    if (typeof window === "undefined" || typeof document === "undefined") return null;
    if (window.HaoziOpticalFx) return window.HaoziOpticalFx;

    var SURFACE_SEL = ".card, .gcard, .v23-hold-card, .v14-smart-banner, .watch-item, .list-row, .primary-btn, .v15-btn-primary, .ios-btn.primary, .hz-kline-readout-shell";
    var QUOTE_SEL = "[data-quote-field='price'], [data-quote-field='pct'], [data-quote-field='pnl'], [data-quote-field='pnl_pct'], [data-quote-field='mkt_val'], #securityPrice, .hero-price, .v23-hold-pnl b, .watch-price";
    var lastHovered = null;
    var rafId = 0;
    var pendingEv = null;
    var valCache = new WeakMap();

    function reducedMotion() {
      try { return window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches; } catch (_) { return false; }
    }

    function updatePointer() {
      rafId = 0;
      var ev = pendingEv;
      pendingEv = null;
      if (!ev || !ev.target || typeof ev.target.closest !== "function") return;
      var el = ev.target.closest(SURFACE_SEL);
      if (lastHovered && lastHovered !== el) {
        lastHovered.classList.remove("is-opt-hover");
        lastHovered.__hzRect = null;
      }
      if (!el) { lastHovered = null; return; }
      var rect = el.__hzRect || (el.__hzRect = el.getBoundingClientRect());
      if (rect.width <= 0 || rect.height <= 0) return;
      el.style.setProperty("--hz-mx", (ev.clientX - rect.left).toFixed(1) + "px");
      el.style.setProperty("--hz-my", (ev.clientY - rect.top).toFixed(1) + "px");
      if (lastHovered !== el) {
        el.classList.add("is-opt-hover");
        lastHovered = el;
      }
    }

    function clearHoveredRect() {
      if (lastHovered) lastHovered.__hzRect = null;
    }
    window.addEventListener("scroll", clearHoveredRect, { passive: true, capture: true });
    window.addEventListener("resize", clearHoveredRect, { passive: true });

    function breatheAmbient() {
      if (reducedMotion() || !document.body) return;
      document.body.classList.remove("hz-ambient-breathe");
      clearTimeout(document.body.__hzAmbT);
      window.requestAnimationFrame(function () {
        if (!document.body) return;
        document.body.classList.add("hz-ambient-breathe");
        document.body.__hzAmbT = setTimeout(function () {
          if (document.body) document.body.classList.remove("hz-ambient-breathe");
        }, 1250);
      });
    }

    function glintLivePills() {
      if (reducedMotion()) return;
      var pills = document.querySelectorAll(".hz-kc-pill.is-live, .v15-sentinel-pill.is-live, .hz-wc-badge.is-custody");
      for (var i = 0; i < pills.length; i++) {
        (function (el) {
          el.classList.remove("hz-fx-glint");
          clearTimeout(el.__hzGlintT);
          window.requestAnimationFrame(function () {
            el.classList.add("hz-fx-glint");
            el.__hzGlintT = setTimeout(function () { el.classList.remove("hz-fx-glint"); }, 920);
          });
        })(pills[i]);
      }
    }

    function flashCard(el) {
      if (!el || reducedMotion()) return;
      el.classList.remove("hz-fx-refresh");
      void el.offsetWidth;
      el.classList.add("hz-fx-refresh");
      clearTimeout(el.__hzFxT);
      el.__hzFxT = setTimeout(function () { el.classList.remove("hz-fx-refresh"); }, 640);
    }

    function flashRefresh(selector) {
      if (reducedMotion()) return;
      var targets = selector
        ? document.querySelectorAll(selector)
        : document.querySelectorAll(".chart-card, #chartCard, .security-hero, .ios-hero-card, .v23-hold-card");
      var count = 0;
      for (var i = 0; i < targets.length && count < 6; i++) {
        var el = targets[i];
        if (el && el.isConnected) {
          flashCard(el);
          count++;
        }
      }
    }

    function flashQuote(el, dir) {
      if (!el || reducedMotion() || !dir) return;
      var cls = dir > 0 ? "hz-tick-up" : "hz-tick-dn";
      el.classList.remove("hz-tick-up", "hz-tick-dn");
      void el.offsetWidth;
      el.classList.add(cls);
      clearTimeout(el.__hzTickT);
      el.__hzTickT = setTimeout(function () { el.classList.remove("hz-tick-up", "hz-tick-dn"); }, 560);
    }

    function parseNum(txt) {
      if (!txt) return NaN;
      var m = String(txt).replace(/,/g, "").match(/[-+]?\d+(?:\.\d+)?/);
      return m ? parseFloat(m[0]) : NaN;
    }

    function scanQuoteTicks() {
      if (document.hidden || reducedMotion()) return;
      var nodes = document.querySelectorAll(QUOTE_SEL);
      for (var i = 0; i < nodes.length; i++) {
        var el = nodes[i];
        if (!el || !el.isConnected) continue;
        var cur = parseNum(el.textContent);
        if (!Number.isFinite(cur)) continue;
        if (valCache.has(el)) {
          var prev = valCache.get(el);
          if (Number.isFinite(prev) && Math.abs(cur - prev) > 1e-6) {
            flashQuote(el, cur > prev ? 1 : -1);
          }
        }
        valCache.set(el, cur);
      }
    }

    document.addEventListener("pointermove", function (ev) {
      if (ev.pointerType === "touch" || reducedMotion()) return;
      pendingEv = ev;
      if (!rafId) rafId = window.requestAnimationFrame(updatePointer);
    }, { passive: true });

    document.addEventListener("pointerleave", function () {
      if (lastHovered) { lastHovered.classList.remove("is-opt-hover"); lastHovered = null; }
    }, { passive: true });

    document.addEventListener("pointerdown", function (ev) {
      if (reducedMotion() || !ev.target || typeof ev.target.closest !== "function") return;
      var el = ev.target.closest(SURFACE_SEL);
      if (!el) return;
      var rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        el.style.setProperty("--hz-mx", (ev.clientX - rect.left).toFixed(1) + "px");
        el.style.setProperty("--hz-my", (ev.clientY - rect.top).toFixed(1) + "px");
      }
      el.classList.add("is-opt-tap");
      clearTimeout(el.__hzTapT);
      el.__hzTapT = setTimeout(function () { el.classList.remove("is-opt-tap"); }, 340);
    }, { passive: true });

    // Event-driven optical lighting: crystalline sweep + ambient breathe + pill glint (zero idle polling)
    document.addEventListener("click", function (ev) {
      if (!ev.target || typeof ev.target.closest !== "function") return;
      if (ev.target.closest("#recalcBtn, #v15HRefreshBtn, [data-v15-action='refresh-portfolio'], .range-tab, .seg-btn")) {
        setTimeout(function () { flashRefresh(); breatheAmbient(); glintLivePills(); scanQuoteTicks(); }, 120);
      }
    }, { passive: true });

    window.addEventListener("haozi:v26-stock-active", function () {
      setTimeout(function () { flashRefresh(".chart-card, #chartCard, .security-hero, .ios-hero-card"); breatheAmbient(); glintLivePills(); scanQuoteTicks(); }, 60);
    });

    window.addEventListener("hz:theme-change", function () {
      setTimeout(breatheAmbient, 40);
    });

    function bindBus() {
      var bus = window.HaoziEventBus;
      if (!bus || typeof bus.on !== "function" || bus.__hzOptBound) return;
      bus.__hzOptBound = true;
      bus.on("portfolio:changed", function () { setTimeout(function () { flashRefresh(".v23-hold-card, .chart-card, #chartCard"); glintLivePills(); scanQuoteTicks(); }, 100); });
      bus.on("watchlist:changed", function () { setTimeout(scanQuoteTicks, 120); });
      bus.on("quote:updated", function () { scanQuoteTicks(); glintLivePills(); });
    }

    bindBus();
    setTimeout(function () { bindBus(); scanQuoteTicks(); }, 600);
    setTimeout(function () { bindBus(); }, 2500);

    var api = { flashCard: flashCard, flashRefresh: flashRefresh, flashQuote: flashQuote, scanQuoteTicks: scanQuoteTicks, breatheAmbient: breatheAmbient, glintLivePills: glintLivePills };
    window.HaoziOpticalFx = api;
    return api;
  }

  if (typeof window !== "undefined") {
    try { syncFromDom(true); } catch (_) {}
    window.addEventListener("DOMContentLoaded", function () { syncFromDom(true); createOpticalFx(); });
    window.addEventListener("hz:theme-change", function () { syncFromDom(true); });
    window.addEventListener("lens-palette", function () { syncFromDom(true); });
    window.addEventListener("storage", function (ev) {
      if (!ev || !ev.key || /theme|v91|oled|color/i.test(ev.key)) syncFromDom(true);
    });
    try { createOpticalFx(); } catch (_) {}
  }

  return {
    VERSION: (typeof globalThis !== "undefined" && globalThis.HAOZI_VERSION && globalThis.HAOZI_VERSION.full) || "32.3.0",
    SKIN_IDS: SKIN_IDS,
    derivePalette: derivePalette,
    syncFromDom: syncFromDom,
    getCyqBarColor: getCyqBarColor,
    getCyqEnvelopeColor: getCyqEnvelopeColor,
    auditAllSkins: auditAllSkins
  };
});
