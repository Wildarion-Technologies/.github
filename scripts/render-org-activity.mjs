import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const OUTPUT_DIR = process.env.DASHBOARD_CARD_DIR || path.join(ROOT_DIR, 'assets');
const FONTS_PATH = process.env.DASHBOARD_CARD_FONTS || path.join(__dirname, 'fonts.json');
const DATA_FILE = path.join(ROOT_DIR, 'data', 'wildarion-activity.json');

const WIDTH = 840;
const HEIGHT = 270;

const THEMES = {
  dark: {
    headline: '#F0F6FC',
    number: '#C9D1D9',
    muted: '#8B949E',
    accent: '#6366f1',
    pulse: '#a5b4fc',
    gradientStart: '#6366f1',
    gradientEnd: '#8b5cf6',
  },
  light: {
    headline: '#1F2328',
    number: '#3D444D',
    muted: '#6E7781',
    accent: '#4f46e5',
    pulse: '#818cf8',
    gradientStart: '#4f46e5',
    gradientEnd: '#7c3aed',
  },
};

function escapeXml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function exactNumber(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(n).toLocaleString('en-US');
}

function fmt(v) {
  return Number(v.toFixed(2));
}

function catmullRomPath(points, alpha = 0.5) {
  const n = points.length;
  if (n < 2) return points.map(([x, y]) => `M${fmt(x)} ${fmt(y)}`).join(' ');
  if (n === 2) return `M${fmt(points[0][0])} ${fmt(points[0][1])} L${fmt(points[1][0])} ${fmt(points[1][1])}`;
  const p = [...points];
  p.unshift([2 * points[0][0] - points[1][0], points[0][1]]);
  p.push([2 * points[n - 1][0] - points[n - 2][0], points[n - 1][1]]);
  let d = `M${fmt(points[0][0])} ${fmt(points[0][1])}`;
  for (let i = 0; i < n - 1; i++) {
    const p0 = p[i];
    const p1 = p[i + 1];
    const p2 = p[i + 2];
    const p3 = p[i + 3];
    const t1 = alpha * Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
    const t2 = alpha * Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
    const t3 = alpha * Math.hypot(p3[0] - p2[0], p3[1] - p2[1]);
    const cp1x = t1 + t2 === 0 ? p1[0] : p1[0] + ((p2[0] - p0[0]) * t1) / (t1 + t2);
    const cp1y = t1 + t2 === 0 ? p1[1] : p1[1] + ((p2[1] - p0[1]) * t1) / (t1 + t2);
    const cp2x = t2 + t3 === 0 ? p2[0] : p2[0] - ((p3[0] - p1[0]) * t2) / (t2 + t3);
    const cp2y = t2 + t3 === 0 ? p2[1] : p2[1] - ((p3[1] - p1[1]) * t2) / (t2 + t3);
    d += ` C${fmt(cp1x)} ${fmt(cp1y)} ${fmt(cp2x)} ${fmt(cp2y)} ${fmt(p2[0])} ${fmt(p2[1])}`;
  }
  return d;
}

function smoothSeries(values, window = 3) {
  if (window <= 1) return values;
  const half = Math.floor(window / 2);
  return values.map((_, i) => {
    let sum = 0;
    let count = 0;
    for (let j = -half; j <= half; j++) {
      const idx = Math.max(0, Math.min(values.length - 1, i + j));
      sum += values[idx];
      count++;
    }
    return sum / count;
  });
}

function buildHairlinePoints(daily) {
  const baseline = 168;
  const lineStart = 190;
  const lineEnd = WIDTH - 190;
  const dataStart = lineStart + 56;
  const amplitude = 19;

  if (!Array.isArray(daily) || daily.length < 2) {
    return { points: [[lineStart, baseline], [lineEnd, baseline]], endX: lineEnd, endY: baseline };
  }

  const series = smoothSeries(daily);
  const max = Math.max(...series, 1);
  const span = lineEnd - dataStart;

  const points = [
    [lineStart, baseline],
    [dataStart - 22, baseline],
  ];

  series.forEach((val, i) => {
    const x = dataStart + (span * i) / (series.length - 1);
    const v = (val / max) ** 0.75;
    points.push([x, baseline - v * amplitude]);
  });

  const last = points[points.length - 1];
  return { points, endX: last[0], endY: last[1] };
}

function pluralize(value, singular, plural) {
  return Number(value) === 1 ? singular : plural;
}

function renderSvg(data, theme) {
  const t = THEMES[theme];
  const pushVal = Math.max(0, Math.round(Number(data.totalPushes) || 0));
  const commitVal = Math.max(0, Math.round(Number(data.totalCommits) || 0));
  const streak = Math.max(0, Math.round(Number(data.currentStreak) || 0));

  const pushCount = exactNumber(pushVal) ?? '0';
  const commitCount = exactNumber(commitVal) ?? '0';
  const totalText = `${pushCount} ${pluralize(pushVal, 'push', 'pushes')} · ${commitCount} ${pluralize(commitVal, 'commit', 'commits')}`;
  const streakText = ` · ${streak}-day streak`;

  const { points, endX, endY } = buildHairlinePoints(data.dailyPushes);
  const pathD = catmullRomPath(points, 0.5);
  const alt = `We are Wildarion Technologies. ${totalText}${streakText}.`;

  return `<svg width="${WIDTH}" height="${HEIGHT}" viewBox="0 0 ${WIDTH} ${HEIGHT}" fill="none" xmlns="http://www.w3.org/2000/svg" role="img" aria-labelledby="title desc">
  <title id="title">We are Wildarion Technologies</title>
  <desc id="desc">${escapeXml(alt)}</desc>
  <defs>
    <linearGradient id="rule" x1="190" y1="0" x2="${WIDTH - 190}" y2="0" gradientUnits="userSpaceOnUse">
      <stop offset="0" stop-color="${t.gradientStart}" stop-opacity="0"/>
      <stop offset=".16" stop-color="${t.gradientStart}" stop-opacity=".55"/>
      <stop offset=".5" stop-color="${t.gradientEnd}"/>
      <stop offset="1" stop-color="${t.gradientEnd}"/>
    </linearGradient>
    <linearGradient id="pulseGrad" x1="190" y1="0" x2="${WIDTH - 190}" y2="0" gradientUnits="userSpaceOnUse">
      <stop offset="0" stop-color="${t.pulse}" stop-opacity="0"/>
      <stop offset=".16" stop-color="${t.pulse}" stop-opacity=".6"/>
      <stop offset=".5" stop-color="${t.pulse}"/>
      <stop offset="1" stop-color="${t.pulse}"/>
    </linearGradient>
    <filter id="soften" x="-5%" y="-300%" width="110%" height="700%">
      <feGaussianBlur stdDeviation=".6"/>
    </filter>
  </defs>
  <style>
${FONTS.faces.map((f) => `    @font-face { font-family: '${f.family}'; font-style: ${f.style}; font-weight: ${f.weight}; src: url(data:font/woff2;base64,${f.b64}) format('woff2'); }`).join('\n')}
    .headline { font-family: ${FONTS.headline.family}; }
    .counter { font-family: ${FONTS.mono.family}; font-variant-numeric: tabular-nums; }
    .headline { animation: rise .9s cubic-bezier(.2,.6,.2,1) both; }
    .hairline { stroke-dasharray: 1 2; animation: draw 2.4s cubic-bezier(.45,0,.2,1) .4s both; }
    .pulse { animation: comet 9s linear 4s infinite; }
    .now { transform-box: fill-box; transform-origin: center; animation: fade .7s ease-out 2.5s both, beat 9s ease-in-out 4s infinite; }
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
  </style>
  <text class="headline" x="${WIDTH / 2}" y="102" text-anchor="middle" fill="${t.headline}" font-size="${FONTS.headline.size}" font-weight="${FONTS.headline.weight}" letter-spacing="${FONTS.headline.tracking}">We are Wildarion Technologies</text>
  <path class="hairline" pathLength="1" d="${pathD}" stroke="url(#rule)" stroke-width="1.5"/>
  <path class="pulse" pathLength="1" d="${pathD}" stroke="url(#pulseGrad)" stroke-width="1.8" stroke-dasharray=".07 1.35" stroke-dashoffset=".2" filter="url(#soften)" opacity=".85"/>
  <circle class="now" cx="${fmt(endX)}" cy="${fmt(endY)}" r="2.4" fill="${t.accent}"/>
  <text class="counter" x="${WIDTH / 2}" y="219" text-anchor="middle" font-size="${FONTS.mono.size}" letter-spacing="${FONTS.mono.tracking}"><tspan fill="${t.number}">${escapeXml(totalText)}</tspan><tspan fill="${t.muted}">${escapeXml(streakText)}</tspan></text>
</svg>
`;
}

let FONTS;
try {
  FONTS = JSON.parse(await readFile(FONTS_PATH, 'utf8'));
} catch {
  FONTS = {
    faces: [],
    headline: { family: "'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif", size: 38, weight: 600, tracking: '-.4', italicName: false },
    mono: { family: "'Geist Mono', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace", size: 14.5, tracking: '.2' },
  };
}

async function main() {
  if (!existsSync(DATA_FILE)) {
    throw new Error(`Missing ${DATA_FILE}. Run scripts/fetch-org-activity.mjs first.`);
  }

  const data = JSON.parse(await readFile(DATA_FILE, 'utf8'));
  await mkdir(OUTPUT_DIR, { recursive: true });

  console.log('Rendering Wildarion org activity:', {
    org: data.org,
    totalPushes: data.totalPushes,
    currentStreak: data.currentStreak,
    longestStreak: data.longestStreak,
  });

  for (const theme of ['dark', 'light']) {
    const file = path.join(OUTPUT_DIR, `wildarion-activity-${theme}.svg`);
    await writeFile(file, renderSvg(data, theme), 'utf8');
    console.log(`Rendered ${file}`);
  }
}

await main();
