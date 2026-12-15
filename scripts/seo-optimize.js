#!/usr/bin/env node
// Monthly first-party SEO autopilot (100% free APIs, no paid SERP scrapers).
//
// What it does:
//   1. Verifies live site SEO health (HTTP 200 on core assets, 404 on bogus URL,
//      canonical, robots, sitemap, and IndexNow key file).
//   2. Pulls real search queries, impressions, clicks, and CTR from:
//      - Google Search Console Search Analytics API (free, GSC_SERVICE_ACCOUNT_JSON)
//      - Google Search Console URL Inspection API (free, same secret)
//      - Bing Webmaster API GetQueryStats (free, BING_WEBMASTER_API_KEY)
//   3. With enough data and after the 28-day cooldown, picks the best-matching
//      pre-written, 52-56 char <title> + <meta name="description"> variant (with
//      automatic CTR-drop rollback) and refreshes JSON-LD VideoGame.keywords.
//   4. Never modifies visible HTML (<body>) or style.css.
//
// Usage:
//   node scripts/seo-optimize.js [--apply] [--dry-run] [--force]
//     [--skip-live-check] [--report-out FILE] [--state-file FILE] [--fixture FILE]
"use strict";

const fs = require("fs");
const path = require("path");
const { parseServiceAccount, getAccessToken } = require("./google-auth.js");

const ROOT = path.resolve(__dirname, "..");
const config = JSON.parse(fs.readFileSync(path.join(__dirname, "seo-config.json"), "utf8"));
const ap = config.autopilot;
const BASE = config.siteUrl.replace(/\/+$/, "");
const SITE_URL = process.env.GSC_SITE_URL || `${BASE}/`;
const INDEX_PATH = path.join(ROOT, "index.html");
const INDEXNOW_KEY = fs.readFileSync(path.join(ROOT, config.indexNowKeyFile), "utf8").trim();

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const apply = args.includes("--apply") && !dryRun;
const force = args.includes("--force");
const skipLiveCheck = args.includes("--skip-live-check");
function flagValue(name) {
  const i = args.indexOf(name);
  return i !== -1 ? args[i + 1] : null;
}
const reportOut = flagValue("--report-out");
const stateFile = path.resolve(flagValue("--state-file") || path.join(ROOT, ".github", "seo-state.json"));
const fixturePath = flagValue("--fixture");

function isoDateDaysAgo(days) {
  return new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);
}

function normalize(s) {
  return String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function decodeEntities(s) {
  return String(s || "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&mdash;/g, "—");
}

function mdCell(s) {
  return String(s || "").replace(/[\r\n|]+/g, " ").trim();
}

function redactSecrets(s) {
  return String(s || "").replace(/(api_?key|access_token|token)=[^&\s]+/gi, "$1=REDACTED");
}

async function fetchWithTimeout(url, opts = {}, timeoutMs = 15000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...opts, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

// ---------- Live site health check ----------

async function runLiveHealthCheck() {
  const results = [];
  const checks = [
    {
      name: "Homepage /",
      url: `${BASE}/`,
      expectStatus: 200,
      checkBody: (t) => t.includes('rel="canonical"') && t.includes(`${BASE}/`) && !/noindex/i.test(t),
    },
    {
      name: "robots.txt",
      url: `${BASE}/robots.txt`,
      expectStatus: 200,
      checkBody: (t) => t.includes(`Sitemap: ${BASE}/sitemap.xml`),
    },
    {
      name: "sitemap.xml",
      url: `${BASE}/sitemap.xml`,
      expectStatus: 200,
      checkBody: (t) => t.includes(`<loc>${BASE}/</loc>`),
    },
    {
      name: "manifest.webmanifest",
      url: `${BASE}/manifest.webmanifest`,
      expectStatus: 200,
      checkBody: (t) => { try { return Boolean(JSON.parse(t).name); } catch { return false; } },
    },
    {
      name: "IndexNow key file",
      url: `${BASE}/${config.indexNowKeyFile}`,
      expectStatus: 200,
      checkBody: (t) => t.trim() === INDEXNOW_KEY,
    },
    {
      name: "assets/og-image.png",
      url: `${BASE}/assets/og-image.png`,
      expectStatus: 200,
      binary: true,
    },
    {
      name: "Missing path returns 404",
      url: `${BASE}/__seo-check-404__`,
      expectStatus: 404,
      binary: true,
    },
  ];

  for (const c of checks) {
    try {
      const res = await fetchWithTimeout(c.url, { headers: { "Cache-Control": "no-cache" } });
      if (res.status !== c.expectStatus) {
        results.push({ name: c.name, ok: false, detail: `HTTP ${res.status} (expected ${c.expectStatus})` });
        continue;
      }
      if (!c.binary && c.checkBody) {
        const body = await res.text();
        if (!c.checkBody(body)) {
          results.push({ name: c.name, ok: false, detail: "HTTP 200 but expected content missing" });
          continue;
        }
      }
      results.push({ name: c.name, ok: true, detail: `HTTP ${res.status}` });
    } catch (err) {
      results.push({ name: c.name, ok: false, detail: redactSecrets(err.message) });
    }
  }
  return results;
}

// ---------- First-party search APIs (free) ----------

async function fetchGoogleData() {
  const raw = process.env.GSC_SERVICE_ACCOUNT_JSON;
  const sa = parseServiceAccount(raw);
  if (!sa) return { status: "skipped", queries: [], inspection: null };

  const token = await getAccessToken(sa, "https://www.googleapis.com/auth/webmasters.readonly");
  const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };

  // End 3 days ago to avoid Search Console's 2-3 day processing lag
  const endDate = isoDateDaysAgo(3);
  const startDate = isoDateDaysAgo(30);
  const analyticsUrl = `https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(SITE_URL)}/searchAnalytics/query`;
  const aRes = await fetchWithTimeout(analyticsUrl, {
    method: "POST",
    headers,
    body: JSON.stringify({ startDate, endDate, dimensions: ["query"], rowLimit: 250 }),
  });
  if (!aRes.ok) {
    throw new Error(`GSC Search Analytics HTTP ${aRes.status}: ${redactSecrets((await aRes.text()).slice(0, 200))}`);
  }
  const aData = await aRes.json();
  const queries = (aData.rows || []).map((r) => ({
    query: (r.keys && r.keys[0]) || "",
    impressions: Number(r.impressions || 0),
    clicks: Number(r.clicks || 0),
    position: Number(r.position || 0),
    source: "Google",
  })).filter((r) => r.query && r.impressions > 0);

  let inspection = null;
  try {
    const iRes = await fetchWithTimeout("https://searchconsole.googleapis.com/v1/urlInspection/index:inspect", {
      method: "POST",
      headers,
      body: JSON.stringify({ inspectionUrl: `${BASE}/`, siteUrl: SITE_URL, languageCode: "en-US" }),
    });
    if (iRes.ok) {
      const iData = await iRes.json();
      const idx = (iData.inspectionResult && iData.inspectionResult.indexStatusResult) || {};
      inspection = {
        verdict: idx.verdict || "UNKNOWN",
        coverageState: idx.coverageState || "Unknown",
        indexingState: idx.indexingState || "Unknown",
        lastCrawlTime: idx.lastCrawlTime || "Never",
      };
    }
  } catch {
    // Non-fatal; Search Analytics already succeeded
  }

  return { status: "ok", queries, inspection };
}

function parseBingDate(raw) {
  const m = String(raw || "").match(/\/Date\((\d+)/);
  return m ? Number(m[1]) : 0;
}

async function fetchBingData() {
  const apiKey = (process.env.BING_WEBMASTER_API_KEY || "").trim();
  if (!apiKey) return { status: "skipped", queries: [] };

  const params = new URLSearchParams({ siteUrl: `${BASE}/`, apikey: apiKey });
  const res = await fetchWithTimeout(`https://ssl.bing.com/webmaster/api.svc/json/GetQueryStats?${params.toString()}`, {
    headers: { Accept: "application/json" },
  });
  if (!res.ok) {
    throw new Error(`Bing Webmaster API HTTP ${res.status}`);
  }
  const data = await res.json();
  const rows = Array.isArray(data.d) ? data.d : [];
  const cutoff = Date.now() - 30 * 86400000;
  const byQuery = new Map();
  for (const r of rows) {
    const ts = parseBingDate(r.Date);
    if (ts && ts < cutoff) continue;
    const q = String(r.Query || "").trim();
    const imp = Number(r.Impressions || 0);
    const clk = Number(r.Clicks || 0);
    const pos = Number(r.AvgImpressionPosition || 0);
    if (!q || imp <= 0) continue;
    const prev = byQuery.get(q) || { query: q, impressions: 0, clicks: 0, posWeighted: 0, source: "Bing" };
    prev.impressions += imp;
    prev.clicks += clk;
    prev.posWeighted += pos * imp;
    byQuery.set(q, prev);
  }
  const queries = [...byQuery.values()].map((x) => ({
    query: x.query,
    impressions: x.impressions,
    clicks: x.clicks,
    position: x.impressions ? x.posWeighted / x.impressions : 0,
    source: "Bing",
  }));
  return { status: "ok", queries };
}

// ---------- State & HTML helpers ----------

function readState() {
  try {
    return JSON.parse(fs.readFileSync(stateFile, "utf8"));
  } catch {
    return {
      currentVariant: ap.variants[0].id,
      previousVariant: null,
      lastChangedAt: null,
      baselineCtr: null,
      baselineImpressions: 0,
      backoffUntil: {},
      history: [],
    };
  }
}

function readCurrentIndex(html) {
  const titleM = html.match(/<title>([^<]+)<\/title>/i);
  const title = titleM ? decodeEntities(titleM[1].trim()) : "";
  const descM = html.match(/<meta\s+name=["']description["']\s+content=["']([^"']*)["']/i);
  const description = descM ? decodeEntities(descM[1].trim()) : "";
  let keywords = "";
  const ldM = html.match(/<script\s+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/i);
  if (ldM) {
    const ld = JSON.parse(ldM[1]);
    const graph = Array.isArray(ld["@graph"]) ? ld["@graph"] : [ld];
    const hasType = (n, t) => (Array.isArray(n["@type"]) ? n["@type"].includes(t) : n["@type"] === t);
    const game = graph.find((n) => hasType(n, "VideoGame"));
    if (game && typeof game.keywords === "string") keywords = game.keywords;
  }
  return { title, description, keywords };
}

function replaceMeta(html, attr, key, newValue) {
  const escapedKey = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`(<meta\\s+${attr}=["']${escapedKey}["']\\s+content=["'])([^"']*)(["'][^>]*>)`, "i");
  if (!re.test(html)) throw new Error(`Missing meta tag ${attr}="${key}"`);
  return html.replace(re, `$1${escapeHtml(newValue)}$3`);
}

function applyMetadataToIndex(html, variant, keywordsStr) {
  let out = html.replace(/<title>[^<]*<\/title>/i, `<title>${escapeHtml(variant.title)}</title>`);
  out = replaceMeta(out, "name", "description", variant.description);
  out = replaceMeta(out, "property", "og:title", variant.title);
  out = replaceMeta(out, "property", "og:description", variant.description);
  out = replaceMeta(out, "name", "twitter:title", variant.title);
  out = replaceMeta(out, "name", "twitter:description", variant.description);

  const ldRe = /(<script\s+type=["']application\/ld\+json["'][^>]*>\s*)([\s\S]*?)(\s*<\/script>)/i;
  const ldM = out.match(ldRe);
  if (!ldM) throw new Error("Missing JSON-LD block in index.html");
  const ld = JSON.parse(ldM[2]);
  const graph = Array.isArray(ld["@graph"]) ? ld["@graph"] : [ld];
  const hasType = (n, t) => (Array.isArray(n["@type"]) ? n["@type"].includes(t) : n["@type"] === t);
  const game = graph.find((n) => hasType(n, "VideoGame"));
  if (!game) throw new Error("Missing VideoGame node in JSON-LD");
  game.keywords = keywordsStr;
  const formatted = JSON.stringify(ld, null, 2).split("\n").map((l) => "  " + l).join("\n");
  out = out.replace(ldRe, `${ldM[1].trimEnd()}\n${formatted}\n  </script>`);
  return out;
}

// ---------- Scoring & decision ----------

function containsPhrase(haystackNorm, needle) {
  const n = normalize(needle);
  return Boolean(n) && (` ${haystackNorm} `).includes(` ${n} `);
}

function mergeQueries(list) {
  const byQ = new Map();
  for (const r of list) {
    const key = normalize(r.query);
    if (!key) continue;
    const prev = byQ.get(key) || { query: r.query.trim(), impressions: 0, clicks: 0, posWeighted: 0, sources: new Set() };
    prev.impressions += r.impressions;
    prev.clicks += r.clicks;
    prev.posWeighted += r.position * r.impressions;
    prev.sources.add(r.source);
    byQ.set(key, prev);
  }
  return [...byQ.values()]
    .map((x) => ({
      query: x.query,
      impressions: x.impressions,
      clicks: x.clicks,
      ctr: x.impressions ? x.clicks / x.impressions : 0,
      position: x.impressions ? x.posWeighted / x.impressions : 0,
      sources: [...x.sources].sort().join("+"),
    }))
    .sort((a, b) => b.impressions - a.impressions || b.clicks - a.clicks);
}

function decide(mergedQueries, currentIndex, state, nowMs) {
  const totalImpressions = mergedQueries.reduce((s, r) => s + r.impressions, 0);
  const totalClicks = mergedQueries.reduce((s, r) => s + r.clicks, 0);
  const overallCtr = totalImpressions ? totalClicks / totalImpressions : 0;

  const variantById = new Map(ap.variants.map((v) => [v.id, v]));
  const currentVariant =
    ap.variants.find((v) => v.title === currentIndex.title) ||
    variantById.get(state.currentVariant) ||
    ap.variants[0];

  // Score each variant using real non-brand queries weighted by impressions
  const hostNorm = normalize(config.host);
  const scores = ap.variants.map((v) => {
    let score = 0;
    for (const r of mergedQueries) {
      const qNorm = normalize(r.query);
      if (qNorm.includes(hostNorm)) continue; // skip direct domain lookups
      const matched = v.signals.some((sig) => containsPhrase(qNorm, sig));
      if (matched) score += r.impressions;
    }
    const backoffUntil = state.backoffUntil && state.backoffUntil[v.id] ? Date.parse(state.backoffUntil[v.id]) : 0;
    return { variant: v, score, backedOff: backoffUntil > nowMs, backoffUntil };
  });

  // Score allowlisted extra keywords against real queries
  const coreNorm = new Set(ap.coreKeywords.map(normalize));
  const extraMatches = ap.allowedExtraKeywords
    .filter((k) => !coreNorm.has(normalize(k)))
    .map((k) => {
      let imp = 0;
      for (const r of mergedQueries) {
        if (containsPhrase(normalize(r.query), k)) imp += r.impressions;
      }
      return { keyword: k, impressions: imp };
    })
    .filter((x) => x.impressions > 0)
    .sort((a, b) => b.impressions - a.impressions || a.keyword.localeCompare(b.keyword));

  const slots = Math.max(0, ap.maxKeywords - ap.coreKeywords.length);
  const pickedExtra = extraMatches.slice(0, slots).map((x) => x.keyword);
  const existingKw = currentIndex.keywords.split(",").map((k) => k.trim()).filter(Boolean);
  if (pickedExtra.length < slots) {
    const seen = new Set([...coreNorm, ...pickedExtra.map(normalize)]);
    for (const k of existingKw) {
      if (pickedExtra.length >= slots) break;
      const n = normalize(k);
      if (!seen.has(n)) { pickedExtra.push(k); seen.add(n); }
    }
  }
  const nextKeywords = [...ap.coreKeywords, ...pickedExtra].join(", ");

  const daysSinceChange = state.lastChangedAt ? (nowMs - Date.parse(state.lastChangedAt)) / 86400000 : Infinity;
  const inCooldown = !force && daysSinceChange < ap.cooldownDays;

  let chosenVariant = currentVariant;
  let action = "hold";
  let reason = "";
  let revertedFrom = null;

  if (totalImpressions < ap.minImpressions && !force) {
    reason = `Only ${totalImpressions} impressions (minimum ${ap.minImpressions} required before changing metadata).`;
  } else if (inCooldown) {
    reason = `Cooldown active (${Math.floor(daysSinceChange)}/${ap.cooldownDays} days since last change).`;
  } else if (
    state.previousVariant &&
    variantById.has(state.previousVariant) &&
    state.previousVariant !== currentVariant.id &&
    totalImpressions >= ap.minImpressionsForRevert &&
    typeof state.baselineCtr === "number" &&
    state.baselineCtr > 0 &&
    overallCtr < state.baselineCtr * (1 - ap.minCtrDropToRevert)
  ) {
    chosenVariant = variantById.get(state.previousVariant);
    action = "revert";
    revertedFrom = currentVariant.id;
    reason = `CTR dropped from ${(state.baselineCtr * 100).toFixed(2)}% to ${(overallCtr * 100).toFixed(2)}% (> ${(ap.minCtrDropToRevert * 100).toFixed(0)}% drop over ${totalImpressions} impressions); reverting to "${chosenVariant.id}".`;
  } else {
    const currentScore = (scores.find((s) => s.variant.id === currentVariant.id) || { score: 0 }).score;
    const eligible = scores.filter((s) => !s.backedOff).sort((a, b) => b.score - a.score);
    const best = eligible[0];
    if (best && best.variant.id !== currentVariant.id) {
      const beatsMargin = currentScore === 0
        ? best.score >= ap.minNewScoreWhenZero
        : best.score >= currentScore * ap.minWinMargin;
      if (beatsMargin) {
        chosenVariant = best.variant;
        action = "switch";
        reason = `Variant "${best.variant.id}" scored ${best.score} vs current "${currentVariant.id}" (${currentScore}), exceeding margin ${ap.minWinMargin}x.`;
      } else {
        reason = `Current variant "${currentVariant.id}" (${currentScore}) remains within margin of "${best.variant.id}" (${best.score}).`;
      }
    } else {
      reason = `Current variant "${currentVariant.id}" is already the highest-scoring eligible variant.`;
    }
  }

  const metaChanged =
    chosenVariant.title !== currentIndex.title ||
    chosenVariant.description !== currentIndex.description;
  const kwChanged = !inCooldown && totalImpressions >= ap.minImpressions && extraMatches.length > 0 && nextKeywords !== currentIndex.keywords;
  const finalKeywords = kwChanged ? nextKeywords : currentIndex.keywords;

  return {
    totalImpressions,
    totalClicks,
    overallCtr,
    currentVariant,
    chosenVariant,
    action,
    reason,
    revertedFrom,
    scores,
    finalKeywords,
    metaChanged,
    kwChanged,
    changed: metaChanged || kwChanged,
  };
}

async function main() {
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const indexHtml = fs.readFileSync(INDEX_PATH, "utf8");
  const currentIndex = readCurrentIndex(indexHtml);
  const state = readState();

  let health = [];
  let google = { status: "skipped", queries: [], inspection: null };
  let bing = { status: "skipped", queries: [] };
  const apiErrors = [];

  if (fixturePath) {
    const fx = JSON.parse(fs.readFileSync(path.resolve(fixturePath), "utf8"));
    health = fx.health || [];
    google = fx.google || google;
    bing = fx.bing || bing;
  } else {
    if (!skipLiveCheck && !dryRun) {
      health = await runLiveHealthCheck();
    }
    try {
      google = await fetchGoogleData();
    } catch (err) {
      google = { status: "error", queries: [], inspection: null };
      apiErrors.push(`Google: ${redactSecrets(err.message)}`);
    }
    try {
      bing = await fetchBingData();
    } catch (err) {
      bing = { status: "error", queries: [] };
      apiErrors.push(`Bing: ${redactSecrets(err.message)}`);
    }
  }

  const merged = mergeQueries([...(google.queries || []), ...(bing.queries || [])]);
  const d = decide(merged, currentIndex, state, nowMs);

  let applied = false;
  if (apply && d.changed) {
    const updatedHtml = applyMetadataToIndex(indexHtml, d.chosenVariant, d.finalKeywords);
    fs.writeFileSync(INDEX_PATH, updatedHtml, "utf8");

    const nextBackoff = { ...(state.backoffUntil || {}) };
    if (d.revertedFrom) {
      nextBackoff[d.revertedFrom] = new Date(nowMs + ap.revertBackoffDays * 86400000).toISOString();
    }
    const nextState = {
      currentVariant: d.chosenVariant.id,
      previousVariant: d.metaChanged ? d.currentVariant.id : state.previousVariant,
      lastChangedAt: nowIso,
      baselineCtr: d.metaChanged ? Number(d.overallCtr.toFixed(6)) : state.baselineCtr,
      baselineImpressions: d.metaChanged ? d.totalImpressions : state.baselineImpressions,
      backoffUntil: nextBackoff,
      history: [
        ...(state.history || []).slice(-11),
        {
          date: nowIso.slice(0, 10),
          action: d.action,
          from: d.currentVariant.id,
          to: d.chosenVariant.id,
          impressions: d.totalImpressions,
          clicks: d.totalClicks,
          ctr: Number(d.overallCtr.toFixed(4)),
        },
      ],
    };
    fs.mkdirSync(path.dirname(stateFile), { recursive: true });
    fs.writeFileSync(stateFile, JSON.stringify(nextState, null, 2) + "\n", "utf8");
    applied = true;
  }

  // Build Markdown summary
  const lines = [];
  lines.push("## SEO Autopilot Report");
  lines.push("");
  lines.push(`- **Run date:** ${nowIso.slice(0, 10)}`);
  lines.push(`- **Google Search Console:** \`${google.status}\` (${(google.queries || []).length} queries)`);
  lines.push(`- **Bing Webmaster API:** \`${bing.status}\` (${(bing.queries || []).length} queries)`);
  lines.push(`- **28-day totals:** ${d.totalImpressions} impressions, ${d.totalClicks} clicks, ${(d.overallCtr * 100).toFixed(2)}% CTR`);
  lines.push(`- **Active variant:** \`${d.currentVariant.id}\` → \`${d.chosenVariant.id}\` (${d.action})`);
  lines.push(`- **Decision:** ${d.reason}`);
  lines.push(`- **Applied to \`index.html\`:** ${applied ? "Yes" : d.changed ? (dryRun ? "No (dry run)" : "No (pass `--apply`)") : "No (no change needed)"}`);
  lines.push("");

  if (google.inspection) {
    const ins = google.inspection;
    lines.push("### Google Index Status (`https://play-2048.github.io/`)");
    lines.push("");
    lines.push(`- **Verdict:** ${mdCell(ins.verdict)}`);
    lines.push(`- **Coverage:** ${mdCell(ins.coverageState)}`);
    lines.push(`- **Indexing state:** ${mdCell(ins.indexingState)}`);
    lines.push(`- **Last crawl:** ${mdCell(ins.lastCrawlTime)}`);
    if (/not indexed/i.test(ins.coverageState)) {
      lines.push("");
      lines.push("> **Heads-up:** Google has not indexed the page yet. Minimal game pages with very little visible text can stay in this state; adding a small separate `/about.html` page and a few real links from other sites usually resolves it.");
    }
    lines.push("");
  }

  if (health.length) {
    lines.push("### Live Site Health");
    lines.push("");
    lines.push("| Check | Status | Detail |");
    lines.push("| --- | --- | --- |");
    for (const h of health) {
      lines.push(`| ${mdCell(h.name)} | ${h.ok ? "OK" : "FAIL"} | ${mdCell(h.detail)} |`);
    }
    lines.push("");
  }

  lines.push("### Variant Scores (Impression-Weighted Intent)");
  lines.push("");
  lines.push("| Variant | Score | Backed off? | Title |");
  lines.push("| --- | --- | --- | --- |");
  for (const s of d.scores) {
    const tag = s.variant.id === d.chosenVariant.id ? `**${s.variant.id}**` : s.variant.id;
    lines.push(`| ${tag} | ${s.score} | ${s.backedOff ? "Yes" : "No"} | ${mdCell(s.variant.title)} |`);
  }
  lines.push("");

  if (merged.length) {
    lines.push("### Top Real Search Queries (Last 28 Days)");
    lines.push("");
    lines.push("| Query | Source | Impressions | Clicks | CTR | Avg Pos |");
    lines.push("| --- | --- | --- | --- | --- | --- |");
    for (const r of merged.slice(0, 15)) {
      lines.push(`| ${mdCell(r.query)} | ${r.sources} | ${r.impressions} | ${r.clicks} | ${(r.ctr * 100).toFixed(1)}% | ${r.position ? r.position.toFixed(1) : "-"} |`);
    }
    lines.push("");
  }

  if (d.changed) {
    lines.push("### Metadata Diff");
    lines.push("");
    if (d.metaChanged) {
      lines.push(`- **Title:** \`${mdCell(currentIndex.title)}\` → \`${mdCell(d.chosenVariant.title)}\``);
      lines.push(`- **Description:** \`${mdCell(currentIndex.description)}\` → \`${mdCell(d.chosenVariant.description)}\``);
    }
    if (d.kwChanged) {
      lines.push(`- **JSON-LD keywords:** \`${mdCell(currentIndex.keywords)}\` → \`${mdCell(d.finalKeywords)}\``);
    }
    lines.push("");
  }

  if (apiErrors.length) {
    lines.push("### API Errors");
    lines.push("");
    for (const e of apiErrors) lines.push(`- ${mdCell(e)}`);
    lines.push("");
  }

  const report = lines.join("\n");
  if (reportOut) fs.writeFileSync(reportOut, report, "utf8");
  console.log(report);

  const healthFailed = health.some((h) => !h.ok);
  if (healthFailed) {
    console.error("One or more live SEO health checks failed.");
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(redactSecrets(err && err.stack ? err.stack : err));
  process.exit(1);
});
