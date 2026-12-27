import {test} from 'node:test';
import assert from 'node:assert/strict';
import {loadSession,saveSession,sameInputKey,SESSION_KEY,REQUEST_TTL_MS} from '../public/state.js';
const memory=()=>{const map=new Map();return {getItem:k=>map.get(k)??null,setItem:(k,v)=>map.set(k,v)}};
const recipe={title:'Eggs',description:'Quick lunch',time_minutes:15,difficulty:'easy',servings:2,used_ingredients:['egg'],pantry_used:[],missing_ingredients:['bread'],steps:['Cook.']};
test('session survives reload preserving edits, recipe identity, retry intent, never raw photos',()=>{
 const store=memory(),ingredients=[{name:'egg',confidence:'high',photoIds:[7],dataUrl:'data:image/jpeg;base64,private'}];const key=sameInputKey(['egg'],[]);const retry={id:'a'.repeat(32),key,at:1_000};
 assert.equal(saveSession(store,{ingredients,recipes:{key,items:[recipe]},dismissed:new Set(['milk']),retry}),true);
 assert.equal(store.getItem(SESSION_KEY).includes('data:image'),false);assert.equal(store.getItem(SESSION_KEY).includes('photoIds'),false);
 const restored=loadSession(store,1_100);assert.deepEqual(restored.ingredients,[{name:'egg',confidence:'high',photoIds:null}]);assert.deepEqual(restored.recipes.items,[recipe]);assert.deepEqual([...restored.dismissed],['milk']);assert.deepEqual(restored.retry,retry);
 assert.equal(loadSession(store,1_000+REQUEST_TTL_MS).retry,null);
});
test('storage errors and corrupted snapshots are nonfatal; request fingerprints are order independent',()=>{
 const store=memory();store.setItem(SESSION_KEY,'broken');assert.deepEqual(loadSession(store).ingredients,[]);assert.equal(saveSession({setItem(){throw Error('quota')}},{ingredients:[],recipes:null,dismissed:new Set(),retry:null}),false);
 assert.equal(sameInputKey([' BREAD ','egg','egg'],['Salt']),sameInputKey(['egg','bread'],['salt']));assert.notEqual(sameInputKey(['egg'],['salt']),sameInputKey(['egg'],[]));
});
