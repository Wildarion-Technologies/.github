import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';

const DATA_DIR = path.join(process.cwd(), '..', 'data');
const CACHE_FILE = path.join(DATA_DIR, 'kaushalboii-activity.json');
const GITHUB_TOKEN = process.env.GITHUB_TOKEN || process.env.GH_PAT;

if (!existsSync(DATA_DIR)) await mkdir(DATA_DIR, { recursive: true });

const USER = 'kaushalboii';
const API_BASE = 'https://api.github.com';

async function ghRequest(endpoint) {
  if (!GITHUB_TOKEN) throw new Error('GITHUB_TOKEN not set');
  const res = await fetch(`${API_BASE}${endpoint}`, {
    headers: {
      'Authorization': `Bearer ${GITHUB_TOKEN}`,
      'Accept': 'application/vnd.github+json',
      'User-Agent': 'Wildarion-Dashboard',
    },
  });
  if (!res.ok) throw new Error(`GitHub API ${res.status}: ${await res.text()}`);
  return res.json();
}

async function fetchAllPages(endpoint, params = {}) {
  const results = [];
  let page = 1;
  while (true) {
    const query = new URLSearchParams({ ...params, page: String(page), per_page: '100' });
    const data = await ghRequest(`${endpoint}?${query}`);
    if (!data.length) break;
    results.push(...data);
    if (data.length < 100) break;
    page++;
    await new Promise(r => setTimeout(r, 100));
  }
  return results;
}

async function fetchUserRepos() {
  return fetchAllPages(`/users/${USER}/repos`, {
    type: 'owner',
    sort: 'updated',
    direction: 'desc',
  });
}

async function fetchRepoCommits(repoName, since) {
  try {
    return await fetchAllPages(`/repos/${USER}/${repoName}/commits`, {
      author: USER,
      since,
      per_page: 100,
    });
  } catch {
    return [];
  }
}

async function fetchUserEvents(since) {
  try {
    return await fetchAllPages(`/users/${USER}/events/public`, { per_page: 100 });
  } catch {
    return [];
  }
}

function calculateStreak(dailyCommits) {
  let streak = 0;
  const today = new Date();
  today.setHours(0, 0, 0, 0);

  for (let i = 0; i < 365; i++) {
    const date = new Date(today);
    date.setDate(date.getDate() - i);
    const key = date.toISOString().split('T')[0];
    if (dailyCommits[key] && dailyCommits[key] > 0) {
      streak++;
    } else if (i > 0) {
      break;
    }
  }
  return streak;
}

async function main() {
  console.log(`Fetching activity for ${USER}...`);

  const since = new Date(Date.now() - 365 * 24 * 60 * 60 * 1000).toISOString();

  const repos = await fetchUserRepos();
  console.log(`Found ${repos.length} repositories`);

  const allCommits = [];
  const concurrency = 5;
  for (let i = 0; i < repos.length; i += concurrency) {
    const batch = repos.slice(i, i + concurrency);
    const results = await Promise.allSettled(
      batch.map(r => fetchRepoCommits(r.name, since))
    );
    for (const result of results) {
      if (result.status === 'fulfilled') allCommits.push(...result.value);
    }
  }

  console.log(`Total commits found: ${allCommits.length}`);

  const dailyCommits = {};
  const dailyPushes = {};

  for (const commit of allCommits) {
    const date = commit.commit?.author?.date;
    if (!date) continue;
    const day = date.split('T')[0];
    dailyCommits[day] = (dailyCommits[day] || 0) + 1;
  }

  const events = await fetchUserEvents(since);
  for (const event of events) {
    if (event.type === 'PushEvent' && event.actor?.login === USER) {
      const day = event.created_at.split('T')[0];
      const pushCount = event.payload?.size || 1;
      dailyPushes[day] = (dailyPushes[day] || 0) + pushCount;
    }
  }

  const daily = [];
  const now = new Date();
  for (let i = 29; i >= 0; i--) {
    const date = new Date(now);
    date.setDate(date.getDate() - i);
    const key = date.toISOString().split('T')[0];
    daily.push({
      date: key,
      commits: dailyCommits[key] || 0,
      pushes: dailyPushes[key] || 0,
    });
  }

  const totalCommits = Object.values(dailyCommits).reduce((a, b) => a + b, 0);
  const totalPushes = Object.values(dailyPushes).reduce((a, b) => a + b, 0);
  const streak = calculateStreak(dailyCommits);

  const result = {
    user: USER,
    fetchedAt: new Date().toISOString(),
    totalCommits,
    totalPushes,
    currentStreak: streak,
    daily: daily.map(d => d.commits),
    dailyPushes: daily.map(d => d.pushes),
    dailyDetailed: daily,
  };

  await writeFile(CACHE_FILE, JSON.stringify(result, null, 2));
  console.log('Cached:', { totalCommits, totalPushes, streak });

  return result;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch(console.error);
}

export { main as fetchKaushalboiiActivity };