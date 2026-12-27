// Persist only editable ingredient names and recipe results, never photos,
// photo IDs, requests' controllers, or analysis notes.
export const SESSION_KEY = 'fridgebot.session.v1';
export const REQUEST_TTL_MS = 10 * 60 * 1000;
export const normalizeName = value => typeof value === 'string' ? value.trim().toLowerCase().slice(0, 160) : '';
export const sameInputKey = (ingredients, pantry) => JSON.stringify([
  [...new Set(ingredients.map(normalizeName).filter(Boolean))].sort(),
  [...new Set(pantry.map(normalizeName).filter(Boolean))].sort(),
]);
export function readJSON(storage, key, fallback) {
  try { const raw=storage.getItem(key); return raw===null ? fallback : JSON.parse(raw); } catch { return fallback; }
}
export function writeJSON(storage,key,value) {
  try { storage.setItem(key,JSON.stringify(value)); return true; } catch { return false; }
}
function strings(value,limit=250) {
  return Array.isArray(value) ? value.filter(x=>typeof x==='string').slice(0,limit) : [];
}
export function cleanRecipes(value) {
  if (!Array.isArray(value)) return [];
  return value.slice(0,12).filter(r=>r && typeof r.title==='string' && typeof r.description==='string' && Array.isArray(r.steps) && Array.isArray(r.missing_ingredients) && Array.isArray(r.used_ingredients) && Array.isArray(r.pantry_used)).map(r=>({
    title:r.title,description:r.description,time_minutes:Number(r.time_minutes)||0,
    difficulty:['easy','medium','hard'].includes(r.difficulty)?r.difficulty:'',servings:Number(r.servings)||0,
    used_ingredients:strings(r.used_ingredients),pantry_used:strings(r.pantry_used),missing_ingredients:strings(r.missing_ingredients),steps:strings(r.steps),
  }));
}
export function loadSession(storage, now=Date.now()) {
  const saved=readJSON(storage,SESSION_KEY,{});const s=saved&&saved.version===1?saved:{};
  const seen=new Set(),ingredients=[];
  for(const item of Array.isArray(s.ingredients)?s.ingredients:[]){const name=normalizeName(item?.name);if(!name||seen.has(name))continue;seen.add(name);ingredients.push({name,confidence:['low','medium','high'].includes(item.confidence)?item.confidence:'high',photoIds:null});}
  const items=cleanRecipes(s.recipes?.items);
  const recipes=items.length&&typeof s.recipes.key==='string'?{key:s.recipes.key,items}:null;
  const retry=s.retry&&typeof s.retry.key==='string'&&typeof s.retry.id==='string'&&Number.isFinite(s.retry.at)&&now-s.retry.at>=0&&now-s.retry.at<REQUEST_TTL_MS?s.retry:null;
  return {ingredients,recipes,dismissed:new Set(strings(s.dismissed).map(normalizeName).filter(Boolean)),retry};
}
export function saveSession(storage, {ingredients,recipes,dismissed,retry}) {
  return writeJSON(storage,SESSION_KEY,{version:1,ingredients:ingredients.map(({name,confidence})=>({name,confidence})),recipes:recipes?{key:recipes.key,items:cleanRecipes(recipes.items)}:null,dismissed:[...dismissed],retry});
}
export function requestId() {
  if(globalThis.crypto?.randomUUID)return crypto.randomUUID();
  // getRandomValues is also available on local HTTP in most browsers.
  const bytes=new Uint8Array(16);if(globalThis.crypto?.getRandomValues){crypto.getRandomValues(bytes);return Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('');}
  throw new Error('Secure request IDs are unavailable in this browser.');
}
