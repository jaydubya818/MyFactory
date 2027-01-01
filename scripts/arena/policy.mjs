import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {posix} from 'node:path'

export const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
export const sha = value => assert.match(value, /^[a-f0-9]{40}$/)
export function unique(list) {
  assert(Array.isArray(list) && list.length && new Set(list).size === list.length)
  for (const item of list) assert(typeof item === 'string' && item.trim())
}
export function paths(list) {
  unique(list)
  for (const path of list) {
    assert(!path.startsWith('/') && !path.endsWith('/') && posix.normalize(path) === path)
    assert(!/[\\\x00-\x1f]/.test(path) && !path.split('/').some(p => ['.', '..', '.git'].includes(p.toLowerCase())))
  }
}

export function plan({task, base, goal, files, checks, risk, budgetCents}) {
  sha(base)
  unique([task])
  unique([goal])
  paths(files)
  unique(checks)
  assert(Number.isInteger(risk) && risk >= 0 && risk <= 4)
  assert(Number.isSafeInteger(budgetCents) && budgetCents >= 0)
  const floor = Math.max(...files.map(f => {
    if (/auth|payment|credential|permission|billing|migration|\.github\/|security/i.test(f)) return 4
    if (/policy|worker|approval|supervisor|contract|ledger|verif/i.test(f)) return 3
    return /^docs\/.*\.md$/.test(f) ? 0 : 2
  }))
  const level = Math.max(floor, risk)
  const skillDigest = digest(['design-principles','project-goals','empirical-research'].map(name =>
    readFileSync(new URL('./skills/'+name+'/SKILL.md',import.meta.url),'utf8')))
  const spec = {version:2, skillDigest, task, base, goal, files:[...files].sort(), checks:[...checks].sort(),
    level, budgetCents, builders:level >= 3 ? 2 : 1, reviewers:level >= 3 ? 2 : level >= 2 ? 1 : 0}
  return {...spec, id:digest(spec), advisoryOnly:true}
}
