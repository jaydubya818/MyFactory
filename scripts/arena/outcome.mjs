import assert from 'node:assert/strict'
import {digest, unique} from './policy.mjs'
import {evaluate} from './broker.mjs'

// Strip code, names, task prose and reviewer notes from an internal learning record.
export function outcome(repo,{request,observation}) {
  const result = evaluate(repo,request)
  const {task,skillDigest,level} = request.work.state.spec
  assert.equal(observation.evidenceId,result.evidenceId)
  assert.equal(observation.candidate,result.candidate)
  assert.equal(typeof observation.verified,'boolean')
  if (observation.verified) {
    assert(result.candidate)
    assert.match(observation.outcomeTrace,/^[0-9a-f]{64}$/)
  }
  for (const value of [observation.humanMinutes,observation.escapes,observation.days])
    assert(Number.isSafeInteger(value) && value >= 0)
  return {task:digest(task),skillDigest,level,status:result.status,
    evidenceId:result.evidenceId,rounds:result.round,findings:result.issues.length,
    metrics:{cents:result.totalCents,verified:observation.verified,
      humanMinutes:observation.humanMinutes,escapes:observation.escapes,days:observation.days}}
}

export function pair({baseline,pilot}) {
  unique(baseline.map(r=>r.task))
  unique(pilot.map(r=>r.task))
  assert.equal(baseline.length,pilot.length)
  const index = new Map(pilot.map(row=>[row.task,row]))
  return baseline.map(row=>{
    const match = index.get(row.task)
    assert(match && match.evidenceId !== row.evidenceId)
    return {task:row.task,baseline:row.metrics,pilot:match.metrics}
  })
}
