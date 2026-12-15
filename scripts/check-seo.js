#!/usr/bin/env node
// Static SEO & crawler-readiness checks. Zero external dependencies.
// Usage: node scripts/check-seo.js
"use strict";

const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const config = JSON.parse(fs.readFileSync(path.join(__dirname, "seo-config.json"), "utf8"));
const BASE = config.siteUrl.replace(/\/+$/, "");

let passed = 0;
let failed = 0;

function check(name, ok, detail) {
  if (ok) {
    passed++;
  } else {
    failed++;
    console.error(`FAIL: ${name}${detail ? " — " + detail : ""}`);
  }
}

function exists(rel) {
  return fs.existsSync(path.join(ROOT, rel));
}

function read(rel) {
  return fs.readFileSync(path.join(ROOT, rel), "utf8");
}

function decodeEntities(s) {
  return s
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&mdash;/g, "—")
    .replace(/&ndash;/g, "–");
}

function getMeta(html, attr, key) {
  const re = new RegExp(`<meta\\s+[^>]*${attr}=["']${key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}["'][^>]*>`, "i");
  const m = html.match(re);
  if (!m) return null;
  const cm = m[0].match(/content=["']([^"']*)["']/i);
  return cm ? decodeEntities(cm[1]) : null;
}

function getLink(html, rel) {
  const re = new RegExp(`<link\\s+[^>]*rel=["']${rel.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}["'][^>]*>`, "i");
  const m = html.match(re);
  if (!m) return null;
  const hm = m[0].match(/href=["']([^"']*)["']/i);
  return hm ? hm[1] : null;
}

function pngDimensions(rel) {
  const buf = fs.readFileSync(path.join(ROOT, rel));
  if (buf.length < 24) return null;
  if (buf.readUInt32BE(0) !== 0x89504e47 || buf.toString("ascii", 12, 16) !== "IHDR") return null;
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

// 1. Required files
for (const file of [
  ".nojekyll",
  "index.html",
  "404.html",
  "robots.txt",
  "sitemap.xml",
  "manifest.webmanifest",
  config.indexNowKeyFile,
]) {
  check(`file exists: ${file}`, exists(file));
}

// 2. index.html checks
if (exists("index.html")) {
  const html = read("index.html");
  const canonicalExpected = BASE + "/";

  const titleMatch = html.match(/<title>([^<]+)<\/title>/i);
  const title = titleMatch ? decodeEntities(titleMatch[1].trim()) : "";
  check("<title> present", title.length > 0);
  check("<title> length (35-60 chars)", title.length >= 35 && title.length <= 60, `got ${title.length}: "${title}"`);

  const desc = getMeta(html, "name", "description") || "";
  check("meta description present", desc.length > 0);
  check("meta description length (110-160 chars)", desc.length >= 110 && desc.length <= 160, `got ${desc.length}`);

  const viewport = getMeta(html, "name", "viewport") || "";
  check("viewport present", viewport.includes("width=device-width"), viewport);
  check("viewport allows zooming", !/user-scalable\s*=\s*(no|0)/i.test(viewport) && !/maximum-scale\s*=\s*1(\.0+)?\b/i.test(viewport), viewport);

  const robotsMeta = getMeta(html, "name", "robots") || "";
  check("index.html robots allows indexing", /index/i.test(robotsMeta) && !/noindex/i.test(robotsMeta), robotsMeta);

  const canonical = getLink(html, "canonical");
  check("canonical URL matches config", canonical === canonicalExpected, `got "${canonical}"`);

  // Open Graph & Twitter
  const ogRequired = ["og:type", "og:site_name", "og:title", "og:description", "og:url", "og:image", "og:image:width", "og:image:height", "og:image:alt"];
  for (const prop of ogRequired) {
    check(`${prop} present`, Boolean(getMeta(html, "property", prop)));
  }
  check("og:url matches canonical", getMeta(html, "property", "og:url") === canonicalExpected);
  check("og:title matches <title>", getMeta(html, "property", "og:title") === title);
  check("og:description matches meta description", getMeta(html, "property", "og:description") === desc);

  const ogImage = getMeta(html, "property", "og:image") || "";
  check("og:image uses absolute https URL on site", ogImage.startsWith(BASE + "/"), ogImage);
  if (ogImage.startsWith(BASE + "/")) {
    const rel = ogImage.slice(BASE.length + 1);
    check(`og:image file exists (${rel})`, exists(rel));
    if (exists(rel) && rel.endsWith(".png")) {
      const dim = pngDimensions(rel);
      const w = Number(getMeta(html, "property", "og:image:width"));
      const h = Number(getMeta(html, "property", "og:image:height"));
      check("og:image PNG dimensions match metadata (1200x630)", dim && dim.width === 1200 && dim.height === 630 && dim.width === w && dim.height === h, JSON.stringify({ dim, w, h }));
    }
  }

  for (const name of ["twitter:card", "twitter:title", "twitter:description", "twitter:image", "twitter:image:alt"]) {
    check(`${name} present`, Boolean(getMeta(html, "name", name)));
  }
  check("twitter:title matches <title>", getMeta(html, "name", "twitter:title") === title);
  check("twitter:description matches meta description", getMeta(html, "name", "twitter:description") === desc);

  // Head asset links exist
  const headMatch = html.match(/<head[^>]*>([\s\S]*?)<\/head>/i);
  if (headMatch) {
    const hrefs = [...headMatch[1].matchAll(/<link\s+[^>]*href=["']([^"']+)["'][^>]*>/gi)].map((m) => m[1]);
    for (const href of hrefs) {
      if (/^https?:\/\//i.test(href)) continue;
      const rel = href.replace(/^\//, "");
      check(`head link asset exists: ${rel}`, exists(rel));
    }
  }

  // Script tags exist & defer
  const scripts = [...html.matchAll(/<script\s+[^>]*src=["']([^"']+)["'][^>]*>/gi)];
  for (const m of scripts) {
    const src = m[1];
    if (!/^https?:\/\//i.test(src)) {
      check(`script exists: ${src}`, exists(src.replace(/^\//, "")));
      check(`script uses defer: ${src}`, /\bdefer\b/i.test(m[0]));
    }
  }

  // Basic semantics
  const h1Count = (html.match(/<h1[\s>]/gi) || []).length;
  check("exactly one <h1>", h1Count === 1, `got ${h1Count}`);
  check("<main> landmark present", /<main[\s>]/i.test(html));
  check("<noscript> fallback present", /<noscript[\s>]/i.test(html));

  // JSON-LD
  const ldMatch = html.match(/<script\s+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/i);
  check("JSON-LD block present", Boolean(ldMatch));
  if (ldMatch) {
    let ld = null;
    try {
      ld = JSON.parse(ldMatch[1]);
    } catch (err) {
      check("JSON-LD is valid JSON", false, err.message);
    }
    if (ld) {
      check("JSON-LD is valid JSON", true);
      check("JSON-LD @context is schema.org", ld["@context"] === "https://schema.org");
      const graph = Array.isArray(ld["@graph"]) ? ld["@graph"] : [ld];
      const hasType = (node, t) => (Array.isArray(node["@type"]) ? node["@type"].includes(t) : node["@type"] === t);
      const website = graph.find((n) => hasType(n, "WebSite"));
      const game = graph.find((n) => hasType(n, "VideoGame"));
      check("JSON-LD defines WebSite", Boolean(website && website.url === canonicalExpected));
      check("JSON-LD defines VideoGame", Boolean(game && game.url === canonicalExpected && game.name && game.image && game.offers));
      if (game && game.image) {
        check("JSON-LD VideoGame.image matches og:image", game.image === ogImage);
      }
      if (game && game.offers) {
        check("JSON-LD offer is free (price '0')", String(game.offers.price) === "0" && game.isAccessibleForFree === true);
      }
      if (game && game.keywords !== undefined) {
        const ap = config.autopilot || {};
        const kwList = typeof game.keywords === "string"
          ? game.keywords.split(",").map((k) => k.trim()).filter(Boolean)
          : [];
        const maxKw = ap.maxKeywords || 10;
        check("JSON-LD VideoGame.keywords is non-empty string", kwList.length > 0);
        check(`JSON-LD VideoGame.keywords count (<= ${maxKw})`, kwList.length <= maxKw, `got ${kwList.length}`);
        const normSet = new Set(kwList.map((k) => k.toLowerCase()));
        check("JSON-LD VideoGame.keywords has no duplicates", normSet.size === kwList.length);
        check("JSON-LD VideoGame.keywords uses clean ASCII", kwList.every((k) => /^[a-zA-Z0-9][a-zA-Z0-9 -]{0,38}[a-zA-Z0-9]$/.test(k)));
        for (const core of ap.coreKeywords || []) {
          check(`JSON-LD VideoGame.keywords retains core keyword "${core}"`, normSet.has(core.toLowerCase()));
        }
      }
    }
  }
}

// 3. 404.html checks
if (exists("404.html")) {
  const html404 = read("404.html");
  const robots404 = getMeta(html404, "name", "robots") || "";
  check("404.html has noindex", /noindex/i.test(robots404), robots404);
}

// 4. Icon dimensions
const expectedIcons = [
  ["assets/favicon-48x48.png", 48, 48],
  ["assets/apple-touch-icon.png", 180, 180],
  ["assets/icon-192.png", 192, 192],
  ["assets/icon-512.png", 512, 512],
];
for (const [rel, w, h] of expectedIcons) {
  if (!exists(rel)) {
    check(`icon exists: ${rel}`, false);
  } else {
    const dim = pngDimensions(rel);
    check(`icon dimensions ${rel} (${w}x${h})`, dim && dim.width === w && dim.height === h, JSON.stringify(dim));
  }
}

// 5. manifest.webmanifest
if (exists("manifest.webmanifest")) {
  try {
    const manifest = JSON.parse(read("manifest.webmanifest"));
    check("manifest is valid JSON", true);
    check("manifest has name and start_url", Boolean(manifest.name && manifest.start_url === "/"));
    for (const icon of manifest.icons || []) {
      check(`manifest icon exists: ${icon.src}`, exists(icon.src.replace(/^\//, "")));
    }
  } catch (err) {
    check("manifest is valid JSON", false, err.message);
  }
}

// 6. robots.txt
if (exists("robots.txt")) {
  const robots = read("robots.txt");
  const lines = robots.split(/\r?\n/).map((l) => l.trim());
  check("robots.txt declares Sitemap", lines.includes(`Sitemap: ${BASE}/sitemap.xml`));
  check("robots.txt does not block /", !lines.some((l) => /^Disallow:\s*\/\s*$/i.test(l)));
  for (const blocked of ["/style.css", "/game.js", "/logic.js", "/ai.js", "/assets/", "/" + config.indexNowKeyFile]) {
    check(`robots.txt does not disallow ${blocked}`, !lines.some((l) => l.toLowerCase() === `disallow: ${blocked.toLowerCase()}`));
  }
}

// 7. sitemap.xml
if (exists("sitemap.xml")) {
  const xml = read("sitemap.xml");
  check("sitemap.xml declares urlset schema", xml.includes("http://www.sitemaps.org/schemas/sitemap/0.9"));
  const urls = [...xml.matchAll(/<url>([\s\S]*?)<\/url>/g)];
  check("sitemap.xml has at least 1 <url>", urls.length >= 1);
  for (const u of urls) {
    const loc = (u[1].match(/<loc>([^<]+)<\/loc>/) || [])[1] || "";
    const lastmod = (u[1].match(/<lastmod>([^<]+)<\/lastmod>/) || [])[1] || "";
    check(`sitemap <loc> is https on site (${loc})`, loc.startsWith(BASE + "/"));
    check(`sitemap <lastmod> is YYYY-MM-DD (${loc})`, /^\d{4}-\d{2}-\d{2}$/.test(lastmod), lastmod);
  }
  for (const page of config.pages) {
    const expectedLoc = BASE + (page.path.startsWith("/") ? page.path : "/" + page.path);
    check(`sitemap includes ${expectedLoc}`, xml.includes(`<loc>${expectedLoc}</loc>`));
  }
}

// 8. IndexNow key file
if (exists(config.indexNowKeyFile)) {
  const key = read(config.indexNowKeyFile).trim();
  const expectedName = `${key}.txt`;
  check("IndexNow key length (8-128) & valid chars", /^[a-zA-Z0-9-]{8,128}$/.test(key), `length=${key.length}`);
  check("IndexNow filename matches <key>.txt", config.indexNowKeyFile === expectedName, `${config.indexNowKeyFile} vs ${expectedName}`);
  check("IndexNow key file has no trailing whitespace", read(config.indexNowKeyFile) === key);
}

// 9. Autopilot variant integrity
if (config.autopilot && Array.isArray(config.autopilot.variants)) {
  const ids = new Set();
  for (const v of config.autopilot.variants) {
    check(`variant ${v.id} unique`, Boolean(v.id) && !ids.has(v.id));
    ids.add(v.id);
    check(`variant ${v.id} title 50-60 chars`, v.title.length >= 50 && v.title.length <= 60, `got ${v.title.length}`);
    check(`variant ${v.id} desc 120-160 chars`, v.description.length >= 120 && v.description.length <= 160, `got ${v.description.length}`);
    check(`variant ${v.id} mentions 2048 and AI`, v.title.includes("2048") && /\bAI\b/.test(v.title));
    check(`variant ${v.id} mentions ad-free/no ads`, /ad-free|no ads/i.test(v.title + " " + v.description));
  }
}

console.log(`SEO checks: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
