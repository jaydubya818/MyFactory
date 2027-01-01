import assert from 'node:assert/strict'
import {unique, digest} from './policy.mjs'

function coverage(rows, ids, key) {
  assert.equal(rows.length, ids.length)
  if (ids.length) unique(rows.map(row => row[key]))
  assert(rows.every(row => ids.includes(row[key])))
}

export function decide(state, reports, receipts) {
  const {entries, reviewers, spec, round, session} = state
  const labels = entries.map(e => e.label)
  coverage(reports, reviewers, 'reviewer')
  coverage(receipts, labels, 'label')
  const issues = []
  const advice = []
  let spent = 0
  for (const report of reports) {
    assert.equal(report.session, session)
    coverage(report.results, labels, 'label')
    for (const row of report.results) {
      for (const finding of row.findings) {
        assert(typeof finding.note === 'string' && finding.note.trim())
        const item = {label:row.label, note:finding.note}
        if (finding.kind === 'advice') advice.push(item)
        else {
          assert.equal(finding.kind, 'defect')
          unique([finding.expected, finding.actual])
          unique([finding.steps])
          const receipt = receipts.find(r => r.label === row.label)
          const reproduction = digest([session, receipt.binding, finding.steps, finding.expected, finding.actual])
          assert(Array.isArray(receipt.reproduced) && receipt.reproduced.includes(reproduction),
            'unconfirmed defect requires verifier replay')
          issues.push({...item, reproduction})
        }
      }
    }
  }
  const ranked = []
  for (const entry of entries) {
    const r = receipts.find(row => row.label === entry.label)
    assert(r.session === session && r.binding === entry.binding)
    unique([...reviewers, ...entries.map(e => e.author), r.verifier])
    coverage(r.checks, spec.checks, 'id')
    for (const check of r.checks) {
      assert.match(check.trace, /^[0-9a-f]{64}$/)
      assert(typeof check.pass === 'boolean')
      if (!check.pass) issues.push({label:entry.label, check:check.id, trace:check.trace})
    }
    assert(Number.isSafeInteger(r.costCents) && r.costCents >= 0)
    spent += r.costCents
    if (issues.some(i => i.label === entry.label)) continue
    const weights = [35,20,15,15,10]
    assert(Array.isArray(r.scores) && r.scores.length === weights.length)
    assert(r.scores.every(n => Number.isInteger(n) && n >= 0 && n <= 100))
    const costScore = spec.budgetCents === 0 ? 100 :
      Math.max(0, Math.floor(100 * (1 - r.costCents/spec.budgetCents)))
    const points = r.scores.reduce((sum, n, i) => sum + n * weights[i], 5 * costScore)
    ranked.push({commit:entry.commit, points, cost:r.costCents})
  }
  assert(Number.isSafeInteger(spent))
  ranked.sort((a,b) => b.points-a.points || a.cost-b.cost || a.commit.localeCompare(b.commit))
  const status = spent > spec.budgetCents ? 'over-budget' :
    ranked.length ? (spec.level === 4 ? 'specialist-review' : 'recommend') :
    round === 1 ? 'repair' : 'escalate'
  return {status, spent, issues:[...new Map(issues.map(i=>[i.reproduction ?? digest(i),i])).values()], advice, ranked, planId:spec.id, round,
    candidate:status === 'recommend' ? ranked[0].commit : null, advisoryOnly:true}
}

// Reissue a fresh session for all candidates. Carry prior charges forward.
export function repairInput(input, state, reports, receipts) {
  const result = decide(state, reports, receipts)
  assert.equal(result.status, 'repair')
  return {...input, budgetCents:state.spec.budgetCents-result.spent}
}
