import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {mkdtempSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join, resolve} from 'node:path'
import {sha, unique, digest} from './policy.mjs'

// Caller owns the trusted repository. No checkout, hooks, network or branch writes.
export function simulate(repo, base, commits) {
  sha(base)
  unique(commits)
  commits.forEach(sha)
  const dir = mkdtempSync(join(tmpdir(), 'arena-objects-'))
  try {
    const env = {PATH:process.env.PATH, GIT_CONFIG_NOSYSTEM:'1', GIT_CONFIG_GLOBAL:'/dev/null',
      GIT_NO_LAZY_FETCH:'1', GIT_AUTHOR_NAME:'Arena', GIT_COMMITTER_NAME:'Arena',
      GIT_AUTHOR_EMAIL:'arena@example.invalid', GIT_COMMITTER_EMAIL:'arena@example.invalid'}
    const git = (...args) => execFileSync('git', ['-c','core.hooksPath=/dev/null', ...args],
      {cwd:repo, env, encoding:'utf8', timeout:15000, stdio:['ignore','pipe','pipe']}).trimEnd()
    env.GIT_ALTERNATE_OBJECT_DIRECTORIES = resolve(repo, git('rev-parse','--git-path','objects'))
    env.GIT_OBJECT_DIRECTORY = dir
    assert.equal(git('rev-parse','HEAD'), base, 'stale base')
    const queued = [], deferred = [], touched = new Set()
    let head = base
    for (const commit of commits) {
      if (queued.length === 3) { deferred.push({commit, reason:'capacity'}); continue }
      if (git('show','-s','--format=%P',commit) !== base) {
        deferred.push({commit, reason:'rebase'}); continue
      }
      const names = git('diff','--no-ext-diff','--no-renames','--name-only','-z',base,commit).split('\0').filter(Boolean)
      if (!names.length || names.some(n => touched.has(n))) {
        deferred.push({commit, reason:'empty-or-overlap'}); continue
      }
      let tree
      try { tree = git('merge-tree','--write-tree',head,commit) }
      catch (error) {
        if (error.status !== 1) throw error
        deferred.push({commit, reason:'conflict'}); continue
      }
      sha(tree)
      head = git('commit-tree',tree,'-p',head,'-p',commit,'-m','shadow batch')
      queued.push(commit)
      names.forEach(n => touched.add(n))
    }
    const tree = git('rev-parse',head+'^{tree}')
    assert.equal(git('rev-parse','HEAD'),base,'base changed during simulation')
    return {base, queued, deferred, tree, batch:digest([base,queued,tree]), integration:'unverified', advisoryOnly:true}
  } finally { rmSync(dir,{recursive:true,force:true}) }
}

export function isolate(batch, result) {
  assert.equal(result.batch, batch.batch)
  assert(typeof result.pass === 'boolean' && batch.queued.length)
  if (result.pass) return {status:'awaiting-approval'}
  const mid = Math.ceil(batch.queued.length/2)
  return batch.queued.length === 1 ? {status:'return', commit:batch.queued[0]} :
    {status:'retest', groups:[batch.queued.slice(0,mid),batch.queued.slice(mid)]}
}
