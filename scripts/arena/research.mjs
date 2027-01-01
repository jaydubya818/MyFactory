import assert from 'node:assert/strict'
import {unique} from './policy.mjs'

export function compare(pairs) {
  unique(pairs.map(p => p.task))
  function summarize(side) {
    let cost = 0, minutes = 0, successes = 0, escapes = 0
    for (const pair of pairs) {
      const record = pair[side]
      assert(record.days === 7 && typeof record.verified === 'boolean')
      for (const n of [record.cents, record.humanMinutes, record.escapes])
        assert(Number.isSafeInteger(n) && n >= 0)
      cost += record.cents
      minutes += record.humanMinutes
      escapes += record.escapes
      if (record.verified) successes++
    }
    assert([cost, minutes, escapes].every(Number.isSafeInteger))
    return {cost, minutes, successes, escapes, centsPerSuccess:successes ? cost/successes : null}
  }
  const baseline = summarize('baseline'), pilot = summarize('pilot')
  const review = pairs.length >= 20 && pilot.successes > 0 && pilot.successes >= baseline.successes &&
    pilot.escapes <= baseline.escapes && pilot.minutes <= baseline.minutes &&
    (baseline.successes === 0 || pilot.centsPerSuccess <= baseline.centsPerSuccess)
  return {tasks:pairs.length, baseline, pilot, recommendation:review ? 'operator-review' : 'hold',
    regressions:pairs.filter(p => (p.baseline.verified && !p.pilot.verified) ||
      p.pilot.escapes > p.baseline.escapes).map(p => p.task), advisoryOnly:true}
}
