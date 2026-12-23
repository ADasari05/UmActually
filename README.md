# UmActually

Client-only Chrome extension (Manifest V3) that fact-checks factual claims on English-captioned YouTube videos in sync with playback.

## Architecture
- **100% client-side:** Zero backend servers, zero bundled secrets, $0 hosting cost.
- **Tech stack:** WXT, React 19, TypeScript, Tailwind CSS, Vitest, IndexedDB, `chrome.storage.local`.
- **Evidence retrieval:** Official keyless APIs/feeds (Wikipedia/Wikidata, Google News RSS, GDELT 2.0, Fact-Check RSS).
- **AI providers (manual switching):** OpenRouter (OAuth PKCE), Google AI Studio (BYOK), and Puter.js (Side Panel isolated).

## Development
Setup and build instructions will be added during Phase 1 scaffolding.
