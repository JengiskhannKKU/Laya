/**
 * Client กลางสำหรับ Beam Checkout (beamcheckout.com) — payment gateway จริง
 * แทนที่ระบบ generate PromptPay QR เอง + ตรวจสลิปมือ ด้วย Charges API ของ Beam
 * (สร้าง charge → ได้ QR/redirect → ตรวจสถานะผ่าน API ด้วย Merchant API Key เดิม)
 *
 * ตั้งค่าผ่าน env: BEAM_MERCHANT_ID, BEAM_API_KEY, BEAM_ENV (playground|production)
 * BEAM_WEBHOOK_KEY เป็นตัวเลือกเพิ่มเติม ไม่จำเป็นสำหรับการตรวจสถานะผ่าน API
 * ถ้ายังไม่ตั้งค่า → beamConfigured=false (payments.ts จะ fallback ไปใช้ QR + สลิปแบบเดิม)
 *
 * Docs: https://docs.beamcheckout.com/webhook-authentication, https://docs.beamcheckout.com/webhook-event-types
 */

import { createHmac, timingSafeEqual } from "crypto";

const BEAM_MERCHANT_ID = process.env.BEAM_MERCHANT_ID ?? "";
const BEAM_API_KEY = process.env.BEAM_API_KEY ?? "";
const BEAM_WEBHOOK_KEY = process.env.BEAM_WEBHOOK_KEY ?? "";
const BEAM_ENV = (process.env.BEAM_ENV ?? "playground").toLowerCase();

const BEAM_BASE_URL =
  BEAM_ENV === "production" ? "https://api.beamcheckout.com" : "https://playground.api.beamcheckout.com";

export const beamConfigured = Boolean(BEAM_MERCHANT_ID && BEAM_API_KEY);
export const beamConfigurationIncomplete = Boolean(BEAM_MERCHANT_ID || BEAM_API_KEY) && !beamConfigured;
export const beamWebhookConfigured = Boolean(BEAM_WEBHOOK_KEY);

/** วิธีจ่ายที่ฝั่งลูกค้าเลือกได้ผ่าน Beam — qrPromptPay คือค่าเริ่มต้น ที่เหลือเป็นแอปธนาคาร (REDIRECT flow) */
export type BeamMethod = "qrPromptPay" | "kplus" | "scbEasy" | "krungsriApp" | "bangkokBankApp" | "make";

const METHOD_TO_TYPE: Record<BeamMethod, string> = {
  qrPromptPay: "QR_PROMPT_PAY",
  kplus: "KPLUS",
  scbEasy: "SCB_EASY",
  krungsriApp: "KRUNGSRI_APP",
  bangkokBankApp: "BANGKOK_BANK_APP",
  make: "MAKE",
};

function authHeader(): string {
  return "Basic " + Buffer.from(`${BEAM_MERCHANT_ID}:${BEAM_API_KEY}`).toString("base64");
}

export interface CreateChargeParams {
  amount: number; // บาท (จะแปลงเป็นสตางค์ให้เอง)
  referenceId: string;
  returnUrl: string;
  method: BeamMethod;
  /** QR หมดอายุกี่วินาทีนับจากนี้ (ค่าเริ่มต้น 900s ให้ตรงกับ countdown หน้า checkout) */
  expirySeconds?: number;
}

export interface BeamChargeResult {
  ok: boolean;
  httpStatus?: number;
  chargeId?: string;
  actionRequired?: "NONE" | "REDIRECT" | "ENCODED_IMAGE";
  qrPayload?: string; // rawData ของ QR (ใช้ render ต่อกับ QRCodeSVG เดิมได้เลย)
  qrExpiry?: string;
  redirectUrl?: string;
  reason?: string;
}

/** สร้าง charge ใหม่ผ่าน Beam Charges API */
export async function createCharge(params: CreateChargeParams): Promise<BeamChargeResult> {
  if (!beamConfigured) return { ok: false, reason: "Beam not configured" };

  const paymentMethodType = METHOD_TO_TYPE[params.method];
  const amountSatang = Math.round(params.amount * 100);
  if (!Number.isSafeInteger(amountSatang) || amountSatang < 1) {
    return { ok: false, reason: "Invalid charge amount" };
  }

  const body: Record<string, unknown> = {
    amount: amountSatang,
    currency: "THB",
    referenceId: params.referenceId,
    returnUrl: params.returnUrl,
    skip3dsFlow: false,
    paymentMethod: { paymentMethodType },
  };

  if (params.method === "qrPromptPay") {
    const expiry = new Date(Date.now() + (params.expirySeconds ?? 900) * 1000).toISOString();
    (body.paymentMethod as Record<string, unknown>).qrPromptPay = { expiryTime: expiry };
  }

  try {
    const res = await fetch(`${BEAM_BASE_URL}/api/v1/charges`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: authHeader(),
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10000),
    });

    const data: any = await res.json().catch(() => ({}));

    if (!res.ok) {
      console.error("[beam] create charge failed:", res.status);
      return { ok: false, httpStatus: res.status, reason: data?.message ?? `Beam returned ${res.status}` };
    }

    if (typeof data.chargeId !== "string" || !data.chargeId ||
        (data.actionRequired === "ENCODED_IMAGE" && !data.encodedImage?.rawData) ||
        (data.actionRequired === "REDIRECT" && !data.redirect?.redirectUrl) ||
        !["NONE", "ENCODED_IMAGE", "REDIRECT"].includes(data.actionRequired)) {
      return { ok: false, reason: "Invalid Beam charge response" };
    }

    return {
      ok: true,
      chargeId: data.chargeId,
      actionRequired: data.actionRequired,
      qrPayload: data.encodedImage?.rawData,
      qrExpiry: data.encodedImage?.expiry,
      redirectUrl: data.redirect?.redirectUrl,
    };
  } catch (err) {
    console.error("[beam] create charge error:", (err as Error).message);
    return { ok: false, reason: "network error" };
  }
}

export interface BeamChargeStatus {
  ok: boolean;
  chargeId?: string;
  referenceId?: string;
  amount?: number; // สตางค์ ตาม Charges API
  currency?: string;
  status?: "PENDING" | "SUCCEEDED" | "FAILED";
  failureCode?: string;
  reason?: string;
}

/** เช็คสถานะ charge ตรงกับ Beam โดยใช้ Merchant API Key ไม่ต้องมี Webhook Key */
export async function getCharge(chargeId: string): Promise<BeamChargeStatus> {
  if (!beamConfigured) return { ok: false, reason: "Beam not configured" };
  try {
    const res = await fetch(`${BEAM_BASE_URL}/api/v1/charges/${encodeURIComponent(chargeId)}`, {
      headers: { Authorization: authHeader() },
      signal: AbortSignal.timeout(10000),
    });
    const data: any = await res.json().catch(() => ({}));
    if (!res.ok) return { ok: false, reason: data?.message ?? `Beam returned ${res.status}` };
    if (data.chargeId !== chargeId || !["PENDING", "SUCCEEDED", "FAILED"].includes(data.status)) {
      return { ok: false, reason: "Invalid Beam charge status response" };
    }
    return {
      ok: true, chargeId: data.chargeId, referenceId: data.referenceId,
      amount: data.amount, currency: data.currency,
      status: data.status, failureCode: data.failureCode,
    };
  } catch (err) {
    return { ok: false, reason: (err as Error).message };
  }
}

/**
 * ตรวจลายเซ็น webhook ตาม spec ของ Beam:
 * HMAC-SHA256(rawBody) โดยใช้ key ที่ decode จาก base64 (BEAM_WEBHOOK_KEY) แล้วเทียบผลแบบ base64
 */
export function verifyWebhookSignature(rawBody: Buffer, signature: string | undefined): boolean {
  if (!BEAM_WEBHOOK_KEY || !signature) return false;
  const key = Buffer.from(BEAM_WEBHOOK_KEY, "base64");
  const expected = createHmac("sha256", key).update(rawBody).digest("base64");
  const a = Buffer.from(expected);
  const b = Buffer.from(signature);
  return a.length === b.length && timingSafeEqual(a, b);
}
