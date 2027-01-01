import {readFileSync} from 'node:fs'
import {begin, review, evaluate, retry, batch} from './broker.mjs'
import {plan} from './policy.mjs'
import {isolate} from './queue.mjs'
import {outcome, pair} from './outcome.mjs'
import {compare} from './research.mjs'

const [command, file, reviewer] = process.argv.slice(2)
const repo = process.cwd()
const actions = new Map([
  ['plan',plan], ['begin',r=>begin(repo,r)], ['packet',r=>review(repo,r,reviewer)],
  ['evaluate',r=>evaluate(repo,r)], ['retry',r=>retry(repo,r)], ['batch',r=>batch(repo,r)],
  ['isolate',r=>isolate(r.batch,r.result)], ['compare',compare],
  ['outcome',r=>outcome(repo,r)], ['pair',pair]
])
try {
  if (!actions.has(command)) throw Error('Choose '+[...actions.keys()].join(', '))
  const data = JSON.parse(readFileSync(file || 0,'utf8'))
  console.log(JSON.stringify(actions.get(command)(data),null,2))
} catch {
  console.error('Arena held the request. Check the command, source, scope and evidence against README.md.')
  process.exitCode = 2
}
