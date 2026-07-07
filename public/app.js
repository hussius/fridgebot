// ---------- State ----------

const DEFAULT_PANTRY = [
  "salt", "black pepper", "olive oil", "butter", "flour", "sugar",
  "garlic", "onion", "rice", "pasta", "soy sauce", "vinegar",
  "paprika", "cumin", "oregano", "chili flakes", "stock cube", "honey",
];

let photos = [];                 // [{ id, dataUrl, status: 'analyzing'|'done'|'error' }]
let nextPhotoId = 1;
let ingredients = [];            // [{ name, confidence, photoIds: [id] | null (manual) }]
let pantry = loadPantry();       // { name: boolean }
let shopping = loadShopping();   // [{ name, done }]

function loadPantry() {
  try {
    const saved = JSON.parse(localStorage.getItem("fridgebot.pantry"));
    if (saved && typeof saved === "object") return saved;
  } catch {}
  return Object.fromEntries(DEFAULT_PANTRY.map((n) => [n, true]));
}

function savePantry() {
  localStorage.setItem("fridgebot.pantry", JSON.stringify(pantry));
}

function loadShopping() {
  try {
    const saved = JSON.parse(localStorage.getItem("fridgebot.shopping"));
    if (Array.isArray(saved)) return saved;
  } catch {}
  return [];
}

function saveShopping() {
  localStorage.setItem("fridgebot.shopping", JSON.stringify(shopping));
}

// ---------- Elements ----------

const $ = (id) => document.getElementById(id);
const photoInput = $("photo-input");
const photoGrid = $("photo-grid");
const analyzeStatus = $("analyze-status");
const stepIngredients = $("step-ingredients");
const analyzeNotes = $("analyze-notes");
const ingredientChips = $("ingredient-chips");
const pantryChips = $("pantry-chips");
const pantryCount = $("pantry-count");
const recipesStatus = $("recipes-status");
const stepRecipes = $("step-recipes");
const recipeList = $("recipe-list");
const stepShopping = $("step-shopping");
const shoppingList = $("shopping-list");
const startOver = $("start-over");

// ---------- Photos → analyze ----------

photoInput.addEventListener("change", async () => {
  const files = [...(photoInput.files || [])];
  photoInput.value = ""; // allow re-adding the same file later
  if (files.length === 0) return;
  startOver.hidden = false;

  for (const file of files) {
    try {
      const dataUrl = await resizeImage(file, 1568, 0.85);
      const photo = { id: nextPhotoId++, dataUrl, status: "analyzing" };
      photos.push(photo);
      renderPhotos();
      analyzePhoto(photo); // runs in parallel per photo
    } catch (err) {
      setStatus(analyzeStatus, `⚠️ ${err.message}`, "error");
    }
  }
  updateAnalyzeStatus();
});

async function analyzePhoto(photo) {
  try {
    const result = await api("/api/analyze", { image: photo.dataUrl });
    mergeIngredients(result.ingredients, photo.id);
    if (result.notes) {
      analyzeNotes.textContent = result.notes;
      analyzeNotes.hidden = false;
    }
    photo.status = "done";
    if (stepIngredients.hidden) {
      stepIngredients.hidden = false;
      renderPantry();
      stepIngredients.scrollIntoView({ behavior: "smooth", block: "start" });
    }
    renderIngredients();
  } catch (err) {
    photo.status = "error";
    photo.error = err.message;
  }
  renderPhotos();
  updateAnalyzeStatus();
}

function mergeIngredients(detected, photoId) {
  const rank = { low: 0, medium: 1, high: 2 };
  for (const item of detected) {
    const existing = ingredients.find((i) => i.name === item.name);
    if (existing) {
      if (existing.photoIds && !existing.photoIds.includes(photoId)) {
        existing.photoIds.push(photoId);
      }
      if (rank[item.confidence] > rank[existing.confidence]) {
        existing.confidence = item.confidence;
      }
    } else {
      ingredients.push({
        name: item.name,
        confidence: item.confidence,
        photoIds: [photoId],
      });
    }
  }
}

function removePhoto(id) {
  photos = photos.filter((p) => p.id !== id);
  // Drop detected ingredients that only this photo contributed; keep manual adds
  ingredients = ingredients.filter((i) => {
    if (!i.photoIds) return true; // manually added
    i.photoIds = i.photoIds.filter((pid) => pid !== id);
    return i.photoIds.length > 0;
  });
  renderPhotos();
  renderIngredients();
  updateAnalyzeStatus();
}

function renderPhotos() {
  photoGrid.innerHTML = "";
  for (const photo of photos) {
    const li = document.createElement("li");
    li.innerHTML = `
      <img alt="Fridge photo ${photo.id}" />
      <button class="remove" aria-label="Remove photo">✕</button>
    `;
    li.querySelector("img").src = photo.dataUrl;
    li.querySelector(".remove").addEventListener("click", () => removePhoto(photo.id));
    if (photo.status === "analyzing") {
      const overlay = document.createElement("div");
      overlay.className = "overlay pulse";
      overlay.textContent = "🔎";
      li.appendChild(overlay);
    } else if (photo.status === "error") {
      const overlay = document.createElement("div");
      overlay.className = "overlay";
      overlay.textContent = "⚠️";
      overlay.title = photo.error || "Analysis failed";
      li.appendChild(overlay);
    }
    photoGrid.appendChild(li);
  }
}

function updateAnalyzeStatus() {
  const analyzing = photos.filter((p) => p.status === "analyzing").length;
  const failed = photos.filter((p) => p.status === "error").length;
  if (analyzing > 0) {
    setStatus(
      analyzeStatus,
      `🔎 Analyzing ${analyzing} photo${analyzing > 1 ? "s" : ""}… you can keep adding more.`,
      "busy"
    );
  } else if (failed > 0) {
    setStatus(
      analyzeStatus,
      `⚠️ ${failed} photo${failed > 1 ? "s" : ""} failed — tap ✕ to remove and try again.`,
      "error"
    );
  } else if (photos.length > 0) {
    const detected = ingredients.filter((i) => i.photoIds).length;
    setStatus(
      analyzeStatus,
      detected
        ? `Found ${detected} ingredients across ${photos.length} photo${photos.length > 1 ? "s" : ""}.`
        : "No ingredients recognized — add them by hand below.",
      "ok"
    );
  } else {
    analyzeStatus.hidden = true;
  }
}

function resizeImage(file, maxEdge, quality) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, maxEdge / Math.max(img.width, img.height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(img.width * scale);
      canvas.height = Math.round(img.height * scale);
      canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
      resolve(canvas.toDataURL("image/jpeg", quality));
      URL.revokeObjectURL(img.src);
    };
    img.onerror = () => reject(new Error("Could not read that image."));
    img.src = URL.createObjectURL(file);
  });
}

// ---------- Ingredient chips ----------

function renderIngredients() {
  ingredientChips.innerHTML = "";
  for (const [i, ing] of ingredients.entries()) {
    const li = document.createElement("li");
    li.className = `chip conf-${ing.confidence || "high"}`;
    li.innerHTML = `<span></span><button aria-label="Remove ${ing.name}">✕</button>`;
    li.querySelector("span").textContent = ing.name;
    li.querySelector("button").addEventListener("click", () => {
      ingredients.splice(i, 1);
      renderIngredients();
    });
    ingredientChips.appendChild(li);
  }
}

$("add-ingredient-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const input = $("add-ingredient-input");
  const name = input.value.trim().toLowerCase();
  if (name && !ingredients.some((i) => i.name === name)) {
    ingredients.push({ name, confidence: "high", photoIds: null });
    renderIngredients();
  }
  input.value = "";
});

// ---------- Pantry ----------

function renderPantry() {
  pantryChips.innerHTML = "";
  for (const name of Object.keys(pantry)) {
    const li = document.createElement("li");
    li.className = "chip toggle" + (pantry[name] ? " on" : "");
    li.textContent = name;
    li.addEventListener("click", () => {
      pantry[name] = !pantry[name];
      savePantry();
      renderPantry();
    });
    pantryChips.appendChild(li);
  }
  pantryCount.textContent = Object.values(pantry).filter(Boolean).length;
}

$("add-pantry-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const input = $("add-pantry-input");
  const name = input.value.trim().toLowerCase();
  if (name && !(name in pantry)) {
    pantry[name] = true;
    savePantry();
    renderPantry();
  }
  input.value = "";
});

// ---------- Recipes ----------

$("get-recipes").addEventListener("click", async () => {
  if (ingredients.length === 0) {
    setStatus(recipesStatus, "⚠️ Add at least one ingredient first.", "error");
    return;
  }
  setStatus(recipesStatus, "👩‍🍳 Thinking up recipes… (can take up to a minute)", "busy");
  try {
    const result = await api("/api/recipes", {
      ingredients: ingredients.map((i) => i.name),
      pantry: Object.keys(pantry).filter((n) => pantry[n]),
    });
    renderRecipes(result.recipes);
    recipesStatus.hidden = true;
    stepRecipes.hidden = false;
    stepRecipes.scrollIntoView({ behavior: "smooth", block: "start" });
  } catch (err) {
    setStatus(recipesStatus, `⚠️ ${err.message}`, "error");
  }
});

function renderRecipes(recipes) {
  recipeList.innerHTML = "";
  for (const r of recipes) {
    const card = document.createElement("article");
    card.className = "recipe";

    const missing = r.missing_ingredients || [];
    card.innerHTML = `
      <h3></h3>
      <p class="desc"></p>
      <p class="meta">⏱ ${Number(r.time_minutes) || "?"} min · ${escapeHtml(r.difficulty)} · serves ${Number(r.servings) || "?"}</p>
      <div class="ing-lists"></div>
      <details><summary>Show steps</summary><ol class="steps"></ol></details>
    `;
    card.querySelector("h3").textContent = r.title;
    card.querySelector(".desc").textContent = r.description;

    const lists = card.querySelector(".ing-lists");
    lists.appendChild(ingList("✅ From your fridge", [...(r.used_ingredients || []), ...(r.pantry_used || [])]));
    if (missing.length) {
      const missBlock = ingList("🛒 You'd need", missing);
      const btn = document.createElement("button");
      btn.className = "ghost small";
      btn.textContent = "＋ Add to shopping list";
      btn.addEventListener("click", () => {
        addToShopping(missing);
        btn.textContent = "✓ Added";
        btn.disabled = true;
      });
      missBlock.appendChild(btn);
      lists.appendChild(missBlock);
    } else {
      const p = document.createElement("p");
      p.className = "complete";
      p.textContent = "🎉 You have everything!";
      lists.appendChild(p);
    }

    const ol = card.querySelector(".steps");
    for (const step of r.steps || []) {
      const li = document.createElement("li");
      li.textContent = step;
      ol.appendChild(li);
    }

    recipeList.appendChild(card);
  }
}

function ingList(title, items) {
  const div = document.createElement("div");
  const h = document.createElement("h4");
  h.textContent = title;
  div.appendChild(h);
  const ul = document.createElement("ul");
  ul.className = "chips readonly";
  for (const item of items) {
    const li = document.createElement("li");
    li.className = "chip";
    li.textContent = item;
    ul.appendChild(li);
  }
  div.appendChild(ul);
  return div;
}

// ---------- Shopping list ----------

function addToShopping(items) {
  for (const name of items) {
    if (!shopping.some((s) => s.name === name)) {
      shopping.push({ name, done: false });
    }
  }
  saveShopping();
  renderShopping();
}

function renderShopping() {
  stepShopping.hidden = shopping.length === 0;
  shoppingList.innerHTML = "";
  for (const [i, item] of shopping.entries()) {
    const li = document.createElement("li");
    li.className = item.done ? "done" : "";
    li.innerHTML = `<label><input type="checkbox" ${item.done ? "checked" : ""}/> <span></span></label>`;
    li.querySelector("span").textContent = item.name;
    li.querySelector("input").addEventListener("change", (e) => {
      shopping[i].done = e.target.checked;
      saveShopping();
      renderShopping();
    });
    shoppingList.appendChild(li);
  }
}

$("clear-shopping").addEventListener("click", () => {
  shopping = [];
  saveShopping();
  renderShopping();
});

// ---------- Misc ----------

startOver.addEventListener("click", () => {
  photoInput.value = "";
  photos = [];
  ingredients = [];
  renderPhotos();
  renderIngredients();
  stepIngredients.hidden = true;
  stepRecipes.hidden = true;
  analyzeStatus.hidden = true;
  analyzeNotes.hidden = true;
  startOver.hidden = true;
  window.scrollTo({ top: 0, behavior: "smooth" });
});

async function api(path, body) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const headers = { "Content-Type": "application/json" };
    const passcode = localStorage.getItem("fridgebot.passcode");
    if (passcode) headers["x-passcode"] = passcode;

    const res = await fetch(path, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    });

    if (res.status === 401 && attempt === 0) {
      const entered = prompt("Enter the FridgeBot passcode:");
      if (!entered) throw new Error("Passcode required.");
      localStorage.setItem("fridgebot.passcode", entered.trim());
      continue; // retry with the new passcode
    }

    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (res.status === 401) localStorage.removeItem("fridgebot.passcode");
      throw new Error(json.error || `Request failed (${res.status})`);
    }
    return json;
  }
}

function setStatus(el, text, kind) {
  el.textContent = text;
  el.className = `status ${kind}`;
  el.hidden = false;
}

function escapeHtml(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[c]);
}

// Initial render
renderShopping();

// PWA: enables "Add to Home Screen" install on Android/iOS
if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("/sw.js").catch(() => {});
}
