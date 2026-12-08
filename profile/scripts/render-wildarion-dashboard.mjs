import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';

const OUTPUT_DIR = process.env.DASHBOARD_CARD_DIR
  || path.join(process.cwd(), '..', 'assets');
const FONTS_PATH = process.env.DASHBOARD_CARD_FONTS
  || path.join(process.cwd(), 'scripts', 'fonts.json');
const ACTIVITY_API = process.env.GITHUB_ACTIVITY_API
  || 'http://localhost:3457/api/public/activity';
const TOKEN_API = process.env.TOKEN_MONITOR_STATS_API
  || 'http://localhost:3456/api/public/stats';

const WIDTH = 1200;
const HEIGHT = 200;

const THEMES = {
  dark: {
    bg: 'transparent',
    headline: '#F0F6FC',
    subhead: '#8B949E',
    number: '#C9D1D9',
    muted: '#6E7781',
    accent: '#6366f1',
    accent2: '#8b5cf6',
    success: '#3FB950',
    danger: '#F85149',
    warning: '#D29922',
    info: '#58A6FF',
    border: 'rgba(148,163,184,0.15)',
    cardBg: 'rgba(22,27,34,0.9)',
    grid: 'rgba(148,163,184,0.05)',
  },
  light: {
    bg: 'transparent',
    headline: '#1F2328',
    subhead: '#6E7781',
    number: '#3D444D',
    muted: '#8B949E',
    accent: '#4f46e5',
    accent2: '#7c3aed',
    success: '#2EA043',
    danger: '#CF222E',
    warning: '#9E6A03',
    info: '#0969DA',
    border: 'rgba(100,116,139,0.15)',
    cardBg: 'rgba(255,255,255,0.95)',
    grid: 'rgba(100,116,139,0.05)',
  },
};

const METRICS = [
  { key: 'commits', label: 'Commits', color: { dark: '#6366f1', light: '#4f46e5' }, icon: '◆' },
  { key: 'prs', label: 'Pull Requests', color: { dark: '#3FB950', light: '#2EA043' }, icon: '⬢' },
  { key: 'issues', label: 'Issues', color: { dark: '#D29922', light: '#9E6A03' }, icon: '◇' },
  { key: 'releases', label: 'Releases', color: { dark: '#F85149', light: '#CF222E' }, icon: '★' },
  { key: 'workflows', label: 'Workflows', color: { dark: '#A371F7', light: '#7c3aed' }, icon: '⚙' },
  { key: 'contributors', label: 'Contributors', color: { dark: '#58A6FF', light: '#0969DA' }, icon: '●' },
  { key: 'stars', label: 'Total Stars', color: { dark: '#F0883E', light: '#DB6D28' }, icon: '✦' },
  { key: 'repos', label: 'Repositories', color: { dark: '#8B949E', light: '#6E7781' }, icon: '◆' },
];

function escapeXml(v) {
  return String(v ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
}
function exactNumber(v) {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return '0';
  return Math.round(n).toLocaleString('en-US');
}
function fmt(v) { return Number(v.toFixed(2)); }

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

function smoothSeries(values, window = 3) {
  if (window <= 1) return values;
  const half = Math.floor(window / 2);
  return values.map((v, i) => {
    let sum = 0, count = 0;
    for (let j = -half; j <= half; j++) {
      const idx = Math.max(0, Math.min(values.length - 1, i + j));
      sum += values[idx]; count++;
    }
    return sum / count;
  });
}

async function fetchActivity() {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10000);
  try {
    const res = await fetch(ACTIVITY_API, { signal: controller.signal, headers: { accept: 'application/json' } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } catch { throw new Error('Activity fetch failed'); }
  finally { clearTimeout(timeout); }
}

async function fetchTokens() {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10000);
  try {
    const res = await fetch(TOKEN_API, { signal: controller.signal, headers: { accept: 'application/json' } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } catch { throw new Error('Token fetch failed'); }
  finally { clearTimeout(timeout); }
}

function generateMockActivity() {
  const now = new Date();
  const daily = [];
  for (let i = 29; i >= 0; i--) {
    const date = new Date(now); date.setDate(date.getDate() - i);
    const key = date.toISOString().split('T')[0];
    const isWeekend = date.getDay() === 0 || date.getDay() === 6;
    const f = isWeekend ? 0.3 : 1.0;
    daily.push({
      date: key,
      commits: Math.round((15 + Math.random() * 20) * f),
      prs: Math.round((3 + Math.random() * 5) * f),
      issues: Math.round((2 + Math.random() * 4) * f),
      releases: Math.random() < 0.1 ? 1 : 0,
      workflows: Math.round((8 + Math.random() * 12) * f),
    });
  }
  const contributors = [
    { login: 'wildarion-founder', total: 227 },
    { login: 'wildarion-cto', total: 218 },
    { login: 'wildarion-vpe', total: 139 },
    { login: 'wildarion-ai', total: 124 },
    { login: 'wildarion-devrel', total: 74 },
  ];
  const repos = [
    { name: 'nebula', stars: 2400, forks: 180, language: 'Go' },
    { name: 'stellar', stars: 1800, forks: 95, language: 'TypeScript' },
    { name: 'quantum', stars: 1200, forks: 67, language: 'Rust' },
    { name: 'aurora', stars: 980, forks: 54, language: 'Go' },
    { name: 'cosmos', stars: 750, forks: 42, language: 'Python' },
  ];
  return {
    activity: {
      daily,
      contributors,
      summary: {
        totalCommits: daily.reduce((s, d) => s + d.commits, 0),
        totalPRs: daily.reduce((s, d) => s + d.prs, 0),
        totalIssues: daily.reduce((s, d) => s + d.issues, 0),
        totalReleases: daily.reduce((s, d) => s + d.releases, 0),
        totalWorkflows: daily.reduce((s, d) => s + d.workflows, 0),
        activeContributors: contributors.length,
      },
    },
    totals: { repos: 25, stars: 7130, forks: 438, watchers: 1200 },
  };
}

function generateMockTokens() {
  return { periods: { allTime: { totalTokens: 15040584 } }, historyPreview: { summary: { totalTokens: 15040584, currentStreak: 45 } } };
}

let FONTS;
try {
  FONTS = JSON.parse(await readFile(FONTS_PATH, 'utf8'));
} catch {
  FONTS = { faces: [], headline: { family: "'Inter', -apple-system, sans-serif", size: 28, weight: 600, tracking: "-.3" }, mono: { family: "'Geist Mono', monospace", size: 11, tracking: ".1" } };
}
if (!FONTS.subhead) FONTS.subhead = { family: FONTS.headline.family, size: 11, weight: 400, tracking: "0" };

function renderSvg(activityData, tokenData, theme) {
  const t = THEMES[theme];
  const activity = activityData.activity;
  const daily = activity.daily;
  const summary = activity.summary;
  const totals = activityData.totals;
  const contributors = activity.contributors.slice(0, 5);
  const repos = activityData.repos?.slice(0, 3) || [];

  const tokenTotal = tokenData?.periods?.allTime?.totalTokens ?? tokenData?.historyPreview?.summary?.totalTokens ?? 0;
  const tokenStreak = tokenData?.historyPreview?.summary?.currentStreak ?? 0;

  const tokenText = exactNumber(tokenTotal);
  const tokenStreakText = tokenStreak > 0 ? ` · ${tokenStreak}d streak` : '';

  // Sparkline data for each metric
  const series = {
    commits: daily.map(d => d.commits),
    prs: daily.map(d => d.prs),
    issues: daily.map(d => d.issues),
    releases: daily.map(d => d.releases),
    workflows: daily.map(d => d.workflows),
  };

  const maxVal = Math.max(...Object.values(series).flat(), 1);
  const chartLeft = 50;
  const chartRight = WIDTH - 50;
  const chartBottom = 155;
  const chartTop = 35;
  const chartHeight = chartBottom - chartTop;
  const span = chartRight - chartLeft;

  const sparklines = {};
  for (const [metric, values] of Object.entries(series)) {
    const smoothed = smoothSeries(values);
    const points = [[chartLeft, chartBottom]];
    smoothed.forEach((v, i) => {
      const x = chartLeft + (span * i) / (smoothed.length - 1);
      const y = chartBottom - (v / maxVal) * chartHeight;
      points.push([x, y]);
    });
    sparklines[metric] = catmullRomPath(points, 0.5);
  }

  const stats = {
    commits: summary.totalCommits,
    prs: summary.totalPRs,
    issues: summary.totalIssues,
    releases: summary.totalReleases,
    workflows: summary.totalWorkflows,
    contributors: summary.activeContributors,
    stars: totals.stars,
    repos: totals.repos,
  };

  const animations = `
    .stat { animation: fadeIn .4s ease-out calc(.1s + var(--i) * .04s) both; transform-origin: center; }
    .sparkline { stroke-dasharray: 1 2; animation: draw 1.5s cubic-bezier(.4,0,.2,1) .3s both; }
    @keyframes fadeIn { from { opacity: 0; transform: scale(.95); } to { opacity: 1; transform: none; } }
    @keyframes draw { from { stroke-dashoffset: 1.3; } to { stroke-dashoffset: 0; } }
    @media (prefers-reduced-motion: reduce) { .stat, .sparkline { animation: none; } }
  `;

  return `<svg width="${WIDTH}" height="${HEIGHT}" viewBox="0 0 ${WIDTH} ${HEIGHT}" fill="none" xmlns="http://www.w3.org/2000/svg" role="img" aria-labelledby="title desc">
  <title id="title">Wildarion Technologies — GitHub & AI Activity</title>
  <desc id="desc">${escapeXml(`Wildarion Technologies: ${exactNumber(stats.commits)} commits, ${exactNumber(stats.prs)} PRs, ${exactNumber(stats.issues)} issues, ${exactNumber(stats.releases)} releases, ${exactNumber(stats.workflows)} workflows, ${stats.contributors} contributors, ${exactNumber(stats.stars)} stars, ${stats.repos} repos. AI: ${tokenText} tokens${tokenStreakText}.`)}</desc>

  <defs>
    <linearGradient id="accentGrad" x1="0" y1="0" x2="${WIDTH}" y2="0" gradientUnits="userSpaceOnUse">
      <stop offset="0" stop-color="${t.accent}"/>
      <stop offset="1" stop-color="${t.accent2}"/>
    </linearGradient>
    <filter id="glow" x="-50%" y="-50%" width="200%" height="200%">
      <feGaussianBlur stdDeviation="4" result="blur"/>
      <feMerge><feMergeNode in="blur"/><feMergeNode in="SourceGraphic"/></feMerge>
    </filter>
  </defs>

  <style>
${FONTS.faces.map(f => `    @font-face { font-family: '${f.family}'; font-style: ${f.style}; font-weight: ${f.weight}; src: url(data:font/woff2;base64,${f.b64}) format('woff2'); }`).join('\n')}
    .headline { font-family: ${FONTS.headline.family}; }
    .subhead { font-family: ${FONTS.subhead.family}; }
    .mono { font-family: ${FONTS.mono.family}; font-variant-numeric: tabular-nums; }
    ${animations}
  </style>

  <!-- Background subtle grid -->
  <g stroke="${t.grid}" stroke-width="0.5">
    ${[0.25, 0.5, 0.75].map(f => `<line x1="${chartLeft}" y1="${chartBottom - chartHeight * f}" x2="${chartRight}" y2="${chartBottom - chartHeight * f}"/>`).join('')}
    <line x1="${chartLeft}" y1="${chartBottom}" x2="${chartRight}" y2="${chartBottom}" stroke="${t.border}" stroke-width="1"/>
  </g>

  <!-- Sparklines (all metrics overlaid) -->
  ${Object.entries(METRICS).filter(([k]) => series[k.key]).map(([_, m]) => {
    const color = theme === 'dark' ? m.color.dark : m.color.light;
    return `<path class="sparkline" d="${sparklines[m.key]}" stroke="${color}" stroke-width="1.5" fill="none" opacity="0.7" stroke-linecap="round" stroke-linejoin="round"/>`;
  }).join('')}

  <!-- Stat cards in single row -->
  ${METRICS.map((m, i) => {
    const color = theme === 'dark' ? m.color.dark : m.color.light;
    const value = exactNumber(stats[m.key]);
    const x = 60 + i * 142;
    return `
    <g class="stat" style="--i: ${i};" transform="translate(${x}, 165)">
      <rect x="0" y="0" width="132" height="30" rx="6" fill="${t.cardBg}" stroke="${t.border}" stroke-width="0.5"/>
      <text x="8" y="19" class="mono" fill="${color}" font-size="13" font-weight="600">${m.icon} ${value}</text>
      <text x="8" y="28" class="subhead" fill="${t.muted}" font-size="9">${m.label}</text>
    </g>`;
  }).join('')}

  <!-- Token stat at far right -->
  <g class="stat" style="--i: ${METRICS.length};" transform="translate(${WIDTH - 190}, 165)">
    <rect x="0" y="0" width="180" height="30" rx="6" fill="${t.cardBg}" stroke="${t.accent}" stroke-width="1" filter="url(#glow)"/>
    <text x="10" y="19" class="mono" fill="${t.accent}" font-size="13" font-weight="600">◆ ${tokenText} tokens${tokenStreakText}</text>
    <text x="10" y="28" class="subhead" fill="${t.muted}" font-size="9">AI Token Usage (30d)</text>
  </g>

  <!-- Header -->
  <text x="${WIDTH / 2}" y="22" text-anchor="middle" class="headline" fill="url(#accentGrad)" font-size="${FONTS.headline.size}" font-weight="${FONTS.headline.weight}" letter-spacing="${FONTS.headline.tracking}">Wildarion Technologies</text>
  <text x="${WIDTH / 2}" y="36" text-anchor="middle" class="subhead" fill="${t.subhead}" font-size="11">GitHub Org Activity (30d)  •  AI Token Usage  •  Updated ${new Date().toLocaleDateString()}</text>
</svg>
`;
}

async function main() {
  await mkdir(OUTPUT_DIR, { recursive: true });

  let activityData, tokenData;
  try {
    activityData = await fetchActivity();
    console.log('Using REAL GitHub activity data');
  } catch {
    console.warn('Falling back to mock activity data');
    activityData = generateMockActivity();
  }
  try {
    tokenData = await fetchTokens();
    console.log('Using REAL token data');
  } catch {
    console.warn('Falling back to mock token data');
    tokenData = generateMockTokens();
  }

  for (const theme of ['dark', 'light']) {
    const file = path.join(OUTPUT_DIR, `wildarion-dashboard-${theme}.svg`);
    await writeFile(file, renderSvg(activityData, tokenData, theme), 'utf8');
    console.log(`Rendered ${file}`);
  }
}

await main();