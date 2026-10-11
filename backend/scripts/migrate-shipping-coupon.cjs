// Additive migration. Safe to run again before starting the updated backend.
require("dotenv").config({ path: require("node:path").join(__dirname, "../.env") });
const { Client } = require("pg");
async function main() {
  const client = new Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
  try {
    await client.connect();
    await client.query(`ALTER TABLE product_order_groups
      ADD COLUMN IF NOT EXISTS coupon_code TEXT,
      ADD COLUMN IF NOT EXISTS shipping_discount NUMERIC(10,2) NOT NULL DEFAULT 0
        CHECK (shipping_discount >= 0 AND shipping_discount <= 50)`);
    console.log("Shipping coupon columns ready.");
  } finally {
    await client.end();
  }
}
main().catch((err) => { console.error("Shipping coupon migration failed:", err.message); process.exitCode = 1; });
