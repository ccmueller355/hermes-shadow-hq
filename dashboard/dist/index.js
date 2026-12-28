(function () {
  "use strict";
  const SDK = window.__HERMES_PLUGIN_SDK__;
  if (!SDK || !window.__HERMES_PLUGINS__) return;

  const React = SDK.React;
  const h = React.createElement;
  const useState = SDK.hooks.useState;
  const useEffect = SDK.hooks.useEffect;
  const useRef = SDK.hooks.useRef;

  const API_BASE = "/api/plugins/office-hq";
  const ALLOWED_ROUTE_RE = /^\/(sessions|cron|kanban|logs|profiles|channels|analytics|models|office-hq)(\/[a-zA-Z0-9_-]+)?$/;

  function safeRoute(route) {
    if (typeof route !== "string") return null;
    const trimmed = route.trim();
    return ALLOWED_ROUTE_RE.test(trimmed) ? trimmed : null;
  }

  function navigateInternal(route) {
    const valid = safeRoute(route);
    if (!valid) return;
    if (window.location.pathname === valid) return;
    try {
      const prevIdx = (window.history.state && typeof window.history.state.idx === "number")
        ? window.history.state.idx
        : 0;
      const key = Math.random().toString(36).slice(2, 10);
      const st = { usr: null, key: key, idx: prevIdx + 1 };
      window.history.pushState(st, "", valid);
      window.dispatchEvent(new PopStateEvent("popstate", { state: st }));
    } catch (_err) {
      window.location.assign(valid);
    }
  }

  const ALLOWED_FREELLM_PATH_RE = /^\/(keys|models\/chat|logs|analytics|playground)(\/[a-zA-Z0-9_.%:@-]+)?$/;

  function safeFreeLlmPath(path) {
    if (typeof path !== "string") return null;
    const trimmed = path.trim();
    return ALLOWED_FREELLM_PATH_RE.test(trimmed) ? trimmed : null;
  }

  function buildFreeLlmUrl(path) {
    const valid = safeFreeLlmPath(path);
    if (!valid) return null;
    const host = (typeof window !== "undefined" && window.location && window.location.hostname)
      ? window.location.hostname
      : "127.0.0.1";
    return "http://" + host + ":3001" + valid;
  }

  function openFreeLlm(path) {
    const url = buildFreeLlmUrl(path);
    if (url) window.open(url, "_blank", "noopener,noreferrer");
  }

  function fmtRel(iso) {
    if (!iso) return "never";
    try {
      const ts = Date.parse(iso);
      if (isNaN(ts)) return "unknown";
      const diff = Math.round((Date.now() - ts) / 1000);
      if (diff < 0) {
        const ahead = Math.abs(diff);
        if (ahead < 60) return "in " + ahead + "s";
        if (ahead < 3600) return "in " + Math.round(ahead / 60) + "m";
        if (ahead < 86400) return "in " + Math.round(ahead / 3600) + "h";
        return "in " + Math.round(ahead / 86400) + "d";
      }
      if (diff < 60) return diff + "s ago";
      if (diff < 3600) return Math.round(diff / 60) + "m ago";
      if (diff < 86400) return Math.round(diff / 3600) + "h ago";
      return Math.round(diff / 86400) + "d ago";
    } catch (_e) {
      return "unknown";
    }
  }

  function fmtNum(n) {
    const v = Number(n || 0);
    if (v >= 1000000) return (v / 1000000).toFixed(2) + "M";
    if (v >= 1000) return (v / 1000).toFixed(1) + "k";
    return String(Math.round(v));
  }

  function fmtUsd(n) {
    const v = Number(n || 0);
    return "$" + v.toFixed(v >= 1 ? 2 : 4);
  }

  function fmtShortTime(iso) {
    if (!iso) return "—";
    try {
      const d = new Date(iso);
      if (isNaN(d.getTime())) return "—";
      return d.toISOString().replace("T", " ").slice(0, 16) + " UTC";
    } catch (_e) {
      return "—";
    }
  }

  function stateTone(state) {
    switch (String(state || "").toLowerCase()) {
      case "working": return "ohq-tone-working";
      case "healthy":
      case "connected":
      case "done":
      case "ok":
      case "running": return "ohq-tone-ok";
      case "quota_exhausted": return "ohq-tone-quota";
      case "rate_limited":
      case "waiting_user":
      case "degraded":
      case "retrying":
      case "blocked":
      case "review": return "ohq-tone-warn";
      case "broken":
      case "error":
      case "failed":
      case "delivery_failed": return "ohq-tone-error";
      default: return "ohq-tone-idle";
    }
  }

  function stateColorHex(state) {
    switch (String(state || "").toLowerCase()) {
      case "working": return "#33e6f2";
      case "healthy":
      case "connected":
      case "done":
      case "ok":
      case "running": return "#4fe0a0";
      case "quota_exhausted": return "#b85cff";
      case "rate_limited":
      case "waiting_user":
      case "degraded":
      case "retrying":
      case "blocked":
      case "review": return "#f08a24";
      case "broken":
      case "error":
      case "failed":
      case "delivery_failed": return "#e8485a";
      default: return "#6e7a8c";
    }
  }

  function AethelredLogo() {
    return h(
      "svg",
      {
        className: "ohq-logo-svg",
        viewBox: "0 0 64 64",
        width: 44,
        height: 44,
        role: "img",
        "aria-label": "Aethelred Cybernetics HQ Logo"
      },
      h("polygon", { points: "32,4 56,18 56,46 32,60 8,46 8,18", fill: "#121216", stroke: "#00f0ff", "strokeWidth": "2.2" }),
      h("polygon", { points: "32,11 49,21 49,43 32,53 15,43 15,21", fill: "none", stroke: "#00f0ff", "strokeOpacity": "0.35", "strokeWidth": "1.2" }),
      h("polyline", { points: "20,40 20,27 26,21 38,21 44,27 44,40", fill: "none", stroke: "#00f0ff", "strokeWidth": "2" }),
      h("line", { x1: "26", y1: "32", x2: "38", y2: "32", stroke: "#00f0ff", "strokeWidth": "2" }),
      h("line", { x1: "32", y1: "21", x2: "32", y2: "15", stroke: "#00f0ff", "strokeWidth": "1.8" }),
      h("circle", { cx: "32", cy: "32", r: "3.2", fill: "#ff6b00" }),
      h("circle", { cx: "20", cy: "40", r: "2", fill: "#00f0ff" }),
      h("circle", { cx: "44", cy: "40", r: "2", fill: "#00f0ff" }),
      h("rect", { x: "45", y: "47", width: "4", height: "2.2", fill: "#ff6b00" }),
      h("rect", { x: "50", y: "44", width: "2.2", height: "2.2", fill: "#ff6b00" })
    );
  }

  function PersonaGlyph(props) {
    const look = props.look || {};
    const color = look.color || "#00f0ff";
    const shape = look.shape || "hex-visor";
    const accessory = look.accessory || "hud-antenna";
    const stale = Boolean(props.stale);
    const strokeColor = stale ? "#6e6885" : color;

    let body;
    if (shape === "circuit-deck") {
      body = h("polygon", { points: "10,10 30,10 36,16 36,30 10,30", fill: "#121216", stroke: strokeColor, "strokeWidth": "2" });
    } else if (shape === "radar-node") {
      body = h("circle", { cx: "22", cy: "22", r: "13", fill: "#121216", stroke: strokeColor, "strokeWidth": "2" });
    } else if (shape === "diamond-core") {
      body = h("polygon", { points: "22,6 37,22 22,38 7,22", fill: "#121216", stroke: strokeColor, "strokeWidth": "2" });
    } else {
      body = h("polygon", { points: "22,6 36,14 36,30 22,38 8,30 8,14", fill: "#121216", stroke: strokeColor, "strokeWidth": "2" });
    }

    let acc;
    if (accessory === "mono-jack") {
      acc = h("line", { x1: "36", y1: "23", x2: "42", y2: "17", stroke: "#ff6b00", "strokeWidth": "2" });
    } else if (accessory === "amber-beacon") {
      acc = h("circle", { cx: "33", cy: "11", r: "2.8", fill: "#ff6b00" });
    } else if (accessory === "optic-ring") {
      acc = h("circle", { cx: "22", cy: "22", r: "6", fill: "none", stroke: strokeColor, "strokeWidth": "1.6" });
    } else {
      acc = h("polyline", { points: "22,6 22,2 28,2", fill: "none", stroke: "#ff6b00", "strokeWidth": "1.8" });
    }

    return h(
      "svg",
      { className: "ohq-glyph-svg", viewBox: "0 0 44 44", width: 42, height: 42, "aria-hidden": "true" },
      body,
      h("line", { x1: "14", y1: "22", x2: "30", y2: "22", stroke: strokeColor, "strokeWidth": "1.8" }),
      h("circle", { cx: "17", cy: "22", r: "2", fill: strokeColor }),
      h("circle", { cx: "27", cy: "22", r: "2", fill: stale ? "#6e6885" : "#ff6b00" }),
      acc
    );
  }

  function RouteLink(props) {
    const valid = safeRoute(props.to);
    if (!valid) return null;
    return h(
      "button",
      {
        type: "button",
        className: props.className || "ohq-route-btn",
        onClick: function () { navigateInternal(valid); }
      },
      props.children
    );
  }

  function FreeLlmLink(props) {
    const url = buildFreeLlmUrl(props.to);
    if (!url) return null;
    return h(
      "a",
      {
        href: url,
        target: "_blank",
        rel: "noopener noreferrer",
        className: props.className || "ohq-route-btn"
      },
      props.children
    );
  }

  // -------------------------------------------------------------------------
  // Shadowrun Returns–Style 2D Isometric Corporate Office Cutaway
  // -------------------------------------------------------------------------
  const ISO_W = 1040;
  const ISO_H = 600;
  const GRID_COLS = 16;
  const GRID_ROWS = 12;
  const TILE_W = 54;
  const TILE_H = 27;
  const ORIGIN_X = 468;
  const ORIGIN_Y = 128;

  const OPS_DESK = { gx: 2.5, gy: 4.5 };
  const OPS_SEAT = { gx: 2.6, gy: 5.65 };
  const ESC_DESK = { gx: 4.9, gy: 5.15 };
  const ESC_SLOTS = [
    { gx: 5.6, gy: 5.75 },
    { gx: 5.8, gy: 6.55 },
    { gx: 4.85, gy: 6.45 },
    { gx: 6.4, gy: 6.0 }
  ];
  const TASK_PILE = { gx: 12.1, gy: 2.4 };
  const TASK_PICK_SPOT = { gx: 12.1, gy: 3.45 };
  const DONE_TRAY = { gx: 14.0, gy: 2.4 };
  const DONE_DROP_SPOT = { gx: 14.0, gy: 3.45 };
  const WORKER_DESKS = [
    { desk: { gx: 8.35, gy: 5.9 }, seat: { gx: 8.35, gy: 6.85 } },
    { desk: { gx: 10.45, gy: 5.9 }, seat: { gx: 10.45, gy: 6.85 } },
    { desk: { gx: 8.35, gy: 8.2 }, seat: { gx: 8.35, gy: 9.15 } },
    { desk: { gx: 10.45, gy: 8.2 }, seat: { gx: 10.45, gy: 9.15 } }
  ];
  const LOUNGE_SPOTS = [
    { gx: 2.5, gy: 9.35 },
    { gx: 3.65, gy: 9.55 },
    { gx: 4.65, gy: 9.05 },
    { gx: 3.15, gy: 10.35 }
  ];
  const RACK_SLOTS = [1.75, 3.45, 5.15, 6.85, 8.55];
  const CRON_POD_ROWS = [4.65, 5.85, 7.05, 8.25, 9.45, 10.65];

  function iso(gx, gy, gz) {
    const z = gz || 0;
    return {
      x: ORIGIN_X + (gx - gy) * (TILE_W * 0.5),
      y: ORIGIN_Y + (gx + gy) * (TILE_H * 0.5) - z
    };
  }

  function hexToRgba(hex, alpha) {
    const clean = String(hex || "#33e6f2").replace("#", "");
    if (clean.length !== 6) return "rgba(51,230,242," + alpha + ")";
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    return "rgba(" + r + "," + g + "," + b + "," + alpha + ")";
  }

  // Deterministic pseudo-random for painterly speckle textures
  function hash2(a, b) {
    const n = Math.sin(a * 127.1 + b * 311.7) * 43758.5453123;
    return n - Math.floor(n);
  }

  function drawIsoTile(ctx, gx, gy, fill, stroke, lineWidth) {
    const p0 = iso(gx, gy, 0);
    const p1 = iso(gx + 1, gy, 0);
    const p2 = iso(gx + 1, gy + 1, 0);
    const p3 = iso(gx, gy + 1, 0);
    ctx.beginPath();
    ctx.moveTo(p0.x, p0.y);
    ctx.lineTo(p1.x, p1.y);
    ctx.lineTo(p2.x, p2.y);
    ctx.lineTo(p3.x, p3.y);
    ctx.closePath();
    if (fill) { ctx.fillStyle = fill; ctx.fill(); }
    if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = lineWidth || 1; ctx.stroke(); }
  }

  function drawIsoBox(ctx, gx, gy, w, d, hPx, colors, zBase) {
    const z0 = zBase || 0;
    const z1 = z0 + hPx;
    const t0 = iso(gx, gy, z1);
    const t1 = iso(gx + w, gy, z1);
    const t2 = iso(gx + w, gy + d, z1);
    const t3 = iso(gx, gy + d, z1);
    const b1 = iso(gx + w, gy, z0);
    const b2 = iso(gx + w, gy + d, z0);
    const b3 = iso(gx, gy + d, z0);

    // Left (south-west) face
    ctx.beginPath();
    ctx.moveTo(t3.x, t3.y); ctx.lineTo(t2.x, t2.y); ctx.lineTo(b2.x, b2.y); ctx.lineTo(b3.x, b3.y);
    ctx.closePath();
    ctx.fillStyle = colors.left;
    ctx.fill();
    if (colors.stroke) { ctx.strokeStyle = colors.stroke; ctx.lineWidth = 0.8; ctx.stroke(); }

    // Right (south-east) face
    ctx.beginPath();
    ctx.moveTo(t1.x, t1.y); ctx.lineTo(t2.x, t2.y); ctx.lineTo(b2.x, b2.y); ctx.lineTo(b1.x, b1.y);
    ctx.closePath();
    ctx.fillStyle = colors.right;
    ctx.fill();
    if (colors.stroke) { ctx.strokeStyle = colors.stroke; ctx.lineWidth = 0.8; ctx.stroke(); }

    // Top face
    ctx.beginPath();
    ctx.moveTo(t0.x, t0.y); ctx.lineTo(t1.x, t1.y); ctx.lineTo(t2.x, t2.y); ctx.lineTo(t3.x, t3.y);
    ctx.closePath();
    ctx.fillStyle = colors.top;
    ctx.fill();
    if (colors.stroke) { ctx.strokeStyle = colors.stroke; ctx.lineWidth = 0.9; ctx.stroke(); }

    // Optional bevel highlight edge
    if (colors.edge) {
      ctx.beginPath();
      ctx.moveTo(t3.x, t3.y); ctx.lineTo(t2.x, t2.y); ctx.lineTo(t1.x, t1.y);
      ctx.strokeStyle = colors.edge;
      ctx.lineWidth = 1.0;
      ctx.stroke();
    }
  }

  function drawIsoQuad(ctx, pts, fill, stroke, lineWidth) {
    ctx.beginPath();
    pts.forEach(function (pt, idx) {
      const p = iso(pt[0], pt[1], pt[2]);
      if (idx === 0) ctx.moveTo(p.x, p.y);
      else ctx.lineTo(p.x, p.y);
    });
    ctx.closePath();
    if (fill) { ctx.fillStyle = fill; ctx.fill(); }
    if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = lineWidth || 1; ctx.stroke(); }
  }

  function drawHazardStrip(ctx, gx, gy, w, d) {
    const p0 = iso(gx, gy, 0.4);
    const p1 = iso(gx + w, gy, 0.4);
    const p2 = iso(gx + w, gy + d, 0.4);
    const p3 = iso(gx, gy + d, 0.4);
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(p0.x, p0.y); ctx.lineTo(p1.x, p1.y); ctx.lineTo(p2.x, p2.y); ctx.lineTo(p3.x, p3.y);
    ctx.closePath();
    ctx.fillStyle = "#181a1f";
    ctx.fill();
    ctx.clip();
    ctx.strokeStyle = "rgba(218, 138, 36, 0.55)";
    ctx.lineWidth = 4;
    const minX = Math.min(p0.x, p1.x, p2.x, p3.x) - 20;
    const maxX = Math.max(p0.x, p1.x, p2.x, p3.x) + 20;
    const minY = Math.min(p0.y, p1.y, p2.y, p3.y) - 10;
    const maxY = Math.max(p0.y, p1.y, p2.y, p3.y) + 10;
    for (let sx = minX; sx < maxX; sx += 11) {
      ctx.beginPath();
      ctx.moveTo(sx, minY);
      ctx.lineTo(sx - 18, maxY);
      ctx.stroke();
    }
    ctx.restore();
  }

  function drawIsoRing(ctx, gx, gy, rx, strokeColor, lineWidth, fill) {
    const c = iso(gx, gy, 0.5);
    ctx.beginPath();
    ctx.ellipse(c.x, c.y, rx * TILE_W * 0.5, rx * TILE_H * 0.5, 0, 0, Math.PI * 2);
    if (fill) { ctx.fillStyle = fill; ctx.fill(); }
    if (strokeColor) { ctx.strokeStyle = strokeColor; ctx.lineWidth = lineWidth || 1.6; ctx.stroke(); }
  }

  // Shadowrun Returns segmented tactical ground ring under runners/drones
  function drawTacticalRing(ctx, gx, gy, color, rScale, t, active) {
    const c = iso(gx, gy, 0.6);
    const rx = 16 * (rScale || 1);
    const ry = 8 * (rScale || 1);
    ctx.save();
    // Subtle inner pool
    const grad = ctx.createRadialGradient(c.x, c.y, 1, c.x, c.y, rx);
    grad.addColorStop(0, hexToRgba(color, active ? 0.28 : 0.12));
    grad.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.ellipse(c.x, c.y, rx * 1.15, ry * 1.15, 0, 0, Math.PI * 2);
    ctx.fill();

    // 4 crisp segmented arcs (tactical RPG feel)
    const rot = active ? (t * 0.7) : 0;
    ctx.strokeStyle = hexToRgba(color, active ? 0.92 : 0.58);
    ctx.lineWidth = active ? 1.8 : 1.3;
    for (let i = 0; i < 4; i++) {
      const a0 = rot + i * (Math.PI / 2) + 0.16;
      const a1 = a0 + (Math.PI / 2) - 0.34;
      ctx.beginPath();
      ctx.ellipse(c.x, c.y, rx, ry, 0, a0, a1);
      ctx.stroke();
    }
    ctx.restore();
  }

  function drawGlassPartition(ctx, x1, y1, x2, y2, hPx, tint) {
    const col = tint || "rgba(80, 175, 195, 0.11)";
    const rail = "#4e5b6e";
    // Glass pane
    drawIsoQuad(ctx, [
      [x1, y1, 4], [x2, y2, 4], [x2, y2, hPx], [x1, y1, hPx]
    ], col, "rgba(110, 210, 230, 0.32)", 1.0);
    // Low brushed steel kick-plate
    drawIsoQuad(ctx, [
      [x1, y1, 0], [x2, y2, 0], [x2, y2, 5], [x1, y1, 5]
    ], "#2a313e", "#141820", 0.8);
    // Subtle diagonal glass specular reflection
    const mx1 = x1 + (x2 - x1) * 0.25;
    const my1 = y1 + (y2 - y1) * 0.25;
    const mx2 = x1 + (x2 - x1) * 0.42;
    const my2 = y1 + (y2 - y1) * 0.42;
    drawIsoQuad(ctx, [
      [mx1, my1, 6], [mx2, my2, 6], [mx2 + (x2 - x1) * 0.1, my2 + (y2 - y1) * 0.1, hPx - 2], [mx1 + (x2 - x1) * 0.1, my1 + (y2 - y1) * 0.1, hPx - 2]
    ], "rgba(210, 240, 255, 0.06)", null, 0);
    // Chrome top rail & vertical posts
    const pA = iso(x1, y1, hPx);
    const pB = iso(x2, y2, hPx);
    const bA = iso(x1, y1, 0);
    const bB = iso(x2, y2, 0);
    ctx.strokeStyle = "#6c7c94";
    ctx.lineWidth = 2.0;
    ctx.beginPath(); ctx.moveTo(pA.x, pA.y); ctx.lineTo(pB.x, pB.y); ctx.stroke();
    ctx.strokeStyle = rail;
    ctx.lineWidth = 2.2;
    ctx.beginPath(); ctx.moveTo(bA.x, bA.y); ctx.lineTo(pA.x, pA.y); ctx.moveTo(bB.x, bB.y); ctx.lineTo(pB.x, pB.y); ctx.stroke();
  }

  function drawDropShadow(ctx, gx, gy, w, d, alpha) {
    // Directional chiaroscuro shadow offset toward SE (+gx/+gy slightly)
    const ox = 0.14;
    const oy = 0.14;
    drawIsoQuad(ctx, [
      [gx + ox, gy + oy, 0.3],
      [gx + w + ox, gy + oy, 0.3],
      [gx + w + ox, gy + d + oy, 0.3],
      [gx + ox, gy + d + oy, 0.3]
    ], "rgba(4, 6, 12, " + (alpha || 0.42) + ")", null, 0);
  }

  // Blinking red security alarm flag drawn over flagged internal systems (L1 & B1)
  function drawSecurityFlag(ctx, gx, gy, gz, flag, t) {
    const blink = Math.sin(t * 9.5) > 0;
    const pBase = iso(gx, gy, 0.7);
    const pTop = iso(gx, gy, gz);
    ctx.save();
    const rg = ctx.createRadialGradient(pBase.x, pBase.y, 4, pBase.x, pBase.y, 46);
    rg.addColorStop(0, blink ? "rgba(255, 42, 68, 0.38)" : "rgba(255, 42, 68, 0.14)");
    rg.addColorStop(1, "rgba(255, 42, 68, 0)");
    ctx.fillStyle = rg;
    ctx.beginPath(); ctx.ellipse(pBase.x, pBase.y, 46, 23, 0, 0, Math.PI * 2); ctx.fill();
    drawIsoRing(ctx, gx, gy, 1.05 + (blink ? 0.08 : 0), blink ? "#ff2a44" : "#b81d32", blink ? 2.2 : 1.4, null);

    const poleTopY = pTop.y - 26;
    ctx.strokeStyle = blink ? "#ff5c72" : "#a82436";
    ctx.lineWidth = 2.0;
    ctx.beginPath(); ctx.moveTo(pTop.x, pTop.y - 4); ctx.lineTo(pTop.x, poleTopY); ctx.stroke();

    ctx.fillStyle = blink ? "#ff2a44" : "#9c192b";
    ctx.beginPath();
    ctx.moveTo(pTop.x, poleTopY);
    ctx.lineTo(pTop.x + 22, poleTopY + 7);
    ctx.lineTo(pTop.x, poleTopY + 14);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = "#fff5f7";
    ctx.font = "900 9px ui-monospace, monospace";
    ctx.textAlign = "left";
    ctx.fillText("!", pTop.x + 4, poleTopY + 10);

    const sev = String((flag && flag.severity) || "HIGH").toUpperCase();
    drawBubble(ctx, pTop.x, poleTopY - 4, "SEC " + sev, flag ? String(flag.title || "").slice(0, 22) : "", blink ? "#ff2a44" : "#e8485a", true);
    ctx.restore();
  }

  function drawFloorLabel(ctx, gx, gy, text, color) {
    const p = iso(gx, gy, 1);
    ctx.save();
    ctx.font = "700 9.5px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.textAlign = "center";
    ctx.fillStyle = "rgba(8, 10, 16, 0.65)";
    ctx.fillText(text, p.x + 1, p.y + 1);
    ctx.fillStyle = color || "rgba(120, 210, 225, 0.52)";
    ctx.fillText(text, p.x, p.y);
    ctx.restore();
  }

  function drawBubble(ctx, x, y, title, sub, accent, emphasized) {
    ctx.save();
    ctx.font = "700 10px ui-monospace, SFMono-Regular, Menlo, monospace";
    const w1 = ctx.measureText(title).width;
    ctx.font = "500 9px ui-monospace, SFMono-Regular, Menlo, monospace";
    const w2 = sub ? ctx.measureText(sub).width : 0;
    const bw = Math.max(w1, w2) + 14;
    const bh = sub ? 28 : 17;
    const bx = x - bw / 2;
    const by = y - bh;

    ctx.fillStyle = emphasized ? "rgba(14, 17, 24, 0.96)" : "rgba(12, 15, 22, 0.86)";
    ctx.strokeStyle = accent || "#33e6f2";
    ctx.lineWidth = emphasized ? 1.5 : 1;
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(bx, by, bw, bh, 3);
    else ctx.rect(bx, by, bw, bh);
    ctx.fill();
    ctx.stroke();

    ctx.textAlign = "center";
    ctx.fillStyle = "#e4ebf5";
    ctx.font = "700 10px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.fillText(title, x, by + 11.5);
    if (sub) {
      ctx.fillStyle = accent || "#96a6bd";
      ctx.font = "500 9px ui-monospace, SFMono-Regular, Menlo, monospace";
      ctx.fillText(sub, x, by + 22.5);
    }
    ctx.restore();
  }

  // Pre-render painterly Shadowrun Returns architectural shell once onto offscreen canvas
  function buildStaticRoomLayer(dpr) {
    const off = document.createElement("canvas");
    off.width = Math.round(ISO_W * dpr);
    off.height = Math.round(ISO_H * dpr);
    const ctx = off.getContext("2d");
    ctx.scale(dpr, dpr);

    // Deep atmospheric Seattle-night slate void background
    const bgGrad = ctx.createRadialGradient(ISO_W * 0.48, ISO_H * 0.44, 60, ISO_W * 0.5, ISO_H * 0.5, ISO_W * 0.65);
    bgGrad.addColorStop(0, "#1c2330");
    bgGrad.addColorStop(0.55, "#10141d");
    bgGrad.addColorStop(1, "#07090d");
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, ISO_W, ISO_H);

    // Cutaway slab foundation skirt (thick architectural concrete edge)
    const flW = iso(GRID_COLS, GRID_ROWS, 0);
    const flL = iso(0, GRID_ROWS, 0);
    const flR = iso(GRID_COLS, 0, 0);
    ctx.beginPath();
    ctx.moveTo(flL.x, flL.y); ctx.lineTo(flW.x, flW.y);
    ctx.lineTo(flW.x, flW.y + 22); ctx.lineTo(flL.x, flL.y + 22);
    ctx.closePath();
    ctx.fillStyle = "#0e1218";
    ctx.fill();
    ctx.strokeStyle = "#2b3647";
    ctx.lineWidth = 1.1;
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(flR.x, flR.y); ctx.lineTo(flW.x, flW.y);
    ctx.lineTo(flW.x, flW.y + 22); ctx.lineTo(flR.x, flR.y + 22);
    ctx.closePath();
    ctx.fillStyle = "#161c26";
    ctx.fill();
    ctx.strokeStyle = "#2f3b4d";
    ctx.lineWidth = 1.1;
    ctx.stroke();

    // Subtle steel I-beam ribs along cutaway skirt
    for (let i = 2; i < GRID_COLS; i += 4) {
      const a = iso(i, GRID_ROWS, 0);
      ctx.strokeStyle = "rgba(80, 100, 128, 0.35)";
      ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(a.x, a.y + 22); ctx.stroke();
    }
    for (let j = 2; j < GRID_ROWS; j += 3) {
      const b = iso(GRID_COLS, j, 0);
      ctx.strokeStyle = "rgba(80, 100, 128, 0.35)";
      ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(b.x, b.y); ctx.lineTo(b.x, b.y + 22); ctx.stroke();
    }

    // Painterly weathered corporate concrete/gunmetal floor tiles
    for (let gy = 0; gy < GRID_ROWS; gy++) {
      for (let gx = 0; gx < GRID_COLS; gx++) {
        const checker = (gx + gy) % 2 === 0;
        const n = hash2(gx, gy);
        // Base muted corporate slate/gunmetal
        let fill = checker ? "#1a1f28" : "#151a22";
        if (gy <= 2 && gx >= 1 && gx <= 9) { fill = checker ? "#151b24" : "#11161e"; } // Server bay
        else if (gx >= 11 && gx <= 15 && gy <= 3) { fill = checker ? "#19202a" : "#151b24"; } // Task queue bay
        else if (gx <= 5 && gy >= 8) { fill = checker ? "#201e26" : "#1a1921"; } // Break lounge (warm subtle slate)
        else if (gx >= 13 && gy >= 4) { fill = checker ? "#161d25" : "#121820"; } // CRON Bay
        else if (gx >= 1 && gx <= 5 && gy >= 3 && gy <= 6) { fill = checker ? "#1d2430" : "#181f29"; } // OPS-01

        // Apply slight painterly shade variation per tile
        drawIsoTile(ctx, gx, gy, fill, "rgba(10, 13, 18, 0.72)", 0.9);
        if (n > 0.55) {
          drawIsoTile(ctx, gx, gy, "rgba(95, 135, 165, 0.032)", null, 0);
        } else if (n < 0.28) {
          drawIsoTile(ctx, gx, gy, "rgba(4, 6, 10, 0.14)", null, 0);
        }

        // Subtle brushed concrete/grime speckle dots inside tile
        const c = iso(gx + 0.5, gy + 0.5, 0);
        for (let k = 0; k < 4; k++) {
          const rx = (hash2(gx + k * 7, gy) - 0.5) * 32;
          const ry = (hash2(gx, gy + k * 11) - 0.5) * 14;
          ctx.fillStyle = (k % 2 === 0) ? "rgba(160, 185, 210, 0.035)" : "rgba(0, 0, 0, 0.16)";
          ctx.fillRect(c.x + rx, c.y + ry, 2, 1.5);
        }

        // Metallic floor grating panels in front of Grid Links server racks
        if (gy === 2 && gx >= 1 && gx <= 8) {
          drawIsoTile(ctx, gx, gy, "#11151d", "#2a3444", 0.9);
          for (let g = 0.2; g < 0.95; g += 0.22) {
            const g0 = iso(gx + g, gy + 0.1, 0.2);
            const g1 = iso(gx + g, gy + 0.9, 0.2);
            ctx.strokeStyle = "rgba(70, 90, 112, 0.42)";
            ctx.lineWidth = 0.9;
            ctx.beginPath(); ctx.moveTo(g0.x, g0.y); ctx.lineTo(g1.x, g1.y); ctx.stroke();
          }
        }
      }
    }

    // Black & Amber Hazard Chevron Strips (Escalation Checkpoint & Server Bay threshold)
    drawHazardStrip(ctx, 4.4, 4.65, 0.18, 2.1);
    drawHazardStrip(ctx, 1.2, 3.02, 8.2, 0.16);
    drawHazardStrip(ctx, 11.45, 3.85, 3.8, 0.16);

    // Subtle inlaid corporate corridor lines
    ctx.strokeStyle = "rgba(51, 230, 242, 0.16)";
    ctx.lineWidth = 1.2;
    [
      [[2.5, 4.5], [6.6, 4.5], [6.6, 5.6]],
      [[6.6, 5.6], [9.4, 5.6], [12.1, 3.3]],
      [[6.6, 5.6], [6.6, 8.6], [3.6, 8.6]]
    ].forEach(function (tr) {
      ctx.beginPath();
      tr.forEach(function (pt, i) {
        const p = iso(pt[0], pt[1], 0.5);
        if (i === 0) ctx.moveTo(p.x, p.y); else ctx.lineTo(p.x, p.y);
      });
      ctx.stroke();
    });

    // Inlaid Aethelred Brass/Cyan Floor Medallion in center lobby
    (function drawMedallion() {
      const c = iso(6.6, 5.6, 0.5);
      ctx.save();
      ctx.beginPath();
      for (let i = 0; i < 6; i++) {
        const ang = (Math.PI / 3) * i - Math.PI / 6;
        const px = c.x + Math.cos(ang) * 38;
        const py = c.y + Math.sin(ang) * 19;
        if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.fillStyle = "#12161e";
      ctx.fill();
      ctx.strokeStyle = "rgba(51, 230, 242, 0.52)";
      ctx.lineWidth = 1.6;
      ctx.stroke();

      // Inner hex ring
      ctx.beginPath();
      for (let i = 0; i < 6; i++) {
        const ang = (Math.PI / 3) * i - Math.PI / 6;
        const px = c.x + Math.cos(ang) * 26;
        const py = c.y + Math.sin(ang) * 13;
        if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.strokeStyle = "rgba(180, 198, 218, 0.24)";
      ctx.lineWidth = 1.0;
      ctx.stroke();

      // Inner geometric Aethelred circuit glyph
      ctx.strokeStyle = "rgba(51, 230, 242, 0.42)";
      ctx.lineWidth = 1.3;
      ctx.beginPath();
      ctx.moveTo(c.x - 14, c.y + 4); ctx.lineTo(c.x, c.y - 6); ctx.lineTo(c.x + 14, c.y + 4);
      ctx.moveTo(c.x - 8, c.y + 1); ctx.lineTo(c.x + 8, c.y + 1);
      ctx.stroke();
      // Signature amber glitch pixel
      ctx.fillStyle = "#ff6b00";
      ctx.fillRect(c.x + 19, c.y + 9, 5, 2.5);
      ctx.restore();
    })();

    // Thick Cutaway Walls (Concrete/Gunmetal interior + dark top cap!)
    const WALL_H = 74;
    const WALL_THK = 0.34;
    // North interior wall face (gy = 0)
    drawIsoQuad(ctx, [[0, 0, 0], [GRID_COLS, 0, 0], [GRID_COLS, 0, WALL_H], [0, 0, WALL_H]], "#1c222d", "#0c0f15", 1.2);
    // North wall painted panel seam band
    drawIsoQuad(ctx, [[0, 0, 0], [GRID_COLS, 0, 0], [GRID_COLS, 0, 14], [0, 0, 14]], "#131720", "#0b0e14", 0.8);
    drawIsoQuad(ctx, [[0, 0, 14], [GRID_COLS, 0, 14], [GRID_COLS, 0, 16.5], [0, 0, 16.5]], "#2d3c4e", null, 0);
    // Thick North cutaway top cap
    drawIsoQuad(ctx, [[0, -WALL_THK, WALL_H], [GRID_COLS, -WALL_THK, WALL_H], [GRID_COLS, 0, WALL_H], [0, 0, WALL_H]], "#0b0d12", "#314154", 1.0);

    // West interior wall face (gx = 0)
    drawIsoQuad(ctx, [[0, 0, 0], [0, GRID_ROWS, 0], [0, GRID_ROWS, WALL_H], [0, 0, WALL_H]], "#141922", "#0c0f15", 1.2);
    // Baseboard trim
    drawIsoQuad(ctx, [[0, 0, 0], [0, GRID_ROWS, 0], [0, GRID_ROWS, 14], [0, 0, 14]], "#0f131b", null, 0);
    // Thick West cutaway top cap
    drawIsoQuad(ctx, [[-WALL_THK, 0, WALL_H], [0, 0, WALL_H], [0, GRID_ROWS, WALL_H], [-WALL_THK, GRID_ROWS, WALL_H]], "#090b10", "#2f3e52", 1.0);

    // West High-Rise Cyberpunk Skyline Windows (Seattle night rain backdrop)
    const winSpans = [[1.1, 3.8], [4.4, 7.6], [8.2, 10.9]];
    winSpans.forEach(function (span, sIdx) {
      const y0 = span[0];
      const y1 = span[1];
      const pBL = iso(0.02, y0, 18);
      const pBR = iso(0.02, y1, 18);
      const pTR = iso(0.02, y1, 64);
      const pTL = iso(0.02, y0, 64);
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(pBL.x, pBL.y); ctx.lineTo(pBR.x, pBR.y); ctx.lineTo(pTR.x, pTR.y); ctx.lineTo(pTL.x, pTL.y);
      ctx.closePath();
      const skyG = ctx.createLinearGradient(pTL.x, pTL.y, pBL.x, pBL.y);
      skyG.addColorStop(0, "#0b1420");
      skyG.addColorStop(0.55, "#152536");
      skyG.addColorStop(1, "#1e3447");
      ctx.fillStyle = skyG;
      ctx.fill();
      ctx.clip();

      // Layered distant Seattle megacorp skyscraper silhouettes
      const buildings = 6;
      for (let b = 0; b < buildings; b++) {
        const bw = (y1 - y0) / buildings;
        const by = y0 + b * bw;
        const bh = 28 + hash2(sIdx * 10 + b, 3) * 30;
        drawIsoQuad(ctx, [
          [0.02, by, 18], [0.02, by + bw * 0.92, 18], [0.02, by + bw * 0.92, bh], [0.02, by, bh]
        ], (b % 2 === 0) ? "#0a0e16" : "#0e131d", null, 0);

        // Distant tiny warm/teal office windows
        for (let wy = 22; wy < bh - 4; wy += 6) {
          for (let wx = 0.14; wx < bw * 0.78; wx += 0.18) {
            const lit = hash2(b * 31 + wx * 10, wy + sIdx);
            if (lit > 0.66) {
              const wp = iso(0.02, by + wx, wy);
              ctx.fillStyle = lit > 0.88 ? "rgba(240, 155, 65, 0.75)" : "rgba(85, 200, 220, 0.55)";
              ctx.fillRect(wp.x, wp.y, 2.5, 2.0);
            }
          }
        }
        // Occasional red/cyan megacorp spire beacon
        if (bh > 49) {
          const sp = iso(0.02, by + bw * 0.45, bh + 3);
          ctx.fillStyle = b % 2 === 0 ? "#e8485a" : "#33e6f2";
          ctx.beginPath(); ctx.arc(sp.x, sp.y, 1.8, 0, Math.PI * 2); ctx.fill();
        }
      }
      ctx.restore();

      // Heavy steel window frame & mullion bar
      ctx.strokeStyle = "#3c4b5f";
      ctx.lineWidth = 2.0;
      ctx.beginPath();
      ctx.moveTo(pBL.x, pBL.y); ctx.lineTo(pBR.x, pBR.y); ctx.lineTo(pTR.x, pTR.y); ctx.lineTo(pTL.x, pTL.y);
      ctx.closePath();
      ctx.stroke();
      const midY = (y0 + y1) * 0.5;
      const mB = iso(0.02, midY, 18);
      const mT = iso(0.02, midY, 64);
      ctx.lineWidth = 1.4;
      ctx.beginPath(); ctx.moveTo(mB.x, mB.y); ctx.lineTo(mT.x, mT.y); ctx.stroke();

      // Baked cool Seattle rain-light shaft cast obliquely onto the floor
      ctx.save();
      const s0 = iso(0.1, y0, 0);
      const s1 = iso(0.1, y1, 0);
      const s2 = iso(2.4, y1 + 0.35, 0);
      const s3 = iso(2.4, y0 + 0.35, 0);
      const shGrad = ctx.createLinearGradient(s0.x, s0.y, s2.x, s2.y);
      shGrad.addColorStop(0, "rgba(70, 155, 200, 0.16)");
      shGrad.addColorStop(1, "rgba(70, 155, 200, 0.0)");
      ctx.fillStyle = shGrad;
      ctx.beginPath();
      ctx.moveTo(s0.x, s0.y); ctx.lineTo(s1.x, s1.y); ctx.lineTo(s2.x, s2.y); ctx.lineTo(s3.x, s3.y);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    });

    // Gunmetal structural I-beam wall columns along North wall
    [0.15, 4.35, 10.65, 15.65].forEach(function (cx) {
      drawIsoBox(ctx, cx, 0.0, 0.32, 0.3, WALL_H + 2, {
        top: "#293444", left: "#1d2532", right: "#141a24", stroke: "#0c0f15"
      }, 0);
    });

    // Exposed overhead industrial pipe/duct stubs along North wall top
    ctx.strokeStyle = "#3a495c";
    ctx.lineWidth = 4;
    const ductA = iso(1.0, 0.02, 65);
    const ductB = iso(10.5, 0.02, 65);
    ctx.beginPath(); ctx.moveTo(ductA.x, ductA.y); ctx.lineTo(ductB.x, ductB.y); ctx.stroke();
    ctx.strokeStyle = "rgba(180, 210, 235, 0.25)";
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(ductA.x, ductA.y - 1.5); ctx.lineTo(ductB.x, ductB.y - 1.5); ctx.stroke();

    // Chiaroscuro fluorescent overhead light pools baked onto central floor
    [[3.0, 5.2, 130, "rgba(70, 195, 220, 0.085)"], [9.4, 7.0, 150, "rgba(95, 190, 215, 0.075)"], [13.0, 3.0, 100, "rgba(70, 200, 220, 0.08)"]].forEach(function (lp) {
      const p = iso(lp[0], lp[1], 0);
      const rg = ctx.createRadialGradient(p.x, p.y, 10, p.x, p.y, lp[2]);
      rg.addColorStop(0, lp[3]);
      rg.addColorStop(1, "rgba(0,0,0,0)");
      ctx.fillStyle = rg;
      ctx.beginPath();
      ctx.ellipse(p.x, p.y, lp[2], lp[2] * 0.52, 0, 0, Math.PI * 2);
      ctx.fill();
    });

    // Floor Zone Stencils
    drawFloorLabel(ctx, 5.1, 2.0, "GRID LINKS // MAINFRAME", "rgba(125, 210, 225, 0.5)");
    drawFloorLabel(ctx, 13.0, 4.35, "TASK QUEUE", "rgba(125, 210, 225, 0.55)");
    drawFloorLabel(ctx, 2.7, 6.95, "OPS-01", "rgba(125, 210, 225, 0.52)");
    drawFloorLabel(ctx, 5.3, 7.15, "CHECKPOINT", "rgba(240, 145, 50, 0.5)");
    drawFloorLabel(ctx, 9.6, 10.25, "DECK-02", "rgba(195, 140, 220, 0.5)");
    drawFloorLabel(ctx, 14.3, 11.75, "CRON BAY", "rgba(95, 215, 165, 0.48)");
    drawFloorLabel(ctx, 3.4, 11.4, "SAFEHOUSE LOUNGE", "rgba(235, 165, 95, 0.45)");

    // Subtle corporate stencil mark on West wall bottom
    const signP = iso(0.1, 4.9, 10);
    ctx.save();
    ctx.translate(signP.x, signP.y);
    ctx.rotate(-Math.atan2(TILE_H, TILE_W));
    ctx.font = "700 10px ui-monospace, SFMono-Regular, monospace";
    ctx.textAlign = "center";
    ctx.fillStyle = "rgba(85, 210, 230, 0.55)";
    ctx.fillText("AETHELRED CYBERNETICS", 0, 0);
    ctx.restore();

    return off;
  }

  // Pre-render Sub-Level B1 // SERVER VAULT architectural bunker layer
  function buildBasementRoomLayer(dpr) {
    const off = document.createElement("canvas");
    off.width = Math.round(ISO_W * dpr);
    off.height = Math.round(ISO_H * dpr);
    const ctx = off.getContext("2d");
    ctx.scale(dpr, dpr);

    // Deep subterranean vault backdrop
    const bgGrad = ctx.createRadialGradient(ISO_W * 0.5, ISO_H * 0.48, 50, ISO_W * 0.5, ISO_H * 0.5, ISO_W * 0.65);
    bgGrad.addColorStop(0, "#10202a");
    bgGrad.addColorStop(0.55, "#090f16");
    bgGrad.addColorStop(1, "#04060a");
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, ISO_W, ISO_H);

    // Reinforced concrete slab skirt
    const flW = iso(GRID_COLS, GRID_ROWS, 0);
    const flL = iso(0, GRID_ROWS, 0);
    const flR = iso(GRID_COLS, 0, 0);
    ctx.beginPath();
    ctx.moveTo(flL.x, flL.y); ctx.lineTo(flW.x, flW.y);
    ctx.lineTo(flW.x, flW.y + 24); ctx.lineTo(flL.x, flL.y + 24);
    ctx.closePath();
    ctx.fillStyle = "#0a0e14"; ctx.fill();
    ctx.strokeStyle = "#2b4252"; ctx.lineWidth = 1.2; ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(flR.x, flR.y); ctx.lineTo(flW.x, flW.y);
    ctx.lineTo(flW.x, flW.y + 24); ctx.lineTo(flR.x, flR.y + 24);
    ctx.closePath();
    ctx.fillStyle = "#101822"; ctx.fill();
    ctx.strokeStyle = "#2b4252"; ctx.lineWidth = 1.2; ctx.stroke();

    // Heavy steel bunker floor with diamond-plate grates and cooling trenches
    for (let gy = 0; gy < GRID_ROWS; gy++) {
      for (let gx = 0; gx < GRID_COLS; gx++) {
        const checker = (gx + gy) % 2 === 0;
        const n = hash2(gx + 40, gy + 17);
        let fill = checker ? "#141a22" : "#10151d";
        // Coolant trench loop around central fiber riser shaft
        const isTrench = (gx === 6 || gx === 9) && gy >= 2 && gy <= 9;
        if (gx >= 1 && gx <= 5 && gy >= 2 && gy <= 9) { fill = checker ? "#121c26" : "#0e1720"; } // LLM Bay
        else if (gx >= 10 && gx <= 14 && gy >= 2 && gy <= 7) { fill = checker ? "#101f22" : "#0c181b"; } // LOG Vault
        else if (isTrench) { fill = "#0a161c"; }

        drawIsoTile(ctx, gx, gy, fill, "rgba(25, 45, 58, 0.7)", 0.9);
        if (n > 0.6) drawIsoTile(ctx, gx, gy, "rgba(51, 230, 242, 0.028)", null, 0);

        if (isTrench) {
          // Recessed cooling grate bars
          for (let g = 0.2; g < 0.95; g += 0.22) {
            const g0 = iso(gx + 0.1, gy + g, 0.2);
            const g1 = iso(gx + 0.9, gy + g, 0.2);
            ctx.strokeStyle = "rgba(51, 230, 242, 0.24)";
            ctx.lineWidth = 1.0;
            ctx.beginPath(); ctx.moveTo(g0.x, g0.y); ctx.lineTo(g1.x, g1.y); ctx.stroke();
          }
        }
      }
    }

    // High-voltage amber hazard strips framing LLM Mainframe bay & Riser Shaft
    drawHazardStrip(ctx, 0.95, 9.55, 4.9, 0.18);
    drawHazardStrip(ctx, 6.75, 4.35, 2.0, 0.16);
    drawHazardStrip(ctx, 6.75, 7.1, 2.0, 0.16);
    drawHazardStrip(ctx, 10.1, 8.2, 4.6, 0.18);

    // Thick reinforced bunker walls + steel blast ribs
    const WALL_H = 82;
    const WALL_THK = 0.4;
    drawIsoQuad(ctx, [[0, 0, 0], [GRID_COLS, 0, 0], [GRID_COLS, 0, WALL_H], [0, 0, WALL_H]], "#151d26", "#090d12", 1.2);
    drawIsoQuad(ctx, [[0, 0, 0], [GRID_COLS, 0, 0], [GRID_COLS, 0, 16], [0, 0, 16]], "#0f151c", null, 0);
    drawIsoQuad(ctx, [[0, 0, 16], [GRID_COLS, 0, 16], [GRID_COLS, 0, 18.5], [0, 0, 18.5]], "#2b4252", null, 0);
    drawIsoQuad(ctx, [[0, -WALL_THK, WALL_H], [GRID_COLS, -WALL_THK, WALL_H], [GRID_COLS, 0, WALL_H], [0, 0, WALL_H]], "#080b10", "#335066", 1.0);

    drawIsoQuad(ctx, [[0, 0, 0], [0, GRID_ROWS, 0], [0, GRID_ROWS, WALL_H], [0, 0, WALL_H]], "#10161e", "#090d12", 1.2);
    drawIsoQuad(ctx, [[0, 0, 0], [0, GRID_ROWS, 0], [0, GRID_ROWS, 16], [0, 0, 16]], "#0b1016", null, 0);
    drawIsoQuad(ctx, [[-WALL_THK, 0, WALL_H], [0, 0, WALL_H], [0, GRID_ROWS, WALL_H], [-WALL_THK, GRID_ROWS, WALL_H]], "#070a0e", "#335066", 1.0);

    // Overhead industrial chiller pipes along both walls
    ctx.strokeStyle = "#2f4d5c";
    ctx.lineWidth = 5;
    let pa = iso(0.6, 0.04, 70), pb = iso(15.4, 0.04, 70);
    ctx.beginPath(); ctx.moveTo(pa.x, pa.y); ctx.lineTo(pb.x, pb.y); ctx.stroke();
    ctx.strokeStyle = "rgba(79, 224, 160, 0.45)";
    ctx.lineWidth = 1.4;
    ctx.beginPath(); ctx.moveTo(pa.x, pa.y - 1.5); ctx.lineTo(pb.x, pb.y - 1.5); ctx.stroke();

    ctx.strokeStyle = "#3a4c5e";
    ctx.lineWidth = 4.5;
    pa = iso(0.04, 0.8, 66); pb = iso(0.04, 11.2, 66);
    ctx.beginPath(); ctx.moveTo(pa.x, pa.y); ctx.lineTo(pb.x, pb.y); ctx.stroke();

    // Thick steel blast pillars
    [0.15, 5.6, 9.8, 15.6].forEach(function (cx) {
      drawIsoBox(ctx, cx, 0.0, 0.36, 0.34, WALL_H + 2, {
        top: "#263645", left: "#19242f", right: "#111921", stroke: "#090d12"
      }, 0);
    });

    // Subtle glowing subterranean floor pools
    [[3.3, 5.6, 150, "rgba(51, 230, 242, 0.09)"], [7.8, 5.7, 130, "rgba(79, 224, 160, 0.085)"], [12.4, 5.2, 145, "rgba(229, 107, 212, 0.075)"]].forEach(function (lp) {
      const p = iso(lp[0], lp[1], 0);
      const rg = ctx.createRadialGradient(p.x, p.y, 12, p.x, p.y, lp[2]);
      rg.addColorStop(0, lp[3]);
      rg.addColorStop(1, "rgba(0,0,0,0)");
      ctx.fillStyle = rg;
      ctx.beginPath(); ctx.ellipse(p.x, p.y, lp[2], lp[2] * 0.52, 0, 0, Math.PI * 2); ctx.fill();
    });

    // Zone floor stencils
    drawFloorLabel(ctx, 3.3, 10.4, "LLM MAINFRAME BAY", "rgba(51, 230, 242, 0.58)");
    drawFloorLabel(ctx, 7.8, 7.85, "RISER SHAFT -> L1", "rgba(79, 224, 160, 0.62)");
    drawFloorLabel(ctx, 12.4, 8.95, "LOG & TELEMETRY VAULT", "rgba(229, 107, 212, 0.56)");
    drawFloorLabel(ctx, 12.4, 11.4, "SYS / UPDATES CONSOLE", "rgba(240, 145, 50, 0.5)");

    // Wall stencil mark
    const sp = iso(0.12, 5.2, 42);
    ctx.save();
    ctx.translate(sp.x, sp.y);
    ctx.rotate(-Math.atan2(TILE_H, TILE_W));
    ctx.font = "700 12px ui-monospace, SFMono-Regular, monospace";
    ctx.textAlign = "center";
    ctx.fillStyle = "rgba(51, 230, 242, 0.5)";
    ctx.fillText("SUB-LEVEL B1 // VAULT", 0, 0);
    ctx.restore();

    return off;
  }

  // Strictly client-only preview choreograph (never calls API or mutates backend)
  function buildPreviewData(liveData, phaseSec) {
    const t = phaseSec % 24;
    let queued = 6, inProg = 0, done = 9;
    let deckState = "idle", deckLabel = "standby in lounge";
    let opsState = "idle", opsLabel = "monitoring HQ";
    let cronState = "idle", cronLabel = "scheduled";

    if (t < 3) {
      queued = 6; deckState = "idle"; deckLabel = "recharging in lounge";
    } else if (t < 9) {
      queued = 5; inProg = 1; deckState = "working"; deckLabel = "Build isometric shader";
    } else if (t < 13) {
      queued = 4; inProg = 1; deckState = "working"; deckLabel = "Build isometric shader";
      cronState = "working"; cronLabel = "nightly-sync running";
    } else if (t < 18) {
      queued = 4; inProg = 0; deckState = "waiting_user"; deckLabel = "Needs review @ escalation";
      opsState = "working"; opsLabel = "Reviewing escalation";
      cronState = "error"; cronLabel = "delivery_failed";
    } else if (t < 22) {
      queued = 0; done = 13; deckState = "done"; deckLabel = "Task delivered";
      opsState = "idle"; cronState = "done"; cronLabel = "recovered";
    } else {
      queued = 0; done = 13; deckState = "idle"; deckLabel = "Queue empty — standby";
    }

    const baseInterfaces = (liveData && Array.isArray(liveData.interfaces) && liveData.interfaces.length > 0)
      ? liveData.interfaces
      : [
          { id: "api_server", name: "API Server", kind: "gateway", status: "connected", detail: "preview", route: "/channels" },
          { id: "signal", name: "Signal", kind: "messaging", status: "connected", detail: "preview", route: "/channels" },
          { id: "github", name: "GitHub", kind: "external", status: "connected", detail: "preview", route: "/office-hq" },
          { id: "freellmapi", name: "FreeLLMAPI", kind: "router", status: "connected", detail: "preview", route: "/office-hq" },
          { id: "cron_ticker", name: "CRON Ticker", kind: "scheduler", status: "connected", detail: "preview", route: "/cron" }
        ];

    const baseCrons = (liveData && Array.isArray(liveData.cron_jobs) && liveData.cron_jobs.length > 0)
      ? liveData.cron_jobs.map(function (c, i) {
          if (i === 0) return Object.assign({}, c, { runtime_state: cronState, label: cronLabel, needs_attention: cronState === "error" });
          if (c.runtime_state === "error" && t >= 18) return Object.assign({}, c, { runtime_state: "done", needs_attention: false });
          return c;
        })
      : [{ id: "demo-cron", name: "demo-sync", runtime_state: cronState, cron_state: "scheduled", label: cronLabel, route: "/cron", needs_attention: cronState === "error" }];

    return {
      personas: [
        {
          id: "default", name: "Orchestrator", profile: "default", team: "Platform / Ops", floor: "OPS-01",
          look: { shape: "hex-visor", accessory: "hud-antenna", color: "#33e6f2" },
          runtime_state: opsState, task_status: inProg > 0 ? "in_progress" : "none",
          label: opsLabel, stale: false, route: "/sessions"
        },
        {
          id: "mobile-coder", name: "mobile-coder", profile: "mobile-coder", team: "Deck / Engineering", floor: "DECK-02",
          look: { shape: "circuit-deck", accessory: "mono-jack", color: "#e56bd4" },
          runtime_state: deckState,
          task_status: deckState === "waiting_user" ? "review" : (deckState === "working" ? "in_progress" : "done"),
          label: deckLabel, stale: false, route: "/profiles"
        },
        {
          id: "security-auditor", name: "Security Auditor", profile: "security-auditor", team: "Security / Audit", floor: "SEC-03",
          look: { shape: "radar-node", accessory: "amber-beacon", color: "#ff6b00" },
          runtime_state: (t < 12 ? "working" : (t < 19 ? "waiting_user" : "idle")),
          audit_mode: (t < 5 ? "research" : (t < 12 ? "patrol_internal" : (t < 19 ? "reporting" : "idle"))),
          audit_floor: "L1",
          audit_target: (t >= 5 && t < 19) ? "iface:freellmapi" : null,
          task_status: "none",
          label: (t < 5 ? "Researching Linux/WP CVEs" : (t < 12 ? "Auditing FreeLLMAPI rack" : (t < 19 ? "HIGH: Outdated image tag" : "standby"))),
          stale: false, route: "/profiles"
        }
      ],
      security_audit: {
        mode: (t < 5 ? "research" : (t < 12 ? "patrol_internal" : (t < 19 ? "reporting" : "idle"))),
        current_floor: "L1",
        current_target: (t >= 5 && t < 19) ? "iface:freellmapi" : null,
        summary: (t >= 12 && t < 19) ? "HIGH: Outdated FreeLLMAPI tag" : "",
        flags: (t >= 12 && t < 19)
          ? [{ target: "iface:freellmapi", floor: "L1", severity: "high", title: "Outdated image tag", detail: "PREVIEW simulated flag" }]
          : []
      },
      tasks: {
        counts: {
          triage: 0, todo: Math.max(0, queued - 1), ready: queued > 0 ? 1 : 0,
          in_progress: inProg, review: deckState === "waiting_user" ? 1 : 0,
          blocked: 0, scheduled: 0, done: done
        },
        total: queued + inProg + done + (deckState === "waiting_user" ? 1 : 0)
      },
      interfaces: baseInterfaces,
      cron_jobs: baseCrons
    };
  }

  function IsometricOfficeFloor(props) {
    const liveData = props.data;
    const preview = Boolean(props.preview);
    const activeFloor = props.floor || "L1";
    const onSelect = props.onSelect;
    const onOpenRoute = props.onOpenRoute;
    const onOpenFreeLlm = props.onOpenFreeLlm;
    const selectedId = props.selectedId;

    const canvasRef = useRef(null);
    const dataRef = useRef(liveData);
    const previewRef = useRef(preview);
    const floorRef = useRef(activeFloor);
    const selectedRef = useRef(selectedId);
    const hoveredRef = useRef(null);
    const actorsRef = useRef({});
    const hitTargetsRef = useRef([]);
    const previewStartRef = useRef(performance.now());

    dataRef.current = liveData;
    previewRef.current = preview;
    floorRef.current = activeFloor;
    selectedRef.current = selectedId;

    useEffect(function () {
      if (preview) previewStartRef.current = performance.now();
    }, [preview]);

    useEffect(function () {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;

      let rafId = 0;
      let lastTs = performance.now();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(ISO_W * dpr);
      canvas.height = Math.round(ISO_H * dpr);

      const staticLayer = buildStaticRoomLayer(dpr);
      const basementLayer = buildBasementRoomLayer(dpr);

      // Pre-seed ambient dust motes
      const motes = [];
      for (let i = 0; i < 24; i++) {
        motes.push({
          x: hash2(i, 1) * ISO_W,
          y: hash2(i, 2) * ISO_H,
          sp: 4 + hash2(i, 3) * 8,
          r: 0.9 + hash2(i, 4) * 1.1,
          ph: hash2(i, 5) * Math.PI * 2
        });
      }

      function getOrCreateActor(key, x, y) {
        const map = actorsRef.current;
        if (!map[key]) {
          map[key] = {
            key: key, gx: x, gy: y, waypoints: [], phase: "idle",
            lastDesired: null, pauseTimer: 0, carryingSlate: null,
            bob: Math.random() * Math.PI * 2, facing: 1, doneFlash: 0
          };
        }
        return map[key];
      }

      function setPath(actor, pts) {
        actor.waypoints = pts.slice();
      }

      function moveActor(actor, dt, speed) {
        if (actor.pauseTimer > 0) {
          actor.pauseTimer = Math.max(0, actor.pauseTimer - dt);
          return false;
        }
        if (!actor.waypoints || actor.waypoints.length === 0) return false;
        const target = actor.waypoints[0];
        const dx = target.gx - actor.gx;
        const dy = target.gy - actor.gy;
        const dist = Math.hypot(dx, dy);
        if (dist < 0.06) {
          actor.gx = target.gx;
          actor.gy = target.gy;
          actor.waypoints.shift();
          if (target.onArrive) target.onArrive(actor);
          return actor.waypoints.length > 0;
        }
        const step = Math.min(dist, speed * dt);
        actor.gx += (dx / dist) * step;
        actor.gy += (dy / dist) * step;
        actor.facing = (dx - dy) >= 0 ? 1 : -1;
        return true;
      }

      function renderBasement(t, nowMs) {
        const hitTargets = [];
        const live = dataRef.current || {};
        const isPrev = previewRef.current;
        const rawLlms = Array.isArray(live.llm_servers) && live.llm_servers.length > 0
          ? live.llm_servers
          : [
              { id: "primary-llm", name: "auto (FreeLLMAPI)", provider: "custom", status: "connected", api_calls: 0, tokens: 0, detail: "router ready", route: "/models", primary: true },
              { id: "agy-acp", name: "agy-acp", provider: "agy-acp", status: "connected", api_calls: 0, tokens: 0, detail: "coding engine", route: "/models" }
            ];
        const demoStates = ["working", "healthy", "rate_limited", "quota_exhausted", "broken", "degraded"];
        const demoReasons = {
          working: "active streaming (demo)",
          healthy: "key healthy · 200 OK",
          rate_limited: "active cooldown (45s)",
          quota_exhausted: "pool empty (week/day)",
          broken: "invalid API key",
          degraded: "elevated error rate"
        };
        const llmServers = isPrev
          ? rawLlms.slice(0, 6).map(function (s, idx) {
              const ds = demoStates[idx % demoStates.length];
              return Object.assign({}, s, { status: ds, availability: ds, reason: demoReasons[ds], detail: demoReasons[ds] });
            })
          : rawLlms;

        const logs = isPrev
          ? [
              { id: "p1", level: "ok", source: "llm", message: "auto router: 200 OK (stream active)" },
              { id: "p2", level: "info", source: "riser", message: "Fiber uplink L1 <-> B1 synchronized" },
              { id: "p3", level: "ok", source: "cron", message: "weekly-deps-sync ready" },
              { id: "p4", level: "warn", source: "vault", message: "PREVIEW: high compute load on bay 01" },
              { id: "p5", level: "ok", source: "signal", message: "Home channel reachable" },
              { id: "p6", level: "info", source: "kanban", message: "Task pile synced -> Holo-Board" }
            ]
          : (Array.isArray(live.activity_log) ? live.activity_log : []);
        const sys = live.system_status || {};
        const gw = live.gateway || {};
        const liveSec = live.security_audit || { mode: "idle", current_floor: "L1", flags: [] };
        const b1Flags = isPrev
          ? (llmServers[0] ? [{ target: "llm:" + llmServers[0].id, floor: "B1", severity: "high", title: "CVE check (preview)", detail: "Simulated red alarm" }] : [])
          : (Array.isArray(liveSec.flags) ? liveSec.flags.filter(function (f) { return f.floor === "B1"; }) : []);
        const b1FlagMap = {};
        b1Flags.forEach(function (f) { b1FlagMap[f.target] = f; });

        ctx.save();
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.drawImage(basementLayer, 0, 0);
        ctx.scale(dpr, dpr);

        const drawables = [];

        // Giant LLM Model Mainframes (2 cols x up to 3 rows)
        const llmSlots = [
          { gx: 1.4, gy: 1.8 }, { gx: 3.6, gy: 1.8 },
          { gx: 1.4, gy: 4.3 }, { gx: 3.6, gy: 4.3 },
          { gx: 1.4, gy: 6.8 }, { gx: 3.6, gy: 6.8 }
        ];
        const riserCenter = { gx: 7.75, gy: 5.75 };

        // Floor conduits from LLM bays -> Central Fiber Riser Shaft
        llmServers.slice(0, 6).forEach(function (srv, idx) {
          const sl = llmSlots[idx];
          const col = stateColorHex(srv.status);
          const av = srv.availability || srv.status;
          const hot = av === "working" || av === "healthy" || av === "connected" || av === "rate_limited";
          const pA = iso(sl.gx + 0.7, sl.gy + 1.25, 0.7);
          const pB = iso(6.2, sl.gy + 1.25, 0.7);
          const pC = iso(6.2, riserCenter.gy, 0.7);
          const pD = iso(riserCenter.gx, riserCenter.gy, 0.7);
          ctx.save();
          ctx.strokeStyle = hexToRgba(col, hot ? 0.52 : 0.2);
          ctx.lineWidth = srv.status === "working" ? 2.4 : 1.5;
          ctx.beginPath(); ctx.moveTo(pA.x, pA.y); ctx.lineTo(pB.x, pB.y); ctx.lineTo(pC.x, pC.y); ctx.lineTo(pD.x, pD.y); ctx.stroke();
          if (hot) {
            const speed = srv.status === "working" ? 1.15 : 0.45;
            const u = (t * speed + idx * 0.17) % 1;
            const seg = u * 3;
            let px, py;
            if (seg < 1) { px = pA.x + (pB.x - pA.x) * seg; py = pA.y + (pB.y - pA.y) * seg; }
            else if (seg < 2) { const s = seg - 1; px = pB.x + (pC.x - pB.x) * s; py = pB.y + (pC.y - pB.y) * s; }
            else { const s = seg - 2; px = pC.x + (pD.x - pC.x) * s; py = pC.y + (pD.y - pC.y) * s; }
            ctx.fillStyle = srv.status === "working" ? "#5af2ff" : col;
            ctx.shadowColor = col; ctx.shadowBlur = 9;
            ctx.beginPath(); ctx.arc(px, py, srv.status === "working" ? 3.2 : 2.3, 0, Math.PI * 2); ctx.fill();
          }
          ctx.restore();
        });

        // Draw giant double-height LLM Mainframe towers with live availability visuals
        llmServers.slice(0, 6).forEach(function (srv, idx) {
          const sl = llmSlots[idx];
          const av = srv.availability || srv.status;
          const col = stateColorHex(av);
          const isWork = av === "working";
          const isBroken = av === "broken";
          const isQuota = av === "quota_exhausted";
          const isRate = av === "rate_limited";
          const isDeg = av === "degraded";
          drawables.push({
            depth: sl.gx + sl.gy + 1.4,
            draw: function () {
              drawDropShadow(ctx, sl.gx, sl.gy, 1.35, 1.25, 0.55);
              drawIsoBox(ctx, sl.gx, sl.gy, 1.35, 1.25, 68, {
                top: isBroken ? "#2e171b" : (isWork ? "#1f3242" : (isQuota ? "#241933" : "#1c2430")),
                left: isBroken ? "#1c1014" : "#131b24",
                right: isBroken ? "#140b0e" : "#0d131a",
                stroke: hexToRgba(col, (isWork || isBroken || isRate) ? 0.92 : 0.48),
                edge: isWork ? "#68f2ff" : (isBroken ? "#ff7a8a" : (isQuota ? "#d494ff" : "#445a6e"))
              }, 0);
              // Vertical core energy meter on SE face
              let barPct = 0.45;
              if (isWork) barPct = 0.62 + 0.32 * Math.sin(t * 4.5 + idx);
              else if (isQuota || isBroken) barPct = 0.08;
              else if (isRate) barPct = 0.22 + 0.14 * Math.sin(t * 8 + idx);
              else if (isDeg) barPct = 0.34;
              const bh = 46 * barPct;
              // Empty meter frame
              drawIsoQuad(ctx, [
                [sl.gx + 1.36, sl.gy + 0.4, 8], [sl.gx + 1.36, sl.gy + 0.85, 8],
                [sl.gx + 1.36, sl.gy + 0.85, 54], [sl.gx + 1.36, sl.gy + 0.4, 54]
              ], "rgba(6, 9, 14, 0.85)", hexToRgba(col, 0.32), 0.7);
              drawIsoQuad(ctx, [
                [sl.gx + 1.36, sl.gy + 0.4, 8], [sl.gx + 1.36, sl.gy + 0.85, 8],
                [sl.gx + 1.36, sl.gy + 0.85, 8 + bh], [sl.gx + 1.36, sl.gy + 0.4, 8 + bh]
              ], hexToRgba(col, isWork ? 0.9 : (isBroken ? 0.3 : 0.65)), null, 0);

              // Animated compute blade LEDs on SW face
              for (let r = 0; r < 6; r++) {
                const lp = iso(sl.gx + 0.65, sl.gy + 1.27, 12 + r * 8.5);
                ctx.fillStyle = "#080c12"; ctx.fillRect(lp.x - 13, lp.y - 2, 26, 4.2);
                let lit = false;
                if (isWork) lit = ((Math.floor(t * 7 + r + idx * 2) % 2) === 0);
                else if (isBroken) lit = (r === 0 && (Math.floor(t * 6 + idx) % 2) === 0);
                else if (isRate) lit = ((Math.floor(t * 5 + idx) % 2) === 0) && r < 2;
                else if (isQuota) lit = (r === 0);
                else if (isDeg) lit = ((Math.floor(t * 4 + r + idx) % 3) === 0);
                else lit = ((Math.floor(t * 2 + r + idx) % 4) !== 0);
                ctx.fillStyle = lit ? col : "#1b222c";
                ctx.fillRect(lp.x - 11, lp.y - 1, isWork ? 19 : 13, 2.2);
              }

              const topP = iso(sl.gx + 0.68, sl.gy + 0.62, 74);
              // Broken tower: flashing crimson alarm beacon + rising smoke/spark wisps
              if (isBroken) {
                const bp = iso(sl.gx + 0.68, sl.gy + 0.62, 69);
                ctx.fillStyle = (Math.sin(t * 8 + idx) > 0) ? "#e8485a" : "#701f29";
                ctx.beginPath(); ctx.arc(bp.x, bp.y, 4.8, 0, Math.PI * 2); ctx.fill();
                for (let sm = 0; sm < 3; sm++) {
                  const sy = (t * 16 + sm * 11 + idx * 3) % 28;
                  const sx = bp.x + Math.sin(t * 2.4 + sm + idx) * 5;
                  ctx.fillStyle = "rgba(155, 145, 165, " + (0.36 - sy / 85).toFixed(2) + ")";
                  ctx.beginPath(); ctx.arc(sx, bp.y - 4 - sy, 3.2 + sy * 0.14, 0, Math.PI * 2); ctx.fill();
                }
              }

              // Short crisp availability tag on tower crown
              const avTag = isBroken ? "BROKEN" : (isRate ? "RATE LIMIT" : (isQuota ? "QUOTA OUT" : (isDeg ? "DEGRADED" : null)));
              if (avTag) {
                drawBubble(ctx, topP.x, topP.y - 6, srv.name.slice(0, 12), avTag, col, isBroken || isRate || hoveredRef.current === "llm:" + srv.id);
              } else {
                ctx.save();
                ctx.font = "700 8px ui-monospace, monospace";
                ctx.fillStyle = hexToRgba(col, 0.95);
                ctx.textAlign = "center";
                ctx.fillText(srv.name.slice(0, 14), topP.x, topP.y);
                ctx.restore();
              }

              const isFreeLlm = srv.provider !== "agy-acp";
              const flPrimary = isFreeLlm ? (srv.id === "primary-llm" ? "/models/chat" : "/keys") : null;
              const flSecondary = isFreeLlm ? (flPrimary === "/keys" ? "/models/chat" : "/keys") : null;
              hitTargets.push({
                id: "llm:" + srv.id, x: topP.x, y: topP.y + 34, r: 30,
                box: { x1: topP.x - 42, y1: topP.y - 18, x2: topP.x + 42, y2: topP.y + 80 },
                entity: {
                  id: "llm:" + srv.id, name: srv.name, type: "llm",
                  status: av,
                  label: srv.provider + " · " + (srv.reason || srv.detail || av) + (srv.cooldown_until ? " · cd " + fmtRel(srv.cooldown_until) : "") + (srv.reset_at ? " · reset " + fmtShortTime(srv.reset_at) : ""),
                  route: "/models",
                  freellmPath: flPrimary,
                  freellmSecondaryPath: flSecondary
                }
              });
              const b1Flag = b1FlagMap["llm:" + srv.id] || b1FlagMap["llm:" + srv.provider];
              if (b1Flag) {
                drawSecurityFlag(ctx, sl.gx + 0.68, sl.gy + 0.62, 72, b1Flag, t);
              } else if (!avTag && (hoveredRef.current === "llm:" + srv.id || selectedRef.current === "llm:" + srv.id)) {
                drawBubble(ctx, topP.x, topP.y - 8, srv.name, isFreeLlm ? (av + " · FreeLLM :3001" + flPrimary) : (av + " · " + srv.provider), col, true);
              }
            }
          });
        });

        // Central FIBER RISER SHAFT (connects B1 -> L1 above!)
        drawables.push({
          depth: riserCenter.gx + riserCenter.gy + 0.6,
          draw: function () {
            drawIsoRing(ctx, riserCenter.gx, riserCenter.gy, 1.45, "rgba(79, 224, 160, 0.48)", 1.6, "rgba(51, 230, 242, 0.08)");
            // Glass vertical shaft frame
            drawIsoBox(ctx, riserCenter.gx - 0.6, riserCenter.gy - 0.6, 1.2, 1.2, 128, {
              top: "rgba(51, 230, 242, 0.14)", left: "rgba(51, 230, 242, 0.07)", right: "rgba(79, 224, 160, 0.07)",
              stroke: "rgba(79, 224, 160, 0.52)"
            }, 0);
            // Glowing fiber strands shooting upward to L1
            [-0.25, 0, 0.25].forEach(function (ox, si) {
              const b = iso(riserCenter.gx + ox, riserCenter.gy, 0);
              const tp = iso(riserCenter.gx + ox, riserCenter.gy, 128);
              ctx.strokeStyle = si === 1 ? "rgba(79, 224, 160, 0.55)" : "rgba(51, 230, 242, 0.45)";
              ctx.lineWidth = 1.6;
              ctx.beginPath(); ctx.moveTo(b.x, b.y); ctx.lineTo(tp.x, tp.y); ctx.stroke();
              const u = (t * (0.9 + si * 0.22) + si * 0.3) % 1;
              const py = b.y - u * 128;
              ctx.fillStyle = si === 1 ? "#4fe0a0" : "#5af2ff";
              ctx.shadowColor = ctx.fillStyle; ctx.shadowBlur = 10;
              ctx.beginPath(); ctx.arc(b.x, py, 3.0, 0, Math.PI * 2); ctx.fill();
              ctx.shadowBlur = 0;
            });
            const lb = iso(riserCenter.gx, riserCenter.gy, 134);
            drawBubble(ctx, lb.x, lb.y, "UPLINK -> L1", null, "#4fe0a0", false);
          }
        });

        // Towering LOG & TELEMETRY MAINFRAME (Right Bay)
        const hasErrLog = logs.some(function (e) { return e.level === "error"; }) || Number(sys.recent_errors || 0) > 0;
        drawables.push({
          depth: 12.2 + 4.4,
          draw: function () {
            drawDropShadow(ctx, 10.6, 2.2, 3.6, 1.8, 0.58);
            drawIsoBox(ctx, 10.6, 2.2, 3.6, 1.8, 78, {
              top: "#1e2734", left: "#131a24", right: "#0d121a",
              stroke: hasErrLog ? "#e8485a" : "#e56bd4", edge: hasErrLog ? "#ff8090" : "#f29ae6"
            }, 0);
            const logActive = hoveredRef.current === "log-server" || selectedRef.current === "log-server";
            // Wide holographic scrolling Matrix log screen on SW face
            drawIsoQuad(ctx, [[10.75, 4.02, 14], [14.05, 4.02, 14], [14.05, 4.02, 66], [10.75, 4.02, 66]],
              "rgba(8, 14, 22, 0.94)",
              hasErrLog ? (logActive ? "#ff6b7d" : "#e8485a") : (logActive ? "#5af2ff" : "#33e6f2"),
              logActive ? 1.8 : 1.2);

            const scrBL = iso(10.82, 4.03, 18);
            const scrBR = iso(13.98, 4.03, 18);
            ctx.save();
            // Render live scrolling log lines onto screen plane using isometric skew
            const screenH = 44;
            const visibleLines = logs.slice(0, 7);
            const scrollOff = (t * 6) % 7;
            visibleLines.forEach(function (entry, li) {
              const frac = (li * 6.2 + scrollOff) / screenH;
              if (frac > 1) return;
              const zLine = 61 - li * 6.5;
              const lp = iso(10.88, 4.03, zLine);
              const lCol = entry.level === "error" ? "#e8485a" : (entry.level === "warn" ? "#f08a24" : (entry.level === "ok" ? "#4fe0a0" : "#33e6f2"));
              ctx.fillStyle = lCol;
              ctx.font = "600 6.5px ui-monospace, monospace";
              ctx.textAlign = "left";
              ctx.save();
              ctx.translate(lp.x, lp.y);
              ctx.rotate(Math.atan2(scrBR.y - scrBL.y, scrBR.x - scrBL.x));
              const txt = (entry.source || "log") + ": " + String(entry.message || "").slice(0, 26);
              ctx.fillText(txt, 0, 0);
              ctx.restore();
            });
            ctx.restore();

            // Alert beacon atop LOG Server
            const bp = iso(12.4, 3.1, 82);
            const pL = iso(10.6, 4.0, 0);
            const pR = iso(14.2, 2.2, 0);
            const pB = iso(14.2, 4.0, 0);
            ctx.fillStyle = hasErrLog ? (Math.sin(t * 7) > 0 ? "#e8485a" : "#f08a24") : "#4fe0a0";
            ctx.beginPath(); ctx.arc(bp.x, bp.y, hasErrLog ? 5 : 3.5, 0, Math.PI * 2); ctx.fill();
            if (b1FlagMap["log-server"]) {
              drawSecurityFlag(ctx, 12.4, 3.1, 82, b1FlagMap["log-server"], t);
            } else {
              drawBubble(ctx, bp.x, bp.y - 8, "LOG SERVER", logActive ? (logs.length + " events · /logs") : (logs.length + " events"), hasErrLog ? "#e8485a" : "#e56bd4", logActive);
            }

            hitTargets.push({
              id: "log-server", x: bp.x, y: bp.y + 44, r: 78,
              box: { x1: pL.x - 8, y1: bp.y - 34, x2: pR.x + 8, y2: pB.y + 8 },
              entity: {
                id: "log-server", name: "LOG & Telemetry Mainframe", type: "log",
                status: hasErrLog ? "error" : "connected",
                label: (sys.recent_warnings || 0) + " warns · " + (sys.recent_errors || 0) + " errors (tail 50)",
                route: "/logs"
              }
            });
          }
        });

        // SYSTEM & UPDATES Console (South-East bay)
        drawables.push({
          depth: 12.2 + 9.2,
          draw: function () {
            drawDropShadow(ctx, 11.2, 8.6, 2.2, 1.0, 0.45);
            drawIsoBox(ctx, 11.2, 8.6, 2.2, 1.0, 18, {
              top: "#26303d", left: "#19202a", right: "#11161f", stroke: "#f08a24", edge: "#ffb054"
            }, 0);
            const upCnt = Number(sys.updates_available || 0);
            const p = iso(12.3, 9.1, 28);
            const sysActive = hoveredRef.current === "sys-console" || selectedRef.current === "sys-console";
            drawBubble(ctx, p.x, p.y, "GW v" + (gw.version || "?"), upCnt > 0 ? (upCnt + " updates") : "up to date", upCnt > 0 ? "#f08a24" : "#4fe0a0", sysActive);
            hitTargets.push({
              id: "sys-console", x: p.x, y: p.y + 8, r: 44,
              box: { x1: p.x - 58, y1: p.y - 26, x2: p.x + 58, y2: p.y + 42 },
              entity: {
                id: "sys-console", name: "System & Updates Console", type: "system",
                status: upCnt > 0 ? "degraded" : "connected",
                label: "GW v" + (gw.version || "?") + " · " + (upCnt > 0 ? (upCnt + " plugin updates") : "up to date"),
                route: "/logs"
              }
            });
          }
        });

        // Patrolling B1 Maintenance Rigger Drone
        const patrolPts = [
          { gx: 5.5, gy: 3.1 },
          { gx: 9.2, gy: 3.1 },
          { gx: 12.2, gy: 6.2 },
          { gx: 9.2, gy: 8.4 },
          { gx: 5.5, gy: 8.4 }
        ];
        const segFloat = (t * 0.28) % patrolPts.length;
        const pIdx = Math.floor(segFloat);
        const pNext = (pIdx + 1) % patrolPts.length;
        const pf = segFloat - pIdx;
        const dx = patrolPts[pIdx].gx + (patrolPts[pNext].gx - patrolPts[pIdx].gx) * pf;
        const dy = patrolPts[pIdx].gy + (patrolPts[pNext].gy - patrolPts[pIdx].gy) * pf;
        drawables.push({
          depth: dx + dy + 0.5,
          draw: function () {
            const foot = iso(dx, dy, 0);
            const bob = 14 + Math.sin(t * 4.5) * 3;
            drawTacticalRing(ctx, dx, dy, "#33e6f2", 0.9, t, true);
            ctx.fillStyle = "rgba(51, 230, 242, 0.14)";
            ctx.beginPath(); ctx.moveTo(foot.x, foot.y - bob - 3); ctx.lineTo(foot.x - 14, foot.y + 3); ctx.lineTo(foot.x + 14, foot.y + 3); ctx.closePath(); ctx.fill();
            ctx.fillStyle = "#202a36"; ctx.strokeStyle = "#33e6f2"; ctx.lineWidth = 1.6;
            ctx.beginPath();
            ctx.moveTo(foot.x, foot.y - bob - 15); ctx.lineTo(foot.x + 12, foot.y - bob - 8);
            ctx.lineTo(foot.x + 7, foot.y - bob - 2); ctx.lineTo(foot.x - 7, foot.y - bob - 2);
            ctx.lineTo(foot.x - 12, foot.y - bob - 8); ctx.closePath();
            ctx.fill(); ctx.stroke();
            ctx.fillStyle = "#4fe0a0";
            ctx.beginPath(); ctx.arc(foot.x, foot.y - bob - 8, 2.8, 0, Math.PI * 2); ctx.fill();
            ctx.save(); ctx.font = "600 8px ui-monospace, monospace"; ctx.fillStyle = "#9adbe6"; ctx.textAlign = "center";
            ctx.fillText("SYS-DRONE", foot.x, foot.y - bob - 21); ctx.restore();
          }
        });

        if (isPrev || (liveSec.mode === "patrol_internal" && liveSec.current_floor === "B1")) {
          const ap = [
            { gx: 2.8, gy: 5.5 }, { gx: 6.1, gy: 5.5 }, { gx: 9.8, gy: 5.5 },
            { gx: 10.2, gy: 7.4 }, { gx: 6.1, gy: 8.2 }, { gx: 2.8, gy: 8.2 }
          ];
          const sf = (t * 0.32) % ap.length;
          const ai = Math.floor(sf), an = (ai + 1) % ap.length, af = sf - ai;
          const ax = ap[ai].gx + (ap[an].gx - ap[ai].gx) * af;
          const ay = ap[ai].gy + (ap[an].gy - ap[ai].gy) * af;
          drawables.push({
            depth: ax + ay + 0.55,
            draw: function () {
              const foot = iso(ax, ay, 0);
              drawTacticalRing(ctx, ax, ay, "#ff6b00", 1.0, t, true);
              const scAng = Math.sin(t * 2.5) * 0.5;
              ctx.save();
              ctx.fillStyle = "rgba(255, 107, 0, 0.16)";
              ctx.beginPath();
              ctx.moveTo(foot.x, foot.y - 24);
              ctx.lineTo(foot.x - 28 + scAng * 18, foot.y + 8);
              ctx.lineTo(foot.x + 12 + scAng * 18, foot.y + 8);
              ctx.closePath(); ctx.fill();
              ctx.restore();
              ctx.fillStyle = "#261c18"; ctx.strokeStyle = "#ff6b00"; ctx.lineWidth = 1.6;
              ctx.beginPath(); ctx.moveTo(foot.x - 8, foot.y - 25); ctx.lineTo(foot.x + 8, foot.y - 25); ctx.lineTo(foot.x + 8, foot.y - 8); ctx.lineTo(foot.x - 8, foot.y - 8); ctx.closePath(); ctx.fill(); ctx.stroke();
              ctx.fillStyle = "#12151c"; ctx.beginPath(); ctx.arc(foot.x, foot.y - 31, 6.8, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
              ctx.fillStyle = "#ff6b00"; ctx.fillRect(foot.x - 4, foot.y - 32.5, 8, 2.5);
              const auditorName = ((Array.isArray(live.personas) && (live.personas.find(function (p) { return p.id === "security-auditor"; }) || {}).name) || "Auditor").split(" ")[0];
              drawBubble(ctx, foot.x, foot.y - 46, auditorName, "auditing B1", "#ff6b00", true);
            }
          });
        }

        drawables.sort(function (a, b) { return a.depth - b.depth; });
        drawables.forEach(function (d) { d.draw(); });

        // Noir vignette
        const vig = ctx.createRadialGradient(ISO_W * 0.5, ISO_H * 0.48, ISO_W * 0.28, ISO_W * 0.5, ISO_H * 0.5, ISO_W * 0.62);
        vig.addColorStop(0, "rgba(0,0,0,0)"); vig.addColorStop(1, "rgba(2,4,8,0.55)");
        ctx.fillStyle = vig; ctx.fillRect(0, 0, ISO_W, ISO_H);

        hitTargetsRef.current = hitTargets;
        ctx.restore();
      }

      function render(nowMs) {
        const dt = Math.min(0.05, Math.max(0.001, (nowMs - lastTs) / 1000));
        lastTs = nowMs;
        const t = nowMs / 1000;
        if (floorRef.current === "B1") {
          renderBasement(t, nowMs);
          rafId = window.requestAnimationFrame(render);
          return;
        }
        const hitTargets = [];

        const scene = previewRef.current
          ? buildPreviewData(dataRef.current, (nowMs - previewStartRef.current) / 1000)
          : (dataRef.current || {});

        const personas = Array.isArray(scene.personas) ? scene.personas : [];
        const interfaces = Array.isArray(scene.interfaces) ? scene.interfaces : [];
        const cronJobs = Array.isArray(scene.cron_jobs) ? scene.cron_jobs : [];
        const counts = (scene.tasks && scene.tasks.counts) || {};
        const queuedCount = (counts.triage || 0) + (counts.todo || 0) + (counts.ready || 0);
        const inProgressCount = (counts.running || 0) + (counts.in_progress || 0);
        const reviewBlockedCount = (counts.review || 0) + (counts.blocked || 0);
        const doneCount = counts.done || 0;

        const escalatedPersonas = personas.filter(function (p) {
          return p.runtime_state === "waiting_user" || p.runtime_state === "error" ||
            p.task_status === "blocked" || p.task_status === "review";
        });
        const escalatedCrons = cronJobs.filter(function (j) {
          return j.runtime_state === "error" || j.runtime_state === "waiting_user";
        });
        const secAudit = scene.security_audit || { mode: "idle", current_floor: "L1", flags: [] };
        const l1Flags = Array.isArray(secAudit.flags) ? secAudit.flags.filter(function (f) { return !f.floor || f.floor === "L1"; }) : [];
        const l1FlagMap = {};
        l1Flags.forEach(function (f) { l1FlagMap[f.target] = f; });
        const hasSecReport = secAudit.mode === "reporting" || l1Flags.some(function (f) { return f.severity === "critical" || f.severity === "high"; });
        const hasEscalation = escalatedPersonas.length > 0 || escalatedCrons.length > 0 || hasSecReport;

        ctx.save();
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.drawImage(staticLayer, 0, 0);
        ctx.scale(dpr, dpr);

        // Animated rain streaks down West high-rise windows
        const winSpans = [[1.1, 3.8], [4.4, 7.6], [8.2, 10.9]];
        winSpans.forEach(function (span, sIdx) {
          const y0 = span[0], y1 = span[1];
          const pBL = iso(0.02, y0, 18), pBR = iso(0.02, y1, 18);
          const pTR = iso(0.02, y1, 64), pTL = iso(0.02, y0, 64);
          ctx.save();
          ctx.beginPath();
          ctx.moveTo(pBL.x, pBL.y); ctx.lineTo(pBR.x, pBR.y); ctx.lineTo(pTR.x, pTR.y); ctx.lineTo(pTL.x, pTL.y);
          ctx.closePath();
          ctx.clip();
          ctx.strokeStyle = "rgba(175, 225, 245, 0.30)";
          ctx.lineWidth = 0.9;
          for (let r = 0; r < 14; r++) {
            const frac = (hash2(r + sIdx * 20, 9));
            const ry = y0 + frac * (y1 - y0);
            const rz = 64 - ((t * (28 + (r % 5) * 8) + r * 11) % 48);
            const rp0 = iso(0.02, ry, rz);
            const rp1 = iso(0.02, ry + 0.08, rz - 7);
            ctx.beginPath(); ctx.moveTo(rp0.x, rp0.y); ctx.lineTo(rp1.x, rp1.y); ctx.stroke();
          }
          ctx.restore();
        });

        // Under-floor fiber conduits beneath metallic grating + animated packets
        interfaces.slice(0, 5).forEach(function (iface, idx) {
          const rx = RACK_SLOTS[idx];
          const ok = iface.status === "connected";
          const col = stateColorHex(iface.status);
          const pA = iso(rx + 0.35, 1.3, 0.7);
          const pB = iso(rx + 0.35, 2.75, 0.7);
          const pC = iso(2.9, 2.75, 0.7);
          const pD = iso(2.9, 4.3, 0.7);
          ctx.save();
          ctx.strokeStyle = hexToRgba(col, ok ? 0.5 : 0.24);
          ctx.lineWidth = ok ? 2.0 : 1.1;
          ctx.beginPath();
          ctx.moveTo(pA.x, pA.y); ctx.lineTo(pB.x, pB.y); ctx.lineTo(pC.x, pC.y); ctx.lineTo(pD.x, pD.y);
          ctx.stroke();

          if (ok) {
            const u = (t * 0.62 + idx * 0.19) % 1;
            const seg = u * 3;
            let px, py;
            if (seg < 1) { px = pA.x + (pB.x - pA.x) * seg; py = pA.y + (pB.y - pA.y) * seg; }
            else if (seg < 2) { const s = seg - 1; px = pB.x + (pC.x - pB.x) * s; py = pB.y + (pC.y - pB.y) * s; }
            else { const s = seg - 2; px = pC.x + (pD.x - pC.x) * s; py = pC.y + (pD.y - pC.y) * s; }
            ctx.fillStyle = "#5af2ff";
            ctx.shadowColor = "#33e6f2";
            ctx.shadowBlur = 9;
            ctx.beginPath(); ctx.arc(px, py, 2.6, 0, Math.PI * 2); ctx.fill();
          }
          if (hasSecReport && iface.id === "signal") {
            const su = (t * 1.45) % 1;
            const sseg = (1 - su) * 3;
            let spx, spy;
            if (sseg < 1) { spx = pA.x + (pB.x - pA.x) * sseg; spy = pA.y + (pB.y - pA.y) * sseg; }
            else if (sseg < 2) { const s = sseg - 1; spx = pB.x + (pC.x - pB.x) * s; spy = pB.y + (pC.y - pB.y) * s; }
            else { const s = sseg - 2; spx = pC.x + (pD.x - pC.x) * s; spy = pC.y + (pD.y - pC.y) * s; }
            ctx.fillStyle = "#ff2a44";
            ctx.shadowColor = "#ff2a44";
            ctx.shadowBlur = 12;
            ctx.beginPath(); ctx.arc(spx, spy, 4.2, 0, Math.PI * 2); ctx.fill();
          }
          ctx.restore();
        });

        // Dynamic light wash from SOYKAF vending machine (warm amber pool in Lounge)
        (function drawSoykafPool() {
          const sp = iso(1.75, 10.0, 0.5);
          const flicker = 0.17 + 0.04 * Math.sin(t * 9.0);
          const rg = ctx.createRadialGradient(sp.x, sp.y, 4, sp.x, sp.y, 76);
          rg.addColorStop(0, "rgba(240, 145, 45, " + flicker.toFixed(3) + ")");
          rg.addColorStop(1, "rgba(240, 145, 45, 0)");
          ctx.fillStyle = rg;
          ctx.beginPath(); ctx.ellipse(sp.x, sp.y, 76, 38, 0, 0, Math.PI * 2); ctx.fill();
        })();

        // Dynamic emergency wash at Escalation Checkpoint when active
        if (hasEscalation) {
          const ep = iso(ESC_DESK.gx + 0.45, ESC_DESK.gy + 0.45, 0.6);
          const pulse = 0.20 + 0.16 * Math.sin(t * 5.2);
          const rg = ctx.createRadialGradient(ep.x, ep.y, 6, ep.x, ep.y, 92);
          rg.addColorStop(0, "rgba(240, 105, 55, " + pulse.toFixed(3) + ")");
          rg.addColorStop(1, "rgba(232, 72, 90, 0)");
          ctx.fillStyle = rg;
          ctx.beginPath(); ctx.ellipse(ep.x, ep.y, 92, 46, 0, 0, Math.PI * 2); ctx.fill();
          drawIsoRing(ctx, ESC_DESK.gx + 0.5, ESC_DESK.gy + 0.5, 1.38 + 0.08 * Math.sin(t * 5.2),
            "rgba(240, 138, 36, " + (0.45 + 0.4 * Math.sin(t * 5.2)).toFixed(2) + ")", 2.0, null);
        }

        // Queue status floor ring
        if (queuedCount >= 5) {
          const pFull = 0.5 + 0.4 * Math.sin(t * 4.5);
          drawIsoRing(ctx, TASK_PILE.gx + 0.48, TASK_PILE.gy + 0.48, 1.18,
            "rgba(240, 138, 36, " + pFull.toFixed(2) + ")", 2.0, "rgba(240, 138, 36, 0.10)");
        } else if (queuedCount === 0) {
          drawIsoRing(ctx, TASK_PILE.gx + 0.48, TASK_PILE.gy + 0.48, 0.96,
            "rgba(51, 230, 242, 0.34)", 1.2, "rgba(51, 230, 242, 0.05)");
        }

        // Towering Corporate Operations Kanban Wall Display (North-East wall)
        (function drawKanbanWall() {
          drawIsoQuad(ctx, [[11.3, 0.06, 16], [15.0, 0.06, 16], [15.0, 0.06, 62], [11.3, 0.06, 62]], "rgba(10, 16, 24, 0.95)", "#4c6278", 1.8);
          drawIsoQuad(ctx, [[11.42, 0.08, 18], [14.88, 0.08, 18], [14.88, 0.08, 59], [11.42, 0.08, 59]], "rgba(12, 24, 34, 0.92)", "#33e6f2", 0.9);
          const bars = [
            { label: "Q", val: queuedCount, col: queuedCount >= 5 ? "#f08a24" : "#33e6f2" },
            { label: "RUN", val: inProgressCount, col: "#e56bd4" },
            { label: "REV", val: reviewBlockedCount, col: "#f08a24" },
            { label: "OK", val: doneCount, col: "#4fe0a0" }
          ];
          const maxV = Math.max(5, queuedCount, inProgressCount, reviewBlockedCount, doneCount);
          bars.forEach(function (bar, i) {
            const gx = 11.78 + i * 0.8;
            const frac = Math.min(1, bar.val / maxV);
            const hPx = Math.max(4, frac * 26);
            drawIsoQuad(ctx, [[gx, 0.1, 21], [gx + 0.48, 0.1, 21], [gx + 0.48, 0.1, 21 + hPx], [gx, 0.1, 21 + hPx]], bar.col, "#0c1118", 0.6);
            const lbl = iso(gx + 0.24, 0.1, 25 + hPx);
            ctx.save();
            ctx.font = "700 8px ui-monospace, monospace";
            ctx.fillStyle = "#e4ebf5";
            ctx.textAlign = "center";
            ctx.fillText(bar.label + ":" + bar.val, lbl.x, lbl.y);
            ctx.restore();
          });
        })();

        // Depth-sorted props & actors
        const drawables = [];

        // Smoked-glass & chrome cubicle partitions (Shadowrun corporate interior feel)
        drawables.push({
          depth: 4.5 + 3.0,
          draw: function () { drawGlassPartition(ctx, 4.45, 3.0, 4.45, 4.6, 36); }
        });
        drawables.push({
          depth: 7.1 + 4.9,
          draw: function () { drawGlassPartition(ctx, 7.1, 4.85, 11.5, 4.85, 30, "rgba(130, 120, 200, 0.08)"); }
        });
        drawables.push({
          depth: 12.9 + 7.2,
          draw: function () { drawGlassPartition(ctx, 12.95, 4.4, 12.95, 10.6, 32, "rgba(70, 200, 165, 0.08)"); }
        });

        // Grid Links Mainframe Server Cabinets (North wall)
        interfaces.slice(0, 5).forEach(function (iface, idx) {
          const rx = RACK_SLOTS[idx];
          const col = stateColorHex(iface.status);
          drawables.push({
            depth: rx + 0.85,
            draw: function () {
              drawDropShadow(ctx, rx, 0.3, 0.78, 0.75, 0.45);
              drawIsoBox(ctx, rx, 0.3, 0.78, 0.75, 52, {
                top: "#293242", left: "#1c222e", right: "#121620", stroke: "#0c0f15", edge: "#4e6078"
              }, 0);
              // Perforated front grille + animated LED strips
              for (let r = 0; r < 5; r++) {
                const slotP = iso(rx + 0.39, 1.07, 10 + r * 8.5);
                ctx.fillStyle = "#0e1218";
                ctx.fillRect(slotP.x - 9, slotP.y - 2, 18, 4);
                const blink = (iface.status === "error" || iface.status === "offline")
                  ? ((Math.floor(t * 4 + idx) % 2) === 0)
                  : ((Math.floor(t * 3 + r + idx) % 3) !== 0);
                ctx.fillStyle = blink ? col : "#242c3a";
                ctx.fillRect(slotP.x - 7, slotP.y - 1, 11, 2);
                ctx.fillStyle = okLedColor(iface.status, r, t);
                ctx.fillRect(slotP.x + 6, slotP.y - 1, 2, 2);
              }
              const topP = iso(rx + 0.39, 0.65, 58);
              hitTargets.push({
                id: "iface:" + iface.id, x: topP.x, y: topP.y + 18, r: 22,
                entity: iface.id === "freellmapi"
                  ? {
                      id: "iface:" + iface.id, name: iface.name, type: "interface",
                      status: iface.status, label: iface.detail || "",
                      route: null, freellmPath: "/models/chat", freellmSecondaryPath: "/keys"
                    }
                  : {
                      id: "iface:" + iface.id, name: iface.name, type: "interface",
                      status: iface.status, label: iface.detail || "", route: iface.route || "/channels"
                    }
              });
              if (l1FlagMap["iface:" + iface.id]) {
                drawSecurityFlag(ctx, rx + 0.39, 0.65, 56, l1FlagMap["iface:" + iface.id], t);
              } else if (hoveredRef.current === "iface:" + iface.id || selectedRef.current === "iface:" + iface.id) {
                drawBubble(ctx, topP.x, topP.y - 4, iface.name, iface.status, col, true);
              } else {
                ctx.save();
                ctx.font = "600 8px ui-monospace, monospace";
                ctx.fillStyle = hexToRgba(col, 0.9);
                ctx.textAlign = "center";
                ctx.fillText(iface.name.split(" ")[0], topP.x, topP.y + 1);
                ctx.restore();
              }
            }
          });
        });

        function okLedColor(status, r, now) {
          if (status === "connected") return (Math.floor(now * 2 + r) % 2 === 0) ? "#4fe0a0" : "#33e6f2";
          if (status === "degraded" || status === "retrying") return "#f08a24";
          return "#e8485a";
        }

        // Physical Task Queue Cart ("The Pile")
        drawables.push({
          depth: TASK_PILE.gx + TASK_PILE.gy + 0.55,
          draw: function () {
            drawDropShadow(ctx, TASK_PILE.gx, TASK_PILE.gy, 0.98, 0.98, 0.45);
            // Industrial steel transfer cart
            drawIsoBox(ctx, TASK_PILE.gx, TASK_PILE.gy, 0.98, 0.98, 9, {
              top: queuedCount === 0 ? "#182834" : (queuedCount >= 5 ? "#3b2418" : "#222a38"),
              left: "#191f2a", right: "#12161f",
              stroke: queuedCount >= 5 ? "#f08a24" : "#4f647a", edge: "#7b93ab"
            }, 0);
            const stackN = Math.min(10, queuedCount);
            for (let i = 0; i < stackN; i++) {
              const jx = (i % 2 === 0) ? 0.03 : -0.03;
              const sc = (i === stackN - 1 && queuedCount >= 5) ? "#f08a24" : (i % 2 === 0 ? "#33e6f2" : "#e56bd4");
              drawIsoBox(ctx, TASK_PILE.gx + 0.16 + jx, TASK_PILE.gy + 0.16, 0.66, 0.66, 4.2, {
                top: sc, left: hexToRgba(sc, 0.72), right: hexToRgba(sc, 0.44), stroke: "#11151d"
              }, 9 + i * 4.5);
            }
            const topP = iso(TASK_PILE.gx + 0.49, TASK_PILE.gy + 0.49, 14 + stackN * 4.5);
            hitTargets.push({
              id: "task-queue", x: topP.x, y: topP.y + 10, r: 28,
              entity: {
                id: "task-queue", name: "Task Queue Pile", type: "queue",
                status: queuedCount === 0 ? "empty" : (queuedCount >= 5 ? "full" : "queued"),
                label: queuedCount + " queued · " + inProgressCount + " in_progress · " + doneCount + " done",
                route: "/kanban"
              }
            });
            const badge = queuedCount === 0 ? "EMPTY QUEUE" : (queuedCount >= 5 ? "FULL (" + queuedCount + ")" : "QUEUE: " + queuedCount);
            if (l1FlagMap["task-queue"]) {
              drawSecurityFlag(ctx, TASK_PILE.gx + 0.49, TASK_PILE.gy + 0.49, 14 + stackN * 4.5, l1FlagMap["task-queue"], t);
            } else {
              drawBubble(ctx, topP.x, topP.y - 6, badge, null, queuedCount >= 5 ? "#f08a24" : "#33e6f2", queuedCount >= 5 || hoveredRef.current === "task-queue");
            }
          }
        });

        // Done Archive Tray
        drawables.push({
          depth: DONE_TRAY.gx + DONE_TRAY.gy + 0.55,
          draw: function () {
            drawDropShadow(ctx, DONE_TRAY.gx, DONE_TRAY.gy, 0.92, 0.92, 0.42);
            drawIsoBox(ctx, DONE_TRAY.gx, DONE_TRAY.gy, 0.92, 0.92, 9, {
              top: "#162b26", left: "#11201d", right: "#0c1614", stroke: "#4fe0a0", edge: "#7ff0be"
            }, 0);
            const doneStack = Math.min(8, doneCount);
            for (let i = 0; i < doneStack; i++) {
              drawIsoBox(ctx, DONE_TRAY.gx + 0.15, DONE_TRAY.gy + 0.15, 0.62, 0.62, 3.8, {
                top: "#4fe0a0", left: "rgba(79,224,160,0.68)", right: "rgba(79,224,160,0.42)", stroke: "#101614"
              }, 9 + i * 4.1);
            }
            const topP = iso(DONE_TRAY.gx + 0.46, DONE_TRAY.gy + 0.46, 14 + doneStack * 4.1);
            ctx.save();
            ctx.font = "700 9px ui-monospace, monospace";
            ctx.fillStyle = "#4fe0a0";
            ctx.textAlign = "center";
            ctx.fillText("DONE: " + doneCount, topP.x, topP.y - 4);
            ctx.restore();
          }
        });

        // Break / Safehouse Lounge: worn leather corp sofa, SOYKAF vending machine, table, fern
        drawables.push({
          depth: 10.6,
          draw: function () {
            // Worn dark leather corp sofa
            drawDropShadow(ctx, 1.85, 8.2, 2.0, 0.72, 0.44);
            drawIsoBox(ctx, 1.85, 8.2, 2.0, 0.72, 10, {
              top: "#332a2c", left: "#241d20", right: "#181316", stroke: "#0e0b0d", edge: "#524347"
            }, 0);
            // Sofa backrest
            drawIsoBox(ctx, 1.85, 8.2, 2.0, 0.22, 18, {
              top: "#3d3235", left: "#2b2225", right: "#1c1618", stroke: "#0e0b0d"
            }, 0);
            // Low smoked-glass coffee table
            drawDropShadow(ctx, 2.25, 9.2, 1.15, 0.65, 0.35);
            drawIsoBox(ctx, 2.25, 9.2, 1.15, 0.65, 6, {
              top: "rgba(95, 165, 185, 0.32)", left: "#1c242e", right: "#141a22", stroke: "#4c6278"
            }, 2);
            // SOYKAF Vending Machine (iconic Shadowrun prop!)
            drawDropShadow(ctx, 0.9, 9.5, 0.72, 0.78, 0.5);
            drawIsoBox(ctx, 0.9, 9.5, 0.72, 0.78, 38, {
              top: "#2d282e", left: "#221e24", right: "#161318", stroke: "#0c0a0d", edge: "#5a4d5c"
            }, 0);
            // Glowing SOYKAF front display panel
            drawIsoQuad(ctx, [[1.63, 9.58, 12], [1.63, 10.18, 12], [1.63, 10.18, 32], [1.63, 9.58, 32]], "rgba(240, 145, 45, 0.85)", "#24160b", 0.9);
            const sk = iso(1.64, 9.88, 22);
            ctx.save();
            ctx.font = "800 6px ui-monospace, monospace";
            ctx.fillStyle = "#1a1109";
            ctx.textAlign = "center";
            ctx.fillText("SOYKAF", sk.x, sk.y);
            ctx.restore();
            // Steam dots
            for (let s = 0; s < 3; s++) {
              const sy = (t * 12 + s * 8) % 20;
              const sp = iso(1.26, 9.88, 39 + sy);
              ctx.fillStyle = "rgba(235, 225, 210, " + (0.36 - sy / 60).toFixed(2) + ")";
              ctx.beginPath(); ctx.arc(sp.x + Math.sin(t * 2 + s) * 2, sp.y, 1.8, 0, Math.PI * 2); ctx.fill();
            }
            // Potted corporate fern
            drawDropShadow(ctx, 4.95, 9.7, 0.55, 0.55, 0.4);
            drawIsoBox(ctx, 4.95, 9.7, 0.55, 0.55, 11, {
              top: "#29323e", left: "#1c222c", right: "#141820", stroke: "#0c0f15"
            }, 0);
            const pl = iso(5.22, 9.98, 21);
            ctx.fillStyle = "#2d6b52"; ctx.beginPath(); ctx.arc(pl.x, pl.y, 9, 0, Math.PI * 2); ctx.fill();
            ctx.fillStyle = "#48a87e"; ctx.beginPath(); ctx.arc(pl.x - 3, pl.y - 3, 5.5, 0, Math.PI * 2); ctx.fill();
            ctx.fillStyle = "#5ad49d"; ctx.beginPath(); ctx.arc(pl.x + 4, pl.y - 2, 4, 0, Math.PI * 2); ctx.fill();
          }
        });

        // OPS-01 Orchestrator Command Console (U-shaped executive desk + dual curved holo-screens)
        const opsActive = personas.some(function (p) { return p.id === "default" && p.runtime_state === "working"; }) || hasEscalation;
        drawables.push({
          depth: OPS_DESK.gx + OPS_DESK.gy + 0.5,
          draw: function () {
            drawDropShadow(ctx, OPS_DESK.gx - 0.65, OPS_DESK.gy - 0.35, 2.0, 0.95, 0.48);
            drawIsoBox(ctx, OPS_DESK.gx - 0.65, OPS_DESK.gy - 0.35, 2.0, 0.95, 17, {
              top: "#283242", left: "#1b222e", right: "#121721", stroke: "#0c0f15", edge: "#4e647d"
            }, 0);
            // Glowing tabletop holo tactical grid
            drawIsoQuad(ctx, [[OPS_DESK.gx - 0.3, OPS_DESK.gy - 0.05, 17.5], [OPS_DESK.gx + 0.9, OPS_DESK.gy - 0.05, 17.5], [OPS_DESK.gx + 0.9, OPS_DESK.gy + 0.35, 17.5], [OPS_DESK.gx - 0.3, OPS_DESK.gy + 0.35, 17.5]],
              opsActive ? "rgba(51, 230, 242, 0.25)" : "rgba(65, 95, 120, 0.14)", "#33e6f2", 0.7);
            // Dual curved holo monitors
            const mCol = opsActive ? "#33e6f2" : "#44546b";
            [-0.35, 0.45].forEach(function (ox) {
              drawIsoQuad(ctx, [
                [OPS_DESK.gx + ox, OPS_DESK.gy - 0.2, 18],
                [OPS_DESK.gx + ox + 0.58, OPS_DESK.gy - 0.2, 18],
                [OPS_DESK.gx + ox + 0.58, OPS_DESK.gy - 0.2, 35],
                [OPS_DESK.gx + ox, OPS_DESK.gy - 0.2, 35]
              ], hexToRgba(mCol, opsActive ? 0.5 : 0.22), mCol, 1.2);
            });
            // Coffee mug + datapad clutter
            const mg = iso(OPS_DESK.gx + 1.1, OPS_DESK.gy + 0.3, 19);
            ctx.fillStyle = "#c8d0db"; ctx.fillRect(mg.x - 2, mg.y - 3, 4, 4);
          }
        });

        // Armored Escalation Security Checkpoint (caution apron + ballistic glass lip + alarm beacon)
        drawables.push({
          depth: ESC_DESK.gx + ESC_DESK.gy + 0.5,
          draw: function () {
            drawDropShadow(ctx, ESC_DESK.gx - 0.4, ESC_DESK.gy - 0.35, 1.15, 0.88, 0.48);
            drawIsoBox(ctx, ESC_DESK.gx - 0.4, ESC_DESK.gy - 0.35, 1.15, 0.88, 17, {
              top: hasEscalation ? "#3b2a22" : "#282630",
              left: "#1c1922", right: "#121017",
              stroke: hasEscalation ? "#f08a24" : "#494f5e", edge: hasEscalation ? "#ffb054" : "#626d7f"
            }, 0);
            // Ballistic glass top lip
            drawIsoQuad(ctx, [
              [ESC_DESK.gx - 0.35, ESC_DESK.gy - 0.25, 17],
              [ESC_DESK.gx + 0.65, ESC_DESK.gy - 0.25, 17],
              [ESC_DESK.gx + 0.65, ESC_DESK.gy - 0.25, 25],
              [ESC_DESK.gx - 0.35, ESC_DESK.gy - 0.25, 25]
            ], "rgba(120, 210, 225, 0.14)", "rgba(120, 210, 225, 0.4)", 0.9);
            // Beacon light
            const bp = iso(ESC_DESK.gx + 0.2, ESC_DESK.gy + 0.1, 22);
            ctx.fillStyle = hasEscalation ? (Math.sin(t * 7) > 0 ? "#e8485a" : "#f08a24") : "#4f5561";
            ctx.beginPath(); ctx.arc(bp.x, bp.y, hasEscalation ? 4.8 : 3.0, 0, Math.PI * 2); ctx.fill();
          }
        });

        // DECK-02 L-Shaped Cyberdeck Workstations
        const workerPersonas = personas.filter(function (p) { return p.id !== "default"; });
        WORKER_DESKS.forEach(function (slot, idx) {
          const wp = workerPersonas[idx];
          const busy = Boolean(wp && wp.runtime_state === "working");
          drawables.push({
            depth: slot.desk.gx + slot.desk.gy + 0.5,
            draw: function () {
              drawDropShadow(ctx, slot.desk.gx - 0.48, slot.desk.gy - 0.3, 1.45, 0.85, 0.45);
              drawIsoBox(ctx, slot.desk.gx - 0.48, slot.desk.gy - 0.3, 1.45, 0.85, 16, {
                top: busy ? "#2e2a40" : "#222631",
                left: "#181b24", right: "#11141c",
                stroke: busy ? "#e56bd4" : "#3a4557", edge: busy ? "#f29ae6" : "#56647a"
              }, 0);
              // Under-desk tower rig
              drawIsoBox(ctx, slot.desk.gx + 0.65, slot.desk.gy + 0.15, 0.26, 0.42, 11, {
                top: "#1e2430", left: "#141822", right: "#0f1219", stroke: busy ? "#33e6f2" : "#2c3442"
              }, 0);
              // Triple angled Matrix monitors
              const mCol = busy ? "#33e6f2" : "#3d4859";
              [-0.32, 0.12, 0.56].forEach(function (ox, mi) {
                const col = (busy && mi === 1) ? "#e56bd4" : mCol;
                drawIsoQuad(ctx, [
                  [slot.desk.gx + ox, slot.desk.gy - 0.18, 17],
                  [slot.desk.gx + ox + 0.38, slot.desk.gy - 0.18, 17],
                  [slot.desk.gx + ox + 0.38, slot.desk.gy - 0.18, 30],
                  [slot.desk.gx + ox, slot.desk.gy - 0.18, 30]
                ], hexToRgba(col, busy ? 0.52 : 0.22), col, 1.0);
              });
              if (busy) {
                const scanY = (t * 16) % 9;
                const sc = iso(slot.desk.gx + 0.3, slot.desk.gy - 0.17, 19 + scanY);
                ctx.strokeStyle = "rgba(90, 247, 176, 0.85)";
                ctx.lineWidth = 1.0;
                ctx.beginPath(); ctx.moveTo(sc.x - 10, sc.y); ctx.lineTo(sc.x + 10, sc.y); ctx.stroke();
              }
            }
          });
        });

        // CRON Bay Cylindrical Matrix Pods (East wall)
        cronJobs.slice(0, 6).forEach(function (job, idx) {
          const py = CRON_POD_ROWS[idx];
          const col = stateColorHex(job.runtime_state);
          const isErr = job.runtime_state === "error";
          const isWork = job.runtime_state === "working";
          drawables.push({
            depth: 14.3 + py,
            draw: function () {
              drawDropShadow(ctx, 13.85, py, 0.88, 0.78, 0.44);
              drawIsoBox(ctx, 13.85, py, 0.88, 0.78, 28, {
                top: isErr ? "#3a1e24" : (isWork ? "#19303b" : "#212734"),
                left: "#171c26", right: "#10141c",
                stroke: col, edge: hexToRgba(col, 0.8)
              }, 0);
              // Vertical glowing status slit
              drawIsoQuad(ctx, [[13.84, py + 0.3, 6], [13.84, py + 0.48, 6], [13.84, py + 0.48, 22], [13.84, py + 0.3, 22]],
                hexToRgba(col, isErr || isWork ? 0.9 : 0.45), null, 0);
              const podTop = iso(14.3, py + 0.39, 31);
              ctx.fillStyle = isErr ? (Math.sin(t * 7 + idx) > 0 ? "#e8485a" : "#f08a24") : col;
              ctx.beginPath(); ctx.arc(podTop.x, podTop.y, isWork || isErr ? 4.4 : 3.0, 0, Math.PI * 2); ctx.fill();
              hitTargets.push({
                id: "cron:" + job.id, x: podTop.x, y: podTop.y + 8, r: 20,
                entity: {
                  id: "cron:" + job.id, name: job.name, type: "cron",
                  status: job.runtime_state, label: job.label || "", route: job.route || "/cron"
                }
              });
              if (l1FlagMap["cron:" + job.id]) {
                drawSecurityFlag(ctx, 14.3, py + 0.39, 31, l1FlagMap["cron:" + job.id], t);
              } else if (hoveredRef.current === "cron:" + job.id || selectedRef.current === "cron:" + job.id) {
                drawBubble(ctx, podTop.x - 10, podTop.y - 12, job.name, job.runtime_state, col, true);
              }
            }
          });
        });

        // Shadowrun Returns Runner & Rigger Drone sprites
        function drawBot(actor, color, name, status, stale, isDrone, isOrch) {
          const moving = actor.waypoints && actor.waypoints.length > 0 && actor.pauseTimer <= 0;
          const bob = isDrone
            ? (10 + Math.sin(t * 4.5 + actor.bob) * 3)
            : (moving ? Math.abs(Math.sin(t * 11 + actor.bob)) * 3.5 : Math.sin(t * 2.2 + actor.bob) * 1.1);
          const foot = iso(actor.gx, actor.gy, 0);
          const statusCol = stateColorHex(status);
          const alpha = stale ? 0.56 : 1.0;
          const active = status === "working" || status === "waiting_user" || status === "error";

          // Tactical Shadowrun ground ring
          drawTacticalRing(ctx, actor.gx, actor.gy, statusCol, isDrone ? 0.8 : 1.0, t, active);

          ctx.save();
          ctx.globalAlpha = alpha;
          // Angled noir drop shadow
          ctx.fillStyle = "rgba(4, 6, 12, 0.55)";
          ctx.beginPath();
          ctx.ellipse(foot.x + 3, foot.y + 1, isDrone ? 8 : 10, isDrone ? 3.5 : 4.5, 0, 0, Math.PI * 2);
          ctx.fill();

          const bx = foot.x;
          const by = foot.y - bob;

          if (isDrone) {
            // Sweeping translucent optic scanner cone
            ctx.fillStyle = hexToRgba(statusCol, 0.14);
            ctx.beginPath();
            ctx.moveTo(bx, by - 4);
            ctx.lineTo(bx - 12, foot.y + 3);
            ctx.lineTo(bx + 12, foot.y + 3);
            ctx.closePath();
            ctx.fill();

            // Armored Rigger hover-drone chassis
            ctx.fillStyle = "#202733";
            ctx.strokeStyle = statusCol;
            ctx.lineWidth = 1.5;
            ctx.beginPath();
            ctx.moveTo(bx, by - 16);
            ctx.lineTo(bx + 12, by - 9);
            ctx.lineTo(bx + 7, by - 3);
            ctx.lineTo(bx - 7, by - 3);
            ctx.lineTo(bx - 12, by - 9);
            ctx.closePath();
            ctx.fill();
            ctx.stroke();
            // Stabilizer fins
            ctx.strokeStyle = "#6c7f96";
            ctx.beginPath(); ctx.moveTo(bx - 14, by - 10); ctx.lineTo(bx - 10, by - 10); ctx.moveTo(bx + 10, by - 10); ctx.lineTo(bx + 14, by - 10); ctx.stroke();
            // Optic eye
            ctx.fillStyle = statusCol;
            ctx.beginPath(); ctx.arc(bx, by - 9, 2.8, 0, Math.PI * 2); ctx.fill();
          } else {
            // Legs
            const stride = moving ? Math.sin(t * 11 + actor.bob) * 3 : 0;
            ctx.fillStyle = "#181d26";
            ctx.fillRect(bx - 4.5 + stride * 0.4, by - 9, 3.8, 9);
            ctx.fillRect(bx + 0.8 - stride * 0.4, by - 9, 3.8, 9);

            // Trenchcoat (Orchestrator) or armored street-decker jacket
            ctx.fillStyle = isOrch ? "#232a36" : "#221d2d";
            ctx.strokeStyle = color;
            ctx.lineWidth = 1.4;
            ctx.beginPath();
            if (isOrch) {
              // Flared Shadowrun trenchcoat silhouette
              ctx.moveTo(bx - 7, by - 25);
              ctx.lineTo(bx + 7, by - 25);
              ctx.lineTo(bx + 10, by - 6);
              ctx.lineTo(bx - 10, by - 6);
            } else {
              // High-collar armored decker jacket
              ctx.moveTo(bx - 8.5, by - 24);
              ctx.lineTo(bx + 8.5, by - 24);
              ctx.lineTo(bx + 7.5, by - 9);
              ctx.lineTo(bx - 7.5, by - 9);
            }
            ctx.closePath();
            ctx.fill();
            ctx.stroke();

            // Shoulder neon trim
            ctx.strokeStyle = isOrch ? "#33e6f2" : "#e56bd4";
            ctx.lineWidth = 1.2;
            ctx.beginPath(); ctx.moveTo(bx - 7, by - 23); ctx.lineTo(bx + 7, by - 23); ctx.stroke();

            // Head & hair silhouette + glowing cyber-optics visor
            ctx.fillStyle = "#12151c";
            ctx.beginPath(); ctx.arc(bx, by - 31, 6.8, 0, Math.PI * 2); ctx.fill();
            ctx.strokeStyle = color; ctx.lineWidth = 1.2; ctx.stroke();
            ctx.fillStyle = status === "error" ? "#e8485a" : (status === "waiting_user" ? "#f08a24" : color);
            ctx.fillRect(bx - 4 + actor.facing * 1.4, by - 32.5, 8, 2.5);

            // Carrying glowing datachip slate
            if (actor.carryingSlate) {
              const sCol = actor.carryingSlate === "green" ? "#4fe0a0" : "#33e6f2";
              ctx.fillStyle = sCol;
              ctx.strokeStyle = "#0e1218";
              ctx.lineWidth = 1;
              ctx.fillRect(bx + actor.facing * 9 - 4, by - 21, 9, 6);
              ctx.strokeRect(bx + actor.facing * 9 - 4, by - 21, 9, 6);
            }
          }

          // Alert '!' or Done '✓' badge
          if (status === "waiting_user" || status === "error") {
            const pCol = status === "error" ? "#e8485a" : "#f08a24";
            const pulseY = Math.sin(t * 7) * 2.2;
            ctx.fillStyle = pCol;
            ctx.beginPath(); ctx.arc(bx + 11, by - 38 + pulseY, 7, 0, Math.PI * 2); ctx.fill();
            ctx.fillStyle = "#0e1118";
            ctx.font = "900 10px ui-monospace, monospace";
            ctx.textAlign = "center";
            ctx.fillText("!", bx + 11, by - 34.5 + pulseY);
          } else if (actor.doneFlash > 0) {
            ctx.fillStyle = "#4fe0a0";
            ctx.font = "900 12px ui-monospace, monospace";
            ctx.textAlign = "center";
            ctx.fillText("✓", bx + 12, by - 38);
          }
          ctx.restore();

          const showFull = active || hoveredRef.current === actor.key || selectedRef.current === actor.key;
          if (showFull) {
            drawBubble(ctx, bx, by - (isDrone ? 24 : 46), name, status, statusCol, hoveredRef.current === actor.key || selectedRef.current === actor.key);
          } else {
            ctx.save();
            ctx.font = "600 9px ui-monospace, monospace";
            ctx.fillStyle = stale ? "#7a8494" : "#cfd8e6";
            ctx.textAlign = "center";
            ctx.fillText(name, bx, by - (isDrone ? 22 : 44));
            ctx.restore();
          }
        }

        // Update & enqueue persona runners
        let escIdx = 0;
        personas.forEach(function (p, idx) {
          const isOrch = p.id === "default";
          const isAuditor = p.id === "security-auditor";
          const loungeSpot = LOUNGE_SPOTS[idx % LOUNGE_SPOTS.length];
          const deskSlot = isOrch ? { desk: OPS_DESK, seat: OPS_SEAT } : WORKER_DESKS[Math.max(0, idx - 1) % WORKER_DESKS.length];
          const actor = getOrCreateActor("persona:" + p.id, loungeSpot.gx, loungeSpot.gy);
          actor.doneFlash = Math.max(0, actor.doneFlash - dt);

          const hasKanbanRun = p.task_status === "running" || p.task_status === "in_progress";
          let desired = "lounge";
          if (hasKanbanRun) {
            desired = "working";
          } else if (isAuditor && p.audit_mode === "patrol_internal" && p.audit_floor !== "B1") {
            desired = "audit_patrol";
          } else if (isAuditor && p.audit_mode === "research") {
            desired = "audit_research";
          } else if (isAuditor && p.audit_mode === "reporting") {
            desired = "escalation";
          } else if (p.runtime_state === "waiting_user" || p.runtime_state === "error" || p.task_status === "blocked" || p.task_status === "review") {
            desired = "escalation";
          } else if (p.runtime_state === "working") {
            desired = "working";
          } else if (isOrch && hasEscalation) {
            desired = "supervise";
          } else if (actor.lastDesired === "working" && (p.runtime_state === "done" || (p.runtime_state === "idle" && p.task_status === "done"))) {
            desired = "deliver_done";
          } else if (p.runtime_state === "done") {
            desired = "lounge";
          }

          if (desired === "audit_patrol") {
            if (!actor.waypoints || actor.waypoints.length === 0) {
              setPath(actor, [
                { gx: 2.1, gy: 2.2 },
                { gx: 3.8, gy: 2.2 },
                { gx: 5.5, gy: 2.2 },
                { gx: 7.2, gy: 2.2 },
                { gx: 8.9, gy: 2.2 },
                { gx: 12.1, gy: 3.6 },
                { gx: 13.0, gy: 6.2 },
                { gx: 12.6, gy: 9.0 },
                { gx: 7.4, gy: 4.5 }
              ]);
            }
          } else if (desired !== actor.lastDesired) {
            if (desired === "audit_research") {
              actor.carryingSlate = null;
              setPath(actor, [{ gx: deskSlot.seat.gx, gy: deskSlot.seat.gy }]);
            } else if (desired === "working") {
              if (isOrch) {
                actor.carryingSlate = null;
                setPath(actor, [{ gx: OPS_SEAT.gx, gy: OPS_SEAT.gy }]);
              } else {
                setPath(actor, [
                  { gx: 7.4, gy: 4.1 },
                  { gx: TASK_PICK_SPOT.gx, gy: TASK_PICK_SPOT.gy, onArrive: function (a) { a.carryingSlate = "cyan"; a.pauseTimer = 0.9; } },
                  { gx: deskSlot.seat.gx, gy: deskSlot.seat.gy, onArrive: function (a) { a.carryingSlate = null; } }
                ]);
              }
            } else if (desired === "deliver_done") {
              actor.carryingSlate = "green";
              setPath(actor, [
                { gx: DONE_DROP_SPOT.gx, gy: DONE_DROP_SPOT.gy, onArrive: function (a) { a.carryingSlate = null; a.doneFlash = 2.0; a.pauseTimer = 0.5; } },
                { gx: 7.4, gy: 7.4 },
                { gx: loungeSpot.gx, gy: loungeSpot.gy }
              ]);
            } else if (desired === "supervise") {
              actor.carryingSlate = null;
              setPath(actor, [{ gx: OPS_SEAT.gx, gy: OPS_SEAT.gy }]);
            } else if (desired === "escalation") {
              const slot = ESC_SLOTS[escIdx % ESC_SLOTS.length];
              escIdx += 1;
              actor.carryingSlate = null;
              setPath(actor, [{ gx: slot.gx, gy: slot.gy }]);
            } else {
              actor.carryingSlate = null;
              setPath(actor, [{ gx: loungeSpot.gx, gy: loungeSpot.gy }]);
            }
            actor.lastDesired = desired;
          }

          moveActor(actor, dt, 2.9);

          const botColor = (p.look && p.look.color) || (isOrch ? "#33e6f2" : "#e56bd4");
          const screenPt = iso(actor.gx, actor.gy, 18);
          hitTargets.push({
            id: actor.key, x: screenPt.x, y: screenPt.y, r: 22,
            entity: {
              id: actor.key, name: p.name, type: "persona", status: p.runtime_state,
              label: p.label || "", route: p.route || (isOrch ? "/sessions" : "/profiles")
            }
          });
          drawables.push({
            depth: actor.gx + actor.gy + 0.5,
            draw: function () {
              if (isAuditor && desired === "audit_patrol") {
                const footA = iso(actor.gx, actor.gy, 0);
                const sw = Math.sin(t * 3.0) * 14;
                ctx.save();
                ctx.fillStyle = "rgba(255, 107, 0, 0.16)";
                ctx.beginPath();
                ctx.moveTo(footA.x, footA.y - 24);
                ctx.lineTo(footA.x - 22 + sw, footA.y + 6);
                ctx.lineTo(footA.x + 18 + sw, footA.y + 6);
                ctx.closePath(); ctx.fill();
                ctx.restore();
              }
              drawBot(actor, botColor, p.name, p.runtime_state, Boolean(p.stale), false, isOrch);
            }
          });
        });

        // Update & enqueue escalated/working CRON Rigger drones
        cronJobs.slice(0, 6).forEach(function (job, idx) {
          if (job.runtime_state !== "error" && job.runtime_state !== "waiting_user" && job.runtime_state !== "working") return;
          const podY = CRON_POD_ROWS[idx] + 0.39;
          const actor = getOrCreateActor("cron:" + job.id, 13.1, podY);
          const desired = job.runtime_state === "working" ? "pod_work" : "escalation";
          if (desired !== actor.lastDesired) {
            if (desired === "escalation") {
              const slot = ESC_SLOTS[escIdx % ESC_SLOTS.length];
              escIdx += 1;
              setPath(actor, [{ gx: 11.4, gy: podY }, { gx: 7.4, gy: 6.2 }, { gx: slot.gx, gy: slot.gy }]);
            } else {
              setPath(actor, [{ gx: 12.9, gy: podY }]);
            }
            actor.lastDesired = desired;
          }
          moveActor(actor, dt, 2.5);
          const col = stateColorHex(job.runtime_state);
          const screenPt = iso(actor.gx, actor.gy, 14);
          hitTargets.push({
            id: actor.key, x: screenPt.x, y: screenPt.y, r: 18,
            entity: {
              id: actor.key, name: job.name, type: "cron", status: job.runtime_state,
              label: job.label || "", route: job.route || "/cron"
            }
          });
          drawables.push({
            depth: actor.gx + actor.gy + 0.52,
            draw: function () { drawBot(actor, col, job.name.slice(0, 14), job.runtime_state, false, true, false); }
          });
        });

        drawables.sort(function (a, b) { return a.depth - b.depth; });
        drawables.forEach(function (d) { d.draw(); });

        // Ambient floating dust motes in window light
        ctx.fillStyle = "rgba(180, 220, 240, 0.22)";
        motes.forEach(function (m) {
          const my = (m.y + t * m.sp) % ISO_H;
          const mx = m.x + Math.sin(t * 0.6 + m.ph) * 10;
          ctx.beginPath(); ctx.arc(mx, my, m.r, 0, Math.PI * 2); ctx.fill();
        });

        // Subtle noir edge vignette framing the cutaway room
        const vig = ctx.createRadialGradient(ISO_W * 0.5, ISO_H * 0.48, ISO_W * 0.28, ISO_W * 0.5, ISO_H * 0.5, ISO_W * 0.62);
        vig.addColorStop(0, "rgba(0,0,0,0)");
        vig.addColorStop(1, "rgba(4,6,10,0.52)");
        ctx.fillStyle = vig;
        ctx.fillRect(0, 0, ISO_W, ISO_H);

        hitTargetsRef.current = hitTargets;
        ctx.restore();
        rafId = window.requestAnimationFrame(render);
      }

      rafId = window.requestAnimationFrame(render);
      return function () { if (rafId) window.cancelAnimationFrame(rafId); };
    }, []);

    function canvasCoords(ev) {
      const canvas = canvasRef.current;
      if (!canvas) return null;
      const rect = canvas.getBoundingClientRect();
      return {
        x: ((ev.clientX - rect.left) / rect.width) * ISO_W,
        y: ((ev.clientY - rect.top) / rect.height) * ISO_H
      };
    }

    function findHit(pt) {
      if (!pt) return null;
      const list = hitTargetsRef.current;
      let best = null, bestD = Infinity;
      for (let i = 0; i < list.length; i++) {
        const it = list[i];
        if (it.box) {
          const b = it.box;
          if (pt.x >= b.x1 && pt.x <= b.x2 && pt.y >= b.y1 && pt.y <= b.y2) {
            const d = Math.hypot(pt.x - (b.x1 + b.x2) * 0.5, pt.y - (b.y1 + b.y2) * 0.5);
            if (d < bestD) { best = it; bestD = d; }
          }
        } else {
          const d = Math.hypot(pt.x - it.x, pt.y - it.y);
          if (d <= it.r && d < bestD) { best = it; bestD = d; }
        }
      }
      return best;
    }

    return h("div", { className: "ohq-canvas-frame" },
      preview ? h("div", { className: "ohq-preview-banner" }, "PREVIEW MODE — SIMULATED FLOOR ACTIVITY (BACKEND UNTOUCHED)") : null,
      h("canvas", {
        ref: canvasRef,
        className: "ohq-canvas",
        width: ISO_W,
        height: ISO_H,
        role: "img",
        "aria-label": "Shadowrun Returns 2D isometric corporate office floor",
        onMouseMove: function (ev) {
          const hit = findHit(canvasCoords(ev));
          hoveredRef.current = hit ? hit.id : null;
          if (canvasRef.current) canvasRef.current.style.cursor = hit ? "pointer" : "default";
        },
        onMouseLeave: function () { hoveredRef.current = null; },
        onClick: function (ev) {
          const hit = findHit(canvasCoords(ev));
          if (onSelect) onSelect(hit ? hit.entity : null);
        },
        onDoubleClick: function (ev) {
          const hit = findHit(canvasCoords(ev));
          if (!hit || !hit.entity) return;
          if (hit.entity.freellmPath && onOpenFreeLlm) {
            onOpenFreeLlm(hit.entity.freellmPath);
          } else if (hit.entity.route && onOpenRoute) {
            onOpenRoute(hit.entity.route);
          }
        }
      })
    );
  }

  function OfficeHQPage() {
    const statePair = useState(null);
    const data = statePair[0];
    const setData = statePair[1];

    const errPair = useState(null);
    const err = errPair[0];
    const setErr = errPair[1];

    const livePair = useState("connecting");
    const liveMode = livePair[0];
    const setLiveMode = livePair[1];

    const showFloorPair = useState(true);
    const showFloor = showFloorPair[0];
    const setShowFloor = showFloorPair[1];

    const previewPair = useState(false);
    const preview = previewPair[0];
    const setPreview = previewPair[1];

    const selectedPair = useState(null);
    const selected = selectedPair[0];
    const setSelected = selectedPair[1];

    const floorPair = useState("L1");
    const activeFloor = floorPair[0];
    const setActiveFloor = floorPair[1];

    const logCatPair = useState("all");
    const logCat = logCatPair[0];
    const setLogCat = logCatPair[1];

    const esRef = useRef(null);
    const pollRef = useRef(null);
    const logPanelRef = useRef(null);

    useEffect(function () {
      let alive = true;
      function fetchOnce() {
        SDK.fetchJSON(API_BASE + "/state")
          .then(function (snap) { if (!alive) return; setData(snap); setErr(null); })
          .catch(function (e) { if (!alive) return; setErr(String((e && e.message) || "Failed to load Office HQ state")); });
      }
      function startPolling() {
        if (pollRef.current) return;
        setLiveMode("polling");
        pollRef.current = window.setInterval(fetchOnce, 8000);
      }
      fetchOnce();
      if (typeof window.EventSource === "function") {
        try {
          const es = new window.EventSource(API_BASE + "/stream", { withCredentials: true });
          esRef.current = es;
          es.onopen = function () {
            if (!alive) return;
            setLiveMode("sse");
            if (pollRef.current) { window.clearInterval(pollRef.current); pollRef.current = null; }
          };
          es.onmessage = function (ev) {
            if (!alive || !ev || !ev.data) return;
            try { setData(JSON.parse(ev.data)); setErr(null); setLiveMode("sse"); } catch (_p) {}
          };
          es.onerror = function () { if (!alive) return; startPolling(); };
        } catch (_e) { startPolling(); }
      } else {
        startPolling();
      }
      return function () {
        alive = false;
        if (esRef.current) { try { esRef.current.close(); } catch (_c) {} esRef.current = null; }
        if (pollRef.current) { window.clearInterval(pollRef.current); pollRef.current = null; }
      };
    }, []);

    if (!data && err) {
      return h("div", { className: "ohq-root" },
        h("div", { className: "ohq-error-box" }, h("strong", null, "OFFICE // HQ offline"), h("p", null, err))
      );
    }
    if (!data) {
      return h("div", { className: "ohq-root" },
        h("div", { className: "ohq-loading" }, "Initializing Aethelred telemetry bus…")
      );
    }

    const paused = Boolean(data.control && data.control.paused);
    const attention = Array.isArray(data.needs_attention) ? data.needs_attention : [];
    const teams = Array.isArray(data.teams) ? data.teams : [];
    const interfaces = Array.isArray(data.interfaces) ? data.interfaces : [];
    const cronJobs = Array.isArray(data.cron_jobs) ? data.cron_jobs : [];
    const tasks = data.tasks || { counts: {}, recent: [], total: 0, boards: [] };
    const usage = data.usage || { window_24h: {}, lifetime: {}, per_persona: {}, reset_at: null };
    const gw = data.gateway || {};
    const activityLog = Array.isArray(data.activity_log) ? data.activity_log : [];
    const modelAvail = Array.isArray(data.model_availability) ? data.model_availability : [];
    const sysStatus = data.system_status || {};
    const filteredLogs = logCat === "all" ? activityLog : activityLog.filter(function (e) { return e.category === logCat; });

    const cronCounts = { scheduled: 0, working: 0, attention: 0, paused: 0, completed: 0 };
    cronJobs.forEach(function (j) {
      if (j.runtime_state === "working") cronCounts.working += 1;
      if (j.runtime_state === "error" || j.runtime_state === "waiting_user") cronCounts.attention += 1;
      if (j.cron_state === "scheduled") cronCounts.scheduled += 1;
      else if (j.cron_state === "paused") cronCounts.paused += 1;
      else if (j.cron_state === "completed") cronCounts.completed += 1;
    });
    const taskCounts = tasks.counts || {};
    const taskKeys = Object.keys(taskCounts);

    return h("div", { className: "ohq-root" },
      h("header", { className: "ohq-header" },
        h("div", { className: "ohq-brand-group" },
          h(AethelredLogo, null),
          h("div", null,
            h("div", { className: "ohq-title-row" },
              h("h1", { className: "ohq-title" }, (data.branding && data.branding.product) || "OFFICE // HQ"),
              h("span", { className: "ohq-chip ohq-chip-readonly" }, "READ-ONLY")
            ),
            h("div", { className: "ohq-subtitle" },
              "Gateway " + (gw.state || "unknown") + " · v" + (gw.version || "?") +
              " · " + (Array.isArray(gw.served_profiles) ? gw.served_profiles.length : 0) + " profiles"
            )
          )
        ),
        h("div", { className: "ohq-header-status" },
          h("span", { className: "ohq-live-pill " + (paused ? "ohq-tone-warn" : (liveMode === "sse" ? "ohq-tone-ok" : "ohq-tone-working")) },
            h("span", { className: "ohq-dot" }),
            paused ? "PAUSED" : (liveMode === "sse" ? "LIVE SSE" : "LIVE POLL")
          ),
          h("span", { className: "ohq-muted ohq-mono" }, "Updated " + fmtRel(data.generated_at))
        )
      ),

      h("section", { className: "ohq-stage-wrap" },
        h("div", { className: "ohq-stage-bar" },
          h("div", { className: "ohq-stage-title" }, activeFloor === "B1" ? "Sub-Level B1 // Server Vault" : "Shadowrun Isometric Floor // L1 Office HQ"),
          h("div", { className: "ohq-stage-actions" },
            h("button", {
              type: "button",
              className: "ohq-toggle-btn" + (activeFloor === "L1" ? " active" : ""),
              onClick: function () { setActiveFloor("L1"); setSelected(null); }
            }, "L1 // Office HQ"),
            h("button", {
              type: "button",
              className: "ohq-toggle-btn" + (activeFloor === "B1" ? " active" : ""),
              onClick: function () { setActiveFloor("B1"); setSelected(null); }
            }, "B1 // Server Vault"),
            h("button", {
              type: "button",
              className: "ohq-toggle-btn" + (preview ? " active-warn" : ""),
              onClick: function () { setPreview(function (v) { return !v; }); }
            }, preview ? "Preview: ON" : "Preview Demo"),
            h("button", {
              type: "button",
              className: "ohq-toggle-btn" + (showFloor ? " active" : ""),
              onClick: function () { setShowFloor(function (v) { return !v; }); }
            }, showFloor ? "Floor + Cards" : "Cards Only")
          )
        ),
        showFloor
          ? h("div", null,
              h(IsometricOfficeFloor, {
                data: data,
                preview: preview,
                floor: activeFloor,
                onSelect: setSelected,
                onOpenRoute: navigateInternal,
                onOpenFreeLlm: openFreeLlm,
                selectedId: selected ? selected.id : null
              }),
              activeFloor === "B1"
                ? h("div", { className: "ohq-legend" },
                    h("span", null, h("i", { className: "ohq-leg-dot", style: { background: "#33e6f2" } }), "working"),
                    h("span", null, h("i", { className: "ohq-leg-dot", style: { background: "#4fe0a0" } }), "healthy"),
                    h("span", null, h("i", { className: "ohq-leg-dot", style: { background: "#f08a24" } }), "rate limit / degraded"),
                    h("span", null, h("i", { className: "ohq-leg-dot", style: { background: "#b85cff" } }), "quota out"),
                    h("span", null, h("i", { className: "ohq-leg-dot", style: { background: "#e8485a" } }), "broken"),
                    h("span", { className: "ohq-muted ohq-mono" }, "Click to inspect · Double-click LOG SERVER or mainframe to open")
                  )
                : h("div", { className: "ohq-legend" },
                    h("span", null, h("i", { className: "ohq-leg-dot", style: { background: "#33e6f2" } }), "working / picking slate"),
                    h("span", null, h("i", { className: "ohq-leg-dot", style: { background: "#4fe0a0" } }), "connected / done"),
                    h("span", null, h("i", { className: "ohq-leg-dot", style: { background: "#f08a24" } }), "escalation / full queue"),
                    h("span", null, h("i", { className: "ohq-leg-dot", style: { background: "#e8485a" } }), "error"),
                    h("span", { className: "ohq-muted ohq-mono" }, "Click any runner, drone, rack, queue, or pod to inspect")
                  ),
              selected
                ? h("div", { className: "ohq-inspector" },
                    h("div", { className: "ohq-inspector-main" },
                      h("span", { className: "ohq-badge " + stateTone(selected.status) }, String(selected.type || "entity").toUpperCase() + " · " + selected.status),
                      h("strong", null, selected.name),
                      h("span", { className: "ohq-muted" }, selected.label)
                    ),
                    h("div", { className: "ohq-inspector-actions" },
                      selected.freellmPath ? h(FreeLlmLink, { to: selected.freellmPath }, "FreeLLM " + selected.freellmPath + " ↗") : null,
                      selected.freellmSecondaryPath ? h(FreeLlmLink, { to: selected.freellmSecondaryPath, className: "ohq-toggle-btn" }, "FreeLLM " + selected.freellmSecondaryPath + " ↗") : null,
                      selected.route === "/logs"
                        ? h("button", {
                            type: "button",
                            className: "ohq-toggle-btn",
                            onClick: function () {
                              if (logPanelRef.current) {
                                logPanelRef.current.scrollIntoView({ behavior: "smooth", block: "start" });
                              }
                            }
                          }, "Live Feed ↓")
                        : null,
                      selected.route ? h(RouteLink, { to: selected.route, className: selected.freellmPath ? "ohq-toggle-btn" : "ohq-route-btn" }, "Open " + selected.route) : null,
                      h("button", { type: "button", className: "ohq-toggle-btn", onClick: function () { setSelected(null); } }, "Close")
                    )
                  )
                : null,
              activeFloor === "B1" && modelAvail.length > 0
                ? h("div", { className: "ohq-avail-wrap" },
                    h("div", { className: "ohq-section-head" },
                      h("h2", null, "Model & Provider Availability (FreeLLMAPI + agy-acp)"),
                      h("div", { className: "ohq-stage-actions" },
                        h(FreeLlmLink, { to: "/models/chat", className: "ohq-mini-link" }, "FreeLLM :3001 ↗"),
                        h(RouteLink, { to: "/models", className: "ohq-mini-link" }, "Open /models")
                      )
                    ),
                    h("div", { className: "ohq-avail-grid" },
                      modelAvail.map(function (m) {
                        const avLabel = String(m.availability || "idle").replace("_", " ").toUpperCase();
                        const isCardFreeLlm = m.platform !== "agy-acp";
                        const cardPath = (m.availability === "broken" || m.availability === "disabled" || m.availability === "quota_exhausted" || m.availability === "rate_limited")
                          ? "/keys"
                          : "/models/chat";
                        return h("div", { key: m.id, className: "ohq-avail-card " + stateTone(m.availability) },
                          h("div", { className: "ohq-card-top" },
                            h("span", { className: "ohq-mono ohq-avail-name" }, m.name),
                            h("span", { className: "ohq-badge " + stateTone(m.availability) }, avLabel)
                          ),
                          h("div", { className: "ohq-muted ohq-mono" },
                            m.platform + " · " + m.ok_24h + " ok / " + m.err_24h + " err (24h)"),
                          h("div", { className: "ohq-card-label" }, m.reason),
                          m.cooldown_until ? h("div", { className: "ohq-muted ohq-mono ohq-tone-warn" }, "cooldown until " + fmtRel(m.cooldown_until)) : null,
                          m.reset_at ? h("div", { className: "ohq-muted ohq-mono ohq-tone-quota" }, "reset " + fmtShortTime(m.reset_at)) : null,
                          isCardFreeLlm
                            ? h("div", { className: "ohq-card-foot" },
                                h("span", { className: "ohq-muted ohq-mono" }, m.platform),
                                h(FreeLlmLink, { to: cardPath, className: "ohq-mini-link" }, "FreeLLM " + cardPath + " ↗")
                              )
                            : null
                        );
                      })
                    )
                  )
                : null
            )
          : null
      ),

      h("section", { className: "ohq-log-panel", ref: logPanelRef },
        h("div", { className: "ohq-section-head" },
          h("h2", null, "Live Activity & Event Log // B1 Feed"),
          h("div", { className: "ohq-stage-actions" },
            ["all", "security", "cron", "kanban", "auth", "error"].map(function (cat) {
              return h("button", {
                key: cat,
                type: "button",
                className: "ohq-toggle-btn" + (logCat === cat ? " active" : ""),
                onClick: function () { setLogCat(cat); }
              }, cat.toUpperCase());
            }),
            h(RouteLink, { to: "/logs", className: "ohq-mini-link" }, "Open /logs")
          )
        ),
        h("div", { className: "ohq-sys-chips" },
          h("span", { className: "ohq-tag" }, "GW v" + (gw.version || "?")),
          h("span", { className: "ohq-tag " + (Number(sysStatus.updates_available || 0) > 0 ? "ohq-tone-warn" : "ohq-tone-ok") },
            "plugins: " + (sysStatus.total_plugins || 0) + " (" + (sysStatus.updates_available || 0) + " updates)"),
          h("span", { className: "ohq-tag " + (Number(sysStatus.recent_errors || 0) > 0 ? "ohq-tone-error" : "ohq-tone-ok") },
            "errors.log tail: " + (sysStatus.recent_warnings || 0) + "w / " + (sysStatus.recent_errors || 0) + "e"),
          (Array.isArray(sysStatus.repos) ? sysStatus.repos : []).map(function (rp) {
            return h("span", { key: rp.repo, className: "ohq-tag ohq-tag-kb" }, rp.repo + "@" + rp.branch);
          })
        ),
        h("div", { className: "ohq-log-list" },
          filteredLogs.length === 0
            ? h("div", { className: "ohq-muted ohq-mono" }, "No events matching filter.")
            : filteredLogs.slice(0, 18).map(function (ev) {
                const lvlCls = ev.level === "error" ? "ohq-tone-error" : (ev.level === "warn" ? "ohq-tone-warn" : (ev.level === "ok" ? "ohq-tone-ok" : "ohq-tone-working"));
                return h("div", { key: ev.id, className: "ohq-log-row" },
                  h("span", { className: "ohq-mono ohq-muted ohq-log-ts" }, ev.ts ? ev.ts.slice(11, 19) : "—"),
                  h("span", { className: "ohq-badge " + lvlCls }, ev.category),
                  h("span", { className: "ohq-mono ohq-log-src" }, ev.source),
                  h("span", { className: "ohq-log-msg" }, ev.message),
                  ev.route ? h(RouteLink, { to: ev.route, className: "ohq-mini-link" }, ev.route) : null
                );
              })
        )
      ),

      h("section", { className: "ohq-section" },
        h("div", { className: "ohq-section-head" },
          h("h2", null, "Needs Attention"),
          h("span", { className: "ohq-mono ohq-muted" }, attention.length + " active")
        ),
        attention.length === 0
          ? h("div", { className: "ohq-nominal-strip" },
              h("span", { className: "ohq-dot ohq-dot-ok" }),
              h("span", null, "All personas and CRON jobs nominal — no waiting_user or error states.")
            )
          : h("div", { className: "ohq-attention-grid" },
              attention.map(function (item) {
                return h("div", { key: item.entity_type + ":" + item.id, className: "ohq-card ohq-attn-card " + stateTone(item.status) },
                  h("div", { className: "ohq-card-top" },
                    h("span", { className: "ohq-badge " + stateTone(item.status) }, item.entity_type.toUpperCase() + " · " + item.status),
                    h("span", { className: "ohq-mono ohq-muted" }, fmtRel(item.last_seen))
                  ),
                  h("div", { className: "ohq-card-title" }, item.name),
                  h("div", { className: "ohq-card-label" }, item.label),
                  h("div", { className: "ohq-card-foot" }, h(RouteLink, { to: item.route }, "Open " + item.route))
                );
              })
            )
      ),

      h("section", { className: "ohq-section" },
        h("div", { className: "ohq-section-head" },
          h("h2", null, "Grid Links // Gateway Interfaces"),
          h("span", { className: "ohq-mono ohq-muted" }, interfaces.length + " links")
        ),
        h("div", { className: "ohq-grid-links" },
          interfaces.map(function (iface) {
            return h("div", { key: iface.id, className: "ohq-card ohq-link-card " + stateTone(iface.status) },
              h("div", { className: "ohq-card-top" },
                h("span", { className: "ohq-card-title" }, iface.name),
                h("span", { className: "ohq-badge " + stateTone(iface.status) }, iface.status)
              ),
              h("div", { className: "ohq-link-kind ohq-mono" }, iface.kind.toUpperCase()),
              h("div", { className: "ohq-card-label" }, iface.detail),
              h("div", { className: "ohq-card-foot" },
                h("span", { className: "ohq-mono ohq-muted" }, iface.last_heartbeat ? "hb " + fmtRel(iface.last_heartbeat) : "no heartbeat"),
                iface.id === "freellmapi"
                  ? h(FreeLlmLink, { to: "/models/chat", className: "ohq-mini-link" }, "FreeLLM :3001 ↗")
                  : (iface.route && iface.route !== "/office-hq" ? h(RouteLink, { to: iface.route, className: "ohq-mini-link" }, iface.route) : null)
              )
            );
          })
        )
      ),

      h("section", { className: "ohq-section" },
        h("div", { className: "ohq-section-head" },
          h("h2", null, "Team Floors"),
          h("span", { className: "ohq-mono ohq-muted" }, teams.length + " floors")
        ),
        h("div", { className: "ohq-floors" },
          teams.map(function (floor) {
            return h("div", { key: floor.team, className: "ohq-floor-panel" },
              h("div", { className: "ohq-floor-head" },
                h("span", { className: "ohq-floor-code ohq-mono", style: { borderColor: floor.color, color: floor.color } }, floor.floor),
                h("h3", null, floor.team)
              ),
              h("div", { className: "ohq-persona-grid" },
                (floor.personas || []).map(function (p) {
                  const kb = Array.isArray(p.kb_links) ? p.kb_links : [];
                  return h("div", {
                    key: p.id,
                    className: "ohq-card ohq-persona-card " + stateTone(p.runtime_state) + (p.stale ? " ohq-stale" : "")
                  },
                    h("div", { className: "ohq-persona-top" },
                      h(PersonaGlyph, { look: p.look, stale: p.stale }),
                      h("div", { className: "ohq-persona-meta" },
                        h("div", { className: "ohq-card-title" }, p.name),
                        h("div", { className: "ohq-mono ohq-muted" }, p.profile + " · " + p.session_count + " sessions")
                      ),
                      h("span", { className: "ohq-badge " + stateTone(p.runtime_state) }, p.runtime_state)
                    ),
                    h("div", { className: "ohq-card-label" }, p.label),
                    h("div", { className: "ohq-tags-row" },
                      h("span", { className: "ohq-tag" }, "board: " + (p.task_status || "none")),
                      kb.map(function (k, idx) {
                        const txt = k.names && k.names.length > 0 ? k.label + ": " + k.names.join(", ") : k.label + ": " + k.count;
                        return h("span", { key: idx, className: "ohq-tag ohq-tag-kb" }, txt);
                      })
                    ),
                    h("div", { className: "ohq-card-foot" },
                      h("span", { className: "ohq-mono ohq-muted" }, "last seen " + fmtRel(p.last_seen) + (p.stale ? " (stale >45m)" : "")),
                      h(RouteLink, { to: p.route, className: "ohq-mini-link" }, "Open " + p.route)
                    )
                  );
                })
              )
            );
          })
        )
      ),

      h("section", { className: "ohq-section" },
        h("div", { className: "ohq-section-head" },
          h("h2", null, "CRON Scheduler Visualization"),
          h(RouteLink, { to: "/cron", className: "ohq-mini-link" }, "Manage in /cron")
        ),
        h("div", { className: "ohq-cron-summary" },
          h("div", { className: "ohq-stat-pill" }, h("span", { className: "ohq-stat-val" }, cronJobs.length), h("span", { className: "ohq-stat-lbl" }, "TOTAL")),
          h("div", { className: "ohq-stat-pill ohq-tone-ok" }, h("span", { className: "ohq-stat-val" }, cronCounts.scheduled), h("span", { className: "ohq-stat-lbl" }, "SCHEDULED")),
          h("div", { className: "ohq-stat-pill ohq-tone-working" }, h("span", { className: "ohq-stat-val" }, cronCounts.working), h("span", { className: "ohq-stat-lbl" }, "WORKING")),
          h("div", { className: "ohq-stat-pill ohq-tone-error" }, h("span", { className: "ohq-stat-val" }, cronCounts.attention), h("span", { className: "ohq-stat-lbl" }, "ATTENTION")),
          h("div", { className: "ohq-stat-pill ohq-tone-idle" }, h("span", { className: "ohq-stat-val" }, cronCounts.paused), h("span", { className: "ohq-stat-lbl" }, "PAUSED")),
          h("div", { className: "ohq-stat-pill ohq-tone-ok" }, h("span", { className: "ohq-stat-val" }, cronCounts.completed), h("span", { className: "ohq-stat-lbl" }, "COMPLETED"))
        ),
        cronJobs.length === 0
          ? h("div", { className: "ohq-muted" }, "No CRON jobs registered.")
          : h("div", { className: "ohq-cron-grid" },
              cronJobs.map(function (j) {
                return h("div", { key: j.id || j.name, className: "ohq-card ohq-cron-card " + stateTone(j.runtime_state) },
                  h("div", { className: "ohq-card-top" },
                    h("span", { className: "ohq-badge " + stateTone(j.runtime_state) }, j.runtime_state),
                    h("span", { className: "ohq-mono ohq-muted" }, j.cron_state)
                  ),
                  h("div", { className: "ohq-card-title" }, j.name),
                  h("div", { className: "ohq-cron-sched ohq-mono" }, j.schedule || "manual"),
                  h("div", { className: "ohq-card-label" }, j.label),
                  h("div", { className: "ohq-cron-meta ohq-mono" },
                    h("div", null, "last: " + fmtShortTime(j.last_run)),
                    h("div", null, "next: " + fmtShortTime(j.next_run)),
                    h("div", null, "deliver: " + (j.deliver || "none") + (j.failure_streak > 0 ? " · streak " + j.failure_streak : ""))
                  )
                );
              })
            )
      ),

      h("section", { className: "ohq-split-grid" },
        h("div", { className: "ohq-panel" },
          h("div", { className: "ohq-section-head" },
            h("h2", null, "Task Board Sync"),
            h(RouteLink, { to: "/kanban", className: "ohq-mini-link" }, "Open /kanban")
          ),
          h("div", { className: "ohq-tags-row" },
            taskKeys.map(function (st) { return h("span", { key: st, className: "ohq-tag" }, st + ": " + taskCounts[st]); })
          ),
          h("div", { className: "ohq-task-list" },
            (tasks.recent || []).slice(0, 6).map(function (t) {
              return h("div", { key: t.board + ":" + t.id, className: "ohq-task-row" },
                h("span", { className: "ohq-badge " + stateTone(t.status) }, t.status),
                h("span", { className: "ohq-task-title" }, t.title),
                h("span", { className: "ohq-mono ohq-muted" }, t.assignee)
              );
            })
          )
        ),
        h("div", { className: "ohq-panel" },
          h("div", { className: "ohq-section-head" },
            h("h2", null, "Observable Usage"),
            h(RouteLink, { to: "/analytics", className: "ohq-mini-link" }, "Open /analytics")
          ),
          h("div", { className: "ohq-usage-grid" },
            h("div", { className: "ohq-usage-box" }, h("div", { className: "ohq-stat-lbl" }, "24H CALLS"), h("div", { className: "ohq-usage-val" }, fmtNum(usage.window_24h && usage.window_24h.api_calls))),
            h("div", { className: "ohq-usage-box" }, h("div", { className: "ohq-stat-lbl" }, "24H TOKENS"), h("div", { className: "ohq-usage-val" }, fmtNum(((usage.window_24h && usage.window_24h.input_tokens) || 0) + ((usage.window_24h && usage.window_24h.output_tokens) || 0)))),
            h("div", { className: "ohq-usage-box" }, h("div", { className: "ohq-stat-lbl" }, "LIFETIME CALLS"), h("div", { className: "ohq-usage-val" }, fmtNum(usage.lifetime && usage.lifetime.api_calls))),
            h("div", { className: "ohq-usage-box" }, h("div", { className: "ohq-stat-lbl" }, "LIFETIME COST"), h("div", { className: "ohq-usage-val" }, fmtUsd(usage.lifetime && usage.lifetime.estimated_cost_usd)))
          ),
          h("div", { className: "ohq-usage-breakdown" },
            Object.keys(usage.per_persona || {}).map(function (pid) {
              const pu = usage.per_persona[pid];
              return h("div", { key: pid, className: "ohq-task-row" },
                h("span", { className: "ohq-mono" }, pid),
                h("span", { className: "ohq-muted ohq-mono" }, fmtNum(pu.api_calls) + " calls · " + fmtNum(pu.input_tokens + pu.output_tokens) + " tok"),
                h("span", { className: "ohq-mono" }, fmtUsd(pu.estimated_cost_usd))
              );
            })
          ),
          h("div", { className: "ohq-muted ohq-mono ohq-reset-line" }, "Reset window: " + fmtShortTime(usage.reset_at))
        )
      ),

      h("footer", { className: "ohq-footer" },
        h("span", null, "Aethelred Cybernetics · HQ v" + ((data.branding && data.branding.version) || "1.0.0")),
        h("span", { className: "ohq-mono ohq-muted" }, "Hermes Gateway v" + (gw.version || "?") + " · Watchdog " + ((data.control && data.control.watchdog_minutes) || 45) + "m")
      )
    );
  }

  window.__HERMES_PLUGINS__.register("office-hq", OfficeHQPage);
})();
