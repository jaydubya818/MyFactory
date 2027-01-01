import assert from 'node:assert/strict'
import {randomUUID, randomInt} from 'node:crypto'
import {digest, plan, sha, unique, paths} from './policy.mjs'

// Broker state stays private. Hand out one packet at a time.
export function prepare(input, candidates, reviewers, round = 1) {
  const spec = plan(input)
  assert(round === 1 || round === 2)
  assert.equal(candidates.length, spec.builders)
  assert.equal(reviewers.length, spec.reviewers)
  unique([...candidates.map(c => c.author), ...reviewers])
  unique(candidates.map(c => c.commit))
  const entries = candidates.map(c => {
    sha(c.commit)
    assert(c.base === spec.base && c.commit !== spec.base)
    paths(c.files)
    assert(c.files.every(f => spec.files.includes(f)))
    assert.equal(typeof c.patch, 'string')
    assert(c.patch.trim().startsWith('diff --git '))
    assert(!/^(From |Author:|Co-authored-by:|Signed-off-by:)/im.test(c.patch))
    return {label:randomUUID(), commit:c.commit, author:c.author, patch:c.patch,
      binding:digest([spec.id, round, c.commit, c.patch, c.files])}
  })
  return {spec, entries, reviewers:[...reviewers], round, session:randomUUID()}
}

export function packet(state, reviewer) {
  assert(state.reviewers.includes(reviewer))
  const candidates = state.entries.map(({label, patch}) => ({label, patch}))
  if (randomInt(2)) candidates.reverse()
  const {goal, checks, base} = state.spec
  return {session:state.session, round:state.round, goal, base, checks:[...checks], candidates}
}
