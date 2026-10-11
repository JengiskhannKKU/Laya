export const CHECKOUT_SHIPPING_FEE = 50;
const FREE_SHIPPING_CODE = "FREESHIP50";

/** One shipping discount per checkout, regardless of the number of shops. */
export function shippingQuote(input?: unknown) {
  if (input != null && typeof input !== "string") throw new Error("โค้ดส่วนลดไม่ถูกต้อง");
  const couponCode = typeof input === "string" ? input.trim().toUpperCase() : "";
  if (couponCode && couponCode !== FREE_SHIPPING_CODE) throw new Error("โค้ดส่วนลดไม่ถูกต้อง");
  const shippingDiscount = couponCode ? Math.min(50, CHECKOUT_SHIPPING_FEE) : 0;
  return {
    couponCode: couponCode || null,
    shippingDiscount,
    shippingFee: CHECKOUT_SHIPPING_FEE - shippingDiscount,
  };
}

/** Allocate in satang so the sum of all shop payments matches the checkout. */
export function allocateShipping(subtotals: number[], shippingFee: number): number[] {
  const total = subtotals.reduce((sum, amount) => sum + amount, 0);
  let remaining = Math.round(shippingFee * 100);
  return subtotals.map((amount, index) => {
    const satang = index === subtotals.length - 1
      ? remaining
      : Math.min(remaining, Math.round((amount / total) * shippingFee * 100));
    remaining -= satang;
    return satang / 100;
  });
}
