import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";
import { connectionClient } from "../../../scripts/overnight/factory-client.mjs";

const TOKEN = "a".repeat(64);

async function withServer(handler, run) {
  const seen = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => { seen.push({ method: req.method, url: req.url, headers: req.headers, body }); handler(req, res, body); });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  try { await run(`http://127.0.0.1:${server.address().port}`, seen); }
  finally { await new Promise((r) => server.close(r)); }
}

const json = (res, status, value) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(value)); };

test("authenticated calls send the bearer token and JSON body, and never an Origin header", async () => {
  await withServer((req, res) => json(res, 200, { ok: true }), async (origin, seen) => {
    const client = connectionClient({ origin, token: TOKEN });
    assert.deepEqual(await client.prepare({ requestId: "r1" }), { ok: true });
    assert.equal(seen[0].method, "POST");
    assert.equal(seen[0].url, "/api/connect/v1/dispatches");
    assert.equal(seen[0].headers.authorization, `Bearer ${TOKEN}`);
    assert.equal(seen[0].headers["content-type"], "application/json");
    assert.equal(seen[0].headers.origin, undefined);
    assert.deepEqual(JSON.parse(seen[0].body), { requestId: "r1" });
  });
});

test("policy is read without a token and unwraps the policy field", async () => {
  await withServer((req, res) => json(res, 200, { policy: { paidExecution: "DISABLED" } }), async (origin, seen) => {
    const client = connectionClient({ origin, token: "not-a-token" });
    assert.deepEqual(await client.policy(), { paidExecution: "DISABLED" });
    assert.equal(seen[0].url, "/api/policy");
    assert.equal(seen[0].headers.authorization, undefined);
  });
});

test("a malformed token is refused before any request is made", async () => {
  await withServer((req, res) => json(res, 200, {}), async (origin, seen) => {
    const client = connectionClient({ origin, token: "short" });
    await assert.rejects(() => client.read("r1"), /64-hex token/);
    assert.equal(seen.length, 0);
  });
});

test("non-2xx responses reject with the status and the supervisor's error text", async () => {
  await withServer((req, res) => json(res, 409, { error: "already dispatched" }), async (origin) => {
    const client = connectionClient({ origin, token: TOKEN });
    await assert.rejects(() => client.dispatch("r1", {}), /POST \/api\/connect\/v1\/dispatches\/r1\/dispatch returned 409: already dispatched/);
  });
});

test("requestPublication posts the publication.request action and unwraps result", async () => {
  await withServer((req, res) => json(res, 200, { result: { status: "requested" } }), async (origin, seen) => {
    const client = connectionClient({ origin, token: TOKEN });
    assert.deepEqual(await client.requestPublication("wo-1", "draft-pr"), { status: "requested" });
    assert.deepEqual(JSON.parse(seen[0].body), { action: "publication.request", input: { workOrderId: "wo-1", destination: "draft-pr" } });
  });
});
