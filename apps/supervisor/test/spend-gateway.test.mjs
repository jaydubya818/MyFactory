import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStorage } from '../../../packages/storage/src/index.ts';
import { SpendLedger } from '../../../packages/storage/src/spend.ts';
import { SpendGateway, validatePrice } from '../src/spend-gateway.ts';

async function fixture(t, reply, ceiling = 4000, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'factory-gateway-'));
  const path = join(dir, 'factory.sqlite'), storage = openStorage(path);
  const order = storage.createWorkOrder({ title: 'Gateway fixture', description: 'Synthetic provider', kind: 'feature',
    repositoryPath: dir, baseRef: 'a'.repeat(40), acceptanceCriteria: ['Safe'], reproductionCommand: null,
    expectedFailureText: null, checkCommands: [], allowedPaths: ['test.txt'], workerProfile: 'mac' });
  const run = storage.createRun({ workOrderId: order.id, workerProfile: 'mac', inputCommit: 'a'.repeat(40), workspacePath: dir });
  const ledger = new SpendLedger(path);
  const binding = { workId: 'work-a', workGeneration: 1, dispatchIdentity: 'dispatch-a', requestId: 'request-a',
    workOrderId: order.id, factoryVersion: 'factory-a', runId: run.id };
  let calls = 0;
  const upstream = createServer(async (req, res) => { calls++; await reply(req, res); });
  await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve));
  const price = { revision: 'local-v1', model: 'fixture-model', validUntil: new Date(Date.now() + 60_000).toISOString(),
    contextLimitTokens: 1000, outputLimitTokens: 100, inputMicrousdPerMillion: 1_000_000,
    outputMicrousdPerMillion: 2_000_000 };
  ledger.createBudget(binding, ceiling, new Date(Date.now() + 60_000).toISOString(),
    {version:'WORK_LEDGER_V2',pricingRevision:price.revision,model:price.model,validUntil:price.validUntil,perOperationReserveMicrousd:1200,
      plannedProductiveOperations:options.planned??2,plannedCompletionOperations:1,maxPaidOperations:(options.planned??2)+1,completionReserveMicrousd:1200});
  ledger.bindAuthority(binding);
  const {ledgerWrapper,planned:_planned,...gatewayOptions}=options;
  const gateway = new SpendGateway({ ledger:ledgerWrapper?ledgerWrapper(ledger):ledger, binding, price, upstreamOrigin: `http://127.0.0.1:${upstream.address().port}`,
    upstreamApiKey: 'provider-secret', childToken: 'a'.repeat(64),phase:'productive',...gatewayOptions });
  const base = await gateway.listen();
  const call = (body = { model: 'fixture-model', input: 'hello' }, token = 'a'.repeat(64)) =>
    fetch(base + '/responses', { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify(body) });
  t.after(async () => { await gateway.close(); await new Promise(resolve => upstream.close(resolve)); ledger.close(); storage.close(); rmSync(dir, { recursive: true, force: true }); });
  return { ledger, binding, price, call, gateway, get calls() { return calls; } };
}

function complete(req, res) {
  assert.equal(req.headers.authorization, 'Bearer provider-secret');
  const payload = [];
  req.on('data', part => payload.push(part));
  req.on('end', () => {
    assert.equal(JSON.parse(Buffer.concat(payload).toString()).max_output_tokens, 100);
    res.writeHead(200, { 'content-type': 'application/json', 'x-request-id': 'provider-1' });
    res.end(JSON.stringify({ id: 'response-1', status: 'completed', usage: { input_tokens: 10, output_tokens: 10 } }));
  });
}

test('request is reserved before provider and settles only authoritative usage', async t => {
  const f = await fixture(t, complete);
  const denied = await f.call({ model: 'other', input: 'hello' });
  assert.equal(denied.status, 400);
  assert.equal(f.calls, 0);
  const response = await f.call();
  assert.equal(response.status, 200);
  const spend = f.ledger.read(f.binding.workId);
  assert.equal(spend.operations.length, 1);
  assert.equal(spend.operations[0].reservedMicrousd, 1200);
  assert.equal(spend.operations[0].actualMicrousd, 30);
  assert.equal(spend.operations[0].providerRequestId, 'provider-1');
  assert.equal(spend.status, 'KNOWN');
});

test('UNKNOWN denies a second paid call despite remaining Work headroom', async t => {
  const f = await fixture(t, (_req, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"id":"response-1","status":"completed"}'); });
  assert.equal((await f.call()).status, 503);
  assert.equal(f.ledger.read(f.binding.workId).retainedMicrousd, 1200);
  assert.equal(f.ledger.read(f.binding.workId).status, 'UNKNOWN');
  assert.equal((await f.call()).status, 409);
  assert.equal(f.calls, 1);
  assert.equal(f.ledger.read(f.binding.workId).retainedMicrousd, 1200);
});

test('cancelled Work and expired pricing deny before provider', async t => {
  const f = await fixture(t, complete);
  f.ledger.cancel(f.binding.workId);
  assert.equal((await f.call()).status, 409);
  assert.equal(f.calls, 0);
  assert.equal(f.ledger.read(f.binding.workId).operations.length, 0);
});

test('concurrent requests cannot exceed the productive operation slot limit', async t => {
  let release;
  const held = new Promise(resolve => { release = resolve; });
  let started;
  const seen = new Promise(resolve => { started = resolve; });
  let invocation=0;
  const f = await fixture(t, async (_req, res) => {
    const n=++invocation;
    if(n===1){started();await held;}
    res.writeHead(200, { 'content-type': 'application/json', 'x-request-id': 'provider-concurrent-'+n });
    res.end(JSON.stringify({ status: 'completed', usage: { input_tokens: 10, output_tokens: 10 } }));
  }, 3600);
  const first = f.call();
  await seen;
  const second = await f.call();
  assert.notEqual(second.status, 200);
  assert.equal(f.calls, 1);
  assert.equal(f.ledger.read(f.binding.workId).retainedMicrousd, 1200);
  assert.notEqual((await f.call()).status,200);
  assert.equal(f.calls,1);
  release();
  assert.equal((await first).status, 200);
});

test('streaming completion carries authoritative usage; missing completion stays UNKNOWN', async t => {
  const f = await fixture(t, (_req, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'x-request-id': 'provider-stream' });
    res.end('event: response.completed\ndata: {"type":"response.completed","response":{"status":"completed","usage":{"input_tokens":10,"output_tokens":10}}}\n\n');
  });
  const response = await f.call({ model: 'fixture-model', input: 'hello', stream: true });
  assert.equal(response.status, 200);
  assert.equal(f.ledger.read(f.binding.workId).operations[0].providerRequestId, 'provider-stream');
  assert.equal(f.ledger.read(f.binding.workId).status, 'KNOWN');
});

test('missing, stale, or fractional pricing fails closed', () => {
  const valid = { revision: 'v1', model: 'fixture-model', validUntil: new Date(Date.now() + 60_000).toISOString(),
    contextLimitTokens: 1000, outputLimitTokens: 100, inputMicrousdPerMillion: 1_250_000,
    outputMicrousdPerMillion: 2_500_000 };
  assert.doesNotThrow(() => validatePrice(valid));
  assert.throws(() => validatePrice({ ...valid, validUntil: '2000-01-01T00:00:00Z' }), /pricing/);
  assert.throws(() => validatePrice({ ...valid, outputMicrousdPerMillion: 0 }), /pricing/);
  assert.throws(() => validatePrice({ ...valid, inputMicrousdPerMillion: 1.25 }), /pricing/);
});

test('client tool search is metered as part of its model request and hosted search is denied', async t => {
  let responseNumber=0;
  const f = await fixture(t, (_req,res)=>{responseNumber++;res.writeHead(200,{'content-type':'application/json','x-request-id':'client-search-'+responseNumber});res.end(JSON.stringify({id:'search-'+responseNumber,status:'completed',usage:{input_tokens:10,output_tokens:10}}));});
  const clientSearch={type:'tool_search',execution:'client',description:'Discover local tools',parameters:{type:'object'}};
  for (const tool of [{type:'tool_search'}, {type:'tool_search',execution:'server'},
    {...clientSearch,extra:'unqualified'}, {type:'web_search'}]) {
    assert.equal((await f.call({model:'fixture-model',input:'search',tools:[tool]})).status,400);
  }
  assert.equal(f.calls,0);
  assert.equal((await f.call({model:'fixture-model',input:'search',tools:[clientSearch]})).status,200);
  assert.equal(f.calls,1);
  assert.equal(f.ledger.read(f.binding.workId).paidOperationsUsed,1);
  const localOutput={type:'tool_search_output',execution:'client',call_id:'local-1',status:'completed',
    tools:[{type:'function',name:'lookup',parameters:{type:'object'}}]};
  assert.equal((await f.call({model:'fixture-model',input:[localOutput],tools:[clientSearch]})).status,200);
  assert.equal(f.calls,2);
  assert.equal(f.ledger.read(f.binding.workId).paidOperationsUsed,2);
  assert.equal((await f.call({model:'fixture-model',input:[localOutput],tools:[clientSearch]})).status,409);
  assert.equal(f.calls,2);
});

test('separately charged hosted tools are denied before reservation', async t => {
  const f = await fixture(t, complete);
  const response = await f.call({ model: 'fixture-model', input: 'look up facts', tools: [{ type: 'web_search' }] });
  assert.equal(response.status, 400);
  assert.equal(f.calls, 0);
  assert.equal(f.ledger.read(f.binding.workId).operations.length, 0);
});

test('Attempt 4: exhausted productive calls are a local terminal denial, not a provider 503', async t => {
  let n=0;
  const f = await fixture(t, (_req,res)=>{res.writeHead(200,{'content-type':'application/json','x-request-id':'attempt4-'+(++n)});res.end(JSON.stringify({status:'completed',usage:{input_tokens:10,output_tokens:10}}));});
  for (let i=0;i<2;i++) assert.equal((await f.call()).status,200);
  const denied=await f.call();
  assert.equal(denied.status,409);
  assert.equal((await denied.json()).error.code,'LOCAL_ADMISSION_DENIED');
  assert.equal(f.calls,2);
  assert.equal(f.ledger.read(f.binding.workId).status,'KNOWN');
  assert.equal(f.ledger.read(f.binding.workId).completionReserveRemainingMicrousd,1200);
});

test('Attempt 4 reconnaissance cannot spend the final productive slot without actual implementation',async t=>{
 const events=[];let implemented=false,n=0;
 const f=await fixture(t,(_req,res)=>{res.writeHead(200,{'content-type':'application/json','x-request-id':'capacity-'+(++n)});res.end(JSON.stringify({status:'completed',usage:{input_tokens:10,output_tokens:10}}));},4000,{
  assertImplementationProgress:async()=>{if(!implemented)throw Error('synthetic private detail must never escape');},onDecision:e=>events.push(e),
 });
 assert.equal((await f.call()).status,200);
 const denied=await f.call();assert.equal(denied.status,409);
 assert.equal((await denied.json()).error.code,'IMPLEMENTATION_CAPACITY_PROTECTED');
 assert.equal(f.calls,1);assert.equal(f.ledger.read(f.binding.workId).paidOperationsUsed,1);
 assert.equal(f.ledger.read(f.binding.workId).completionReserveRemainingMicrousd,1200);
 assert(!JSON.stringify(events).includes('private detail'));
 implemented=true;assert.equal((await f.call()).status,200);assert.equal(f.calls,2);
});

test('real upstream 503 retains UNKNOWN exposure and repeated local requests never retry upstream',async t=>{
 const events=[];
 const f=await fixture(t,(_req,res)=>{res.writeHead(503,{'x-private-header':'do-not-record'});res.end('provider-secret');},4000,{onDecision:e=>events.push(e)});
 assert.equal((await f.call()).status,503);
 for(let i=0;i<5;i++)assert.equal((await f.call()).status,409);
 assert.equal(f.calls,1);const spend=f.ledger.read(f.binding.workId);
 assert.equal(spend.status,'UNKNOWN');assert.equal(spend.retainedMicrousd,1200);assert.equal(spend.paidOperationsUsed,1);
 assert.equal(events[0].code,'PROVIDER_OUTCOME_UNKNOWN');assert.equal(events[0].upstreamStatus,503);
 assert(!JSON.stringify(events).includes('provider-secret'));assert(!JSON.stringify(events).includes('do-not-record'));
});

test('Attempt 5: exhausted productive loop yields to host exactly once without spending completion',async t=>{
 let boundaries=0,sequence=0;
 const reply=(req,res)=>{req.resume();res.writeHead(200,{'content-type':'application/json','x-request-id':'attempt5-'+(++sequence)});res.end(JSON.stringify({status:'completed',usage:{input_tokens:10,output_tokens:10}}));};
 const f=await fixture(t,reply,4000,{onProductiveBoundary:()=>{boundaries++;}});
 assert.equal((await f.call()).status,200);assert.equal((await f.call()).status,200);
 const response=await f.call();assert.equal(response.status,409);
 assert.equal((await response.json()).error.code,'PRODUCTIVE_PHASE_CLOSED');
 await f.call();assert.equal(boundaries,1);assert.equal(f.calls,2);
 const budget=f.ledger.read(f.binding.workId);assert.equal(budget.phase,'productive');
 assert.equal(budget.completionOperationsUsed,0);assert.equal(budget.completionReserveRemainingMicrousd,1200);
});


test('asynchronous durable reservation and dispatch complete before the provider is contacted',async t=>{
  let release,entered;
  const held=new Promise(resolve=>{release=resolve;});
  const seen=new Promise(resolve=>{entered=resolve;});
  const f=await fixture(t,complete,4000,{ledgerWrapper:ledger=>Object.fromEntries(['read','reserve','markDispatched','settle','markUnknown','assertCompletionEligible'].map(name=>[name,async(...args)=>{
    if(name==='markDispatched'){entered();await held;}
    return ledger[name](...args);
  }]))});
  const pending=f.call();await seen;
  assert.equal(f.calls,0);assert.equal(f.ledger.read(f.binding.workId).operations[0].state,'reserved');
  release();assert.equal((await pending).status,200);assert.equal(f.calls,1);
  assert.equal(f.ledger.read(f.binding.workId).operations[0].state,'settled');
});

test('asynchronous dispatch rejection cannot contact provider and retains UNKNOWN reservation',async t=>{
  const f=await fixture(t,complete,4000,{ledgerWrapper:ledger=>Object.fromEntries(['read','reserve','markDispatched','settle','markUnknown','assertCompletionEligible'].map(name=>[name,async(...args)=>{
    if(name==='markDispatched')throw Error('database unavailable after reserve');
    return ledger[name](...args);
  }]))});
  assert.equal((await f.call()).status,409);assert.equal(f.calls,0);
  assert.equal(f.ledger.read(f.binding.workId).status,'UNKNOWN');
});


test('hosted Fetch adapter retains canonical reservation, usage and no-fallback boundaries',async t=>{
 let requests=0;
 const f=await fixture(t,()=>assert.fail('real network provider must not be contacted'),4000,{upstreamFetch:async(url,options)=>{
  requests++;assert.equal(new URL(url).pathname,'/v1/responses');assert.equal(options.redirect,'error');
  const state=f.ledger.read(f.binding.workId);assert.equal(state.operations.at(-1).state,'dispatched');
  return Response.json({id:'hosted-fixture-1',status:'completed',usage:{input_tokens:10,output_tokens:10}},{headers:{'x-request-id':'hosted-fixture-1'}});
 }});
 const call=(path='/v1/responses',token='a'.repeat(64))=>f.gateway.fetch(new Request('https://gateway.example'+path,{method:'POST',headers:{authorization:'Bearer '+token},body:JSON.stringify({model:'fixture-model',input:'hello'})}));
 assert.equal((await call('/v1/responses?fallback=1')).status,404);
 assert.equal((await call('/v1/responses','é'.repeat(64))).status,401);
 assert.equal(requests,0);
 assert.equal((await call()).status,200);
 assert.equal(requests,1);assert.equal(f.calls,0);
 assert.equal(f.ledger.read(f.binding.workId).operations[0].actualMicrousd,30);
});

test('hosted Fetch transport failure is UNKNOWN and never retried',async t=>{
 let calls=0;
 const f=await fixture(t,()=>assert.fail('no fallback'),4000,{upstreamFetch:async()=>{calls++;throw Error('simulated uncertain transport');}});
 const call=()=>f.gateway.fetch(new Request('https://gateway.example/v1/responses',{method:'POST',headers:{authorization:'Bearer '+'a'.repeat(64)},body:JSON.stringify({model:'fixture-model',input:'hello'})}));
 assert.equal((await call()).status,503);assert.equal(calls,1);
 assert.equal(f.ledger.read(f.binding.workId).unknownExposureMicrousd,1200);
 assert.equal((await call()).status,409);assert.equal(calls,1);
});

test('R9 repair round: after the productive step the repair gateway admits at most 3 model calls, then yields to the host',async t=>{
 let boundaries=0,sequence=0,progress=0;
 const reply=(req,res)=>{req.resume();res.writeHead(200,{'content-type':'application/json','x-request-id':'r9-'+(++sequence)});res.end(JSON.stringify({status:'completed',usage:{input_tokens:10,output_tokens:10}}));};
 // Plan 1 step + 3 repair calls; the static check funds two conservatively, the rest come from settled headroom.
 const f=await fixture(t,reply,6000,{planned:4,productiveCheckpointAfter:4,onProductiveBoundary:()=>{boundaries++;},assertImplementationProgress:()=>{progress++;}});
 f.ledger.reserve({...f.binding,operationId:'step',model:f.price.model,pricingRevision:f.price.revision,reservedMicrousd:1200,phase:'productive'});
 f.ledger.markDispatched('step');f.ledger.settle('step',30,'provider-step',{input_tokens:10,output_tokens:10});
 for(let i=0;i<3;i++)assert.equal((await f.call()).status,200);
 const closed=await f.call();assert.equal(closed.status,409);assert.equal((await closed.json()).error.code,'PRODUCTIVE_PHASE_CLOSED');
 assert.equal(f.calls,3);assert.equal(boundaries,1);assert.equal(progress,1,'implementation progress is asserted once, before the first repair call');
 const spend=f.ledger.read(f.binding.workId);assert.equal(spend.paidOperationsUsed,4);assert.equal(spend.completionReserveRemainingMicrousd,1200);
});

test('definite provider refusal (quota) settles at zero with a readable code; other failures stay UNKNOWN',async t=>{
 const streamed=await fixture(t,(_req,res)=>{res.writeHead(200,{'content-type':'text/event-stream','x-request-id':'provider-refused'});
  res.end('event: response.failed\ndata: {"type":"response.failed","response":{"status":"failed","error":{"code":"insufficient_quota","message":"quota"}}}\n\n');});
 const a=await streamed.call({model:'fixture-model',input:'hello',stream:true});
 assert.equal(a.status,503);assert.match(await a.text(),/PROVIDER_REFUSED_INSUFFICIENT_QUOTA/);
 let spend=streamed.ledger.read(streamed.binding.workId);
 assert.equal(spend.status,'KNOWN');assert.equal(spend.operations[0].state,'settled');assert.equal(spend.operations[0].actualMicrousd,0);
 const plain=await fixture(t,(_req,res)=>{res.writeHead(429,{'content-type':'application/json'});
  res.end(JSON.stringify({error:{code:'insufficient_quota',type:'insufficient_quota',message:'quota'}}));});
 assert.equal((await plain.call()).status,503);
 spend=plain.ledger.read(plain.binding.workId);assert.equal(spend.status,'KNOWN');assert.equal(spend.operations[0].actualMicrousd,0);
 const other=await fixture(t,(_req,res)=>{res.writeHead(200,{'content-type':'text/event-stream'});
  res.end('data: {"type":"response.failed","response":{"status":"failed","error":{"code":"server_error"}}}\n\n');});
 const c=await other.call({model:'fixture-model',input:'hello',stream:true});
 assert.equal(c.status,503);assert.match(await c.text(),/PROVIDER_OUTCOME_UNKNOWN/);
 assert.equal(other.ledger.read(other.binding.workId).status,'UNKNOWN');
 const billed=await fixture(t,(_req,res)=>{res.writeHead(200,{'content-type':'text/event-stream'});
  res.end('data: {"type":"response.failed","response":{"status":"failed","usage":{"input_tokens":5,"output_tokens":0},"error":{"code":"insufficient_quota"}}}\n\n');});
 await billed.call({model:'fixture-model',input:'hello',stream:true});
 assert.equal(billed.ledger.read(billed.binding.workId).status,'UNKNOWN');
});
