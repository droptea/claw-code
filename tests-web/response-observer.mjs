import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { Readable, Transform, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
const tail=fs.readFileSync(new URL('../agent/native-host.mjs',import.meta.url),'utf8').split('class ResponseObserver extends Transform')[1];
const Observer=new Function('Transform','return (class ResponseObserver extends Transform'+tail+');')(Transform);
function sse(args='{"x":1}'){
 return 'data: '+JSON.stringify({choices:[{index:0,delta:{tool_calls:[{index:0,id:'call',function:{name:'Read',arguments:args}}]}}]})+'\n\n'+
 'data: '+JSON.stringify({choices:[{index:0,delta:{},finish_reason:'tool_calls'}],usage:{prompt_tokens:10,completion_tokens:2}})+'\n\ndata: [DONE]\n\n';
}
async function forward(bytes,run){let output='';await pipeline(Readable.from([Buffer.from(bytes.slice(0,17)),Buffer.from(bytes.slice(17))]),new Observer(run,true,'request-a'),new Writable({write(b,_e,done){output+=b.toString();done();}}));return output;}
test('malformed tool arguments cannot alter or abort the forwarded response',async()=>{
 for(const args of ['{"x":1}{"y":2}','{"x":']){
  const records=[],events=[];const bytes=sse(args);
  assert.equal(await forward(bytes,{emit:e=>events.push(e),observeResponse:(...a)=>records.push(a)}),bytes);
  assert.equal(records.length,1);assert.deepEqual(records[0][1],{input:10,output:2});assert.equal(records[0][3],'request-a');
  assert(events.some(e=>e.type==='model_observation_error'&&e.stage==='tool_arguments'));
 }
});
test('observer callback failures cannot interrupt the model stream',async()=>{
 const bytes=sse();const events=[];
 assert.equal(await forward(bytes,{emit:e=>events.push(e),observeResponse(){throw new Error('diagnostic storage unavailable');}}),bytes);
 assert(events.some(e=>e.stage==='response_callback'));
});
test('protocol DONE records usage before a native SDK cancels the HTTP reader',async()=>{
 const records=[];
 const server=http.createServer((_req,res)=>{res.writeHead(200,{'content-type':'text/event-stream'});const t=new Observer({emit(){},observeResponse:(...args)=>records.push(args)},true,'sdk-request');t.pipe(res);t.write(sse());const timer=setTimeout(()=>t.end(),200);res.once('close',()=>{clearTimeout(timer);t.destroy();});});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 try{const response=await fetch(`http://127.0.0.1:${server.address().port}`);const reader=response.body.getReader();let seen='';for(;;){const x=await reader.read();if(x.done)break;seen+=new TextDecoder().decode(x.value);if(seen.includes('[DONE]')){await reader.cancel();break;}}assert.equal(records.length,1);assert.deepEqual(records[0][1],{input:10,output:2});}
 finally{server.closeAllConnections();await new Promise(r=>server.close(r));}
});
test('malformed outer SSE data stays byte-for-byte unchanged for the native client',async()=>{
 const bytes='data: broken outer JSON\n\ndata: [DONE]\n\n',events=[];
 assert.equal(await forward(bytes,{emit:e=>events.push(e),observeResponse(){}}),bytes);
 assert(events.some(e=>e.stage==='frame'));
});

test('concurrent auxiliary responses retain the request that started them', async()=>{
 const seen=[];const run={currentRequestId:'main-a',emit(){},observeResponse(_c,_u,_s,id){seen.push(id);}};
 const a=new Observer(run,true);run.currentRequestId='title-b';const b=new Observer(run,true);
 const drain=()=>new Writable({write(_b,_e,done){done();}});
 await pipeline(Readable.from([sse()]),b,drain());await pipeline(Readable.from([sse()]),a,drain());
 assert.deepEqual(seen,['title-b','main-a']);
});
