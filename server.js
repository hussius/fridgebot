import express from "express";
import rateLimit from "express-rate-limit";
import Anthropic from "@anthropic-ai/sdk";
import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));

const DEFAULT_MODEL = 'claude-opus-4-8';
const SUPPORTED_MODELS = new Set([DEFAULT_MODEL,'claude-haiku-5-5']);
const RECIPE_REQUEST_TTL_MS = 10 * 60 * 1000;

export function modelSettings(env=process.env){
  const vision=env.FRIDGEBOT_VISION_MODEL||DEFAULT_MODEL,text=env.FRIDGEBOT_RECIPE_MODEL||DEFAULT_MODEL;
  if(!SUPPORTED_MODELS.has(vision)||!SUPPORTED_MODELS.has(text))throw new Error('Unsupported FridgeBot model; use claude-opus-4-8 or claude-haiku-5-5.');
  return {vision,text};
}
function modelOptions(model,kind,schema){
  const format={type:'json_schema',schema};
  // Retain original Opus settings unless explicitly opting into the cheaper model.
  return model==='claude-haiku-5-5' ? {model,max_tokens:kind==='vision'?4096:8192,thinking:{type:'disabled'},output_config:{effort:'low',format}} : {model,max_tokens:16000,thinking:{type:'adaptive'},output_config:{format}};
}
export function passcodeMatches(given,expected){
  const a=Buffer.from(given),b=Buffer.from(expected);
  return a.length===b.length&&crypto.timingSafeEqual(a,b);
}
export function createRecipeDeduper({ttl=RECIPE_REQUEST_TTL_MS,capacity=64,now=Date.now}={}){
  const entries=new Map();
  return function run(key,produce,keepResult){
    const at=now();for(const [k,e] of entries)if(e.expires!==null&&e.expires<=at)entries.delete(k);
    if(entries.has(key))return entries.get(key).promise;
    if(entries.size>=capacity){const err=new Error('Recipe service is busy; try again in a few minutes.');err.status=503;throw err;}
    const entry={expires:null,promise:null};
    entry.promise=Promise.resolve().then(produce).then(value=>{if(keepResult)entry.expires=now()+ttl;else entries.delete(key);return value;},error=>{entries.delete(key);throw error;});
    entries.set(key,entry);return entry.promise;
  };
}
function cleanList(value){
  if(!Array.isArray(value)||value.length>250||value.some(v=>typeof v!=='string'||!v.trim()||v.length>160))return null;
  return [...new Set(value.map(v=>v.trim().toLowerCase()))];
}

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
  try { return JSON.parse(text); } catch { const err=new Error("Invalid model response. Please try again.");err.status=502;throw err; }
}

export function createApp({client=new Anthropic({maxRetries:0}),env=process.env,logger=console}={}){
const models=modelSettings(env),runRecipe=createRecipeDeduper();
const app=express();
app.set('trust proxy',1); // Railway reverse proxy
app.use(express.json({limit:'10mb'}));
app.use(express.static(path.join(here,'public')));
app.use('/api',(req,res,next)=>{res.set('Cache-Control','no-store');const expected=env.APP_PASSCODE;if(expected&&!passcodeMatches(req.get('x-passcode')||'',expected))return res.status(401).json({error:'Passcode required.'});next();});
app.use('/api',rateLimit({windowMs:15*60*1000,limit:30,standardHeaders:true,legacyHeaders:false,message:{error:'Too many requests — try again in a few minutes.'}}));
async function modelCall(kind,schema,messages){
  const model=kind==='vision'?models.vision:models.text;const started=Date.now();
  const response=await client.messages.create({...modelOptions(model,kind,schema),messages});
  // Metadata only: no prompt, photos, ingredients, passcode, or model content.
  logger.info(JSON.stringify({event:'fridgebot_model_usage',kind,model,input_tokens:response.usage?.input_tokens??null,output_tokens:response.usage?.output_tokens??null,cache_creation_input_tokens:response.usage?.cache_creation_input_tokens??0,cache_read_input_tokens:response.usage?.cache_read_input_tokens??0,elapsed_ms:Date.now()-started,stop_reason:response.stop_reason}));
  return extractJson(response);
}

app.post("/api/analyze", async (req, res, next) => {
  try {
    const image = parseDataUrl(req.body?.image);
    if (!image) {
      return res
        .status(400)
        .json({ error: "Expected { image: <data URL (jpeg/png/webp/gif)> }" });
    }

    const result = await modelCall("vision", INGREDIENTS_SCHEMA, [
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
      ]);

    res.json(result);
  } catch (err) {
    next(err);
  }
});

app.post("/api/recipes", async (req, res, next) => {
  try {
    const ingredients=cleanList(req.body?.ingredients);
    const pantryList=req.body?.pantry===undefined?[]:cleanList(req.body.pantry);
    const requestId=req.body?.requestId;
    if (!ingredients?.length || !pantryList || (requestId!==undefined&&(typeof requestId!=="string"||!/^[a-f0-9-]{32,36}$/i.test(requestId)))) {
      return res
        .status(400)
        .json({ error: "Expected { ingredients: [string, ...], pantry: [string, ...] }" });
    }
    // Same exact retry ID and input coalesce; no persistent server cache.
    const key=crypto.createHash("sha256").update(JSON.stringify([models.text,requestId??null,[...ingredients].sort(),[...pantryList].sort()])).digest("hex");
    const result = await runRecipe(key,()=>modelCall("recipes", RECIPES_SCHEMA, [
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
      ]),requestId!==undefined);

    res.json(result);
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
    logger.error("Claude API error:", err.status);
    return res.status(502).json({ error: "Upstream model error. Please retry." });
  }
  logger.error("FridgeBot request error:",err.status||500,err.name);
  res.status(err.status || 500).json({ error: err.status ? err.message : "Internal error" });
});

return app;
}

if(process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const port=process.env.PORT||3000;createApp().listen(port,()=>console.log(`FridgeBot running on http://localhost:${port}`));
}
