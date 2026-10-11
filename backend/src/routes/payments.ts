import { Router, Request, Response } from "express";
import { query } from "../db";
import { requireAuth } from "../middleware/auth";
import { generatePromptPayPayload } from "../utils/promptpay";
import { createThaiDoc, drawDocHeader, drawKeyValueBlock, drawTable, formatDocNumber, streamPdf } from "../utils/pdf";
import { verifySlip, slipOkConfigured } from "../utils/slipok";
import { notifyShopNewOrder, notifyShopInfo, buildOrderItemsSummary } from "../utils/line";
import { createCharge, getCharge, beamConfigured, beamConfigurationIncomplete, beamWebhookConfigured, verifyWebhookSignature, BeamMethod } from "../utils/beam";

const router = Router();

const PROMPTPAY_ID = process.env.PROMPTPAY_ID ?? "0812345678";
const PLATFORM_FEE_PERCENT = Number(process.env.PLATFORM_FEE_PERCENT ?? 5);
const MERCHANT_APP_URL = process.env.MERCHANT_APP_URL ?? "http://localhost:3000";
const FRONTEND_URL = (process.env.FRONTEND_URL ?? "http://localhost:3000").replace(/\/+$/, "");

/** แปลงชื่อ method ที่ frontend ส่งมา → BeamMethod ที่ utils/beam.ts รู้จัก */
const FRONTEND_METHOD_TO_BEAM: Record<string, BeamMethod> = {
  promptpay: "qrPromptPay",
  qrPromptPay: "qrPromptPay",
  kplus: "kplus",
  scbEasy: "scbEasy",
  krungsriApp: "krungsriApp",
  bangkokBankApp: "bangkokBankApp",
  make: "make",
};

class BeamPaymentError extends Error {
  constructor(public statusCode: number, public code: string, message: string) {
    super(message);
  }
}

function sendBeamPaymentError(err: unknown, res: Response): boolean {
  if (!(err instanceof BeamPaymentError)) return false;
  res.status(err.statusCode).json({ error: err.message, code: err.code });
  return true;
}

/**
 * สร้าง Beam charge ให้ payment ที่เพิ่ง insert/reuse แล้วคืนข้อมูลสำหรับหน้า checkout
 * ถ้า Beam ยังไม่ตั้งค่า (beamConfigured=false) → คืน null ให้ caller fallback ไปใช้ QR generate เอง
 */
async function tryCreateBeamCharge(
  paymentId: string,
  amount: number,
  method: string
): Promise<{ chargeId: string; beamMethod: BeamMethod; qrPayload?: string; redirectUrl?: string } | null> {
  if (beamConfigurationIncomplete) {
    throw new BeamPaymentError(503, "BEAM_NOT_CONFIGURED", "ระบบชำระเงินยังตั้งค่า Merchant ID และ API Key ไม่ครบ");
  }
  if (!beamConfigured) return null;
  const beamMethod = FRONTEND_METHOD_TO_BEAM[method] ?? "qrPromptPay";

  const result = await createCharge({
    amount,
    referenceId: paymentId,
    returnUrl: `${FRONTEND_URL}/checkout`,
    method: beamMethod,
  });

  if (!result.ok || !result.chargeId) {
    console.error("[beam] createCharge failed for payment", paymentId, result.reason);
    if (result.httpStatus === 401 || result.httpStatus === 403) {
      throw new BeamPaymentError(503, "BEAM_AUTHENTICATION_FAILED",
        "ระบบชำระเงินเชื่อมต่อ Beam ไม่สำเร็จ กรุณาให้ผู้ดูแลตรวจสอบ Merchant ID, API Key และ BEAM_ENV ให้ตรงกัน");
    }
    throw new BeamPaymentError(502, "BEAM_CHARGE_FAILED", "สร้างรายการชำระเงินกับ Beam ไม่สำเร็จ กรุณาลองใหม่");
  }

  await query(
    "UPDATE payments SET beam_charge_id = $1, beam_method = $2, updated_at = NOW() WHERE id = $3",
    [result.chargeId, beamMethod, paymentId]
  );

  return { chargeId: result.chargeId, beamMethod, qrPayload: result.qrPayload, redirectUrl: result.redirectUrl };
}

/** ชื่อลูกค้าไว้แสดงในการ์ด LINE — fallback เป็นอีเมลถ้ายังไม่ตั้ง display_name */
async function resolveCustomerName(userId: string): Promise<string> {
  const rows = await query<{ display_name: string | null; email: string }>(
    "SELECT display_name, email FROM users WHERE id = $1",
    [userId]
  );
  return rows[0]?.display_name || rows[0]?.email || "ลูกค้า";
}

/** คิดค่าธรรมเนียมแพลตฟอร์ม (US-605): ปัดเป็นทศนิยม 2 ตำแหน่ง */
function calcFee(amount: number): { platformFee: number; shopPayout: number } {
  const platformFee = Math.round(amount * PLATFORM_FEE_PERCENT) / 100;
  return { platformFee, shopPayout: Math.round((amount - platformFee) * 100) / 100 };
}

async function notify(userId: string, type: string, title: string, body: string, data: unknown) {
  try {
    await query(
      "INSERT INTO notifications (user_id, type, title, body, data) VALUES ($1, $2, $3, $4, $5)",
      [userId, type, title, body, JSON.stringify(data)]
    );
  } catch (err) {
    console.error("notify failed:", err);
  }
}

/**
 * GET /api/payments/qr?amount=1234.50
 * Public: สร้าง PromptPay QR payload ตามยอด (ไม่บันทึก DB) — ใช้แสดง QR ในหน้า checkout
 */
router.get("/qr", (req: Request, res: Response) => {
  const amount = Number(req.query.amount);
  if (!Number.isFinite(amount) || amount <= 0 || amount > 2_000_000) {
    res.status(400).json({ error: "amount ไม่ถูกต้อง (ต้องมากกว่า 0 และไม่เกิน 2,000,000)" });
    return;
  }
  const rounded = Math.round(amount * 100) / 100;
  res.json({
    promptpayId: PROMPTPAY_ID,
    amount: rounded,
    payload: generatePromptPayPayload(PROMPTPAY_ID, rounded),
  });
});

/**
 * POST /api/payments
 * ลูกค้าสร้างรายการชำระเงินสำหรับออเดอร์ตัด (orderId) หรือออเดอร์ทอ (weavingOrderId)
 * → คืน payment เดียว จ่ายเข้าบัญชี LAYA (PROMPTPAY_ID) ก่อน แล้วเข้า wallet ร้านหลังยืนยันสลิป
 *
 * ตะกร้าสินค้าพร้อมขาย (productOrderGroupId) อาจมีหลายร้านในตะกร้าเดียว
 * → แยกเป็นคนละ payment ต่อร้าน แต่ QR ทุกใบจ่ายเข้าบัญชี LAYA เดียวกัน — คืน { payments: [...] }
 */
router.post("/", requireAuth, async (req: Request, res: Response) => {
  try {
    const { userId } = req.user!;
    const { orderId, weavingOrderId, productOrderGroupId, method = "promptpay" } = req.body as {
      orderId?: string;
      weavingOrderId?: string;
      productOrderGroupId?: string;
      method?: string;
    };

    if (!orderId && !weavingOrderId && !productOrderGroupId) {
      res.status(400).json({ error: "ต้องระบุ orderId, weavingOrderId หรือ productOrderGroupId" });
      return;
    }

    // ── ตะกร้าสินค้าพร้อมขาย: แยก payment ต่อร้าน แต่จ่ายเข้าบัญชี LAYA ทุกใบ ──
    if (productOrderGroupId) {
      const groupRows = await query<{ customer_id: string }>(
        "SELECT customer_id FROM product_order_groups WHERE id = $1",
        [productOrderGroupId]
      );
      if (!groupRows.length) { res.status(404).json({ error: "ไม่พบออเดอร์สินค้า" }); return; }
      if (groupRows[0].customer_id !== userId) { res.status(403).json({ error: "Forbidden" }); return; }

      const shopOrders = await query<{ id: string; shop_id: string; shop_name: string; total: string }>(
        `SELECT po.id, po.shop_id, s.name AS shop_name, po.total
         FROM product_orders po JOIN shops s ON s.id = po.shop_id
         WHERE po.order_group_id = $1`,
        [productOrderGroupId]
      );
      if (!shopOrders.length) { res.status(400).json({ error: "ออเดอร์นี้ยังไม่มีรายการสินค้า" }); return; }

      const payments = [];
      for (const so of shopOrders) {
        const amount = Number(so.total);
        if (!amount || !Number.isFinite(amount) || amount <= 0) continue;

        const existing = await query<Record<string, unknown>>(
          `SELECT * FROM payments WHERE status = 'pending' AND payer_id = $1 AND product_order_id = $2 LIMIT 1`,
          [userId, so.id]
        );

        let row: Record<string, unknown>;
        if (existing.length) {
          row = existing[0];
        } else {
          const { platformFee, shopPayout } = calcFee(amount);
          const inserted = await query<Record<string, unknown>>(
            `INSERT INTO payments (product_order_group_id, product_order_id, payer_id, amount, platform_fee, shop_payout, method, status)
             VALUES ($1, $2, $3, $4, $5, $6, $7, 'pending')
             RETURNING *`,
            [productOrderGroupId, so.id, userId, amount, platformFee, shopPayout, method]
          );
          row = inserted[0];
        }

        const beam = await tryCreateBeamCharge(row.id as string, Number(row.amount), method);

        payments.push({
          ...mapPayment(row),
          shopId: so.shop_id,
          shopName: so.shop_name,
          promptpayId: PROMPTPAY_ID,
          beamChargeId: beam?.chargeId ?? null,
          redirectUrl: beam?.redirectUrl ?? null,
          qrPayload: beam?.qrPayload ?? (method === "promptpay" ? generatePromptPayPayload(PROMPTPAY_ID, Number(row.amount)) : null),
        });
      }

      res.status(201).json({ payments });
      return;
    }

    // ── ออเดอร์ตัด/ออเดอร์ทอ: payment เดียว จ่ายเข้าบัญชี LAYA ──
    let amount: number | null = null;
    if (orderId) {
      const rows = await query<{ customer_id: string; final_price: string | null; estimated_price: string | null }>(
        "SELECT customer_id, final_price, estimated_price FROM orders WHERE id = $1",
        [orderId]
      );
      if (!rows.length) { res.status(404).json({ error: "ไม่พบออเดอร์" }); return; }
      if (rows[0].customer_id !== userId) { res.status(403).json({ error: "Forbidden" }); return; }
      amount = Number(rows[0].final_price ?? rows[0].estimated_price);
    } else if (weavingOrderId) {
      const rows = await query<{ customer_id: string; final_price: string | null; estimated_price: string | null }>(
        "SELECT customer_id, final_price, estimated_price FROM weaving_orders WHERE id = $1",
        [weavingOrderId]
      );
      if (!rows.length) { res.status(404).json({ error: "ไม่พบออเดอร์ทอผ้า" }); return; }
      if (rows[0].customer_id !== userId) { res.status(403).json({ error: "Forbidden" }); return; }
      amount = Number(rows[0].final_price ?? rows[0].estimated_price);
    }

    if (!amount || !Number.isFinite(amount) || amount <= 0) {
      res.status(400).json({ error: "ออเดอร์นี้ยังไม่มีราคา (estimated/final price)" });
      return;
    }

    const promptpayId = PROMPTPAY_ID;

    // ถ้ามี payment pending อยู่แล้ว ใช้รายการเดิม (กันสร้างซ้ำ)
    const existing = await query<Record<string, unknown>>(
      `SELECT * FROM payments
       WHERE status = 'pending' AND payer_id = $1
         AND (order_id = $2 OR weaving_order_id = $3)
       LIMIT 1`,
      [userId, orderId ?? null, weavingOrderId ?? null]
    );

    if (existing.length) {
      const p = existing[0];
      const beam = await tryCreateBeamCharge(p.id as string, Number(p.amount), method);
      res.json({
        ...mapPayment(p),
        promptpayId,
        beamChargeId: beam?.chargeId ?? null,
        redirectUrl: beam?.redirectUrl ?? null,
        qrPayload: beam?.qrPayload ?? generatePromptPayPayload(promptpayId, Number(p.amount)),
      });
      return;
    }

    const { platformFee, shopPayout } = calcFee(amount);

    const rows = await query<Record<string, unknown>>(
      `INSERT INTO payments (order_id, weaving_order_id, payer_id, amount, platform_fee, shop_payout, method, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'pending')
       RETURNING *`,
      [orderId ?? null, weavingOrderId ?? null, userId, amount, platformFee, shopPayout, method]
    );

    const beam = await tryCreateBeamCharge(rows[0].id as string, amount, method);

    res.status(201).json({
      ...mapPayment(rows[0]),
      promptpayId,
      beamChargeId: beam?.chargeId ?? null,
      redirectUrl: beam?.redirectUrl ?? null,
      qrPayload: beam?.qrPayload ?? (method === "promptpay" ? generatePromptPayPayload(promptpayId, amount) : null),
    });
  } catch (err) {
    console.error(err);
    if (sendBeamPaymentError(err, res)) return;
    res.status(500).json({ error: "สร้างรายการชำระเงินไม่สำเร็จ" });
  }
});

/**
 * POST /api/payments/:id/confirm
 * ลูกค้าแนบสลิปเพื่อยืนยันการโอน — ระบบตรวจสลิปผ่าน SlipOk (ถ้าตั้งค่าไว้)
 * body: { slipUrl }
 * → mark paid, อัปเดตออเดอร์เป็น pending_confirm, แจ้งเตือนร้านค้า
 */
/**
 * มาร์ค payment เป็น paid + ผลข้างเคียงทั้งหมด (อัปเดตสถานะออเดอร์ + แจ้งเตือนร้าน/ลูกค้า)
 * ใช้ร่วมกันทั้งจาก POST /:id/confirm (แนบสลิปมือ) และ webhook ของ Beam (ยืนยันอัตโนมัติ)
 */
async function finalizePaymentPaid(
  payment: Record<string, unknown>,
  txRef: string,
  opts: { slipUrl?: string | null; slipVerified?: boolean } = {}
) {
  const payerId = payment.payer_id as string;
  const slipUrl = opts.slipUrl ?? null;
  const slipVerified = opts.slipVerified ?? false;

  const updated = await query(
    `UPDATE payments SET status = 'paid', paid_at = NOW(), transaction_ref = $1,
     slip_url = $2, slip_verified = $3, slip_verified_at = CASE WHEN $3 THEN NOW() ELSE NULL END,
     updated_at = NOW() WHERE id = $4 AND status = 'pending'
     AND beam_charge_id IS NOT DISTINCT FROM $5 RETURNING id`,
    [txRef, slipUrl, slipVerified, payment.id, payment.beam_charge_id ?? null]
  );
  // Polling และ webhook อาจมาพร้อมกัน ให้ทำผลข้างเคียงเฉพาะ request ที่เปลี่ยนสถานะได้
  if (!updated.length) return;

  const customerName = await resolveCustomerName(payerId);

  // อัปเดตออเดอร์ตัด: draft → pending_confirm (รอร้านคอนเฟิร์ม, US-212)
  if (payment.order_id) {
    const orderRows = await query<{ status: string; shop_id: string; customer_id: string }>(
      "SELECT status, shop_id, customer_id FROM orders WHERE id = $1",
      [payment.order_id]
    );
    if (orderRows.length && orderRows[0].status === "draft") {
      await query(
        "UPDATE orders SET status = 'pending_confirm', updated_at = NOW() WHERE id = $1",
        [payment.order_id]
      );
      await query(
        `INSERT INTO order_status_logs (order_id, old_status, new_status, changed_by, note)
         VALUES ($1, 'draft', 'pending_confirm', $2, 'ชำระเงินแล้ว — รอร้านยืนยัน')`,
        [payment.order_id, payerId]
      );
    }
    if (orderRows.length) {
      const shopOwner = await query<{ user_id: string }>(
        "SELECT user_id FROM shops WHERE id = $1",
        [orderRows[0].shop_id]
      );
      if (shopOwner.length) {
        await notify(
          shopOwner[0].user_id, "order_update",
          "มีออเดอร์ใหม่รอยืนยัน",
          `ลูกค้าชำระเงิน ฿${Number(payment.amount).toLocaleString()} แล้ว กรุณายืนยันออเดอร์`,
          { orderId: payment.order_id, paymentId: payment.id }
        );
        await notifyShopNewOrder(orderRows[0].shop_id, {
          domainLabel: "ออเดอร์ตัดเย็บใหม่",
          orderId: payment.order_id as string,
          customerName,
          total: Number(payment.amount),
          itemsSummary: await buildOrderItemsSummary("orders", payment.order_id as string),
          confirmPostbackData: `action=confirm&domain=orders&id=${payment.order_id}`,
          detailUrl: `${MERCHANT_APP_URL}/merchant/orders`,
          paymentStatusLabel: "ชำระเงินแล้ว ✅",
        });
      }
    }
  }

  // ตะกร้าสินค้าพร้อมขาย — payment ผูกกับ product_order เดียว (ร้านเดียว): อัปเดตเฉพาะร้านนั้น
  if (payment.product_order_id) {
    const poRows = await query<{ id: string; status: string; shop_id: string }>(
      "SELECT id, status, shop_id FROM product_orders WHERE id = $1",
      [payment.product_order_id]
    );
    if (poRows.length && poRows[0].status === "draft") {
      await query(
        "UPDATE product_orders SET status = 'pending_confirm', updated_at = NOW() WHERE id = $1",
        [poRows[0].id]
      );
      await query(
        `INSERT INTO product_order_status_logs (product_order_id, old_status, new_status, changed_by, note)
         VALUES ($1, 'draft', 'pending_confirm', $2, 'ชำระเงินแล้ว — รอร้านยืนยัน')`,
        [poRows[0].id, payerId]
      );
    }
    if (poRows.length) {
      const shopOwner = await query<{ user_id: string }>("SELECT user_id FROM shops WHERE id = $1", [poRows[0].shop_id]);
      if (shopOwner.length) {
        await notify(
          shopOwner[0].user_id, "order_update",
          "มีออเดอร์สินค้าใหม่รอยืนยัน",
          `ลูกค้าชำระเงิน ฿${Number(payment.amount).toLocaleString()} แล้ว กรุณายืนยันออเดอร์`,
          { productOrderId: poRows[0].id, paymentId: payment.id }
        );
        await notifyShopNewOrder(poRows[0].shop_id, {
          domainLabel: "ออเดอร์สินค้าใหม่",
          orderId: poRows[0].id,
          customerName,
          total: Number(payment.amount),
          itemsSummary: await buildOrderItemsSummary("product_orders", poRows[0].id),
          confirmPostbackData: `action=confirm&domain=product_orders&id=${poRows[0].id}`,
          detailUrl: `${MERCHANT_APP_URL}/merchant/orders`,
          paymentStatusLabel: "ชำระเงินแล้ว ✅",
        });
      }
    }
  } else if (payment.product_order_group_id) {
    // ── legacy: payment เก่าก่อนย้ายมาผูกรายร้าน (product_order_id เป็น null) — คงพฤติกรรมเดิมไว้ ──
    const productOrders = await query<{ id: string; status: string; shop_id: string }>(
      "SELECT id, status, shop_id FROM product_orders WHERE order_group_id = $1",
      [payment.product_order_group_id]
    );
    for (const po of productOrders) {
      if (po.status === "draft") {
        await query(
          "UPDATE product_orders SET status = 'pending_confirm', updated_at = NOW() WHERE id = $1",
          [po.id]
        );
        await query(
          `INSERT INTO product_order_status_logs (product_order_id, old_status, new_status, changed_by, note)
           VALUES ($1, 'draft', 'pending_confirm', $2, 'ชำระเงินแล้ว — รอร้านยืนยัน')`,
          [po.id, payerId]
        );
      }
      const shopOwner = await query<{ user_id: string }>("SELECT user_id FROM shops WHERE id = $1", [po.shop_id]);
      if (shopOwner.length) {
        await notify(
          shopOwner[0].user_id, "order_update",
          "มีออเดอร์สินค้าใหม่รอยืนยัน",
          `ลูกค้าชำระเงินแล้ว กรุณายืนยันออเดอร์`,
          { productOrderId: po.id, paymentId: payment.id }
        );
        await notifyShopNewOrder(po.shop_id, {
          domainLabel: "ออเดอร์สินค้าใหม่",
          orderId: po.id,
          customerName,
          total: Number(payment.amount),
          itemsSummary: await buildOrderItemsSummary("product_orders", po.id),
          confirmPostbackData: `action=confirm&domain=product_orders&id=${po.id}`,
          detailUrl: `${MERCHANT_APP_URL}/merchant/orders`,
          paymentStatusLabel: "ชำระเงินแล้ว ✅",
        });
      }
    }
  }

  // ออเดอร์ทอ: สร้างมาเป็น pending_confirm อยู่แล้ว — แจ้งเตือนร้านอย่างเดียว
  if (payment.weaving_order_id) {
    const wo = await query<{ shop_id: string }>(
      "SELECT shop_id FROM weaving_orders WHERE id = $1",
      [payment.weaving_order_id]
    );
    if (wo.length) {
      const shopOwner = await query<{ user_id: string }>(
        "SELECT user_id FROM shops WHERE id = $1",
        [wo[0].shop_id]
      );
      if (shopOwner.length) {
        await notify(
          shopOwner[0].user_id, "order_update",
          "มีออเดอร์ทอผ้าใหม่รอยืนยัน",
          `ลูกค้าชำระเงิน ฿${Number(payment.amount).toLocaleString()} แล้ว กรุณายืนยันออเดอร์ทอผ้า`,
          { weavingOrderId: payment.weaving_order_id, paymentId: payment.id }
        );
        await notifyShopInfo(wo[0].shop_id, {
          title: "ลูกค้าชำระเงินออเดอร์ทอผ้าแล้ว",
          body: `ยอด ฿${Number(payment.amount).toLocaleString()} — ${customerName}`,
          detailUrl: `${MERCHANT_APP_URL}/merchant/orders`,
        });
      }
    }
  }

  await notify(
    payerId, "order_update",
    "ชำระเงินสำเร็จ",
    `ยอด ฿${Number(payment.amount).toLocaleString()} — รอร้านยืนยันออเดอร์`,
    { paymentId: payment.id, orderId: payment.order_id, weavingOrderId: payment.weaving_order_id, productOrderGroupId: payment.product_order_group_id }
  );
}

/** ตรวจสถานะจาก Beam โดยตรงก่อนยืนยันเงิน ไม่รับสถานะจาก browser */
async function syncBeamPayment(payment: Record<string, unknown>) {
  if (payment.status !== "pending" || !payment.beam_charge_id) return;
  const chargeId = payment.beam_charge_id as string;
  const charge = await getCharge(chargeId);
  if (!charge.ok) return; // API ขัดข้อง: คงสถานะเดิมแล้วตรวจใหม่รอบถัดไป
  if (charge.referenceId !== payment.id || charge.currency !== "THB" ||
      charge.amount !== Math.round(Number(payment.amount) * 100)) {
    console.warn("[beam] charge does not match payment", payment.id);
    return;
  }
  if (charge.status === "SUCCEEDED") {
    await finalizePaymentPaid(payment, chargeId);
  } else if (charge.status === "FAILED") {
    const updated = await query(
      `UPDATE payments SET status = 'failed', transaction_ref = $1, updated_at = NOW()
       WHERE id = $2 AND status = 'pending' AND beam_charge_id = $1 RETURNING id`,
      [chargeId, payment.id]
    );
    if (updated.length) {
      await notify(payment.payer_id as string, "order_update", "ชำระเงินไม่สำเร็จ",
        `รายการชำระเงิน ฿${Number(payment.amount).toLocaleString()} ไม่สำเร็จ กรุณาลองใหม่อีกครั้ง`,
        { paymentId: payment.id, failureCode: charge.failureCode ?? null });
    }
  }
  const rows = await query<Record<string, unknown>>("SELECT * FROM payments WHERE id = $1", [payment.id]);
  if (rows.length) Object.assign(payment, rows[0]);
}

router.post("/:id/confirm", requireAuth, async (req: Request, res: Response) => {
  try {
    const { userId, role } = req.user!;
    const { slipUrl } = req.body as { slipUrl?: string };

    if (!slipUrl) { res.status(400).json({ error: "กรุณาแนบสลิปการโอนเงิน" }); return; }

    const rows = await query<Record<string, unknown>>(
      "SELECT * FROM payments WHERE id = $1",
      [req.params.id]
    );
    if (!rows.length) { res.status(404).json({ error: "ไม่พบรายการชำระเงิน" }); return; }

    const payment = rows[0];
    if (payment.payer_id !== userId && role !== "admin") {
      res.status(403).json({ error: "Forbidden" });
      return;
    }
    if (payment.status !== "pending") {
      res.status(409).json({ error: `รายการนี้อยู่ในสถานะ ${payment.status} แล้ว` });
      return;
    }

    if (payment.beam_charge_id) {
      res.status(409).json({ error: "รายการ Beam ต้องยืนยันสถานะจาก Beam API" });
      return;
    }

    // ตรวจสลิปผ่าน SlipOk ถ้าตั้งค่าไว้ — ถ้ายังไม่ตั้งค่า เก็บสลิปไว้ให้ร้าน/แอดมินตรวจเอง
    let txRef: string;
    let slipVerified = false;
    if (slipOkConfigured) {
      const result = await verifySlip(slipUrl, Number(payment.amount));
      if (!result.ok) {
        res.status(400).json({ error: "ตรวจสอบสลิปไม่สำเร็จ กรุณาตรวจสอบสลิปแล้วลองใหม่ หากยังไม่สำเร็จ กรุณาติดต่อฝ่ายบริการลูกค้า" });
        return;
      }
      txRef = result.transRef ?? `SLIPOK-${Date.now()}`;
      slipVerified = true;
    } else {
      txRef = `SLIP-${Date.now()}`;
    }

    await finalizePaymentPaid(payment, txRef, { slipUrl, slipVerified });

    res.json({ id: req.params.id, status: "paid", transactionRef: txRef });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "ยืนยันการชำระเงินไม่สำเร็จ" });
  }
});

/**
 * POST /api/payments/:id/beam-method
 * ลูกค้าสลับวิธีจ่ายของ payment ที่ยัง pending ไปใช้แอปธนาคารผ่าน Beam (KPLUS/SCB EASY/...)
 * → สร้าง charge ใหม่แทนอันเดิม คืน redirectUrl ให้ frontend พาไปแอปธนาคาร
 */
router.post("/:id/beam-method", requireAuth, async (req: Request, res: Response) => {
  try {
    const { userId } = req.user!;
    const { method } = req.body as { method?: string };
    if (!method || !FRONTEND_METHOD_TO_BEAM[method]) {
      res.status(400).json({ error: "ไม่รู้จักวิธีชำระเงินนี้" });
      return;
    }
    if (!beamConfigured) { res.status(400).json({ error: "ยังไม่ได้เปิดใช้งาน Beam Checkout" }); return; }

    const rows = await query<Record<string, unknown>>("SELECT * FROM payments WHERE id = $1", [req.params.id]);
    if (!rows.length) { res.status(404).json({ error: "ไม่พบรายการชำระเงิน" }); return; }

    const payment = rows[0];
    if (payment.payer_id !== userId) { res.status(403).json({ error: "Forbidden" }); return; }
    if (payment.status !== "pending") { res.status(409).json({ error: `รายการนี้อยู่ในสถานะ ${payment.status} แล้ว` }); return; }

    const beam = await tryCreateBeamCharge(payment.id as string, Number(payment.amount), method);
    if (!beam) { res.status(502).json({ error: "สร้างรายการชำระเงินกับ Beam ไม่สำเร็จ กรุณาลองใหม่" }); return; }

    res.json({ beamChargeId: beam.chargeId, redirectUrl: beam.redirectUrl ?? null, qrPayload: beam.qrPayload ?? null });
  } catch (err) {
    console.error(err);
    if (sendBeamPaymentError(err, res)) return;
    res.status(500).json({ error: "สลับวิธีชำระเงินไม่สำเร็จ" });
  }
});

/**
 * POST /api/payments/webhook/beam — Beam เรียกกลับมาแจ้งผล charge (ไม่ต้อง auth, ตรวจด้วย HMAC signature แทน)
 * charge.succeeded → mark paid + side effects เดิมทั้งหมด (เหมือนแนบสลิปสำเร็จ)
 * charge.failed → mark failed
 * ต้องตอบ 2xx เมื่อประมวลผลสำเร็จเท่านั้น (ตอบ non-2xx แล้ว Beam จะ retry ให้เอง ตาม spec)
 */
router.post("/webhook/beam", async (req: Request, res: Response) => {
  try {
    const signature = req.headers["x-beam-signature"] as string | undefined;
    const rawBody = (req as Request & { rawBody?: Buffer }).rawBody;

    if (!beamWebhookConfigured || !rawBody || !verifyWebhookSignature(rawBody, signature)) {
      console.warn("[beam webhook] signature verify FAILED → 401 (เช็ค BEAM_WEBHOOK_KEY)");
      res.status(401).json({ error: "Invalid signature" });
      return;
    }

    const event = req.headers["x-beam-event"] as string | undefined;
    if (event !== "charge.succeeded" && event !== "charge.failed") {
      res.status(200).json({ ok: true, ignored: true });
      return;
    }
    const body = req.body as {
      chargeId?: string; merchantId?: string; referenceId?: string;
      amount?: number; currency?: string; status?: string; failureCode?: string;
    } | null;
    const expectedStatus = event === "charge.succeeded" ? "SUCCEEDED" : "FAILED";
    if (!body || typeof body.chargeId !== "string" || !body.chargeId || body.status !== expectedStatus) {
      res.status(400).json({ error: "Invalid charge event payload" });
      return;
    }
    const chargeId = body.chargeId;

    const rows = await query<Record<string, unknown>>(
      "SELECT * FROM payments WHERE beam_charge_id = $1",
      [chargeId]
    );
    if (!rows.length) {
      // charge ไม่ตรงกับ payment ใดในระบบเรา (อาจเป็น charge ทดสอบจาก Lighthouse) — ack เฉย ๆ ไม่ต้อง retry
      res.status(200).json({ ok: true });
      return;
    }

    const payment = rows[0];
    if (body.merchantId !== process.env.BEAM_MERCHANT_ID ||
        body.referenceId !== payment.id || body.currency !== "THB" ||
        !Number.isSafeInteger(body.amount) || body.amount !== Math.round(Number(payment.amount) * 100)) {
      res.status(400).json({ error: "Charge does not match payment" });
      return;
    }
    if (payment.status !== "pending") {
      // ประมวลผลไปแล้ว (webhook อาจส่งซ้ำ) — idempotent, ack เฉยๆ
      res.status(200).json({ ok: true });
      return;
    }

    if (event === "charge.succeeded") {
      await finalizePaymentPaid(payment, chargeId, {});
    } else if (event === "charge.failed") {
      const updated = await query(
        "UPDATE payments SET status = 'failed', transaction_ref = $1, updated_at = NOW() WHERE id = $2 AND status = 'pending' AND beam_charge_id = $1 RETURNING id",
        [chargeId, payment.id]
      );
      if (updated.length) await notify(
        payment.payer_id as string, "order_update",
        "ชำระเงินไม่สำเร็จ",
        `รายการชำระเงิน ฿${Number(payment.amount).toLocaleString()} ไม่สำเร็จ กรุณาลองใหม่อีกครั้ง`,
        { paymentId: payment.id, failureCode: body.failureCode ?? null }
      );
    }

    res.status(200).json({ ok: true });
  } catch (err) {
    console.error("[beam webhook] handling failed:", err);
    res.status(500).json({ error: "webhook handling failed" });
  }
});

/**
 * GET /api/payments
 * ลูกค้าเห็นรายการของตัวเอง, ร้านเห็น payout ของออเดอร์ร้านตัวเองเท่านั้น
 * (payment ที่ผูกกับ product_order ของร้านอื่นในตะกร้าเดียวกันจะไม่แสดง), admin เห็นทั้งหมด
 */
router.get("/", requireAuth, async (req: Request, res: Response) => {
  try {
    const { userId, role, shopId } = req.user!;

    let rows: Record<string, unknown>[];
    if (role === "admin") {
      rows = await query("SELECT * FROM payments ORDER BY created_at DESC LIMIT 200");
    } else if (role === "merchant" && shopId) {
      rows = await query(
        `SELECT p.* FROM payments p
         WHERE p.order_id IN (SELECT id FROM orders WHERE shop_id = $1)
            OR p.weaving_order_id IN (SELECT id FROM weaving_orders WHERE shop_id = $1)
            OR p.product_order_id IN (SELECT id FROM product_orders WHERE shop_id = $1)
            OR (p.product_order_id IS NULL AND p.product_order_group_id IN (
                  SELECT order_group_id FROM product_orders WHERE shop_id = $1
                ))
         ORDER BY p.created_at DESC`,
        [shopId]
      );
    } else {
      rows = await query(
        "SELECT * FROM payments WHERE payer_id = $1 ORDER BY created_at DESC",
        [userId]
      );
    }

    res.json(rows.map(mapPayment));
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Failed to fetch payments" });
  }
});

/** GET /api/payments/:id */
router.get("/:id", requireAuth, async (req: Request, res: Response) => {
  try {
    const { userId, role, shopId } = req.user!;
    const rows = await query<Record<string, unknown>>(
      `SELECT p.*, o.shop_id AS order_shop_id, w.shop_id AS weaving_shop_id, po.shop_id AS product_order_shop_id
       FROM payments p
       LEFT JOIN orders o ON o.id = p.order_id
       LEFT JOIN weaving_orders w ON w.id = p.weaving_order_id
       LEFT JOIN product_orders po ON po.id = p.product_order_id
       WHERE p.id = $1`,
      [req.params.id]
    );
    if (!rows.length) { res.status(404).json({ error: "ไม่พบรายการชำระเงิน" }); return; }

    const p = rows[0];
    const isOwner = p.payer_id === userId;
    let isShop = role === "merchant" && shopId && (
      p.order_shop_id === shopId || p.weaving_shop_id === shopId || p.product_order_shop_id === shopId
    );
    if (!isShop && role === "merchant" && shopId && p.product_order_group_id && !p.product_order_id) {
      // legacy group-wide payment (ไม่ได้ผูกร้านใดร้านหนึ่งชัดเจน) — เดิมทีเดียวจ่ายได้ทุกร้านในตะกร้า
      const linked = await query<{ id: string }>(
        "SELECT id FROM product_orders WHERE order_group_id = $1 AND shop_id = $2 LIMIT 1",
        [p.product_order_group_id, shopId]
      );
      isShop = linked.length > 0;
    }
    if (!isOwner && !isShop && role !== "admin") {
      res.status(403).json({ error: "Forbidden" });
      return;
    }

    await syncBeamPayment(p);

    res.json({
      ...mapPayment(p),
      promptpayId: PROMPTPAY_ID,
      // Beam-backed payment: อย่า generate QR เอง — ฝั่ง frontend ใช้ qrPayload จากตอนสร้าง charge แทน
      // (endpoint นี้ใช้ poll เช็ค status เป็นหลัก ไม่ใช่ใบ QR ใหม่)
      qrPayload: p.status === "pending" && p.method === "promptpay" && !p.beam_charge_id
        ? generatePromptPayPayload(PROMPTPAY_ID, Number(p.amount))
        : null,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Failed to fetch payment" });
  }
});

/** โหลด payment พร้อมข้อมูลร้าน/ผู้จ่าย/shop_id ที่แท้จริง (ผ่านออเดอร์ที่ผูกอยู่) สำหรับสร้างเอกสาร */
async function loadPaymentForDocument(paymentId: string) {
  const rows = await query<Record<string, unknown>>(
    `SELECT p.*,
            COALESCE(o.shop_id, w.shop_id, po.shop_id) AS resolved_shop_id,
            s.name AS shop_name, s.address AS shop_address, s.phone AS shop_phone,
            u.display_name AS payer_name, u.email AS payer_email
     FROM payments p
     LEFT JOIN orders o ON o.id = p.order_id
     LEFT JOIN weaving_orders w ON w.id = p.weaving_order_id
     LEFT JOIN product_orders po ON po.id = p.product_order_id
     LEFT JOIN shops s ON s.id = COALESCE(o.shop_id, w.shop_id, po.shop_id)
     LEFT JOIN users u ON u.id = p.payer_id
     WHERE p.id = $1`,
    [paymentId]
  );
  return rows[0] ?? null;
}

function checkPaymentAccess(p: Record<string, unknown>, req: Request, res: Response): boolean {
  const { userId, role, shopId } = req.user!;
  const isOwner = p.payer_id === userId;
  const isShop = role === "merchant" && shopId && p.resolved_shop_id === shopId;
  if (!isOwner && !isShop && role !== "admin") { res.status(403).json({ error: "Forbidden" }); return false; }
  return true;
}

async function renderPaymentDocument(res: Response, p: Record<string, unknown>, docTitle: string, docPrefix: string) {
  const paidAt = p.paid_at ? new Date(p.paid_at as string) : new Date(p.created_at as string);
  const doc = createThaiDoc();
  drawDocHeader(doc, {
    shopName: (p.shop_name as string) ?? "LAYA",
    shopAddress: p.shop_address as string | null,
    shopPhone: p.shop_phone as string | null,
    docTitle,
    docNumber: formatDocNumber(docPrefix, p.id as string, paidAt),
    docDate: paidAt,
  });

  const y = drawKeyValueBlock(doc, doc.page.margins.left, doc.y, "ผู้ซื้อ", [
    (p.payer_name as string) ?? "-",
    (p.payer_email as string) ?? "",
  ]);
  doc.y = y + 16;

  let items: Record<string, unknown>[] = [];
  if (p.product_order_id) {
    items = await query<Record<string, unknown>>(
      "SELECT * FROM product_order_items WHERE product_order_id = $1",
      [p.product_order_id]
    );
  }

  if (items.length) {
    const tableY = drawTable(
      doc, doc.page.margins.left, doc.y,
      [
        { header: "รายการ", width: 240 },
        { header: "ราคา/หน่วย", width: 80, align: "right" },
        { header: "จำนวน", width: 60, align: "right" },
        { header: "รวม", width: 80, align: "right" },
      ],
      items.map((it) => [
        it.variant_label ? `${it.product_name} (${it.variant_label})` : (it.product_name as string),
        `฿${Number(it.unit_price).toLocaleString()}`,
        String(it.quantity),
        `฿${Number(it.subtotal).toLocaleString()}`,
      ])
    );
    doc.y = tableY;
  } else {
    doc.font("Sarabun").fontSize(10).fillColor("#374151")
      .text(`รายการ: ค่าสินค้า/บริการ ออเดอร์ #${(p.order_id ?? p.weaving_order_id ?? p.product_order_id ?? p.id as string).toString().slice(0, 8).toUpperCase()}`);
    doc.moveDown(1);
  }

  const width = doc.page.width - doc.page.margins.left - doc.page.margins.right;
  doc.font("Sarabun-Bold").fontSize(12).fillColor("#1B2A4A")
    .text(`ยอดชำระ: ฿${Number(p.amount).toLocaleString()}`, doc.page.margins.left, doc.y, { align: "right", width });
  doc.font("Sarabun").fontSize(9).fillColor("#9CA3AF")
    .text(`ชำระผ่าน: ${p.method === "promptpay" ? "พร้อมเพย์" : p.method} · อ้างอิง ${(p.transaction_ref as string) ?? "-"}`, doc.page.margins.left, doc.y, { align: "right", width });
  doc.moveDown(1);
  doc.fontSize(8).fillColor("#9CA3AF").text(
    "เอกสารนี้เป็นเอกสารสรุปการชำระเงินสำหรับการซื้อขายทั่วไป ไม่ใช่ใบกำกับภาษี",
    doc.page.margins.left, doc.y, { width }
  );

  streamPdf(res, doc, `${docPrefix.toLowerCase()}-${(p.id as string).slice(0, 8)}.pdf`);
}

/** GET /api/payments/:id/receipt.pdf — ใบเสร็จรับเงิน */
router.get("/:id/receipt.pdf", requireAuth, async (req: Request, res: Response) => {
  try {
    const p = await loadPaymentForDocument(req.params.id);
    if (!p) { res.status(404).json({ error: "ไม่พบรายการชำระเงิน" }); return; }
    if (!checkPaymentAccess(p, req, res)) return;
    if (p.status !== "paid") { res.status(400).json({ error: "ออกใบเสร็จได้เฉพาะรายการที่ชำระเงินแล้ว" }); return; }
    await renderPaymentDocument(res, p, "ใบเสร็จรับเงิน", "RC");
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "สร้างเอกสารไม่สำเร็จ" });
  }
});

/** GET /api/payments/:id/invoice.pdf — ใบแจ้งหนี้/สรุปรายการ */
router.get("/:id/invoice.pdf", requireAuth, async (req: Request, res: Response) => {
  try {
    const p = await loadPaymentForDocument(req.params.id);
    if (!p) { res.status(404).json({ error: "ไม่พบรายการชำระเงิน" }); return; }
    if (!checkPaymentAccess(p, req, res)) return;
    if (p.status !== "paid") { res.status(400).json({ error: "ออก Invoice ได้เฉพาะรายการที่ชำระเงินแล้ว" }); return; }
    await renderPaymentDocument(res, p, "Invoice", "INV");
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "สร้างเอกสารไม่สำเร็จ" });
  }
});

function mapPayment(row: Record<string, unknown>) {
  return {
    id: row.id,
    orderId: row.order_id ?? null,
    weavingOrderId: row.weaving_order_id ?? null,
    productOrderGroupId: row.product_order_group_id ?? null,
    productOrderId: row.product_order_id ?? null,
    payerId: row.payer_id,
    amount: Number(row.amount),
    platformFee: Number(row.platform_fee),
    shopPayout: Number(row.shop_payout),
    method: row.method,
    status: row.status,
    transactionRef: row.transaction_ref ?? null,
    slipUrl: row.slip_url ?? null,
    slipVerified: row.slip_verified ?? false,
    beamChargeId: row.beam_charge_id ?? null,
    beamMethod: row.beam_method ?? null,
    paidAt: row.paid_at ?? null,
    createdAt: row.created_at,
  };
}

export default router;
