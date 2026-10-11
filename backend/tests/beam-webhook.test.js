// Signed webhook requests are tested locally with an in-memory database stub.
require("tsx/cjs");
const { test, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const { createHmac } = require("node:crypto");
const express = require("express");

process.env.BEAM_MERCHANT_ID = "test-merchant";
process.env.BEAM_API_KEY = "test-api-key";
process.env.BEAM_WEBHOOK_KEY = Buffer.from("offline-webhook-test-key").toString("base64");
let payment, notifications, unavailable;

function stubModule(path, exports) {
  const id = require.resolve(path);
  require.cache[id] = { id, filename: id, loaded: true, exports };
}
stubModule("../src/db.ts", {
  query: async (sql, params) => {
    if (unavailable) throw new Error("Simulated database failure");
    if (sql.startsWith("SELECT * FROM payments WHERE beam_charge_id")) {
      return params[0] === payment.beam_charge_id ? [{ ...payment }] : [];
    }
    if (sql.startsWith("SELECT display_name")) return [{ display_name: "Test", email: "test@example.invalid" }];
    if (sql.includes("INSERT INTO notifications")) { notifications++; return []; }
    if (sql.includes("UPDATE payments SET status")) {
      assert.match(sql, /status = 'pending'/);
      const paid = sql.includes("status = 'paid'");
      if (payment.status !== "pending" || payment.beam_charge_id !== (paid ? params[4] : params[0])) return [];
      payment.status = paid ? "paid" : "failed";
      return [{ id: payment.id }];
    }
    throw new Error(`Unexpected query: ${sql}`);
  },
});
stubModule("../src/middleware/auth.ts", { requireAuth: (_req, _res, next) => next() });
stubModule("../src/utils/pdf.ts", {});
stubModule("../src/utils/line.ts", {});
stubModule("../src/utils/slipok.ts", { slipOkConfigured: false });
const router = require("../src/routes/payments.ts").default;

beforeEach(() => {
  payment = { id: "payment-1", payer_id: "payer", amount: 21.25, status: "pending", beam_charge_id: "charge-1" };
  notifications = 0;
  unavailable = false;
});

function payload(overrides = {}) {
  return { chargeId: "charge-1", merchantId: "test-merchant", referenceId: "payment-1",
    status: "SUCCEEDED", amount: 2125, currency: "THB", ...overrides };
}
function sign(raw) {
  return createHmac("sha256", Buffer.from(process.env.BEAM_WEBHOOK_KEY, "base64")).update(raw).digest("base64");
}
async function webhook(body = payload(), event = "charge.succeeded", signature) {
  const rawBody = Buffer.from(JSON.stringify(body));
  const req = { body, rawBody, headers: { "x-beam-event": event, "x-beam-signature": signature ?? sign(rawBody) } };
  const res = { code: 200, status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } };
  await router.stack.find((layer) => layer.route?.path === "/webhook/beam").route.stack.at(-1).handle(req, res);
  return res;
}

test("signed charge.succeeded confirms payment and duplicate deliveries are idempotent", async () => {
  assert.equal((await webhook()).code, 200);
  assert.equal(payment.status, "paid");
  await webhook();
  assert.equal(notifications, 1);
});
test("signed charge.failed updates payment and duplicate deliveries notify once", async () => {
  const body = payload({ status: "FAILED", failureCode: "CH_PROCESSING_FAILED" });
  assert.equal((await webhook(body, "charge.failed")).code, 200);
  assert.equal(payment.status, "failed");
  await webhook(body, "charge.failed");
  assert.equal(notifications, 1);
});
test("concurrent signed deliveries perform payment transition once", async () => {
  await Promise.all([webhook(), webhook()]);
  assert.equal(payment.status, "paid");
  assert.equal(notifications, 1);
});
test("invalid signature cannot modify payments", async () => {
  assert.equal((await webhook(payload(), "charge.succeeded", "invalid")).code, 401);
  assert.equal(payment.status, "pending");
});
test("signed but mismatched money, reference or merchant is rejected", async () => {
  for (const override of [{ amount: 1 }, { amount: "2125" }, { currency: "USD" },
    { referenceId: "other" }, { merchantId: "other" }]) {
    assert.equal((await webhook(payload(override))).code, 400);
  }
  assert.equal(payment.status, "pending");
  assert.equal(notifications, 0);
});
test("unsupported events are ignored; mismatched event and payload are rejected", async () => {
  assert.equal((await webhook(payload(), "payment_link.paid")).body.ignored, true);
  assert.equal((await webhook(payload(), "charge.failed")).code, 400);
  assert.equal((await webhook(null)).code, 400);
  assert.equal(payment.status, "pending");
});
test("unknown charge is acknowledged without modifying a payment", async () => {
  assert.equal((await webhook(payload({ chargeId: "unknown-charge" }))).code, 200);
  assert.equal(payment.status, "pending");
});
test("database error returns 500 so Beam can retry", async () => {
  unavailable = true;
  assert.equal((await webhook()).code, 500);
});
test("HTTP endpoint verifies exact raw JSON bytes, including whitespace", async () => {
  const app = express();
  app.use(express.json({ verify: (req, _res, buf) => { req.rawBody = buf; } }));
  app.use("/api/payments", router);
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  try {
    const raw = JSON.stringify(payload(), null, 2);
    const url = `http://127.0.0.1:${server.address().port}/api/payments/webhook/beam`;
    const rejected = await fetch(url, { method: "POST", body: raw,
      headers: { "Content-Type": "application/json", "X-Beam-Event": "charge.succeeded", "X-Beam-Signature": sign(JSON.stringify(payload())) } });
    assert.equal(rejected.status, 401);
    const accepted = await fetch(url, { method: "POST", body: raw,
      headers: { "Content-Type": "application/json", "X-Beam-Event": "charge.succeeded", "X-Beam-Signature": sign(raw) } });
    assert.equal(accepted.status, 200);
    assert.equal(payment.status, "paid");
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
