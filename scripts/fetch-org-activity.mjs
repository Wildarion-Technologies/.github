import { mkdir, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const DATA_DIR = path.join(ROOT_DIR, 'data');
const CACHE_FILE = path.join(DATA_DIR, 'wildarion-activity.json');

const ORG = process.env.WILDARION_ORG || 'Wildarion-Technologies';
const GITHUB_TOKEN = process.env.GH_PAT || process.env.GITHUB_TOKEN;
const API_BASE = 'https://api.github.com';

const PUSH_TYPES = new Set(['push', 'force_push', 'branch_creation']);

/**
 * Perform an authenticated GitHub REST API request.
 */
async function ghRequest(endpoint) {
  if (!GITHUB_TOKEN) {
    throw new Error('GH_PAT or GITHUB_TOKEN environment variable is required');
  }

  const res = await fetch(`${API_BASE}${endpoint}`, {
    headers: {
      Authorization: `Bearer ${GITHUB_TOKEN}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'Wildarion-Org-Activity',
    },
  });

  if (!res.ok) {
    throw new Error(`GitHub API ${res.status} for ${endpoint}: ${await res.text()}`);
  }
  return res.json();
}

/**
 * Fetch all pages for a paginated GitHub REST endpoint.
 */
async function fetchAllPages(endpoint, params = {}) {
  const results = [];
  let page = 1;
  while (true) {
    const query = new URLSearchParams({
      ...params,
      page: String(page),
      per_page: '100',
    });
    const data = await ghRequest(`${endpoint}?${query}`);
    if (!Array.isArray(data) || data.length === 0) break;
    results.push(...data);
    if (data.length < 100) break;
    page++;
    await new Promise((r) => setTimeout(r, 100));
  }
  return results;
}

function toUtcDayKey(dateInput) {
  const d = new Date(dateInput);
  return d.toISOString().slice(0, 10);
}

function addUtcDays(dayKey, deltaDays) {
  const [y, m, d] = dayKey.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return dt.toISOString().slice(0, 10);
}

/**
 * Compute current and longest consecutive-day streaks from a map of YYYY-MM-DD -> count.
 * Uses pure UTC calendar days so runner/local timezones never shift day boundaries.
 */
function calculateStreaks(dailyCounts, todayKey = toUtcDayKey(new Date())) {
  const activeDays = Object.keys(dailyCounts)
    .filter((day) => dailyCounts[day] > 0)
    .sort();

  if (activeDays.length === 0) {
    return { currentStreak: 0, longestStreak: 0, activeDays: [] };
  }

  // Current streak: start from today if active, otherwise yesterday if active
  let currentStreak = 0;
  let cursor = dailyCounts[todayKey] > 0 ? todayKey : addUtcDays(todayKey, -1);
  while (dailyCounts[cursor] > 0) {
    currentStreak++;
    cursor = addUtcDays(cursor, -1);
  }

  // Longest streak across all recorded active days
  let longestStreak = 0;
  let run = 0;
  let prevDay = null;
  for (const day of activeDays) {
    if (prevDay && addUtcDays(prevDay, 1) === day) {
      run++;
    } else {
      run = 1;
    }
    if (run > longestStreak) longestStreak = run;
    prevDay = day;
  }

  return { currentStreak, longestStreak, activeDays };
}

async function fetchRepoActivity(repoName) {
  try {
    return await fetchAllPages(`/repos/${ORG}/${repoName}/activity`);
  } catch (err) {
    console.warn(`Could not fetch activity for ${ORG}/${repoName}: ${err.message}`);
    return [];
  }
}

async function fetchRepoCommits(repoName) {
  try {
    return await fetchAllPages(`/repos/${ORG}/${repoName}/commits`);
  } catch (err) {
    console.warn(`Could not fetch commits for ${ORG}/${repoName}: ${err.message}`);
    return [];
  }
}

async function main() {
  if (!existsSync(DATA_DIR)) {
    await mkdir(DATA_DIR, { recursive: true });
  }

  console.log(`Fetching organization activity for ${ORG}...`);
  const repos = await fetchAllPages(`/orgs/${ORG}/repos`, {
    type: 'all',
    sort: 'pushed',
    direction: 'desc',
  });
  console.log(`Found ${repos.length} accessible repositories in ${ORG}`);

  const dailyPushes = {};
  const dailyCommits = {};
  const perRepo = [];
  const allPushEvents = [];

  let totalPushes = 0;
  let strictPushEvents = 0;
  let totalBranchCreations = 0;
  let totalPrMerges = 0;
  let totalCommits = 0;

  for (const repo of repos) {
    const [activity, commits] = await Promise.all([
      fetchRepoActivity(repo.name),
      fetchRepoCommits(repo.name),
    ]);

    let repoPushes = 0;
    let repoStrictPushes = 0;
    let repoBranchCreations = 0;
    let repoPrMerges = 0;

    for (const ev of activity) {
      const day = ev.timestamp ? toUtcDayKey(ev.timestamp) : null;
      if (!day) continue;

      if (ev.activity_type === 'push' || ev.activity_type === 'force_push') {
        repoStrictPushes++;
        strictPushEvents++;
      } else if (ev.activity_type === 'branch_creation') {
        repoBranchCreations++;
        totalBranchCreations++;
      } else if (ev.activity_type === 'pr_merge') {
        repoPrMerges++;
        totalPrMerges++;
      }

      if (PUSH_TYPES.has(ev.activity_type)) {
        repoPushes++;
        totalPushes++;
        dailyPushes[day] = (dailyPushes[day] || 0) + 1;
        allPushEvents.push({
          repo: repo.name,
          type: ev.activity_type,
          ref: ev.ref,
          actor: ev.actor?.login || 'unknown',
          timestamp: ev.timestamp,
          before: ev.before?.slice(0, 7) || null,
          after: ev.after?.slice(0, 7) || null,
        });
      }
    }

    for (const commit of commits) {
      const date = commit.commit?.committer?.date || commit.commit?.author?.date;
      if (!date) continue;
      const day = toUtcDayKey(date);
      dailyCommits[day] = (dailyCommits[day] || 0) + 1;
    }

    totalCommits += commits.length;
    perRepo.push({
      name: repo.name,
      private: repo.private,
      pushes: repoPushes,
      strictPushEvents: repoStrictPushes,
      branchCreations: repoBranchCreations,
      prMerges: repoPrMerges,
      commits: commits.length,
    });
  }

  allPushEvents.sort((a, b) => b.timestamp.localeCompare(a.timestamp));

  const todayKey = toUtcDayKey(new Date());
  const { currentStreak, longestStreak, activeDays } = calculateStreaks(dailyPushes, todayKey);

  const dailyDetailed = [];
  for (let i = 29; i >= 0; i--) {
    const key = addUtcDays(todayKey, -i);
    dailyDetailed.push({
      date: key,
      pushes: dailyPushes[key] || 0,
      commits: dailyCommits[key] || 0,
    });
  }

  const result = {
    org: ORG,
    fetchedAt: new Date().toISOString(),
    reposScanned: repos.length,
    totalPushes,
    strictPushEvents,
    totalBranchCreations,
    totalPrMerges,
    totalCommits,
    currentStreak,
    longestStreak,
    activeDays,
    perRepo,
    dailyPushes: dailyDetailed.map((d) => d.pushes),
    dailyDetailed,
    recentPushes: allPushEvents,
  };

  await writeFile(CACHE_FILE, JSON.stringify(result, null, 2) + '\n', 'utf8');
  console.log('Saved org activity:', {
    reposScanned: result.reposScanned,
    totalPushes: result.totalPushes,
    strictPushEvents: result.strictPushEvents,
    totalCommits: result.totalCommits,
    currentStreak: result.currentStreak,
    longestStreak: result.longestStreak,
  });

  return result;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

export { main as fetchOrgActivity, calculateStreaks };
