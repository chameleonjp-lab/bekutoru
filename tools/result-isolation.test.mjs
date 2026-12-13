import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
const html=readFileSync(new URL('../index.html',import.meta.url),'utf8');
const queue=html.split('<script id="score-queue">')[1].split('</script>')[0];
const body=html.slice(html.indexOf('const RESULT_KEY ='),html.indexOf('function renderResult()'));
const key='bekutoru:last-result:v1', id='aaaaaaaa-1111-4111-8111-111111111111';
const tomb='bekutoru:score-pending:v1:'+id;
const ack=[{accepted:true,result_display_name:'A',result_normalized_name:'A',result_first_score:1234,
 result_best_score:1234,result_play_count:1,was_duplicate:false,is_first_play:true,is_new_best:true}];
function disk(){
  const entries=new Map(),writes=[];
  return {entries,writes,get length(){return entries.size},key:i=>[...entries.keys()][i],
    setItem(k,v){if(this.full&&k===tomb&&JSON.parse(v).state==='submitted')throw Error('quota');entries.set(k,v);writes.push(k)},
    getItem(k){if(this.block&&k===tomb)throw Error('denied');return entries.get(k)??null}};
}
function tab(d,rpc,name='A',uuid=id){
 const noop=()=>{},c={localStorage:d,crypto:{randomUUID:()=>uuid},CONFIG:{GAME_SLUG:'bekutoru'},rpc,renderPending:noop,
   renderSubmission:noop,renderResult:noop,showScreen:noop,fetchBekutoruRanking:noop,Screen:{RESULT:'result'},currentScreen:'result',
   lastResult:null,startedName:name,wrongCount:0,hintCount:0,WRONG_PENALTY_MS:5000,HINT_PENALTY_MS:15000,
   getRawTimeMs:()=>1234,getFinalTimeMs:()=>1234};
 return vm.runInNewContext(queue+'\n'+body+`
   const activePlay=scoreQueue.capture(startedName,'v1');
   ({finish:finalizeResult,restore:restoreResult,drain:()=>scoreQueue.drain(),read:()=>lastResult,stored:()=>resultStored})
 `,c);
}
test('late named ACK leaves newer guest result byte-identical and never writes the shared slot',async()=>{
 const d=disk();let release;
 const a=tab(d,()=>new Promise(resolve=>release=resolve));a.finish('clear');const p=a.drain();
 const b=tab(d,null,'');b.finish('clear');const raw=d.getItem(key);d.writes.length=0;
 release(ack);await p;assert.equal(a.read().status,'submitted');
 assert.equal(d.getItem(key),raw);assert.ok(!d.writes.includes(key));assert.equal(JSON.parse(d.getItem(tomb)).state,'submitted');
});
test('reload reads only exact receipt; malformed, foreign and unavailable receipts cannot claim submission',async()=>{
 const d=disk(),a=tab(d,async()=>ack);a.finish('clear');await a.drain();
 const raw={...a.read(),status:'unsaved'};d.setItem(key,JSON.stringify(raw));
 function reload(){const b=tab(d,null);b.restore();return b.read().status}
 assert.equal(reload(),'submitted');
 const row=JSON.parse(d.getItem(tomb));
 for(const patch of [{p_display_name:'B'},{p_score:22},{p_game_slug:'other'},{p_client_version:'x'},{p_submission_id:'x'}]){
   d.setItem(tomb,JSON.stringify({...row,payload:{...row.payload,...patch}}));assert.notEqual(reload(),'submitted');
 }
 d.setItem(tomb,'{');assert.notEqual(reload(),'submitted');d.entries.delete(tomb);assert.notEqual(reload(),'submitted');
 d.setItem(tomb,JSON.stringify(row));d.block=true;assert.notEqual(reload(),'submitted');
});
test('late failure or success cannot recreate a removed result and tombstone failure stays visible',async()=>{
 for(const kind of ['ack','quota','offline']){
   const d=disk(),a=tab(d,async()=>{d.entries.delete(key);if(kind==='offline')throw Error('lost');d.full=kind==='quota';return ack});
   a.finish('clear');await a.drain();
   assert.equal(d.getItem(key),null);
   assert.equal(a.read().status,kind==='offline'?'failed':'submitted');assert.equal(a.stored(),kind!=='quota');
 }
});
test('in-flight disk conflict never becomes success or stays sending',async()=>{
 const d=disk(),a=tab(d,async()=>{d.setItem(tomb,'{');return ack});a.finish('clear');await a.drain();
 assert.equal(a.read().status,'rejected');assert.equal(d.getItem(tomb),'{');
});
test('stale pending status uses only its own UUID, and retry cannot touch a newer named result',async()=>{
 const d=disk(),a=tab(d,async()=>ack);a.finish('clear');
 const newer={...a.read(),play:{...a.read().play,id:'bbbbbbbb-2222-4222-8222-222222222222'}};
 d.setItem(key,JSON.stringify(newer));
 await a.drain();
 assert.deepEqual(JSON.parse(d.getItem(key)),newer);
 const b=tab(d,null);b.restore();assert.notEqual(b.read().status,'submitted');
});

const second='bbbbbbbb-2222-4222-8222-222222222222';
for(const confirmed of [true,false])test('same name and score: delayed failure reflects only its own confirmed UUID: '+confirmed, async()=>{
 const d=disk();let lose;
 const a=tab(d,()=>new Promise((_,reject)=>{lose=reject}));
 a.finish('clear');const pending=a.drain();
 const b=tab(d,async(_,p)=>{
   if(!confirmed&&p.p_submission_id===id)throw Error('offline');
   return ack;
 },'A',second);
 b.finish('clear');await b.drain();
 assert.equal(b.read().status,'submitted');
 const current=d.getItem(key);
 lose(Error('lost'));await pending;
 assert.equal(a.read().status,confirmed?'submitted':'failed');
 assert.equal(d.getItem(key),current);
 const again=tab(d,null);again.restore();assert.equal(again.read().play.id,second);
 assert.equal(again.read().status,'submitted');
});
test('lost reply plus conflicting storage does not leave a sending status',async()=>{
 const d=disk(),a=tab(d,async()=>{d.setItem(tomb,'{');throw Error('lost')});
 a.finish('clear');await a.drain();assert.equal(a.read().status,'rejected');assert.equal(d.getItem(tomb),'{');
});
for(const blocked of [false,true])test('restore never transmits a score contradicting the finalized UUID, even after read denial: '+blocked,async()=>{
 const d=disk(),a=tab(d,null),b=tab(d,null,'A',second),sent=[];
 b.finish('clear');a.finish('clear');
 const row=JSON.parse(d.getItem(tomb));row.payload.p_score++;
 const bad=JSON.stringify(row);d.setItem(tomb,bad);
 const reload=tab(d,async(_,p)=>{sent.push(p.p_submission_id);return ack});
 d.block=blocked;reload.restore();d.block=false;
 assert.notEqual(reload.read().status,'submitted');
 await reload.drain();assert.deepEqual(sent,[second]);
 assert.equal(d.getItem(tomb),bad);
 assert.equal(JSON.parse(d.getItem('bekutoru:score-pending:v1:'+second)).state,'submitted');
});
