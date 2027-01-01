# Engineering autonomy rollout

The first release is an offline experiment. No authority to publish, change grants, dispatch paid work or declare production success follows from a recommendation. Keep deployments independent of the experiment.

| Stage | Owner and deliverable | Acceptance test and fallback |
|---|---|---|
| 0. Inventory | Operator records current source, environment, permitted paths, model budget, verifier version and accountable owner. Check the current MyEve client against MissionControl's Sofie contract, including cancellation, reconnect and settled outcomes. | Repeat submission returns one mission and one charge. Missing provenance or ambiguous status pauses execution. Preserve existing holds. |
| 1. Decisions | MyEve resolves versioned principles, goals and research instructions before dispatch. Attach a frozen plan to each WorkOrder. | Replay the same inputs and compare plan digests. Any goal, scope or base change requires new evidence. |
| 2. Rules | MyFactory inventories each applicable instruction, its enforcing test, historical failing revision and fixed revision. Keep judgment calls in prose. | Begin with stale diff identity. Run identical tests before and after the fix. Infrastructure errors never count as defect reproduction. |
| 3. Competition | MyFactory allocates one writer per disposable checkout from the same commit. Deny shared caches, peer access, network and credentials. Only a broker sees identities. | Run two independent builds and two fresh reviewers on high-risk tasks. Verify packet redaction and reject self-review, duplicate identities, missing coverage and stale results. |
| 4. Assurance | Independent verification service reruns frozen acceptance checks and reviewer reproductions in a protected environment. Store candidate, command ID, expected/actual, trace digest and signed receipt. | Reject arbitrary reviewer commands. Test tampering, duplicate receipts and verifier outages. After one repair pass escalate unresolved work. |
| 5. Integration | MissionControl serializes eligible changes per repository. Simulate groups of up to three and rerun integration checks against the combined tree. | Inject conflicts, stale base and a failing combination. Bisect failures, preserve successful work and revalidate after every base change. Keep merge credentials outside workers. |
| 6. Learning | Knowledge service stores redacted outcome, human minutes, cost, defects and follow-up window. MyEve presents a weekly decision with counterexamples. | Compare 20 distinct matched historical tasks, including failures. Hold on incomplete coverage. Never promote a prompt or policy automatically. |
| 7. Release | Operator approves one reversible, low-risk canary after qualification. Verify source, deployment, health and business event independently. | Stop on incorrect evidence, unexpected spend, regressions or cross-tenant access. Disable routing and restore last qualified version. |

## Measurement protocol

Select tasks before looking at results. Balance fixes, features, integrations and regressions. Freeze the original base and held-out checks. Randomize presentation order. Compare existing and proposed workflows under identical limits, including failed attempts in total cost. Count a task once. Track escaped defects over the same seven-day observation window. Twenty pairs are a pilot, not statistical proof. Increasing autonomy requires operator review even if all targets pass.

## Boundaries

The offline implementation belongs under scripts/arena. Integrations should consume existing WorkOrder, Result and evidence contracts through adapters. Do not introduce another identity service or a competing authorizer. Keep project data and real evaluation results out of source control. A failed experiment can be removed by dropping this directory.
