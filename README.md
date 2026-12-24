# UmActually

Client-only Chrome extension (Manifest V3) that fact-checks factual claims on English-captioned YouTube videos in sync with playback.

## Features (v1.0 MVP)
- **Zero backend, zero bundled secrets:** Runs 100% locally inside Chrome with `$0` developer hosting cost.
- **YouTube caption extraction & playback sync:** MAIN-world player bridge + same-origin English caption track selection (prefers manual `en` over auto-generated), SPA navigation (`yt-navigate-finish` / `popstate`), ad-safe playhead tracking, and automatic YouTube light/dark theme sync.
- **Uncaptioned fallback:** Displays `"live transcriptless fact checking coming soon!"` when a video has no English captions.
- **3 manually selectable free AI providers (no silent failover):**
  - **OpenRouter (Primary):** 2-click OAuth PKCE (`openrouter/free` default + presets + daily quota check via `/api/v1/key`).
  - **Google AI Studio (BYOK):** Header-authenticated Gemini REST client (`gemini-3.5-flash-lite` default) with key validation.
  - **Puter.js (Optional):** Isolated inside the Chrome Side Panel (`gemini-3.5-flash-lite` default, `gpt-5.4-nano` preset, live catalog via `puter.ai.listModels()`).
- **Option A keyless evidence waterfall:** Parallel queries across Wikipedia/Wikidata REST APIs, Google News RSS (general + fact-check-domain-scoped), GDELT 2.0 Doc API (English + duplicate + low-signal domain filtering), and cached direct fact-check RSS feeds (PolitiFact, Snopes, FactCheck.org, Full Fact).
- **Two-stage batched pipeline & caching:** 15-minute lookahead chunks prioritized around the playhead, Stage A claim extraction (max 12 claims/block), Stage B evidence-grounded verification (hallucinated URLs stripped), IndexedDB persistence keyed by `videoId`, and clean `429`/`402` rate-limit pause + recovery.
- **Hybrid player + Side Panel UI:**
  - Shadow DOM color-coded markers on `.ytp-progress-bar` (Green / Red / Amber / Gray) with hover tooltips and click-to-seek.
  - Non-intrusive dismissible in-player toast (auto-hides after 6s, suppressed during ads).
  - Chrome Side Panel with sticky header, verdict filter pills (`All`, `False`, `Misleading`, `True`, `Unverified`), synced auto-scrolling claim feed, clickable timestamps, citations, 1-click Google search fallback for `unverified` claims, onboarding gate, and settings.

## Tech Stack
- WXT (Manifest V3), React 19, TypeScript (strict), Tailwind CSS v4
- `idb-keyval` (IndexedDB), `chrome.storage.local`
- `fast-xml-parser` (Service Worker-safe RSS XML parsing), `@heyputer/puter.js` (lazy-loaded in Side Panel only)
- Vitest + `fake-indexeddb` + `wxt/testing/fake-browser`

## Development & Testing

```bash
npm install      # Install dependencies and generate WXT types
npm test         # Run automated unit & UI journey tests (20 files, 79 tests)
npm run compile  # Type-check with TypeScript
npm run dev      # Launch test Chrome instance with HMR
npm run build    # Build production MV3 bundle to .output/chrome-mv3/
```

### Manual End-to-End Test on a Real YouTube Video
1. Run `npm run build` inside `UmActually/`.
2. Open `chrome://extensions` in Google Chrome and enable **Developer mode**.
3. Click **Load unpacked** and select `UmActually/.output/chrome-mv3/`.
4. Open any English-captioned YouTube video and click the **UmActually** toolbar icon to open the Side Panel.
5. Connect **OpenRouter** (OAuth PKCE), **Google AI Studio** (free API key from `https://aistudio.google.com/app/apikey`), or **Puter.js**.
6. Watch verdicts populate as timeline markers on the progress bar, hover/click markers, verify the toast appears as the playhead reaches a claim, filter claims, jump timestamps from the Side Panel, switch YouTube light/dark themes, and test a video without English captions (`"live transcriptless fact checking coming soon!"`).

## Privacy & Security
- Provider API keys are stored strictly in `chrome.storage.local` (never `chrome.storage.sync` or `localStorage`).
- Only transcript segments for the active YouTube video are sent to the user's chosen AI provider.
- Free AI tiers (such as Google AI Studio free tier and some OpenRouter `:free` hosts) may log prompts to improve models.
