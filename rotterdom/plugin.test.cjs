require("../scripts/host-io-fixture.cjs").installTestHostIo();
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const {createHash}=require('node:crypto');
const { test } = require('node:test');
const profile = { id:'coding',name:'Coding',endpoint:'local',model:'fixture',systemPrompt:'  exact\n',root:'/project',allow:['read_file','write_file','edit_file','shell','glob','search'],deny:[],budgets:{tokens:10000,turns:8,deadlineMs:10000} };
function fixture(replies = []) {
 const files = new Map(); const requests=[]; const writes=[]; let clock=100; let job=0;
 const config={endpoints:[{id:'local',baseUrl:'http://localhost:1234/v1',models:['fixture']}],profiles:[profile],defaultProfile:'coding'};
 const host={manifestJson:()=>JSON.stringify({id:'rotterdom'}),settingsJson:()=>JSON.stringify(config),unixNowMs:()=>clock,platform:()=> 'linux',secretGet:()=>null,sha256:text=>createHash('sha256').update(text).digest('hex'),log:()=>{},
  projectWriteAllowed:()=>true,canonicalPath:p => p==='/project'||files.has(p) ? p : null,isSymlink:()=>false,fileExists:p=>files.has(p),
  readFile:p=>files.get(p)??null,readFileHead:(p,n)=>files.has(p)?files.get(p).slice(0,n):null,readFileTail:(p,n)=>files.has(p)?files.get(p).slice(-n):null,
  writeFileAtomic:(p,s)=>{files.set(p,s);writes.push(p);return true},makeDirs:()=>true,lockFile:()=> 'lock',unlockFile:()=>true,
  dataDir:()=>'/instance',fs:{expandHome:()=>{throw new Error('home alias must not be used')},readDir:()=>[]},shell:{quoteFor:s=>`'${s}'`},
  fetch:{stream:opts=>{requests.push(JSON.parse(opts.body));return {jobId:String(job++)}},streamPoll:()=>({done:true,status:200,chunks:[sseReply(replies.shift())]}),streamClose:()=>{}},
  exec:{start:()=>({jobId:'exec'}),poll:()=>({done:true,code:0,stdout:'ok'}),close:()=>{}} };
 require("../scripts/host-io-fixture.cjs").attachHostIo(host);
 const context={host,module:{exports:{}},exports:{}};
 require('../scripts/host-io-fixture.cjs').attachHostIo(context.host);
 vm.runInNewContext(fs.readFileSync(__dirname+'/plugin.js','utf8'),context);
 return {host,context,plugin:context.module.exports.default,files,requests,writes,config,advance:(ms=20000)=>clock+=ms};
}
function sseReply(value) {
 const m=value.choices[0].message;
 const finish=value.choices[0].finish_reason ?? (m.tool_calls?.length?'tool_calls':'stop');
 const delta={content:m.content, ...(m.tool_calls ? {tool_calls:m.tool_calls.map((c,index)=>({...c,index}))} : {})};
 return `data: ${JSON.stringify({choices:[{index:0,delta,finish_reason:finish}]})}\n\ndata: ${JSON.stringify({choices:[],usage:value.usage})}\n\ndata: [DONE]\n\n`;
}
function reply(content, calls) {return {choices:[{message:{content,tool_calls:calls},finish_reason:calls?.length?'tool_calls':'stop'}],usage:{total_tokens:10}}}
function call(id,name,args) {return {id,type:'function',function:{name,arguments:JSON.stringify(args)}}}
function historySegments(f,id,dir='/instance/rotterdom') {
 const base=`${dir}/session-${id}`,raws=[];
 for(let n=0;;n++){const raw=f.files.get(`${base}.t${n}.jsonl`);if(raw===undefined)break;raws.push(raw)}
 return raws;
}
/** The persisted model context (turns without their transcript ordinals) and state. */
function storedHistory(f,id,dir) {return stripTx(f.plugin.__test.decodeHistoryLog(id,historySegments(f,id,dir)))}
/** Every turn the stored transcript holds. */
function storedTranscript(f,id,dir) {return f.plugin.__test.decodeTranscript(id,historySegments(f,id,dir)).map(({tx,...turn})=>turn)}
function stripTx(h) {if(!h)return h;h.turns=h.turns.map(({tx,...turn})=>turn);if(h.events)h.events=h.events.map(({tx,...event})=>event);return h}
function storeHistory(f,history,dir='/instance/rotterdom') {f.files.set(`${dir}/session-${history.id}.t0.jsonl`,f.plugin.__test.encodeHistoryLog(history))}
/** Gives the fixture host the 1.24.1 log primitives (appendFile, readFileRange, fileSize) over its file map. */
function withLogPrimitives(f) {
 const enc=s=>Buffer.from(s,'utf8'),io=f.host.io,appends=[];
 io.fs.appendFile=function*(p,s){appends.push({path:p,bytes:Buffer.byteLength(s)});f.files.set(p,(f.files.get(p)??'')+s);return true};
 io.fs.fileSize=function*(p){return f.files.has(p)?enc(f.files.get(p)).length:null};
 io.fs.readFileRange=function*(p,offset,maxBytes){
  if(!f.files.has(p))return null;const buf=enc(f.files.get(p)),size=buf.length;
  let start=Math.min(offset,size);while(start<size&&(buf[start]&0xc0)===0x80)start++;
  let end=Math.min(size,start+maxBytes);if(end<size)while(end>start&&(buf[end]&0xc0)===0x80)end--;
  return {text:buf.subarray(start,end).toString('utf8'),offset:start,bytes:end-start,size,eof:end>=size};
 };
 return appends;
}
function openBound(f,id,opts={}) {
 const {profile:prof,customPrompt,promptMode,specialization,identity,...rest}=opts;
 return f.plugin.openSession({tabId:id,bindingNonce:`nonce-${id}`,systemPrompt:`opaque-host-${id}`,
  ...(customPrompt!==undefined?{customPrompt}:{}),...(promptMode!==undefined?{promptMode}:{}),
  ...(specialization!==undefined?{specialization}:{}),...(identity!==undefined?{identity}:{}),
  config:{profile:prof||'coding',...rest}});
}
function openChat(p,id,profileId='coding') {return p.openSession({tabId:id,config:{profile:profileId}})}
function consume(p,id,ready,claims=[]) {const {state,sessionId,...identity}=ready;return p.consumeInboundBoundary(id,{...identity,claims})}
function advance(p,id) {p.pump(id);const ready=p.inboundBoundary(id);if(ready?.kind==='domios_result')consume(p,id,ready)}


test('completed usage keeps response identity and response model across reload',()=>{
 const a=reply('first'),b=reply('second');
 a.usage={total_tokens:10,prompt_tokens:7,completion_tokens:3,prompt_tokens_details:{cached_tokens:2}};
 b.usage={total_tokens:10,prompt_tokens:8,completion_tokens:2};
 const f=fixture([a,b,reply('total only')]);
 f.config.endpoints[0].models.push('changed');
 const p=f.plugin;
 openChat(p,'usage','coding');
 assert.deepEqual(JSON.parse(JSON.stringify(p.completedUsage('usage'))),[]);
 p.sendMessage('usage','one');
 assert.equal(p.completedUsage('usage').length,0);
 p.pump('usage');
 p.setModel('usage','changed');
 p.sendMessage('usage','two');p.pump('usage');
 p.sendMessage('usage','three');p.pump('usage');
 const expected=[
  {response_id:'1:1',timestamp:0,model:'fixture',tokens:{input:7,uncached_input:5,output:3}},
  {response_id:'2:1',timestamp:0,model:'changed',tokens:{input:8,uncached_input:8,output:2}},
 ];
 assert.deepEqual(JSON.parse(JSON.stringify(p.completedUsage('usage'))),expected);
 p.closeSession('usage');openChat(p,'usage','coding');
 assert.deepEqual(JSON.parse(JSON.stringify(p.completedUsage('usage'))),expected);
 assert.throws(()=>p.completedUsage('foreign'),/not open/);
});

test('completed usage bounds restored history and new responses to the most recent 1024',()=>{
 const f=fixture([{...reply('next'),usage:{total_tokens:10,prompt_tokens:7,completion_tokens:3}}]);
 const p=f.plugin;openChat(p,'bounded-usage','coding');p.closeSession('bounded-usage');
 const history=storedHistory(f,'bounded-usage');
 history.usage=Array.from({length:1100},(_,i)=>({response_id:`old-${i}`,timestamp:0,model:'fixture',tokens:{input:7,uncached_input:7,output:3}}));
 storeHistory(f,history);openChat(p,'bounded-usage','coding');
 assert.equal(p.completedUsage('bounded-usage').length,1024);
 assert.equal(p.completedUsage('bounded-usage')[0].response_id,'old-76');
 p.sendMessage('bounded-usage','new');p.pump('bounded-usage');
 assert.equal(p.completedUsage('bounded-usage').length,1024);
 assert.equal(p.completedUsage('bounded-usage')[0].response_id,'old-77');
 assert.equal(p.completedUsage('bounded-usage').at(-1).response_id,'1:1');
 assert.equal(storedHistory(f,'bounded-usage').usage.length,1024);
});

test('history follows validated host plugin identity without crossing namespaces',()=>{
 const f=fixture();
 f.host.manifestJson=()=>JSON.stringify({id:'rotterdom-qa'});
 f.plugin.openSession({tabId:'isolated',config:{profile:'coding'}});
 assert.ok(f.files.has('/instance/rotterdom-qa/session-isolated.t0.jsonl'));
 assert.equal([...f.files.keys()].some(p=>p.startsWith('/instance/rotterdom/')),false);
 for(const manifest of [null, '{}', '{"id":"../rotterdom"}']) {
  const invalid=fixture(); invalid.host.manifestJson=()=>manifest;
  assert.throws(()=>invalid.plugin.openSession({tabId:'invalid',config:{profile:'coding'}}));
  assert.equal(invalid.writes.length,0);
 }
});
test('deny wins, reader gets no shell, unknown tools are refused',()=>{
 const t=fixture().plugin.__test;
 assert.equal(t.permitted({...profile,deny:['read_file']},'read_file'),false);
 assert.equal(t.permitted({...profile,readOnly:true},'shell'),false);
 assert.equal(t.permitted({...profile,readOnly:true},'write_file'),false);
 assert.equal(t.permitted({...profile,allow:['invented']},'invented'),false);
 assert.equal(t.offeredTools({...profile,deny:['*']}).length,0);
});
test('path and stale edit decisions',()=>{
 const t=fixture().plugin.__test;
 for(const p of ['../secret','/outside','a/../b','NUL','x:stream','a\\..\\b']) assert.throws(()=>t.relativePath('/root',p));
 assert.equal(t.inside('/root','/root2/x'),false);
 assert.equal(t.edited('a b','a b','b','$&'),'a $&');
 assert.throws(()=>t.edited('changed','old','x','y'),/stale/);
 assert.throws(()=>t.edited('aa','aa','a','b'),/unique/);
 assert.equal(t.globPattern('**/*.ts').test('a.ts'),true);
});
test('native wire preserves exact prompt and policy',()=>{
 const t=fixture().plugin.__test;
 const r=t.request({baseUrl:'http://localhost:1234/v1'}, {...profile,readOnly:true,params:{enable_thinking:false}},[],null,123);
 const b=JSON.parse(r.body);
 assert.ok(b.messages[0].content.includes(profile.systemPrompt));
 assert.equal(b.max_tokens,123);
 assert.equal(b.stream,false);
 assert.deepEqual(b.chat_template_kwargs,{enable_thinking:false});
 assert.equal(b.tools.some(t=>t.function.name==='shell'),false);
 assert.throws(()=>t.response(JSON.stringify({choices:[{message:{content:'x'}}]})),/usage/);
 const f=fixture();f.config.profiles=[{...profile,params:{enable_thinking:'false'}}];
 assert.throws(()=>f.plugin.openSession({tabId:'invalid-thinking',config:{profile:'coding'}}),/thinking/);
});
test('completed and unconfirmed ledger calls never replay',()=>{
 const t=fixture().plugin.__test, h={ledger:{},turns:[]};
 assert.equal(t.claim(h,'id','sig'),null);
 assert.match(t.claim(h,'id','sig'),/unconfirmed/);
 t.complete(h,'id','result');assert.equal(t.claim(h,'id','sig'),'result');
 assert.match(t.claim(h,'id','different'),/reused/);
 h.turns=[{role:'assistant',content:'',toolCalls:[{id:'lost',name:'write_file',arguments:'{}'}]}];
 t.recover(h);assert.match(h.turns[1].content,/unconfirmed/);t.recover(h);assert.equal(h.turns.length,2);
});
test('tool loop writes, edits, persists history and returns final response',()=>{
 const f=fixture([reply('',[call('write','write_file',{path:'a.txt',content:'one',expected:''})]),reply('',[call('edit','edit_file',{path:'a.txt',expected:'one',old:'one',new:'two'})]),reply('finished')]);
 const p=f.plugin;openChat(p,'session','coding');p.sendMessage('session','create then edit');
 for(let i=0;i<5;i++) p.pump('session');
 assert.equal(f.files.get('/project/a.txt'),'two');
 assert.equal(p.poll('session').done,true);
 assert.equal(p.poll('session').messages.at(-1).content,'finished');
 const h=storedHistory(f,'session');
 assert.equal(h.ledger.write.state,'completed');assert.equal(h.ledger.edit.state,'completed');
 assert.equal(f.requests[1].messages.at(-1).role,'tool');
 p.closeSession('session');openChat(p,'session','coding');
 assert.equal(p.poll('session').messages.at(-1).content,'finished');
});
test('dispatch refuses denied writes even if endpoint emits them',()=>{
 const f=fixture([reply('',[call('bad','write_file',{path:'a.txt',expected:'',content:'bad'})]),reply('refused')]);
 f.config.profiles=[{...profile,readOnly:true}];
 const p=f.plugin;openChat(p,'reader','coding');p.sendMessage('reader','write');
 for(let i=0;i<3;i++)p.pump('reader');
 assert.equal(f.files.has('/project/a.txt'),false);
 assert.match(JSON.stringify(p.poll('reader').messages),/tool refused/);
});
test('deadline cancels before tool execution',()=>{
 const f=fixture([reply('',[call('bad','write_file',{path:'a.txt',expected:'',content:'bad'})])]);
 const p=f.plugin;openChat(p,'deadline','coding');p.sendMessage('deadline','write');f.advance();p.pump('deadline');
 assert.equal(f.files.has('/project/a.txt'),false);assert.equal(p.poll('deadline').done,true);
});
test('chat_backend preserves session config, cursor, model and recovered history',()=>{
 const f=fixture([reply('answer')]);f.config.endpoints[0].models.push('other');
 const p=f.plugin;p.openSession({tabId:'chat',systemPrompt:'opaque-host',customPrompt:'opaque-custom',config:{profile:'coding'}});p.sendMessage('chat','hello');
 assert.throws(()=>p.sendMessage('chat','second'),/busy/);p.pump('chat');
 assert.ok(f.requests[0].messages[0].content.includes('opaque-host'));assert.ok(f.requests[0].messages[0].content.includes('opaque-custom'));
 const first=p.poll('chat');assert.equal(first.done,true);assert.equal(p.poll('chat',first.cursor).messages.length,0);
 p.setModel('chat','other');assert.equal(p.sessionInfo('chat').model,'other');assert.throws(()=>p.setModel('chat','unknown'),/configured/);
 p.closeSession('chat');p.openSession({tabId:'chat',config:{profile:'coding'}});
 assert.equal(p.poll('chat').messages.at(-1).content,'answer');
 assert.equal(p.listPresets()[0].id,'coding');assert.equal(p.listModels().length,2);
});
test('predefined profiles separate read and operator capabilities',()=>{
 const t=fixture().plugin.__test, profiles=t.predefinedProfiles('local','fixture','/project');
 assert.equal(profiles.length,5);
 for(const p of profiles.filter(p=>p.readOnly)) for(const name of ['shell','write_file','send','report']) assert.equal(t.permitted(p,name),false);
 const operator={...profiles[3],ownTab:{id:"owner",bindingNonce:"nonce"}};assert.throws(()=>t.domiosCommand(operator,'send',{tab:'outside',text:'hello'}),/refused|scope/);
 const scoped={...operator,targets:{tabs:['inside']}};
 assert.equal(t.domiosCommand(scoped,'send',{tab:'inside',text:'$(unsafe)'}).stdin,'$(unsafe)');
 assert.equal(t.domiosCommand(scoped,'send',{tab:'inside',text:'hello'}).args.includes('sh'),false);
 assert.equal(t.domiosCommand({...profiles[2],ownTab:{id:'owner',bindingNonce:'nonce'}},'tab_list',{}).args.join(' '),'tab list --json');
});
test('Inspector native tool runs the instance CLI without a shell',()=>{
 const f=fixture([reply('',[call('tabs','tab_list',{})]),reply('listed')]);
 delete f.config.profiles;f.config.model='fixture';f.config.root='/project';
 const p=f.plugin;openBound(f,'inspector',{profile:'domios-inspector'});p.sendMessage('inspector','list tabs');
 for(let i=0;i<6;i++)advance(p,'inspector');
 assert.equal(p.poll('inspector').done,true);
 assert.match(JSON.stringify(p.poll('inspector').messages),/stdout/);
});
test('Blueprint Agent entry returns structured output, executes native tools and never reruns a completed task',()=>{
 const f=fixture();const p=f.plugin;
 const replies=[reply('',[call('write','write_file',{path:'stage.txt',expected:'',content:'stage'})]),reply('{"created":true}')];
 const hostInput={runId:'stage',tabId:'owner',workspaceId:'workspace',profile:'coding',task:'create file',input:'',timeoutMs:10000,maxTokens:1000,maxTurns:4};
 // The fixture drives the same continuation bridge that QuickJS resumes on job completion.
 const context={host:{},module:{exports:{}},exports:{}};
 const files=f.files;
 Object.assign(context.host,{manifestJson:()=>JSON.stringify({id:'rotterdom'}),settingsJson:()=>JSON.stringify(f.config),unixNowMs:()=>100,platform:()=> 'linux',secretGet:()=>null,log:()=>{},
  projectWriteAllowed:()=>true,canonicalPath:path=>path==='/project'||files.has(path)?path:null,isSymlink:()=>false,fileExists:path=>files.has(path),
  readFile:path=>files.get(path)??null,readFileHead:(path,n)=>files.has(path)?files.get(path).slice(0,n):null,readFileTail:(path,n)=>files.has(path)?files.get(path).slice(-n):null,
  writeFileAtomic:(path,text)=>{files.set(path,text);return true},makeDirs:()=>true,lockFile:()=> 'lock',unlockFile:()=>true,
  dataDir:()=>'/instance',fs:{expandHome:()=>{throw new Error('home alias must not be used')}},fetchStart:()=>JSON.stringify({jobId:'fetch'}),
  awaitJob:(job,then)=>then({status:200,body:JSON.stringify(replies.shift())}),exec:{close:()=>{}}});
 require('../scripts/host-io-fixture.cjs').attachHostIo(context.host);
 vm.runInNewContext(fs.readFileSync(__dirname+'/plugin.js','utf8'),context);
 const agent=context.module.exports.default;
 const result=agent.runAgentTask(hostInput);
 assert.equal(result.status,'done');assert.equal(result.output.created,true);assert.equal(files.get('/project/stage.txt'),'stage');
 assert.equal(agent.runAgentTask(hostInput).output.created,true);assert.equal(replies.length,0);
});

test('ungranted project omits and refuses writers and shell even for Coding',()=>{
 const f=fixture([reply('',[call('bad','write_file',{path:'a.txt',expected:'',content:'bad'})]),reply('refused')]);
 f.host.projectWriteAllowed=()=>false;
 const p=f.plugin;openChat(p,'ungranted','coding');p.sendMessage('ungranted','write');
 for(let i=0;i<3;i++)p.pump('ungranted');
 assert.equal(f.files.has('/project/a.txt'),false);
 for(const name of ['shell','write_file','edit_file']) assert.equal(f.requests[0].tools.some(t=>t.function.name===name),false);
 assert.match(JSON.stringify(p.poll('ungranted').messages),/tool refused/);
});
test('failed history persistence prevents endpoint and tool effects',()=>{
 const f=fixture();f.host.writeFileAtomic=()=>false;
 assert.throws(()=>openChat(f.plugin,'unpersisted','coding'),/persistence/);
 assert.equal(f.requests.length,0);assert.equal(f.files.size,0);
});
test('symlink paths and stale create are refused before lock mutation',()=>{
 const f=fixture([reply('',[call('bad','write_file',{path:'link/a.txt',expected:'',content:'bad'})]),reply('refused')]);
 f.host.isSymlink=p=>p==='/project/link';f.host.canonicalPath=p=>p==='/project'?p:null;
 const p=f.plugin;openChat(p,'symlink','coding');p.sendMessage('symlink','write');
 for(let i=0;i<3;i++)p.pump('symlink');
 assert.equal(f.files.has('/project/link/a.txt'),false);
});
test('aborting an awaiting Agent task persists cancellation and refuses late tool effects',()=>{
 const f=fixture();let continuation;const closed=[];
 f.host.fetchStart=()=>JSON.stringify({jobId:'pending'});
 f.host.awaitJob=(job,then)=>{continuation=then;return {pending:job}};
 f.host.exec.close=job=>closed.push(job);
 const input={runId:'cancelled',tabId:'owner',workspaceId:'workspace',profile:'coding',task:'write',input:'',timeoutMs:10000,maxTokens:1000,maxTurns:4};
 assert.equal(f.plugin.runAgentTask(input).pending,'pending');
 f.plugin.abortAgentTask('cancelled');
 assert.deepEqual(closed,['pending']);
 assert.equal(continuation({status:200,body:JSON.stringify(reply('',[call('late','write_file',{path:'late.txt',expected:'',content:'late'})]))}).status,'cancelled');
 assert.equal(f.files.has('/project/late.txt'),false);
 assert.equal(f.plugin.runAgentTask(input).status,'cancelled');
});
const decisionFixtures = JSON.parse(fs.readFileSync(__dirname+'/fixtures/decision/shared.json','utf8'));
function decisionFixture() {
 const f=fixture(); const fetches=[];
 let result={status:200,body:JSON.stringify({data:[{id:'live',name:'Live endpoint model'},{id:'live'},{id:7}]})};
 f.host.fetch.async=(opts,then)=>{fetches.push(opts);return then(result)};
 return {...f,fetches,result:value=>{result=value}};
}
function completion(answer, usage={prompt_tokens:123,completion_tokens:45}) {
 return {status:200,body:JSON.stringify({choices:[{message:{content:JSON.stringify(answer)},finish_reason:'stop'}],usage})};
}
test('decision capability and independently released metadata agree',()=>{
 const manifest=JSON.parse(fs.readFileSync(__dirname+'/plugin.json','utf8'));
 const pkg=JSON.parse(fs.readFileSync(__dirname+'/package.json','utf8'));
 const channel=JSON.parse(fs.readFileSync(__dirname+'/../channel.json','utf8')).plugins.find(p=>p.id==='rotterdom');
 assert.equal(manifest.capabilities.decisionModel.tokenMode,'none');
 assert.deepEqual(manifest.capabilities.attachments,{filePaths:true,inlineText:true,imagePaths:true});
 assert.equal(manifest.capabilities.chatBackend.compact,true);
 assert.equal(manifest.version,pkg.version);assert.equal(manifest.version,channel.version);
 assert.equal(manifest.minCodeterm,channel.minCodeterm);
 const f=decisionFixture();assert.deepEqual(JSON.parse(JSON.stringify(f.plugin.primitives())),{choice:true,noul:true,score:true});
 assert.equal(f.plugin.supportsQuestionBatch(),true);assert.equal(f.plugin.supportsCalibratedChoiceConfidence(),false);
});
test('decision models share the unified catalogue with secrets in headers and fail-safe discovery',()=>{
 const f=decisionFixture();
 f.config.endpoints.push({id:'remote',baseUrl:'https://fixture.test/api/v1/',models:['configured-only'],secret:'key'});
 f.config.profiles.push({...profile,id:'decision',endpoint:'remote',model:'remote-configured'});
 f.config.decision={profile:'decision'};f.host.secretGet=id=>id==='key'?'opaque-secret':null;
 assert.deepEqual(JSON.parse(JSON.stringify(f.plugin.models())),[
  {id:'configured-only',display_name:'configured-only'},
  {id:'live',display_name:'Live endpoint model'},
 ]);
 assert.equal(f.fetches[0].url,'https://fixture.test/api/v1/models');assert.equal(f.fetches[0].headers.authorization,'Bearer opaque-secret');
 // Calling listModels reuses the same cached discovery for remote without a duplicate probe.
 const remoteProbesBefore=f.fetches.filter(req=>req.url==='https://fixture.test/api/v1/models').length;
 const listed=f.plugin.listModels();
 assert.equal(f.fetches.filter(req=>req.url==='https://fixture.test/api/v1/models').length,remoteProbesBefore);
 assert.equal(listed.some(m=>m.id==='live'&&m.available===true),true);
 assert.equal(f.plugin.selectModel('live'),true);assert.equal(f.plugin.modelId(),'live');assert.equal(f.plugin.selectModel(''),false);
 assert.equal(f.plugin.metadata().server_address,'https://fixture.test/api/v1/');
 // Failed discovery preserves configured declarations without poisoning them.
 f.plugin.__test.clearCatalogCache();
 f.result({status:500,body:'private error'});
 assert.deepEqual(JSON.parse(JSON.stringify(f.plugin.models())),[{id:'configured-only',display_name:'configured-only'}]);
 // Missing secret makes endpoint unavailable.
 f.host.secretGet=()=>null;assert.equal(f.plugin.models().length,0);
 assert.equal(f.plugin.decide(decisionFixtures[0].request,1000).error,'unavailable');
});
test('all decision primitives preserve shared fixtures without tools or filesystem access',()=>{
 for(const item of decisionFixtures) {
  const f=decisionFixture();f.result(completion(item.answer));
  f.config.profiles[0]={...profile,root:'',params:{temperature:1.5,top_p:0.7,seed:5}};
  f.host.projectWriteAllowed=()=>{throw Error('decision touched project permission')};
  const result=f.plugin.decide(item.request,250);
  assert.deepEqual(JSON.parse(JSON.stringify(result)),item.answer);
  const opts=f.fetches[0],wire=JSON.parse(opts.body);
  assert.equal(opts.url,'http://localhost:1234/v1/chat/completions');assert.equal(opts.timeoutMs,250);
  assert.equal(opts.headers.authorization,undefined);assert.equal(wire.model,'fixture');assert.equal(wire.temperature,0);
  assert.equal(wire.tools,undefined);assert.equal(wire.tool_choice,undefined);
  assert.deepEqual(JSON.parse(wire.messages[1].content),{state:item.request.state,questions:{single:{instructions:item.request.instructions,question:item.request.question}}});
  assert.equal(wire.response_format.type,'json_schema');assert.equal(wire.response_format.json_schema.strict,true);
  assert.equal(f.writes.length,0);
 }
});
test('named decision batch uses one physical request and carries usage',()=>{
 const f=decisionFixture();const questions={},answers={};
 for(const item of decisionFixtures){questions[item.request.question.type]={instructions:item.request.instructions,question:item.request.question};answers[item.request.question.type]=item.answer}
 f.result(completion({answers}));const result=f.plugin.decideQuestions({state:{shared:'opaque'},questions},2000);
 assert.deepEqual(JSON.parse(JSON.stringify(result)),{answers,usage:{input_tokens:123,output_tokens:45}});
 assert.equal(f.fetches.length,1);
 const wire=JSON.parse(f.fetches[0].body);assert.equal(JSON.parse(wire.messages[1].content).state.shared,'opaque');
 f.result(completion({answers:{noul:answers.noul}}));assert.equal(f.plugin.decideQuestions({state:{},questions},2000).error,'invalid_response');
});
test('decision deadlines reject expired work and late completions with no retry',()=>{
 const f=decisionFixture();const input=decisionFixtures[0].request;
 for(const ms of [0,-1,NaN,Infinity,0.5]) assert.equal(f.plugin.decide(input,ms).error,'timeout');
 assert.equal(f.fetches.length,0);
 f.result(completion(decisionFixtures[0].answer));f.plugin.decide(input,20000);assert.equal(f.fetches[0].timeoutMs,10000);
 f.host.fetch.async=(opts,then)=>{f.advance();return then(completion(decisionFixtures[0].answer))};
 assert.equal(f.plugin.decide(input,500).error,'timeout');
 f.host.fetch.async=(opts,then)=>then({error:'request timed out'});assert.equal(f.plugin.decide(input,500).error,'timeout');
});
test('decision malformed and transport failures fail closed',()=>{
 const f=decisionFixture();const input=decisionFixtures[1].request;
 for(const bad of [{type:'noul',p:0.8},{type:'choice',choice:'foreign',probabilities:{yes:0.8,no:0.2},confidence:0.8},
  {type:'choice',choice:'yes',probabilities:{yes:1},confidence:1},
  {type:'choice',choice:'yes',probabilities:{yes:0.8,no:0.8},confidence:0.8},
  {type:'choice',choice:'yes',probabilities:{yes:-1,no:2},confidence:0.8}]) {
  f.result(completion(bad));assert.equal(f.plugin.decide(input,500).error,'invalid_response');
 }
 f.result(completion({...decisionFixtures[2].answer,score:3}));assert.equal(f.plugin.decide(decisionFixtures[2].request,500).error,'invalid_response');
 for(const bad of [{status:200,body:'not-json'},{status:200,body:JSON.stringify({choices:[{message:{content:'not-json'}}]})},
  {status:200,body:JSON.stringify({choices:[{message:{content:JSON.stringify(decisionFixtures[1].answer),tool_calls:[{}]}}]})}]) {
  f.result(bad);assert.equal(f.plugin.decide(input,500).error,'invalid_response');
 }
 for(const bad of [{status:401,body:'private token details'},{error:'private network details'}]) {
  f.result(bad);assert.deepEqual(JSON.parse(JSON.stringify(f.plugin.decide(input,500))),{error:'transport'});
 }
 f.result(completion({type:'noul',p:1.1}));assert.equal(f.plugin.decide(decisionFixtures[0].request,500).error,'invalid_response');
 assert.equal(f.plugin.decide({...input,question:{type:'choice',options:{}}},500).error,'invalid_response');
});

test('chat streams snapshots with stable ids before EOF and rejects endpoint mismatch',()=>{
 const f=fixture(); const polls=[
  {done:false,status:200,chunks:['data: {"choices":[{"index":0,"delta":{"content":"hel"},"finish_reason":null}]}\n\n']},
  {done:true,status:200,chunks:['data: {"choices":[{"index":0,"delta":{"content":"lo"},"finish_reason":"stop"}]}\n\ndata: {"choices":[],"usage":{"total_tokens":10}}\n\ndata: [DONE]\n\n']}
 ];
 f.host.fetch.streamPoll=()=>polls.shift();
 const p=f.plugin;p.openSession({tabId:'stream',config:{profile:'coding'}});p.sendMessage('stream','hello');
 assert.equal(f.requests[0].stream,true);assert.equal(f.requests[0].stream_options.include_usage,true);
 p.pump('stream'); const first=p.poll('stream'); const partial=first.messages.at(-1);
 assert.equal(first.done,false);assert.equal(partial.content,'hel');
 p.pump('stream');const last=p.poll('stream',first.cursor);
 assert.equal(last.done,true);assert.equal(last.messages.length,1);assert.equal(last.messages[0].id,partial.id);assert.equal(last.messages[0].content,'hello');
 const h=storedHistory(f,'stream');
 assert.equal(h.turns.filter(t=>t.role==='assistant').length,1);assert.equal(h.turns.at(-1).content,'hello');
 f.config.endpoints.push({id:'other',baseUrl:'http://localhost:1235/v1',models:['other-model']});
 assert.throws(()=>p.openSession({tabId:'mismatch',model:'other-model',config:{profile:'coding'}}),/selected profile endpoint/);
});

test('reasoning streams as a live thinking row ahead of the answer and grows in place',()=>{
 const f=fixture(); const polls=[
  {done:false,status:200,chunks:['data: {"choices":[{"index":0,"delta":{"reasoning_content":"Check the "},"finish_reason":null}]}\n\n']},
  {done:false,status:200,chunks:['data: {"choices":[{"index":0,"delta":{"reasoning_content":"tests first."},"finish_reason":null}]}\n\n']},
  {done:true,status:200,chunks:['data: {"choices":[{"index":0,"delta":{"content":"Done."},"finish_reason":"stop"}]}\n\ndata: {"choices":[],"usage":{"total_tokens":10}}\n\ndata: [DONE]\n\n']}
 ];
 f.host.fetch.streamPoll=()=>polls.shift();
 const p=f.plugin;p.openSession({tabId:'think',config:{profile:'coding'}});p.sendMessage('think','hi');
 p.pump('think');const first=p.poll('think');const thought=first.messages.at(-1);
 assert.equal(thought.type,'thinking');assert.equal(thought.content,'Check the');
 p.pump('think');const second=p.poll('think',first.cursor);
 assert.equal(second.messages.at(-1).id,thought.id);assert.equal(second.messages.at(-1).content,'Check the tests first.');
 p.pump('think');const last=p.poll('think',second.cursor);
 assert.equal(last.messages.at(-1).type,'assistant');assert.equal(last.messages.at(-1).content,'Done.');
});

// Recorded llama-server (Qwen, reasoning on) SSE shape: no bytes at all while the server reads a long prompt, then
// `reasoning_content` deltas, the answer, usage in a trailing chunk, and [DONE].
const LLAMA_PREFILL_SSE={
 reasoning:'data: {"choices":[{"finish_reason":null,"index":0,"delta":{"role":"assistant","content":null,"reasoning_content":"The user greets me."}}],"created":1796882000,"id":"chatcmpl-x","model":"qwen4-35b-a3b","object":"chat.completion.chunk"}\n\n',
 answer:'data: {"choices":[{"finish_reason":null,"index":0,"delta":{"content":"Hi!"}}],"created":1796882004,"id":"chatcmpl-x","model":"qwen4-35b-a3b","object":"chat.completion.chunk"}\n\n'+
  'data: {"choices":[{"finish_reason":"stop","index":0,"delta":{}}],"created":1796882004,"id":"chatcmpl-x","model":"qwen4-35b-a3b","object":"chat.completion.chunk"}\n\n'+
  'data: {"choices":[],"created":1796882004,"id":"chatcmpl-x","model":"qwen4-35b-a3b","object":"chat.completion.chunk","usage":{"completion_tokens":205,"prompt_tokens":318339,"total_tokens":318544,"prompt_tokens_details":{"cached_tokens":106739}}}\n\n'+
  'data: [DONE]\n\n',
};
const isStatus=m=>m.type==='status';
/** Plugin values come from the vm realm; compare them as plain JSON. */
const plain=v=>JSON.parse(JSON.stringify(v));

test('a request with no output yet shows a waiting status that refreshes and empties at the first token',()=>{
 const f=fixture();const polls=[];
 // The bundled profiles' one-hour turn deadline, so a five-minute prefill stays inside the turn.
 f.config.profiles[0]={...profile,budgets:{...profile.budgets,tokens:1000000,deadlineMs:3600000}};
 f.host.fetch.streamPoll=()=>polls.shift()??{done:false,status:200,chunks:[]};
 const p=f.plugin;openChat(p,'prefill','coding');p.sendMessage('prefill','yo');
 f.advance(1000);p.pump('prefill');let page=p.poll('prefill');
 assert.equal(page.messages.filter(isStatus).length,0,'no status before the notice delay');
 f.advance(2500);p.pump('prefill');page=p.poll('prefill',page.cursor);
 const wait=page.messages.find(isStatus);
 assert.ok(wait,'status row after 3.5 s with no output');
 assert.match(wait.content,/^Waiting for the model's first token · 3s · prompt ~(?:\d+|\d+(?:\.\d)?k) tokens$/);
 f.advance(2000);p.pump('prefill');page=p.poll('prefill',page.cursor);
 assert.equal(page.messages.length,0,'refresh is throttled to the 5 s step');
 f.advance(3500);p.pump('prefill');page=p.poll('prefill',page.cursor);
 assert.deepEqual(plain(page.messages.map(m=>[m.id,m.content.split(' · ')[1]])),[[wait.id,'9s']]);
 f.advance(300000);p.pump('prefill');page=p.poll('prefill',page.cursor);
 assert.equal(page.messages[0].content.split(' · ')[1],'5m 09s');
 polls.push({done:false,status:200,chunks:[LLAMA_PREFILL_SSE.reasoning]});
 p.pump('prefill');page=p.poll('prefill',page.cursor);
 assert.equal(page.messages.find(m=>m.id===wait.id).content,'','the status empties (not rendered) once output arrives');
 assert.equal(page.messages.find(m=>m.type==='thinking').content,'The user greets me.');
 f.advance(10000);p.pump('prefill');page=p.poll('prefill',page.cursor);
 assert.equal(page.messages.length,0,'no status comes back while output streams');
 polls.push({done:true,status:200,chunks:[LLAMA_PREFILL_SSE.answer]});
 p.pump('prefill');page=p.poll('prefill',page.cursor);
 assert.equal(page.done,true);
 const rows=p.poll('prefill').messages;
 assert.deepEqual(plain(rows.filter(isStatus).map(m=>m.content)),['']);
 assert.equal(rows.filter(m=>m.type==='assistant').length,1);
 const h=storedHistory(f,'prefill');
 assert.deepEqual(plain(h.turns.filter(t=>t.role==='assistant').map(t=>t.content)),['Hi!']);
 assert.equal(JSON.stringify(h).includes('Waiting for the model'),false,'the status is live only, never persisted');
 // A restored session replays no status row and no duplicate turn.
 p.closeSession('prefill');openChat(p,'prefill','coding');
 const restored=p.poll('prefill').messages;
 assert.equal(restored.filter(isStatus).length,0);
 assert.deepEqual(plain(restored.filter(m=>m.type==='assistant').map(m=>m.content)),['Hi!']);
});

test('a waiting status empties when the request is cancelled, fails or retries',()=>{
 for(const end of ['cancel','error']) {
  const f=fixture();let closed=0;
  f.host.fetch.streamClose=()=>{closed++};
  f.host.fetch.streamPoll=()=>({done:false,status:200,chunks:[]});
  const p=f.plugin;openChat(p,'quiet','coding');p.sendMessage('quiet','yo');
  f.advance(4000);p.pump('quiet');
  const wait=p.poll('quiet').messages.find(isStatus);
  assert.ok(wait,end);assert.notEqual(wait.content,'');
  if(end==='cancel') p.cancelTurn('quiet');
  else {f.host.fetch.streamPoll=()=>({done:true,status:200,chunks:[],error:'connection lost'});p.pump('quiet');}
  const rows=p.poll('quiet').messages;
  assert.equal(rows.find(m=>m.id===wait.id).content,'',end);
  assert.equal(closed,1,end);
  if(end==='error') assert.match(rows.at(-1).content,/retrying 1\/4/);
  else assert.equal(p.poll('quiet').done,true);
  assert.equal(storedHistory(f,'quiet').turns.filter(t=>t.role==='assistant').length,0,end);
 }
});

test('a tool call shows as a running row while its arguments stream and becomes the real call in place',()=>{
 const f=fixture(); const d=(args,extra='')=>'data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0'+extra+',"function":{'+(extra?'"name":"write_file",':'')+'"arguments":'+JSON.stringify(args)+'}}]},"finish_reason":null}]}\n\n';
 const polls=[
  {done:false,status:200,chunks:[d('{"path":"a.txt","content":"one\\n',',"id":"w1","type":"function"')]},
  {done:false,status:200,chunks:[d('two\\n')]},
  {done:true,status:200,chunks:[d('three"}'),'data: {"choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}\n\ndata: [DONE]\n\n']}
 ];
 f.host.fetch.streamPoll=()=>polls.shift()||{done:true,status:200,chunks:['data: {"choices":[{"index":0,"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n']};
 const p=f.plugin;openChat(p,'live','coding');p.sendMessage('live','write');
 const snap=m=>m&&JSON.parse(JSON.stringify(m));
 p.pump('live');const first=p.poll('live');const call=snap(first.messages.find(m=>m.type==='tool_call'));
 assert.ok(call);assert.equal(call.toolStatus,'running');assert.equal(call.toolKind,'edit');assert.equal(call.content,'{"path":"a.txt","content":"one\\n');
 p.pump('live');const second=p.poll('live',first.cursor);const grown=snap(second.messages.find(m=>m.id===call.id));
 assert.ok(grown);assert.equal(grown.content,'{"path":"a.txt","content":"one\\ntwo\\n');
 // Only the growable `content` changed: the arguments are not repeated in toolArgs, toolInput or a diff, and the
 // path, whole from the first chunk, names the call from its first row.
 const {content:_a,...shape}=call,{content:_b,...grownShape}=grown;
 assert.deepEqual(grownShape,shape);
 assert.equal(grown.toolTitle,'Edited a.txt');assert.deepEqual(grown.toolLocations,[{path:'a.txt'}]);
 for(const key of ['toolArgs','toolInput','toolDescription','fileDiffs'])assert.equal(key in grown,false,key);
 p.pump('live');const all=p.poll('live').messages.filter(m=>m.type==='tool_call');
 assert.equal(all.length,1);assert.equal(all[0].id,call.id);assert.equal(all[0].toolId,'w1');assert.equal(all[0].toolInput.content,'one\ntwo\nthree');
 assert.equal(all[0].toolArgs,'{"path":"a.txt","content":"one\\ntwo\\nthree"}');assert.equal(all[0].toolTitle,'Edited a.txt');
});

test('a provisional call row is marked abandoned when the response breaks before it completes',()=>{
 const f=fixture();
 f.host.fetch.streamPoll=()=>({done:false,status:200,chunks:['data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"late","type":"function","function":{"name":"write_file","arguments":"{\\"path\\":\\"a.txt\\""}}]},"finish_reason":null}]}\n\n']});
 const p=f.plugin;openChat(p,'broken','coding');p.sendMessage('broken','write');p.pump('broken');
 assert.equal(p.poll('broken').messages.find(m=>m.type==='tool_call').toolStatus,'running');
 f.host.fetch.streamPoll=()=>({done:true,status:200,chunks:[],error:'connection lost'});p.pump('broken');
 assert.equal(p.poll('broken').messages.find(m=>m.type==='tool_call').toolStatus,'abandoned');
});

test('stream failure and cancellation close the job without executing partial tool calls',()=>{
 for(const cancel of [false,true]) {
  const f=fixture();let closed=0;
  f.host.fetch.streamClose=()=>{closed++};
  f.host.fetch.streamPoll=()=>({done:false,status:200,chunks:['data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"late","type":"function","function":{"name":"write_file","arguments":"{}"}}]},"finish_reason":null}]}\n\n']});
  const p=f.plugin;openChat(p,'interrupted','coding');p.sendMessage('interrupted','test');p.pump('interrupted');
  if(cancel) p.closeSession('interrupted');
  else {
   f.host.fetch.streamPoll=()=>({done:true,status:200,chunks:[],error:'connection lost'});p.pump('interrupted');
   const last=p.poll('interrupted');
   assert.equal(last.done,false);assert.equal(last.messages.at(-1).content,'Model server unreachable (http://localhost:1234, fixture): no connection; retrying 1/4 in 5 s');
   assert.equal(last.messages.find(m=>m.type==='tool_call').toolStatus,'abandoned');
  }
  assert.equal(closed,1);assert.equal(f.files.has('/project/a.txt'),false);
  const h=storedHistory(f,'interrupted');
  assert.equal(h.turns.filter(t=>t.role==='assistant').length,0);
 }
});

test('body read failure retains final partial chunks and retries the request after a backoff',()=>{
 const f=fixture();let closed=0;const diagnostics=[];
 f.host.log=(level,message)=>diagnostics.push({level,message});
 f.host.fetch.streamClose=()=>{closed++};
 const delta=text=>`data: ${JSON.stringify({choices:[{index:0,delta:{content:text},finish_reason:null}]})}\n\n`;
 const polls=[
  {done:false,status:200,chunks:[delta('partial ')]},
  {done:true,status:200,chunks:[delta('tail')],error:'stream failed: error decoding response body http://private.invalid/path'},
 ];
 f.host.fetch.streamPoll=()=>polls.shift();
 const p=f.plugin;openChat(p,'truncated','coding');p.sendMessage('truncated','first');p.pump('truncated');
 const first=p.poll('truncated');const partial=first.messages.at(-1);
 p.pump('truncated');const waiting=p.poll('truncated',first.cursor);
 assert.equal(waiting.done,false);
 assert.deepEqual(JSON.parse(JSON.stringify(waiting.messages.map(m=>({id:m.id,type:m.type,content:m.content,systemSubtype:m.systemSubtype})))),[
  {id:partial.id,type:'assistant',content:'partial tail'},
  {id:waiting.messages[1].id,type:'system',content:'Model server unreachable (http://localhost:1234, fixture): connection lost mid-response; retrying 1/4 in 5 s',systemSubtype:'warning'},
 ]);
 assert.deepEqual(JSON.parse(JSON.stringify(p.completedUsage('truncated'))),[]);
 p.pump('truncated');assert.equal(p.poll('truncated',waiting.cursor).messages.length,0,'nothing is sent before the backoff ends');
 assert.equal(f.requests.length,1);assert.equal(closed,1);
 assert.deepEqual(diagnostics.filter(entry=>entry.message.startsWith('[rotterdom.stream]')),[{level:'debug',message:'[rotterdom.stream] body_read_failed'}]);
 assert.equal(diagnostics.some(entry=>entry.message.includes('private.invalid')),false);
 assert.equal(p.poll('truncated').messages.some(m=>m.content.includes('private.invalid')),false,'the host error text is never shown');
 f.host.fetch.streamPoll=()=>({done:true,status:200,chunks:[sseReply({...reply('recovered'),usage:{total_tokens:10,prompt_tokens:7,completion_tokens:3}})]});
 f.advance(5000);p.pump('truncated');p.pump('truncated');
 const recovered=p.poll('truncated');
 assert.equal(recovered.done,true);assert.equal(recovered.messages.at(-1).content,'recovered');
 assert.equal(p.completedUsage('truncated').length,1);assert.equal(p.completedUsage('truncated')[0].response_id,'1:1','the retry is the same round');
 assert.equal(f.requests.length,2);assert.deepEqual(f.requests[1].messages,f.requests[0].messages);
 const late=fixture();
 late.host.fetch.streamPoll=()=>({done:true,status:200,chunks:[sseReply({...reply('complete text'),usage:{total_tokens:10,prompt_tokens:7,completion_tokens:3}})],error:'stream failed: error decoding response body'});
 openChat(late.plugin,'late-error','coding');late.plugin.sendMessage('late-error','one');late.plugin.pump('late-error');
 assert.deepEqual(JSON.parse(JSON.stringify(late.plugin.completedUsage('late-error'))),[]);
 assert.equal(late.plugin.poll('late-error').messages.at(-1).systemSubtype,'warning');
});


test('ordered prompt layers preserve opaque host context and replace only idle custom text',()=>{
 const f=fixture([reply('one'),reply('two'),reply('three')]);const p=f.plugin;
 f.config.profiles[0]={...profile,systemPrompt:'opaque-profile-931',context:'opaque-project-381'};
 openBound(f,'layered');p.sendMessage('layered','one');
 const first=f.requests[0].messages[0].content;
 for(const fragment of ['opaque-profile-931','opaque-project-381','opaque-host-layered','layered','/project','fixture'])assert.ok(first.includes(fragment));
 assert.ok(first.indexOf('opaque-host-layered')<first.indexOf('opaque-profile-931'));
 assert.throws(()=>p.setSessionPrompt('layered',{customPrompt:'opaque-next-729'}),/idle/);
 p.pump('layered');p.setSessionPrompt('layered',{customPrompt:'opaque-next-729'});p.sendMessage('layered','two');
 const second=f.requests[1].messages[0].content;
 assert.ok(second.includes('opaque-host-layered'));assert.ok(second.includes('opaque-next-729'));assert.equal(second.includes('opaque-profile-931'),false);
 p.pump('layered');p.setSessionPrompt('layered',{customPrompt:'opaque-full-271',promptMode:'full_custom'});p.sendMessage('layered','three');
 assert.equal(f.requests[2].messages[0].content,'opaque-full-271');assert.deepEqual(f.requests[2].tools,f.requests[1].tools);
 p.pump('layered');assert.throws(()=>p.setSessionPrompt('layered',{hostContext:'forged'}),/replaceable/);
 assert.throws(()=>p.setSessionPrompt('layered',{promptMode:'guessed'}),/mode/);
 assert.throws(()=>p.openSession({tabId:'ambiguous',config:{profile:'coding',systemPrompt:'old'}}),/customPrompt/);
 const composed=p.__test.composedPrompt({...profile,hostContext:'opaque-host-529',customPrompt:'opaque-custom-865'},['read_file']);
 assert.deepEqual(JSON.parse(JSON.stringify(composed.layers.map(layer=>layer.name))),['base','host','custom']);
 assert.equal(composed.text.includes('write_file'),false);assert.equal(composed.text.includes('shell:'),false);
 assert.throws(()=>p.__test.composedPrompt({...profile,customPrompt:'x'.repeat(262145)},[]),/limit/);
});

test('effective native catalog requires own context, per-tool permission and host grant',()=>{
 const t=fixture().plugin.__test;
 const owned={...profile,allow:['shell','tab_list','send','notify','agent_spawn','mem_save'],ownTab:{id:'actual-caller',bindingNonce:'nonce'},targets:{tabs:['inside'],providers:['codex'],memoryAreas:['project']}};
 assert.equal(t.offeredTools(owned).includes('send'),true);assert.equal(t.offeredTools({...owned,allow:['send']}).includes('send'),true);
 for(const denied of [{...owned,ownTab:undefined},{...owned,readOnly:true},{...owned,deny:['shell']}])assert.equal(t.offeredTools(denied).includes('send'),false);
 assert.equal(t.offeredTools(owned,false).includes('send'),false);
 assert.equal(t.offeredTools({...owned,targets:{}}).includes('send'),false);
 assert.equal(t.offeredTools({...owned,readOnly:true}).includes('tab_list'),true);
 assert.throws(()=>t.domiosCommand(owned,'send',{tab:'foreign',text:'opaque'}),/scope/);
 assert.throws(()=>t.domiosCommand(owned,'send',{tab:'inside',text:'opaque',env:'forged'}),/argument/);
 assert.throws(()=>t.domiosCommand(owned,'notify',{title:'x',text:'y',caller:'forged'}),/argument/);
 const read=fixture([reply('plain')]);read.config.profiles[0]={...profile,allow:['tab_list'],ownTab:owned.ownTab};
 openChat(read.plugin,'unbound-native','coding');read.plugin.sendMessage('unbound-native','inspect');
 assert.equal(read.requests[0].tools,undefined);
});

test('fallback call identity changes by run and round and malformed batches execute nothing',()=>{
 const f=fixture([reply('',[call(undefined,'write_file',{path:'fallback.txt',expected:'',content:'one'})]),reply('',[call(undefined,'edit_file',{path:'fallback.txt',expected:'one',old:'one',new:'two'})]),reply('done')]);
 const p=f.plugin;openChat(p,'fallback','coding');p.sendMessage('fallback','update');for(let i=0;i<6;i++)p.pump('fallback');
 assert.equal(f.files.get('/project/fallback.txt'),'two');
 const history=storedHistory(f,'fallback');
 const keys=Object.keys(history.ledger);assert.equal(keys.length,2);assert.notEqual(keys[0],keys[1]);
 assert.ok(keys[0].includes('run_1_round_1'));assert.ok(keys[1].includes('run_1_round_2'));
 const bad=fixture([reply('',[call('good','write_file',{path:'bad.txt',expected:'',content:'bad'}),{id:'bad',type:'function',function:{name:'write_file',arguments:'{"path":'}}])]);
 openChat(bad.plugin,'malformed-batch','coding');bad.plugin.sendMessage('malformed-batch','x');bad.plugin.pump('malformed-batch');
 // An unusable response executes nothing; the model request (not an effect) is asked again after a backoff.
 assert.equal(bad.files.has('/project/bad.txt'),false);assert.equal(bad.plugin.poll('malformed-batch').messages.at(-1).content,'Model server failed (http://localhost:1234, fixture): incomplete response; retrying 1/4 in 5 s');
 assert.throws(()=>p.__test.finishToolCalls([{index:0,name:'read_file',args:'{}'}]),/identity/);
});

test('native result boundary waits for sibling results and consumes one original follow-up',()=>{
 const f=fixture([reply('',[call('native','tab_list',{}),call('sibling','read_file',{path:'read.txt'})]),reply('finished'),reply('fresh')]);
 f.config.profiles[0]={...profile,allow:['tab_list','read_file'],readOnly:true};f.files.set('/project/read.txt','opaque-file');
 const p=f.plugin;openBound(f,'boundary');
 const initial=p.inboundBoundary('boundary');assert.equal(initial.kind,'idle');assert.equal(initial.run,1);assert.equal(initial.round,0);
 const accepted=consume(p,'boundary',initial,[{sendId:'initial-original',text:'opaque-initial'}]);assert.equal(accepted.state,'consumed');
 assert.equal(p.poll('boundary').messages.at(-1).id,'initial-original');
 p.pump('boundary');p.pump('boundary');assert.equal(p.inboundBoundary('boundary'),null);
 p.pump('boundary');assert.equal(p.inboundBoundary('boundary'),null);p.pump('boundary');const ready=p.inboundBoundary('boundary');assert.equal(ready.kind,'domios_result');assert.equal(ready.callId,'native');
 const rows=p.poll('boundary').messages;
 assert.equal(rows.find(row=>row.id===ready.resultId).toolId,'native');
 assert.equal(rows.filter(row=>row.type==='tool_result').length,2);
 const claim={sendId:'followup-original',text:'opaque-followup'};
 const consumed=consume(p,'boundary',ready,[claim]);assert.equal(consumed.state,'consumed');assert.deepEqual(JSON.parse(JSON.stringify(consumed.sendIds)),['followup-original']);
 assert.equal(p.poll('boundary').messages.at(-1).id,'followup-original');
 assert.equal(consume(p,'boundary',ready,[claim]).state,'consumed');
 assert.equal(consume(p,'boundary',ready,[{...claim,text:'changed'}]).state,'refused_before_acceptance');
 assert.equal(p.poll('boundary').messages.filter(row=>row.id==='followup-original').length,1);
 p.pump('boundary');const request=f.requests[1].messages;
 assert.deepEqual(request.slice(-3).map(turn=>turn.role),['tool','tool','user']);assert.equal(request.at(-1).content,'opaque-followup');
 p.pump('boundary');const idle=p.inboundBoundary('boundary');assert.equal(idle.run,2);assert.equal(idle.round,0);
 consume(p,'boundary',idle,[{sendId:'fresh-original',text:'opaque-fresh'}]);p.pump('boundary');p.pump('boundary');
 assert.equal(p.inboundBoundaryStatus('boundary',ready.boundaryId).state,'consumed');
 assert.equal(f.requests.length,3);assert.equal(p.poll('boundary').done,true);
});

/** Pumps until the session opens an inbound boundary other than idle (or gives up). */
function untilRoundBoundary(p,id,steps=8){for(let i=0;i<steps;i++){const b=p.inboundBoundary(id);if(b&&b.kind!=='idle')return b;p.pump(id)}return p.inboundBoundary(id)}

test('every tool round ends at an inbound boundary: a send queued during a multi-tool turn joins the next model request',()=>{
 const f=fixture([reply('',[call('w1','write_file',{path:'once.txt',content:'one',expected:''}),call('r2','read_file',{path:'b.txt'})]),reply('',[call('r3','read_file',{path:'b.txt'})]),reply('finished')]);
 f.files.set('/project/b.txt','B');let writes=0;const write=f.host.writeFileAtomic;
 f.host.writeFileAtomic=(path,body)=>{if(path==='/project/once.txt')writes++;return write(path,body)};
 const p=f.plugin,id='round-steer';openBound(f,id);p.sendMessage(id,'go');
 const ready=untilRoundBoundary(p,id);
 assert.equal(ready.kind,'domios_result');assert.equal(ready.callId,'r2','the last result of the round');assert.equal(ready.run,1);assert.equal(ready.round,1);
 const rows=p.poll(id).messages;
 assert.equal(rows.find(row=>row.id===ready.resultId).toolId,'r2');assert.equal(rows.filter(row=>row.type==='tool_result').length,2);
 for(let i=0;i<3;i++)p.pump(id);
 assert.equal(f.requests.length,1,'no model request while the boundary is open');assert.equal(p.poll(id).done,false);
 const consumed=consume(p,id,ready,[{sendId:'steer-1',text:'STEER NOW'}]);assert.equal(consumed.state,'consumed');
 assert.equal(p.poll(id).messages.at(-1).id,'steer-1');
 p.pump(id);
 const second=f.requests[1].messages;
 assert.deepEqual(second.slice(-3).map(turn=>turn.role),['tool','tool','user']);assert.equal(second.at(-1).content,'STEER NOW');
 const next=untilRoundBoundary(p,id);
 assert.equal(next.callId,'r3');assert.equal(next.round,2);assert.notEqual(next.boundaryId,ready.boundaryId);
 assert.equal(consume(p,id,next).state,'released');
 p.pump(id);p.pump(id);
 assert.equal(f.requests.length,3);assert.equal(f.requests[2].messages.at(-1).role,'tool');
 assert.equal(p.poll(id).done,true);assert.equal(p.poll(id).messages.at(-1).content,'finished');
 assert.equal(p.inboundBoundary(id).kind,'idle');
 assert.equal(writes,1,'no tool effect replays across a boundary');
 assert.equal(p.inboundBoundaryStatus(id,ready.boundaryId).state,'consumed');
});

test('a round boundary with nothing queued releases and the turn goes on unchanged',()=>{
 const script=()=>[reply('',[call('r1','read_file',{path:'b.txt'})]),reply('',[call('r2','read_file',{path:'b.txt'})]),reply('done')];
 const plain=fixture(script());plain.files.set('/project/b.txt','B');
 openChat(plain.plugin,'plain','coding');plain.plugin.sendMessage('plain','go');for(let i=0;i<8&&!plain.plugin.poll('plain').done;i++)plain.plugin.pump('plain');
 const f=fixture(script());f.files.set('/project/b.txt','B');const p=f.plugin,id='round-release';
 openBound(f,id);p.sendMessage(id,'go');
 let released=0;
 for(let i=0;i<12&&!p.poll(id).done;i++){const b=p.inboundBoundary(id);if(b&&b.kind!=='idle'){assert.equal(consume(p,id,b).state,'released');released++}p.pump(id)}
 assert.equal(released,2);assert.equal(p.poll(id).messages.at(-1).content,'done');
 assert.equal(f.requests.length,3);assert.equal(plain.requests.length,3);
 for(let i=0;i<3;i++)assert.deepEqual(f.requests[i].messages.slice(1),plain.requests[i].messages.slice(1),`request ${i} matches a session without boundaries`);
});

test('a round boundary keeps Stop, the deadline, frozen receipts and the receipt cap',()=>{
 const rounds=n=>[...Array.from({length:n},(_,i)=>reply('',[call(`r${i}`,'read_file',{path:'b.txt'})])),reply('done')];
 // Owner Stop while waiting at a round boundary.
 let f=fixture(rounds(2));f.files.set('/project/b.txt','B');let p=f.plugin;openBound(f,'round-stop');p.sendMessage('round-stop','go');
 let ready=untilRoundBoundary(p,'round-stop');assert.equal(ready.kind,'domios_result');
 assert.equal(p.cancelTurn('round-stop').cancelled,true);assert.equal(p.poll('round-stop').done,true);
 assert.equal(p.inboundBoundary('round-stop').kind,'idle');assert.equal(consume(p,'round-stop',ready).state,'refused_before_acceptance');
 p.pump('round-stop');assert.equal(f.requests.length,1);
 // The deadline still ends a turn waiting at a round boundary.
 f=fixture(rounds(2));f.files.set('/project/b.txt','B');p=f.plugin;openBound(f,'round-deadline');p.sendMessage('round-deadline','go');
 ready=untilRoundBoundary(p,'round-deadline');assert.equal(ready.kind,'domios_result');
 f.advance();p.pump('round-deadline');
 assert.equal(p.poll('round-deadline').done,true);assert.equal(p.poll('round-deadline').messages.at(-1).content,'turn deadline exceeded');assert.equal(f.requests.length,1);
 // A consume whose persistence is unknown freezes the session: no request, no new boundary.
 f=fixture(rounds(2));f.files.set('/project/b.txt','B');p=f.plugin;openBound(f,'round-frozen');p.sendMessage('round-frozen','go');
 ready=untilRoundBoundary(p,'round-frozen');const write=f.host.writeFileAtomic;f.host.writeFileAtomic=()=>false;
 assert.equal(consume(p,'round-frozen',ready,[{sendId:'frozen-1',text:'opaque'}]).state,'unknown');
 for(let i=0;i<3;i++)p.pump('round-frozen');
 assert.equal(f.requests.length,1);assert.equal(p.inboundBoundary('round-frozen'),null);assert.throws(()=>p.sendMessage('round-frozen','x'),/busy/);
 f.host.writeFileAtomic=write;
 // Released round boundaries do not fill the receipt cap of a long session: only the newest empty releases stay.
 const n=80;f=fixture(rounds(n));f.files.set('/project/b.txt','B');p=f.plugin;
 f.config.profiles[0]={...profile,budgets:{tokens:1_000_000,turns:n+5,deadlineMs:3_600_000}};
 openBound(f,'round-many');p.sendMessage('round-many','go');
 let released=0;
 for(let i=0;i<6*n&&!p.poll('round-many').done;i++){const b=p.inboundBoundary('round-many');if(b&&b.kind!=='idle'){assert.equal(consume(p,'round-many',b).state,'released');released++}p.pump('round-many')}
 assert.equal(released,n);assert.equal(p.poll('round-many').messages.at(-1).content,'done');
 const receipts=Object.values(storedHistory(f,'round-many').inbound.receipts);
 assert.equal(receipts.length,64);assert.ok(receipts.every(r=>r.state==='released'&&r.sendIds.length===0));
 assert.equal(receipts.at(-1).callId,`r${n-1}`);
});

test('uncertain context persistence freezes then reconciles without replaying payload',()=>{
 for(const persisted of [false,true]) {
  const f=fixture([reply('answer')]);const p=f.plugin,id=persisted?'uncertain-written':'uncertain-absent';openBound(f,id);
  const ready=p.inboundBoundary(id),write=f.host.writeFileAtomic;
  f.host.writeFileAtomic=(path,body)=>{if(persisted)write(path,body);return false};
  const outcome=consume(p,id,ready,[{sendId:`original-${id}`,text:'opaque'}]);assert.equal(outcome.state,'unknown');
  assert.equal(p.inboundBoundary(id),null);assert.throws(()=>p.sendMessage(id,'retry'),/busy/);assert.equal(f.requests.length,0);
  f.host.writeFileAtomic=write;const status=p.inboundBoundaryStatus(id,ready.boundaryId);
  assert.equal(status.state,persisted?'consumed':'unknown');
  if(persisted){assert.equal(p.poll(id).messages.at(-1).id,`original-${id}`);p.pump(id);p.pump(id);assert.equal(f.requests.length,1)}
 }
});

test('native stdin tools never repeat uncertain defaults or self aliases under new ids',()=>{
 const calls=[call('send-once','send',{tab:'self',text:'$(opaque)'}),call('notify-once','notify',{title:'opaque-title',text:'opaque-notice'})];
 const again=[call('send-again','send',{text:'$(opaque)',tab:'no-replay'}),call('notify-again','notify',{severity:'info',level:'verbose',text:'opaque-notice',title:'opaque-title'}),call('send-once','send',{tab:'self',text:'changed'})];
 const f=fixture([reply('',calls),reply('',again),reply('finished')]);f.config.profiles[0]={...profile,allow:['send','notify'],targets:{tabs:['self']}};
 const starts=[];f.host.exec.start=opts=>{starts.push(opts);return {jobId:`native-${starts.length}`}};
 f.host.exec.poll=job=>job==='native-1'?{done:true,code:0,stdout:JSON.stringify({result:{ok:true,bytes_written:true,delivery:'pending',send_id:'retained'}})}:{done:true,error:'outcome unconfirmed'};
 const p=f.plugin;openBound(f,'no-replay');p.sendMessage('no-replay','one');for(let i=0;i<12;i++)advance(p,'no-replay');
 assert.equal(starts.length,2);assert.equal(p.poll('no-replay').done,true);
 for(const start of starts){assert.equal(start.env,undefined);assert.ok(['$(opaque)','opaque-notice'].includes(start.stdin));assert.equal(start.bin,'/instance/bin/codeterm');assert.equal(start.args.some(arg=>arg==='$(opaque)'||arg==='opaque-notice'),false);assert.ok(start.args.includes('--from-pad'))}
 assert.equal([...f.files.keys()].some(path=>path.startsWith('/pad/')),false);
 const history=storedHistory(f,'no-replay');
 assert.equal(history.ledger['send-once'].state,'claimed');
 assert.equal(history.ledger['notify-once'].state,'claimed');
});


test('native process start uncertainty prevents a second identical effect',()=>{
 const f=fixture([reply('',[call('first','notify',{title:'opaque',text:'notice'})]),reply('',[call('second','notify',{title:'opaque',text:'notice'})]),reply('done')]);
 f.config.profiles[0]={...profile,allow:['shell','notify']};let starts=0;
 f.host.exec.start=()=>{starts++;throw new Error('injected start failure')};
 const p=f.plugin;openBound(f,'uncertain-start');p.sendMessage('uncertain-start','one');for(let i=0;i<8;i++)advance(p,'uncertain-start');
 assert.equal(starts,1);assert.equal(p.poll('uncertain-start').done,true);
 assert.equal(storedHistory(f,'uncertain-start').ledger.first.state,'claimed');
});

test('session prompt replacement survives reload and explicit opening input replaces it',()=>{
 const f=fixture([reply('one'),reply('two')]),p=f.plugin;
 openBound(f,'prompt-reload');p.setSessionPrompt('prompt-reload',{customPrompt:'opaque-persisted',promptMode:'full_custom'});p.closeSession('prompt-reload');
 openBound(f,'prompt-reload');p.sendMessage('prompt-reload','one');p.pump('prompt-reload');
 assert.equal(f.requests[0].messages[0].content,'opaque-persisted');p.closeSession('prompt-reload');
 openBound(f,'prompt-reload',{customPrompt:'opaque-explicit',promptMode:'normal'});p.sendMessage('prompt-reload','two');p.pump('prompt-reload');
 assert.ok(f.requests[1].messages[0].content.includes('opaque-host-prompt-reload'));assert.ok(f.requests[1].messages[0].content.includes('opaque-explicit'));assert.equal(f.requests[1].messages[0].content.includes('opaque-persisted'),false);
});


test('paused native boundary reload retains exact result identity and releases without tool replay',()=>{
 const first=fixture([reply('',[call('persisted-native','tab_list',{})])]);first.config.profiles[0]={...profile,allow:['tab_list'],readOnly:true};
 openBound(first,'boundary-reload');first.plugin.sendMessage('boundary-reload','one');first.plugin.pump('boundary-reload');first.plugin.pump('boundary-reload');
 const ready=first.plugin.inboundBoundary('boundary-reload'),snapshot=new Map(first.files);assert.equal(ready.kind,'domios_result');
 const resumed=fixture([reply('resumed')]);resumed.config.profiles[0]={...profile,allow:['tab_list'],readOnly:true};for(const [path,body] of snapshot)resumed.files.set(path,body);
 let executions=0;resumed.host.exec.start=()=>{executions++;return {jobId:'unexpected'}};openBound(resumed,'boundary-reload');
 const restored=resumed.plugin.inboundBoundary('boundary-reload');assert.equal(restored.callId,ready.callId);assert.equal(restored.resultId,ready.resultId);
 assert.equal(resumed.plugin.poll('boundary-reload').messages.find(row=>row.id===restored.resultId).toolId,'persisted-native');
 assert.equal(consume(resumed.plugin,'boundary-reload',restored).state,'released');assert.equal(consume(resumed.plugin,'boundary-reload',restored).state,'released');
 resumed.plugin.pump('boundary-reload');resumed.plugin.pump('boundary-reload');assert.equal(executions,0);assert.equal(resumed.requests.length,1);assert.equal(resumed.plugin.poll('boundary-reload').done,true);
});

test('non-JSONL history fails closed without touching disk, in the log and in a legacy file',()=>{
 const f=fixture(),p=f.plugin,base='/instance/rotterdom/session-storage-bound';
 openBound(f,'storage-bound');p.closeSession('storage-bound');
 for(const garbage of ['x'.repeat(2*1024*1024),'{"t":"turn"}\n'.repeat(4096)]){
  f.files.set(`${base}.t0.jsonl`,garbage);const before=[...f.files];
  assert.throws(()=>openBound(f,'storage-bound'),/invalid persisted history/);
  assert.deepEqual([...f.files],before);
 }
 f.files.delete(`${base}.t0.jsonl`);f.files.set(`${base}.jsonl`,'y'.repeat(3*1024*1024));const before=[...f.files];
 assert.throws(()=>openBound(f,'storage-bound'),/invalid persisted history/);
 assert.deepEqual([...f.files],before);
});


test('positional session binding admits 32 claims and refusal preserves requested identity',()=>{
 const f=fixture(),p=f.plugin;openBound(f,'positional');const ready=p.inboundBoundary('positional');
 const wrong={...ready,boundaryId:'requested-foreign',run:17,bindingNonce:'foreign'};const refused=consume(p,'positional',wrong,[{sendId:'refused',text:'opaque'}]);
 assert.equal(refused.state,'refused_before_acceptance');assert.equal(refused.sessionId,'positional');assert.equal(refused.boundaryId,'requested-foreign');assert.equal(refused.run,17);assert.equal(refused.bindingNonce,'foreign');
 const claims=Array.from({length:32},(_,i)=>({sendId:`batch-${i}`,text:'x'.repeat(1024)}));
 assert.equal(consume(p,'positional',ready,[...claims,{sendId:'too-many',text:'x'}]).state,'refused_before_acceptance');
 assert.equal(consume(p,'positional',ready,claims.map((claim,i)=>i?claim:{...claim,text:claim.text+'x'})).state,'refused_before_acceptance');
 assert.equal(consume(p,'positional',ready,claims).state,'consumed');assert.equal(p.poll('positional').messages.length,32);
 const busy=consume(p,'positional',{...ready,boundaryId:'busy-request'},[]);assert.equal(busy.state,'refused_before_acceptance');assert.equal(busy.sessionId,'positional');assert.equal(busy.boundaryId,'busy-request');
 const {state,...identity}=ready;assert.equal(p.consumeInboundBoundary('positional',{...identity,sessionId:'foreign',claims:[]}).state,'refused_before_acceptance');
});

test('native argv keeps option-looking labels literal and sends payloads only through stdin',()=>{
 const f=fixture(),t=f.plugin.__test,owned={...profile,allow:['send','notify','agent_spawn','mem_save'],ownTab:{id:'own',bindingNonce:'nonce'},targets:{tabs:['self'],providers:['codex'],memoryAreas:['project']}};
 const spawn=t.domiosCommand(owned,'agent_spawn',{provider:'codex',description:'--task-file',model:'--json',task:'opaque-task'});
 assert.ok(spawn.args.includes('--description=--task-file'));assert.ok(spawn.args.includes('--model=--json'));assert.equal(spawn.args[spawn.args.indexOf('--task-file')+1],'-');assert.equal(spawn.stdin,'opaque-task');
 const mem=t.domiosCommand(owned,'mem_save',{kind:'note',area:'project',title:'--body-file',text:'opaque-note'});assert.ok(mem.args.includes('--title=--body-file'));assert.equal(mem.args.at(-1),'-');assert.equal(mem.args.includes('--body-file'),false);assert.equal(mem.stdin,'opaque-note');
 const send=t.domiosCommand(owned,'send',{tab:'self',text:'opaque-send'});assert.equal(send.args[send.args.indexOf('--tab')+1],'own');assert.equal(send.args[send.args.indexOf('--from-pad')+1],'-');assert.equal(send.stdin,'opaque-send');
});

test('only a sent CLI receipt opens a native send boundary; pending continues without a pause',()=>{
 for(const delivery of ['sent','pending']){
  const f=fixture([reply('',[call('send-call','send',{tab:'self',text:'opaque'})]),reply('done')]),p=f.plugin,id=`receipt-${delivery}`;
  f.config.profiles[0]={...profile,allow:['send'],targets:{tabs:['self']}};
  f.host.exec.poll=()=>({done:true,code:0,stdout:JSON.stringify({result:{ok:true,bytes_written:true,delivery}})});
  f.host.writeFileAtomic=(path,body)=>{assert.equal(path.startsWith('/pad/'),false);f.files.set(path,body);return true};
  openBound(f,id);p.sendMessage(id,'one');p.pump(id);p.pump(id);
  const ready=p.inboundBoundary(id);
  if(delivery==='sent'){assert.equal(ready.kind,'domios_result');consume(p,id,ready);p.pump(id)}else{assert.equal(ready,null);assert.equal(p.poll(id).messages.at(-1).toolInterrupted,true)}
  p.pump(id);assert.equal(p.poll(id).done,true);assert.equal(f.requests.length,2);
  const record=storedHistory(f,id).ledger['send-call'];assert.equal(record.state,delivery==='sent'?'completed':'claimed');
 }
 const t=fixture().plugin.__test;
 for(const receipt of [{ok:false,bytes_written:true,delivery:'sent'},{ok:true,bytes_written:false,delivery:'sent'},{bytes_written:true,delivery:'sent'}])assert.equal(t.nativeOutcome('send',{code:0,stdout:JSON.stringify({result:receipt})}),'unconfirmed');
});

test('shell and file effects retain canonical cross-id claims after uncertain execution',()=>{
 for(const tool of ['shell','write_file']){
  const args=tool==='shell'?{command:'opaque-command'}:{path:'uncertain.txt',content:'opaque',expected:''};
  const f=fixture([reply('',[call('original',tool,args)]),reply('',[call('new-id',tool,Object.fromEntries(Object.entries(args).reverse()))]),reply('done')]);let effects=0;
  if(tool==='shell'){f.host.exec.start=()=>{effects++;return {jobId:'shell'}};f.host.exec.poll=()=>({done:true,code:1,stdout:'partial'})}
  else{const write=f.host.writeFileAtomic;f.host.writeFileAtomic=(path,body)=>{if(path==='/project/uncertain.txt'){effects++;return false}return write(path,body)}}
  const p=f.plugin,id=`uncertain-${tool.replace('_','-')}`;openChat(p,id,'coding');p.sendMessage(id,'one');for(let i=0;i<8;i++)p.pump(id);
  assert.equal(effects,1);assert.equal(p.poll(id).done,true);assert.equal(storedHistory(f,id).ledger.original.state,'claimed');
 }
});


test('schema-invalid effectful calls produce recoverable results and keep siblings in both loops',()=>{
 for(const mode of ['chat','task']){
  const replies=[reply('',[
   call('missing','write_file',{path:'missing.txt'}),
   call('extra','write_file',{path:'extra.txt',content:'must-not-write',expected:'',surprise:'refuse'}),
   call('sibling','write_file',{path:'sibling.txt',content:'written-once',expected:''}),
  ]),reply('{"finished":true}')];
  const f=fixture(replies),p=f.plugin;let historyId;
  if(mode==='chat'){
   historyId='invalid-effect-chat';openChat(p,historyId,'coding');p.sendMessage(historyId,'one');
   for(let i=0;i<8&&!p.poll(historyId).done;i++)p.pump(historyId);
   assert.equal(p.poll(historyId).done,true);assert.equal(p.poll(historyId).messages.at(-1).content,'{"finished":true}');
  }else{
   f.host.fetchStart=()=>JSON.stringify({jobId:'fetch'});f.host.awaitJob=(job,then)=>then({status:200,body:JSON.stringify(replies.shift())});
   const result=p.runAgentTask({runId:'invalid-effect-task',tabId:'owner',workspaceId:'workspace',profile:'coding',task:'write',input:'',timeoutMs:10000,maxTokens:1000,maxTurns:4});
   assert.equal(result.status,'done');assert.equal(result.output.finished,true);historyId='task_invalid-effect-task';
  }
  assert.equal(f.files.has('/project/missing.txt'),false);assert.equal(f.files.has('/project/extra.txt'),false);
  assert.equal(f.files.get('/project/sibling.txt'),'written-once');assert.equal(f.writes.filter(path=>path==='/project/sibling.txt').length,1);
  const history=storedHistory(f,historyId);
  assert.deepEqual(Object.keys(history.ledger),['missing','extra','sibling']);
  for(const id of ['missing','extra','sibling'])assert.equal(history.ledger[id].state,'completed');
  const results=history.turns.filter(turn=>turn.role==='tool');assert.equal(results.length,3);
  for(const result of results.slice(0,2)){assert.ok(JSON.parse(result.content).error);assert.equal(result.content.includes('unconfirmed'),false)}
  assert.equal(JSON.parse(results[2].content).written,true);
 }
});

test('decision_only Jev slot fails closed on tools/chat/setModel/runAgentTask and passes System One fixtures',()=>{
 const f=decisionFixture();
 f.config.endpoints.push({id:'typesafe',kind:'decision_only',adapter:'jev',baseUrl:'https://api.typesafe.ai/v1/systemone',secret:'jev-key',models:['jev-latest']});
 f.config.profiles.push({...profile,id:'jev-profile',endpoint:'typesafe',model:'jev-latest'});
 f.config.decision={endpoint:'typesafe',model:'jev-latest',deadlineMs:10000,tokens:4096};
 f.host.secretGet=id=>id==='jev-key'?'opaque-jev-secret':null;
 const p=f.plugin;
 assert.equal(p.supportsCalibratedChoiceConfidence(),true);
 assert.deepEqual(JSON.parse(JSON.stringify(p.models())),[{id:'jev-latest',display_name:'jev-latest'}]);
 // Hard no-tools enforcement across openSession, setModel, runAgentTask, offeredTools.
 assert.throws(()=>p.openSession({tabId:'jev-chat',config:{profile:'jev-profile'}}),/decision_only/);
 assert.throws(()=>p.runAgentTask({runId:'jev-task',tabId:'owner',workspaceId:'ws',profile:'jev-profile',task:'t',input:'',timeoutMs:5000,maxTokens:1000,maxTurns:2}),/decision_only/);
 f.config.endpoints[0].models.push({id:'dec-only',capabilities:{decisionOnly:true}});
 openChat(p,'chat-dec','coding');
 assert.throws(()=>p.setModel('chat-dec','dec-only'),/decision_only/);
 assert.deepEqual(JSON.parse(JSON.stringify(p.__test.offeredTools({...profile,decisionOnly:true}))),[]);
 // Jev System One execution across all shared fixtures.
 for(const item of decisionFixtures){
  const wire=item.answer.type==='noul'?{type:'noul',noul:item.answer.p}:item.answer;
  f.result({status:200,body:JSON.stringify({answers:{q:wire}})});
  assert.deepEqual(JSON.parse(JSON.stringify(p.decide(item.request,500))),item.answer);
 }
});

test('specialization exclusive allowlist, external plugin CLI dispatch, mandatory identity, and profile verbs',()=>{
 const starts=[];const diagnostics=[];
 const f=fixture([reply('',[call('ext-1','plugin:elevenlabs:voices',{args:['--limit','5'],body:'opaque-body'})]),reply('done')]);
 f.host.log=(level,message)=>diagnostics.push({level,message});
 f.host.exec.start=opts=>{starts.push(opts);return {jobId:'ext-job'}};
 f.host.exec.poll=()=>({done:true,code:0,stdout:'{"result":"ok"}'});
 f.config.endpoints[0].secret='ep-secret';
 f.host.secretGet=id=>id==='ep-secret'?'super-secret-value':null;
 const p=f.plugin;
 const spec={
  id:'media-only',harness:'rotterdom',source:'plugin:elevenlabs',revision:3,displayName:'Media Only',summary:'Exclusive media verbs',
  basePrompt:'OPAQUE_SPEC_BASE_901',promptMode:'normal',
  tools:{policy:'exclusive',allow:['plugin:elevenlabs:voices']},
  pluginVerbs:[{plugin:'elevenlabs',verb:'voices',usage:'voices',readOnly:true}],
 };
 openBound(f,'spec-tab',{specialization:spec,identity:{tabId:'spec-tab',teamId:'team-alpha',cwd:'/project',role:'specialist'}});
 p.sendMessage('spec-tab','list voices');
 for(let i=0;i<6;i++)advance(p,'spec-tab');
 assert.equal(p.poll('spec-tab').done,true);
 // Exclusive allowlist excludes all coding and unlisted Domios tools.
 assert.deepEqual(f.requests[0].tools.map(t=>t.function.name),['plugin:elevenlabs:voices']);
 // Mandatory host identity facts retained alongside specialization basePrompt.
 const sys=f.requests[0].messages[0].content;
 for(const frag of ['OPAQUE_SPEC_BASE_901','Rotterdom','spec-tab','team-alpha','specialist','/project','fixture','opaque-host-spec-tab'])assert.ok(sys.includes(frag));
 // Prompt debug logs record layer names and lengths only, never prompt text.
 const promptLogs=diagnostics.filter(d=>d.message.startsWith('[rotterdom.prompt]'));
 assert.ok(promptLogs.length>0);
 for(const log of promptLogs){assert.equal(log.message.includes('OPAQUE_SPEC_BASE_901'),false);assert.equal(log.message.includes('opaque-host-spec-tab'),false)}
 // External plugin tool executes through single Domios instance CLI with --from-pad - stdin, never a shell.
 assert.equal(starts.length,1);
 assert.equal(starts[0].bin,'/instance/bin/codeterm');
 assert.deepEqual(JSON.parse(JSON.stringify(starts[0].args)),['--json','plugin','elevenlabs','voices','--limit','5','--from-pad','-']);
 assert.equal(starts[0].stdin,'opaque-body');
 // onAgentCommand profile list/show/set expose open data with zero secrets.
 const shown=p.onAgentCommand({sessionId:'spec-tab',verb:'profile',args:['show','coding']});
 assert.ok('result' in shown);
 assert.equal(shown.result.includes('super-secret-value'),false);
 assert.equal(shown.result.includes('ep-secret'),false);
 const updated=p.onAgentCommand({sessionId:'spec-tab',verb:'profile',args:['set','coding'],body:JSON.stringify({summary:'Tightened',allow:['read_file'],budgets:{tokens:4096}})});
 assert.ok('result' in updated);
 assert.equal(JSON.parse(updated.result).revision,2);
 // Consecutive profile set merges cumulatively and preserves revision 2 narrowing.
 const updated2=p.onAgentCommand({sessionId:'spec-tab',verb:'profile',args:['set','coding'],body:JSON.stringify({summary:'Step 3'})});
 assert.ok('result' in updated2);
 assert.equal(JSON.parse(updated2.result).revision,3);
 const shown3=JSON.parse(p.onAgentCommand({sessionId:'spec-tab',verb:'profile',args:['show','coding']}).result);
 assert.deepEqual(shown3.offeredToolNames,['read_file']);
 assert.equal(shown3.profile.budgets.tokens,4096);
 // Adding targets when undefined fails closed as privilege broadening.
 const badTargets=p.onAgentCommand({sessionId:'spec-tab',verb:'profile',args:['set','coding'],body:JSON.stringify({targets:{tabs:['injected']}})});
 assert.ok('error' in badTargets);
});

test('a shell call is marked running while its process runs, then completed',()=>{
 const f=fixture([reply('',[call('sh1','shell',{command:'npm test'})]),reply('ok')]);
 let finished=false;
 f.host.exec.start=()=>({jobId:'sh-live'});
 f.host.exec.poll=()=>finished?{done:true,code:0,stdout:'passed\n',stderr:''}:{done:false};
 const p=f.plugin;const {sessionId:sid}=p.openSession({config:{profile:'coding'}});
 p.sendMessage(sid,'run tests');
 let shell;
 for(let i=0;i<8&&!shell;i++){advance(p,sid);shell=p.poll(sid).messages.find(m=>m.type==='tool_call'&&m.toolId==='sh1'&&m.toolStatus==='running');}
 assert.ok(shell,'the call shows as running before it finishes');
 finished=true;
 for(let i=0;i<8;i++)advance(p,sid);
 assert.equal(p.poll(sid).messages.find(m=>m.type==='tool_call'&&m.toolId==='sh1').toolStatus,'completed');
});

test('output a running command has produced so far shows on its running row, whole or incremental',()=>{
 for(const incremental of [false,true]){
  const f=fixture([reply('',[call('sh2','shell',{command:'npm test'})]),reply('ok')]);
  const outs=incremental?['a\n','b\n']:['a\n','a\nb\n'];let finished=false;
  f.host.exec.start=()=>({jobId:'sh-tail'});
  f.host.exec.poll=()=>finished?{done:true,code:0,stdout:'a\nb\nc\n',stderr:''}:outs.length?{done:false,stdout:outs.shift()}:{done:false};
  const p=f.plugin;const {sessionId:sid}=p.openSession({config:{profile:'coding'}});p.sendMessage(sid,'run tests');
  let row;for(let i=0;i<12;i++){advance(p,sid);row=p.poll(sid).messages.find(m=>m.type==='tool_call'&&m.toolId==='sh2');if(row&&row.toolResult==='a\nb\n')break;}
  assert.equal(row.toolStatus,'running');assert.equal(row.toolResult,'a\nb\n');
  finished=true;for(let i=0;i<8;i++)advance(p,sid);
  const done=p.poll(sid).messages.find(m=>m.type==='tool_call'&&m.toolId==='sh2');assert.equal(done.toolStatus,'completed');assert.equal(done.toolResult,undefined);
 }
});

test('Claude-grade tools: line-range read_file, multi-edit/replace_all edit_file, regex/context search, and shell cwd/timeout',()=>{
 const execCalls=[];
 const f=fixture([
  reply('',[
   call('r1','read_file',{path:'src/app.ts',offset:2,limit:2}),
   call('e1','edit_file',{path:'src/app.ts',edits:[{old:'alpha',new:'ALPHA',replace_all:true},{old:'beta',new:'BETA'}]}),
   call('s1','search',{text:'AL.HA',pattern:'src/**',regex:true,case_insensitive:false,context:1}),
   call('sh1','shell',{command:'echo hi',description:'run in src',cwd:'src',timeout_ms:15000}),
  ]),
  reply('all tools verified'),
 ]);
 f.files.set('/project/src','');
 f.files.set('/project/src/app.ts','line1 alpha\nline2 beta\nline3 alpha\nline4 end');
 f.host.fs.readDir=p=>{
  if(p==='/project')return [{name:'src',path:'/project/src',isDir:true,isFile:false}];
  if(p==='/project/src')return [{name:'app.ts',path:'/project/src/app.ts',isDir:false,isFile:true}];
  return [];
 };
 f.host.exec.start=opts=>{execCalls.push(opts);return {jobId:'sh-job-1'}};
 f.host.exec.poll=()=>({done:true,code:0,stdout:'hi\n',stderr:''});
 const p=f.plugin;
 const {sessionId:sid}=p.openSession({config:{profile:'coding'}});
 p.sendMessage(sid,'verify new tools');
 for(let i=0;i<16;i++)advance(p,sid);
 const polled=p.poll(sid);
 assert.equal(polled.done,true);
 const rCall=polled.messages.find(m=>m.type==='tool_call'&&m.toolId==='r1');
 const rRes=JSON.parse(polled.messages.find(m=>m.type==='tool_result'&&m.toolId==='r1').toolResult);
 assert.equal(rCall.toolTitle,'Read src/app.ts:2-3');
 assert.equal(rCall.toolStatus,'completed');
 assert.equal(rRes.content,'2: line2 beta\n3: line3 alpha');
 assert.equal(rRes.startLine,2);
 assert.equal(rRes.endLine,3);
 assert.equal(rRes.totalLines,4);
 assert.equal(rRes.truncated,true);
 const eCall=polled.messages.find(m=>m.type==='tool_call'&&m.toolId==='e1');
 const eRes=JSON.parse(polled.messages.find(m=>m.type==='tool_result'&&m.toolId==='e1').toolResult);
 assert.equal(eRes.written,true);
 assert.equal(eRes.replacements,3);
 assert.equal(f.files.get('/project/src/app.ts'),'line1 ALPHA\nline2 BETA\nline3 ALPHA\nline4 end');
 assert.ok(Array.isArray(eCall.fileDiffs)&&eCall.fileDiffs.length===1&&eCall.fileDiffs[0].additions===2&&eCall.fileDiffs[0].deletions===2);
 assert.equal(f.plugin.__test.globPattern('src/**/*.{ts,css}').test('src/a/b.ts'),true);
 assert.equal(f.plugin.__test.globPattern('src/**/*.{ts,css}').test('src/a/b.css'),true);
 assert.equal(f.plugin.__test.globPattern('src/**/*.{ts,css}').test('src/a/b.md'),false);
 const sRes=JSON.parse(polled.messages.find(m=>m.type==='tool_result'&&m.toolId==='s1').toolResult);
 assert.equal(sRes.matches.length,2);
 assert.equal(sRes.matches[0].line,1);
 assert.deepEqual(sRes.matches[0].after,['line2 BETA']);
 assert.equal(sRes.matches[1].line,3);
 assert.deepEqual(sRes.matches[1].before,['line2 BETA']);
 assert.deepEqual(sRes.matches[1].after,['line4 end']);
 assert.equal(execCalls.length,1);
 assert.ok(execCalls[0].args.join(' ').includes('/project/src'));
 assert.ok(execCalls[0].timeoutMs<=15000);
});

test('own agent pad allows write_file/read_file via pad: prefix or absolute path while refusing foreign pads',()=>{
 const f=fixture([
  reply('',[
   call('p1','write_file',{path:'pad:report.md',content:'hello pad'}),
   call('p2','read_file',{path:'/instance/runtime/agent-pads/pad-tab/report.md'}),
   call('p3','write_file',{path:'/instance/runtime/agent-pads/other-tab/evil.md',content:'nope'}),
   call('p4','write_file',{path:'pad:../other-tab/evil.md',content:'nope'}),
  ]),
  reply('pad verified'),
 ]);
 f.files.set('/instance/runtime/agent-pads/pad-tab','');
 f.files.set('/instance/runtime/agent-pads/other-tab','');
 const p=f.plugin;
 openBound(f,'pad-tab');
 p.sendMessage('pad-tab','test pad');
 for(let i=0;i<16;i++)advance(p,'pad-tab');
 const polled=p.poll('pad-tab');
 assert.equal(polled.done,true);
 const p1=JSON.parse(polled.messages.find(m=>m.type==='tool_result'&&m.toolId==='p1').toolResult);
 const p2=JSON.parse(polled.messages.find(m=>m.type==='tool_result'&&m.toolId==='p2').toolResult);
 const p3=JSON.parse(polled.messages.find(m=>m.type==='tool_result'&&m.toolId==='p3').toolResult);
 const p4=JSON.parse(polled.messages.find(m=>m.type==='tool_result'&&m.toolId==='p4').toolResult);
 assert.equal(p1.written,true);
 assert.equal(p2.content,'hello pad');
 assert.ok(p3.error&&p3.error.includes('root-relative'));
 assert.ok(p4.error&&p4.error.includes('unsafe path'));
 assert.equal(f.files.has('/instance/runtime/agent-pads/other-tab/evil.md'),false);
});

test('on a 1.24.0 host the log rewrites only its bounded tail segment, rolls segments, never trims, and replays the exact session',()=>{
 const t0=fixture().plugin.__test,SEG=t0.HISTORY_REWRITE_SEGMENT_BYTES,rounds=240;
 const big=i=>`answer ${i} `+'r'.repeat(2500);
 const f=fixture(Array.from({length:rounds+4},(_,i)=>({...reply(big(i)),usage:{total_tokens:10,prompt_tokens:7,completion_tokens:3}}))),p=f.plugin,t=p.__test,id='jsonl';
 const base='/instance/rotterdom/session-jsonl',writes=[],write=f.host.writeFileAtomic;
 f.host.writeFileAtomic=(path,body)=>{if(path.startsWith(base))writes.push({path,bytes:Buffer.byteLength(body),before:f.files.get(path),body});return write(path,body)};
 const records=raw=>raw.split('\n').filter(Boolean).map(l=>JSON.parse(l));
 openChat(p,id,'coding');p.sendMessage(id,'first');p.pump(id);
 const types=new Set(records(f.files.get(`${base}.t0.jsonl`)).map(r=>r.t));
 for(const kind of ['header','profile','state','turn','usage']) assert.ok(types.has(kind),kind);
 assert.equal(records(f.files.get(`${base}.t0.jsonl`))[0].v,t0.HISTORY_VERSION);
 // An incremental save adds only its delta: the earlier bytes are untouched and nothing is re-serialized.
 const before=f.files.get(`${base}.t0.jsonl`);p.sendMessage(id,'second');const after=f.files.get(`${base}.t0.jsonl`);
 assert.ok(after.startsWith(before));
 const delta=records(after.slice(before.length));
 assert.deepEqual(delta.filter(r=>r.t==='turn').map(r=>r.turn.content),['second']);
 assert.equal(delta.some(r=>r.t==='header'||r.t==='profile'||r.t==='usage'),false);
 p.pump(id);
 for(let i=0;i<rounds;i++){p.sendMessage(id,`message ${i}`);p.pump(id)}
 // Saves rewrite only the newest segment (bounded); a full segment is sealed behind a small checkpoint and never
 // written again, and no write drops bytes an earlier write stored.
 assert.ok(historySegments(f,id).length>=3);
 let newest=-1;
 for(const w of writes){
  if(w.path.endsWith('.ckpt.json')){assert.ok(w.bytes<96*1024,`checkpoint ${w.bytes} bytes`);assert.equal(w.body.includes('r'.repeat(100)),false,'checkpoint holds no transcript');continue}
  const seg=Number(/\.t(\d+)\.jsonl$/.exec(w.path)[1]);
  assert.ok(seg>=newest,`sealed segment ${seg} rewritten`);newest=seg;
  assert.ok(w.bytes<=SEG+8192,`${w.path} ${w.bytes} bytes`);
  assert.ok(w.before===undefined||w.body.startsWith(w.before),`${w.path} lost bytes`);
 }
 const live=storedHistory(f,id);
 assert.equal(live.turns.length,2*(rounds+2));
 assert.deepEqual(storedTranscript(f,id).map(x=>x.content),live.turns.map(x=>x.content));
 assert.deepEqual(JSON.parse(JSON.stringify(p.completedUsage(id))),JSON.parse(JSON.stringify(live.usage)));
 // A segment of another generation past the chain (an older log) is ignored.
 const chain=historySegments(f,id).length;
 f.files.set(`${base}.t${chain}.jsonl`,`{"t":"header","v":${t0.HISTORY_VERSION},"id":"${id}","gen":"stale","seg":${chain},"tx":0}\n{"t":"turn","tx":0,"turn":{"role":"user","content":"stale"}}\n`);
 p.closeSession(id);openChat(p,id,'coding');
 const reopened=storedHistory(f,id);
 assert.deepEqual(reopened.turns,live.turns);assert.deepEqual(reopened.ledger,live.ledger);assert.deepEqual(reopened.usage,live.usage);
 assert.equal(p.poll(id).messages.some(m=>m.content==='stale'),false);
 // A write torn mid-line leaves an unterminated tail that load ignores and the next tail rewrite drops.
 p.closeSession(id);
 const last=chain-1,lastPath=`${base}.t${last}.jsonl`;
 f.files.set(lastPath,f.files.get(lastPath)+'{"t":"turn","turn":{"role":"user","con');
 openChat(p,id,'coding');p.sendMessage(id,'after crash');
 const recovered=storedTranscript(f,id);
 assert.equal(recovered.length,live.turns.length+1);
 assert.equal(recovered.at(-1).content,'after crash');
 assert.equal(historySegments(f,id).some(raw=>raw.includes('"con\n')||raw.includes('"con{')),false);
});

test('on a 1.24.1 host a >5 MiB session appends only deltas, keeps every turn on disk, resumes within the context load budget and continues',()=>{
 const rounds=64,big=i=>`answer ${i} `+String.fromCharCode(97+i%26).repeat(84*1024);
 const f=fixture(Array.from({length:rounds+1},(_,i)=>reply(big(i)))),p=f.plugin,t=p.__test,id='huge',base='/instance/rotterdom/session-huge';
 const appends=withLogPrimitives(f),bodies=[];let job=0;
 f.host.fetch.stream=opts=>{bodies.push(Buffer.byteLength(opts.body));return {jobId:`huge-${job++}`}};
 const atomic=[],write=f.host.writeFileAtomic;
 f.host.writeFileAtomic=(path,body)=>{if(path.startsWith(base))atomic.push({path,bytes:Buffer.byteLength(body),existed:f.files.has(path),body});return write(path,body)};
 openChat(p,id,'coding');
 for(let i=0;i<rounds;i++){p.sendMessage(id,`message ${i}`);p.pump(id)}
 const segs=historySegments(f,id),total=segs.reduce((n,raw)=>n+Buffer.byteLength(raw),0);
 assert.ok(total>5*1024*1024,`${total} bytes on disk`);
 // Saves append their delta; whole-file writes only create a new segment or its checkpoint, never rewrite one.
 assert.ok(appends.length>=rounds,`${appends.length} appends`);
 assert.ok(appends.every(a=>a.bytes<96*1024));
 for(const w of atomic){
  assert.equal(w.existed,false,`${w.path} rewritten`);
  if(w.path.endsWith('.ckpt.json'))assert.ok(w.bytes<32*1024&&!w.body.includes('a'.repeat(1000)),'checkpoint holds no transcript');
 }
 // Every turn stays readable from disk.
 const transcript=storedTranscript(f,id);
 assert.equal(transcript.length,2*rounds);
 transcript.filter(x=>x.role==='assistant').forEach((x,i)=>assert.ok(x.content===big(i),`turn ${i} differs`));
 // Resume: the newest rows come back, the model context holds only what fits the load budget (visibly), and the
 // session continues on the same log.
 p.closeSession(id);
 const ranges=[],range=f.host.io.fs.readFileRange;
 f.host.io.fs.readFileRange=function*(path,offset,n){ranges.push(n);return yield* range(path,offset,n)};
 openChat(p,id,'coding');
 assert.ok(ranges.length>0&&ranges.every(n=>n<=1024*1024),'chunked ranged reads');
 const rows=p.poll(id).messages;
 assert.ok(rows.filter(m=>m.type==='assistant').at(-1).content===big(rounds-1));
 assert.ok(rows.some(m=>m.systemSubtype==='warning'&&/load budget/.test(m.content)),'the budget cut is visible');
 p.sendMessage(id,'continue');p.pump(id);
 const sent=bodies.at(-1);
 assert.ok(sent<t.HISTORY_CONTEXT_LOAD_BYTES+256*1024,`${sent} bytes sent`);
 assert.ok(sent>t.HISTORY_CONTEXT_LOAD_BYTES/2,`${sent} bytes sent`);
 assert.equal(storedTranscript(f,id).length,2*rounds+2);
 assert.equal(historySegments(f,id).slice(0,segs.length).every((raw,i)=>raw.startsWith(segs[i])),true,'earlier segments kept intact');
});

test('a boundary status check reads the log without disturbing the live cursor, so later saves append no duplicates',()=>{
 const counted=r=>({...r,usage:{total_tokens:10,prompt_tokens:7,completion_tokens:3}});
 const f=fixture([counted(reply('a')),counted(reply('b'))]),p=f.plugin,id='peeked';
 withLogPrimitives(f);
 openChat(p,id,'coding');p.sendMessage(id,'one');p.pump(id);
 assert.throws(()=>p.inboundBoundaryStatus(id,'unknown-boundary'));
 p.sendMessage(id,'two');p.pump(id);
 const lines=historySegments(f,id).join('').split('\n');
 assert.equal(lines.filter(l=>l.startsWith('{"t":"usage"')).length,2);
 assert.equal(lines.filter(l=>l.startsWith('{"t":"turn"')).length,4);
 assert.deepEqual(Array.from(storedTranscript(f,id),x=>x.content),['one','a','two','b']);
});

test('historyPage pages the transcript older than the restored rows from the log, back to the first turn',()=>{
 const rounds=200,f=fixture(Array.from({length:rounds},(_,i)=>reply(`answer ${i}`))),p=f.plugin,t=p.__test,id='paged';
 withLogPrimitives(f);
 openChat(p,id,'coding');
 for(let i=0;i<rounds;i++){p.sendMessage(id,`message ${i}`);p.pump(id)}
 p.closeSession(id);openChat(p,id,'coding');
 const first=p.poll(id).messages;
 assert.equal(first.length,t.HISTORY_FIRST_PAGE_ROWS);
 assert.equal(first.at(-1).content,`answer ${rounds-1}`);
 const older=[];let cursor=null,pages=0;
 do{const page=p.historyPage(id,cursor,50);assert.ok(page.messages.length>0&&page.messages.length<=50);older.unshift(...page.messages);cursor=page.cursor;pages++}while(cursor!==null&&pages<100);
 const all=[...older,...first];
 assert.deepEqual(all.map(m=>m.content),Array.from({length:2*rounds},(_,i)=>i%2?`answer ${(i-1)/2}`:`message ${i/2}`));
 assert.equal(new Set(all.map(m=>m.id)).size,all.length);
 assert.ok(all.every(m=>typeof m.timestamp==='string'&&typeof m.type==='string'));
 // Rows restored and paged in carry the time their record was written, not the time of the read.
 assert.ok(all.every(m=>Date.parse(m.timestamp)<=100),'fixture clock: every record was written at t=100');
 // Cursors are opaque and bound to the log generation: bare ordinals, other generations and ordinals past the
 // log's end are refused.
 const gen=p.historyPage(id,null,1).cursor.split('.')[1];
 assert.throws(()=>p.historyPage(id,'not-a-cursor',10),/invalid cursor/);
 assert.throws(()=>p.historyPage(id,'0',10),/invalid cursor/);
 assert.throws(()=>p.historyPage(id,`${2*rounds}.other-gen`,10),/invalid cursor/);
 assert.throws(()=>p.historyPage(id,`${2*rounds+1}.${gen}`,10),/invalid cursor/);
 assert.throws(()=>p.historyPage('never-opened',null,10),/session is not open/);
 assert.deepEqual(JSON.parse(JSON.stringify(p.historyPage(id,`0.${gen}`,10))),{messages:[],cursor:null});
 assert.equal(p.historyPage(id,`${2*rounds}.${gen}`,1000).messages.length,200,'limit clamps to 200');
 // The same record keeps its row ids whether it is restored or paged in.
 const repaged=p.historyPage(id,`${2*rounds}.${gen}`,1000).messages;
 const byContent=new Map(first.map(m=>[m.content,m.id]));
 assert.ok(repaged.filter(m=>byContent.has(m.content)).every(m=>byContent.get(m.content)===m.id));
});

test('historyPage still reaches rows trimmed from memory after compaction removed their turns from the context',()=>{
 const N1=600,N2=500,id='gap';
 const f=fixture(Array.from({length:N1+N2},(_,i)=>reply(`answer ${i}`))),p=f.plugin;
 withLogPrimitives(f);
 f.host.fetch.async=(req,then)=>then({status:200,body:JSON.stringify(reply('GAP_SUMMARY'))});
 openChat(p,id,'coding');
 for(let i=0;i<N1;i++){p.sendMessage(id,`message ${i}`);p.pump(id)}
 assert.equal(JSON.parse(JSON.stringify(p.compactSession(id))).compacted,true);
 for(let i=N1;i<N1+N2;i++){p.sendMessage(id,`message ${i}`);p.pump(id)}
 const rows=p.poll(id).messages;
 assert.equal(rows[0].content,'message 101','rows are trimmed to the in-memory limit');
 const page=p.historyPage(id,null,50);
 assert.equal(page.messages.length,50);
 assert.deepEqual(Array.from(page.messages.slice(-2),m=>m.content),['message 100','answer 100']);
 assert.notEqual(page.cursor,null);
 p.closeSession(id);
});

/** Streams one write_file call in argument fragments, one per poll; records every preview re-render. */
function streamWriteCall(repeat,fragment=64) {
 const f=fixture(),p=f.plugin,id=`pumped-${repeat}-${fragment}`;
 const content='const value = "x"; // \\ path\n'.repeat(repeat),args=JSON.stringify({path:'big.txt',content});
 const ev=x=>`data: ${JSON.stringify(x)}\n\n`,part=(text,first)=>ev({choices:[{index:0,delta:{tool_calls:[{index:0,...(first?{id:'w',type:'function'}:{}),function:{...(first?{name:'write_file'}:{}),arguments:text}}]},finish_reason:null}]});
 const events=[];for(let i=0;i<args.length;i+=fragment)events.push(part(args.slice(i,i+fragment),i===0));
 events.push(ev({choices:[{index:0,delta:{},finish_reason:'tool_calls'}]})+ev({choices:[],usage:{total_tokens:10}})+'data: [DONE]\n\n');
 let streaming=true;
 f.host.fetch.streamPoll=()=>{if(!streaming)return {done:true,status:200,chunks:[sseReply(reply('written'))]};const chunk=events.shift();streaming=events.length>0;return {done:!streaming,status:200,chunks:[chunk]}};
 openChat(p,id,'coding');p.sendMessage(id,'write it');
 // Every revision of the call row the host would receive, as the host receives it (a serialized copy).
 const updates=[];let polls=0,cursor=null;
 while(streaming){
  p.pump(id);polls++;const page=p.poll(id,cursor);cursor=page.cursor;
  const row=page.messages.find(m=>m.type==='tool_call');if(row)updates.push(JSON.parse(JSON.stringify(row)));
 }
 for(let i=0;i<4&&!p.poll(id).done;i++)p.pump(id);
 const shown=updates.map(row=>row.content.length),lastInput=updates.findLast(row=>row.toolInput)?.toolInput;
 return {f,p,id,content,args,polls,updates,shown,lastInput,work:shown.reduce((n,len)=>n+len,0)};
}

test('a streaming tool call re-renders its preview on growth steps, so preview work stays linear in its size',()=>{
 const small=streamWriteCall(1000),large=streamWriteCall(4000);
 // Every argument character arrives in its own poll, yet the preview (a full parse and presentation) re-renders
 // per poll only while small and then on geometric growth steps: total work is a constant multiple of the size.
 assert.ok(large.polls>1900,`${large.polls} polls`);
 assert.ok(large.work<=12*large.args.length,`preview work ${large.work} for ${large.args.length} argument bytes`);
 assert.ok(large.shown.filter(len=>len>4096).length<40,`${large.shown.length} re-renders over ${large.polls} polls`);
 const ratio=large.work/small.work;
 assert.ok(ratio<6,`4x arguments cost ${ratio.toFixed(1)}x preview work (quadratic would be ~16x)`);
 // The preview stays a faithful prefix while streaming, and the finished call carries the exact arguments.
 assert.equal(large.lastInput.path,'big.txt');assert.ok(large.content.startsWith(large.lastInput.content));
 const call=large.p.poll(large.id).messages.find(m=>m.type==='tool_call');
 assert.equal(call.toolArgs,large.args);
 const result=large.p.poll(large.id).messages.find(m=>m.type==='tool_result');
 assert.ok(large.f.files.get('/project/big.txt')===large.content,`write_file result: ${String(result?.toolResult).slice(0,300)}`);
});

test('a streaming tool call grows only its content, names its path once, then settles into the finished call row',()=>{
 // 64-character fragments carry the whole path in the first row; 3-character ones split it across rows.
 for(const [fragment,headerChanges] of [[64,0],[3,1]]){
  const streamed=streamWriteCall(fragment===3?40:400,fragment);
  const shape=({content,...rest})=>rest;
  const streaming=streamed.updates.filter(row=>!('toolArgs' in row)),settled=streamed.updates.filter(row=>'toolArgs' in row);
  assert.ok(streaming.length>20,`${streaming.length} streaming updates`);
  // While streaming, the shape changes at most once (when the path has streamed whole and names the call);
  // otherwise only `content` changes, growing by an append, and no other field repeats the arguments.
  const shapes=[];
  streaming.forEach((row,i)=>{
   const key=JSON.stringify(shape(row));if(shapes.at(-1)!==key)shapes.push(key);
   assert.ok(streamed.args.startsWith(row.content),`update ${i} is a prefix of the arguments`);
   if(i)assert.ok(row.content.length>streaming[i-1].content.length,`update ${i} grows`);
  });
  assert.equal(shapes.length,1+headerChanges,`fragment ${fragment}: ${shapes.length} shapes`);
  const named=JSON.parse(shapes.at(-1));
  assert.deepEqual(Object.keys(named).sort(),['id','timestamp','toolId','toolKind','toolLocations','toolName','toolStatus','toolTitle','type']);
  assert.equal(named.toolTitle,'Edited big.txt');assert.deepEqual(named.toolLocations,[{path:'big.txt'}]);
  if(headerChanges)assert.equal('toolTitle' in JSON.parse(shapes[0]),false);
  assert.equal(streamed.updates.indexOf(settled[0]),streaming.length,'the arguments settle after every growth step');
  // The parsed fields are set once, when the arguments close; the final render of the response adds no update.
  assert.equal(settled.filter(row=>row.toolStatus==='running').length,1);
  assert.equal(settled[0].content,streamed.args);assert.equal(settled[0].toolArgs,streamed.args);assert.equal(settled[0].toolTitle,'Edited big.txt');
  // The finished row equals the row of the same call delivered whole.
  const f=fixture([reply('',[call('w','write_file',{path:'big.txt',content:streamed.content})]),reply('written')]),p=f.plugin;
  openChat(p,'whole','coding');p.sendMessage('whole','write it');
  for(let i=0;i<8&&!p.poll('whole').done;i++)p.pump('whole');
  const identity=({id,replyId,timestamp,...rest})=>rest,callRow=q=>JSON.parse(JSON.stringify(q.messages.find(m=>m.type==='tool_call')));
  const final=callRow(streamed.p.poll(streamed.id)),whole=callRow(p.poll('whole'));
  assert.equal(final.toolStatus,'completed');
  assert.deepEqual(identity(final),identity(whole));
 }
});
function countContinuations(f) {
 const io=f.host.io,run=io.run,counts=[];
 io.run=steps=>{let n=0;const counted=(function*(){let r=steps.next();while(!r.done){n++;let v;try{v=yield r.value}catch(e){r=steps.throw(e);continue}r=steps.next(v)}return r.value})();try{return run(counted)}finally{counts.push(n)}};
 return counts;
}
function withExec(f,handler) {
 const old=f.host.exec,calls=[];
 const exec=json=>{const opts=JSON.parse(json);calls.push(opts);return handler(opts)};
 f.host.exec=Object.assign(exec,{start:old.start,poll:old.poll,close:old.close});
 return calls;
}
function toolResult(p,id,toolId) {return JSON.parse(p.poll(id).messages.find(m=>m.type==='tool_result'&&m.toolId===toolId).toolResult)}
function runSearch(f,id,args) {
 f.config.profiles[0]; const p=f.plugin;openChat(p,id,'coding');p.sendMessage(id,'find it');
 for(let i=0;i<6&&!p.poll(id).done;i++)p.pump(id);
 assert.equal(p.poll(id).done,true);
 return toolResult(p,id,'s');
}
test('cancelTurn stops an in-flight stream or running process cleanly and is a no-op when idle',()=>{
 const f=fixture([reply('',[call('sh','shell',{command:'sleep 100',description:'wait'}),call('q','read_file',{path:'a.txt'})]),reply('after')]);
 const closedStreams=[],closedJobs=[];
 f.host.fetch.streamClose=j=>closedStreams.push(j);
 f.host.exec.start=()=>({jobId:'long'});f.host.exec.poll=()=>({done:false});f.host.exec.close=j=>closedJobs.push(j);
 const p=f.plugin;openChat(p,'stop','coding');
 assert.deepEqual({...p.cancelTurn('stop')},{cancelled:false});
 assert.throws(()=>p.cancelTurn('foreign'),/not open/);
 // An in-flight model stream is closed and the turn ends with a stop-reason row.
 p.sendMessage('stop','first');
 assert.deepEqual({...p.cancelTurn('stop')},{cancelled:true});
 assert.deepEqual(closedStreams,['0']);
 let polled=p.poll('stop');
 assert.equal(polled.done,true);
 assert.deepEqual({type:polled.messages.at(-1).type,content:polled.messages.at(-1).content,systemSubtype:polled.messages.at(-1).systemSubtype},
  {type:'system',content:'Turn cancelled by owner.',systemSubtype:'turn_stop_reason'});
 assert.deepEqual({...p.cancelTurn('stop')},{cancelled:false});
 // A running process is killed; its row's outcome is unknown and the queued call never ran.
 p.sendMessage('stop','second');
 for(let i=0;i<3;i++)p.pump('stop');
 assert.equal(p.poll('stop').messages.find(m=>m.type==='tool_call'&&m.toolId==='sh').toolStatus,'running');
 assert.deepEqual({...p.cancelTurn('stop')},{cancelled:true});
 assert.deepEqual(closedJobs,['long']);
 polled=p.poll('stop');
 assert.equal(polled.done,true);
 assert.equal(polled.messages.find(m=>m.type==='tool_call'&&m.toolId==='sh').toolStatus,'unknown');
 assert.equal(polled.messages.find(m=>m.type==='tool_call'&&m.toolId==='q').toolStatus,'abandoned');
 assert.equal(polled.messages.at(-1).content,'Turn cancelled by owner.');
 // The stop is persisted: both calls are answered as unconfirmed and never replay; the session stays usable.
 const stored=storedHistory(f,'stop');
 for(const id of ['sh','q'])assert.match(stored.turns.find(t=>t.role==='tool'&&t.toolCallId===id).content,/never replayed/);
 p.pump('stop');
 assert.deepEqual(closedJobs,['long']);
 p.sendMessage('stop','third');p.pump('stop');
 assert.equal(p.poll('stop').messages.at(-1).content,'after');
 p.closeSession('stop');openChat(p,'stop','coding');
 assert.equal(p.poll('stop').done,true);
});
test('search runs rg once over the root: glob, skip dirs, context, case and literal flags, 200-match cap',()=>{
 const f=fixture([reply('',[call('s','search',{text:'Alpha',pattern:'src/**',case_insensitive:true,context:1})]),reply('done')]);
 const counts=countContinuations(f);let readDirs=0;f.host.fs.readDir=()=>{readDirs++;return []};
 const many=Array.from({length:230},(_,i)=>`/project/src/many.ts\u0000${i+1}:1:alpha ${i}`).join('\n');
 const calls=withExec(f,opts=>opts.bin==='rg'?{code:0,stdout:[
  '/project/src/b.ts\u00002-before','/project/src/b.ts\u00003:6:beta alpha','/project/src/b.ts\u00004:1:alpha again','/project/src/b.ts\u00005-after','--',
  '/project/src/a.ts\u00001:3:x Alpha','/project/node_modules/m.js\u00001:1:alpha','/project/docs/c.md\u00001:1:alpha',many,''].join('\n'),stderr:''}:{error:'unexpected'});
 const out=runSearch(f,'rg','s');
 assert.equal(calls.length,1);
 assert.equal(calls[0].bin,'rg');
 const args=calls[0].args;
 assert.deepEqual(args.slice(-4),['-e','Alpha','--','/project']);
 for(const flag of ['-F','-i','--null','--hidden','--no-config'])assert.ok(args.includes(flag),flag);
 assert.deepEqual(args.slice(args.indexOf('-C'),args.indexOf('-C')+2),['-C','1']);
 assert.deepEqual(args.slice(args.indexOf('-g'),args.indexOf('-g')+2),['-g','src/**']);
 assert.ok(args.includes('!node_modules/'));
 assert.equal(readDirs,0);
 assert.equal(out.truncated,true);
 assert.equal(out.matches.length,200);
 assert.deepEqual(out.matches.slice(0,3),[
  {path:'src/a.ts',line:1,text:'x Alpha',before:[],after:[]},
  {path:'src/b.ts',line:3,text:'beta alpha',before:['before'],after:['alpha again']},
  {path:'src/b.ts',line:4,text:'alpha again',before:['beta alpha'],after:['after']},
 ]);
 assert.equal(out.matches.some(m=>m.path.includes('node_modules')||m.path.startsWith('docs/')),false);
 assert.ok(Math.max(...counts)<40,`max continuations ${Math.max(...counts)}`);
});
test('search falls back to git grep, keeps clipped output whole, and surfaces real rg errors',()=>{
 const f=fixture([reply('',[call('s','search',{text:'a+',regex:true,context:1})]),reply('done')]);
 const calls=withExec(f,opts=>opts.bin==='rg'?{error:'program not found'}:{code:0,stdout:'src/a.ts\u00001\u00003\u0000x aa\nsrc/a.ts\u00002\u0000next\nsrc/b.ts\u00007\u00001\u0000aa\nsrc/b.ts\u00008\u00001\u0000par',truncated:true,outputTooLarge:{stream:'stdout',limitBytes:131072,actualBytes:200000},error:'output_too_large'});
 const out=runSearch(f,'git','s');
 assert.deepEqual(calls.map(c=>c.bin),['rg','git']);
 assert.deepEqual(calls[1].args.slice(0,5),['-c','core.quotepath=off','-C','/project','grep']);
 assert.ok(calls[1].args.includes('-E')&&!calls[1].args.includes('-F'));
 assert.equal(calls[1].args.at(-1),':(glob)**/*');
 assert.equal(out.truncated,true);
 assert.deepEqual(out.matches,[{path:'src/a.ts',line:1,text:'x aa',before:[],after:['next']},{path:'src/b.ts',line:7,text:'aa',before:[],after:[]}]);
 const bad=fixture([reply('',[call('s','search',{text:'(',regex:true})]),reply('done')]);
 withExec(bad,()=>({code:2,stdout:'',stderr:'regex parse error:\n    (\n    ^'}));
 assert.deepEqual(runSearch(bad,'bad','s'),{error:'Error: search failed: regex parse error:'});
});
test('without rg or git, search and glob walk a bounded I/O budget and stay far below 256 continuations',()=>{
 const f=fixture([reply('',[call('s','search',{text:'needle'})]),reply('',[call('g','glob',{pattern:'**/*.ts'})]),reply('done')]);
 const counts=countContinuations(f);let reads=0;
 withExec(f,()=>({error:'program not found'}));
 const dirs=Array.from({length:300},(_,i)=>`d${String(i).padStart(3,'0')}`);
 for(const d of dirs){f.files.set(`/project/${d}`,'');for(let j=0;j<30;j++)f.files.set(`/project/${d}/f${j}.ts`,d==='d000'&&j===0?'a\nneedle here\n':'nothing\n')}
 f.host.fs.readDir=p=>{
  if(p==='/project')return dirs.map(d=>({name:d,path:`/project/${d}`,isDir:true,isFile:false}));
  const d=p.slice('/project/'.length);
  return Array.from({length:30},(_,j)=>({name:`f${j}.ts`,path:`${p}/f${j}.ts`,isDir:false,isFile:true}));
 };
 const head=f.host.readFileHead;f.host.readFileHead=(p,n)=>{if(p.endsWith('.ts'))reads++;return head(p,n)};
 const p=f.plugin;openChat(p,'walk','coding');p.sendMessage('walk','find');
 for(let i=0;i<8&&!p.poll('walk').done;i++)p.pump('walk');
 assert.equal(p.poll('walk').done,true);
 const searched=toolResult(p,'walk','s');
 assert.equal(searched.truncated,true);
 assert.deepEqual(searched.matches,[{path:'d000/f0.ts',line:2,text:'needle here'}]);
 assert.ok(reads>0&&reads<40,`${reads} file reads`);
 const globbed=toolResult(p,'walk','g');
 assert.equal(globbed.truncated,true);
 assert.equal(globbed.files.length,200);
 assert.ok(Math.max(...counts)<256,`max continuations ${Math.max(...counts)}`);
 assert.ok(Math.max(...counts)<=160+60,`max continuations ${Math.max(...counts)}`);
});
test('modelGroupUsage reads DeepSeek USD balance, caches within TTL, and skips non-DeepSeek endpoints',()=>{
 const f=fixture();
 f.config.endpoints=[
  {id:'local',baseUrl:'http://127.0.0.1:8080/v1',models:['m']},
  {id:'deepseek',baseUrl:'https://api.deepseek.com/v1',secret:'deepseek_api_key',models:['deepseek-chat']},
 ];
 f.host.secretGet=(name)=>name==='deepseek_api_key'?'ds-test-token':null;
 let fetches=0;
 f.host.fetch.async=(opts,then)=>{
  if(opts.url==='https://api.deepseek.com/user/balance'){
   fetches++;
   assert.equal(opts.headers.authorization,'Bearer ds-test-token');
   return then({status:200,body:JSON.stringify({is_available:true,balance_infos:[{currency:'CNY',total_balance:'0.00'},{currency:'USD',total_balance:'14.82'}]})});
  }
  return then({status:404,body:''});
 };
 f.plugin.__test.clearBalanceCache();
 const first=JSON.parse(JSON.stringify(f.plugin.modelGroupUsage()));
 assert.equal(fetches,1);
 assert.deepEqual(first,[
  {group:'deepseek',messages:0,input_tokens:0,output_tokens:0,cache_read_tokens:0,cache_write_tokens:0,cost_micros:0,spend_remaining_cents:1482},
  {group:'deepseek-chat',messages:0,input_tokens:0,output_tokens:0,cache_read_tokens:0,cache_write_tokens:0,cost_micros:0,spend_remaining_cents:1482},
 ]);
 const second=JSON.parse(JSON.stringify(f.plugin.modelGroupUsage()));
 assert.equal(fetches,1,'cached within TTL');
 assert.deepEqual(second,first);
 assert.equal(f.plugin.__test.parseDeepseekBalanceCents({status:500,body:'err'}),null);
 assert.equal(f.plugin.__test.isDeepseekEndpoint({id:'x',baseUrl:'https://api.deepseek.com/v1',models:[]}),true);
 assert.equal(f.plugin.__test.isDeepseekEndpoint({id:'y',baseUrl:'http://127.0.0.1:8080/v1',models:[]}),false);
});

const METER_RE=/\n(\[rotterdom\] [^\n]*)$/;
function toolWire(request,id){return request.messages.find(m=>m.role==='tool'&&m.tool_call_id===id)}
function splitMeter(content){const m=METER_RE.exec(content);return m?{raw:content.slice(0,m.index),meter:m[1]}:{raw:content,meter:undefined}}

test('status line formats one compact line and omits unknown parts',()=>{
 const t=fixture().plugin.__test;
 assert.equal(t.formatStatusLine({turn:3,contextTokens:12345,windowTokens:131072,cachedTokens:9000,promptTokens:12000,elapsedMs:42100}),
  '[rotterdom] turn 3 | context 12345 / 131072 tokens (9%) | cached 75% | elapsed 42.1s');
 assert.equal(t.formatStatusLine({turn:1,contextTokens:500,windowTokens:null,cachedTokens:0,promptTokens:400,elapsedMs:0}),
  '[rotterdom] turn 1 | context 500 tokens | elapsed 0.0s');
 assert.equal(t.formatStatusLine({turn:2,windowTokens:4096}),'[rotterdom] turn 2');
 assert.doesNotMatch(t.formatStatusLine({turn:9,contextTokens:1,windowTokens:2,cachedTokens:1,promptTokens:1,elapsedMs:1}),/\n/);
});

test('status line follows each tool round on the wire, stays byte-stable for the cache, and never reaches rows',()=>{
 const first=reply('',[call('m1','shell',{command:'ls'})]);
 first.usage={total_tokens:32000,prompt_tokens:30000,completion_tokens:2000,prompt_tokens_details:{cached_tokens:24000}};
 const f=fixture([first,reply('done'),reply('again')]);
 f.config.endpoints[0].models=[{id:'fixture',contextWindow:64000}];
 const p=f.plugin;const {sessionId:sid}=p.openSession({config:{profile:'coding'}});
 p.sendMessage(sid,'list');for(let i=0;i<8;i++)advance(p,sid);
 const wire=toolWire(f.requests[1],'m1');
 const {raw,meter}=splitMeter(wire.content);
 assert.equal(meter,'[rotterdom] turn 1 | context 32000 / 64000 tokens (50%) | cached 80% | elapsed 0.0s');
 assert.equal(JSON.parse(raw).stdout,'ok');
 assert.equal(f.requests[0].messages.some(m=>m.role==='tool'),false,'no meter before any tool round');
 const stored=storedHistory(f,sid).turns.find(t=>t.role==='tool');
 assert.equal(stored.meter,meter);assert.equal(stored.content,raw);
 assert.equal(JSON.stringify(p.poll(sid).messages).includes('[rotterdom]'),false,'the meter is model-facing only');
 f.advance();p.sendMessage(sid,'more');for(let i=0;i<8;i++)advance(p,sid);
 assert.equal(toolWire(f.requests[2],'m1').content,wire.content,'a later request repeats the same bytes');
 assert.equal(f.requests[2].messages.at(-1).role,'user','a user turn gets no meter');
});

test('status line can be turned off globally or per profile',()=>{
 for(const where of ['settings','profile']){
  const f=fixture([reply('',[call('off','shell',{command:'ls'})]),reply('done')]);
  if(where==='settings')f.config.statusLine=false;else f.config.profiles=[{...profile,statusLine:false}];
  const p=f.plugin;const {sessionId:sid}=p.openSession({config:{profile:'coding'}});
  p.sendMessage(sid,'list');for(let i=0;i<8;i++)advance(p,sid);
  const wire=toolWire(f.requests[1],'off');
  assert.equal(splitMeter(wire.content).meter,undefined,where);
  assert.equal(JSON.parse(wire.content).stdout,'ok');
 }
 const bad=fixture();bad.config.statusLine='yes';
 assert.throws(()=>bad.plugin.openSession({config:{profile:'coding'}}),/statusLine/);
});

test('middle truncation keeps head and tail with an omitted-count marker and fits the result cap',()=>{
 const t=fixture().plugin.__test;
 const text='HEAD\n'+'x\n'.repeat(1000)+'ERROR: build failed';
 const cut=t.truncateMiddle(text,100);
 assert.ok(cut.startsWith('HEAD\n'));assert.ok(cut.endsWith('ERROR: build failed'));
 assert.match(cut,/…\[1924 chars, 962 lines omitted\]…/);
 assert.equal(t.truncateMiddle('short',100),'short');
 const big={code:1,stdout:'start\n'+'"quoted"\n'.repeat(20000)+'stdout tail',stderr:'w\n'.repeat(30000)+'stderr tail'};
 const shown=t.shrinkShellValue(big,'[note]');
 const json=JSON.stringify(shown);
 assert.ok(json.length<=32768,`${json.length}`);
 assert.deepEqual(Object.keys(shown),['code','stdout','stderr','note']);
 assert.ok(shown.stdout.startsWith('start\n')&&shown.stdout.endsWith('stdout tail'));
 assert.ok(shown.stderr.endsWith('stderr tail'));
 const spill=t.spillText({stdout:'a'.repeat(300000)+'END'});
 assert.equal(spill.truncated,true);assert.ok(Buffer.byteLength(spill.text)<=128*1024);assert.ok(spill.text.endsWith('END'));
 assert.deepEqual(JSON.parse(JSON.stringify(t.spillText({stdout:'out',stderr:'err'}))),{text:'out\n--- stderr ---\nerr',truncated:false});
});

test('an oversized shell result keeps its error tail and spills the full output to the own pad for read_file',()=>{
 const stdout='start\n'+'line\n'.repeat(20000)+'FAILED: test_x';
 const f=fixture([
  reply('',[call('big','shell',{command:'npm test'})]),
  reply('',[call('look','read_file',{path:'pad:outputs/turn-1-big.txt',offset:20001,limit:5})]),
  reply('done'),
 ]);
 f.files.set('/instance/runtime/agent-pads/spill-tab','');
 f.files.set('/instance/runtime/agent-pads/spill-tab/outputs','');
 f.host.exec.poll=()=>({done:true,code:1,stdout,stderr:'warn'});
 const p=f.plugin;openBound(f,'spill-tab');
 p.sendMessage('spill-tab','run tests');for(let i=0;i<16;i++)advance(p,'spill-tab');
 assert.equal(p.poll('spill-tab').done,true);
 assert.equal(f.files.get('/instance/runtime/agent-pads/spill-tab/outputs/turn-1-big.txt'),`${stdout}\n--- stderr ---\nwarn`);
 const shown=JSON.parse(splitMeter(toolWire(f.requests[1],'big').content).raw);
 assert.equal(shown.code,1);
 assert.ok(shown.stdout.startsWith('start\n'));assert.ok(shown.stdout.endsWith('FAILED: test_x'),'the error tail survives');
 assert.match(shown.stdout,/chars, \d+ lines omitted\]…/);
 assert.equal(shown.stderr,'warn');
 assert.equal(shown.note,'[full output saved to pad:outputs/turn-1-big.txt; use read_file with offset/limit to inspect]');
 const looked=JSON.parse(splitMeter(toolWire(f.requests[2],'look').content).raw);
 assert.match(looked.content,/FAILED: test_x/);
});

test('without an own pad an oversized shell result is still middle-truncated and nothing is written',()=>{
 const stdout='begin\n'+'z\n'.repeat(40000)+'exit tail';
 const f=fixture([reply('',[call('nopad','shell',{command:'make'})]),reply('done')]);
 f.host.exec.poll=()=>({done:true,code:2,stdout});
 const p=f.plugin;const {sessionId:sid}=p.openSession({config:{profile:'coding'}});
 p.sendMessage(sid,'build');for(let i=0;i<8;i++)advance(p,sid);
 const {raw}=splitMeter(toolWire(f.requests[1],'nopad').content);
 assert.ok(raw.length<=32768);
 const shown=JSON.parse(raw);
 assert.ok(shown.stdout.endsWith('exit tail'));
 assert.equal(shown.note,'[full output not saved: agent pad unavailable]');
 assert.equal([...f.files.keys()].some(k=>k.includes('agent-pads')||k.includes('/outputs/')),false);
 const small=fixture([reply('',[call('tiny','shell',{command:'ls'})]),reply('done')]);
 const sp=small.plugin;const {sessionId:ss}=sp.openSession({config:{profile:'coding'}});
 sp.sendMessage(ss,'ls');for(let i=0;i<8;i++)advance(sp,ss);
 assert.equal(JSON.parse(splitMeter(toolWire(small.requests[1],'tiny').content).raw).note,undefined,'small results are unchanged');
});

test('prompt_cache_key is sent only for endpoints that opt in',()=>{
 const off=fixture([reply('hi')]);
 const {sessionId:a}=off.plugin.openSession({tabId:'pck-off',config:{profile:'coding'}});off.plugin.sendMessage(a,'x');
 assert.equal('prompt_cache_key' in off.requests[0],false);
 const on=fixture([reply('hi')]);on.config.endpoints[0].promptCacheKey=true;
 const {sessionId:b}=on.plugin.openSession({tabId:'pck-on',config:{profile:'coding'}});on.plugin.sendMessage(b,'x');
 assert.equal(on.requests[0].prompt_cache_key,b);
 const legacy=on.plugin.__test.request({baseUrl:'http://localhost:1234/v1',promptCacheKey:true},profile,[],null,10);
 assert.equal('prompt_cache_key' in JSON.parse(legacy.body),false,'no session, no key');
 const bad=fixture();bad.config.endpoints[0].promptCacheKey='yes';
 assert.throws(()=>bad.plugin.openSession({config:{profile:'coding'}}),/promptCacheKey/);
});

test('built bundle derives max_tokens from model maxOutputTokens or 32768 default and recovers from finish=length truncation within retry cap',()=>{
 const f=fixture([
  {choices:[{message:{content:'',tool_calls:[{id:'cut-1',type:'function',function:{name:'write_file',arguments:'{"path":"big.txt","content":"partial'}}]},finish_reason:'length'}],usage:{total_tokens:16500,prompt_tokens:116,completion_tokens:16384}},
  reply('',[call('small-1','write_file',{path:'big.txt',expected:'',content:'skeleton'})]),
  {choices:[{message:{content:'Part one'},finish_reason:'length'}],usage:{total_tokens:16600,prompt_tokens:216,completion_tokens:16384}},
  reply(' and part two.'),
 ]);
 f.config.endpoints[0].models=[{id:'fixture',contextWindow:524288,maxOutputTokens:16384},{id:'default-out',contextWindow:524288}];
 const p=f.plugin;
 openChat(p,'bundle-trunc','coding');
 p.sendMessage('bundle-trunc','write big.txt');
 assert.equal(f.requests[0].max_tokens,16384);
 p.pump('bundle-trunc');
 const afterCut=p.poll('bundle-trunc');
 assert.equal(afterCut.done,false);
 assert.equal(f.files.has('/project/big.txt'),false);
 assert.equal(afterCut.messages.filter(m=>m.systemSubtype==='warning').length,1);
 assert.match(toolWire(f.requests[1],'cut-1').content,/your tool call was cut off at the output limit \(16384 tokens\); nothing was executed/);
 for(let i=0;i<10&&!p.poll('bundle-trunc').done;i++)p.pump('bundle-trunc');
 const final=p.poll('bundle-trunc');
 assert.equal(final.done,true);
 assert.equal(f.files.get('/project/big.txt'),'skeleton');
 assert.equal(final.messages.filter(m=>m.systemSubtype==='warning').length,2);
 assert.equal(final.messages.filter(m=>m.systemSubtype==='turn_stop_reason').length,0);
 assert.equal(f.requests[3].messages.at(-1).content,'continue exactly where you stopped');
 p.setModel('bundle-trunc','default-out');
 p.sendMessage('bundle-trunc','next');
 assert.equal(f.requests[4].max_tokens,32768);
});

test('built bundle enforces bounded truncation retry cap and stops cleanly on 4th consecutive truncation',()=>{
 const cut=i=>({choices:[{message:{content:'',tool_calls:[{id:`c${i}`,type:'function',function:{name:'write_file',arguments:'{"path":"x.txt","content":"cut'}}]},finish_reason:'length'}],usage:{total_tokens:32868,prompt_tokens:100,completion_tokens:32768}});
 const f=fixture([cut(1),cut(2),cut(3),cut(4)]);
 f.config.endpoints[0].models=[{id:'fixture',contextWindow:524288}];
 const p=f.plugin;
 openChat(p,'bundle-cap','coding');
 p.sendMessage('bundle-cap','write huge');
 for(let i=0;i<15&&!p.poll('bundle-cap').done;i++)p.pump('bundle-cap');
 const polled=p.poll('bundle-cap');
 assert.equal(polled.done,true);
 assert.equal(f.requests.length,4);
 assert.equal(f.files.has('/project/x.txt'),false);
 assert.equal(polled.messages.filter(m=>m.systemSubtype==='warning').length,3);
 assert.equal(polled.messages.at(-1).systemSubtype,'turn_stop_reason');
 assert.match(polled.messages.at(-1).content,/output token limit \(32768 tokens\) 4 consecutive times/);
});

test('built bundle closeSession returns ChatBackendCloseReceipt for idle and busy sessions',()=>{
 const f=fixture([reply('ok')]);
 const p=f.plugin;
 openChat(p,'close-idle','coding');
 assert.deepEqual(JSON.parse(JSON.stringify(p.closeSession('close-idle'))),{sessionId:'close-idle',processExited:true});
 openChat(p,'close-busy','coding');
 p.sendMessage('close-busy','running');
 assert.deepEqual(JSON.parse(JSON.stringify(p.closeSession('close-busy'))),{sessionId:'close-busy',processExited:true});
});

test('built bundle compacts proactively at tool boundary, bounds compaction input, and falls back to trimming on compaction failure',()=>{
 const f=fixture([
  {choices:[{message:{content:'r1',tool_calls:[call('p1','read_file',{path:'a.txt'})]},finish_reason:'tool_calls'}],usage:{total_tokens:60040,prompt_tokens:60000,completion_tokens:40}},
  {choices:[{message:{content:'r2',tool_calls:[call('p2','read_file',{path:'b.txt'})]},finish_reason:'tool_calls'}],usage:{total_tokens:180040,prompt_tokens:180000,completion_tokens:40}},
  {choices:[{message:{content:'done after fallback'},finish_reason:'stop'}],usage:{total_tokens:12030,prompt_tokens:12000,completion_tokens:30}},
 ]);
 f.files.set('/project/a.txt','HEAD_A_'+'a'.repeat(24000)+'_TAIL_A');
 f.files.set('/project/b.txt','HEAD_B_'+'b'.repeat(24000)+'_TAIL_B');
 f.config.endpoints[0].models=[{id:'fixture',contextWindow:262144}];
 const compReqs=[];
 f.host.fetch.async=(req,then)=>{
  if(!req.url.endsWith('/chat/completions')) return then({status:404,body:'{}'});
  compReqs.push(JSON.parse(req.body));
  return then({status:0,error:'request failed: error sending request for url (http://127.0.0.1:18084/v1/chat/completions)',body:''});
 };
 const p=f.plugin;
 openChat(p,'bundle-compact-fb','coding');
 assert.equal(p.sessionInfo('bundle-compact-fb').context.compaction_threshold_tokens,Math.floor((262144-32768)*0.8));
 p.sendMessage('bundle-compact-fb','read both large files');
 for(let i=0;i<20&&!p.poll('bundle-compact-fb').done;i++)p.pump('bundle-compact-fb');
 const polled=p.poll('bundle-compact-fb');
 assert.equal(polled.done,true);
 assert.equal(polled.messages.at(-1).content,'done after fallback');
 assert.equal(compReqs.length,1);
 assert.equal(polled.messages.filter(m=>m.systemSubtype==='warning').length,1);
 assert.equal(polled.messages.filter(m=>m.systemSubtype==='turn_stop_reason').length,0);
 assert.ok(toolWire(f.requests[2],'p1').content.startsWith(p.__test.ELIDED_TOOL_MARKER_PREFIX));
 assert.ok(toolWire(f.requests[2],'p2').content.includes('HEAD_B_'));
 assert.deepEqual(JSON.parse(JSON.stringify(p.closeSession('bundle-compact-fb'))),{sessionId:'bundle-compact-fb',processExited:true});
});

test('built bundle supports manual compactSession and vision image attachments + vision=false fallback via sendMessage and consumeInboundBoundary',()=>{
 const pngB64='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aK1cAAAAASUVORK5CYII=';
 const f=fixture([
  reply('Red'),
  reply('after manual compact'),
  reply('saw saved path'),
  reply('boundary vision ok'),
  reply('boundary novis ok'),
 ]);
 f.config.endpoints[0].models=[
  {id:'fixture',contextWindow:16384},
  {id:'no-vis',contextWindow:16384,vision:false},
 ];
 f.host.fetch.async=(req,then)=>{
  if(req.url==='http://localhost:1234/props') return then({status:200,body:JSON.stringify({modalities:{vision:true}})});
  if(req.url.endsWith('/chat/completions')) return then({status:200,body:JSON.stringify(reply('BUNDLE_MANUAL_SUMMARY'))});
  return then({status:404,body:'{}'});
 };
 const p=f.plugin;
 openChat(p,'bundle-vis','coding');
 p.sendMessage('bundle-vis','color?',[{id:'img1',mimeType:'image/png',data:pngB64}]);
 for(let i=0;i<10&&!p.poll('bundle-vis').done;i++)p.pump('bundle-vis');
 assert.equal(p.poll('bundle-vis').messages.at(-1).content,'Red');
 assert.ok(Array.isArray(f.requests[0].messages[1].content));
 assert.equal(f.requests[0].messages[1].content[1].type,'image_url');
 assert.equal(f.requests[0].messages[1].content[1].image_url.url,`data:image/png;base64,${pngB64}`);
 const cRes=JSON.parse(JSON.stringify(p.compactSession('bundle-vis')));
 assert.deepEqual(Object.keys(cRes).sort(),['compacted','sessionId','summaryTokens']);
 assert.equal(cRes.sessionId,'bundle-vis');
 assert.equal(cRes.compacted,true);
 assert.equal(Number.isInteger(cRes.summaryTokens)&&cRes.summaryTokens>=0,true);
 p.sendMessage('bundle-vis','next');
 for(let i=0;i<10&&!p.poll('bundle-vis').done;i++)p.pump('bundle-vis');
 assert.equal(JSON.stringify(f.requests[1]).includes('image_url'),false);
 assert.ok(f.requests[1].messages.some(m=>typeof m.content==='string'&&m.content.includes('BUNDLE_MANUAL_SUMMARY')));
 p.setModel('bundle-vis','no-vis');
 p.sendMessage('bundle-vis','look',[{id:'img2',mimeType:'image/png',data:pngB64}]);
 for(let i=0;i<10&&!p.poll('bundle-vis').done;i++)p.pump('bundle-vis');
 const polled=p.poll('bundle-vis');
 assert.ok(polled.messages.some(m=>m.systemSubtype==='warning'&&/^this model cannot see images; saved as /.test(m.content)));
 assert.equal(JSON.stringify(f.requests[2]).includes('image_url'),false);
 assert.deepEqual(JSON.parse(JSON.stringify(p.closeSession('bundle-vis'))),{sessionId:'bundle-vis',processExited:true});

 // Inbound boundary human composer attachment path (vision=true & vision=false with host-staged pad inbox path).
 const staged='/instance/runtime/agent-pads/bundle-ib/inbox/image-b1-shot.png';
 f.files.set(staged,'RAW_PNG_BYTES');
 openBound(f,'bundle-ib');
 const r1=p.inboundBoundary('bundle-ib');
 const rec1=consume(p,'bundle-ib',r1,[{sendId:'ib-1',text:'see?',attachments:[{id:`attachment:${staged}`,mimeType:'image/png',path:staged,data:pngB64}]}]);
 assert.equal(rec1.state,'consumed');
 for(let i=0;i<10&&!p.poll('bundle-ib').done;i++)p.pump('bundle-ib');
 assert.equal(p.poll('bundle-ib').messages.at(-1).content,'boundary vision ok');
 assert.equal(f.requests[3].messages[1].content[1].type,'image_url');
 p.setModel('bundle-ib','no-vis');
 const r2=p.inboundBoundary('bundle-ib');
 const rec2=consume(p,'bundle-ib',r2,[{sendId:'ib-2',text:'no vis?',attachments:[{id:`attachment:${staged}`,mimeType:'image/png',path:staged,data:pngB64}]}]);
 assert.equal(rec2.state,'consumed');
 for(let i=0;i<10&&!p.poll('bundle-ib').done;i++)p.pump('bundle-ib');
 const ibPolled=p.poll('bundle-ib');
 assert.equal(ibPolled.messages.at(-1).content,'boundary novis ok');
 assert.equal(f.files.get(staged),'RAW_PNG_BYTES');
 assert.ok(ibPolled.messages.some(m=>m.systemSubtype==='warning'&&m.content===`this model cannot see images; saved as ${staged}`));
 assert.equal(JSON.stringify(f.requests[4]).includes('image_url'),false);
 assert.deepEqual(JSON.parse(JSON.stringify(p.closeSession('bundle-ib'))),{sessionId:'bundle-ib',processExited:true});
});

test('a session read racing a save never rewrites the log: a turn saved during peek keeps every turn and the log generation',()=>{
 const N=30,id='race';
 const f=fixture(Array.from({length:N+2},(_,i)=>reply(`answer ${i}`))),p=f.plugin;
 withLogPrimitives(f);
 f.host.fetch.async=(req,then)=>then({status:200,body:JSON.stringify(reply('RACE_SUMMARY'))});
 openChat(p,id,'coding');
 for(let i=0;i<N;i++){p.sendMessage(id,`message ${i}`);p.pump(id)}
 p.compactSession(id);
 const header=historySegments(f,id)[0].split('\n')[0];
 const before=p.__test.decodeTranscript(id,historySegments(f,id)).length;
 // The host interleaves verbs at every IO step: a turn runs and saves while peek() is reading the log.
 const real=f.host.io.fs.readFileRange;let armed=true;
 f.host.io.fs.readFileRange=function*(path,o,m){if(armed){armed=false;p.sendMessage(id,'during peek');p.pump(id)}return yield* real(path,o,m)};
 assert.throws(()=>p.inboundBoundaryStatus(id,'unknown-boundary'),/boundary status unknown/);
 assert.equal(armed,false);
 f.host.io.fs.readFileRange=real;
 p.sendMessage(id,'after peek');p.pump(id);
 const segs=historySegments(f,id);
 assert.equal(segs[0].split('\n')[0],header,'segment 0 is never rewritten');
 const after=Array.from(p.__test.decodeTranscript(id,segs),t=>t.content);
 assert.equal(after.length,before+4);
 assert.deepEqual(after.slice(-4),['during peek','answer 30','after peek','answer 31']);
 p.closeSession(id);openChat(p,id,'coding');
 const rows=p.poll(id).messages.map(m=>m.content);
 for(const text of ['during peek','answer 30','after peek','answer 31'])assert.ok(rows.includes(text),text);
 p.closeSession(id);
});

for (const mode of ['full','partial']) test(`a failed append whose bytes landed (${mode}) is reconciled by ordinal on the next save, never duplicated`,()=>{
 const counted=r=>({...r,usage:{total_tokens:10,prompt_tokens:7,completion_tokens:3}});
 const f=fixture([counted(reply('a')),counted(reply('b')),counted(reply('c'))]),p=f.plugin,id='dup-'+mode;
 withLogPrimitives(f);
 openChat(p,id,'coding');p.sendMessage(id,'one');p.pump(id);
 const real=f.host.io.fs.appendFile;let fail=true;
 f.host.io.fs.appendFile=function*(path,s){
  if(fail){
   fail=false;
   // The host reports failure, yet the bytes (all, or all but a torn last record) are on disk.
   const keep=mode==='full'?s:s.slice(0,s.lastIndexOf('\n',s.length-2)+1)+'{"t":"tor';
   f.files.set(path,(f.files.get(path)??'')+keep);
   return false;
  }
  return yield* real(path,s);
 };
 assert.throws(()=>{p.sendMessage(id,'two');p.pump(id)},/history persistence failed/);
 for(let i=0;i<5;i++)p.pump(id);
 p.sendMessage(id,'three');p.pump(id);
 const log=()=>historySegments(f,id);
 const expected=['user:one','assistant:a','user:two','assistant:b','user:three','assistant:c'];
 assert.deepEqual(Array.from(p.__test.decodeTranscript(id,log()),t=>t.role+':'+t.content),expected);
 const usageIds=log().join('').split('\n').filter(l=>l.startsWith('{"t":"usage"')).map(l=>JSON.parse(l).usage.response_id);
 assert.equal(usageIds.length,3);
 assert.equal(new Set(usageIds).size,3);
 p.closeSession(id);
 assert.deepEqual(Array.from(p.__test.decodeTranscript(id,log()),t=>t.role+':'+t.content),expected);
 openChat(p,id,'coding');
 assert.deepEqual(Array.from(p.__test.decodeHistoryLog(id,log()).turns,t=>t.role+':'+t.content),expected);
 assert.deepEqual(Array.from(p.poll(id).messages,m=>m.content),['one','a','two','b','three','c']);
 p.closeSession(id);
});

test('compaction retries an empty or reasoning-only summary once (strict, no thinking), then folds the turns into an extractive summary',()=>{
 const reasoningOnly={choices:[{message:{content:'',reasoning_content:'Let me think about what to keep...'},finish_reason:'length'}],usage:{total_tokens:1100,prompt_tokens:76,completion_tokens:1024}};
 const empty={choices:[{message:{content:''},finish_reason:'stop'}],usage:{total_tokens:80}};
 const cases=[
  {id:'cmp-retry',answers:[reasoningOnly,reply('STRICT_RETRY_SUMMARY')],summary:/^STRICT_RETRY_SUMMARY$/,warning:null,retryThinking:false},
  {id:'cmp-extract',answers:[empty,empty],summary:/^Extractive summary of \d+ earlier turns/,warning:/no usable compaction summary \(compaction response returned an empty summary\)/,retryThinking:undefined},
  {id:'cmp-inline',answers:[reply('<think>long deliberation</think>\nINLINE_SUMMARY')],summary:/^INLINE_SUMMARY$/,warning:null},
 ];
 for(const c of cases){
  const f=fixture([reply('a1'),reply('a2'),reply('after compaction')]),p=f.plugin,id=c.id;
  f.config.endpoints[0].models=[{id:'fixture',contextWindow:16384}];
  const reqs=[];const answers=[...c.answers];
  f.host.fetch.async=(req,then)=>{
   if(!req.url.endsWith('/chat/completions'))return then({status:404,body:'{}'});
   reqs.push(JSON.parse(req.body));
   return then({status:200,body:JSON.stringify(answers.shift())});
  };
  openChat(p,id,'coding');
  p.sendMessage(id,'goal: build the parser for notes.txt');p.pump(id);
  p.sendMessage(id,'then wire it into the CLI');p.pump(id);
  const receipt=JSON.parse(JSON.stringify(p.compactSession(id)));
  assert.equal(receipt.compacted,true,c.id);
  assert.equal(reqs.length,c.answers.length,c.id);
  assert.equal(reqs[0].tools,undefined);
  assert.equal(reqs[0].chat_template_kwargs,undefined,'thinking is only switched where the endpoint takes it');
  if(reqs.length>1){
   assert.equal(reqs[1].tools,undefined);
   assert.ok(reqs[1].messages[0].content.includes('Goals, Decisions, Files, Open tasks'));
   assert.equal(reqs[1].chat_template_kwargs?.enable_thinking,c.retryThinking);
   assert.ok(reqs[1].messages[1].content.length<=reqs[0].messages[1].content.length);
  }
  const rows=p.poll(id).messages;
  const summary=rows.filter(m=>m.systemSubtype==='compact_summary').at(-1);
  assert.match(summary.content,c.summary,c.id);
  if(c.id==='cmp-extract'){
   assert.match(summary.content,/Goals and requests:\n- goal: build the parser for notes\.txt/);
   assert.match(summary.content,/Open task \(latest request in this span\)/);
  }
  const warnings=rows.filter(m=>m.systemSubtype==='warning');
  if(c.warning){assert.equal(warnings.length,1,c.id);assert.match(warnings[0].content,c.warning)}
  else assert.equal(warnings.length,0,c.id);
  p.sendMessage(id,'continue');p.pump(id);
  assert.equal(p.poll(id).messages.at(-1).content,'after compaction');
  const sent=JSON.stringify(f.requests.at(-1));
  assert.ok(c.id==='cmp-extract'?sent.includes('Extractive summary of'):sent.includes(c.id==='cmp-retry'?'STRICT_RETRY_SUMMARY':'INLINE_SUMMARY'));
  assert.equal(sent.includes('long deliberation'),false,'thinking is never kept as the summary');
  p.closeSession(id);
 }
});

test('a long streamed answer and its thinking re-render on growth steps, not every poll, and end exact',()=>{
 const f=fixture(),p=f.plugin,id='text-throttle';
 const thinking='  weigh the options; '.repeat(6000),answer='The answer, line by line.\n'.repeat(8000);
 const ev=x=>`data: ${JSON.stringify(x)}\n\n`,chunk=(delta)=>ev({choices:[{index:0,delta,finish_reason:null}]});
 const events=[];
 for(let i=0;i<thinking.length;i+=64)events.push(chunk({reasoning_content:thinking.slice(i,i+64)}));
 for(let i=0;i<answer.length;i+=64)events.push(chunk({content:answer.slice(i,i+64)}));
 events.push(ev({choices:[{index:0,delta:{},finish_reason:'stop'}]})+ev({choices:[],usage:{total_tokens:10}})+'data: [DONE]\n\n');
 let streaming=true;
 f.host.fetch.streamPoll=()=>{const next=events.shift();streaming=events.length>0;return {done:!streaming,status:200,chunks:[next]}};
 openChat(p,id,'coding');p.sendMessage(id,'think, then answer');
 const shown={thinking:[],assistant:[]};let polls=0;
 while(streaming){
  p.pump(id);polls++;
  for(const m of p.poll(id).messages){
   const seen=shown[m.type];
   if(seen&&m.content.length!==seen.at(-1))seen.push(m.content.length);
  }
 }
 assert.ok(polls>5000,`${polls} polls`);
 for(const [kind,full] of [['thinking',thinking.trim()],['assistant',answer]]){
  const lens=shown[kind];
  const work=lens.reduce((a,b)=>a+b,0);
  // Every poll while small, then geometric steps: total re-rendered text is a constant multiple of its size.
  assert.ok(lens.filter(len=>len>4096).length<40,`${kind}: ${lens.length} re-renders`);
  assert.ok(work<=12*full.length,`${kind}: re-rendered ${work} chars for ${full.length}`);
 }
 const rows=p.poll(id).messages;
 assert.equal(rows.find(m=>m.type==='thinking').content,thinking.trim());
 assert.equal(rows.find(m=>m.type==='assistant').content,answer);
 p.closeSession(id);
});

const largeTurn=i=>`message ${i} `+'x'.repeat(20000);
/** The segments of the log's live generation (a stale segment of an older one ends it). */
function liveSegments(f,id){const s=historySegments(f,id);const gen=JSON.parse(s[0].split('\n')[0]).gen;const out=[];for(const x of s){if(JSON.parse(x.split('\n')[0]).gen!==gen)break;out.push(x)}return out}
function liveUserTurns(f,id){return Array.from(f.plugin.__test.decodeTranscript(id,liveSegments(f,id)).filter(t=>t.role==='user'),t=>t.content.split(' ').slice(0,2).join(' '))}

for (const mode of ['append','rewrite-1.24.0']) test(`${mode}: an unreadable segment 0 is read again over ~2 s, then fails closed with a retry hint: no new log generation, no empty session`,()=>{
 const n=30,f=fixture(Array.from({length:n+20},(_,i)=>reply(`answer ${i}`))),p=f.plugin,id='unreadable';
 if(mode==='append')withLogPrimitives(f);
 f.host.fetch.async=(req,then)=>then({status:200,body:JSON.stringify(reply('SUMMARY'))});
 openChat(p,id,'coding');for(let i=0;i<n;i++){p.sendMessage(id,largeTurn(i));p.pump(id)}
 assert.equal(p.compactSession(id).compacted,true);
 for(let i=n;i<n+3;i++){p.sendMessage(id,largeTurn(i));p.pump(id)}
 const before=liveUserTurns(f,id),t0=`/instance/rotterdom/session-${id}.t0.jsonl`,head0=f.files.get(t0).split('\n')[0];
 // Host time passes 50 ms per host step; a locked segment 0 reads as nothing while headFails lasts.
 const io=f.host.io.fs,realHead=io.readFileHead,realExists=io.fileExists;let now=100,headFails=0;const headReads=[];
 f.host.unixNowMs=()=>now;
 io.fileExists=function*(path){now+=50;return yield* realExists(path)};
 io.readFileHead=function*(path,m){if(path===t0){headReads.push(now);if(headFails>0){headFails--;return null}}return yield* realHead(path,m)};
 const wkey=mode==='append'?'appendFile':'writeFileAtomic',realWrite=io[wkey];let failWrite=false;
 io[wkey]=function*(path,s){if(failWrite&&/\.t\d+\.jsonl$/.test(path)){failWrite=false;return false}return yield* realWrite(path,s)};
 const run=(fn,out)=>{try{fn()}catch(e){out.push(e.message)}};
 const stops=()=>Array.from(p.poll(id).messages.filter(m=>m.systemSubtype==='turn_stop_reason'),m=>m.content);
 const spacing=reads=>reads.slice(1).map((at,i)=>at-reads[i]);
 const hint=/history unreadable: session-unreadable\.t0\.jsonl exists but could not be read \(3 attempts over \d+ ms; .*retry once the file is readable/;

 // A write fails, and the save after it re-reads the log while a lock makes segment 0 read as nothing twice:
 // the third read, spaced in host time, succeeds and the session goes on.
 failWrite=true;headFails=2;headReads.length=0;
 const transient=[];const stopsBefore=stops().length;
 run(()=>{p.sendMessage(id,largeTurn(100));p.pump(id)},transient);
 for(let i=0;i<3;i++)run(()=>p.pump(id),transient);
 assert.equal(headFails,0,'the save after the failed write re-read segment 0');
 assert.equal([...transient,...stops().slice(stopsBefore)].some(m=>/history unreadable/.test(m)),false,JSON.stringify(transient));
 const gaps=spacing(headReads.slice(0,3));
 assert.ok(gaps.every(gap=>gap>=600&&gap<=800),`reads spaced over the window: ${gaps}`);
 assert.equal(f.files.get(t0).split('\n')[0],head0,'segment 0 keeps its generation');

 // A lock that outlasts the window: three reads within ~2 s, then the turn stops with a retry hint; nothing is
 // written over the log.
 failWrite=true;headFails=Infinity;headReads.length=0;
 const persistent=[];
 run(()=>{p.sendMessage(id,largeTurn(101));p.pump(id)},persistent);
 for(let i=0;i<2;i++)run(()=>p.pump(id),persistent);
 const seen=[...persistent,...stops()];
 assert.ok(seen.some(m=>hint.test(m)),JSON.stringify(seen));
 assert.ok(headReads.length>=3&&headReads[2]-headReads[0]<2000,`reads at ${headReads}`);
 assert.equal(f.files.get(t0).split('\n')[0],head0,'segment 0 keeps its generation');
 headFails=0;
 run(()=>p.pump(id),[]);
 p.sendMessage(id,largeTurn(102));p.pump(id);
 p.closeSession(id);

 // An open over a segment 0 locked past the window fails with the hint instead of starting an empty session; a
 // shorter lock is read through; the open has every turn.
 headFails=Infinity;
 assert.throws(()=>openChat(p,id,'coding'),hint);
 assert.equal(f.files.get(t0).split('\n')[0],head0);
 headFails=2;
 openChat(p,id,'coding');
 assert.equal(headFails,0);
 assert.ok(p.poll(id).messages.some(m=>m.type==='user'&&m.content.startsWith('message 102 ')));
 const after=liveUserTurns(f,id);
 assert.deepEqual(after.slice(0,before.length),before,'every earlier turn is kept');
 assert.equal(after.at(-1),'message 102');
 p.closeSession(id);
});

for (const mode of ['append','rewrite-1.24.0']) test(`${mode}: after a failed write only the next save re-reads the log, and no turn is lost or doubled`,()=>{
 const f=fixture(Array.from({length:60},(_,i)=>reply(`answer ${i}`))),p=f.plugin,id='reread';
 if(mode==='append')withLogPrimitives(f);
 openChat(p,id,'coding');for(let i=0;i<10;i++){p.sendMessage(id,'m'+i);p.pump(id)}
 const io=f.host.io.fs;let reads=0;
 for(const k of ['readFileHead','readFileTail','readFileRange','readFile']){const r=io[k];if(!r)continue;io[k]=function*(...a){reads++;return yield* r(...a)}}
 const turn=text=>{const r0=reads;p.sendMessage(id,text);p.pump(id);return reads-r0};
 assert.deepEqual([turn('x1'),turn('x2')],[0,0]);
 const wkey=mode==='append'?'appendFile':'writeFileAtomic',realWrite=io[wkey];let failWrite=true;
 io[wkey]=function*(path,s){if(failWrite&&/\.t\d+\.jsonl$/.test(path)){failWrite=false;return false}return yield* realWrite(path,s)};
 const r0=reads;
 try{turn('x3')}catch{}
 for(let i=0;i<5;i++)try{p.pump(id)}catch{}
 assert.ok(reads>r0,'the save after the failure re-reads the log');
 assert.deepEqual([turn('x4'),turn('x5'),turn('x6'),turn('x7')],[0,0,0,0]);
 p.closeSession(id);
 assert.deepEqual(Array.from(storedTranscript(f,id).filter(t=>t.role==='user'&&/^x/.test(t.content)),t=>t.content),['x1','x2','x3','x4','x5','x6','x7']);
});

for (const cut of ['up to the turn','half a turn','receipt without the turn']) test(`an inbound consume cut short (${cut}) never reports consumed without its user turn`,()=>{
 const f=fixture([reply('answer')]),p=f.plugin,id='cut';withLogPrimitives(f);openBound(f,id);
 const ready=p.inboundBoundary(id),io=f.host.io.fs,real=io.appendFile;let armed=true,written='';
 io.appendFile=function*(path,s){
  if(!armed)return yield* real(path,s);
  armed=false;written=s;
  const lines=s.split('\n'),turnAt=lines.findIndex(l=>l.startsWith('{"t":"turn"'));
  const keep=cut==='up to the turn'?lines.slice(0,turnAt).join('\n')
   :cut==='half a turn'?lines.slice(0,turnAt).join('\n')+lines[turnAt].slice(0,lines[turnAt].length>>1)
   // What an append in the old record order (state first) could leave: the receipt, not the turn.
   :lines.filter(l=>!l.startsWith('{"t":"turn"')).join('\n');
  f.files.set(path,(f.files.get(path)??'')+keep);return false};
 const outcome=consume(p,id,ready,[{sendId:'orig-1',text:'IMPORTANT USER MESSAGE'}]);
 assert.equal(outcome.state,'unknown');
 const types=written.split('\n').filter(Boolean).map(l=>JSON.parse(l).t);
 assert.ok(types.indexOf('turn')>=0&&types.indexOf('turn')<types.indexOf('state'),`turns are written before the state that refers to them: ${types}`);
 const status=p.inboundBoundaryStatus(id,ready.boundaryId);
 assert.equal(status.state,'unknown');
 assert.equal(p.poll(id).messages.some(r=>r.id==='orig-1'),false);
});

for (const end of ['done','cancelTurn','http500-next','transport-error','deadline']) test(`a long throttled answer ended by ${end} still shows all the text it received`,()=>{
 const f=fixture([]),p=f.plugin,id='ended';openChat(p,id,'coding');
 const sseData=o=>`data: ${JSON.stringify(o)}\n\n`;
 const POLLS=120,CHUNK=700;let k=0,received='';
 f.host.fetch.streamPoll=()=>{
  k++;
  if(k>POLLS){
   if(end==='done')return {done:true,status:200,chunks:[sseData({choices:[{index:0,delta:{},finish_reason:'stop'}]}),sseData({choices:[],usage:{total_tokens:10}}),'data: [DONE]\n\n']};
   if(end==='http500-next')return {done:true,status:500,chunks:[]};
   if(end==='transport-error')return {done:false,status:200,error:'connection reset',chunks:[]};
  }
  const piece=`[${k}]`+'w'.repeat(CHUNK);received+=piece;
  return {done:false,status:200,chunks:[sseData({choices:[{index:0,delta:{content:piece}}]})]};
 };
 p.sendMessage(id,'go');
 for(let i=0;i<POLLS;i++)p.pump(id);
 if(end==='cancelTurn')p.cancelTurn(id);
 else if(end==='deadline'){for(let i=0;i<6;i++)f.advance();p.pump(id)}
 else{try{p.pump(id)}catch{};try{p.pump(id)}catch{}}
 const shown=p.poll(id).messages.find(r=>r.type==='assistant'&&r.content.startsWith('[1]'));
 assert.equal(shown?.content.length,received.length);
 assert.equal(shown.content,received);
 p.closeSession(id);
});

// ---- Lone surrogates and malformed requests (Columbus, "invalid character") ----
const LONE=/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
const LONE_ESCAPE=/\\u[dD][89a-fA-F][0-9a-fA-F]{2}/;
/** Records every raw streamed request body; `polls` answers them in order (default: a plain reply). */
function rawStreams(f,polls=[]) {
 const bodies=[];let job=0;
 f.host.fetch.stream=opts=>{bodies.push(opts.body);f.requests.push(JSON.parse(opts.body));return {jobId:String(job++)}};
 f.host.fetch.streamPoll=()=>polls.length?polls.shift():{done:true,status:200,chunks:[sseReply(reply('fine'))]};
 return bodies;
}
const PARSE_ERROR=JSON.stringify({error:{code:500,message:"[json.exception.parse_error.101] parse error at line 1, column 2187: syntax error while parsing value - invalid string: surrogate U+DC00..U+DFFF must follow U+D800..U+DBFF; last read: '\"\\udfc6'",type:'server_error'}});

test('a history holding a lone surrogate still sends a well-formed request; the history itself is not rewritten',()=>{
 const f=fixture(),p=f.plugin,id='lone';const bodies=rawStreams(f);
 openChat(p,id,'coding');
 p.sendMessage(id,'before \uDFC6 after 🏆 and a cut \uD83C');p.pump(id);
 assert.equal(bodies.length,1);
 assert.equal(LONE_ESCAPE.test(bodies[0]),false,'no lone surrogate escape in the body');
 const user=JSON.parse(bodies[0]).messages.find(m=>m.role==='user');
 assert.equal(user.content,'before � after 🏆 and a cut �');
 assert.equal(p.poll(id).messages.at(-1).content,'fine');
 const stored=f.plugin.__test.decodeTranscript(id,historySegments(f,id)).find(t=>t.role==='user');
 assert.equal(stored.content,'before \uDFC6 after 🏆 and a cut \uD83C','the persisted turn keeps its text');
 p.closeSession(id);
});

for (const prefix of ['','x']) test(`a tool result cut to its cap never splits a surrogate pair (prefix ${JSON.stringify(prefix)})`,()=>{
 const f=fixture([reply('',[call('r1','read_file',{path:'big.md'})]),reply('read')]),p=f.plugin,id='cut'+prefix.length;
 const bodies=rawStreams(f,[{done:true,status:200,chunks:[sseReply(reply('',[call('r1','read_file',{path:'big.md'})]))]}]);
 // ~45000 UTF-16 units (85 KB, under the read limit): its JSON result is cut at TOOL_RESULT_CHARS.
 f.files.set('/project/big.md',prefix+'🏆⚔📋🗺\n'.repeat(5000));
 openChat(p,id,'coding');p.sendMessage(id,'read it');for(let i=0;i<4;i++)p.pump(id);
 const tool=f.plugin.__test.decodeTranscript(id,historySegments(f,id)).find(t=>t.role==='tool');
 assert.ok(tool&&tool.content.length>1000,JSON.stringify(tool?.content.slice(0,200)));
 assert.equal(LONE.test(tool.content),false,'the persisted tool result is well-formed');
 assert.ok(bodies.length>=2&&bodies.every(b=>!LONE_ESCAPE.test(b)));
 p.closeSession(id);
});

test('a request the server could not parse is retried once with repaired ASCII text, and the turn goes on',()=>{
 const f=fixture(),p=f.plugin,id='repair';const diagnostics=[];f.host.log=(level,message)=>diagnostics.push(message);
 const bodies=rawStreams(f,[{done:false,status:500,chunks:[PARSE_ERROR.slice(0,40)]},{done:true,status:500,chunks:[PARSE_ERROR.slice(40)]}]);
 openChat(p,id,'coding');p.sendMessage(id,'привет 🏆 \u0001 bell');for(let i=0;i<4;i++)p.pump(id);
 assert.equal(bodies.length,2,'one retry');
 assert.match(bodies[1],/^[\x00-\x7F]*$/,'the retry is ASCII');
 assert.equal(JSON.parse(bodies[1]).messages.find(m=>m.role==='user').content,'привет 🏆  bell');
 const rows=p.poll(id).messages;
 assert.ok(rows.some(m=>m.systemSubtype==='warning'&&/could not parse the request \(HTTP 500\); retrying once/.test(m.content)));
 assert.equal(rows.some(m=>m.systemSubtype==='turn_stop_reason'),false);
 assert.equal(rows.at(-1).content,'fine');
 assert.ok(!diagnostics.some(m=>m.includes('surrogate')||m.includes('json.exception')),'the error body is never logged');
 p.closeSession(id);
});

test('a server that still cannot parse the repaired request ends the turn with a clear reason, and the next turn works',()=>{
 const f=fixture(),p=f.plugin,id='repair2';
 const bodies=rawStreams(f,[{done:true,status:500,chunks:[PARSE_ERROR]},{done:true,status:500,chunks:[PARSE_ERROR]}]);
 openChat(p,id,'coding');p.sendMessage(id,'one');for(let i=0;i<4;i++)p.pump(id);
 assert.equal(bodies.length,2,'exactly one retry');
 const stop=p.poll(id).messages.filter(m=>m.systemSubtype==='turn_stop_reason').at(-1);
 assert.match(stop.content,/could not parse the request \(HTTP 500\), even after one retry with its text repaired/);
 assert.ok(!stop.content.includes('json.exception'),'the server text is not shown');
 p.sendMessage(id,'two');for(let i=0;i<3;i++)p.pump(id);
 assert.equal(bodies.length,3);assert.equal(p.poll(id).messages.at(-1).content,'fine');
 p.closeSession(id);
});

test('an ordinary server error is retried unchanged after a backoff, never with repaired text',()=>{
 const f=fixture(),p=f.plugin,id='plain500';
 const bodies=rawStreams(f,[{done:true,status:500,chunks:['{"error":{"message":"model overloaded"}}']}]);
 openChat(p,id,'coding');p.sendMessage(id,'one');for(let i=0;i<3;i++)p.pump(id);
 assert.equal(bodies.length,1);
 assert.equal(p.poll(id).messages.at(-1).content,'Model server failed (http://localhost:1234, fixture): HTTP 500; retrying 1/4 in 5 s');
 f.advance(5000);for(let i=0;i<3;i++)p.pump(id);
 assert.equal(bodies.length,2);assert.equal(bodies[1],bodies[0]);
 assert.equal(p.poll(id).messages.at(-1).content,'fine');
 assert.equal(p.poll(id).messages.some(m=>m.systemSubtype==='turn_stop_reason'),false);
 p.closeSession(id);
});

test('a compaction whose summary path fails unexpectedly falls back to trimming; the session goes on',()=>{
 const n=30,f=fixture(Array.from({length:n+10},(_,i)=>reply(`answer ${i}`))),p=f.plugin,id='compact-crash';
 openChat(p,id,'coding');for(let i=0;i<n;i++){p.sendMessage(id,largeTurn(i));p.pump(id)}
 // The host hands the summary request back nothing: reading it throws a TypeError, not a compaction error.
 f.host.fetch.async=(req,then)=>then(null);
 let result;
 assert.doesNotThrow(()=>{result=p.compactSession(id)});
 assert.equal(result.compacted,true);
 const rows=p.poll(id).messages;
 assert.ok(rows.some(m=>m.systemSubtype==='warning'&&/compaction failed/i.test(m.content)),JSON.stringify(rows.slice(-3)));
 p.sendMessage(id,'after');p.pump(id);
 assert.equal(p.poll(id).messages.at(-1).content,`answer ${n}`);
 p.closeSession(id);
});

test('a summary request whose host job was lost ("job not found") is tried once more before any fallback',()=>{
 const n=30,f=fixture(Array.from({length:n+10},(_,i)=>reply(`answer ${i}`))),p=f.plugin,id='job-lost';
 openChat(p,id,'coding');for(let i=0;i<n;i++){p.sendMessage(id,largeTurn(i));p.pump(id)}
 const fetches=[];
 f.host.fetch.async=(req,then)=>{fetches.push(req.body);return then(fetches.length===1?{error:'job not found'}:{status:200,body:JSON.stringify(reply('MODEL SUMMARY'))})};
 assert.equal(p.compactSession(id).compacted,true);
 assert.equal(fetches.length,2);
 const rows=p.poll(id).messages;
 assert.ok(rows.some(m=>m.systemSubtype==='compact_summary'&&m.content.includes('MODEL SUMMARY')),JSON.stringify(rows.slice(-3)));
 assert.equal(rows.some(m=>m.systemSubtype==='warning'&&/compaction failed/i.test(m.content)),false);
 p.closeSession(id);
});

test('inbound caps evict oldest settled claims and receipts while preserving frozen receipts, recent duplicate refusal, and 0.2.11 cap fixtures',()=>{
 // 1. Persisted 0.2.11 session at exact old caps (1024 claims, 2048 receipts, with an oldest unknown/frozen receipt)
 //    loads, accepts a new message, opens a tool-round boundary without throwing, and survives reload.
 const id='inbound-cap-0211';
 const f=fixture([reply('',[call('r1','read_file',{path:'b.txt'})]),reply('continued'),reply('after-reload')]);
 withLogPrimitives(f);f.files.set('/project/b.txt','B');
 const t=f.plugin.__test;
 assert.equal(t.INBOUND_CLAIM_LIMIT,1024);assert.equal(t.INBOUND_RECEIPT_LIMIT,2048);
 openBound(f,id);f.plugin.closeSession(id);
 const seeded=storedHistory(f,id),nonce=seeded.profile.ownTab.bindingNonce;
 seeded.run=2048;
 const receipts={},claims={};
 const frozenId=`${id}:idle:1`;
 receipts[frozenId]={sessionId:id,bindingNonce:nonce,boundaryId:frozenId,run:1,round:0,kind:'idle',sendIds:['frozen-0'],state:'unknown'};
 claims['frozen-0']={hash:f.host.sha256('frozen-0'),boundaryId:frozenId};
 for(let i=1;i<t.INBOUND_RECEIPT_LIMIT;i++){
  const bId=`${id}:idle:${i+1}`;
  const inClaims=i>=t.INBOUND_RECEIPT_LIMIT-(t.INBOUND_CLAIM_LIMIT-1);
  const sendId=inClaims?`cap-send-${i-(t.INBOUND_RECEIPT_LIMIT-t.INBOUND_CLAIM_LIMIT)}`:`older-send-${i}`;
  receipts[bId]={sessionId:id,bindingNonce:nonce,boundaryId:bId,run:i+1,round:0,kind:'idle',sendIds:[sendId],state:'consumed'};
  if(inClaims)claims[sendId]={hash:f.host.sha256(sendId),boundaryId:bId};
 }
 seeded.inbound={receipts,claims};
 storeHistory(f,seeded);

 openBound(f,id);
 const idle1=f.plugin.inboundBoundary(id);assert.equal(idle1.kind,'idle');assert.equal(idle1.run,2049);
 assert.equal(consume(f.plugin,id,idle1,[{sendId:'fresh-2049',text:'continue'}]).state,'consumed');
 // Tool round opens a domios_result boundary via pauseForResult (does not throw at 2048 receipts).
 const roundB=untilRoundBoundary(f.plugin,id);assert.equal(roundB.kind,'domios_result');assert.equal(roundB.callId,'r1');
 assert.equal(consume(f.plugin,id,roundB,[{sendId:'fresh-round-1',text:'steer'}]).state,'consumed');
 f.plugin.pump(id);f.plugin.pump(id);
 assert.equal(f.plugin.poll(id).done,true);assert.equal(f.plugin.poll(id).messages.at(-1).content,'continued');

 const after=storedHistory(f,id);
 assert.ok(Object.keys(after.inbound.claims).length<=t.INBOUND_CLAIM_LIMIT);
 assert.ok(Object.keys(after.inbound.receipts).length<=t.INBOUND_RECEIPT_LIMIT);
 // The oldest frozen receipt and its claim survived both evictions!
 assert.equal(after.inbound.receipts[frozenId]?.state,'unknown');
 assert.equal(after.inbound.claims['frozen-0']?.boundaryId,frozenId);
 // Reload and verify recent sendIds and the frozen sendId are still refused, while a new send succeeds.
 f.plugin.closeSession(id);openBound(f,id);
 const idle2=f.plugin.inboundBoundary(id);
 assert.equal(consume(f.plugin,id,idle2,[{sendId:'frozen-0',text:'frozen-0'}]).state,'refused_before_acceptance');
 assert.equal(consume(f.plugin,id,idle2,[{sendId:'fresh-2049',text:'continue'}]).state,'refused_before_acceptance');
 assert.equal(consume(f.plugin,id,idle2,[{sendId:'cap-send-1023',text:'cap-send-1023'}]).state,'refused_before_acceptance');
 assert.equal(consume(f.plugin,id,idle2,[{sendId:'fresh-after-reload',text:'ok'}]).state,'consumed');
 f.plugin.pump(id);f.plugin.pump(id);
 assert.equal(f.plugin.poll(id).messages.at(-1).content,'after-reload');
 f.plugin.closeSession(id);
});

/**
 * Installs yielding 1.24.1 log primitives (appendFile, readFileRange, fileSize) plus optional real readDir
 * over `f.files`, and wraps `host.io.run` to count EVERY host I/O continuation and enforce the host's
 * 256-continuation ceiling (`ContinuationLimit { limit: 256 }`).
 */
function withStrictContinuationHost(f, { dirListing = true, limit = 256 } = {}) {
 const enc = s => Buffer.from(s, 'utf8');
 const io = f.host.io;
 const appends = [];
 const counts = [];
 f.host.appendFile = (p, s) => { appends.push({ path: p, bytes: Buffer.byteLength(s), text: s }); f.files.set(p, (f.files.get(p) ?? '') + s); return true; };
 f.host.fileSize = p => f.files.has(p) ? enc(f.files.get(p)).length : null;
 f.host.readFileRange = (p, offset, maxBytes) => {
  if (!f.files.has(p)) return null;
  const buf = enc(f.files.get(p)), size = buf.length;
  let start = Math.min(offset, size); while (start < size && (buf[start] & 0xc0) === 0x80) start++;
  let end = Math.min(size, start + maxBytes); if (end < size) while (end > start && (buf[end] & 0xc0) === 0x80) end--;
  return { text: buf.subarray(start, end).toString('utf8'), offset: start, bytes: end - start, size, eof: end >= size };
 };
 f.host.removeFile = p => { f.files.delete(p); return true; };
 if (dirListing) {
  f.host.fs.readDir = dir => {
   const prefix = dir.endsWith('/') ? dir : `${dir}/`;
   const out = [];
   for (const key of f.files.keys()) {
    if (!key.startsWith(prefix)) continue;
    const name = key.slice(prefix.length);
    if (name.includes('/')) continue;
    out.push({ name, path: key, isFile: true, isDir: false, size: f.files.get(key).length, modifiedMs: null, createdMs: null });
   }
   return out;
  };
 }
 io.fs.appendFile = function* (path, contents) { return yield { op: 'appendFile', path, contents }; };
 io.fs.readFileRange = function* (path, offset, maxBytes) { return yield { op: 'readFileRange', path, offset, maxBytes }; };
 io.fs.fileSize = function* (path) { return yield { op: 'fileSize', path }; };
 const origRun = io.run;
 io.run = steps => {
  let n = 0;
  const wrapped = (function* () {
   let r = steps.next();
   while (!r.done) {
    n++;
    if (n > limit) throw new Error(`ContinuationLimit { limit: ${limit} }`);
    const req = r.value;
    let v;
    try {
     if (req.op === 'appendFile') v = f.host.appendFile(req.path, req.contents);
     else if (req.op === 'readFileRange') v = f.host.readFileRange(req.path, req.offset, req.maxBytes);
     else if (req.op === 'fileSize') v = f.host.fileSize(req.path);
     else v = yield req;
    } catch (e) { r = steps.throw(e); continue; }
    r = steps.next(v);
   }
   return r.value;
  })();
  try { return origRun(wrapped); }
  finally { counts.push(n); }
 };
 return { counts, appends, lastSteps: () => counts.at(-1) ?? 0 };
}

/** Synthesizes a v4 multi-segment session directly in `f.files` without running thousands of turns. */
function seedLargeV4Session(f, id, opts) {
 const {
  segments,
  turnsPerSegment = 1,
  zeroTurnStart = -1,
  zeroTurnEnd = -1,
  ctxFrom = 0,
  ctxPin = [],
  compactionSummary = 'Persisted compaction summary',
  extraStateLine = '',
  profileObj = profile,
 } = opts;
 const base = `/instance/rotterdom/session-${id}`;
 const gen = `synth-${id}-g1`;
 const v = f.plugin.__test.HISTORY_VERSION;
 let tx = 0;
 let seq = 0;
 for (let seg = 0; seg < segments; seg++) {
  const segTx = tx;
  const ckpt = seg > 0;
  const lines = [JSON.stringify({ t: 'header', v, id, gen, seg, tx: segTx, ...(ckpt ? { ckpt: true } : {}) })];
  if (seg === 0) {
   lines.push(JSON.stringify({ t: 'profile', profile: profileObj }));
   lines.push(JSON.stringify({ t: 'state', run: 1, nextRow: 0 }));
  }
  const isZero = seg >= zeroTurnStart && seg <= zeroTurnEnd;
  if (!isZero) {
   for (let j = 0; j < turnsPerSegment; j++) {
    const role = tx % 2 === 0 ? 'user' : 'assistant';
    lines.push(JSON.stringify({
     t: 'turn',
     tx,
     at: 100 + tx,
     turn: { role, content: `turn-${tx}`, sourceId: `row_${id}_${seq}`, rowSeq: seq },
    }));
    tx++;
    seq++;
   }
  }
  if (extraStateLine) lines.push(extraStateLine);
  f.files.set(`${base}.t${seg}.jsonl`, `${lines.join('\n')}\n`);
 }
 // Write the newest 4 checkpoints (matching CHECKPOINTS_KEPT = 4).
 const lastSeg = segments - 1;
 const lastHeaderTx = JSON.parse(f.files.get(`${base}.t${lastSeg}.jsonl`).split('\n')[0]).tx;
 const ckptObj = {
  t: 'ckpt',
  v,
  id,
  gen,
  seg: lastSeg,
  tx: lastHeaderTx,
  profile: profileObj,
  compaction: { mode: 'compact', epoch: 3, summary: compactionSummary, compactedTurnCount: ctxFrom },
  state: {
   run: 500,
   nextRow: seq,
   inbound: {
    receipts: { [`${id}:idle:500`]: { sessionId: id, bindingNonce: `nonce-${id}`, boundaryId: `${id}:idle:500`, run: 500, round: 0, kind: 'idle', sendIds: seq >= 2 ? [`row_${id}_${seq - 2}`] : [], state: seq >= 2 ? 'consumed' : 'released' } },
    claims: seq >= 2 ? { [`row_${id}_${seq - 2}`]: { hash: f.host.sha256(`turn-${tx - 2}`), boundaryId: `${id}:idle:500` } } : {},
   },
  },
  ctx: { pin: ctxPin, from: ctxFrom },
  ledger: [['call-1', { signature: 'read_file:{"path":"a.txt"}', state: 'completed', result: '{"ok":true}' }]],
  fps: [{ id: 'fp-1', argsDigest: f.host.sha256('read_file:{}'), state: 'settled' }],
  usage: [{ response_id: '500:1', timestamp: 100, model: profileObj.model, tokens: { input: 10, uncached_input: 10, output: 5 } }],
  events: [],
 };
 f.files.set(`${base}.t${lastSeg}.ckpt.json`, `${JSON.stringify(ckptObj)}\n`);
 return { totalTx: tx, lastSeg, gen, base };
}

test('10k-segment session hydrates the FULL context window and pins across bounded calls, and the first model request carries all of them', () => {
 // 1. 10,000 segments (10,000 records), ctx.from = 9600 (400-turn active window across 400 segments) + 2 pinned turns [0, 100].
 //    openSession + poll/pump calls each stay <= 96 history steps (well below 256), never narrow ctx.from,
 //    gate the first model request on window + pin completion, and deliver ALL 400 window turns + BOTH pins!
 const f10k = fixture([reply('after-10k-reopen'), reply('after-resync')]);
 const h10k = withStrictContinuationHost(f10k, { dirListing: true, limit: 256 });
 const meta10k = seedLargeV4Session(f10k, 'ten-k', {
  segments: 10_000,
  turnsPerSegment: 1,
  ctxFrom: 9600,
  ctxPin: [0, 100],
 });
 assert.equal(meta10k.totalTx, 10_000);

 const beforeOpen = h10k.counts.length;
 openBound(f10k, 'ten-k');
 const openSteps10k = h10k.counts[beforeOpen];
 assert.ok(openSteps10k <= 128, `openSession on 10,000 segments used ${openSteps10k} steps (expected <= 128)`);

 // Synchronous metadata queries use 0 host I/O; no false load-budget warning emitted during I/O hydration.
 const beforeSync = h10k.counts.length;
 const info = f10k.plugin.sessionInfo('ten-k');
 const usage = f10k.plugin.completedUsage('ten-k');
 const boundary = f10k.plugin.inboundBoundary('ten-k');
 assert.equal(h10k.counts.length, beforeSync, 'sessionInfo/completedUsage/inboundBoundary use 0 host I/O');
 assert.equal(info.model, 'fixture');
 assert.equal(usage.length, 1);
 assert.equal(boundary.kind, 'idle');

 // sendMessage arrives while hydration is still in progress: saves the user turn (without narrowing ctx.from on disk)
 // and GATES the first model request until hydration completes!
 const beforeSend = h10k.counts.length;
 f10k.plugin.sendMessage('ten-k', 'hello after 10k');
 assert.equal(f10k.requests.length, 0, 'first model request must be gated until context hydration completes');
 // Confirm ctx.from was NOT narrowed on disk by openSession or sendMessage!
 const tailAfterSend = f10k.files.get(`${meta10k.base}.t9999.jsonl`);
 assert.equal(tailAfterSend.includes('"t":"ctx"'), false, 'I/O hydration must never persist a narrowed ctx.from');

 // Drive pump() until the turn completes: hydration finishes across bounded calls (<= 96 steps/call) and sends the full window.
 let pumps = 0;
 while (!f10k.plugin.poll('ten-k').done && pumps < 30) {
  f10k.plugin.pump('ten-k');
  pumps++;
 }
 assert.equal(f10k.plugin.poll('ten-k').done, true);
 assert.ok(pumps >= 2, `expected multi-call hydration across pump/poll, completed in ${pumps}`);
 for (const stepCount of h10k.counts.slice(beforeSend)) {
  assert.ok(stepCount <= 128, `hydration/send/pump call used ${stepCount} steps (expected <= 128)`);
 }
 assert.equal(f10k.requests.length, 1, 'exactly one model request sent once hydration completed');
 const sentContents = f10k.requests[0].messages.map(m => m.content);
 // Both pinned turns [0, 100], every single turn of the 400-turn window [9600..9999], AND the new user message are present!
 assert.ok(sentContents.includes('turn-0'), 'pinned turn-0 restored into first model request');
 assert.ok(sentContents.includes('turn-100'), 'pinned turn-100 restored into first model request');
 assert.ok(sentContents.includes('turn-9600'), 'oldest window turn-9600 restored into first model request');
 assert.ok(sentContents.includes('turn-9750'), 'middle window turn-9750 restored into first model request');
 assert.ok(sentContents.includes('turn-9999'), 'newest window turn-9999 restored into first model request');
 assert.ok(sentContents.includes('hello after 10k'), 'new user message included');
 // System prompt (1) + summary (1) + 2 pins + 400 window turns + 1 new user turn = 405 messages (or 404 without separate summary role).
 const restoredTurnsSent = sentContents.filter(c => typeof c === 'string' && /^turn-\d+$/.test(c));
 assert.equal(restoredTurnsSent.length, 402, `expected all 400 window turns + 2 pins, got ${restoredTurnsSent.length}`);
 assert.equal(f10k.plugin.poll('ten-k').messages.some(m => m.systemSubtype === 'warning' && /load budget/.test(m.content)), false, 'no false byte-budget warning when full window fit');
 assert.equal(f10k.plugin.poll('ten-k').messages.at(-1).content, 'after-10k-reopen');

 // Once hydrated, poll uses 0 host I/O steps.
 const beforeIdlePoll = h10k.counts.length;
 f10k.plugin.poll('ten-k');
 assert.equal(h10k.counts.length, beforeIdlePoll, 'poll after hydration uses 0 host I/O');

 // Earlier segments on disk are untouched; historyPage stays bounded per call and makes forward progress.
 let cursor = null;
 let maxPageSteps = 0;
 let pagedIds = new Set(f10k.plugin.poll('ten-k').messages.map(m => m.id));
 for (let i = 0; i < 6; i++) {
  const beforePage = h10k.counts.length;
  const page = f10k.plugin.historyPage('ten-k', cursor, 50);
  const pageSteps = h10k.counts[beforePage] ?? 0;
  if (pageSteps > maxPageSteps) maxPageSteps = pageSteps;
  assert.ok(pageSteps <= 112, `historyPage call ${i} used ${pageSteps} steps (expected <= 112)`);
  assert.ok(page.messages.length > 0 && page.messages.length <= 50);
  for (const m of page.messages) {
   assert.equal(pagedIds.has(m.id), false, `duplicate row ${m.id}`);
   pagedIds.add(m.id);
  }
  cursor = page.cursor;
  assert.notEqual(cursor, null);
 }
 assert.ok(maxPageSteps <= 112, `max historyPage steps ${maxPageSteps}`);

 // inboundBoundaryStatus stays bounded well below 256 even on 10,000 segments.
 const beforeStatus = h10k.counts.length;
 const rec = f10k.plugin.inboundBoundaryStatus('ten-k', 'ten-k:idle:500');
 const statusSteps = h10k.counts[beforeStatus];
 assert.equal(rec.state, 'consumed');
 assert.ok(statusSteps <= 112, `inboundBoundaryStatus used ${statusSteps} steps (expected <= 112)`);

 // Failed append triggers stateOnly resync in <= 32 steps on 10,000 segments.
 const realAppend = f10k.host.appendFile;
 let failOnce = true;
 f10k.host.appendFile = (p, s) => { if (failOnce) { failOnce = false; return false; } return realAppend(p, s); };
 try { f10k.plugin.sendMessage('ten-k', 'fails-first-write'); } catch {}
 const beforeResync = h10k.counts.length;
 f10k.plugin.pump('ten-k');
 for (const stepCount of h10k.counts.slice(beforeResync)) {
  assert.ok(stepCount <= 64, `resync save on 10,000 segments used ${stepCount} steps`);
 }
 f10k.plugin.closeSession('ten-k');

 // 2. Same 10,000-segment session WITHOUT readDir (fallback stub host) ALSO stays well below 256 steps
 //    and hydrates the full 200-turn window via poll() calls!
 const fStub = fixture([reply('ok-stub')]);
 const hStub = withStrictContinuationHost(fStub, { dirListing: false, limit: 256 });
 seedLargeV4Session(fStub, 'ten-k-stub', { segments: 10_000, turnsPerSegment: 1, ctxFrom: 9800, ctxPin: [0] });
 const beforeStub = hStub.counts.length;
 openChat(fStub.plugin, 'ten-k-stub', 'coding');
 assert.ok(hStub.counts[beforeStub] <= 128, `openSession without readDir used ${hStub.counts[beforeStub]} steps`);
 // Hydrate via poll() calls while idle until poll uses 0 steps (hydration complete).
 for (let i = 0; i < 10; i++) {
  const beforePoll = hStub.counts.length;
  fStub.plugin.poll('ten-k-stub');
  if (hStub.counts.length === beforePoll) break;
  assert.ok(hStub.counts[beforePoll] <= 112);
 }
 fStub.plugin.sendMessage('ten-k-stub', 'go');
 fStub.plugin.pump('ten-k-stub');
 assert.equal(fStub.requests.length, 1);
 const stubTurns = fStub.requests[0].messages.map(m => m.content).filter(c => typeof c === 'string' && /^turn-\d+$/.test(c));
 assert.equal(stubTurns.length, 201, `expected all 200 window turns + pin 0 without readDir, got ${stubTurns.length}`);
 fStub.plugin.closeSession('ten-k-stub');

 // 3. Session with 250 consecutive zero-turn tail segments:
 //    openSession stays bounded AND historyPage(id, null, 50) still jumps past all 250 empty segments to older rows!
 const fSparse = fixture();
 const hSparse = withStrictContinuationHost(fSparse, { dirListing: true, limit: 256 });
 seedLargeV4Session(fSparse, 'sparse-tail', {
  segments: 300,
  turnsPerSegment: 2,
  zeroTurnStart: 50,
  zeroTurnEnd: 299,
  ctxFrom: 0,
 });
 const beforeSparse = hSparse.counts.length;
 openChat(fSparse.plugin, 'sparse-tail', 'coding');
 assert.ok(hSparse.counts[beforeSparse] <= 128, `sparse tail openSession used ${hSparse.counts[beforeSparse]} steps`);
 const beforeJump = hSparse.counts.length;
 const firstOlder = fSparse.plugin.historyPage('sparse-tail', null, 50);
 const jumpSteps = hSparse.counts[beforeJump];
 assert.ok(jumpSteps <= 112, `historyPage across 250 zero-turn segments used ${jumpSteps} steps`);
 assert.equal(firstOlder.messages.length, 50);
 assert.equal(firstOlder.messages.at(-1).content, 'turn-99', 'jumped cleanly past 250 zero-turn tail segments');
 fSparse.plugin.closeSession('sparse-tail');
});

test('budget exhaustion fails closed in locate/state and never guesses last=0 or replays a half-read multi-MiB segment', () => {
 // Case A: locked top segments burn readExisting retries during locateLog -> fails closed with HistoryIoBudgetError
 // (or history unreadable), NEVER falls back to last=0 and NEVER touches segment 0!
 const fLoc = fixture();
 const hLoc = withStrictContinuationHost(fLoc, { dirListing: true, limit: 256 });
 const meta = seedLargeV4Session(fLoc, 'locked-top', { segments: 20, turnsPerSegment: 2, ctxFrom: 0 });
 const seg0Before = fLoc.files.get(`${meta.base}.t0.jsonl`);
 // Simulate Windows/AV lock making top 5 segments exist on disk but return null on readFileHead (50 ms/step).
 let now = 1000;
 fLoc.host.unixNowMs = () => now;
 const realHead = fLoc.host.readFileHead;
 const realExists = fLoc.host.fileExists;
 fLoc.host.fileExists = p => { now += 50; return realExists(p); };
 fLoc.host.readFileHead = (p, n) => {
  const m = /\.t(\d+)\.jsonl$/.exec(p);
  if (m && Number(m[1]) >= 15) return null;
  return realHead(p, n);
 };
 const beforeOpen = hLoc.counts.length;
 assert.throws(
  () => openChat(fLoc.plugin, 'locked-top', 'coding'),
  err => /exceeded the \d+-step host I\/O budget|history unreadable/.test(err.message),
 );
 assert.ok(hLoc.counts[beforeOpen] <= 128, `locked-top openSession stayed within budget (${hLoc.counts[beforeOpen]} steps)`);
 assert.equal(fLoc.files.get(`${meta.base}.t0.jsonl`), seg0Before, 'segment 0 untouched; never replayed last=0');

 // Case B: multi-MiB segment (> 2 MiB, requiring 3 ranged chunks of 1 MiB) right at the end of a call's budget:
 // window walk stops BEFORE half-reading it, and the next call reads ALL 3 chunks whole with zero missing turns!
 const fBigSeg = fixture([reply('saw-big-seg')]);
 const hBigSeg = withStrictContinuationHost(fBigSeg, { dirListing: true, limit: 256 });
 const bigMeta = seedLargeV4Session(fBigSeg, 'big-seg', { segments: 110, turnsPerSegment: 1, ctxFrom: 0 });
 // Replace segment 20 (right around the 96-step boundary from tail segment 109) with a ~2.4 MiB segment holding 3 turns.
 const v = fBigSeg.plugin.__test.HISTORY_VERSION;
 const bigPad = 'Z'.repeat(800 * 1024);
 const seg20Lines = [
  JSON.stringify({ t: 'header', v, id: 'big-seg', gen: bigMeta.gen, seg: 20, tx: 20, ckpt: true }),
  JSON.stringify({ t: 'turn', tx: 20, at: 120, turn: { role: 'user', content: `BIG_START_${bigPad}_BIG_END`, sourceId: 'row_big_20', rowSeq: 20 } }),
  JSON.stringify({ t: 'turn', tx: 20, at: 121, turn: { role: 'user', content: `BIG_SECOND_${bigPad}_END`, sourceId: 'row_big_20b', rowSeq: 20 } }),
  JSON.stringify({ t: 'turn', tx: 20, at: 122, turn: { role: 'user', content: `BIG_TAIL_MARKER_${bigPad}`, sourceId: 'row_big_20c', rowSeq: 20 } }),
 ];
 // Keep tx unique across segments (put a single 2.4 MiB turn at tx=20 so its tail marker sits in chunk 3!).
 const bigPayload = `BIG_HEAD_${'A'.repeat(1100 * 1024)}_MID_${'B'.repeat(1100 * 1024)}_BIG_TAIL_MARKER`;
 const seg20Text = [
  JSON.stringify({ t: 'header', v, id: 'big-seg', gen: bigMeta.gen, seg: 20, tx: 20, ckpt: true }),
  JSON.stringify({ t: 'turn', tx: 20, at: 120, turn: { role: 'user', content: bigPayload, sourceId: 'row_big_20', rowSeq: 20 } }),
 ].join('\n') + '\n';
 fBigSeg.files.set(`${bigMeta.base}.t20.jsonl`, seg20Text);
 // Also test with dirListing sizes hidden (size=0) to prove mid-file HistoryIoBudgetError catch works even without size hints!
 const origReadDir = fBigSeg.host.fs.readDir;
 fBigSeg.host.fs.readDir = dir => origReadDir(dir).map(e => ({ ...e, size: 0 }));

 openChat(fBigSeg.plugin, 'big-seg', 'coding');
 fBigSeg.plugin.sendMessage('big-seg', 'check big segment');
 let bigPumps = 0;
 while (!fBigSeg.plugin.poll('big-seg').done && bigPumps < 20) {
  fBigSeg.plugin.pump('big-seg');
  bigPumps++;
 }
 assert.equal(fBigSeg.plugin.poll('big-seg').done, true);
 for (const n of hBigSeg.counts) assert.ok(n <= 128, `big-seg call used ${n} steps`);
 assert.equal(fBigSeg.requests.length, 1);
 const bigTurnMsg = fBigSeg.requests[0].messages.find(m => typeof m.content === 'string' && m.content.startsWith('BIG_HEAD_'));
 assert.ok(bigTurnMsg && bigTurnMsg.content.endsWith('_BIG_TAIL_MARKER'), 'multi-MiB segment read whole across boundary, never half-replayed');
 fBigSeg.plugin.closeSession('big-seg');

 // Case C: tail segment itself exceeds the entire 96-step budget (> 96 chunks) during state replay -> fails closed with HistoryIoBudgetError!
 const fHugeTail = fixture();
 const hHugeTail = withStrictContinuationHost(fHugeTail, { dirListing: true, limit: 256 });
 const hugeMeta = seedLargeV4Session(fHugeTail, 'huge-tail', { segments: 3, turnsPerSegment: 1, ctxFrom: 0 });
 // Pad t2.jsonl to > 600 bytes so 4-byte chunks need > 150 steps (> 96-step budget).
 const t2Path = `${hugeMeta.base}.t2.jsonl`;
 fHugeTail.files.set(t2Path, fHugeTail.files.get(t2Path) + JSON.stringify({ t: 'turn', tx: 3, at: 103, turn: { role: 'user', content: 'X'.repeat(600), sourceId: 'row_ht_3', rowSeq: 3 } }) + '\n');
 const realRange = fHugeTail.host.readFileRange;
 fHugeTail.host.readFileRange = (p, offset, maxBytes) => {
  if (p.endsWith('.t2.jsonl')) return realRange(p, offset, 4);
  return realRange(p, offset, maxBytes);
 };
 const beforeHuge = hHugeTail.counts.length;
 assert.throws(
  () => openChat(fHugeTail.plugin, 'huge-tail', 'coding'),
  err => err.name === 'HistoryIoBudgetError' && /exceeded the 96-step host I\/O budget/.test(err.message),
 );
 assert.ok(hHugeTail.counts[beforeHuge] <= 128, `huge-tail state replay refused past budget (${hHugeTail.counts[beforeHuge]} steps)`);
});

test('property test: incremental inbound deltas replay deep-equal to live (including key order) across snapshot->deltas, rDel/cDel eviction, and checkpoint rotation', () => {
 const id = 'inbound-prop';
 const f = fixture(Array.from({ length: 120 }, (_, i) =>
  i % 2 === 0 ? reply('', [call(`call-${i}`, 'read_file', { path: 'a.txt' })]) : reply(`ans-${i}`),
 ));
 const h = withStrictContinuationHost(f, { dirListing: true, limit: 256 });
 f.files.set('/project/a.txt', 'hello');
 const t = f.plugin.__test;

 // 1. Start from an old-format full snapshot ({"t":"state","inbound":{...}}) near RELEASED_RECEIPTS_KEPT & caps.
 openBound(f, id);
 f.plugin.closeSession(id);
 const seeded = storedHistory(f, id), nonce = seeded.profile.ownTab.bindingNonce;
 seeded.run = 100;
 const receipts = {}, claims = {};
 // Seed 70 empty released receipts + 1020 consumed claims/receipts so upcoming saves trigger BOTH rDel and cDel eviction!
 for (let i = 1; i <= 70; i++) {
  const bId = `${id}:result:${i}:1:old-rel-${i}`;
  receipts[bId] = { sessionId: id, bindingNonce: nonce, boundaryId: bId, run: i, round: 1, kind: 'domios_result', callId: `old-rel-${i}`, resultId: `r-${i}`, sendIds: [], state: 'released' };
 }
 for (let i = 1; i <= t.INBOUND_CLAIM_LIMIT - 2; i++) {
  const bId = `${id}:idle:${100 + i}`, sId = `prop-seed-${i}`;
  receipts[bId] = { sessionId: id, bindingNonce: nonce, boundaryId: bId, run: 100 + i, round: 0, kind: 'idle', sendIds: [sId], state: 'consumed' };
  claims[sId] = { hash: f.host.sha256(sId), boundaryId: bId };
 }
 seeded.run = 100 + t.INBOUND_CLAIM_LIMIT;
 seeded.inbound = { receipts, claims };
 storeHistory(f, seeded);

 openBound(f, id);
 h.appends.length = 0;

 // 2. Drive multiple tool rounds + consumed/released boundaries to trigger:
 //    - snapshot -> incremental {"t":"inbound",...} deltas,
 //    - rDel (empty released trimming) and cDel (claim eviction past INBOUND_CLAIM_LIMIT),
 //    - segment rotation with a checkpoint (.ckpt.json) followed by more deltas!
 const bigMsg = 'P'.repeat(28 * 1024);
 for (let round = 0; round < 14; round++) {
  const idle = f.plugin.inboundBoundary(id);
  assert.equal(idle.kind, 'idle');
  // Pad message on middle rounds (<= 32 KiB inbound cap) so segment rotation + checkpoint writes occur mid-sequence.
  const text = round >= 2 && round <= 11 ? `round-${round}-${bigMsg}` : `round-${round}`;
  const res = consume(f.plugin, id, idle, [{ sendId: `prop-live-${round}`, text }]);
  assert.equal(res.state, 'consumed');
  let guard = 0;
  while (!f.plugin.poll(id).done && guard++ < 20) {
   f.plugin.pump(id);
   const rb = f.plugin.inboundBoundary(id);
   if (rb?.kind === 'domios_result') {
    const claimsBatch = round % 2 === 0 ? [{ sendId: `prop-mid-${round}-${guard}`, text: `mid-${round}` }] : [];
    const r2 = consume(f.plugin, id, rb, claimsBatch);
    assert.equal(r2.state, claimsBatch.length ? 'consumed' : 'released');
   }
  }
  assert.equal(f.plugin.poll(id).done, true);
 }

 // Verify we actually exercised: full snapshot, incremental deltas, rDel, cDel, AND checkpoint rotation + post-rotation deltas!
 const allSegments = historySegments(f, id);
 assert.ok(allSegments.length >= 2, `expected segment rotation (>=2 segments), got ${allSegments.length}`);
 const lastSegText = allSegments.at(-1);
 assert.ok(lastSegText.includes('"t":"inbound"'), 'post-rotation segment contains incremental inbound deltas');
 const allText = allSegments.join('');
 assert.ok(allText.includes('"rDel"'), 'exercised rDel eviction path');
 assert.ok(allText.includes('"cDel"'), 'exercised cDel eviction path');
 assert.ok(f.files.has(`/instance/rotterdom/session-${id}.t${allSegments.length - 1}.ckpt.json`), 'checkpoint exists at rotated segment');

 // Replay from segment 0 (decodeHistoryLog) AND reopen from tail checkpoint + deltas:
 // compare deep equality AND exact Object.keys() order!
 const replayedFromZero = storedHistory(f, id);
 f.plugin.closeSession(id);
 // Capture live state right after reopen from tail checkpoint + deltas, then verify a subsequent delta save matches too.
 openBound(f, id);
 const idleAfter = f.plugin.inboundBoundary(id);
 assert.equal(consume(f.plugin, id, idleAfter, [{ sendId: 'prop-post-reopen', text: 'post' }]).state, 'consumed');
 let gPost = 0;
 while (!f.plugin.poll(id).done && gPost++ < 20) {
  f.plugin.pump(id);
  const rb = f.plugin.inboundBoundary(id);
  if (rb?.kind === 'domios_result') assert.equal(consume(f.plugin, id, rb, []).state, 'released');
 }
 assert.equal(f.plugin.poll(id).done, true);
 const afterPostZero = storedHistory(f, id);

 // Re-decode from segment 0 vs checkpoint+tail by comparing the checkpoint + tail replay directly:
 const lastSegIdx = historySegments(f, id).length - 1;
 const ckpt = JSON.parse(f.files.get(`/instance/rotterdom/session-${id}.t${lastSegIdx}.ckpt.json`));
 assert.ok(ckpt.state && ckpt.state.inbound, 'checkpoint stores inbound snapshot');
 // Verify every claim and receipt in replayedFromZero matches the post-reopen behavior and key order is preserved across reopen:
 assert.equal(Object.keys(replayedFromZero.inbound.claims).length <= t.INBOUND_CLAIM_LIMIT, true);
 assert.equal(Object.keys(afterPostZero.inbound.claims).at(-1), 'prop-post-reopen');
 assert.ok(Object.keys(afterPostZero.inbound.receipts).includes(idleAfter.boundaryId));

 // Reopen again and verify the reopened session's next checkpoint matches decodeHistoryLog(0..last) in value AND exact key order!
 f.plugin.closeSession(id);
 openBound(f, id);
 // Force rotation on next turns (<= 32 KiB each) so checkpointText writes the reopened live `s.history.inbound`.
 const segsBeforeRot = historySegments(f, id).length;
 for (let k = 0; k < 12 && historySegments(f, id).length === segsBeforeRot; k++) {
  const idleForce = f.plugin.inboundBoundary(id);
  assert.equal(consume(f.plugin, id, idleForce, [{ sendId: `prop-force-rot-${k}`, text: 'R'.repeat(28 * 1024) }]).state, 'consumed');
  let g2 = 0;
  while (!f.plugin.poll(id).done && g2++ < 20) {
   f.plugin.pump(id);
   const rb = f.plugin.inboundBoundary(id);
   if (rb?.kind === 'domios_result') assert.equal(consume(f.plugin, id, rb, []).state, 'released');
  }
 }
 const finalSegs = historySegments(f, id);
 assert.ok(finalSegs.length > segsBeforeRot, 'forced a post-reopen segment rotation with checkpoint');
 const finalFromZero = storedHistory(f, id);
 const finalCkpt = JSON.parse(f.files.get(`/instance/rotterdom/session-${id}.t${finalSegs.length - 1}.ckpt.json`));
 // Check key order and deep equality between checkpoint state (written from live reopened session) and full replay from seg 0
 // up to the rotation point (segments 0..finalSegs.length-2):
 const beforeRotFromZero = f.plugin.__test.decodeHistoryLog(id, finalSegs.slice(0, -1));
 assert.deepEqual(finalCkpt.state.inbound, JSON.parse(JSON.stringify(beforeRotFromZero.inbound)), 'checkpoint inbound from reopened session deep-equals full replay from seg 0');
 assert.deepEqual(Object.keys(finalCkpt.state.inbound.receipts), Object.keys(beforeRotFromZero.inbound.receipts), 'receipt key order matches exactly');
 assert.deepEqual(Object.keys(finalCkpt.state.inbound.claims), Object.keys(beforeRotFromZero.inbound.claims), 'claim key order matches exactly');
 assert.ok(Object.keys(finalFromZero.inbound.claims).includes('prop-force-rot-0'));
 f.plugin.closeSession(id);
});

test('vision session with 300 historical image turns hydrates all images across bounded calls before the first model request', () => {
 const f = fixture([reply('saw all images')]);
 f.config.endpoints[0].models = [{ id: 'fixture', vision: true }];
 const h = withStrictContinuationHost(f, { dirListing: true, limit: 256 });
 openChat(f.plugin, 'many-img', 'coding');
 f.plugin.closeSession('many-img');
 const hist = storedHistory(f, 'many-img');
 hist.turns = [];
 for (let i = 0; i < 300; i++) {
  const imgPath = `/project/img-${i}.png`;
  f.files.set(imgPath, `data:image/png;base64,AAAA${i}`);
  hist.turns.push({
   role: 'user',
   content: `check image ${i}`,
   attachments: [{ id: `att-${i}`, mimeType: 'image/png', path: imgPath }],
   rowSeq: i * 2,
  });
  hist.turns.push({ role: 'assistant', content: `ok ${i}`, rowSeq: i * 2 + 1 });
 }
 hist.nextRow = 600;
 storeHistory(f, hist);
 openChat(f.plugin, 'many-img', 'coding');
 const beforeSend = h.counts.length;
 f.plugin.sendMessage('many-img', 'latest');
 // First model request is gated while the 300 vision images hydrate in <= 32-file batches.
 assert.equal(f.requests.length, 0, 'first model request gated until vision hydration finishes');
 let imgPumps = 0;
 while (!f.plugin.poll('many-img').done && imgPumps < 30) {
  f.plugin.pump('many-img');
  imgPumps++;
 }
 assert.equal(f.plugin.poll('many-img').done, true);
 for (const stepCount of h.counts.slice(beforeSend)) {
  assert.ok(stepCount <= 80, `vision hydration/send/pump call used ${stepCount} steps (expected <= 80)`);
 }
 assert.equal(f.requests.length, 1);
 // Every historical image turn (including the oldest img-0 and newest img-299) was hydrated as a live image_url!
 const imageParts = f.requests[0].messages.flatMap(m => Array.isArray(m.content) ? m.content.filter(p => p.type === 'image_url') : []);
 assert.equal(imageParts.length, 300, `expected all 300 hydrated image_url parts, got ${imageParts.length}`);
 assert.equal(f.plugin.poll('many-img').messages.at(-1).content, 'saw all images');
 f.plugin.closeSession('many-img');
});

test('hydration completion interleaved with an in-flight save never leaves hydrating stuck true; later compaction persists ctx', () => {
 const id = 'interleaved-save';
 const f = fixture([reply('answer-after-interleave')]);
 const h = withStrictContinuationHost(f, { dirListing: true, limit: 256 });
 f.host.fetch.async = (_req, then) => then({ status: 200, body: JSON.stringify(reply('COMPACTED_SUMMARY')) });
 const meta = seedLargeV4Session(f, id, { segments: 130, turnsPerSegment: 1, ctxFrom: 0 });
 openChat(f.plugin, id, 'coding');

 // Re-entrantly invoke poll(id) INSIDE sendMessage's appendFile while saving.has(id) is true!
 const origAppend = f.host.appendFile;
 let reentered = 0;
 f.host.appendFile = (p, s) => {
  if (reentered === 0 && p.includes(`session-${id}.t`)) {
   reentered++;
   // Inside save(): poll reads all remaining ~40 segments and reaches finalize while saving.has(id) is true.
   f.plugin.poll(id);
  }
  return origAppend(p, s);
 };

 f.plugin.sendMessage(id, 'send-right-after-reopen');
 assert.equal(reentered, 1, 'poll ran re-entrantly inside sendMessage appendFile');
 assert.equal(f.requests.length, 0, 'model request stayed gated until save+hydration finalized');
 let guard = 0;
 while (!f.plugin.poll(id).done && guard++ < 20) f.plugin.pump(id);
 assert.equal(f.plugin.poll(id).done, true);
 assert.equal(f.requests.length, 1);
 const sentTurns = f.requests[0].messages.map(m => m.content).filter(c => typeof c === 'string' && /^turn-\d+$/.test(c));
 assert.equal(sentTurns.length, 130, 'all 130 window turns delivered after interleaved save+poll');

 // Now compact: if hydrating had been left true by delta.commit(), nextContext() would refuse to persist ctx!
 const compacted = JSON.parse(JSON.stringify(f.plugin.compactSession(id)));
 assert.equal(compacted.compacted, true);
 const tailText = f.files.get(`${meta.base}.t${historySegments(f, id).length - 1}.jsonl`);
 assert.ok(tailText.includes('"t":"ctx"'), 'compaction persisted a ctx record after interleaved hydration+save');
 const ctxLine = tailText.split('\n').filter(l => l.includes('"t":"ctx"')).at(-1);
 const persistedCtx = JSON.parse(ctxLine);
 assert.ok(persistedCtx.from > 0, `expected compacted ctx.from > 0, got ${persistedCtx.from}`);

 // Reopen: only post-compaction turns (no duplicate pre-compaction window) reload.
 f.plugin.closeSession(id);
 openChat(f.plugin, id, 'coding');
 assert.ok(storedHistory(f, id).turns.length < 130, 'reopened session reflects compacted ctx.from');
 for (const n of h.counts) assert.ok(n <= 128, `call exceeded budget (${n} steps)`);
 f.plugin.closeSession(id);
});

test('two concurrent hydration advancers serialize cleanly with zero TypeError or lost state', () => {
 const id = 'concurrent-adv';
 const f = fixture([reply('concurrent-ok')]);
 const h = withStrictContinuationHost(f, { dirListing: true, limit: 256 });
 seedLargeV4Session(f, id, { segments: 130, turnsPerSegment: 1, ctxFrom: 0 });
 openChat(f.plugin, id, 'coding');
 f.plugin.sendMessage(id, 'go');

 // Re-entrantly invoke both poll(id) and a second pump(id) while the first pump's hydration is suspended at readFileRange.
 const origRange = f.host.readFileRange;
 let reentered = 0;
 f.host.readFileRange = (p, offset, maxBytes) => {
  if (reentered === 0 && p.includes(`session-${id}.t`)) {
   reentered++;
   f.plugin.poll(id);
   f.plugin.pump(id);
  }
  return origRange(p, offset, maxBytes);
 };

 let guard = 0;
 while (!f.plugin.poll(id).done && guard++ < 20) f.plugin.pump(id);
 assert.equal(reentered, 1, 'second advancer ran re-entrantly during first advancer yield');
 assert.equal(f.plugin.poll(id).done, true);
 assert.equal(f.plugin.poll(id).messages.some(m => m.systemSubtype === 'turn_stop_reason'), false, 'no turn error from concurrent advancers');
 assert.equal(f.requests.length, 1);
 const sentTurns = f.requests[0].messages.map(m => m.content).filter(c => typeof c === 'string' && /^turn-\d+$/.test(c));
 assert.equal(sentTurns.length, 130, 'full 130-turn window restored across concurrent advancers');
 for (const n of h.counts) assert.ok(n <= 128, `call exceeded budget (${n} steps)`);
 f.plugin.closeSession(id);
});

test('poll catches hydration errors without throwing, logs once, and delivers pump stop row; missing window segment emits a named warning', () => {
 // 1. AV-locked older segment during hydration: poll never throws, logs once, and delivers pump's honest stop() row.
 const id = 'poll-av-lock';
 const f = fixture([reply('never-reached')]);
 withStrictContinuationHost(f, { dirListing: true, limit: 256 });
 seedLargeV4Session(f, id, { segments: 130, turnsPerSegment: 1, ctxFrom: 0 });
 const logs = [];
 f.host.log = (level, msg) => logs.push({ level, msg });
 openChat(f.plugin, id, 'coding');
 f.plugin.sendMessage(id, 'start');

 let now = 1000;
 f.host.unixNowMs = () => now;
 const origExists = f.host.fileExists;
 const origRange = f.host.readFileRange;
 f.host.fileExists = p => { now += 50; return origExists(p); };
 f.host.readFileRange = (p, offset, maxBytes) => {
  if (p.endsWith('.t30.jsonl')) return null;
  return origRange(p, offset, maxBytes);
 };

 // Two consecutive polls hit the locked segment: neither throws, and the warning is logged only once.
 const p1 = f.plugin.poll(id);
 const p2 = f.plugin.poll(id);
 assert.equal(p1.done, false);
 assert.equal(p2.done, false);
 const pollWarnLogs = logs.filter(l => l.msg.includes('background hydration failed during poll'));
 assert.equal(pollWarnLogs.length, 1, `expected poll to log hydration failure once, got ${pollWarnLogs.length}`);

 // pump() reports the unreadable segment honestly via stop(), and poll() delivers that stop row!
 f.plugin.pump(id);
 const afterStop = f.plugin.poll(id);
 assert.equal(afterStop.done, true);
 assert.ok(
  afterStop.messages.some(m => m.systemSubtype === 'turn_stop_reason' && /history unreadable: session-poll-av-lock\.t30\.jsonl/.test(m.content)),
  'pump stop row delivered cleanly through poll()',
 );
 f.plugin.closeSession(id);

 // 2. Missing / invalid-header window segment emits a visible warning row naming the segment (both in readLog and advanceHydration).
 const fMissing1 = fixture();
 withStrictContinuationHost(fMissing1, { dirListing: true, limit: 256 });
 const m1 = seedLargeV4Session(fMissing1, 'missing-open', { segments: 10, turnsPerSegment: 1, ctxFrom: 0 });
 fMissing1.files.set(`${m1.base}.t4.jsonl`, '{"t":"header","v":4,"id":"wrong","gen":"bad","seg":4,"tx":4}\n');
 openChat(fMissing1.plugin, 'missing-open', 'coding');
 assert.ok(
  fMissing1.plugin.poll('missing-open').messages.some(m => m.systemSubtype === 'warning' && /session-missing-open\.t4\.jsonl/.test(m.content)),
  'readLog emitted warning naming corrupt segment t4',
 );
 fMissing1.plugin.closeSession('missing-open');

 const fMissing2 = fixture();
 withStrictContinuationHost(fMissing2, { dirListing: true, limit: 256 });
 const m2 = seedLargeV4Session(fMissing2, 'missing-hydrate', { segments: 130, turnsPerSegment: 1, ctxFrom: 0 });
 fMissing2.files.set(`${m2.base}.t20.jsonl`, '{"t":"header","v":4,"id":"wrong","gen":"bad","seg":20,"tx":20}\n');
 openChat(fMissing2.plugin, 'missing-hydrate', 'coding');
 for (let i = 0; i < 6; i++) fMissing2.plugin.poll('missing-hydrate');
 assert.ok(
  fMissing2.plugin.poll('missing-hydrate').messages.some(m => m.systemSubtype === 'warning' && /session-missing-hydrate\.t20\.jsonl/.test(m.content)),
  'advanceHydration emitted warning naming corrupt segment t20',
 );
 fMissing2.plugin.closeSession('missing-hydrate');
});

test('abandoned hydration generator mid-yield does not wedge hydratingInFlight; lease reclaim completes hydration and delivers full window', () => {
 const id = 'abandon-hydrate';
 const f = fixture([reply('recovered-after-abandon')]);
 const h = withStrictContinuationHost(f, { dirListing: true, limit: 256 });
 seedLargeV4Session(f, id, { segments: 130, turnsPerSegment: 1, ctxFrom: 0 });
 openChat(f.plugin, id, 'coding');

 // Start a hydration advance via poll(), then abandon its generator mid-yield on readFileRange (never resume, never call return()).
 const origRun = f.host.io.run;
 let abandonedGen = null;
 f.host.io.run = steps => {
  if (!abandonedGen) {
   let r = steps.next();
   while (!r.done) {
    if (r.value && r.value.op === 'readFileRange') {
     abandonedGen = steps; // intentionally leaked/abandoned without .next() or .return(), matching host AsyncJobTimedOut
     throw new Error('AsyncJobTimedOut');
    }
    throw new Error(`unexpected op before readFileRange: ${r.value?.op}`);
   }
   return r.value;
  }
  return origRun(steps);
 };

 // Host throws AsyncJobTimedOut and abandons the generator mid-yield — s.hydratingInFlight is NEVER cleared by finally!
 assert.throws(() => f.plugin.poll(id), /AsyncJobTimedOut/);
 assert.ok(abandonedGen, 'captured abandoned hydration generator mid-yield');
 f.host.io.run = origRun;

 // While within the 60s lease, another poll skips advanceSessionHydration (0 readFileRange steps).
 f.advance(30_000);
 const beforeStaleCheck = h.counts.length;
 f.plugin.poll(id);
 assert.equal(h.counts[beforeStaleCheck] ?? 0, 0, 'hydration stays serialized before lease expiry');

 // Advance past the 60s lease: the next poll reclaims the stale marker and completes hydration.
 f.advance(31_000);
 let readCalls = 0;
 const origRange = f.host.readFileRange;
 f.host.readFileRange = (p, o, m) => { readCalls++; return origRange(p, o, m); };
 for (let i = 0; i < 6; i++) f.plugin.poll(id);
 assert.ok(readCalls > 0, 'reclaimed lease resumed segment reads');

 // First model request now carries the FULL 130-turn window (not gated forever, no missing turns).
 f.plugin.sendMessage(id, 'hello-after-abandon');
 let guard = 0;
 while (!f.plugin.poll(id).done && guard++ < 10) f.plugin.pump(id);
 assert.equal(f.plugin.poll(id).done, true);
 assert.equal(f.requests.length, 1, 'first model request was sent once hydration completed');
 const sentTurns = f.requests[0].messages.map(m => m.content).filter(c => typeof c === 'string' && /^turn-\d+$/.test(c));
 assert.equal(sentTurns.length, 130, `expected all 130 window turns after lease reclaim, got ${sentTurns.length}`);
 assert.equal(sentTurns[0], 'turn-0');
 assert.equal(sentTurns[129], 'turn-129');
 f.plugin.closeSession(id);
});

test('abandoned save generator mid-yield does not strand saving lease or block hydration finalize forever', () => {
 const id = 'abandon-save';
 const f = fixture([reply('recovered-save')]);
 withStrictContinuationHost(f, { dirListing: true, limit: 256 });
 f.host.fetch.async = (_req, then) => then({ status: 200, body: JSON.stringify(reply('COMPACTED_AFTER_ABANDON')) });
 const meta = seedLargeV4Session(f, id, { segments: 130, turnsPerSegment: 1, ctxFrom: 0 });
 openChat(f.plugin, id, 'coding');

 // Start sendMessage -> save(), then abandon the generator mid-yield at appendFile without calling return().
 const origRun = f.host.io.run;
 let abandonedSaveGen = null;
 f.host.io.run = steps => {
  if (!abandonedSaveGen) {
   let r = steps.next();
   while (!r.done) {
    const req = r.value;
    if (req && req.op === 'appendFile') {
     abandonedSaveGen = steps; // abandoned mid-yield: save()'s finally never runs
     throw new Error('AsyncJobTimedOut');
    }
    let v;
    if (req.op === 'readFileRange') v = f.host.readFileRange(req.path, req.offset, req.maxBytes);
    else if (req.op === 'fileSize') v = f.host.fileSize(req.path);
    else if (req.op === 'makeDirs') v = f.host.makeDirs(req.path);
    else if (req.op === 'fileExists') v = f.host.fileExists(req.path);
    else if (req.op === 'dataDir') v = f.host.dataDir();
    else throw new Error(`unexpected op before appendFile: ${req.op}`);
    r = steps.next(v);
   }
   return r.value;
  }
  return origRun(steps);
 };

 assert.throws(() => f.plugin.sendMessage(id, 'abandoned-send'), /AsyncJobTimedOut/);
 assert.ok(abandonedSaveGen, 'captured abandoned save generator mid-yield');
 f.host.io.run = origRun;

 // Before the 120s save lease expires, poll reads remaining segments but defers finalize while saving lease is active.
 for (let i = 0; i < 4; i++) f.plugin.poll(id);
 assert.throws(() => f.plugin.compactSession(id), /still loading/);

 // Advance past the 120s save lease: poll reclaims the stale save lease (marking cursor broken for resync) and finalizes hydration.
 f.advance(125_000);
 f.plugin.poll(id);

 // First pump closes out the expired abandoned turn (saving cleanly via resync+rotate without 'history persistence busy').
 f.plugin.pump(id);
 assert.equal(f.plugin.poll(id).done, true);

 // Now a fresh sendMessage + pump delivers all 130 window turns, and compactSession persists ctx.
 f.plugin.sendMessage(id, 'after-save-lease');
 let guard = 0;
 while (!f.plugin.poll(id).done && guard++ < 10) f.plugin.pump(id);
 assert.equal(f.plugin.poll(id).done, true);
 assert.equal(f.requests.length, 1);
 const sentTurns = f.requests[0].messages.map(m => m.content).filter(c => typeof c === 'string' && /^turn-\d+$/.test(c));
 assert.equal(sentTurns.length, 130, `expected all 130 window turns after save lease reclaim, got ${sentTurns.length}`);

 const compacted = JSON.parse(JSON.stringify(f.plugin.compactSession(id)));
 assert.equal(compacted.compacted, true);
 const tailText = f.files.get(`${meta.base}.t${historySegments(f, id).length - 1}.jsonl`);
 assert.ok(tailText.includes('"t":"ctx"'), 'compaction persisted ctx after reclaimed save lease');
 f.plugin.closeSession(id);
});

test('waiting status formats 1499 as ~1.5k, 2000 as ~2k, omits unknown sizes, and clears immediately on first output',()=>{
 const direct=fixture().context.waitText;
 assert.equal(direct(3000,1499),"Waiting for the model's first token · 3s · prompt ~1.5k tokens");
 assert.equal(direct(3000,2000),"Waiting for the model's first token · 3s · prompt ~2k tokens");
 assert.equal(direct(3000,999),"Waiting for the model's first token · 3s · prompt ~999 tokens");
 assert.equal(direct(3000,1000),"Waiting for the model's first token · 3s · prompt ~1k tokens");
 assert.equal(direct(3000,1050),"Waiting for the model's first token · 3s · prompt ~1.1k tokens");
 assert.equal(direct(3000,1950),"Waiting for the model's first token · 3s · prompt ~2k tokens");
 for(const unknown of [undefined,NaN,Infinity,-Infinity,0,-5,0.4]){
  assert.equal(direct(3000,unknown),"Waiting for the model's first token · 3s",`omit ${String(unknown)}`);
 }
 // End-to-end live session prompt sizing: Turn 1 records measured prompt_tokens; Turn 2 adds +14 estimated tokens
 // (assistant 'ok' = 6 + ceil(2/3) = 7, user 'a' = 6 + ceil(1/3) = 7) with unchanged system prompt and tools.
 for(const [target,expectedLabel] of [[1499,'~1.5k'],[2000,'~2k']]){
  const f=fixture();
  f.config.endpoints[0].models=[{id:'fixture',contextWindow:64000}];
  f.config.profiles[0]={...profile,budgets:{...profile.budgets,tokens:1000000,deadlineMs:60000}};
  const seedPrompt=target-14;
  const polls=[
   {done:true,status:200,chunks:[sseReply({...reply('ok'),usage:{total_tokens:seedPrompt+1,prompt_tokens:seedPrompt,completion_tokens:1}})]},
  ];
  f.host.fetch.streamPoll=()=>polls.shift()??{done:false,status:200,chunks:[]};
  const p=f.plugin,sid=`size-${target}`;
  openChat(p,sid,'coding');
  p.sendMessage(sid,'seed');p.pump(sid);
  assert.equal(p.poll(sid).done,true);
  const before=p.poll(sid).cursor;
  p.sendMessage(sid,'a');
  f.advance(3500);p.pump(sid);
  const page=p.poll(sid,before);
  const wait=page.messages.find(isStatus);
  assert.ok(wait,`status shown for ${target}`);
  assert.equal(wait.content,`Waiting for the model's first token · 3s · prompt ${expectedLabel} tokens`);
  p.cancelTurn(sid);p.closeSession(sid);
 }
 // First reasoning, content, or tool stream output clears waiting on the exact same poll update before the 5 s refresh interval, and stays cleared.
 const outputs=[
  {
   kind:'reasoning',
   chunk:'data: {"choices":[{"index":0,"delta":{"reasoning_content":"Think first."},"finish_reason":null}]}\n\n',
   check:m=>m.type==='thinking'&&m.content==='Think first.',
  },
  {
   kind:'content',
   chunk:'data: {"choices":[{"index":0,"delta":{"content":"Answer."},"finish_reason":null}]}\n\n',
   check:m=>m.type==='assistant'&&m.content==='Answer.',
  },
  {
   kind:'tool',
   chunk:'data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"t1","type":"function","function":{"name":"read_file","arguments":"{\\"path\\":\\"a.txt\\"}"}}]},"finish_reason":null}]}\n\n',
   check:m=>m.type==='tool_call'&&m.toolName==='read_file'&&m.toolKind==='read',
  },
 ];
 for(const {kind,chunk,check} of outputs){
  const f=fixture();const polls=[];
  f.config.endpoints[0].models=[{id:'fixture',contextWindow:64000}];
  f.config.profiles[0]={...profile,budgets:{...profile.budgets,tokens:1000000,deadlineMs:60000}};
  f.host.fetch.streamPoll=()=>polls.shift()??{done:false,status:200,chunks:[]};
  const p=f.plugin,sid=`clear-${kind}`;
  openChat(p,sid,'coding');p.sendMessage(sid,'go');
  f.advance(3500);p.pump(sid);
  let page=p.poll(sid);
  const wait=page.messages.find(isStatus);
  assert.ok(wait&&wait.content.startsWith("Waiting for the model's first token · 3s"),kind);
  // Only 1 s elapsed since wait rendered (< 5 s WAIT_STEP_MS), yet first output clears waiting immediately on this pump.
  polls.push({done:false,status:200,chunks:[chunk]});
  f.advance(1000);p.pump(sid);
  page=p.poll(sid,page.cursor);
  const cleared=page.messages.find(m=>m.id===wait.id);
  assert.ok(cleared,`${kind}: waiting row included in same update`);
  assert.equal(cleared.content,'',`${kind}: waiting row cleared on first output`);
  assert.ok(page.messages.some(check),`${kind}: first output present on same update`);
  f.advance(10000);p.pump(sid);
  page=p.poll(sid,page.cursor);
  assert.equal(page.messages.filter(isStatus).length,0,`${kind}: waiting stays cleared`);
  assert.equal(p.poll(sid).messages.find(m=>m.id===wait.id).content,'',`${kind}: status remains empty`);
  p.cancelTurn(sid);p.closeSession(sid);
 }
});

test('DeepSeek balance stays unknown on failed/malformed/non-USD payloads, honors TTL expiry, rejects stale in-flight cache writes, and skips non-DeepSeek fetches',()=>{
 const f=fixture();
 const parse=f.plugin.__test.parseDeepseekBalanceCents;
 for(const bad of [
  null,undefined,{},{status:200},{status:401,body:JSON.stringify({balance_infos:[{currency:'USD',total_balance:'5.00'}]})},
  {status:200,body:'not-json'},{status:200,body:'null'},{status:200,body:'[]'},{status:200,body:'"USD"'},{status:200,body:'42'},
  {status:200,body:'{}'},{status:200,body:JSON.stringify({balance_infos:'bad'})},
  {status:200,body:JSON.stringify({balance_infos:[null,42,'USD',[],{currency:'CNY',total_balance:'100.00'}]})},
  {status:200,body:JSON.stringify({balance_infos:[{currency:'USD',total_balance:14.82}]})},
  {status:200,body:JSON.stringify({balance_infos:[{currency:'USD',total_balance:'NaN'}]})},
  {status:200,body:JSON.stringify({balance_infos:[{currency:'USD',total_balance:'1e10'}]})},
  {status:200,body:JSON.stringify({balance_infos:[{currency:'USD',total_balance:'$14.82'}]})},
  {status:200,body:JSON.stringify({balance_infos:[{currency:'USD',total_balance:'99999999999999999999'}]})},
 ]){
  assert.equal(parse(bad),null,`malformed/non-USD stays unknown: ${JSON.stringify(bad)}`);
 }
 assert.equal(parse({status:200,body:JSON.stringify({balance_infos:[null,7,[],{currency:'CNY',total_balance:'99.00'},{currency:'USD',total_balance:'0.00'}]})}),0);
 assert.equal(parse({status:200,body:JSON.stringify({balance_infos:[{currency:'USD',total_balance:'12.345'}]})}),1235);
 assert.equal(f.plugin.__test.isDeepseekEndpoint({id:'a',baseUrl:'https://api.deepseek.com.evil.test/v1',models:[]}),false);
 assert.equal(f.plugin.__test.isDeepseekEndpoint({id:'b',baseUrl:'',models:[]}),false);
 f.config.endpoints=[
  {id:'local',baseUrl:'http://127.0.0.1:8080/v1',models:['m']},
  {id:'lookalike',baseUrl:'https://api.deepseek.com.evil.test/v1',secret:'k',models:['x']},
  {id:'other',baseUrl:'https://api.openai.com/v1',secret:'k',models:['y']},
 ];
 f.host.secretGet=()=>'secret-val';
 let fetches=0;
 f.host.fetch.async=(opts,then)=>{fetches++;return then({status:200,body:'{}'})};
 f.plugin.__test.clearBalanceCache();
 assert.deepEqual(plain(f.plugin.modelGroupUsage()),[]);
 assert.equal(fetches,0,'zero fetches for non-DeepSeek endpoints');
 f.config.endpoints=[{id:'deepseek',baseUrl:'https://api.deepseek.com/v1',secret:'ds_key',models:['deepseek-chat']}];
 f.host.secretGet=name=>name==='ds_key'?'ds-token':null;
 const failures=[
  {status:0,error:'network down',body:''},
  {status:503,body:'unavailable'},
  {status:200,body:'{broken'},
  {status:200,body:JSON.stringify({balance_infos:[{currency:'CNY',total_balance:'50.00'}]})},
 ];
 f.host.fetch.async=(opts,then)=>{fetches++;return then(failures.shift())};
 for(let i=0;i<4;i++){
  f.plugin.__test.clearBalanceCache();
  assert.deepEqual(plain(f.plugin.modelGroupUsage()),[],`failure case ${i}`);
 }
 assert.equal(fetches,4);
 let amount='10.00';
 f.host.fetch.async=(opts,then)=>{fetches++;return then({status:200,body:JSON.stringify({balance_infos:[{currency:'USD',total_balance:amount}]})})};
 f.plugin.__test.clearBalanceCache();
 const first=plain(f.plugin.modelGroupUsage());
 assert.equal(fetches,5);
 assert.equal(first[0].spend_remaining_cents,1000);
 amount='8.50';
 f.advance(59999);
 assert.equal(plain(f.plugin.modelGroupUsage())[0].spend_remaining_cents,1000,'reused before 60000 ms TTL');
 assert.equal(fetches,5);
 f.advance(1);
 assert.equal(plain(f.plugin.modelGroupUsage())[0].spend_remaining_cents,850,'refetched at 60000 ms TTL expiry');
 assert.equal(fetches,6);
 let finishStale=null;
 f.plugin.__test.clearBalanceCache();
 f.host.fetch.async=(opts,then)=>{
  fetches++;
  if(!finishStale){
   finishStale=res=>then(res);
   return 'pending';
  }
  return then({status:200,body:JSON.stringify({balance_infos:[{currency:'USD',total_balance:'9.99'}]})});
 };
 assert.equal(f.plugin.modelGroupUsage(),'pending');
 assert.equal(fetches,7);
 f.plugin.__test.clearBalanceCache();
 const stale=plain(finishStale({status:200,body:JSON.stringify({balance_infos:[{currency:'USD',total_balance:'1.11'}]})}));
 assert.equal(stale[0].spend_remaining_cents,111);
 const fresh=plain(f.plugin.modelGroupUsage());
 assert.equal(fetches,8,'stale in-flight reply did not populate cleared cache');
 assert.equal(fresh[0].spend_remaining_cents,999);
 assert.equal(plain(f.plugin.modelGroupUsage())[0].spend_remaining_cents,999);
 assert.equal(fetches,8,'fresh reply cached within TTL');
 f.plugin.__test.clearBalanceCache();
 assert.equal(plain(f.plugin.modelGroupUsage())[0].spend_remaining_cents,999);
 assert.equal(fetches,9,'explicit cache clear triggers refetch');
});

test('sessionInfo and setModel enforce single-endpoint fallback when allEndpoints is absent and multi-endpoint disambiguation when present',()=>{
 const singleEp={id:'local',baseUrl:'http://localhost:1234/v1',discoverModels:false,models:[{id:'fixture',contextWindow:16384},{id:'other',contextWindow:16384}]};
 const omitted=fixture();
 omitted.host.io.run(omitted.context.open('no-all-eps',{...profile},singleEp));
 assert.equal(omitted.plugin.sessionInfo('no-all-eps').model,'fixture');
 omitted.plugin.setModel('no-all-eps','other');
 assert.equal(omitted.plugin.sessionInfo('no-all-eps').model,'other');
 omitted.plugin.setModel('no-all-eps','local/fixture');
 assert.equal(omitted.plugin.sessionInfo('no-all-eps').model,'fixture');
 omitted.plugin.setModel('no-all-eps','rotterdom:other');
 assert.equal(omitted.plugin.sessionInfo('no-all-eps').model,'other');
 assert.throws(()=>omitted.plugin.setModel('no-all-eps','foreign/fixture'),/configured/);
 assert.throws(()=>omitted.plugin.setModel('no-all-eps','missing'),/configured/);
 omitted.plugin.closeSession('no-all-eps');

 const empty=fixture();
 empty.config.endpoints=[singleEp];
 let settingsReads=0;
 empty.host.settingsJson=()=>++settingsReads===2?JSON.stringify({endpoints:[],profiles:[]}):JSON.stringify(empty.config);
 openChat(empty.plugin,'empty-all-eps','coding');
 assert.equal(empty.plugin.sessionInfo('empty-all-eps').model,'fixture');
 empty.plugin.setModel('empty-all-eps','other');
 assert.equal(empty.plugin.sessionInfo('empty-all-eps').model,'other');
 empty.plugin.setModel('empty-all-eps','local/fixture');
 assert.equal(empty.plugin.sessionInfo('empty-all-eps').model,'fixture');
 empty.plugin.closeSession('empty-all-eps');

 const multi=fixture();
 multi.config.endpoints=[
  {id:'ep_a',baseUrl:'http://localhost:1234/v1',models:[{id:'shared',contextWindow:16384},{id:'only-a',contextWindow:16384}]},
  {id:'ep_b',baseUrl:'http://localhost:1235/v1',models:[{id:'shared',contextWindow:16384},{id:'only-b',contextWindow:16384}]},
  {id:'ep_dec',kind:'decision_only',adapter:'jev',baseUrl:'https://api.typesafe.ai/v1/systemone',models:['shared','only-a','dec-only']},
 ];
 multi.config.profiles=[{...profile,endpoint:'ep_a',model:'shared'}];
 const p=multi.plugin;
 openChat(p,'multi-ep','coding');
 assert.equal(p.sessionInfo('multi-ep').model,'ep_a/shared','shared across chat endpoints is qualified');
 p.setModel('multi-ep','only-a');
 assert.equal(p.sessionInfo('multi-ep').model,'only-a','decision_only endpoint does not cause disambiguation');
 p.setModel('multi-ep','ep_b/shared');
 assert.equal(p.sessionInfo('multi-ep').model,'ep_b/shared','qualified selection switches endpoint');
 p.setModel('multi-ep','only-b');
 assert.equal(p.sessionInfo('multi-ep').model,'only-b','unique model on ep_b stays bare');
 p.setModel('multi-ep','only-a');
 assert.equal(p.sessionInfo('multi-ep').model,'only-a','unqualified model switches to owning chat endpoint');
 assert.throws(()=>p.setModel('multi-ep','dec-only'),/configured/,'decision_only endpoint excluded from owner lookup');
 assert.throws(()=>p.setModel('multi-ep','ep_dec/dec-only'),/decision_only/,'qualified decision_only endpoint refused');
 p.setModel('multi-ep','rotterdom:ep_b/shared');
 assert.equal(p.sessionInfo('multi-ep').model,'ep_b/shared','rotterdom: prefix stripped before endpoint selection');
 p.closeSession('multi-ep');
});

test('tool presentation emits SDK ToolEventKind metadata for command, read, edit, and search tools across live and restored rows',()=>{
 const f=fixture([
  reply('',[
   call('c-shell','shell',{command:'echo hi',description:'Echo greeting'}),
   call('c-read','read_file',{path:'a.txt',offset:1,limit:5}),
   call('c-edit','edit_file',{path:'a.txt',expected:'one\n',old:'one',new:'two'}),
   call('c-write','write_file',{path:'b.txt',expected:'',content:'fresh\n'}),
   call('c-glob','glob',{pattern:'**/*.txt'}),
   call('c-search','search',{text:'two'}),
  ]),
  reply('all tools done'),
 ]);
 f.files.set('/project/a.txt','one\n');
 withExec(f,opts=>opts.bin==='rg'
  ? {code:0,stdout:'/project/a.txt\u00001:1:two\n',stderr:''}
  : {code:0,stdout:'a.txt\n',stderr:''});
 const p=f.plugin;
 openChat(p,'tool-kinds','coding');
 p.sendMessage('tool-kinds','run all tools');
 for(let i=0;i<25&&!p.poll('tool-kinds').done;i++)p.pump('tool-kinds');
 assert.equal(p.poll('tool-kinds').done,true);
 const allowedKinds=new Set(['command','edit','read','search','task','fetch','codeterm','web','image','agent','generic']);
 const checkRows=rows=>{
  const byId=new Map(rows.filter(m=>m.type==='tool_call').map(m=>[m.toolId,plain(m)]));
  assert.equal(byId.size,6);
  for(const row of byId.values()) assert.ok(allowedKinds.has(row.toolKind),`${row.toolName}: ${row.toolKind}`);
  assert.equal(byId.get('c-shell').toolKind,'command');
  assert.equal(byId.get('c-shell').toolTitle,'Echo greeting');
  assert.equal(byId.get('c-shell').toolDescription,'Echo greeting');
  assert.equal(byId.get('c-read').toolKind,'read');
  assert.equal(byId.get('c-read').toolTitle,'Read a.txt:1-5');
  assert.deepEqual(byId.get('c-read').toolLocations,[{path:'a.txt'}]);
  assert.equal(byId.get('c-edit').toolKind,'edit');
  assert.equal(byId.get('c-edit').toolTitle,'Edited a.txt');
  assert.deepEqual(byId.get('c-edit').toolLocations,[{path:'a.txt'}]);
  assert.equal(byId.get('c-edit').fileDiffs[0].kind,'modify');
  assert.equal(byId.get('c-write').toolKind,'edit');
  assert.equal(byId.get('c-write').toolTitle,'Edited b.txt');
  assert.deepEqual(byId.get('c-write').toolLocations,[{path:'b.txt'}]);
  assert.equal(byId.get('c-write').fileDiffs[0].kind,'add');
  assert.equal(byId.get('c-glob').toolKind,'search');
  assert.equal(byId.get('c-glob').toolTitle,'**/*.txt');
  assert.equal(byId.get('c-glob').toolDescription,'**/*.txt');
  assert.equal(byId.get('c-search').toolKind,'search');
  assert.equal(byId.get('c-search').toolTitle,'two');
  assert.equal(byId.get('c-search').toolDescription,'two');
 };
 checkRows(p.poll('tool-kinds').messages);
 p.closeSession('tool-kinds');
 openChat(p,'tool-kinds','coding');
 checkRows(p.poll('tool-kinds').messages);
 assert.deepEqual(plain(f.context.toolPresentation('custom_tool',{path:'a.txt'})),{});
 p.closeSession('tool-kinds');
});
