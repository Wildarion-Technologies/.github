import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';

// ============================================================================
// CONFIGURATION
// ============================================================================
const OUTPUT_DIR = process.env.TOKEN_MONITOR_CARD_DIR
  || path.join(process.cwd(), '..', 'assets');
const FONTS_PATH = process.env.TOKEN_MONITOR_CARD_FONTS
  || path.join(process.cwd(), 'scripts', 'fonts.json');

// API endpoint for real data (local tracker or remote)
const STATS_API = process.env.TOKEN_MONITOR_STATS_API
  || 'http://localhost:3456/api/public/stats';

const WIDTH = 840;
const HEIGHT = 270;

// Chart configuration
const CHART_CONFIG = {
  interpolation: 'catmull-rom',  // 'catmull-rom' | 'monotone' | 'cubic-bezier' | 'natural-spline' | 'linear-rounded' | 'area'
  tension: 0.4,
  catmullRomAlpha: 0.5,
  baseline: 168,
  lineStart: 190,
  lineEnd: 650,
  dataStart: 246,
  amplitude: 22,
  drawDuration: 2.4,
  pulseDuration: 9,
  enablePulse: true,
  enableComet: true,
  smoothWindow: 3,
};

// Wildarion brand themes
const THEMES = {
  dark: {
    headline: '#F0F6FC',
    number: '#C9D1D9',
    muted: '#8B949E',
    accent: '#6366f1',
    pulse: '#a5b4fc',
    gradientStart: '#6366f1',
    gradientEnd: '#8b5cf6',
    gradientAngle: 90,
  },
  light: {
    headline: '#1F2328',
    number: '#3D444D',
    muted: '#6E7781',
    accent: '#4f46e5',
    pulse: '#818cf8',
    gradientStart: '#4f46e5',
    gradientEnd: '#7c3aed',
    gradientAngle: 90,
  },
};

// ============================================================================
// UTILITIES
// ============================================================================
function escapeXml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function exactNumber(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.round(n).toLocaleString('en-US');
}

function fmt(v) { return Number(v.toFixed(2)); }

// ============================================================================
// INTERPOLATION METHODS
// ============================================================================

function catmullRomPath(points, alpha = 0.5) {
  const n = points.length;
  if (n < 2) return points.map(([x, y]) => `M${fmt(x)} ${fmt(y)}`).join(' ');
  if (n === 2) return `M${fmt(points[0][0])} ${fmt(points[0][1])} L${fmt(points[1][0])} ${fmt(points[1][1])}`;

  const p = [...points];
  p.unshift([2 * points[0][0] - points[1][0], points[0][1]]);
  p.push([2 * points[n - 1][0] - points[n - 2][0], points[n - 1][1]]);

  let d = `M${fmt(points[0][0])} ${fmt(points[0][1])}`;
  for (let i = 0; i < n - 1; i++) {
    const p0 = p[i], p1 = p[i + 1], p2 = p[i + 2], p3 = p[i + 3];
    const t1 = alpha * Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
    const t2 = alpha * Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
    const t3 = alpha * Math.hypot(p3[0] - p2[0], p3[1] - p2[1]);

    const cp1x = p1[0] + (p2[0] - p0[0]) * t1 / (t1 + t2);
    const cp1y = p1[1] + (p2[1] - p0[1]) * t1 / (t1 + t2);
    const cp2x = p2[0] - (p3[0] - p1[0]) * t2 / (t2 + t3);
    const cp2y = p2[1] - (p3[1] - p1[1]) * t2 / (t2 + t3);

    d += ` C${fmt(cp1x)} ${fmt(cp1y)} ${fmt(cp2x)} ${fmt(cp2y)} ${fmt(p2[0])} ${fmt(p2[1])}`;
  }
  return d;
}

function monotonePath(points) {
  const n = points.length;
  if (n === 0) return '';
  if (n === 1) return `M${fmt(points[0][0])} ${fmt(points[0][1])}`;
  const dx = [], dy = [], slope = [];
  for (let i = 0; i < n - 1; i++) {
    dx.push(points[i + 1][0] - points[i][0]);
    dy.push(points[i + 1][1] - points[i][1]);
    slope.push(dy[i] / dx[i]);
  }
  const m = [slope[0]];
  for (let i = 1; i < n - 1; i++) {
    if (slope[i - 1] * slope[i] <= 0) m.push(0);
    else {
      const w1 = 2 * dx[i] + dx[i - 1];
      const w2 = dx[i] + 2 * dx[i - 1];
      m.push((w1 + w2) / (w1 / slope[i - 1] + w2 / slope[i]));
    }
  }
  m.push(slope[n - 2]);
  let d = `M${fmt(points[0][0])} ${fmt(points[0][1])}`;
  for (let i = 0; i < n - 1; i++) {
    const h = dx[i] / 3;
    d += ` C${fmt(points[i][0] + h)} ${fmt(points[i][1] + m[i] * h)} ${fmt(points[i + 1][0] - h)} ${fmt(points[i + 1][1] - m[i + 1] * h)} ${fmt(points[i + 1][0])} ${fmt(points[i + 1][1])}`;
  }
  return d;
}

function cubicBezierPath(points, tension = 0.4) {
  const n = points.length;
  if (n < 2) return monotonePath(points);
  if (n === 2) return `M${fmt(points[0][0])} ${fmt(points[0][1])} L${fmt(points[1][0])} ${fmt(points[1][1])}`;

  let d = `M${fmt(points[0][0])} ${fmt(points[0][1])}`;
  for (let i = 0; i < n - 1; i++) {
    const p0 = points[i - 1] || points[i];
    const p1 = points[i];
    const p2 = points[i + 1];
    const p3 = points[i + 2] || points[i + 1];

    const cp1x = p1[0] + (p2[0] - p0[0]) * tension / 3;
    const cp1y = p1[1] + (p2[1] - p0[1]) * tension / 3;
    const cp2x = p2[0] - (p3[0] - p1[0]) * tension / 3;
    const cp2y = p2[1] - (p3[1] - p1[1]) * tension / 3;

    d += ` C${fmt(cp1x)} ${fmt(cp1y)} ${fmt(cp2x)} ${fmt(cp2y)} ${fmt(p2[0])} ${fmt(p2[1])}`;
  }
  return d;
}

function naturalSplinePath(points) {
  const n = points.length;
  if (n < 3) return monotonePath(points);

  const x = points.map(p => p[0]);
  const y = points.map(p => p[1]);
  const h = [], alpha = new Array(n).fill(0);

  for (let i = 0; i < n - 1; i++) h[i] = x[i + 1] - x[i];
  for (let i = 1; i < n - 1; i++) {
    alpha[i] = 3 * ((y[i + 1] - y[i]) / h[i] - (y[i] - y[i - 1]) / h[i - 1]);
  }

  const l = new Array(n).fill(1);
  const mu = new Array(n).fill(0);
  const z = new Array(n).fill(0);

  for (let i = 1; i < n - 1; i++) {
    l[i] = 2 * (x[i + 1] - x[i - 1]) - h[i - 1] * mu[i - 1];
    mu[i] = h[i] / l[i];
    z[i] = (alpha[i] - h[i - 1] * z[i - 1]) / l[i];
  }

  const c2 = new Array(n).fill(0);
  for (let i = n - 2; i >= 0; i--) c2[i] = z[i] - mu[i] * c2[i + 1];

  let path = `M${fmt(x[0])} ${fmt(y[0])}`;
  for (let i = 0; i < n - 1; i++) {
    const a = y[i];
    const b = (y[i + 1] - y[i]) / h[i] - h[i] * (c2[i + 1] + 2 * c2[i]) / 3;
    const c = c2[i];
    const d = (c2[i + 1] - c2[i]) / (3 * h[i]);
    for (let s = 1; s <= 10; s++) {
      const t = s / 10;
      const dx = t * h[i];
      const px = x[i] + dx;
      const py = a + b * dx + c * dx * dx + d * dx * dx * dx;
      path += ` L${fmt(px)} ${fmt(py)}`;
    }
  }
  return path;
}

function linearRoundedPath(points, radius = 8) {
  const n = points.length;
  if (n < 2) return `M${fmt(points[0][0])} ${fmt(points[0][1])}`;

  let d = `M${fmt(points[0][0])} ${fmt(points[0][1])}`;
  for (let i = 1; i < n - 1; i++) {
    const [x0, y0] = points[i - 1];
    const [x1, y1] = points[i];
    const [x2, y2] = points[i + 1];

    const v1x = x0 - x1, v1y = y0 - y1;
    const v2x = x2 - x1, v2y = y2 - y1;
    const l1 = Math.hypot(v1x, v1y);
    const l2 = Math.hypot(v2x, v2y);
    if (l1 === 0 || l2 === 0) continue;

    const n1x = v1x / l1, n1y = v1y / l1;
    const n2x = v2x / l2, n2y = v2y / l2;

    const bisectorX = n1x + n2x;
    const bisectorY = n1y + n2y;
    const bisectorLen = Math.hypot(bisectorX, bisectorY);
    if (bisectorLen === 0) continue;

    const r = Math.min(radius, l1 / 2, l2 / 2);
    const angle = Math.acos(Math.max(-1, Math.min(1, -(n1x * n2x + n1y * n2y))));
    const centerDist = r / Math.sin(angle / 2);

    const cx = x1 + (bisectorX / bisectorLen) * centerDist;
    const cy = y1 + (bisectorY / bisectorLen) * centerDist;

    const startX = x1 - n1x * r;
    const startY = y1 - n1y * r;
    const endX = x1 + n2x * r;
    const endY = y1 + n2y * r;

    const cross = (startX - cx) * (endY - cy) - (startY - cy) * (endX - cx);
    const sweep = cross > 0 ? 1 : 0;

    d += ` L${fmt(startX)} ${fmt(startY)}`;
    d += ` A${fmt(r)} ${fmt(r)} 0 0 ${sweep} ${fmt(endX)} ${fmt(endY)}`;
  }
  const [lx, ly] = points[n - 1];
  d += ` L${fmt(lx)} ${fmt(ly)}`;
  return d;
}

function areaPath(points, baseline) {
  const linePath = catmullRomPath(points, 0.5);
  const last = points[points.length - 1];
  const first = points[0];
  return `${linePath} L${fmt(last[0])} ${fmt(baseline)} L${fmt(first[0])} ${fmt(baseline)} Z`;
}

function buildPath(points, config) {
  switch (config.interpolation) {
    case 'catmull-rom': return catmullRomPath(points, config.catmullRomAlpha);
    case 'monotone': return monotonePath(points);
    case 'cubic-bezier': return cubicBezierPath(points, config.tension);
    case 'natural-spline': return naturalSplinePath(points);
    case 'linear-rounded': return linearRoundedPath(points);
    case 'area': return areaPath(points, config.baseline);
    default: return monotonePath(points);
  }
}

function smoothSeries(values, window = 3) {
  if (window <= 1) return values;
  const half = Math.floor(window / 2);
  return values.map((v, i) => {
    let sum = 0, count = 0;
    for (let j = -half; j <= half; j++) {
      const idx = Math.max(0, Math.min(values.length - 1, i + j));
      sum += values[idx];
      count++;
    }
    return sum / count;
  });
}

function buildHairlinePoints(daily, config) {
  const { baseline, lineStart, lineEnd, dataStart, amplitude } = config;

  if (daily.length < 2) {
    return { points: [[lineStart, baseline], [lineEnd, baseline]], endX: lineEnd, endY: baseline };
  }

  const series = smoothSeries(daily, config.smoothWindow);
  const max = Math.max(...series, 1);
  const span = lineEnd - dataStart;

  const points = [
    [lineStart, baseline],
    [dataStart - 22, baseline],
  ];

  series.forEach((tokens, i) => {
    const x = dataStart + (span * i) / (series.length - 1);
    const v = (tokens / max) ** 0.75;
    points.push([x, baseline - v * amplitude]);
  });

  const last = points[points.length - 1];
  return { points, endX: last[0], endY: last[1] };
}

// ============================================================================
// DATA FETCHING
// ============================================================================

async function fetchRealStats() {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10000);

  try {
    console.log(`Fetching stats from ${STATS_API}...`);
    const response = await fetch(STATS_API, {
      signal: controller.signal,
      headers: { accept: 'application/json' },
    });

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}: ${response.statusText}`);
    }

    const data = await response.json();
    console.log('Received data:', JSON.stringify(data).slice(0, 500));

    return normalizeStats(data);
  } catch (error) {
    console.warn(`Failed to fetch real stats: ${error.message}`);
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

function normalizeStats(data) {
  const periods = data?.periods || {};
  const summary = data?.historyPreview?.summary || {};
  const daily = Array.isArray(data?.historyPreview?.daily) ? data.historyPreview.daily : [];

  return {
    totalTokens: periods.allTime?.totalTokens ?? summary.totalTokens,
    currentStreak: summary.currentStreak,
    daily: daily
      .map((d) => Number(d?.tokens))
      .filter((n) => Number.isFinite(n) && n >= 0),
  };
}

// Fallback mock data (used when API unavailable)
function generateMockStats() {
  const now = new Date();
  const daily = [];
  let baseTokens = 45000;

  for (let i = 29; i >= 0; i--) {
    const date = new Date(now);
    date.setDate(date.getDate() - i);

    const isWeekend = date.getDay() === 0 || date.getDay() === 6;
    const weekendFactor = isWeekend ? 0.35 : 1.0;

    const dayOfWeek = date.getDay();
    const weekFactor = [0.65, 0.85, 1.1, 1.15, 1.08, 0.9, 0.6][dayOfWeek];

    const noise = 0.75 + Math.random() * 0.5;
    const growthFactor = 1 + (29 - i) * 0.006;
    const spike = Math.random() < 0.08 ? 1.5 + Math.random() * 0.8 : 1.0;

    const tokens = Math.round(baseTokens * weekendFactor * weekFactor * noise * growthFactor * spike);
    daily.push(tokens);
  }

  const totalTokens = daily.reduce((a, b) => a + b, 0) * 12;
  const currentStreak = 45 + Math.floor(Math.random() * 10);

  return { totalTokens, currentStreak, daily };
}

// ============================================================================
// RENDER
// ============================================================================

let FONTS;
try {
  FONTS = JSON.parse(await readFile(FONTS_PATH, 'utf8'));
  console.log('Loaded custom fonts from', FONTS_PATH);
} catch {
  console.warn('Using system fonts fallback');
  FONTS = {
    faces: [],
    headline: { family: "'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif", size: 42, weight: 600, tracking: "-.4", italicName: false },
    mono: { family: "'Geist Mono', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace", size: 14.5, tracking: ".2" },
  };
}

function renderSvg(stats, theme) {
  const t = THEMES[theme];
  const total = exactNumber(stats.totalTokens);
  const streak = Number(stats.currentStreak);
  const totalText = total ? `${total} tokens` : 'tokens — warming up';
  const streakText = Number.isFinite(streak) && streak > 0
    ? ` · ${Math.round(streak)}-day streak`
    : '';

  const { points, endX, endY } = buildHairlinePoints(stats.daily, CHART_CONFIG);
  const path = buildPath(points, CHART_CONFIG);

  const alt = `Hello, I am Wildarion. ${totalText}${streakText}, live from Token Monitor.`;

  const animations = `
    .headline { animation: rise .9s cubic-bezier(.2,.6,.2,1) both; }
    .hairline { stroke-dasharray: 1 2; animation: draw ${CHART_CONFIG.drawDuration}s cubic-bezier(.45,0,.2,1) .4s both; }
    ${CHART_CONFIG.enablePulse ? `.pulse { animation: comet ${CHART_CONFIG.pulseDuration}s linear 4s infinite; }` : ''}
    .now { transform-box: fill-box; transform-origin: center; animation: fade .7s ease-out 2.5s both${CHART_CONFIG.enableComet ? ', beat ' + CHART_CONFIG.pulseDuration + 's ease-in-out 4s infinite' : ''}; }
    .counter { animation: fade .8s ease-out 1.5s both; }
    @keyframes rise { from { opacity: 0; transform: translateY(7px); } to { opacity: 1; transform: none; } }
    @keyframes draw { from { stroke-dashoffset: 1.35; } to { stroke-dashoffset: 0; } }
    @keyframes fade { from { opacity: 0; } to { opacity: 1; } }
    @keyframes comet {
      0% { stroke-dashoffset: .2; animation-timing-function: cubic-bezier(.5,.05,.55,.95); }
      26% { stroke-dashoffset: -.93; animation-timing-function: linear; }
      30%, 100% { stroke-dashoffset: -1.14; }
    }
    @keyframes beat { 0%, 26% { transform: none; } 31% { transform: scale(1.5); } 43%, 100% { transform: none; } }
    @media (prefers-reduced-motion: reduce) {
      .headline, .hairline, .pulse, .now, .counter { animation: none; }
    }
  `;

  const isArea = CHART_CONFIG.interpolation === 'area';
  const areaFill = isArea ? `fill="url(#areaGrad)"` : 'fill="none"';

  return `<svg width="${WIDTH}" height="${HEIGHT}" viewBox="0 0 ${WIDTH} ${HEIGHT}" fill="none" xmlns="http://www.w3.org/2000/svg" role="img" aria-labelledby="title desc">
  <title id="title">Hello, I am Wildarion</title>
  <desc id="desc">${escapeXml(alt)}</desc>
  <defs>
    <linearGradient id="rule" x1="190" y1="0" x2="${WIDTH - 190}" y2="0" gradientUnits="userSpaceOnUse">
      <stop offset="0" stop-color="${t.gradientStart}" stop-opacity="0"/>
      <stop offset=".16" stop-color="${t.gradientStart}" stop-opacity=".55"/>
      <stop offset=".5" stop-color="${t.gradientEnd}"/>
      <stop offset="1" stop-color="${t.gradientEnd}"/>
    </linearGradient>
    ${isArea ? `
    <linearGradient id="areaGrad" x1="0" y1="${CHART_CONFIG.baseline}" x2="0" y2="0" gradientUnits="userSpaceOnUse">
      <stop offset="0" stop-color="${t.gradientStart}" stop-opacity=".35"/>
      <stop offset="1" stop-color="${t.gradientEnd}" stop-opacity="0"/>
    </linearGradient>` : ''}
    ${CHART_CONFIG.enablePulse ? `
    <linearGradient id="pulseGrad" x1="190" y1="0" x2="${WIDTH - 190}" y2="0" gradientUnits="userSpaceOnUse">
      <stop offset="0" stop-color="${t.pulse}" stop-opacity="0"/>
      <stop offset=".16" stop-color="${t.pulse}" stop-opacity=".6"/>
      <stop offset=".5" stop-color="${t.pulse}"/>
      <stop offset="1" stop-color="${t.pulse}"/>
    </linearGradient>` : ''}
    <filter id="soften" x="-5%" y="-300%" width="110%" height="700%">
      <feGaussianBlur stdDeviation=".6"/>
    </filter>
  </defs>
  <style>
${FONTS.faces.map((f) => `    @font-face { font-family: '${f.family}'; font-style: ${f.style}; font-weight: ${f.weight}; src: url(data:font/woff2;base64,${f.b64}) format('woff2'); }`).join('\n')}
    .headline { font-family: ${FONTS.headline.family}; }
    .counter { font-family: ${FONTS.mono.family}; font-variant-numeric: tabular-nums; }
    ${animations}
  </style>
  ${isArea ? `
  <path class="hairline" ${areaFill} d="${path}" stroke="url(#rule)" stroke-width="1.5"/>` : `
  <path class="hairline" pathLength="1" d="${path}" stroke="url(#rule)" stroke-width="1.5" fill="none"/>
  ${CHART_CONFIG.enablePulse ? `<path class="pulse" pathLength="1" d="${path}" stroke="url(#pulseGrad)" stroke-width="1.8" stroke-dasharray=".07 1.35" stroke-dashoffset=".2" filter="url(#soften)" opacity=".85" fill="none"/>` : ''}
  <circle class="now" cx="${endX}" cy="${endY}" r="2.4" fill="${t.accent}"/>`}
  <text class="headline" x="${WIDTH / 2}" y="102" text-anchor="middle" fill="${t.headline}" font-size="${FONTS.headline.size}" font-weight="${FONTS.headline.weight}" letter-spacing="${FONTS.headline.tracking}">Hello, I am ${FONTS.headline.italicName ? '<tspan font-style="italic">Wildarion</tspan>' : 'Wildarion'}</text>
  <text class="counter" x="${WIDTH / 2}" y="219" text-anchor="middle" font-size="${FONTS.mono.size}" letter-spacing="${FONTS.mono.tracking}"><tspan fill="${t.number}">${escapeXml(totalText)}</tspan><tspan fill="${t.muted}">${escapeXml(streakText)}</tspan></text>
</svg>
`;
}

// ============================================================================
// MAIN
// ============================================================================

async function main() {
  await mkdir(OUTPUT_DIR, { recursive: true });

  let stats;
  try {
    stats = await fetchRealStats();
    console.log('Using REAL data from API');
  } catch (error) {
    console.warn('Falling back to mock data');
    stats = generateMockStats();
  }

  console.log('Stats:', {
    totalTokens: stats.totalTokens?.toLocaleString(),
    currentStreak: stats.currentStreak,
    dailyPoints: stats.daily.length,
    config: CHART_CONFIG.interpolation,
  });

  for (const theme of ['dark', 'light']) {
    const file = path.join(OUTPUT_DIR, `token-monitor-${theme}.svg`);
    await writeFile(file, renderSvg(stats, theme), 'utf8');
    console.log(`Rendered ${file}`);
  }
}

await main();