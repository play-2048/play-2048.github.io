# SEO & Automated Indexing

The game's visible UI (`<body>` and `style.css`) stays untouched. All SEO lives in `index.html` `<head>` (title, meta description, canonical, Open Graph, Twitter Card, `WebSite`/`VideoGame` JSON-LD, favicons, `manifest.webmanifest`), `robots.txt`, `sitemap.xml`, `404.html`, and three free GitHub Actions workflows.

## Workflows (100% free, no paid APIs)

1. **`SEO & Tests` (`.github/workflows/seo-ci.yml`)** — runs `node test.js`, `node scripts/check-seo.js`, and a `sitemap.xml` freshness warning on every push to `main` and pull request.
2. **`Deploy & Notify` (`.github/workflows/deploy.yml`)** — runs on every push to `main` that modifies public site files (or via manual `workflow_dispatch`). Validates SEO, deploys to GitHub Pages (at the exact same `https://play-2048.github.io/` URL), verifies live HTTP 200 on core files, submits to **IndexNow**, and (if `GSC_SERVICE_ACCOUNT_JSON` is set) resubmits `sitemap.xml` to Google Search Console.
3. **`SEO Autopilot` (`.github/workflows/seo-autopilot.yml`)** — runs automatically on the 1st of every month at 09:00 UTC (no PRs, no manual step). It:
   - Checks live site health (HTTP 200 on `/`, `robots.txt`, `sitemap.xml`, `manifest.webmanifest`, `assets/og-image.png`, and the IndexNow key file; HTTP 404 on a missing path). Fails the job if anything breaks.
   - Reads your real 28-day search queries, impressions, clicks, and CTR from the **free** Google Search Console Search Analytics API, checks Google index status via the **free** URL Inspection API, and reads **free** Bing Webmaster query stats.
   - After at least 50 impressions and a 28-day cooldown, compares real non-brand query intent against the 5 pre-written, 52–56 char title/description variants in `scripts/seo-config.json` (plus up to 4 allowlisted extra JSON-LD keywords). If a variant wins by `>= 25%`, it updates `index.html` (keeping `<title>`, `og:title`, and `twitter:title` synced), updates `sitemap.xml` and `.github/seo-state.json`, runs all checks, and pushes directly to `main`.
   - If a previous switch gets `>= 100` impressions and CTR drops by `> 20%`, it automatically reverts and puts the worse variant on a 90-day backoff.

## How each search engine is covered

| Engine | How it gets updated |
| --- | --- |
| **Bing, Yandex, Naver, Seznam, Yep, Amazonbot, Internet Archive** | Automatic via **IndexNow** (`api.indexnow.org`), verified by `30da0eda01c8b130fb8b4813e2fd6c04.txt`. |
| **DuckDuckGo, Yahoo, Ecosia, Copilot** | No separate submission API; web results draw heavily on Bing (fed by IndexNow) plus crawlers reading `robots.txt` and `sitemap.xml`. |
| **Google** | No IndexNow support (old `/ping?sitemap=` was retired in 2023). Automatically receives `sitemap.xml` via the free Search Console API when `GSC_SERVICE_ACCOUNT_JSON` is set. |
| **Brave Search** | Independent index with no API or IndexNow; its crawler follows `Googlebot` rules in `robots.txt`. Submit once at https://search.brave.com/submit-url. |

## One-time setup (all free, no credit card)

1. **Google Search Console** (verify once + free API key):
   - Go to https://search.google.com/search-console, add URL-prefix `https://play-2048.github.io/`, and verify via HTML file upload or `<meta name="google-site-verification" ...>` in `index.html`.
   - Submit `https://play-2048.github.io/sitemap.xml` under **Sitemaps**, and click **Request Indexing** on `https://play-2048.github.io/` under **URL Inspection**.
   - To automate both sitemap submission and monthly query/index-status checks: in https://console.cloud.google.com create a free project, enable **Google Search Console API**, create a **Service Account** and download its JSON key, add that service account's email as an **Owner** (under Search Console **Settings → Users and permissions**), and paste the JSON into a GitHub repo secret named `GSC_SERVICE_ACCOUNT_JSON`.
2. **Bing Webmaster Tools** (optional, free):
   - Go to https://www.bing.com/webmasters and import `https://play-2048.github.io/` directly from Google Search Console.
   - Under **Settings → API Access**, generate an API key and save it as repo secret `BING_WEBMASTER_API_KEY`.
3. **Switch GitHub Pages to GitHub Actions** (1 click, no personal access token needed):
   - Go to **Settings → Pages → Build and deployment → Source** and choose **GitHub Actions**. Your URL stays `https://play-2048.github.io/`.
   - Then open the **Actions** tab → **Deploy & Notify** → **Run workflow** once. Going forward, both your pushes and monthly `SEO Autopilot` updates deploy and notify search engines automatically using the built-in `GITHUB_TOKEN`.
4. **Brave Search** (one-time, 10 seconds):
   - Submit `https://play-2048.github.io/` at https://search.brave.com/submit-url.
5. **GitHub repo metadata**:
   ```bash
   gh repo edit play-2048/play-2048.github.io \
     --description "Ad-free 2048 browser game with Rotate, Flip, Pivot, and a built-in Expectimax AI player" \
     --homepage "https://play-2048.github.io/" \
     --add-topic 2048,2048-game,puzzle-game,browser-game,expectimax,ai,ad-free,javascript,html5-game,github-pages
   ```
   Optionally upload `assets/og-image.png` under **Settings → General → Social preview**.

## Local commands

```bash
node test.js
node scripts/check-seo.js
node scripts/update-sitemap.js --check
node scripts/notify-search-engines.js --dry-run
node scripts/seo-optimize.js --dry-run
```

Check indexing on any search engine with `site:play-2048.github.io`.
