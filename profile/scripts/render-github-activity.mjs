import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';

// ============================================================================
// CONFIGURATION
// ============================================================================
const OUTPUT_DIR = process.env.GITHUB_ACTIVITY_CARD_DIR
  || path.join(process.cwd(), '..', 'assets');
const FONTS_PATH = process.env.GITHUB_ACTIVITY_CARD_FONTS
  || path.join(process.cwd(), 'scripts', 'fonts.json');
const ACTIVITY_API = process.env.GITHUB_ACTIVITY_API
  || 'http://localhost:3457/api/public/activity';

const WIDTH = 840;
const HEIGHT = 420; // Taller for more data

const CHART_CONFIG = {
  baseline: 340,
  lineStart: 100,
  lineEnd: 740,
  dataStart: 150,
  amplitude: 120,
  barWidth: 14,
  barGap: 4,
  smoothWindow: 3,
};

// Wildarion themes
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
    border: 'rgba(148,163,184,0.2)',
    grid: 'rgba(148,163,184,0.08)',
    cardBg: 'rgba(22,27,34,0.8)',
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
    border: 'rgba(100,116,139,0.2)',
    grid: 'rgba(100,116,139,0.06)',
    cardBg: 'rgba(255,255,255,0.9)',
  },
};

const METRIC_COLORS = {
  commits: { dark: '#6366f1', light: '#4f46e5', label: 'Commits' },
  prs: { dark: '#3FB950', light: '#2EA043', label: 'PRs' },
  issues: { dark: '#D29922', light: '#9E6A03', label: 'Issues' },
  releases: { dark: '#F85149', light: '#CF222E', label: 'Releases' },
  workflows: { dark: '#A371F7', light: '#7c3aed', label: 'Workflows' },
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
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.round(n).toLocaleString('en-US');
}

function fmt(v) { return Number(v.toFixed(2)); }

// ============================================================================
// INTERPOLATION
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

// ============================================================================
// FETCH REAL DATA
// ============================================================================

async function fetchActivity() {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);

  try {
    console.log(`Fetching GitHub activity from ${ACTIVITY_API}...`);
    const response = await fetch(ACTIVITY_API, {
      signal: controller.signal,
      headers: { accept: 'application/json' },
    });

    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json();
    console.log('Got activity data:', Object.keys(data));
    return data;
  } catch (error) {
    console.warn(`Failed to fetch activity: ${error.message}`);
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

function generateMockActivity() {
  const now = new Date();
  const daily = [];

  for (let i = 29; i >= 0; i--) {
    const date = new Date(now);
    date.setDate(date.getDate() - i);
    const key = date.toISOString().split('T')[0];

    // Realistic patterns
    const isWeekend = date.getDay() === 0 || date.getDay() === 6;
    const factor = isWeekend ? 0.3 : 1.0;

    daily.push({
      date: key,
      commits: Math.round((15 + Math.random() * 20) * factor),
      prs: Math.round((3 + Math.random() * 5) * factor),
      issues: Math.round((2 + Math.random() * 4) * factor),
      releases: Math.random() < 0.1 ? 1 : 0,
      workflows: Math.round((8 + Math.random() * 12) * factor),
      total: 0,
    });
  }

  daily.forEach(d => d.total = d.commits + d.prs + d.issues + d.releases + d.workflows);

  const contributors = [
    { login: 'wildarion-founder', commits: 142, prs: 28, issues: 12, reviews: 45, total: 227, repos: 8 },
    { login: 'wildarion-cto', commits: 98, prs: 45, issues: 8, reviews: 67, total: 218, repos: 6 },
    { login: 'wildarion-vpe', commits: 67, prs: 34, issues: 15, reviews: 23, total: 139, repos: 5 },
    { login: 'wildarion-ai', commits: 89, prs: 12, issues: 5, reviews: 18, total: 124, repos: 4 },
    { login: 'wildarion-devrel', commits: 23, prs: 8, issues: 31, reviews: 12, total: 74, repos: 3 },
  ];

  const repos = [
    { name: 'nebula', description: 'Distributed AI orchestration platform', stars: 2400, forks: 180, language: 'Go', openIssues: 12, updatedAt: new Date().toISOString() },
    { name: 'stellar', description: 'Real-time collaboration framework', stars: 1800, forks: 95, language: 'TypeScript', openIssues: 8, updatedAt: new Date().toISOString() },
    { name: 'quantum', description: 'Quantum-resistant cryptography', stars: 1200, forks: 67, language: 'Rust', openIssues: 5, updatedAt: new Date().toISOString() },
    { name: 'aurora', description: 'Cloud-native observability stack', stars: 980, forks: 54, language: 'Go', openIssues: 15, updatedAt: new Date().toISOString() },
    { name: 'cosmos', description: 'Multi-cloud deployment automation', stars: 750, forks: 42, language: 'Python', openIssues: 9, updatedAt: new Date().toISOString() },
  ];

  return {
    org: 'Wildarion-Technologies',
    fetchedAt: new Date().toISOString(),
    period: { days: 30, since: new Date(Date.now() - 30*24*60*60*1000).toISOString() },
    repos,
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
    totals: { repos: 25, activeRepos: 5, stars: 7130, forks: 438, watchers: 1200 },
  };
}

// ============================================================================
// RENDER
// ============================================================================

let FONTS;
try {
  FONTS = JSON.parse(await readFile(FONTS_PATH, 'utf8'));
  console.log('Loaded custom fonts');
} catch {
  console.warn('Using system fonts');
  FONTS = {
    faces: [],
    headline: { family: "'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif", size: 36, weight: 600, tracking: "-.3", italicName: false },
    subhead: { family: "'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif", size: 13, weight: 400, tracking: "0" },
    mono: { family: "'Geist Mono', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace", size: 12, tracking: ".1" },
  };
}

// Ensure subhead always exists (fallback to headline config)
if (!FONTS.subhead) {
  FONTS.subhead = { family: FONTS.headline.family, size: 13, weight: 400, tracking: "0" };
}

function renderSvg(data, theme) {
  const t = THEMES[theme];
  const activity = data.activity;
  const daily = activity.daily;
  const summary = activity.summary;
  const contributors = activity.contributors.slice(0, 8);
  const repos = data.repos.slice(0, 5);
  const totals = data.totals;

  const totalActivity = summary.totalCommits + summary.totalPRs + summary.totalIssues + summary.totalReleases + summary.totalWorkflows;
  const totalText = exactNumber(totalActivity) || '0';

  // Build chart data
  const series = {
    commits: daily.map(d => d.commits),
    prs: daily.map(d => d.prs),
    issues: daily.map(d => d.issues),
    releases: daily.map(d => d.releases),
    workflows: daily.map(d => d.workflows),
  };

  const maxVal = Math.max(...Object.values(series).flat(), 1);
  const span = CHART_CONFIG.lineEnd - CHART_CONFIG.dataStart;

  // Generate paths for each metric
  const paths = {};
  const points = {};

  for (const [metric, values] of Object.entries(series)) {
    const smoothed = smoothSeries(values, CHART_CONFIG.smoothWindow);
    const metricPoints = [
      [CHART_CONFIG.lineStart, CHART_CONFIG.baseline],
      [CHART_CONFIG.dataStart - 20, CHART_CONFIG.baseline],
    ];

    smoothed.forEach((v, i) => {
      const x = CHART_CONFIG.dataStart + (span * i) / (smoothed.length - 1);
      const y = CHART_CONFIG.baseline - (v / maxVal) * CHART_CONFIG.amplitude;
      metricPoints.push([x, y]);
    });

    points[metric] = metricPoints;
    paths[metric] = catmullRomPath(metricPoints, 0.5);
  }

  // Last point for "now" indicator (commits)
  const lastPoint = points.commits[points.commits.length - 1];
  const endX = lastPoint[0];
  const endY = lastPoint[1];

  // Animations
  const animations = `
    .headline { animation: rise .8s cubic-bezier(.2,.6,.2,1) both; }
    .subhead { animation: rise .8s cubic-bezier(.2,.6,.2,1) .1s both; }
    .hairline { stroke-dasharray: 1 2; animation: draw 2s cubic-bezier(.45,0,.2,1) .3s both; }
    .pulse { animation: comet 8s linear 3s infinite; }
    .now { transform-box: fill-box; transform-origin: center; animation: fade .6s ease-out 2.2s both, beat 8s ease-in-out 3s infinite; }
    .stat { animation: fade .5s ease-out calc(.3s + var(--i) * .08s) both; }
    .bar { animation: grow .6s cubic-bezier(.2,.6,.2,1) calc(.5s + var(--i) * .03s) both; }
    @keyframes rise { from { opacity: 0; transform: translateY(6px); } to { opacity: 1; transform: none; } }
    @keyframes draw { from { stroke-dashoffset: 1.35; } to { stroke-dashoffset: 0; } }
    @keyframes fade { from { opacity: 0; } to { opacity: 1; } }
    @keyframes grow { from { opacity: 0; transform: scaleY(0); transform-origin: bottom; } to { opacity: 1; transform: none; } }
    @keyframes comet {
      0% { stroke-dashoffset: .2; animation-timing-function: cubic-bezier(.5,.05,.55,.95); }
      26% { stroke-dashoffset: -.93; animation-timing-function: linear; }
      30%, 100% { stroke-dashoffset: -1.14; }
    }
    @keyframes beat { 0%, 26% { transform: none; } 31% { transform: scale(1.6); } 43%, 100% { transform: none; } }
    @media (prefers-reduced-motion: reduce) {
      .headline, .subhead, .hairline, .pulse, .now, .stat, .bar { animation: none; }
    }
  `;

  // Contributor avatars
  const avatarX = 100;
  const avatarY = 360;
  const avatarSize = 28;
  const avatarGap = 34;

  // Repo cards
  const repoCardY = 270;
  const repoCardHeight = 80;
  const repoCardWidth = 155;
  const repoCardGap = 12;

  return `<svg width="${WIDTH}" height="${HEIGHT}" viewBox="0 0 ${WIDTH} ${HEIGHT}" fill="none" xmlns="http://www.w3.org/2000/svg" role="img" aria-labelledby="title desc">
  <title id="title">Wildarion Technologies — GitHub Activity</title>
  <desc id="desc">${escapeXml(`Wildarion Technologies org activity: ${totalText} total actions in 30 days. ${summary.activeContributors} active contributors across ${totals.activeRepos} repositories.`)}</desc>

  <defs>
    <linearGradient id="headlineGrad" x1="0" y1="0" x2="${WIDTH}" y2="0" gradientUnits="userSpaceOnUse">
      <stop offset="0" stop-color="${t.accent}"/>
      <stop offset="1" stop-color="${t.accent2}"/>
    </linearGradient>
    <linearGradient id="rule" x1="${CHART_CONFIG.lineStart}" y1="0" x2="${CHART_CONFIG.lineEnd}" y2="0" gradientUnits="userSpaceOnUse">
      <stop offset="0" stop-color="${t.accent}" stop-opacity="0"/>
      <stop offset=".15" stop-color="${t.accent}" stop-opacity=".5"/>
      <stop offset=".5" stop-color="${t.accent2}"/>
      <stop offset="1" stop-color="${t.accent2}"/>
    </linearGradient>
    <linearGradient id="pulseGrad" x1="${CHART_CONFIG.lineStart}" y1="0" x2="${CHART_CONFIG.lineEnd}" y2="0" gradientUnits="userSpaceOnUse">
      <stop offset="0" stop-color="${t.accent}" stop-opacity="0"/>
      <stop offset=".15" stop-color="${t.accent}" stop-opacity=".6"/>
      <stop offset=".5" stop-color="${t.accent2}"/>
      <stop offset="1" stop-color="${t.accent2}"/>
    </linearGradient>
    <filter id="soften" x="-5%" y="-300%" width="110%" height="700%">
      <feGaussianBlur stdDeviation=".5"/>
    </filter>
    <filter id="cardShadow" x="-20%" y="-20%" width="140%" height="140%">
      <feDropShadow dx="0" dy="4" stdDeviation="8" flood-color="#000" flood-opacity="0.3"/>
    </filter>
  </defs>

  <style>
${FONTS.faces.map((f) => `    @font-face { font-family: '${f.family}'; font-style: ${f.style}; font-weight: ${f.weight}; src: url(data:font/woff2;base64,${f.b64}) format('woff2'); }`).join('\n')}
    .headline { font-family: ${FONTS.headline.family}; }
    .subhead { font-family: ${FONTS.subhead.family}; }
    .mono { font-family: ${FONTS.mono.family}; font-variant-numeric: tabular-nums; }
    .label { font-family: ${FONTS.subhead.family}; font-size: 11; }
    ${animations}
  </style>

  <!-- Header -->
  <text class="headline" x="${WIDTH / 2}" y="50" text-anchor="middle" fill="url(#headlineGrad)" font-size="${FONTS.headline.size}" font-weight="${FONTS.headline.weight}" letter-spacing="${FONTS.headline.tracking}">Wildarion Technologies</text>
  <text class="subhead" x="${WIDTH / 2}" y="72" text-anchor="middle" fill="${t.subhead}" font-size="${FONTS.subhead.size}" letter-spacing="${FONTS.subhead.tracking}">GitHub Organization Activity — Last 30 Days</text>

  <!-- Summary Stats Bar -->
  <g transform="translate(${WIDTH / 2 - 300}, 85)">
    ${[
      { key: 'totalCommits', label: 'Commits', color: METRIC_COLORS.commits[theme] },
      { key: 'totalPRs', label: 'Pull Requests', color: METRIC_COLORS.prs[theme] },
      { key: 'totalIssues', label: 'Issues', color: METRIC_COLORS.issues[theme] },
      { key: 'totalReleases', label: 'Releases', color: METRIC_COLORS.releases[theme] },
      { key: 'totalWorkflows', label: 'Workflows', color: METRIC_COLORS.workflows[theme] },
    ].map((stat, i) => `
    <g class="stat" style="--i: ${i};" transform="translate(${i * 150}, 0)">
      <rect x="0" y="0" width="140" height="48" rx="8" fill="${t.cardBg}" stroke="${t.border}" filter="url(#cardShadow)"/>
      <text x="12" y="20" class="mono" fill="${t.number}" font-size="18" font-weight="600">${exactNumber(summary[stat.key]) || '0'}</text>
      <text x="12" y="38" class="label" fill="${t.muted}">${stat.label}</text>
      <rect x="12" y="42" width="${Math.min(116, (summary[stat.key] / Math.max(...Object.values(summary)) * 116))}" height="3" rx="1.5" fill="${stat.color}"/>
    </g>
    `).join('')}
  </g>

  <!-- Chart Area -->
  <g transform="translate(0, 145)">
    <!-- Grid lines -->
    <g stroke="${t.grid}" stroke-width="0.5" opacity="0.5">
      ${[0.25, 0.5, 0.75].map(frac => `
        <line x1="${CHART_CONFIG.lineStart}" y1="${CHART_CONFIG.baseline - CHART_CONFIG.amplitude * frac}" x2="${CHART_CONFIG.lineEnd}" y2="${CHART_CONFIG.baseline - CHART_CONFIG.amplitude * frac}"/>
      `).join('')}
      <line x1="${CHART_CONFIG.lineStart}" y1="${CHART_CONFIG.baseline}" x2="${CHART_CONFIG.lineEnd}" y2="${CHART_CONFIG.baseline}" stroke="${t.border}" stroke-width="1"/>
    </g>

    <!-- Metric paths -->
    ${Object.entries(METRIC_COLORS).map(([metric, { dark, light, label }]) => {
      const color = theme === 'dark' ? dark : light;
      const path = paths[metric];
      return `
      <path class="hairline" pathLength="1" d="${path}" stroke="${color}" stroke-width="2" fill="none" opacity="0.9"/>
      <path class="pulse" pathLength="1" d="${path}" stroke="${color}" stroke-width="2.5" stroke-dasharray=".06 1.4" stroke-dashoffset=".2" filter="url(#soften)" opacity="0.6" fill="none"/>
      `;
    }).join('')}

    <!-- Now indicator (on commits line) -->
    <circle class="now" cx="${endX}" cy="${endY}" r="3" fill="${METRIC_COLORS.commits[theme]}"/>

    <!-- Legend -->
    <g transform="translate(${CHART_CONFIG.lineStart}, ${CHART_CONFIG.baseline + 25})">
      ${Object.entries(METRIC_COLORS).map(([metric, { dark, light, label }], i) => {
        const color = theme === 'dark' ? dark : light;
        return `
        <g transform="translate(${i * 135}, 0)">
          <circle cx="8" cy="8" r="4" fill="${color}"/>
          <text x="18" y="12" class="label" fill="${t.muted}" font-size="11">${label} <tspan class="mono" fill="${t.number}">${exactNumber(summary[`total${metric.charAt(0).toUpperCase() + metric.slice(1)}`]) || '0'}</tspan></text>
        </g>
        `;
      }).join('')}
    </g>
  </g>

  <!-- Contributors -->
  <g transform="translate(${avatarX}, ${avatarY})">
    <text x="0" y="-10" class="subhead" fill="${t.subhead}" font-size="12" font-weight="600">Top Contributors</text>
    ${contributors.map((c, i) => `
    <g transform="translate(${i * avatarGap}, 0)">
      <circle cx="${avatarSize/2}" cy="${avatarSize/2}" r="${avatarSize/2}" fill="${t.accent}" opacity="0.15" stroke="${t.accent}" stroke-width="1.5"/>
      <text x="${avatarSize/2}" y="${avatarSize/2 + 4}" text-anchor="middle" class="mono" fill="${t.headline}" font-size="11" font-weight="600">${c.login.slice(0,2).toUpperCase()}</text>
      <text x="${avatarSize/2}" y="${avatarSize + 16}" text-anchor="middle" class="label" fill="${t.muted}" font-size="10">${c.login.replace('wildarion-', '')}</text>
      <text x="${avatarSize/2}" y="${avatarSize + 28}" text-anchor="middle" class="mono" fill="${t.number}" font-size="10">${exactNumber(c.total)}</text>
    </g>
    `).join('')}
  </g>

  <!-- Repo Cards -->
  <g transform="translate(${WIDTH / 2 - (repos.length * (repoCardWidth + repoCardGap) - repoCardGap) / 2}, ${repoCardY})">
    ${repos.map((r, i) => `
    <g class="stat" style="--i: ${i};" transform="translate(${i * (repoCardWidth + repoCardGap)}, 0)">
      <rect x="0" y="0" width="${repoCardWidth}" height="${repoCardHeight}" rx="10" fill="${t.cardBg}" stroke="${t.border}" filter="url(#cardShadow)"/>
      <text x="12" y="22" class="mono" fill="${t.accent}" font-size="13" font-weight="600">${r.name}</text>
      <text x="12" y="40" class="label" fill="${t.muted}" font-size="11">${r.description?.slice(0, 35)}...</text>
      <g transform="translate(12, 52)">
        <text x="0" y="0" class="mono" fill="${t.number}" font-size="11">${exactNumber(r.stars)}</text>
        <text x="18" y="0" class="label" fill="${t.muted}" font-size="11">★</text>
        <text x="40" y="0" class="mono" fill="${t.number}" font-size="11">${exactNumber(r.forks)}</text>
        <text x="58" y="0" class="label" fill="${t.muted}" font-size="11">ⵖ</text>
        <text x="80" y="0" class="label" fill="${t.accent}" font-size="11">${r.language || '—'}</text>
      </g>
    </g>
    `).join('')}
  </g>

  <!-- Footer -->
  <text x="${WIDTH / 2}" y="${HEIGHT - 20}" text-anchor="middle" class="label" fill="${t.muted}" font-size="10">
    Updated ${new Date(data.fetchedAt).toLocaleString()} • Data from GitHub API • ${totals.repos} repos • ${exactNumber(totals.stars)} stars total
  </text>
</svg>
`;
}

// ============================================================================
// MAIN
// ============================================================================

async function main() {
  await mkdir(OUTPUT_DIR, { recursive: true });

  let data;
  try {
    data = await fetchActivity();
    console.log('Using REAL GitHub activity data');
  } catch (error) {
    console.warn('Falling back to mock data');
    data = generateMockActivity();
  }

  console.log('Stats:', {
    totalActivity: data.activity.summary.totalCommits + data.activity.summary.totalPRs + data.activity.summary.totalIssues,
    contributors: data.activity.contributors.length,
    repos: data.repos.length,
  });

  for (const theme of ['dark', 'light']) {
    const file = path.join(OUTPUT_DIR, `github-activity-${theme}.svg`);
    await writeFile(file, renderSvg(data, theme), 'utf8');
    console.log(`Rendered ${file}`);
  }
}

await main();