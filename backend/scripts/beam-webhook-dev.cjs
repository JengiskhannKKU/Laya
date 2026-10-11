// Expose only the Beam webhook during local development (for an HTTPS tunnel).
require("dotenv").config({ path: require("node:path").join(__dirname, "../.env") });
require("tsx/cjs");
const express = require("express");
const paymentsRouter = require("../src/routes/payments.ts").default;
const { beamWebhookConfigured } = require("../src/utils/beam.ts");

const app = express();
const endpoint = "/api/payments/webhook/beam";
app.disable("x-powered-by");
app.use((req, res, next) => {
  if (req.path !== endpoint) return res.status(404).json({ error: "Not found" });
  if (req.method === "GET" || req.method === "HEAD") {
    return res.json({ service: "LAYA Beam webhook", signatureConfigured: beamWebhookConfigured });
  }
  if (req.method !== "POST") return res.status(405).end();
  next();
});
app.use(express.json({ limit: "1mb", verify: (req, _res, buf) => { req.rawBody = buf; } }));
app.use("/api/payments", paymentsRouter);
const port = Number(process.env.BEAM_WEBHOOK_DEV_PORT || 4001);
app.listen(port, "127.0.0.1", () => {
  console.log(`Beam webhook listening at http://127.0.0.1:${port}${endpoint}`);
  console.log(`Webhook signing key configured: ${beamWebhookConfigured}`);
});
