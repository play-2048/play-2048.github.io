#!/usr/bin/env node
// Regenerate or verify sitemap.xml using the latest git commit date of each
// page's watched files (so <lastmod> only changes on real content edits).
// Usage:
//   node scripts/update-sitemap.js [--check] [--date YYYY-MM-DD]
"use strict";

const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

const ROOT = path.resolve(__dirname, "..");
const config = JSON.parse(fs.readFileSync(path.join(__dirname, "seo-config.json"), "utf8"));
const SITEMAP_PATH = path.join(ROOT, "sitemap.xml");

const args = process.argv.slice(2);
const checkOnly = args.includes("--check");
const dateFlagIdx = args.indexOf("--date");
let forcedDate = null;
if (dateFlagIdx !== -1) {
  forcedDate = args[dateFlagIdx + 1];
  if (!forcedDate || !/^\d{4}-\d{2}-\d{2}$/.test(forcedDate)) {
    console.error("Error: --date requires YYYY-MM-DD");
    process.exit(2);
  }
}

function todayUtc() {
  return new Date().toISOString().slice(0, 10);
}

function lastModifiedDate(watchFiles) {
  if (forcedDate) return forcedDate;
  const existing = watchFiles.filter((f) => fs.existsSync(path.join(ROOT, f)));
  if (!existing.length) return todayUtc();

  try {
    const out = execFileSync("git", ["log", "-1", "--format=%cs", "--", ...existing], {
      cwd: ROOT,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(out)) return out;
  } catch {
    // Not a git checkout or shallow history without file commits
  }
  return todayUtc();
}

function buildSitemap() {
  const base = config.siteUrl.replace(/\/+$/, "");
  const entries = config.pages.map((page) => {
    const loc = base + (page.path.startsWith("/") ? page.path : "/" + page.path);
    const lastmod = lastModifiedDate(page.watchFiles || [page.file]);
    return `  <url>\n    <loc>${loc}</loc>\n    <lastmod>${lastmod}</lastmod>\n  </url>`;
  });
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${entries.join("\n")}\n</urlset>\n`;
}

const next = buildSitemap();
const current = fs.existsSync(SITEMAP_PATH) ? fs.readFileSync(SITEMAP_PATH, "utf8") : "";

if (checkOnly) {
  if (current === next) {
    console.log("sitemap.xml is up to date.");
    process.exit(0);
  }
  console.error("sitemap.xml is out of date. Run: node scripts/update-sitemap.js");
  console.error("--- current ---\n" + current + "--- expected ---\n" + next);
  process.exit(1);
}

fs.writeFileSync(SITEMAP_PATH, next, "utf8");
console.log("Updated sitemap.xml");
