#!/usr/bin/env node
// Notify search engines after GitHub Pages deploys updated content.
//
// Supported channels (both 100% free, official):
//   1. IndexNow (Bing, Yandex, Naver, Seznam, Yep, Amazonbot, Internet Archive;
//      Bing also feeds DuckDuckGo, Yahoo, Ecosia, and Copilot).
//   2. Google Search Console API sitemap submission (optional — requires
//      GSC_SERVICE_ACCOUNT_JSON env var with a service account added as an
//      owner on the verified Search Console property).
//   3. Brave Search — has no API/IndexNow; prints the manual submit-url link.
//
// Usage:
//   node scripts/notify-search-engines.js [--dry-run] [--skip-live-check]
"use strict";

const fs = require("fs");
const path = require("path");
const { parseServiceAccount, getAccessToken } = require("./google-auth.js");

const ROOT = path.resolve(__dirname, "..");
const config = JSON.parse(fs.readFileSync(path.join(__dirname, "seo-config.json"), "utf8"));
const BASE = config.siteUrl.replace(/\/+$/, "");
const SITEMAP_URL = `${BASE}/sitemap.xml`;
const KEY_FILE = config.indexNowKeyFile;
const INDEXNOW_KEY = fs.readFileSync(path.join(ROOT, KEY_FILE), "utf8").trim();
const KEY_LOCATION = `${BASE}/${KEY_FILE}`;
const URL_LIST = config.pages.map((p) => BASE + (p.path.startsWith("/") ? p.path : "/" + p.path));

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const skipLiveCheck = args.includes("--skip-live-check");

const summaryRows = [];

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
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

async function verifyLive() {
  const checks = [
    { url: `${BASE}/`, expect: (text) => text.includes('rel="canonical"') && text.includes(BASE + "/") },
    { url: `${BASE}/robots.txt`, expect: (text) => text.includes(`Sitemap: ${SITEMAP_URL}`) },
    { url: SITEMAP_URL, expect: (text) => text.includes(`<loc>${BASE}/</loc>`) },
    { url: KEY_LOCATION, expect: (text) => text.trim() === INDEXNOW_KEY },
    { url: `${BASE}/assets/og-image.png`, binary: true },
  ];

  const maxAttempts = 12;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const failures = [];
    for (const c of checks) {
      try {
        const res = await fetchWithTimeout(c.url, { headers: { "Cache-Control": "no-cache" } });
        if (res.status !== 200) {
          failures.push(`${c.url} -> HTTP ${res.status}`);
        } else if (!c.binary) {
          const body = await res.text();
          if (!c.expect(body)) failures.push(`${c.url} -> unexpected content`);
        }
      } catch (err) {
        failures.push(`${c.url} -> ${err.message}`);
      }
    }
    if (!failures.length) {
      console.log(`Live site verification passed (attempt ${attempt}/${maxAttempts}).`);
      return true;
    }
    console.log(`Live check attempt ${attempt}/${maxAttempts} waiting: ${failures.join("; ")}`);
    if (attempt < maxAttempts) await sleep(10000);
  }
  return false;
}

async function submitIndexNow() {
  const payload = {
    host: config.host,
    key: INDEXNOW_KEY,
    keyLocation: KEY_LOCATION,
    urlList: URL_LIST,
  };

  if (dryRun) {
    console.log("[dry-run] IndexNow POST", config.indexNowEndpoint);
    console.log(JSON.stringify(payload, null, 2));
    summaryRows.push("| IndexNow (Bing, Yandex, Naver, Seznam, Yep; feeds DuckDuckGo) | Dry run | Payload prepared, not sent |");
    return true;
  }

  const res = await fetchWithTimeout(config.indexNowEndpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json; charset=utf-8" },
    body: JSON.stringify(payload),
  });
  const text = (await res.text()).trim();
  if (res.status === 200 || res.status === 202) {
    console.log(`IndexNow accepted (HTTP ${res.status}) for ${URL_LIST.join(", ")}`);
    summaryRows.push(`| IndexNow (Bing, Yandex, Naver, Seznam, Yep; feeds DuckDuckGo) | Submitted (HTTP ${res.status}) | ${URL_LIST.length} URL(s) notified |`);
    return true;
  }
  const safeText = text.replace(/[\r\n|]+/g, " ").slice(0, 200);
  console.error(`IndexNow failed (HTTP ${res.status}): ${safeText}`);
  summaryRows.push(`| IndexNow (Bing, Yandex, Naver, Seznam, Yep; feeds DuckDuckGo) | Failed (HTTP ${res.status}) | ${safeText || "See workflow log"} |`);
  return false;
}

async function submitGoogleSitemap() {
  const raw = process.env.GSC_SERVICE_ACCOUNT_JSON;
  const siteUrl = process.env.GSC_SITE_URL || `${BASE}/`;
  const endpoint = `https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(siteUrl)}/sitemaps/${encodeURIComponent(SITEMAP_URL)}`;

  let sa;
  try {
    sa = parseServiceAccount(raw);
  } catch (err) {
    console.error(`Google Search Console: invalid GSC_SERVICE_ACCOUNT_JSON (${err.message})`);
    summaryRows.push("| Google Search Console (sitemap API) | Failed | Invalid service account JSON |");
    return false;
  }

  if (!sa) {
    console.log("Google Search Console: skipped (GSC_SERVICE_ACCOUNT_JSON secret not configured).");
    summaryRows.push("| Google Search Console (sitemap API) | Skipped | Optional free secret: `GSC_SERVICE_ACCOUNT_JSON` (see `SEO.md`) |");
    return true;
  }

  if (dryRun) {
    console.log(`[dry-run] Google Search Console PUT ${endpoint}`);
    summaryRows.push("| Google Search Console (sitemap API) | Dry run | Request prepared, not sent |");
    return true;
  }

  try {
    const token = await getAccessToken(sa, "https://www.googleapis.com/auth/webmasters");
    const res = await fetchWithTimeout(endpoint, {
      method: "PUT",
      headers: { Authorization: `Bearer ${token}` },
    });
    if (res.status >= 200 && res.status < 300) {
      console.log(`Google Search Console sitemap submitted (HTTP ${res.status}).`);
      summaryRows.push(`| Google Search Console (sitemap API) | Submitted (HTTP ${res.status}) | Sitemap registered for \`${siteUrl}\` |`);
      return true;
    }
    const text = (await res.text()).trim();
    console.error(`Google Search Console submit failed (HTTP ${res.status}): ${text}`);
    summaryRows.push(`| Google Search Console (sitemap API) | Failed (HTTP ${res.status}) | Verify service account has access on \`${siteUrl}\` |`);
    return false;
  } catch (err) {
    console.error(`Google Search Console error: ${err.message}`);
    summaryRows.push("| Google Search Console (sitemap API) | Failed | See workflow log |");
    return false;
  }
}

function writeSummary() {
  summaryRows.push("| Brave Search | Manual only | No API/IndexNow — [submit URL](https://search.brave.com/submit-url) once or after major edits |");
  const md = [
    "### Search Engine Notification Summary",
    "",
    "| Channel | Status | Notes |",
    "| --- | --- | --- |",
    ...summaryRows,
    "",
    `Live sitemap: ${SITEMAP_URL}`,
    "",
  ].join("\n");

  const summaryFile = process.env.GITHUB_STEP_SUMMARY;
  if (summaryFile) {
    fs.appendFileSync(summaryFile, md, "utf8");
  }
}

async function main() {
  if (!skipLiveCheck && !dryRun) {
    const liveOk = await verifyLive();
    if (!liveOk) {
      console.error("Live site did not expose expected SEO files/IndexNow key in time; aborting submit.");
      summaryRows.push("| Live verification | Failed | Site or IndexNow key file not ready after retries |");
      writeSummary();
      process.exit(1);
    }
  } else {
    console.log("Skipping live HTTP verification.");
  }

  const idxOk = await submitIndexNow();
  const gscOk = await submitGoogleSitemap();
  writeSummary();
  process.exit(idxOk && gscOk ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
