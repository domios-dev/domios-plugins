import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CompletionStream } from './src/stream.ts';
import { newPartialJsonScan, partialJsonObject } from './src/toolwire.ts';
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

test('completed streams preserve reported split counters and cache without estimating a split',()=>{
 const finish=delta({content:'complete'},'stop');
 for(const [reported,expected] of [
  [{total_tokens:12,prompt_tokens:9,completion_tokens:3,prompt_tokens_details:{cached_tokens:4}},{input:9,uncached_input:5,output:3}],
  [{total_tokens:12},undefined],
  [{total_tokens:12,prompt_tokens:9},undefined],
  [{total_tokens:12,prompt_tokens:-1,completion_tokens:13},undefined],
  [{total_tokens:12,prompt_tokens:9,completion_tokens:3,prompt_tokens_details:{cached_tokens:10}},undefined],
 ]) {
  const s=new CompletionStream();
  s.push(finish+event({choices:[],usage:reported})+done);
  assert.deepEqual(s.result().usage,expected);
  assert.equal(s.result().tokens,12);
  assert.deepEqual(s.summary(),{finish:'stop',calls:0});
 }
 const pending=new CompletionStream();
 pending.push(finish+event({choices:[],usage:{total_tokens:12,prompt_tokens:9,completion_tokens:3}}));
 assert.throws(()=>pending.result(),/incomplete/);
});

test('missing call identities are scoped by run and malformed argument batches are refused',()=>{
 const tool=delta({tool_calls:[{index:0,type:'function',function:{name:'tab_list',arguments:'{}'}}]},'tool_calls');
 const a=new CompletionStream('session_run_1_round_1'),b=new CompletionStream('session_run_2_round_1');
 a.push(tool+usage+done);b.push(tool+usage+done);
 assert.notEqual(a.result().turn.toolCalls[0].id,b.result().turn.toolCalls[0].id);
 const malformed=new CompletionStream('session_run_1_round_2');
 malformed.push(delta({tool_calls:[{index:0,id:'good',type:'function',function:{name:'tab_list',arguments:'{}'}},{index:1,id:'bad',type:'function',function:{name:'read_file',arguments:'{"path":'}}]},'tool_calls')+usage+done);
 assert.throws(()=>malformed.result());
});

test('truncated() extracts complete finish=length streams while refusing incomplete or non-length streams', () => {
 const cutTool = new CompletionStream('session_run_1_round_1');
 cutTool.push(
  delta({ content: 'Starting write', tool_calls: [{ index: 0, id: 'call_cut', type: 'function', function: { name: 'write_file', arguments: '{"path":"big.ts","content":"line1' } }] }, 'length')
  + event({ choices: [], usage: { total_tokens: 4200, prompt_tokens: 100, completion_tokens: 4100 } })
  + done,
 );
 assert.throws(() => cutTool.result());
 assert.deepEqual(cutTool.truncated(), {
  content: 'Starting write',
  reasoning: '',
  calls: [{ index: 0, id: 'call_cut', name: 'write_file', args: '{"path":"big.ts","content":"line1' }],
  tokens: 4200,
  usage: { input: 100, uncached_input: 100, output: 4100 },
 });

 const cutReasoning = new CompletionStream();
 cutReasoning.push(delta({ reasoning_content: 'thinking...' }, 'length') + usage + done);
 assert.throws(() => cutReasoning.result());
 assert.deepEqual(cutReasoning.truncated(), { content: '', reasoning: 'thinking...', calls: [], tokens: 12 });

 const notLength = new CompletionStream();
 notLength.push(delta({ content: 'ok' }, 'stop') + usage + done);
 assert.equal(notLength.truncated(), null);

 const noDone = new CompletionStream();
 noDone.push(delta({ content: 'partial' }, 'length') + usage);
 assert.equal(noDone.truncated(), null);

 const noUsage = new CompletionStream();
 noUsage.push(delta({ content: 'partial' }, 'length') + done);
 assert.equal(noUsage.truncated(), null);
});

/** The whole-text partial parser before the incremental scan (reference for equivalence). */
function referencePartialJsonObject(text) {
 const asObject=value=>value&&typeof value==='object'&&!Array.isArray(value)?value:undefined;
 try{return asObject(JSON.parse(text))}catch{}
 let body='';const closers=[];let inString=false,escaped=false;
 for(const ch of text){body+=ch;if(inString){if(escaped)escaped=false;else if(ch==='\\')escaped=true;else if(ch==='"')inString=false;continue}
  if(ch==='"')inString=true;else if(ch==='{')closers.push('}');else if(ch==='[')closers.push(']');else if(ch==='}'||ch===']')closers.pop()}
 if(inString){if(escaped)body=body.slice(0,-1);body=body.replace(/\\u[0-9a-fA-F]{0,3}$/,'')+'"'}
 const close=closers.slice().reverse().join('');let candidate=body;
 for(let attempt=0;attempt<4;attempt++){try{return asObject(JSON.parse(candidate+close))}catch{}
  const trimmed=candidate.replace(/\s+$/,'').replace(/,$/,'').replace(/(?:,|\{)\s*"(?:[^"\\]|\\.)*"\s*:?$/,m=>m.startsWith('{')?'{':'').replace(/:\s*$/,': null');
  if(trimmed===candidate)break;candidate=trimmed}
 return undefined;
}

test('incremental partial JSON scan matches the whole-text parse on every prefix of a growing tool call',()=>{
 const edits=Array.from({length:3},(_,i)=>({old:`line ${i} "quoted" \\ backé\n`.repeat(90),new:`next ${i}\t{[brackets]}  😀\n`.repeat(90)}));
 const text=JSON.stringify({path:'src/a.ts',edits,flags:[true,null,1.5e3],nested:{deep:{list:[[],{}],s:'tail \\u'}}},null,1);
 assert.ok(text.length>4096*3,'longer than the repair window');
 const scan=newPartialJsonScan();
 for(let n=0;n<=text.length;n+=n<400?1:13){
  const prefix=text.slice(0,n);
  assert.deepEqual(partialJsonObject(prefix,scan),referencePartialJsonObject(prefix),`prefix ${n}`);
 }
 assert.deepEqual(partialJsonObject(text,scan),JSON.parse(text));
 // A shorter text (a new call in the slot) rescans from the start.
 assert.deepEqual(partialJsonObject('{"path":"b',scan),{path:'b'});
});
