import { parseNbtFile, extractChunks, METRIC_KEYS } from "./nbt.js";

const SHORT = {
  multAdd: "Add",
  multRem: "Rem",
  multMul: "Mul",
  multDiv: "Div",
  multSub: "Sub",
};

/** Evenly spaced hues on the color wheel (degrees). */
const BASE_HUES = METRIC_KEYS.map((_, i) => (i * 360) / METRIC_KEYS.length);

const state = {
  chunks: [],
  byKey: new Map(),
  minX: 0,
  maxX: 0,
  minZ: 0,
  maxZ: 0,
  cell: 8,
  selected: null,
  maxMag: 1e-6,
  minMag: 1e-12,
  sourceLabel: "",
  metricBounds: {}, // raw min/max per metric
  view: {
    scale: 1,
    panX: 0,
    panY: 0,
    minScale: 0.15,
    maxScale: 40,
  },
};

const panDrag = {
  active: false,
  moved: false,
  lastX: 0,
  lastY: 0,
};

const mapCanvas = document.getElementById("mapCanvas");
const mapCtx = mapCanvas.getContext("2d");
const wheelCanvas = document.getElementById("wheelCanvas");
const wheelCtx = wheelCanvas.getContext("2d");
const statusEl = document.getElementById("status");
const hoverInfo = document.getElementById("hoverInfo");
const selectedLabel = document.getElementById("selectedLabel");
const metricTable = document.getElementById("metricTable");
const mixReadout = document.getElementById("mixReadout");
const fileInput = document.getElementById("fileInput");
const gotoX = document.getElementById("gotoX");
const gotoZ = document.getElementById("gotoZ");
const gotoBtn = document.getElementById("gotoBtn");
const gotoStatus = document.getElementById("gotoStatus");
const coordFilterEnabled = document.getElementById("coordFilterEnabled");
const xMinInput = document.getElementById("xMin");
const xMaxInput = document.getElementById("xMax");
const zMinInput = document.getElementById("zMin");
const zMaxInput = document.getElementById("zMax");
const metricFiltersEl = document.getElementById("metricFilters");
const resetFiltersBtn = document.getElementById("resetFiltersBtn");
const filterStatus = document.getElementById("filterStatus");
const logWheelScale = document.getElementById("logWheelScale");
const hueRotate = document.getElementById("hueRotate");
const hueRotateReadout = document.getElementById("hueRotateReadout");

function hueOffset() {
  const n = Number(hueRotate?.value);
  return Number.isFinite(n) ? n : 0;
}

function metricHue(index) {
  return (BASE_HUES[index] + hueOffset()) % 360;
}

/** Scientific notation with uppercase E, e.g. 1.00E+0 */
function formatSci(value, digits = 2) {
  if (!Number.isFinite(value)) return String(value);
  return value.toExponential(digits).replace(/e/i, "E");
}

/** Signed scientific notation with a fixed-width sign so bars stay aligned. */
function formatSignedSci(value, digits = 2) {
  const body = formatSci(Math.abs(value), digits);
  if (value < 0) return `-${body}`;
  return `+${body}`;
}

/** Full stored precision, not the rounded display. */
function formatExact(value) {
  if (!Number.isFinite(value)) return String(value);
  return String(value);
}

function rgbToHex({ r, g, b }) {
  const ch = (n) =>
    Math.max(0, Math.min(255, Math.round(n * 255)))
      .toString(16)
      .padStart(2, "0");
  return `#${ch(r)}${ch(g)}${ch(b)}`.toUpperCase();
}

function parseOptionalNumber(input) {
  const raw = String(input?.value ?? "").trim();
  if (raw === "") return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

/** Map |Δ| → 0..1 for wheel radius (linear or log vs file-wide extents). */
function wheelRadiusFraction(mag) {
  const maxM = state.maxMag;
  if (!(mag > 0) || !(maxM > 0)) return 0;
  if (!logWheelScale?.checked) return Math.min(1, mag / maxM);

  const minM = Math.min(state.minMag, maxM);
  const floor = Math.max(minM, maxM * 1e-12, Number.MIN_VALUE);
  const logMax = Math.log10(maxM);
  const logMin = Math.log10(floor);
  if (logMax <= logMin) return Math.min(1, mag / maxM);
  const logV = Math.log10(Math.max(mag, floor));
  return Math.min(1, Math.max(0, (logV - logMin) / (logMax - logMin)));
}

function setStatus(text, isError = false) {
  statusEl.textContent = text;
  statusEl.classList.toggle("error", isError);
}

function hslToRgb(h, s, l) {
  h = ((h % 360) + 360) % 360;
  s = Math.min(1, Math.max(0, s));
  l = Math.min(1, Math.max(0, l));
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  let r = 0;
  let g = 0;
  let b = 0;
  if (h < 60) [r, g, b] = [c, x, 0];
  else if (h < 120) [r, g, b] = [x, c, 0];
  else if (h < 180) [r, g, b] = [0, c, x];
  else if (h < 240) [r, g, b] = [0, x, c];
  else if (h < 300) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  return { r: r + m, g: g + m, b: b + m };
}

function rgbToCss({ r, g, b }, a = 1) {
  const R = Math.round(r * 255);
  const G = Math.round(g * 255);
  const B = Math.round(b * 255);
  return a < 1 ? `rgba(${R},${G},${B},${a})` : `rgb(${R},${G},${B})`;
}

function invertRgb({ r, g, b }) {
  return { r: 1 - r, g: 1 - g, b: 1 - b };
}

/** Per-metric color contribution: base hue, inverted if (value - 1) < 0. */
function metricColor(index, value) {
  const delta = value - 1;
  const mag = Math.abs(delta);
  const hue = metricHue(index);
  const inverted = delta < 0;
  // Negative deviation: invert RGB and flip to the opposite side of the wheel (+180°).
  const plotAngle = inverted ? (hue + 180) % 360 : hue;
  let rgb = hslToRgb(hue, 0.92, 0.5);
  if (inverted) rgb = invertRgb(rgb);
  return { rgb, mag, delta, hue, plotAngle, inverted };
}

/** Magnitude-weighted mix of the five metric colors (log scale uses log weights). */
function mixChunkColor(chunk) {
  let r = 0;
  let g = 0;
  let b = 0;
  let w = 0;
  let rawMagSum = 0;
  const parts = METRIC_KEYS.map((key, i) => {
    const part = metricColor(i, chunk[key]);
    // Same mapping as wheel radius: linear |Δ| or log₁₀-normalized vs file extents.
    const weight = wheelRadiusFraction(part.mag);
    rawMagSum += part.mag;
    r += part.rgb.r * weight;
    g += part.rgb.g * weight;
    b += part.rgb.b * weight;
    w += weight;
    return { key, ...part, weight };
  });
  if (w <= 0) {
    return { rgb: { r: 0.35, g: 0.35, b: 0.38 }, parts, weight: 0, rawMagSum: 0 };
  }
  return { rgb: { r: r / w, g: g / w, b: b / w }, parts, weight: w, rawMagSum };
}

function chunkKey(x, z) {
  return `${x},${z}`;
}

function metricNameHtml(key, index) {
  const hue = metricHue(index);
  const base = hslToRgb(hue, 0.92, 0.5);
  const inv = invertRgb(base);
  const name = SHORT[key];
  return `<span class="metric-name">
      <span class="legend-swatch" style="background:${rgbToCss(base)}"></span>
      <span style="color:${rgbToCss(hslToRgb(hue, 0.9, 0.62))}">${name}</span>
      <span class="muted">/</span>
      <span class="legend-swatch" style="background:${rgbToCss(inv)}"></span>
      <span style="color:${rgbToCss(inv)}">-${name}</span>
    </span>`;
}

function buildMetricFilterUi() {
  metricFiltersEl.innerHTML = METRIC_KEYS.map((key, i) => {
    return `<div class="metric-filter disabled" data-key="${key}">
      <label class="enable">
        <input type="checkbox" data-role="enable" />
        ${metricNameHtml(key, i)}
      </label>
      <label class="bounds">min
        <input type="number" data-role="min" step="any" />
      </label>
      <label class="bounds">max
        <input type="number" data-role="max" step="any" />
      </label>
    </div>`;
  }).join("");

  metricFiltersEl.querySelectorAll(".metric-filter").forEach((row) => {
    const enable = row.querySelector('[data-role="enable"]');
    const syncDisabled = () => row.classList.toggle("disabled", !enable.checked);
    enable.addEventListener("change", () => {
      syncDisabled();
      applyFilters();
    });
    row.querySelectorAll('input[type="number"]').forEach((input) => {
      input.addEventListener("input", () => applyFilters());
    });
  });
}

function fillFilterDefaultsFromData() {
  xMinInput.value = String(state.minX);
  xMaxInput.value = String(state.maxX);
  zMinInput.value = String(state.minZ);
  zMaxInput.value = String(state.maxZ);

  for (const key of METRIC_KEYS) {
    const row = metricFiltersEl.querySelector(`.metric-filter[data-key="${key}"]`);
    if (!row || !state.metricBounds[key]) continue;
    const { min, max } = state.metricBounds[key];
    const minInput = row.querySelector('[data-role="min"]');
    const maxInput = row.querySelector('[data-role="max"]');
    const minDelta = min - 1;
    const maxDelta = max - 1;
    minInput.value = formatSci(minDelta);
    maxInput.value = formatSci(maxDelta);
    minInput.placeholder = formatSci(minDelta);
    maxInput.placeholder = formatSci(maxDelta);
  }
}

function readMetricFilters() {
  return METRIC_KEYS.map((key) => {
    const row = metricFiltersEl.querySelector(`.metric-filter[data-key="${key}"]`);
    const enabled = row?.querySelector('[data-role="enable"]')?.checked ?? false;
    const min = parseOptionalNumber(row?.querySelector('[data-role="min"]'));
    const max = parseOptionalNumber(row?.querySelector('[data-role="max"]'));
    return { key, enabled, min, max };
  }).filter((f) => f.enabled);
}

function chunkPassesFilters(chunk) {
  if (coordFilterEnabled.checked) {
    const xMin = parseOptionalNumber(xMinInput);
    const xMax = parseOptionalNumber(xMaxInput);
    const zMin = parseOptionalNumber(zMinInput);
    const zMax = parseOptionalNumber(zMaxInput);
    if (xMin != null && chunk.chunk_x < xMin) return false;
    if (xMax != null && chunk.chunk_x > xMax) return false;
    if (zMin != null && chunk.chunk_z < zMin) return false;
    if (zMax != null && chunk.chunk_z > zMax) return false;
  }

  for (const f of readMetricFilters()) {
    const delta = chunk[f.key] - 1;
    if (f.min != null && delta < f.min) return false;
    if (f.max != null && delta > f.max) return false;
  }
  return true;
}

function filteredChunks() {
  return state.chunks.filter(chunkPassesFilters);
}

function applyFilters() {
  if (!state.chunks.length) return;
  const visible = filteredChunks();
  const metricActive = readMetricFilters().length;
  const coordActive = coordFilterEnabled.checked;
  filterStatus.textContent = `${visible.length} / ${state.chunks.length} visible` +
    (coordActive || metricActive
      ? ` (${[
          coordActive ? "coords" : null,
          metricActive ? `${metricActive} mult` : null,
        ]
          .filter(Boolean)
          .join(" + ")})`
      : "");

  if (state.selected && !chunkPassesFilters(state.selected)) {
    state.selected = null;
    drawWheel(null);
    updateDetail(null);
  }
  drawMap();
  updateStatusLine();
}

function updateStatusLine() {
  if (!state.chunks.length) return;
  const visible = filteredChunks().length;
  setStatus(
    `${state.sourceLabel}: ${state.chunks.length} chunks` +
      (visible !== state.chunks.length ? ` (${visible} shown)` : "") +
      `  x ${state.minX}..${state.maxX}  z ${state.minZ}..${state.maxZ}`
  );
}

function resetFilters() {
  coordFilterEnabled.checked = false;
  metricFiltersEl.querySelectorAll(".metric-filter").forEach((row) => {
    const enable = row.querySelector('[data-role="enable"]');
    enable.checked = false;
    row.classList.add("disabled");
  });
  fillFilterDefaultsFromData();
  applyFilters();
  gotoStatus.textContent = "";
}

function gotoCoordinates() {
  const x = parseOptionalNumber(gotoX);
  const z = parseOptionalNumber(gotoZ);
  if (x == null || z == null) {
    gotoStatus.textContent = "Enter both X and Z";
    return;
  }
  const chunk = state.byKey.get(chunkKey(x, z));
  if (!chunk) {
    gotoStatus.textContent = `No chunk at (${x}, ${z})`;
    return;
  }
  if (!chunkPassesFilters(chunk)) {
    gotoStatus.textContent = `(${x}, ${z}) exists but is filtered out`;
    selectChunk(chunk); // still show detail; map may dim it
    scrollMapToChunk(chunk);
    return;
  }
  gotoStatus.textContent = `Selected (${x}, ${z})`;
  selectChunk(chunk);
  scrollMapToChunk(chunk);
}

function gridSize() {
  const cols = Math.max(1, state.maxX - state.minX + 1);
  const rows = Math.max(1, state.maxZ - state.minZ + 1);
  return { cols, rows, width: cols * state.cell, height: rows * state.cell };
}

function chunkToWorld(chunk_x, chunk_z) {
  const cell = state.cell;
  return {
    x: (chunk_x - state.minX) * cell,
    // z increases upward on screen (world y grows downward from maxZ)
    y: (state.maxZ - chunk_z) * cell,
  };
}

function clientToLocal(clientX, clientY) {
  const rect = mapCanvas.getBoundingClientRect();
  return { x: clientX - rect.left, y: clientY - rect.top };
}

function localToWorld(lx, ly) {
  const { scale, panX, panY } = state.view;
  return {
    x: (lx - panX) / scale,
    y: (ly - panY) / scale,
  };
}

function resizeMapCanvas() {
  const wrap = mapCanvas.parentElement;
  if (!wrap) return;
  const dpr = window.devicePixelRatio || 1;
  const cssW = Math.max(1, wrap.clientWidth);
  const cssH = Math.max(1, wrap.clientHeight);
  mapCanvas.width = Math.floor(cssW * dpr);
  mapCanvas.height = Math.floor(cssH * dpr);
  mapCanvas.style.width = `${cssW}px`;
  mapCanvas.style.height = `${cssH}px`;
  mapCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
}

function fitMapView() {
  const wrap = mapCanvas.parentElement;
  if (!wrap || !state.chunks.length) return;
  const { width, height } = gridSize();
  const pad = 0.92;
  const scale = Math.min(wrap.clientWidth / width, wrap.clientHeight / height) * pad;
  state.view.scale = Math.min(state.view.maxScale, Math.max(state.view.minScale, scale || 1));
  state.view.panX = (wrap.clientWidth - width * state.view.scale) / 2;
  state.view.panY = (wrap.clientHeight - height * state.view.scale) / 2;
}

function centerViewOnChunk(chunk) {
  const wrap = mapCanvas.parentElement;
  if (!wrap) return;
  const cell = state.cell;
  const world = chunkToWorld(chunk.chunk_x, chunk.chunk_z);
  const cx = world.x + cell / 2;
  const cy = world.y + cell / 2;
  state.view.panX = wrap.clientWidth / 2 - cx * state.view.scale;
  state.view.panY = wrap.clientHeight / 2 - cy * state.view.scale;
  drawMap();
}

function scrollMapToChunk(chunk) {
  centerViewOnChunk(chunk);
}

function zoomAt(localX, localY, factor) {
  const before = localToWorld(localX, localY);
  const next = Math.min(
    state.view.maxScale,
    Math.max(state.view.minScale, state.view.scale * factor)
  );
  state.view.scale = next;
  state.view.panX = localX - before.x * next;
  state.view.panY = localY - before.y * next;
  drawMap();
}

function loadChunks(chunks, label) {
  if (!chunks.length) throw new Error("No chunks found");

  const byKey = new Map();
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  let maxMag = 0;
  let minMag = Infinity;
  const metricBounds = Object.fromEntries(
    METRIC_KEYS.map((k) => [k, { min: Infinity, max: -Infinity }])
  );

  for (const c of chunks) {
    byKey.set(chunkKey(c.chunk_x, c.chunk_z), c);
    minX = Math.min(minX, c.chunk_x);
    maxX = Math.max(maxX, c.chunk_x);
    minZ = Math.min(minZ, c.chunk_z);
    maxZ = Math.max(maxZ, c.chunk_z);
    for (const key of METRIC_KEYS) {
      const mag = Math.abs(c[key] - 1);
      maxMag = Math.max(maxMag, mag);
      if (mag > 0) minMag = Math.min(minMag, mag);
      metricBounds[key].min = Math.min(metricBounds[key].min, c[key]);
      metricBounds[key].max = Math.max(metricBounds[key].max, c[key]);
    }
  }

  state.chunks = chunks;
  state.byKey = byKey;
  state.minX = minX;
  state.maxX = maxX;
  state.minZ = minZ;
  state.maxZ = maxZ;
  state.maxMag = maxMag || 1e-6;
  state.minMag = Number.isFinite(minMag) ? minMag : state.maxMag * 1e-6;
  state.metricBounds = metricBounds;
  state.sourceLabel = label;
  state.selected = null;

  fillFilterDefaultsFromData();
  setStatus(`${label}: ${chunks.length} chunks  x ${minX}..${maxX}  z ${minZ}..${maxZ}`);
  filterStatus.textContent = `${chunks.length} / ${chunks.length} visible`;
  resizeMapCanvas();
  fitMapView();
  drawMap();
  drawWheel(null);
  updateDetail(null);
}

function drawMap() {
  if (!state.chunks.length) {
    resizeMapCanvas();
    const wrap = mapCanvas.parentElement;
    mapCtx.fillStyle = "#0c0e13";
    mapCtx.fillRect(0, 0, wrap?.clientWidth ?? 0, wrap?.clientHeight ?? 0);
    return;
  }

  resizeMapCanvas();
  const wrap = mapCanvas.parentElement;
  const cssW = wrap.clientWidth;
  const cssH = wrap.clientHeight;
  const cell = state.cell;
  const { scale, panX, panY } = state.view;
  const pad = Math.max(0.5, 1 / scale);

  mapCtx.fillStyle = "#0c0e13";
  mapCtx.fillRect(0, 0, cssW, cssH);

  mapCtx.save();
  mapCtx.translate(panX, panY);
  mapCtx.scale(scale, scale);

  for (const c of state.chunks) {
    const pass = chunkPassesFilters(c);
    const { rgb } = mixChunkColor(c);
    const { x, y } = chunkToWorld(c.chunk_x, c.chunk_z);
    mapCtx.fillStyle = pass ? rgbToCss(rgb) : rgbToCss(rgb, 0.12);
    mapCtx.fillRect(x + pad, y + pad, cell - pad * 2, cell - pad * 2);
  }

  if (state.selected) {
    const c = state.selected;
    const { x, y } = chunkToWorld(c.chunk_x, c.chunk_z);
    mapCtx.strokeStyle = "#ffffff";
    mapCtx.lineWidth = 2 / scale;
    mapCtx.strokeRect(x + 0.5 / scale, y + 0.5 / scale, cell - 1 / scale, cell - 1 / scale);
  }

  mapCtx.restore();
}

function canvasToChunk(clientX, clientY, { requireVisible = false } = {}) {
  if (!state.chunks.length) return null;
  const local = clientToLocal(clientX, clientY);
  const world = localToWorld(local.x, local.y);
  const cell = state.cell;
  const col = Math.floor(world.x / cell);
  const rowFromTop = Math.floor(world.y / cell);
  const chunk_x = state.minX + col;
  const chunk_z = state.maxZ - rowFromTop;
  const chunk = state.byKey.get(chunkKey(chunk_x, chunk_z)) ?? null;
  if (!chunk) return null;
  if (requireVisible && !chunkPassesFilters(chunk)) return null;
  return chunk;
}

function drawColorWheelBackground(ctx, cx, cy, radius) {
  const segments = 180;
  for (let i = 0; i < segments; i++) {
    const a0 = ((i / segments) * Math.PI * 2) - Math.PI / 2;
    const a1 = (((i + 1) / segments) * Math.PI * 2) - Math.PI / 2;
    const hue = (i / segments) * 360;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.arc(cx, cy, radius, a0, a1);
    ctx.closePath();
    ctx.fillStyle = rgbToCss(hslToRgb(hue, 0.85, 0.45), 0.35);
    ctx.fill();
  }

  // Radial fade toward center
  const grad = ctx.createRadialGradient(cx, cy, radius * 0.15, cx, cy, radius);
  grad.addColorStop(0, "rgba(12,14,19,0.85)");
  grad.addColorStop(1, "rgba(12,14,19,0.15)");
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.fill();

  ctx.strokeStyle = "rgba(255,255,255,0.2)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.stroke();
}

function polar(cx, cy, angleDeg, radius) {
  // 0° = red at east? Color wheel usually 0° at +x (east), but CSS HSL 0 is red.
  // Match HSL: 0° at east, counterclockwise in math coords... canvas y is down.
  // Use: angle 0 at top going clockwise to match typical color-wheel UX? 
  // Better: match hue wheel with 0° (red) at east, CCW in mathematical sense with y-down fix.
  const a = ((angleDeg - 90) * Math.PI) / 180; // put 0° (red) at top for readable pentagon labels
  return {
    x: cx + Math.cos(a) * radius,
    y: cy + Math.sin(a) * radius,
  };
}

function drawMixedRing(ctx, cx, cy, radius, rgb, ringWidth) {
  const mid = radius + ringWidth / 2;
  ctx.beginPath();
  ctx.arc(cx, cy, mid, 0, Math.PI * 2);
  ctx.strokeStyle = rgbToCss(rgb);
  ctx.lineWidth = ringWidth;
  ctx.lineCap = "butt";
  ctx.setLineDash([]);
  ctx.stroke();

  // Soft edges so the ring reads as a band, not a hard stroke
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.strokeStyle = "rgba(0,0,0,0.35)";
  ctx.lineWidth = 1.5;
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(cx, cy, radius + ringWidth, 0, Math.PI * 2);
  ctx.strokeStyle = "rgba(255,255,255,0.2)";
  ctx.lineWidth = 1.5;
  ctx.stroke();
}

function drawWheel(chunk) {
  const ctx = wheelCtx;
  const w = wheelCanvas.width;
  const h = wheelCanvas.height;
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = "#0c0e13";
  ctx.fillRect(0, 0, w, h);

  const cx = w / 2;
  const cy = h / 2;
  const ringWidth = 18;
  const radius = Math.min(w, h) * 0.36;
  const labelRadius = radius + ringWidth + 16;
  drawColorWheelBackground(ctx, cx, cy, radius);

  // Metric base-angle markers + dotted guides for inverted (+180°) positions
  METRIC_KEYS.forEach((_, i) => {
    const hue = metricHue(i);
    const p = polar(cx, cy, hue, radius);
    ctx.strokeStyle = "rgba(255,255,255,0.28)";
    ctx.setLineDash([]);
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(p.x, p.y);
    ctx.stroke();

    const invHue = (hue + 180) % 360;
    const inv = polar(cx, cy, invHue, radius);
    ctx.strokeStyle = "rgba(255,255,255,0.22)";
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(inv.x, inv.y);
    ctx.stroke();
    ctx.setLineDash([]);

    const label = polar(cx, cy, hue, labelRadius);
    ctx.fillStyle = rgbToCss(hslToRgb(hue, 0.9, 0.6));
    ctx.font = "12px Cascadia Mono, Consolas, monospace";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(SHORT[METRIC_KEYS[i]], label.x, label.y);

    const invLabel = polar(cx, cy, invHue, labelRadius);
    ctx.fillStyle = "rgba(154,163,181,0.75)";
    ctx.font = "10px Cascadia Mono, Consolas, monospace";
    ctx.fillText(`${SHORT[METRIC_KEYS[i]]}−`, invLabel.x, invLabel.y);
  });

  if (!chunk) {
    // Neutral placeholder ring when nothing is selected
    drawMixedRing(ctx, cx, cy, radius, { r: 0.22, g: 0.24, b: 0.28 }, ringWidth);
    ctx.fillStyle = "rgba(154,163,181,0.9)";
    ctx.font = "14px Segoe UI, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("Select a chunk", cx, cy);
    return;
  }

  const mix = mixChunkColor(chunk);
  const points = mix.parts.map((part) => {
    const t = wheelRadiusFraction(part.mag);
    const r = Math.max(8, t * radius * 0.92);
    const pt = polar(cx, cy, part.plotAngle, r);
    return { ...pt, part, r };
  });

  // Pentagon
  ctx.beginPath();
  points.forEach((p, i) => {
    if (i === 0) ctx.moveTo(p.x, p.y);
    else ctx.lineTo(p.x, p.y);
  });
  ctx.closePath();
  ctx.fillStyle = rgbToCss(mix.rgb, 0.28);
  ctx.fill();
  ctx.strokeStyle = rgbToCss(mix.rgb, 0.95);
  ctx.lineWidth = 2;
  ctx.stroke();

  // Vertices
  for (const p of points) {
    ctx.beginPath();
    ctx.arc(p.x, p.y, 6, 0, Math.PI * 2);
    ctx.fillStyle = rgbToCss(p.part.rgb);
    ctx.fill();
    ctx.strokeStyle = "#fff";
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }

  // Mixed color as a thick ring around the wheel
  drawMixedRing(ctx, cx, cy, radius, mix.rgb, ringWidth);
}

function updateDetail(chunk) {
  if (!chunk) {
    selectedLabel.textContent = "None";
    metricTable.innerHTML = "";
    mixReadout.textContent = "Select a chunk";
    return;
  }

  selectedLabel.textContent = `(${chunk.chunk_x}, ${chunk.chunk_z})`;
  const mix = mixChunkColor(chunk);

  const maxBar = Math.max(...mix.parts.map((p) => p.mag), 1e-12);
  metricTable.innerHTML = mix.parts
    .map((p) => {
      const width = Math.round((p.mag / maxBar) * 100);
      const invClass = p.inverted ? " inverted" : "";
      const exact = formatExact(p.delta);
      return `<div class="metric-row">
        ${metricNameHtml(p.key, METRIC_KEYS.indexOf(p.key))}
        <div class="metric-bar${invClass}"><span style="width:${width}%;background:${rgbToCss(p.rgb)}"></span></div>
        <span class="metric-value" title="${exact}">${formatSignedSci(p.delta)}</span>
      </div>`;
    })
    .join("");

  const exactSum = formatExact(mix.rawMagSum);
  mixReadout.innerHTML = `${rgbToHex(mix.rgb)}<br/><span title="${exactSum}">‖Δ‖₁ = ${formatSci(mix.rawMagSum)}</span>`;
}

function selectChunk(chunk) {
  state.selected = chunk;
  drawMap();
  drawWheel(chunk);
  updateDetail(chunk);
}

function refreshHueDependentUi() {
  metricFiltersEl.querySelectorAll(".metric-filter").forEach((row) => {
    const key = row.dataset.key;
    const index = METRIC_KEYS.indexOf(key);
    const enable = row.querySelector(".enable");
    const checkbox = enable?.querySelector("input");
    if (!enable || !checkbox || index < 0) return;
    enable.innerHTML = "";
    enable.appendChild(checkbox);
    enable.insertAdjacentHTML("beforeend", metricNameHtml(key, index));
  });
  drawMap();
  if (state.selected) {
    drawWheel(state.selected);
    updateDetail(state.selected);
  } else {
    drawWheel(null);
  }
}

async function ingestFile(file) {
  setStatus(`Reading ${file.name}…`);
  const name = file.name.toLowerCase();
  try {
    if (name.endsWith(".dat") || name.endsWith(".nbt")) {
      const buf = await file.arrayBuffer();
      const root = await parseNbtFile(buf);
      const chunks = extractChunks(root);
      loadChunks(chunks, file.name);
      return;
    }
    if (name.endsWith(".json")) {
      const text = await file.text();
      const doc = JSON.parse(text);
      const chunks = extractChunks(doc);
      loadChunks(chunks, file.name);
      return;
    }
    // Sniff: gzip magic → NBT, else try JSON
    const buf = await file.arrayBuffer();
    const bytes = new Uint8Array(buf);
    if (bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) {
      const root = await parseNbtFile(buf);
      loadChunks(extractChunks(root), file.name);
      return;
    }
    const text = new TextDecoder().decode(bytes);
    const doc = JSON.parse(text);
    loadChunks(extractChunks(doc), file.name);
  } catch (err) {
    console.error(err);
    setStatus(`Failed: ${err.message || err}`, true);
  }
}

fileInput.addEventListener("change", () => {
  const file = fileInput.files?.[0];
  if (file) ingestFile(file);
  fileInput.value = "";
});

gotoBtn.addEventListener("click", gotoCoordinates);
gotoX.addEventListener("keydown", (e) => {
  if (e.key === "Enter") gotoCoordinates();
});
gotoZ.addEventListener("keydown", (e) => {
  if (e.key === "Enter") gotoCoordinates();
});

for (const el of [coordFilterEnabled, xMinInput, xMaxInput, zMinInput, zMaxInput]) {
  el.addEventListener("change", applyFilters);
  el.addEventListener("input", applyFilters);
}
resetFiltersBtn.addEventListener("click", resetFilters);

logWheelScale.addEventListener("change", () => {
  drawMap();
  if (state.selected) {
    drawWheel(state.selected);
    updateDetail(state.selected);
  } else {
    drawWheel(null);
  }
});

hueRotate.addEventListener("input", () => {
  hueRotateReadout.textContent = `${hueOffset()}°`;
  refreshHueDependentUi();
});

mapCanvas.addEventListener("mousemove", (e) => {
  if (panDrag.active) return;
  const chunk = canvasToChunk(e.clientX, e.clientY);
  if (!chunk) {
    hoverInfo.textContent = "Empty";
    return;
  }
  const filtered = !chunkPassesFilters(chunk);
  hoverInfo.textContent = `(${chunk.chunk_x}, ${chunk.chunk_z})${filtered ? " · filtered" : ""}`;
});

mapCanvas.addEventListener("click", (e) => {
  if (e.button !== 0 || panDrag.moved) return;
  const chunk = canvasToChunk(e.clientX, e.clientY);
  if (chunk) selectChunk(chunk);
});

mapCanvas.addEventListener("contextmenu", (e) => {
  e.preventDefault();
});

mapCanvas.addEventListener(
  "wheel",
  (e) => {
    e.preventDefault();
    const local = clientToLocal(e.clientX, e.clientY);
    const direction = e.deltaY < 0 ? 1 : -1;
    const intensity = Math.min(0.35, Math.abs(e.deltaY) / 120);
    const factor =
      direction > 0
        ? 1 + 0.18 + intensity * 0.15
        : 1 / (1 + 0.18 + intensity * 0.15);
    zoomAt(local.x, local.y, factor);
  },
  { passive: false }
);

mapCanvas.addEventListener("mousedown", (e) => {
  if (e.button === 0) {
    panDrag.moved = false;
    return;
  }
  if (e.button !== 2) return;
  e.preventDefault();
  panDrag.active = true;
  panDrag.moved = false;
  panDrag.lastX = e.clientX;
  panDrag.lastY = e.clientY;
  mapCanvas.classList.add("is-panning");
});

window.addEventListener("mousemove", (e) => {
  if (!panDrag.active) return;
  const dx = e.clientX - panDrag.lastX;
  const dy = e.clientY - panDrag.lastY;
  if (dx !== 0 || dy !== 0) panDrag.moved = true;
  state.view.panX += dx;
  state.view.panY += dy;
  panDrag.lastX = e.clientX;
  panDrag.lastY = e.clientY;
  drawMap();
});

window.addEventListener("mouseup", () => {
  if (!panDrag.active) return;
  panDrag.active = false;
  mapCanvas.classList.remove("is-panning");
});

window.addEventListener("blur", () => {
  panDrag.active = false;
  mapCanvas.classList.remove("is-panning");
});

const mapWrap = mapCanvas.parentElement;
if (mapWrap && typeof ResizeObserver === "function") {
  new ResizeObserver(() => {
    if (!state.chunks.length) {
      drawMap();
      return;
    }
    drawMap();
  }).observe(mapWrap);
}

buildMetricFilterUi();
drawWheel(null);

// Auto-load bundled JSON if present; otherwise prompt for .dat
(async () => {
  try {
    const res = await fetch("./chunks.json", { cache: "no-store" });
    if (res.ok) {
      const doc = await res.json();
      loadChunks(extractChunks(doc), "chunks.json");
      setStatus(
        statusEl.textContent + " — or load a .dat via the button"
      );
      return;
    }
  } catch {
    /* ignore missing default */
  }
  setStatus("Load a .dat (or JSON) file to begin");
})();
