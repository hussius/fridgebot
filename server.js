import express from "express";
import rateLimit from "express-rate-limit";
import Anthropic from "@anthropic-ai/sdk";
import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));

// Resolves credentials from ANTHROPIC_API_KEY, ANTHROPIC_AUTH_TOKEN,
// or an `ant auth login` profile.
const client = new Anthropic();

const MODEL = "claude-opus-4-8";
const PORT = process.env.PORT || 3000;

const app = express();
app.set("trust proxy", 1); // Railway/other PaaS run behind a reverse proxy
app.use(express.json({ limit: "10mb" }));
app.use(express.static(path.join(here, "public")));

// Optional shared passcode: set APP_PASSCODE in the environment to require it
// on all API calls. Unset (e.g. local dev) = no gate.
const PASSCODE = process.env.APP_PASSCODE;
app.use("/api", (req, res, next) => {
  if (!PASSCODE) return next();
  const given = req.get("x-passcode") || "";
  const ok =
    given.length === PASSCODE.length &&
    crypto.timingSafeEqual(Buffer.from(given), Buffer.from(PASSCODE));
  if (!ok) return res.status(401).json({ error: "Passcode required." });
  next();
});

// Per-IP rate limit — each request costs real API money
app.use(
  "/api",
  rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 30,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: "Too many requests — try again in a few minutes." },
  })
);

const INGREDIENTS_SCHEMA = {
  type: "object",
  properties: {
    ingredients: {
      type: "array",
      items: {
        type: "object",
        properties: {
          name: {
            type: "string",
            description:
              "Generic ingredient name, lowercase, e.g. 'milk', 'cheddar cheese', 'bell pepper'",
          },
          category: {
            type: "string",
            enum: [
              "produce",
              "dairy",
              "meat",
              "seafood",
              "condiment",
              "beverage",
              "leftovers",
              "grain",
              "other",
            ],
          },
          confidence: { type: "string", enum: ["high", "medium", "low"] },
        },
        required: ["name", "category", "confidence"],
        additionalProperties: false,
      },
    },
    notes: {
      type: "string",
      description:
        "One short sentence for the user, e.g. if the photo is blurry or partially obstructed. Empty string if nothing to say.",
    },
  },
  required: ["ingredients", "notes"],
  additionalProperties: false,
};

const RECIPES_SCHEMA = {
  type: "object",
  properties: {
    recipes: {
      type: "array",
      items: {
        type: "object",
        properties: {
          title: { type: "string" },
          description: {
            type: "string",
            description: "One appetizing sentence describing the dish",
          },
          time_minutes: { type: "integer" },
          difficulty: { type: "string", enum: ["easy", "medium", "hard"] },
          servings: { type: "integer" },
          used_ingredients: {
            type: "array",
            items: { type: "string" },
            description: "Ingredients from the user's fridge list used in this recipe",
          },
          pantry_used: {
            type: "array",
            items: { type: "string" },
            description: "Items from the user's pantry list used in this recipe",
          },
          missing_ingredients: {
            type: "array",
            items: { type: "string" },
            description:
              "Ingredients required but not in the fridge or pantry lists — the user would need to buy these",
          },
          steps: { type: "array", items: { type: "string" } },
        },
        required: [
          "title",
          "description",
          "time_minutes",
          "difficulty",
          "servings",
          "used_ingredients",
          "pantry_used",
          "missing_ingredients",
          "steps",
        ],
        additionalProperties: false,
      },
    },
  },
  required: ["recipes"],
  additionalProperties: false,
};

function parseDataUrl(dataUrl) {
  const match = /^data:(image\/(?:jpeg|png|webp|gif));base64,(.+)$/.exec(
    dataUrl || ""
  );
  if (!match) return null;
  return { mediaType: match[1], data: match[2] };
}

function extractJson(response) {
  if (response.stop_reason === "refusal") {
    const err = new Error("The model declined to process this request.");
    err.status = 422;
    throw err;
  }
  if (response.stop_reason === "max_tokens") {
    const err = new Error("The response was cut off. Please try again.");
    err.status = 502;
    throw err;
  }
  const text = response.content.find((b) => b.type === "text")?.text;
  if (!text) {
    const err = new Error("Empty model response.");
    err.status = 502;
    throw err;
  }
  return JSON.parse(text);
}

app.post("/api/analyze", async (req, res, next) => {
  try {
    const image = parseDataUrl(req.body.image);
    if (!image) {
      return res
        .status(400)
        .json({ error: "Expected { image: <data URL (jpeg/png/webp/gif)> }" });
    }

    const response = await client.messages.create({
      model: MODEL,
      max_tokens: 16000,
      thinking: { type: "adaptive" },
      output_config: { format: { type: "json_schema", schema: INGREDIENTS_SCHEMA } },
      messages: [
        {
          role: "user",
          content: [
            {
              type: "image",
              source: {
                type: "base64",
                media_type: image.mediaType,
                data: image.data,
              },
            },
            {
              type: "text",
              text: [
                "This is a photo of part of a kitchen's food storage: the inside of a refrigerator, a fridge door, a single shelf, a freezer, or a pantry.",
                "It may show only a few items — that is expected; other photos cover the rest.",
                "Identify every distinct food item you can see and list it as an ingredient.",
                "Use generic, cookable ingredient names — 'milk', not 'Arla milk carton 1L'.",
                "Merge duplicates (three tomatoes → one 'tomato' entry).",
                "Skip non-food items. If you can see a container but can't tell what's inside, use low confidence.",
              ].join(" "),
            },
          ],
        },
      ],
    });

    res.json(extractJson(response));
  } catch (err) {
    next(err);
  }
});

app.post("/api/recipes", async (req, res, next) => {
  try {
    const { ingredients, pantry } = req.body;
    if (!Array.isArray(ingredients) || ingredients.length === 0) {
      return res
        .status(400)
        .json({ error: "Expected { ingredients: [string, ...], pantry: [string, ...] }" });
    }
    const pantryList = Array.isArray(pantry) ? pantry : [];

    const response = await client.messages.create({
      model: MODEL,
      max_tokens: 16000,
      thinking: { type: "adaptive" },
      output_config: { format: { type: "json_schema", schema: RECIPES_SCHEMA } },
      messages: [
        {
          role: "user",
          content: [
            "Suggest 4 recipes for a home cook based on what they have.",
            "",
            `In the fridge: ${ingredients.join(", ")}`,
            pantryList.length > 0
              ? `In the pantry (assume available): ${pantryList.join(", ")}`
              : "Pantry contents unknown — treat anything beyond the fridge list as missing.",
            "",
            "Rules:",
            "- Rank recipes so the ones needing the fewest missing ingredients come first.",
            "- At least the first two recipes should need 0-1 missing ingredients if at all possible.",
            "- No recipe may need more than 3 missing ingredients.",
            "- Everyday home cooking: common techniques, 15-60 minutes, clear numbered-style steps with rough quantities.",
            "- Vary the recipes (don't suggest four pastas).",
            "- Classify every ingredient a recipe needs into exactly one of used_ingredients (from the fridge list), pantry_used (from the pantry list), or missing_ingredients.",
          ].join("\n"),
        },
      ],
    });

    res.json(extractJson(response));
  } catch (err) {
    next(err);
  }
});

// Error handler — map SDK errors to useful client responses
app.use((err, req, res, next) => {
  if (err instanceof Anthropic.AuthenticationError) {
    return res.status(500).json({
      error:
        "Server is missing Claude API credentials. Set ANTHROPIC_API_KEY or run `ant auth login`.",
    });
  }
  if (err instanceof Anthropic.RateLimitError) {
    return res
      .status(429)
      .json({ error: "Rate limited by the Claude API — try again in a minute." });
  }
  if (err instanceof Anthropic.APIError) {
    console.error("Claude API error:", err.status, err.message);
    return res.status(502).json({ error: "Upstream model error. Please retry." });
  }
  console.error(err);
  res.status(err.status || 500).json({ error: err.message || "Internal error" });
});

app.listen(PORT, () => {
  console.log(`FridgeBot running on http://localhost:${PORT}`);
});
