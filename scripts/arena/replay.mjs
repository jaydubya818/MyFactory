import assert from 'node:assert/strict'
import {execFileSync,spawnSync} from 'node:child_process'
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {digest} from './policy.mjs'

// Run only in a trusted clone with the historical dependencies installed.
const bad = '2de873b2e13f275dd385f00273c9647c0622855c'
const fixed = 'e7b4bc3af800042838edac228b0ec855b2ff89d9'
const file = 'apps/supervisor/test/server.test.mjs'
const git = (...args) => execFileSync('git',['-c','core.hooksPath=/dev/null',...args],{encoding:'utf8'})
assert.equal(git('rev-parse','--show-toplevel').trim(),process.cwd())
const source = git('show',fixed+':'+file)
const root = mkdtempSync(join(process.cwd(),'.arena-replay-'))
const observations = []
try {
  for (const revision of [bad,fixed]) {
    const dir = join(root,revision)
    git('worktree','add','--quiet','--detach',dir,revision)
    try {
      writeFileSync(join(dir,file),source)
      const run = spawnSync(process.execPath,['--test','--test-reporter=spec',
        '--test-name-pattern=^saved diffs reject stale candidate identities between detail refreshes$',file],
        {cwd:dir,encoding:'utf8',timeout:30000,env:{...process.env,NO_COLOR:'1'}})
      const log = run.stdout+'\n'+run.stderr
      assert.match(log,/tests 1\b/)
      if (revision === bad) {
        assert.equal(run.status,1)
        assert.match(log,/200 !== 409/)
        assert.match(log,/server\.test\.mjs:78:/)
      } else {
        assert.equal(run.status,0)
        assert.match(log,/pass 1\b/)
      }
      observations.push({revision,exit:run.status,logDigest:digest(log)})
    } finally { git('worktree','remove','--force',dir) }
  }
} finally { rmSync(root,{recursive:true,force:true}) }
console.log(JSON.stringify({testDigest:digest(source),observations},null,2))
