# 🧊 FridgeBot

Snap a photo of your fridge with your phone — get recipe suggestions based on what's actually in it.

## How it works

1. **📷 Photos** — take one or several pictures (main compartment, door shelves, freezer, pantry). Each photo is analyzed in parallel and results are merged; removing a photo removes only the ingredients it alone contributed.
2. **✅ Confirm** — Claude vision extracts a deduped ingredient list; remove mistakes, add anything it missed.
3. **🧂 Pantry** — tick off staples you have at home (salt, flour, sugar, spices, oil…). Saved in your browser for next time.
4. **🍳 Recipes** — get 4 recipes ranked by fewest missing ingredients, with steps.
5. **🛒 Shopping list** — one tap adds a recipe's missing ingredients to a persistent checklist.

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
- Model: `claude-opus-4-8` with adaptive thinking and structured outputs (`output_config.format`), so responses are guaranteed-valid JSON.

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
- **PWA** — visitors can "Add to Home Screen" on iOS/Android for an app-like experience (icon, fullscreen). HTTPS on Railway also enables direct camera capture on mobile.

## Ideas for later

- Dietary preferences / cuisine filters passed into the recipe prompt
- Save favorite recipes
