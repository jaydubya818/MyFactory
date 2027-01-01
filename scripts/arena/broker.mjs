import {execFileSync} from 'node:child_process'
import assert from 'node:assert/strict'
import {sha, plan, digest} from './policy.mjs'
import {prepare, packet} from './packets.mjs'
import {decide, repairInput} from './decision.mjs'
import {simulate} from './queue.mjs'

function git(repo, ...args) {
  return execFileSync('git',args,{cwd:repo,encoding:'utf8',timeout:15000,
    env:{...process.env,GIT_NO_LAZY_FETCH:'1'},maxBuffer:4000000})
}

function collect(repo, input, builders, reviewers, round) {
  const {base} = plan(input)
  assert.equal(git(repo,'rev-parse','HEAD').trim(),base,'stale base')
  const candidates = builders.map(({commit,author}) => {
    sha(commit)
    assert.equal(git(repo,'show','-s','--format=%P',commit).trim(),base,'require single parent at plan base')
    const args = ['diff','--no-color','--no-ext-diff','--no-textconv','--no-renames']
    const files = git(repo,...args,'--name-only','-z',base,commit).split('\0').filter(Boolean)
    const patch = git(repo,...args,base,commit)
    assert(!/^Binary files /m.test(patch) && !patch.includes('\uFFFD'), 'require reviewable text')
    return {commit,author,base,files,patch}
  })
  return prepare(input,candidates,reviewers,round)
}

export function begin(repo, request) {
  const {input, builders, reviewers} = request
  return {input, state:collect(repo,input,builders,reviewers,1), previousSpend:0}
}

function check(repo, work) {
  const {input, state} = work
  assert.equal(plan(input).id,state.spec.id)
  const rebuilt = collect(repo,input,state.entries,state.reviewers,state.round)
  assert.deepEqual(rebuilt.spec,state.spec)
  assert.deepEqual(rebuilt.entries.map(e => e.binding),state.entries.map(e => e.binding))
  assert.deepEqual(rebuilt.entries.map(e => e.patch),state.entries.map(e => e.patch))
}

export function review(repo, work, reviewer) {
  check(repo,work)
  return packet(work.state,reviewer)
}

export function evaluate(repo, {work, reports, receipts}) {
  check(repo,work)
  const result = decide(work.state,reports,receipts)
  return {...result,totalCents:work.previousSpend+result.spent,
    evidenceId:digest([work.state.session,reports,receipts])}
}

export function retry(repo, request) {
  const {work, reports, receipts, builders, reviewers} = request
  const result = evaluate(repo,request)
  const input = repairInput(work.input,work.state,reports,receipts)
  assert.equal(work.state.round,1)
  const prior = [...work.state.reviewers,...work.state.entries.map(e=>e.author)]
  assert(reviewers.every(id => !prior.includes(id)), 'fresh reviewers required')
  assert(builders.every(b => !work.state.reviewers.includes(b.author)))
  return {input,state:collect(repo,input,builders,reviewers,2),previousSpend:result.totalCents,
    predecessor:result.evidenceId}
}

export function batch(repo, requests) {
  const commits = requests.map(request => {
    const result = evaluate(repo,request)
    assert.equal(result.status,'recommend')
    return result.candidate
  })
  return simulate(repo,requests[0].work.input.base,commits)
}
