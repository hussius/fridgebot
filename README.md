# 🧊 FridgeBot

Snap a photo of your fridge with your phone — get recipe suggestions based on what's actually in it.

## How it works

1. **📷 Photos** — take one or several pictures (main compartment, door shelves, freezer, pantry). Each photo is analyzed in parallel and results are merged; removing a photo removes only the ingredients it alone contributed.
2. **✅ Confirm** — Claude vision extracts a deduped ingredient list; remove mistakes, add anything it missed.
3. **🧂 Pantry** — tick off staples you have at home (salt, flour, sugar, spices, oil…). Saved in your browser for next time.
4. **🍳 Recipes** — get 4 recipes ranked by fewest missing ingredients, with steps. The editable ingredients and last recipes are saved on this device.
5. **🛒 Shopping list** — one tap adds missing ingredients to a persistent checklist. Add, remove and check items even offline after the app has loaded online once.

## Setup

```sh
npm install
export ANTHROPIC_API_KEY=sk-ant-...   # or run `ant auth login` once
npm start
```

Open http://localhost:3000. To use it from your phone on the same Wi-Fi, open `http://<your-computer-ip>:3000`.

## Architecture

- `server.js` — Express server. Keeps the API key server-side. Two endpoints:
  - `POST /api/analyze` — `{ image: <data URL> }` → Claude vision with a JSON-schema-constrained output → `{ ingredients: [{name, category, confidence}], notes }`
  - `POST /api/recipes` — `{ ingredients: [...], pantry: [...] }` → `{ recipes: [...] }` with `used_ingredients` / `pantry_used` / `missing_ingredients` per recipe
- `public/` — static mobile-first frontend, no build step. Photos are resized client-side (max 1568px, JPEG) before upload to keep requests small.
- Model: `claude-opus-4-8` remains the default for both vision and recipes, with the original adaptive thinking and structured output configuration. The optional lower-cost candidate is `claude-haiku-5-5` (see below).

## Deploy (Railway)

1. Push this repo to GitHub, then in [Railway](https://railway.app): **New Project → Deploy from GitHub repo**. Railway auto-detects Node and runs `npm start` (the server reads Railway's `PORT` automatically).
2. Under the service's **Variables**, set:
   - `ANTHROPIC_API_KEY` — an API key from the [Anthropic Console](https://platform.claude.com) (the local `ant auth` profile doesn't exist on the server)
   - `APP_PASSCODE` — any shared passcode; users are prompted once and it's remembered on their device. Leave unset to run open.
3. **Settings → Networking → Generate Domain** to get a public `https://…up.railway.app` URL.
4. Recommended: set a monthly spend limit on the Anthropic workspace the key belongs to, so usage can't run away.

Alternatively with the CLI: `railway login && railway init && railway up`, then set the variables with `railway variables set`.

Built-in protections when deployed:
- **Passcode gate** — all `/api/*` calls require the `x-passcode` header when `APP_PASSCODE` is set; the frontend prompts for it on first use.
- **Rate limiting** — 30 API requests per IP per 15 minutes.
- **PWA** — visitors can "Add to Home Screen" on iOS/Android for an app-like experience. HTTPS on Railway enables the offline app shell. Open once while online; saved ingredients, last recipes and shopping list are device-local and available offline. Photo analysis and generating new recipes require a connection. Local data is not synced between devices and browser/OS storage clearing can remove it. Raw photos and their thumbnails stay only in the open page's memory, not browser storage or the service-worker cache. Start Over clears ingredients, saved recipes and photos, but retains pantry/shopping.
- **Paid request safety** — duplicate taps do not start a second recipe call; unchanged inputs show saved recipes. “Suggest different recipes” is an explicit new request. Retry IDs are persisted for ten minutes and reused after a connection loss or relaunch; the server coalesces identical pending and successful retry IDs in a bounded in-memory cache. Restarting/scaling the server or expiry can invalidate this guarantee. Removing a pending photo or resetting aborts the browser request and ignores its result, but cannot guarantee an already-running upstream request was unbilled. No API responses are cached by the service worker and no offline jobs queue automatically.

## Optional model evaluation (no default change)

`FRIDGEBOT_VISION_MODEL` and `FRIDGEBOT_RECIPE_MODEL` independently accept `claude-opus-4-8` (default) or `claude-haiku-5-5` (opt-in). Haiku uses low effort, thinking disabled, structured output, and a 4,096-token vision / 8,192-token recipe response cap; Opus retains the existing settings. Example local experiment, only after approving the inference cost:

```sh
FRIDGEBOT_VISION_MODEL=claude-haiku-5-5 FRIDGEBOT_RECIPE_MODEL=claude-opus-4-8 npm start
```

As of Dec 2026, [Opus 4.8](https://platform.claude.com/docs/en/models/opus-4-8/overview) costs $5 input/$25 output per million tokens; [Haiku 5.5](https://platform.claude.com/docs/en/models/haiku-5-5/overview) costs $0.10/$0.50 for prompts below 100k tokens. That's 50× cheaper per token (actual total depends on tokenizer, visual tokens, output and thinking). No quality comparison has been paid for or performed yet. Keep Opus until the following benchmark passes:

1. Choose 3–5 consented, resized test photos covering a clear shelf, crowded/occluded items, unusual packaging, and a deliberately difficult photo. Write a ground-truth ingredient list before seeing the outputs. Run each model once on identical images (separate local configurations, not the live service). Compare correct items, misses, hallucinated items, confidence, and generic naming. Do not retain raw photos in the app or logs.
2. Use 3 fixed, manually confirmed ingredient/pantry lists, identical across models. Compare recipe variety, realistic quantities/time, feasibility, actual missing-item count, classification accuracy and food-safety quality. Review all outputs manually; favor Haiku only if the resulting dishes are reliably useful and safe. Evaluate vision and recipe models independently.
3. Compare `fridgebot_model_usage` log records (model, endpoint, input/output/cache tokens, latency, stop reason) to calculate actual cost. No images, prompts, ingredient strings, passcodes or raw outputs appear in these usage logs. There are no automatic SDK retries. Make only the approved bounded evaluation calls; do not change Railway variables until quality is assessed.

## Tests

`npm test` covers storage, passcode, model configuration and the real local API with mock inference (no API key or cost). `npm run test:pwa` additionally exercises a real mobile-sized Chromium browser and service worker, including a network-offline relaunch and in-flight photo/recipe races. Install Playwright separately in a disposable test checkout (or set `PLAYWRIGHT_MODULE` to its `index.mjs` and `PLAYWRIGHT_BROWSERS_PATH` to an existing browser installation). The automated tests do not require a paid model or production deployment. On iOS/Android, verify actual installed-home-screen behavior once after deployment; browsers may evict local storage. Bump the service worker's shell cache version whenever shell assets change.

## Ideas for later

- Dietary preferences / cuisine filters passed into the recipe prompt
- Save favorite recipes
