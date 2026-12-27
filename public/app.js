import { loadSession, saveSession, readJSON, writeJSON, normalizeName, sameInputKey, cleanRecipes, requestId, REQUEST_TTL_MS } from './state.js';

// ---------- State ----------

const DEFAULT_PANTRY = [
  "salt", "black pepper", "olive oil", "butter", "flour", "sugar",
  "garlic", "onion", "rice", "pasta", "soy sauce", "vinegar",
  "paprika", "cumin", "oregano", "chili flakes", "stock cube", "honey",
];

let storage;
try { storage = window.localStorage; } catch {}
let photos = []; // raw pictures exist only in this page's memory
let nextPhotoId = 1;
let sessionEpoch = 0;
let pendingResizes = 0;
let resizeError = "";
let {ingredients, recipes, dismissed, retry: recipeRetry} = loadSession(storage);
let recipeRequest = null;
let pantry = loadPantry();
let shopping = loadShopping();
let passcode = '';
try { passcode = storage.getItem('fridgebot.passcode') || ''; } catch {}

function loadPantry() {
  const saved=readJSON(storage,'fridgebot.pantry',null);
  const entries=saved&&typeof saved==='object'&&!Array.isArray(saved)?Object.entries(saved).filter(([n,v])=>normalizeName(n)&&typeof v==='boolean') : DEFAULT_PANTRY.map(n=>[n,true]);
  return Object.assign(Object.create(null),Object.fromEntries(entries));
}
function savePantry() { if (!writeJSON(storage,'fridgebot.pantry',pantry)) storageWarning(); }
function loadShopping() {
  const saved=readJSON(storage,'fridgebot.shopping',[]);
  return Array.isArray(saved)?saved.filter(s=>s&&normalizeName(s.name)).map(s=>({name:s.name,done:s.done===true})):[];
}
function saveShopping() { if (!writeJSON(storage,'fridgebot.shopping',shopping)) storageWarning(); }
function storageWarning(){ $("storage-notice").hidden=false; }
function persistSession(){ if(!saveSession(storage,{ingredients,recipes,dismissed,retry:recipeRetry}))storageWarning(); }
function currentInput(){return {ingredients:ingredients.map(i=>i.name),pantry:Object.keys(pantry).filter(n=>pantry[n])};}
function currentKey(){const x=currentInput();return sameInputKey(x.ingredients,x.pantry);}
function isBusy(){return pendingResizes>0||photos.some(p=>p.status==='analyzing');}
function updateControls(){
  const offline=navigator.onLine===false, matched=recipes?.key===currentKey();
  $("offline-notice").hidden=!offline;
  photoInput.disabled=offline;
  document.querySelector('.photo-button').setAttribute('aria-disabled',String(offline));
  getRecipes.disabled=!!recipeRequest||isBusy()||(!matched&&(offline||!ingredients.length));
  getRecipes.textContent=matched?'🍳 Show saved recipes':'🍳 Suggest recipes';
  newRecipes.hidden=!matched;newRecipes.disabled=offline||!!recipeRequest||isBusy()||!ingredients.length;
  $("recipe-stale").hidden=!recipes||matched;
  startOver.hidden=!(ingredients.length||recipes||photos.length||pendingResizes||!stepIngredients.hidden);
}
function ingredientsChanged(){
  if(recipeRequest&&recipeRequest.key!==currentKey()){
    recipeRequest.controller.abort();recipeRequest=null;recipesStatus.hidden=true;
  }
  persistSession();updateControls();
}
function openIngredients(scroll=false){
  stepIngredients.hidden=false;renderPantry();renderIngredients();updateControls();
  if(scroll)stepIngredients.scrollIntoView({behavior:'smooth',block:'start'});
}
function alive(photo){return photo.epoch===sessionEpoch&&photos.includes(photo)&&!photo.controller.signal.aborted;}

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
const getRecipes = $("get-recipes");
const newRecipes = $("new-recipes");
$("manual-start").addEventListener("click",()=>openIngredients(true));
window.addEventListener("online",updateControls);window.addEventListener("offline",updateControls);

// ---------- Photos → analyze ----------

photoInput.addEventListener("change", async () => {
  const files=[...(photoInput.files||[])];photoInput.value='';
  if(!files.length||navigator.onLine===false)return;
  const epoch=sessionEpoch;resizeError='';pendingResizes+=files.length;updateControls();updateAnalyzeStatus();
  // Resize serially to limit phone memory; each completed photo may analyze in parallel.
  for(const file of files){
    if(epoch!==sessionEpoch)break;
    try{
      const dataUrl=await resizeImage(file,1568,0.85);
      if(epoch!==sessionEpoch)break; // reset while decoding an image
      if(navigator.onLine===false)throw new Error('You are offline. Add the photo again when connected.');
      const photo={id:nextPhotoId++,epoch,dataUrl,status:'analyzing',controller:new AbortController()};
      photos.push(photo);renderPhotos();analyzePhoto(photo);
    }catch(err){if(epoch===sessionEpoch)resizeError=err.message;}
    finally{if(epoch===sessionEpoch){pendingResizes--;updateControls();}}
  }
  if(epoch===sessionEpoch)updateAnalyzeStatus();
});
async function analyzePhoto(photo){
  try{
    const result=await api('/api/analyze',{image:photo.dataUrl},{signal:photo.controller.signal});
    if(!alive(photo))return;
    if(!Array.isArray(result.ingredients))throw new Error('Invalid ingredient response.');
    mergeIngredients(result.ingredients,photo.id);
    photo.notes=typeof result.notes==='string'?result.notes:'';
    photo.status='done';renderAnalysisNotes();const wasHidden=stepIngredients.hidden;openIngredients(wasHidden);ingredientsChanged();
  }catch(err){if(!alive(photo))return;photo.status='error';photo.error=err.message;}
  if(!alive(photo))return;renderPhotos();updateAnalyzeStatus();updateControls();
}
function mergeIngredients(detected,photoId){
  const rank={low:0,medium:1,high:2};
  for(const item of detected){
    const name=normalizeName(item?.name);if(!name||dismissed.has(name))continue;
    const confidence=Object.hasOwn(rank,item.confidence)?item.confidence:'low';
    const existing=ingredients.find(i=>i.name===name);
    if(existing){if(existing.photoIds&&!existing.photoIds.includes(photoId))existing.photoIds.push(photoId);if(rank[confidence]>rank[existing.confidence])existing.confidence=confidence;}
    else ingredients.push({name,confidence,photoIds:[photoId]});
  }
}
function removePhoto(id){
  const photo=photos.find(p=>p.id===id);if(!photo)return;
  photo.controller.abort();photos=photos.filter(p=>p.id!==id);
  ingredients=ingredients.filter(i=>{if(!i.photoIds)return true;i.photoIds=i.photoIds.filter(pid=>pid!==id);return i.photoIds.length>0;});
  renderPhotos();renderIngredients();renderAnalysisNotes();ingredientsChanged();updateAnalyzeStatus();
}

function renderAnalysisNotes(){
  const note=photos.filter(p=>p.status==='done'&&p.notes).at(-1)?.notes;
  analyzeNotes.textContent=note||'';analyzeNotes.hidden=!note;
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
  if (pendingResizes > 0 || analyzing > 0) {
    setStatus(
      analyzeStatus,
      `🔎 Preparing or analyzing ${analyzing + pendingResizes} photo(s)… you can keep adding more.`,
      "busy"
    );
  } else if (resizeError) {
    setStatus(analyzeStatus, `⚠️ ${resizeError}`, "error");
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
      try {
        if(!img.width||!img.height)throw new Error('Empty image.');
        const scale=Math.min(1,maxEdge/Math.max(img.width,img.height));
        const canvas=document.createElement('canvas');canvas.width=Math.max(1,Math.round(img.width*scale));canvas.height=Math.max(1,Math.round(img.height*scale));
        const context=canvas.getContext('2d');if(!context)throw new Error('Could not resize the image.');
        context.drawImage(img,0,0,canvas.width,canvas.height);resolve(canvas.toDataURL('image/jpeg',quality));
      }catch(err){reject(new Error('Could not read that image.'));}finally{URL.revokeObjectURL(img.src);}
    };
    img.onerror = () => { URL.revokeObjectURL(img.src); reject(new Error("Could not read that image.")); };
    img.src = URL.createObjectURL(file);
  });
}

// ---------- Ingredient chips ----------

function renderIngredients() {
  ingredientChips.innerHTML = "";
  for (const [i, ing] of ingredients.entries()) {
    const li = document.createElement("li");
    li.className = `chip conf-${ing.confidence || "high"}`;
    li.innerHTML = `<span></span><button type="button">✕</button>`;
    li.querySelector("button").setAttribute("aria-label", `Remove ${ing.name}`);
    li.querySelector("span").textContent = ing.name;
    li.querySelector("button").addEventListener("click", () => {
      dismissed.add(ing.name);
      ingredients.splice(i, 1);
      renderIngredients();
      ingredientsChanged();
    });
    ingredientChips.appendChild(li);
  }
}

$("add-ingredient-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const input = $("add-ingredient-input");
  const name=normalizeName(input.value);
  if(name){dismissed.delete(name);const existing=ingredients.find(i=>i.name===name);if(existing){existing.photoIds=null;existing.confidence="high";}else ingredients.push({name,confidence:"high",photoIds:null});renderIngredients();ingredientsChanged();}
  input.value = "";
});

// ---------- Pantry ----------

function renderPantry(){
  pantryChips.innerHTML='';
  for(const name of Object.keys(pantry)){
    const li=document.createElement('li'),button=document.createElement('button');button.type='button';button.className='chip toggle'+(pantry[name]?' on':'');button.textContent=name;button.setAttribute('aria-pressed',String(!!pantry[name]));
    button.addEventListener('click',()=>{pantry[name]=!pantry[name];savePantry();renderPantry();ingredientsChanged();});li.appendChild(button);pantryChips.appendChild(li);
  }
  pantryCount.textContent=Object.values(pantry).filter(Boolean).length;
}
$("add-pantry-form").addEventListener('submit',e=>{
  e.preventDefault();const input=$("add-pantry-input"),name=normalizeName(input.value);
  if(name&&!Object.hasOwn(pantry,name)){pantry[name]=true;savePantry();renderPantry();ingredientsChanged();}input.value='';
});

// ---------- Recipes ----------

getRecipes.addEventListener('click',()=>suggestRecipes(false));
newRecipes.addEventListener('click',()=>suggestRecipes(true));
async function suggestRecipes(fresh){
  if(recipeRequest||isBusy())return;
  const key=currentKey();
  if(!fresh&&recipes?.key===key){showRecipes(true);return;}
  if(navigator.onLine===false||!ingredients.length)return;
  const input=currentInput();let id;
  try{id=recipeRetry?.key===key&&Date.now()-recipeRetry.at<REQUEST_TTL_MS?recipeRetry.id:requestId();}
  catch(err){setStatus(recipesStatus,`⚠️ ${err.message}`,'error');return;}
  recipeRetry={key,id,at:Date.now()};persistSession();
  const token={key,epoch:sessionEpoch,controller:new AbortController()};recipeRequest=token;updateControls();
  setStatus(recipesStatus,'👩‍🍳 Thinking up recipes… (can take up to a minute)','busy');
  const current=()=>recipeRequest===token&&token.epoch===sessionEpoch&&key===currentKey()&&!token.controller.signal.aborted;
  try{
    const result=await api('/api/recipes',{...input,requestId:id},{signal:token.controller.signal});
    if(!current())return;const items=cleanRecipes(result.recipes);if(!items.length)throw new Error('Invalid recipe response.');
    recipes={key,items};recipeRetry=null;persistSession();recipesStatus.hidden=true;showRecipes(true);
  }catch(err){if(current())setStatus(recipesStatus,`⚠️ ${err.message}`,'error');}
  finally{if(recipeRequest===token){recipeRequest=null;updateControls();}}
}
function showRecipes(scroll=false){
  if(!recipes)return;renderRecipes(recipes.items);stepRecipes.hidden=false;updateControls();
  if(scroll)stepRecipes.scrollIntoView({behavior:'smooth',block:'start'});
}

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
    if (normalizeName(name) && !shopping.some((s) => normalizeName(s.name) === normalizeName(name))) {
      shopping.push({ name: name.trim(), done: false });
    }
  }
  saveShopping();
  renderShopping();
}

function renderShopping(){
  stepShopping.hidden=false;$("shopping-empty").hidden=shopping.length>0;$("clear-shopping").disabled=!shopping.length;
  shoppingList.innerHTML='';
  for(const [i,item] of shopping.entries()){
    const li=document.createElement('li');li.className=item.done?'done':'';
    li.innerHTML=`<label><input type="checkbox" ${item.done?'checked':''}/> <span></span></label><button type="button" class="remove-item">✕</button>`;
    li.querySelector('span').textContent=item.name;li.querySelector('input').addEventListener('change',e=>{shopping[i].done=e.target.checked;saveShopping();renderShopping();});
    const remove=li.querySelector('button');remove.setAttribute('aria-label',`Remove ${item.name} from shopping list`);remove.addEventListener('click',()=>{shopping.splice(i,1);saveShopping();renderShopping();});shoppingList.appendChild(li);
  }
}
$("add-shopping-form").addEventListener('submit',e=>{e.preventDefault();const input=$("add-shopping-input"),name=normalizeName(input.value);if(name)addToShopping([name]);input.value='';});
$("clear-shopping").addEventListener('click',()=>{if(shopping.length&&confirm('Clear the entire shopping list?')){shopping=[];saveShopping();renderShopping();}});

// ---------- Misc ----------

startOver.addEventListener('click',()=>{
  if(!confirm('Start over? This clears your ingredients, photos and saved recipes, but keeps pantry and shopping list.'))return;
  sessionEpoch++;pendingResizes=0;resizeError='';photoInput.value='';for(const p of photos)p.controller.abort();photos=[];
  recipeRequest?.controller.abort();recipeRequest=null;ingredients=[];recipes=null;dismissed.clear();recipeRetry=null;
  renderPhotos();renderIngredients();recipeList.innerHTML='';stepIngredients.hidden=true;stepRecipes.hidden=true;analyzeStatus.hidden=true;analyzeNotes.hidden=true;recipesStatus.hidden=true;persistSession();updateControls();window.scrollTo({top:0,behavior:'smooth'});
});
async function api(path,body,{signal}={}){
  for(let attempt=0;attempt<2;attempt++){
    if(signal?.aborted)throw new DOMException('Aborted','AbortError');
    if(navigator.onLine===false)throw new Error('You are offline. Try again when connected.');
    const headers={'Content-Type':'application/json'},sentPasscode=passcode;if(sentPasscode)headers['x-passcode']=sentPasscode;
    let res;try{res=await fetch(path,{method:'POST',headers,body:JSON.stringify(body),signal,cache:'no-store'});}catch(err){if(signal?.aborted)throw err;throw new Error('Could not reach FridgeBot. Check your connection and try again.');}
    if(signal?.aborted)throw new DOMException('Aborted','AbortError');
    if(res.status===401&&attempt===0){
      if(passcode!==sentPasscode)continue; // another photo may have already prompted
      const entered=prompt('Enter the FridgeBot passcode:');if(!entered?.trim())throw new Error('Passcode required.');passcode=entered.trim();try{storage.setItem('fridgebot.passcode',passcode);}catch{}continue;
    }
    const json=await res.json().catch(()=>({}));if(signal?.aborted)throw new DOMException('Aborted','AbortError');
    if(!res.ok){if(res.status===401&&passcode===sentPasscode){passcode='';try{storage.removeItem('fridgebot.passcode');}catch{}}throw new Error(json.error||`Request failed (${res.status})`);}return json;
  }
  throw new Error('Passcode required.');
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

// Initial render: restore only editable state; no requests are made on launch.
renderShopping();
if(ingredients.length||recipes)openIngredients();
if(recipes)showRecipes();
updateControls();

// PWA: enables "Add to Home Screen" install on Android/iOS
if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("/sw.js").catch(() => {});
}
