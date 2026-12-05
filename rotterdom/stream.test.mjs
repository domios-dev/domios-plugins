import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CompletionStream } from './src/stream.ts';
const event = x => `data: ${JSON.stringify(x)}\r\n\r\n`;
const delta = (d, finish_reason=null) => event({choices:[{index:0,delta:d,finish_reason}]});
const usage = event({choices:[],usage:{total_tokens:12}});
const done = 'data: [DONE]\n\n';
test('fragmented SSE delivers content before EOF and assembles tool calls', () => {
 const s=new CompletionStream(); const wire=delta({content:'Привет '})+delta({tool_calls:[{index:0,id:'call_',type:'function',function:{name:'read_',arguments:'{"path":'}}]})+delta({tool_calls:[{index:0,id:'1',function:{name:'file',arguments:'"x"}'}}]},'tool_calls')+usage+done;
 for(let i=0;i<wire.length;i+=3) s.push(wire.slice(i,i+3));
 assert.equal(s.content,'Привет '); assert.deepEqual(s.result(),{turn:{role:'assistant',content:'Привет ',toolCalls:[{id:'call_1',name:'read_file',arguments:'{"path":"x"}'}]},tokens:12});
});
test('errors, incomplete streams, missing usage and oversized streams fail closed',()=>{
 for(const wire of [event({error:{message:'failure'}}),delta({content:'x'},'stop')+done,delta({content:'x'},'stop')+usage,delta({reasoning_content:'opaque'},'length')+usage+done]) {
  const s=new CompletionStream();assert.throws(()=>{s.push(wire);s.result()});
 }
 assert.throws(()=>new CompletionStream().push('x'.repeat(2*1024*1024+1)),/limit/);
});
