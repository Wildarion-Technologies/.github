#!/usr/bin/env node
/**
 * Wildarion Technologies - Local Claude Code Token Tracker
 *
 * Tracks token usage from local Claude Code sessions and exposes
 * an API for the GitHub Action to fetch real data.
 *
 * Run: node claude-token-tracker.mjs [start|stop|status|stats|server]
 */

import { spawn, execSync } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import http from 'node:http';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DATA_DIR = join(__dirname, '..', 'data');
const DB_FILE = join(DATA_DIR, 'token-usage.json');
const PID_FILE = join(DATA_DIR, 'tracker.pid');
const LOG_FILE = join(DATA_DIR, 'tracker.log');
const PORT = process.env.TOKEN_TRACKER_PORT || 3456;

// Ensure data directory exists
if (!existsSync(DATA_DIR)) mkdirSync(DATA_DIR, { recursive: true });

// ============================================================================
// DATABASE
// ============================================================================

function loadDB() {
  if (!existsSync(DB_FILE)) return { sessions: [], daily: {} };
  try {
    return JSON.parse(readFileSync(DB_FILE, 'utf8'));
  } catch {
    return { sessions: [], daily: {} };
  }
}

function saveDB(db) {
  writeFileSync(DB_FILE, JSON.stringify(db, null, 2));
}

function getTodayKey() {
  return new Date().toISOString().split('T')[0];
}

function addTokens(inputTokens, outputTokens, model = 'unknown', project = 'unknown') {
  const db = loadDB();
  const today = getTodayKey();
  const timestamp = new Date().toISOString();

  const session = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    timestamp,
    date: today,
    inputTokens,
    outputTokens,
    totalTokens: inputTokens + outputTokens,
    model,
    project,
  };

  db.sessions.push(session);

  if (!db.daily[today]) {
    db.daily[today] = { input: 0, output: 0, total: 0, sessions: 0 };
  }
  db.daily[today].input += inputTokens;
  db.daily[today].output += outputTokens;
  db.daily[today].total += inputTokens + outputTokens;
  db.daily[today].sessions += 1;

  // Keep only last 90 days of sessions
  const cutoff = Date.now() - 90 * 24 * 60 * 60 * 1000;
  db.sessions = db.sessions.filter(s => new Date(s.timestamp).getTime() > cutoff);

  saveDB(db);
  log(`Added ${inputTokens + outputTokens} tokens (in:${inputTokens} out:${outputTokens})`);
  return session;
}

function getStats() {
  const db = loadDB();
  const today = getTodayKey();

  // Last 30 days
  const daily = [];
  for (let i = 29; i >= 0; i--) {
    const date = new Date();
    date.setDate(date.getDate() - i);
    const key = date.toISOString().split('T')[0];
    daily.push({
      date: key,
      tokens: db.daily[key]?.total || 0,
      input: db.daily[key]?.input || 0,
      output: db.daily[key]?.output || 0,
      sessions: db.daily[key]?.sessions || 0,
    });
  }

  // Total all time
  const totalTokens = Object.values(db.daily).reduce((sum, d) => sum + d.total, 0);

  // Current streak (consecutive days with > 0 tokens)
  let streak = 0;
  for (let i = 0; i < 365; i++) {
    const date = new Date();
    date.setDate(date.getDate() - i);
    const key = date.toISOString().split('T')[0];
    if (db.daily[key]?.total > 0) streak++;
    else if (i > 0) break;
  }

  return {
    totalTokens,
    currentStreak: streak,
    daily: daily.map(d => d.tokens),
    dailyDetailed: daily,
    todayTokens: db.daily[today]?.total || 0,
    sessionCount: db.sessions.length,
  };
}

// ============================================================================
// CLAUDE CODE HOOK INTEGRATION
// ============================================================================

/**
 * This integrates with Claude Code's hook system.
 * Add to ~/.claude/settings.json:
 *
 * {
 *   "hooks": {
 *     "PostToolUse": [{
 *       "matcher": "Task|Bash|Edit|Write|Read|Grep|Glob|LS|TodoWrite|NotebookEdit",
 *       "hooks": [{
 *         "type": "command",
 *         "command": "node /path/to/claude-token-tracker.mjs hook $TOOL_NAME $TOOL_INPUT $TOOL_OUTPUT"
 *       }]
 *     }]
 *   }
 * }
 */

function handleHook(toolName, toolInput, toolOutput) {
  // Estimate tokens from tool usage
  // This is a rough heuristic - real usage would come from Claude's API response
  const inputEstimate = estimateInputTokens(toolName, toolInput);
  const outputEstimate = estimateOutputTokens(toolName, toolOutput);

  if (inputEstimate > 0 || outputEstimate > 0) {
    addTokens(inputEstimate, outputEstimate, 'claude-code', toolName);
  }
}

function estimateInputTokens(toolName, input) {
  const str = JSON.stringify(input);
  // Rough: 1 token ≈ 4 chars for English
  return Math.ceil(str.length / 4);
}

function estimateOutputTokens(toolName, output) {
  const str = JSON.stringify(output);
  return Math.ceil(str.length / 4);
}

// ============================================================================
// BACKGROUND DAEMON (for continuous tracking)
// ============================================================================

let trackerInterval = null;

function startDaemon() {
  if (existsSync(PID_FILE)) {
    const pid = parseInt(readFileSync(PID_FILE, 'utf8'));
    try {
      process.kill(pid, 0);
      log(`Tracker already running (PID: ${pid})`);
      return;
    } catch {
      // Process dead, continue
    }
  }

  writeFileSync(PID_FILE, String(process.pid));
  log('Starting token tracker daemon...');

  // Track shell history for claude commands
  trackerInterval = setInterval(() => {
    trackClaudeHistory();
  }, 30000); // Every 30 seconds

  // Initial track
  trackClaudeHistory();
}

function stopDaemon() {
  if (existsSync(PID_FILE)) {
    const pid = parseInt(readFileSync(PID_FILE, 'utf8'));
    try {
      process.kill(pid, 'SIGTERM');
      log(`Stopped tracker (PID: ${pid})`);
    } catch (e) {
      log(`Tracker not running: ${e.message}`);
    }
    try { require('node:fs').unlinkSync(PID_FILE); } catch {}
  }
  if (trackerInterval) clearInterval(trackerInterval);
}

function trackClaudeHistory() {
  try {
    // Check zsh/fish/bash history for claude commands
    const shells = [
      { file: join(process.env.HOME, '.zsh_history'), pattern: /^: \d+:\d+;(.+)$/ },
      { file: join(process.env.HOME, '.bash_history'), pattern: /^(.+)$/ },
      { file: join(process.env.HOME, '.local/share/fish/fish_history'), pattern: /^- cmd: (.+)$/ },
    ];

    for (const { file, pattern } of shells) {
      if (!existsSync(file)) continue;
      const content = readFileSync(file, 'utf8');
      const lines = content.split('\n').slice(-100); // Last 100 commands

      for (const line of lines) {
        const match = line.match(pattern);
        if (match && match[1].includes('claude')) {
          // Estimate tokens from command
          const cmd = match[1];
          const tokens = estimateCommandTokens(cmd);
          if (tokens > 0) {
            addTokens(tokens, 0, 'claude-code', 'shell');
          }
        }
      }
    }
  } catch (e) {
    log(`History tracking error: ${e.message}`);
  }
}

function estimateCommandTokens(cmd) {
  // Heuristic: claude commands with more args = more tokens
  if (cmd.includes('--dangerously-skip-permissions')) return 500;
  if (cmd.includes(' claude ') || cmd.startsWith('claude ')) {
    const complexity = (cmd.match(/--/g) || []).length * 100;
    const length = cmd.length * 0.5;
    return Math.round(complexity + length + 200);
  }
  return 0;
}

// ============================================================================
// HTTP SERVER (for GitHub Action to fetch stats)
// ============================================================================

function startServer() {
  const server = http.createServer(async (req, res) => {
    // CORS
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      return res.end();
    }

    const url = new URL(req.url, `http://localhost:${PORT}`);

    if (url.pathname === '/api/public/stats' || url.pathname === '/stats') {
      const stats = getStats();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({
        periods: { allTime: { totalTokens: stats.totalTokens } },
        historyPreview: {
          summary: { totalTokens: stats.totalTokens, currentStreak: stats.currentStreak },
          daily: stats.dailyDetailed.map(d => ({ date: d.date, tokens: d.tokens })),
        },
      }));
    }

    if (url.pathname === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ status: 'ok', timestamp: new Date().toISOString() }));
    }

    res.writeHead(404);
    res.end('Not found');
  });

  server.listen(PORT, () => {
    log(`Token tracker API server running on http://localhost:${PORT}`);
    log(`Stats endpoint: http://localhost:${PORT}/api/public/stats`);
  });

  return server;
}

// ============================================================================
// CLI
// ============================================================================

function log(msg) {
  const line = `[${new Date().toISOString()}] ${msg}`;
  console.log(line);
  try {
    require('node:fs').appendFileSync(LOG_FILE, line + '\n');
  } catch {}
}

async function main() {
  const args = process.argv.slice(2);
  const cmd = args[0];

  switch (cmd) {
    case 'start':
      startDaemon();
      startServer();
      break;

    case 'stop':
      stopDaemon();
      break;

    case 'status':
      const stats = getStats();
      console.log(JSON.stringify(stats, null, 2));
      break;

    case 'stats':
      const s = getStats();
      console.log(`Total tokens: ${s.totalTokens.toLocaleString()}`);
      console.log(`Current streak: ${s.currentStreak} days`);
      console.log(`Today: ${s.todayTokens.toLocaleString()} tokens`);
      console.log(`Sessions tracked: ${s.sessionCount}`);
      break;

    case 'add':
      // Manual add: node tracker.mjs add <input> <output> [model] [project]
      const input = parseInt(args[1]) || 0;
      const output = parseInt(args[2]) || 0;
      const model = args[3] || 'manual';
      const project = args[4] || 'manual';
      addTokens(input, output, model, project);
      console.log(`Added ${input + output} tokens`);
      break;

    case 'hook':
      // Called by Claude Code hooks
      handleHook(args[1], JSON.parse(args[2] || '{}'), JSON.parse(args[3] || '{}'));
      break;

    case 'server':
      startServer();
      break;

    case 'install-hook':
      // Generate hook config for user
      const hookConfig = {
        hooks: {
          PostToolUse: [{
            matcher: "Task|Bash|Edit|Write|Read|Grep|Glob|LS|TodoWrite|NotebookEdit",
            hooks: [{
              type: "command",
              command: `node ${join(__dirname, 'claude-token-tracker.mjs')} hook $TOOL_NAME '$TOOL_INPUT' '$TOOL_OUTPUT'`
            }]
          }]
        }
      };
      console.log(JSON.stringify(hookConfig, null, 2));
      console.log('\nAdd this to ~/.claude/settings.json');
      break;

    default:
      console.log(`
Wildarion Token Tracker for Local Claude Code

Usage:
  node claude-token-tracker.mjs start       # Start daemon + API server
  node claude-token-tracker.mjs stop        # Stop daemon
  node claude-token-tracker.mjs status      # Show full stats JSON
  node claude-token-tracker.mjs stats       # Show summary
  node claude-token-tracker.mjs add <in> <out> [model] [project]
  node claude-token-tracker.mjs hook <tool> <input> <output>  # For Claude hooks
  node claude-token-tracker.mjs server      # Run API server only
  node claude-token-tracker.mjs install-hook # Print hook config

API Endpoints (when server running):
  GET http://localhost:${PORT}/api/public/stats  # For GitHub Action
  GET http://localhost:${PORT}/health            # Health check

Data stored in: ${DATA_DIR}
      `);
  }
}

main().catch(console.error);