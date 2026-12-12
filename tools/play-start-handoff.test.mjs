import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const html=readFileSync(new URL('../index.html',import.meta.url),'utf8');
const src=html.slice(html.indexOf('  const slug = "bekutoru";'),html.indexOf('  const bekuStartHandoff'));
const expose=vm.runInNewContext(src+'\ncreatePlayStartHandoff');
const prefix='bekutoru:play-start-handoff:v1:';
const a='11111111-1111-4111-8111-111111111111',b='22222222-2222-4222-8222-222222222222';
const at=Date.parse('2026-12-09T14:59:59Z');
const raw=i=>JSON.stringify({startedAt:at+i,legacyAttempted:false});
function fixture(write,arr=[[prefix+a,raw(0)],[prefix+b,raw(1)]]){
 const rows=new Map(arr),events=[],timers=[];let clock=at,loads=0;
 const win={navigator:{onLine:true},localStorage:{get length(){return rows.size;},key:i=>[...rows.keys()][i]??null,
  getItem:k=>rows.get(k)??null,setItem:(k,v)=>rows.set(k,v),removeItem:k=>rows.delete(k)},
  addEventListener(){},dispatchEvent:e=>events.push(e),setTimeout:(_f,d)=>{timers.push(d);return 1;},clearTimeout(){}};
 const handoff=expose(win,{enabled:true,now:()=>clock,load:async()=>{loads++;return {PLAY_START_DURABLE_HANDOFF:1,recordPlayStart:write};}});
 return {rows,handoff,timers,move:ms=>{clock=at+ms;},loads:()=>loads};
}
for(const throws of [false,true])test('a '+(throws?'throw':'negative receipt')+' cannot stop the following start',async()=>{
 const calls=[];
 const f=fixture(async (slug,p)=>{
   calls.push([slug,p.id,p.startedAt]);
   if(p.id===a){if(throws)throw Error('deferred');return false;}
   return true;
 });
 await f.handoff.flush();
 assert.deepEqual(calls,[['bekutoru',a,at],['bekutoru',b,at+1]]);
 assert.equal(f.rows.get(prefix+a),raw(0));
 assert.equal(f.rows.has(prefix+b),false);
});
test('a concurrent different value is not deleted after handing off the earlier receipt',async()=>{
 let release, entered;
 const gate=new Promise(r=>release=r),started=new Promise(r=>entered=r);
 const f=fixture(async()=>{entered();await gate;return true;},[[prefix+a,raw(0)]]);
 await started;
 f.rows.set(prefix+a,raw(12));
 release();
 await f.handoff.flush();
 assert.equal(f.rows.get(prefix+a),raw(12));
});

test('a valid module is reused across retrying one deferred start',async()=>{
 let accepted=false;
 const f=fixture(async()=>accepted,[[prefix+a,raw(0)]]);
 await f.handoff.flush();
 assert.ok(f.rows.has(prefix+a));
 accepted=true;
 f.move(40000);
 await f.handoff.flush();
 assert.equal(f.rows.has(prefix+a),false);
 assert.equal(f.loads(),1);
});

for(const trigger of ['timer','pagehide','other tab already owns this ID'])test('offline storage recovery via '+trigger,()=>{
 const rows=new Map(),timers=new Map(),events=new Map(); let allowed=false,clock=at+981,serial=0,loaded=0;
 const host={navigator:{onLine:false},
  get localStorage(){if(!allowed)throw Error('temporary denial');return {get length(){return rows.size},key:i=>[...rows.keys()][i],getItem:k=>rows.get(k)??null,setItem:(k,v)=>rows.set(k,v)};},
  addEventListener:(key,f)=>events.set(key,f),dispatchEvent(){},
  setTimeout(fn){timers.set(++serial,fn);return serial;},clearTimeout:n=>timers.delete(n)};
 const q=expose(host,{enabled:true,now:()=>clock,load:async()=>{loaded++;throw Error('unexpected import');}});
 q.record(a); assert.equal(rows.size,0);
 allowed=true;clock+=2000;
 const conflict=trigger.startsWith('other');
 if(conflict)rows.set(prefix+a,raw(1200));
 if(trigger==='pagehide')events.get('pagehide')();
 else for(const [n,fn] of [...timers]){timers.delete(n);fn();}
 assert.equal(rows.get(prefix+a),raw(conflict?1200:981));
 assert.equal(timers.size,0); assert.equal(loaded,0);
});
