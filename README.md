# UmActually

Client-only Chrome extension (Manifest V3) that fact-checks factual claims on English-captioned YouTube videos in sync with playback.

## Architecture
- **100% client-side:** Zero backend servers, zero bundled secrets, $0 hosting cost.
- **Tech stack:** WXT, React 19, TypeScript, Tailwind CSS, Vitest, IndexedDB, `chrome.storage.local`.
- **Evidence retrieval:** Official keyless APIs/feeds (Wikipedia/Wikidata, Google News RSS, GDELT 2.0, Fact-Check RSS).
- **AI providers (manual switching):** OpenRouter (OAuth PKCE), Google AI Studio (BYOK), and Puter.js (Side Panel isolated).

## Development

```bash
npm install      # Install dependencies and generate WXT types
npm test         # Run unit tests with Vitest
npm run compile  # Type-check with TypeScript
npm run dev      # Launch test Chrome instance with HMR
npm run build    # Build production MV3 bundle to .output/chrome-mv3/
```

To test manually on a real YouTube video without publishing, run `npm run build`, open `chrome://extensions`, enable **Developer mode**, click **Load unpacked**, and select `UmActually/.output/chrome-mv3/`.
