#!/usr/bin/env node
/**
 * Wildarion Technologies - GitHub Activity Tracker
 *
 * Fetches real organization activity from GitHub API:
 * - Commits, PRs, Issues, Releases
 * - Contributor stats
 * - Repository metrics
 * - Code frequency (additions/deletions)
 *
 * Run: node github-activity-tracker.mjs [fetch|server|stats]
 */

import http from 'node:http';
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DATA_DIR = join(__dirname, '..', 'data');
const CACHE_FILE = join(DATA_DIR, 'github-activity.json');
const PORT = process.env.GITHUB_ACTIVITY_PORT || 3457;

const ORG = 'Wildarion-Technologies';
const GITHUB_TOKEN = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
const API_BASE = 'https://api.github.com';

if (!existsSync(DATA_DIR)) mkdirSync(DATA_DIR, { recursive: true });

// ============================================================================
// GITHUB API
// ============================================================================

async function ghRequest(endpoint, options = {}) {
  if (!GITHUB_TOKEN) {
    throw new Error('GITHUB_TOKEN not set');
  }

  const url = `${API_BASE}${endpoint}`;
  const response = await fetch(url, {
    headers: {
      'Authorization': `Bearer ${GITHUB_TOKEN}`,
      'Accept': 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'Wildarion-Activity-Tracker',
    },
    ...options,
  });

  if (!response.ok) {
    const text = await response.text();
    throw new Error(`GitHub API ${response.status}: ${text}`);
  }

  return response.json();
}

async function fetchAllPages(endpoint, params = {}) {
  const results = [];
  let page = 1;
  const perPage = 100;

  while (true) {
    const query = new URLSearchParams({ ...params, page: String(page), per_page: String(perPage) });
    const data = await ghRequest(`${endpoint}?${query}`);
    if (!data.length) break;
    results.push(...data);
    if (data.length < perPage) break;
    page++;
    // Rate limit protection
    await new Promise(r => setTimeout(r, 100));
  }
  return results;
}

// ============================================================================
// DATA FETCHERS
// ============================================================================

async function fetchOrgRepos() {
  return fetchAllPages(`/orgs/${ORG}/repos`, {
    type: 'public',
    sort: 'updated',
    direction: 'desc',
  });
}

async function fetchRepoActivity(repoName, since) {
  const [commits, pulls, issues, releases, workflows] = await Promise.allSettled([
    fetchAllPages(`/repos/${ORG}/${repoName}/commits`, { since, per_page: 100 }),
    fetchAllPages(`/repos/${ORG}/${repoName}/pulls`, { state: 'all', since, per_page: 100 }),
    fetchAllPages(`/repos/${ORG}/${repoName}/issues`, { state: 'all', since, per_page: 100 }),
    fetchAllPages(`/repos/${ORG}/${repoName}/releases`, { per_page: 20 }),
    fetchAllPages(`/repos/${ORG}/${repoName}/actions/runs`, { per_page: 50 }),
  ]);

  return {
    repo: repoName,
    commits: commits.status === 'fulfilled' ? commits.value : [],
    pulls: pulls.status === 'fulfilled' ? pulls.value : [],
    issues: issues.status === 'fulfilled' ? issues.value.filter(i => !i.pull_request) : [],
    releases: releases.status === 'fulfilled' ? releases.value : [],
    workflows: workflows.status === 'fulfilled' ? workflows.value : [],
  };
}

async function fetchContributors(repoName) {
  try {
    return await fetchAllPages(`/repos/${ORG}/${repoName}/contributors`, { per_page: 100 });
  } catch {
    return [];
  }
}

async function fetchCodeFrequency(repoName) {
  try {
    // GitHub's code frequency API returns weekly aggregates
    const data = await ghRequest(`/repos/${ORG}/${repoName}/stats/code_frequency`);
    return data || [];
  } catch {
    return [];
  }
}

async function fetchCommitActivity(repoName) {
  try {
    const data = await ghRequest(`/repos/${ORG}/${repoName}/stats/commit_activity`);
    return data || [];
  } catch {
    return [];
  }
}

async function fetchParticipationStats(repoName) {
  try {
    const data = await ghRequest(`/repos/${ORG}/${repoName}/stats/participation`);
    return data || { all: [], owner: [] };
  } catch {
    return { all: [], owner: [] };
  }
}

// ============================================================================
// AGGREGATION
// ============================================================================

function aggregateActivity(reposData, since) {
  const daily = new Map(); // date -> { commits, prs, issues, releases, workflows }
  const contributors = new Map(); // login -> { commits, prs, issues, reviews }
  const repos = new Map(); // repo -> stats
  const languages = new Map(); // language -> bytes

  let totalStars = 0;
  let totalForks = 0;
  let totalWatchers = 0;

  for (const repoData of reposData) {
    const { repo, commits, pulls, issues, releases, workflows } = repoData;

    // Repo metadata
    if (repos.size === 0) {
      // We'll get this from the initial repo list
    }

    // Daily activity
    const addDaily = (dateStr, type, count = 1) => {
      const key = dateStr.split('T')[0];
      if (!daily.has(key)) daily.set(key, { commits: 0, prs: 0, issues: 0, releases: 0, workflows: 0 });
      const day = daily.get(key);
      day[type] = (day[type] || 0) + count;
    };

    // Commits
    for (const c of commits) {
      const date = c.commit?.author?.date || c.commit?.committer?.date;
      if (date) addDaily(date, 'commits');
      const author = c.author?.login || c.commit?.author?.name || 'unknown';
      if (!contributors.has(author)) contributors.set(author, { commits: 0, prs: 0, issues: 0, reviews: 0, repos: new Set() });
      contributors.get(author).commits++;
      contributors.get(author).repos.add(repo);
    }

    // PRs
    for (const pr of pulls) {
      const date = pr.created_at;
      addDaily(date, 'prs');
      const author = pr.user?.login;
      if (author) {
        if (!contributors.has(author)) contributors.set(author, { commits: 0, prs: 0, issues: 0, reviews: 0, repos: new Set() });
        contributors.get(author).prs++;
        contributors.get(author).repos.add(repo);
      }
      // Reviews
      if (pr.merged_at) {
        addDaily(pr.merged_at, 'prs'); // Count merges separately?
      }
    }

    // Issues
    for (const issue of issues) {
      const date = issue.created_at;
      addDaily(date, 'issues');
      const author = issue.user?.login;
      if (author) {
        if (!contributors.has(author)) contributors.set(author, { commits: 0, prs: 0, issues: 0, reviews: 0, repos: new Set() });
        contributors.get(author).issues++;
        contributors.get(author).repos.add(repo);
      }
    }

    // Releases
    for (const rel of releases) {
      const date = rel.published_at || rel.created_at;
      if (date) addDaily(date, 'releases');
    }

    // Workflows
    for (const wf of workflows) {
      const date = wf.created_at;
      addDaily(date, 'workflows');
    }
  }

  // Convert to arrays for last 30 days
  const dailyArray = [];
  const now = new Date();
  for (let i = 29; i >= 0; i--) {
    const date = new Date(now);
    date.setDate(date.getDate() - i);
    const key = date.toISOString().split('T')[0];
    const data = daily.get(key) || { commits: 0, prs: 0, issues: 0, releases: 0, workflows: 0 };
    dailyArray.push({ date: key, ...data, total: data.commits + data.prs + data.issues + data.releases + data.workflows });
  }

  // Top contributors
  const topContributors = Array.from(contributors.entries())
    .map(([login, stats]) => ({
      login,
      commits: stats.commits,
      prs: stats.prs,
      issues: stats.issues,
      reviews: stats.reviews,
      total: stats.commits + stats.prs + stats.issues + stats.reviews,
      repos: stats.repos.size,
    }))
    .sort((a, b) => b.total - a.total)
    .slice(0, 20);

  return {
    daily: dailyArray,
    contributors: topContributors,
    summary: {
      totalCommits: dailyArray.reduce((s, d) => s + d.commits, 0),
      totalPRs: dailyArray.reduce((s, d) => s + d.prs, 0),
      totalIssues: dailyArray.reduce((s, d) => s + d.issues, 0),
      totalReleases: dailyArray.reduce((s, d) => s + d.releases, 0),
      totalWorkflows: dailyArray.reduce((s, d) => s + d.workflows, 0),
      activeContributors: topContributors.filter(c => c.total > 0).length,
    },
  };
}

// ============================================================================
// MAIN FETCH
// ============================================================================

async function fetchAllActivity() {
  console.log(`Fetching activity for ${ORG}...`);

  const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();

  // Get all public repos
  const repos = await fetchOrgRepos();
  console.log(`Found ${repos.length} public repositories`);

  // Filter out archived/forks if needed
  const activeRepos = repos.filter(r => !r.archived && !r.fork).slice(0, 30); // Limit to 30 most active

  // Fetch activity for each repo (parallel with concurrency limit)
  const reposData = [];
  const concurrency = 5;
  for (let i = 0; i < activeRepos.length; i += concurrency) {
    const batch = activeRepos.slice(i, i + concurrency);
    const results = await Promise.allSettled(
      batch.map(r => fetchRepoActivity(r.name, since))
    );
    for (const result of results) {
      if (result.status === 'fulfilled') {
        reposData.push(result.value);
      } else {
        console.warn(`Failed to fetch repo: ${result.reason}`);
      }
    }
    console.log(`Processed ${Math.min(i + concurrency, activeRepos.length)}/${activeRepos.length} repos`);
  }

  // Aggregate
  const aggregated = aggregateActivity(reposData, since);

  // Add repo metadata
  const repoStats = activeRepos.map(r => ({
    name: r.name,
    description: r.description,
    stars: r.stargazers_count,
    forks: r.forks_count,
    watchers: r.watchers_count,
    language: r.language,
    openIssues: r.open_issues_count,
    updatedAt: r.updated_at,
    createdAt: r.created_at,
    url: r.html_url,
  }));

  const result = {
    org: ORG,
    fetchedAt: new Date().toISOString(),
    period: { days: 30, since },
    repos: repoStats,
    activity: aggregated,
    totals: {
      repos: repos.length,
      activeRepos: activeRepos.length,
      stars: repoStats.reduce((s, r) => s + r.stars, 0),
      forks: repoStats.reduce((s, r) => s + r.forks, 0),
      watchers: repoStats.reduce((s, r) => s + r.watchers, 0),
    },
  };

  // Cache
  writeFileSync(CACHE_FILE, JSON.stringify(result, null, 2));
  console.log(`Cached to ${CACHE_FILE}`);

  return result;
}

async function loadCached() {
  if (!existsSync(CACHE_FILE)) return null;
  const data = JSON.parse(readFileSync(CACHE_FILE, 'utf8'));
  // Check if cache is fresh (< 1 hour)
  const age = Date.now() - new Date(data.fetchedAt).getTime();
  if (age > 60 * 60 * 1000) return null;
  return data;
}

// ============================================================================
// HTTP SERVER
// ============================================================================

function startServer() {
  const server = http.createServer(async (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      return res.end();
    }

    const url = new URL(req.url, `http://localhost:${PORT}`);

    if (url.pathname === '/api/public/activity' || url.pathname === '/activity') {
      let data = await loadCached();
      if (!data) {
        try {
          data = await fetchAllActivity();
        } catch (e) {
          console.error('Fetch failed:', e);
          res.writeHead(500, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ error: e.message }));
        }
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(data));
    }

    if (url.pathname === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ status: 'ok', timestamp: new Date().toISOString() }));
    }

    res.writeHead(404);
    res.end('Not found');
  });

  server.listen(PORT, () => {
    console.log(`GitHub Activity API server on http://localhost:${PORT}`);
    console.log(`Activity endpoint: http://localhost:${PORT}/api/public/activity`);
  });

  return server;
}

// ============================================================================
// CLI
// ============================================================================

async function main() {
  const args = process.argv.slice(2);
  const cmd = args[0];

  switch (cmd) {
    case 'fetch':
      await fetchAllActivity();
      break;
    case 'server':
      startServer();
      break;
    case 'stats':
      const cached = await loadCached();
      if (cached) {
        console.log(JSON.stringify(cached.activity.summary, null, 2));
      } else {
        console.log('No cache. Run "fetch" first.');
      }
      break;
    default:
      console.log(`
Wildarion GitHub Activity Tracker

Usage:
  node github-activity-tracker.mjs fetch     # Fetch all org activity (needs GITHUB_TOKEN)
  node github-activity-tracker.mjs server    # Run API server
  node github-activity-tracker.mjs stats     # Show cached summary

Requires:
  GITHUB_TOKEN env var with 'repo' and 'read:org' scopes

Data includes (last 30 days):
  - Daily commits, PRs, issues, releases, workflow runs
  - Top 20 contributors with breakdown
  - Repository stats (stars, forks, languages)
  - Organization totals

Cache: ${DATA_DIR}/github-activity.json (1 hour TTL)
      `);
  }
}

main().catch(console.error);