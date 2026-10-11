require("tsx/cjs");
const { test, beforeEach } = require("node:test");
const assert = require("node:assert/strict");

// Exercise the actual order handlers without touching live stock or payments.
let savedGroup, savedOrders, insertedGroups;
function stubModule(path, exports) {
  const id = require.resolve(path);
  require.cache[id] = { id, filename: id, loaded: true, exports };
}
const products = [1, 2, 3].map((id) => ({ id: `product-${id}`, shop_id: `shop-${id}`,
  name: `Product ${id}`, price: 100, stock: 100, has_variants: false, images: [] }));
stubModule("../src/db.ts", {
  getClient: async () => ({
    release() {},
    query: async (sql, params = []) => {
      if (["BEGIN", "COMMIT", "ROLLBACK"].includes(sql)) return { rows: [] };
      if (sql.includes("FROM products WHERE id")) return { rows: products.filter((p) => params[0].includes(p.id)).map((p) => ({ ...p })) };
      if (sql.includes("INSERT INTO product_order_groups")) {
        insertedGroups++;
        savedGroup = { id: "group-1", customer_id: params[0], subtotal: params[9], shipping_fee: params[10],
          total: params[11], coupon_code: params[14], shipping_discount: params[15] };
        return { rows: [{ id: savedGroup.id, created_at: new Date().toISOString() }] };
      }
      if (sql.includes("INSERT INTO product_orders")) {
        const order = { id: `order-${savedOrders.length + 1}`, shop_id: params[2], status: "draft",
          subtotal: params[3], shipping_fee: params[4], total: params[5] };
        savedOrders.push(order);
        return { rows: [{ id: order.id }] };
      }
      if (sql.includes("INSERT INTO product_order_items") || sql.startsWith("UPDATE products SET stock")) return { rows: [] };
      throw new Error(`Unexpected SQL: ${sql}`);
    },
  }),
  query: async (sql) => {
    if (sql.includes("FROM product_order_groups")) return [savedGroup];
    if (sql.includes("FROM product_orders po")) return savedOrders;
    if (sql.includes("FROM product_order_items") || sql.includes("FROM payments")) return [];
    throw new Error(`Unexpected SQL: ${sql}`);
  },
});
stubModule("../src/middleware/auth.ts", { requireAuth: (_req, _res, next) => next() });
stubModule("../src/utils/pdf.ts", {});
stubModule("../src/utils/line.ts", {});
const router = require("../src/routes/product-orders.ts").default;

beforeEach(() => { savedGroup = null; savedOrders = []; insertedGroups = 0; });
const shipping = { recipientName: "Test", phone: "0800000000", addressLine1: "Test",
  subdistrict: "Test", district: "Test", province: "Test", postalCode: "40000" };
function cart(overrides = {}) {
  return { items: products.map((p) => ({ productId: p.id, quantity: 1 })), shipping, ...overrides };
}
async function request(path, body, method = "post") {
  const handler = router.stack.find((layer) => layer.route?.path === path && layer.route.methods[method]).route.stack.at(-1).handle;
  const req = { body, user: { userId: "customer-1", role: "customer" }, params: { groupId: "group-1" } };
  const res = { code: 200, status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } };
  await handler(req, res);
  return res;
}

test("coupon validation accepts trimmed case-insensitive FREESHIP50", async () => {
  const res = await request("/coupon", { couponCode: "  freeship50  " });
  assert.equal(res.code, 200);
  assert.deepEqual(res.body, { couponCode: "FREESHIP50", shippingDiscount: 50, shippingFee: 0 });
});
test("invalid, missing and non-string coupon codes are rejected", async () => {
  for (const couponCode of ["", "OTHER50", ["FREESHIP50"], 50, {}]) {
    assert.equal((await request("/coupon", { couponCode })).code, 400);
  }
});
test("coupon saves exactly 50 per checkout across three shops and persists on reload", async () => {
  const res = await request("/", cart({ couponCode: "FREESHIP50" }));
  assert.equal(res.code, 201);
  assert.equal(res.body.subtotal, 300);
  assert.equal(res.body.shippingFee, 0);
  assert.equal(res.body.shippingDiscount, 50);
  assert.equal(res.body.total, 300);
  assert.equal(res.body.orders.reduce((sum, order) => sum + order.total, 0), 300);
  assert.equal(savedGroup.coupon_code, "FREESHIP50");
  const reloaded = await request("/group/:groupId", {}, "get");
  assert.equal(reloaded.body.couponCode, "FREESHIP50");
  assert.equal(reloaded.body.shippingDiscount, 50);
  assert.equal(reloaded.body.total, 300);
});
test("without a coupon, forged client shipping and discount values cannot waive the fee", async () => {
  const res = await request("/", cart({ shippingFee: -5000, shippingDiscount: 5000 }));
  assert.equal(res.code, 201);
  assert.equal(res.body.shippingFee, 50);
  assert.equal(res.body.shippingDiscount, 0);
  assert.equal(res.body.total, 350);
  assert.equal(res.body.couponCode, null);
  assert.deepEqual(res.body.orders.map((order) => order.shippingFee), [16.67, 16.67, 16.66]);
  assert.equal(Math.round(res.body.orders.reduce((sum, order) => sum + order.total, 0) * 100), 35000);
});
test("invalid coupon cannot create an order even with a forged discount", async () => {
  assert.equal((await request("/", cart({ couponCode: "WRONG", shippingFee: 0, shippingDiscount: 50 }))).code, 400);
  assert.equal(insertedGroups, 0);
});
test("shipping discount never reduces product subtotal", async () => {
  const res = await request("/", cart({ items: [{ productId: "product-1", quantity: 1 }], couponCode: "FREESHIP50" }));
  assert.equal(res.body.total, 100);
  assert.equal(res.body.orders[0].total, 100);
});
test("repeated coupon previews never create orders or stack the eventual discount", async () => {
  for (let i = 0; i < 3; i++) {
    assert.equal((await request("/coupon", { couponCode: "FREESHIP50" })).body.shippingDiscount, 50);
  }
  assert.equal(insertedGroups, 0);
  const res = await request("/", cart({ couponCode: "FREESHIP50" }));
  assert.equal(res.body.shippingDiscount, 50);
  assert.equal(res.body.total, 300);
  assert.equal(insertedGroups, 1);
});
