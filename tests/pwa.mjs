// Real mobile-sized browser using only mock model responses and localhost HTTP.
import assert from 'node:assert/strict';
import {createApp} from '../server.js';
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE||'playwright');
const analyses=[],generations=[];const usage={input_tokens:1,output_tokens:1};
const reply=value=>({stop_reason:'end_turn',usage,content:[{type:'text',text:JSON.stringify(value)}]});
const client={messages:{create(opts){const queue=Array.isArray(opts.messages[0].content)?analyses:generations;return new Promise(resolve=>queue.push({resolve,opts}));}}};
const ingredient=name=>({name,category:'other',confidence:'high'});
const recipe=(title='Fixture omelette')=>({title,description:'Simple lunch',time_minutes:15,difficulty:'easy',servings:2,used_ingredients:['egg'],pantry_used:['salt'],missing_ingredients:['bread'],steps:['Cook the eggs.']});
const logger={info(){},error(){}};
const server=createApp({client,env:{},logger}).listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
const base=`http://127.0.0.1:${server.address().port}/`;
let browser;try{
 browser=await chromium.launch({headless:true});const context=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,serviceWorkers:'allow'});const page=await context.newPage();const errors=[];page.on('pageerror',err=>errors.push(err.message));page.on('dialog',d=>d.accept());
 const count=async(q,n)=>{for(let i=0;i<100&&q.length<n;i++)await new Promise(r=>setTimeout(r,25));assert.equal(q.length,n);};
 const visible=async(selector)=>{await page.locator(selector).waitFor({state:'visible'});};
 const addIngredient=async name=>{await page.locator('#add-ingredient-input').fill(name);await page.locator('#add-ingredient-form button').click();};
 const names=()=>page.locator('#ingredient-chips li span').allTextContents();
 const releasePhoto=(n,items)=>analyses[n].resolve(reply({ingredients:items.map(ingredient),notes:''}));
 await page.goto(base);await page.waitForFunction(()=>!!navigator.serviceWorker.controller);await page.locator('#manual-start').click();await addIngredient('egg');
 const hostile='bad\" onmouseover=\"alert(1)';await addIngredient(hostile);assert.ok((await names()).includes(hostile));assert.equal(await page.locator('#ingredient-chips button[onmouseover]').count(),0);await page.getByRole('button',{name:`Remove ${hostile}`,exact:true}).click();
 const png=Buffer.from(await page.evaluate(()=>{const c=document.createElement('canvas');c.width=4;c.height=4;return c.toDataURL('image/png').split(',')[1];}),'base64');
 const upload=(n=1)=>page.locator('#photo-input').setInputFiles(Array.from({length:n},(_,i)=>({name:`fixture-${i}.png`,mimeType:'image/png',buffer:png})));
 // Removing pending photo must not resurrect ingredients after the upstream call finishes.
 await upload();await count(analyses,1);await page.getByRole('button',{name:'Remove photo',exact:true}).click();releasePhoto(0,['stale milk']);await page.waitForTimeout(100);assert.deepEqual(await names(),['egg']);
 // Start over while analysis pending: no stale ingredients or notes, even after response.
 await upload();await count(analyses,2);await page.locator('#start-over').click();releasePhoto(1,['stale cheese']);await page.waitForTimeout(100);assert.equal(await page.locator('#photo-grid li').count(),0);assert.deepEqual(await names(),[]);await page.locator('#manual-start').click();await addIngredient('egg');
 // Manual rejection wins over later overlapping analysis; photo contribution remains removable.
 await upload(2);await count(analyses,4);releasePhoto(2,['milk']);await page.getByRole('button',{name:'Remove milk',exact:true}).waitFor();await page.getByRole('button',{name:'Remove milk',exact:true}).click();releasePhoto(3,['milk','carrot']);await page.getByRole('button',{name:'Remove carrot',exact:true}).waitFor();assert.deepEqual(await names(),['egg','carrot']);await page.getByRole('button',{name:'Remove photo',exact:true}).last().click();assert.deepEqual(await names(),['egg']);
 // Two taps incur one generation. A repeat with identical input reuses saved recipes.
 await page.evaluate(()=>{const b=document.getElementById('get-recipes');b.click();b.click();});await count(generations,1);await page.reload();await visible('#get-recipes');await page.locator('#get-recipes').click();await page.waitForTimeout(100);assert.equal(generations.length,1);generations[0].resolve(reply({recipes:[recipe()]}));await visible('#recipe-list .recipe');await page.locator('#get-recipes').click();assert.equal(generations.length,1);
 await page.getByRole('button',{name:'＋ Add to shopping list'}).click();await page.locator('#add-shopping-input').fill('tomato');await page.locator('#add-shopping-form button').click();await page.locator('#shopping-list label').filter({hasText:'bread'}).locator('input').check();
 // Saved state relaunch + actual service-worker offline reload, no raw pictures/API cache.
 await page.reload();await visible('#recipe-list .recipe');assert.deepEqual(await names(),['egg']);assert.equal(await page.locator('#photo-grid li').count(),0);assert.equal(await page.locator('#shopping-list li').count(),2);
 const storage=await page.evaluate(()=>JSON.stringify(localStorage));assert.ok(!storage.includes('data:image')&&!storage.includes('photoIds'));
 await context.setOffline(true);await page.reload();await visible('#offline-notice');await visible('#recipe-list .recipe');assert.deepEqual(await names(),['egg']);assert.equal(await page.locator('#shopping-list label').filter({hasText:'bread'}).locator('input').isChecked(),true);
 await page.locator('#add-shopping-input').fill('coffee');await page.locator('#add-shopping-form button').click();await page.getByRole('button',{name:'Remove tomato from shopping list'}).click();await page.locator('#shopping-list label').filter({hasText:'coffee'}).locator('input').check();assert.equal(generations.length,1);assert.equal(analyses.length,4);
 const cached=await page.evaluate(async()=>{const cache=await caches.open('fridgebot-shell-v2');return (await cache.keys()).map(x=>new URL(x.url).pathname);});assert.ok(cached.includes('/app.js')&&cached.includes('/state.js'));assert.ok(cached.every(p=>!p.startsWith('/api/')));
 // Editing while generation is running must not replace the previously saved recipes.
 await context.setOffline(false);await addIngredient('rice');await visible('#recipe-stale');await page.locator('#get-recipes').click();await count(generations,2);await addIngredient('onion');generations[1].resolve(reply({recipes:[recipe('Stale recipe')]}));await page.waitForTimeout(100);assert.equal(await page.locator('#recipe-list h3').textContent(),'Fixture omelette');
 await page.locator('#start-over').click();await page.reload();assert.deepEqual(await names(),[]);assert.equal(await page.locator('#recipe-list .recipe').count(),0);assert.equal(await page.locator('#shopping-list li').count(),2);assert.equal(await page.locator('#shopping-list label').filter({hasText:'coffee'}).locator('input').isChecked(),true);assert.deepEqual(errors,[]);
 console.log('Mobile PWA passed: removed/reset photo races, rejected ingredient, one recipe inference, relaunch, real offline SW reload, persistent shopping edits, stale recipe suppression and safe DOM.');await context.close();
}finally{await browser?.close();server.closeAllConnections();await new Promise(r=>server.close(r));}
