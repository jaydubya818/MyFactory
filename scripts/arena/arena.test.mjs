import test from 'node:test'
import assert from 'node:assert/strict'
import {fixture} from './demo.mjs'
import {plan} from './policy.mjs'
import {decide} from './decision.mjs'
import {review,evaluate,batch,retry} from './broker.mjs'
import {simulate,isolate} from './queue.mjs'
import {outcome,pair} from './outcome.mjs'
import {compare} from './research.mjs'

const f = fixture()
test.after(f.close)
const {work,reports,receipts} = f.request
const {state,input} = work

test('stable policy, risk floors and canonical paths',()=>{
  assert.equal(plan({...input,risk:0,files:['docs/intro.md']}).builders,1)
  assert.equal(plan({...input,risk:0,files:['billing.ts']}).level,4)
  assert.equal(plan({...input,risk:0,files:['worker.ts']}).reviewers,2)
  for (const file of ['../foo','/foo','a/../b','.git/config','./foo','x\\y'])
    assert.throws(()=>plan({...input,files:[file]}))
  assert.notEqual(plan({...input,goal:'different'}).id,state.spec.id)
})

test('packet hides broker records',()=>{
  const wire = JSON.stringify(review(f.dir,work,state.reviewers[0]))
  for (const e of state.entries) for (const value of [e.author,e.binding,e.commit])
    assert(!wire.includes(value))
  assert.throws(()=>review(f.dir,work,'writer-one'))
})

for (const [title,change] of [
  ['duplicate reviewer',r=>r.reports[1]=r.reports[0]],
  ['missing review',r=>r.reports.pop()],
  ['partial review',r=>r.reports[0].results.pop()],
  ['missing check',r=>r.receipts[1].checks=[]],
  ['self verification',r=>r.receipts[0].verifier='writer-one'],
  ['stale session',r=>r.reports[0].session='old'],
  ['unconfirmed defect',r=>r.receipts[0].reproduced=[]],
  ['replaced candidate',r=>r.receipts[0].binding='wrong'],
  ['oversized score',r=>r.receipts[1].scores[1]=101],
  ['negative cost',r=>r.receipts[0].costCents=-1]
]) test('hold on '+title,()=>{
  const r = structuredClone(f.request)
  change(r)
  assert.throws(()=>decide(state,r.reports,r.receipts))
})

test('modified private patch rejected before handoff',()=>{
  const copy = structuredClone(work)
  copy.state.entries[0].patch += 'extra'
  assert.throws(()=>review(f.dir,copy,state.reviewers[0]))
})

test('only independently passing candidate enters shadow queue',()=>{
  assert.equal(evaluate(f.dir,f.request).candidate,f.builders[1].commit)
  assert.deepEqual(batch(f.dir,[f.request]).queued,[f.builders[1].commit])
  const costly = structuredClone(receipts)
  costly[0].costCents = 17
  assert.equal(decide(state,reports,costly).status,'over-budget')
})

test('repair spends remaining allowance and stops at second failed round',()=>{
  const r = structuredClone(f.request)
  r.receipts[1].checks[0].pass=false
  assert.equal(evaluate(f.dir,r).status,'repair')
  const next = retry(f.dir,{...r,builders:f.builders,reviewers:['fresh-a','fresh-b']})
  assert.equal(next.input.budgetCents,12)
  const failed = f.evidence(next)
  failed.receipts[1].checks[0].pass=false
  assert.equal(evaluate(f.dir,failed).status,'escalate')
  assert.throws(()=>retry(f.dir,failed))
})

test('queue defers overlaps and excess changes without moving HEAD',()=>{
  const commits = [...f.builders.map(b=>b.commit),...['a','b','c'].map(n=>f.candidate(n,n))]
  const result = simulate(f.dir,f.base,commits)
  assert.equal(result.queued.length,3)
  assert.deepEqual(result.deferred.map(d=>d.reason),['empty-or-overlap','capacity'])
  assert.equal(f.git('rev-parse','HEAD'),f.base)
  assert.throws(()=>simulate(f.dir,commits[0],commits))
  assert.throws(()=>isolate(result,{batch:'old',pass:true}))
  assert.deepEqual(isolate(result,{batch:result.batch,pass:false}).groups.flat(),result.queued)
})

test('research counts failures and rejects repeated or incomplete tasks',()=>{
  const row = {verified:true,days:7,cents:10,humanMinutes:3,escapes:0}
  const pairs = Array.from({length:20},(_,i)=>({task:String(i),baseline:row,pilot:{...row}}))
  assert.equal(compare(pairs).recommendation,'operator-review')
  assert.equal(compare(pairs.slice(1)).recommendation,'hold')
  assert.throws(()=>compare([...pairs,pairs[0]]))
  pairs[0].pilot.verified=false
  assert.equal(compare(pairs).pilot.centsPerSuccess,200/19)
  assert.equal(compare(pairs).recommendation,'hold')
  pairs[0].pilot.days=2
  assert.throws(()=>compare(pairs))
})

test('learning records omit patch, task, author and notes',()=>{
  const result = evaluate(f.dir,f.request)
  const observation = {candidate:result.candidate,evidenceId:result.evidenceId,verified:true,
    outcomeTrace:'a'.repeat(64),humanMinutes:1,days:7,escapes:0}
  const row = outcome(f.dir,{request:f.request,observation})
  assert.doesNotMatch(JSON.stringify(row),/writer-one|zero lost|value.txt|missing-value/)
  assert.throws(()=>pair({baseline:[row],pilot:[row]}))
  assert.equal(pair({baseline:[row],pilot:[{...row,evidenceId:'other'}]}).length,1)
  observation.candidate=f.builders[0].commit
  assert.throws(()=>outcome(f.dir,{request:f.request,observation}))
})

test('specialist route cannot enter the batch',()=>{
  const s = structuredClone(state)
  s.spec.level=4
  const result=decide(s,reports,receipts)
  assert.equal(result.status,'specialist-review')
  assert.equal(result.candidate,null)
})

test('a repeated reproduction counts once and cost contributes to ranking',()=>{
  const result=decide(state,reports,receipts)
  assert.equal(result.issues.filter(i=>i.reproduction).length,1)
  const more=structuredClone(receipts)
  more[1].costCents++
  assert(decide(state,reports,more).ranked[0].points<result.ranked[0].points)
})
