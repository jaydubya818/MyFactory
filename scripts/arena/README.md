# Offline engineering arena

Use this pilot to compare candidate revisions in a trusted clone. See [the implementation plan](PLAN.md) for staged rollout and ownership. Node 24.22+ and Git 2.48 were used for development. No package installation is needed for the demo or arena suite.

```sh
node scripts/arena/demo.mjs
node --test scripts/arena/arena.test.mjs
```

The demo makes temporary commits, reads zero as text, simulates reviews and submits only the passing commit to a disposable integration tree. It makes no network requests. The simulation discards its objects and prints the tree ID for comparison. It does not run application integration tests.

For the separate historical regression, use a trusted full clone containing both pinned revisions, compatible supervisor dependencies at the root and loopback access. Run `node scripts/arena/replay.mjs` from the root. It uses transient detached worktrees and requires the old 200/409 mismatch and a passing fixed revision. Failure to start the supervisor is inconclusive.

## Broker workflow

Run `node scripts/arena/cli.mjs COMMAND INPUT.json` from a trusted repository with HEAD at the planned base. Omit the filename to read JSON from stdin. Save output in restricted storage outside the repository. Command errors exit 2. The executable fixture in demo.mjs supplies complete data examples.

1. **plan** accepts an input object like the one below. Use the [principles](skills/design-principles/SKILL.md) and [goal instructions](skills/project-goals/SKILL.md) before dispatch. These templates require explicit loading. Freeze the base, skill versions and operator-approved risk. Heuristics only raise risk.
2. **begin** accepts {input, builders, reviewers}. Each builder has author and commit. Each reviewer is a distinct identifier. Builders must submit single-parent commits off the same base. Provide one builder for levels 0–2 and two for 3–4. Provide zero reviewers below 2, one for 2 and two above. The returned work object is broker-private.
3. **packet** accepts that work object and a reviewer ID as the final CLI argument. Distribute only that reviewer's packet. Inspect the diff itself for embedded identity or sensitive material before distribution. Avoid shared reviewer sessions.
4. **evaluate** takes {work, reports, receipts}. Each report contains reviewer, session and results for all labels. Each result has label and findings. Advice needs kind "advice" and note. A defect needs kind "defect", note, steps, expected and actual. Have a separate trusted verifier reproduce the issue before submission. Never run commands from a review.
5. Each receipt contains session, label, binding, verifier, costCents, checks, reproduced and scores. Each check contains id, boolean pass and a SHA-256 trace digest. The reproduced array holds SHA-256 digests of UTF-8 JSON.stringify([session,binding,steps,expected,actual]). Allocate all costs once across candidates. Scores from 0 to 100 cover correctness, regressions, maintainability, reliability and architecture with weights 35/20/15/15/10. Remaining 5% rewards unused candidate budget. Mandatory checks always precede ranking.
6. **retry** accepts the evaluation input extended with builders and fresh reviewers only after a repair decision. It carries unused funds into the second round. Specialist review, escalation and over-budget outcomes cannot enter the queue.
7. **batch** accepts an array of evaluation inputs. Files that overlap defer. Each batch has at most three commits. **isolate** accepts {batch, result} where result contains batch (the batch digest) and a boolean pass. Retest both groups on failure. If both pass separately, retain the original combination as an interaction failure.
8. **outcome** takes {request, observation} where request is the evaluation input and observation contains evidenceId, candidate, verified, outcomeTrace, humanMinutes, escapes and days. **pair** matches {baseline, pilot} lists by task digest. Feed its output to **compare** following the [research protocol](skills/empirical-research/SKILL.md). Record comparable bases and check versions externally.

```json
{
  "task":"zero-preservation",
  "base":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "goal":"Display zero as 0 and leave missing data blank",
  "files":["value.txt"],
  "checks":["zero","missing"],
  "risk":3,
  "budgetCents":20
}
```

Replace the example base with a real commit. The budget is a fixture value.

## Trust boundary

This is a local decision aid. It trusts the operator, Git configuration, identities, persisted state, costs, verifier and observed metrics. Hashes detect mismatches but do not authenticate claims. State can be edited or replayed by anyone with filesystem access. Review labels hide broker metadata only. Patches can reveal authors. Budgets are evaluated after the fact. The broker neither launches agents nor isolates processes. No signed receipt integration, durable grant enforcement, external publication, merge or deployment is enabled. Preserve the existing release gate.
