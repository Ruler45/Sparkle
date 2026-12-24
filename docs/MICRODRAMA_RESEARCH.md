# Microdrama research (experimental, local branch)

Separate workspace-level Research page: /app/research. It does not modify project production, automation, editor, assets or existing takes.

Enable only on a deliberate development/staging environment:
```powershell
$env:MICRODRAMA_RESEARCH_ENABLED='1'
# optional, explicit provider-enabled discovery
$env:MICRODRAMA_ONLINE_SEARCH='1'
$env:BRAVE_SEARCH_API_KEY='<your search API key>'
```
Restart backend with the desired environment. The frontend uses the authenticated /api/me capability to expose navigation (including the mobile workspace selector). Research is disabled by default. No credentials in vite or browser. Without online search, there is a dated 12-item NetShort chart sample and guest-safe title/genre filtering. Snapshot order is not current rank; genre tags are inferred. The search API uses an official-domain query with user-selected genre, market, platform and keywords. Results are candidates, not verified ranked hits. All platforms except the default NetShort sample require online search or new chart data. Search is never automatic, requires explicit UI action, and has a process-local 10 searches/day global and 5/user cap. Use provider account-level budget/rate caps before enabling multiple backend instances.

Import the `dossier.json` output from Microdrama Scout after running the independent Python agent with authorized script/media inputs. The UI displays full available episode scripts, source type, synopsis, core character profiles and missing episode list. Data is saved in this browser's IndexedDB by signed-in user; no cloud synchronization or production project creation. A duplicate show import is rejected rather than overwritten. Export JSON before removing/replacing a dossier. The imported data remains local; the API only searches public metadata, never fetches video or extracts stream content.

This is an integration of the discovered-show search and dossier reader. Video-to-script generation remains in the standalone authorized-file worker until a durable, metered, user-scoped worker integration is ready. Never expose secret provider keys or trigger media processing without explicit approval. No production migration or deployment is included.

Sources: https://netshort.com/toplist/trending-short-dramas (observed 2026-12-24); https://api-dashboard.search.brave.com/documentation/services/web-search.

Tests: node --test backend/test/microdrama-research.test.js and node --test frontend/src/microdramaResearch.test.mjs. Production Vite build can run with envDir:false and build.write:false. Browser fixture can be enabled with the same feature env flag; do not use fixture config for production.


## Verification (2026-12-24)

- 7/7 new research tests passed; Vite production build passed (no dotenv, no output writes).
- Isolated browser fixture: 12 chart items; Fantasy narrowed to five; fictional two-episode dossier displayed both scripts, two core characters, synopsis and missing episode 3. Reload preserved the dossier; fixture admin could not see the creator's dossier. No console errors. Fixture wallet unchanged at 5,000 credits.
- Full regression: 111/115 passed; three failures reproduced against original main code (Moonseed parser expectation, continuity review permissions, storyboard revision permissions); billing exhaustion test passed in isolation on both original and current code. No changes to those unrelated modules.
- No live provider requests, no paid generators, no production deployment or database changes.
