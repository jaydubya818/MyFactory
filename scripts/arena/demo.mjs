import {execFileSync} from 'node:child_process'
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {digest} from './policy.mjs'
import {begin,review,evaluate,batch} from './broker.mjs'

// Local fixture only. Never execute candidate code. Verify plain text as data.
export function fixture() {
  const dir = mkdtempSync(join(tmpdir(),'arena-fixture-'))
  const git = (...args) => execFileSync('git',['-c','core.hooksPath=/dev/null',...args],
    {cwd:dir,encoding:'utf8',env:{PATH:process.env.PATH,GIT_CONFIG_GLOBAL:'/dev/null',
      GIT_CONFIG_NOSYSTEM:'1',GIT_AUTHOR_NAME:'Test',GIT_COMMITTER_NAME:'Test',
      GIT_AUTHOR_EMAIL:'test@example.invalid',GIT_COMMITTER_EMAIL:'test@example.invalid'}}).trim()
  git('init','-q')
  git('commit','--allow-empty','-qm','base')
  const base = git('rev-parse','HEAD')
  function candidate(file,content) {
    git('read-tree',base)
    writeFileSync(join(dir,file),content)
    git('add','--',file)
    const tree = git('write-tree')
    return git('commit-tree',tree,'-p',base,'-m','candidate')
  }
  const input = {task:'missing-value',goal:'Render zero as 0',base,files:['value.txt'],
    risk:3,budgetCents:20,checks:['zero']}
  const builders = [{author:'writer-one',commit:candidate('value.txt','missing')},
    {author:'writer-two',commit:candidate('value.txt','0')}]
  const reviewers = ['review-one','review-two']
  const work = begin(dir,{input,builders,reviewers})
  function evidence(current) {
    const {state} = current
    const {entries,session} = state
    const reports = state.reviewers.map(reviewer => ({session,reviewer,
      results:review(dir,current,reviewer).candidates.map(({label,patch}) => ({
        label,findings:patch.includes('+missing') ? [{kind:'defect',note:'zero lost',
          steps:'read value.txt',expected:'0',actual:'missing'}] : []
      }))}))
    const receipts = entries.map(({label,binding,commit}) => {
      const actual = git('show',commit+':value.txt')
      return {label,binding,session,verifier:'fixture-checker',costCents:4,
        checks:[{id:'zero',pass:actual==='0',trace:digest([commit,actual])}],
        reproduced:actual==='0' ? [] : [digest([session,binding,'read value.txt','0',actual])],
        scores:[100,100,90,95,90]}
    })
    return {work:current,reports,receipts}
  }
  return {dir,git,base,candidate,builders,reviewers,evidence,request:evidence(work),
    close:()=>rmSync(dir,{recursive:true,force:true})}
}

if (import.meta.main) {
  const f = fixture()
  try {
    console.log(JSON.stringify({synthetic:true,decision:evaluate(f.dir,f.request),
      simulation:batch(f.dir,[f.request])},null,2))
  } finally { f.close() }
}
