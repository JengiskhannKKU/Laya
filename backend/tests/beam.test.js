// Offline contract tests: no real credentials, Beam requests, database or notifications.
require("tsx/cjs");
const { test, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");

process.env.BEAM_MERCHANT_ID = "test-merchant";
process.env.BEAM_API_KEY = "test-api-key";
process.env.BEAM_ENV = "playground";
delete process.env.BEAM_WEBHOOK_KEY;

const beam = require("../src/utils/beam.ts");
const originalFetch = global.fetch;
after(() => { global.fetch = originalFetch; });
let payment, notifications, apiCalls;
function stubModule(path, exports) {
  const id = require.resolve(path);
  require.cache[id] = { id, filename: id, loaded: true, exports };
}
stubModule("../src/db.ts", {
  query: async (sql, params) => {
    if (sql.startsWith("SELECT customer_id, final_price")) return [{ customer_id: "payer", final_price: "21.25" }];
    if (sql.includes("SELECT p.*") || sql.startsWith("SELECT * FROM payments")) return [{ ...payment }];
    if (sql.startsWith("SELECT display_name")) return [{ display_name: "Test", email: "test@example.invalid" }];
    if (sql.includes("INSERT INTO notifications")) { notifications++; return []; }
    if (sql.includes("UPDATE payments SET status")) {
      assert.match(sql, /status = 'pending'/);
      const paid = sql.includes("status = 'paid'");
      const expectedCharge = paid ? params[4] : params[0];
      if (payment.status !== "pending" || payment.beam_charge_id !== expectedCharge) return [];
      payment.status = paid ? "paid" : "failed";
      payment.transaction_ref = params[0];
      if (paid) payment.paid_at = new Date().toISOString();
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

async function request(path = "/:id", method = "get", userId = "payer", body = {}) {
  const route = router.stack.find((layer) => layer.route?.path === path && layer.route.methods[method]).route;
  const req = { params: { id: payment.id }, user: { userId, role: "customer" }, headers: {}, body };
  const res = { code: 200, status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } };
  await route.stack.at(-1).handle(req, res);
  return res;
}

function mockCharge(overrides = {}, httpStatus = 200) {
  global.fetch = async (url, options) => {
    apiCalls++;
    assert.equal(url, "https://playground.api.beamcheckout.com/api/v1/charges/charge-1");
    assert.equal(options.headers.Authorization, `Basic ${Buffer.from("test-merchant:test-api-key").toString("base64")}`);
    return new Response(JSON.stringify({ chargeId: "charge-1", referenceId: "payment-1", amount: 2125,
      currency: "THB", status: "SUCCEEDED", ...overrides }), { status: httpStatus });
  };
}

beforeEach(() => {
  payment = { id: "payment-1", payer_id: "payer", amount: 21.25, status: "pending", method: "promptpay", beam_charge_id: "charge-1" };
  notifications = 0;
  apiCalls = 0;
  mockCharge();
});

test("create charge uses HTTPS, Merchant Basic Auth and satang from attached API contract", async () => {
  global.fetch = async (url, options) => {
    assert.equal(url, "https://playground.api.beamcheckout.com/api/v1/charges");
    assert.equal(options.method, "POST");
    assert.equal(options.headers.Authorization, `Basic ${Buffer.from("test-merchant:test-api-key").toString("base64")}`);
    const body = JSON.parse(options.body);
    assert.equal(body.amount, 2125);
    assert.equal(body.currency, "THB");
    assert.equal(body.referenceId, "payment-1");
    assert.equal(body.skip3dsFlow, false);
    assert.equal(body.paymentMethod.paymentMethodType, "QR_PROMPT_PAY");
    assert.ok(Date.parse(body.paymentMethod.qrPromptPay.expiryTime) > Date.now());
    return new Response(JSON.stringify({ chargeId: "charge-1", actionRequired: "ENCODED_IMAGE", encodedImage: { rawData: "qr-data" } }), { status: 201 });
  };
  const result = await beam.createCharge({ amount: 21.25, referenceId: "payment-1", returnUrl: "https://example.invalid/checkout", method: "qrPromptPay" });
  assert.equal(result.ok, true);
  assert.equal(result.qrPayload, "qr-data");
});

test("polling confirms payment with API Key and no Webhook Key", async () => {
  assert.equal(beam.beamWebhookConfigured, false);
  const res = await request();
  assert.equal(res.body.status, "paid");
  assert.equal(res.body.transactionRef, "charge-1");
  assert.equal(notifications, 1);
  await request();
  assert.equal(notifications, 1);
  assert.equal(apiCalls, 1);
});

test("concurrent polls confirm and notify only once", async () => {
  await Promise.all([request(), request()]);
  assert.equal(payment.status, "paid");
  assert.equal(notifications, 1);
});

test("failed charge becomes failed once", async () => {
  mockCharge({ status: "FAILED", failureCode: "CH_PROCESSING_FAILED" });
  assert.equal((await request()).body.status, "failed");
  await request();
  assert.equal(notifications, 1);
});

test("pending, mismatched and unavailable charges never confirm money", async () => {
  for (const overrides of [{ status: "PENDING" }, { amount: 1 }, { currency: "USD" },
    { referenceId: "other-payment" }, { chargeId: "other-charge" }, { status: "UNKNOWN" }]) {
    mockCharge(overrides);
    assert.equal((await request()).body.status, "pending");
  }
  mockCharge({}, 401);
  assert.equal((await request()).body.status, "pending");
  global.fetch = async () => { throw new Error("offline"); };
  assert.equal((await request()).body.status, "pending");
  assert.equal(notifications, 0);
});

test("unauthorized payer cannot trigger Beam reconciliation", async () => {
  assert.equal((await request("/:id", "get", "other-payer")).code, 403);
  assert.equal(apiCalls, 0);
});

test("manual slip cannot bypass Beam verification", async () => {
  const res = await request("/:id/confirm", "post", "payer", { slipUrl: "https://example.invalid/slip" });
  assert.equal(res.code, 409);
  assert.equal(payment.status, "pending");
});

test("unsigned webhook is rejected even when API-only polling is enabled", async () => {
  const res = await request("/webhook/beam", "post", "payer", { chargeId: "charge-1", status: "SUCCEEDED" });
  assert.equal(res.code, 401);
  assert.equal(payment.status, "pending");
});

test("malformed create response is not accepted as a charge", async () => {
  global.fetch = async () => new Response(JSON.stringify({ chargeId: "charge-1", actionRequired: "ENCODED_IMAGE" }), { status: 201 });
  assert.equal((await beam.createCharge({ amount: 21.25, referenceId: "payment-1", returnUrl: "https://example.invalid", method: "qrPromptPay" })).ok, false);
});

test("Beam creation errors do not switch an existing Beam payment to manual QR", async () => {
  global.fetch = async () => new Response(JSON.stringify({ message: "Unauthorized" }), { status: 401 });
  const res = await request("/:id/beam-method", "post", "payer", { method: "promptpay" });
  assert.ok(res.code >= 400);
  assert.equal(res.body.qrPayload, undefined);
  assert.equal(payment.beam_charge_id, "charge-1");
});

test("POST /payments reports Beam credential/environment mismatch instead of generic 500", async () => {
  global.fetch = async () => new Response(JSON.stringify({ message: "Unauthorized" }), { status: 401 });
  const res = await request("/", "post", "payer", { orderId: "order-1" });
  assert.equal(res.code, 503);
  assert.equal(res.body.code, "BEAM_AUTHENTICATION_FAILED");
  assert.equal(res.body.error.includes("test-api-key"), false);
  assert.equal(payment.status, "pending");
});
