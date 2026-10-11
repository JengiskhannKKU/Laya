"use client";

/**
 * Checkout สินค้าจากตะกร้า — premium redesign (2-column บนเดสก์ท็อป, sticky order summary)
 * - 3 ขั้นในหน้าเดียว: ที่อยู่ → ตรวจสอบ → สแกนจ่าย (PromptPay)
 * - จัดกลุ่มสินค้าตามร้านค้า (ตะกร้ารวมหลายร้าน จ่าย QR เดียว)
 * - ใช้ authFetch: token สดเสมอ + auto-refresh แก้ปัญหา "Invalid or expired token"
 */

import { useState, useEffect, useMemo } from "react";
import dynamic from "next/dynamic";
import Box from "@mui/material/Box";
import Typography from "@mui/material/Typography";
import Button from "@mui/material/Button";
import IconButton from "@mui/material/IconButton";
import TextField from "@mui/material/TextField";
import Divider from "@mui/material/Divider";
import CircularProgress from "@mui/material/CircularProgress";
import Alert from "@mui/material/Alert";

import { QRCodeSVG } from "qrcode.react";
import { formatPromptPayIdDisplay } from "@/lib/promptpay";
import { authFetch, SessionExpiredError } from "@/lib/api-auth";
import AddressGeoFields from "@/components/checkout/AddressGeoFields";
import SlipUploadBox from "@/components/checkout/SlipUploadBox";
import type { LatLng } from "@/components/checkout/LocationPickerMap";

import ArrowBackIosNewRoundedIcon from "@mui/icons-material/ArrowBackIosNewRounded";
import LocationOnOutlinedIcon from "@mui/icons-material/LocationOnOutlined";
import StorefrontOutlinedIcon from "@mui/icons-material/StorefrontOutlined";
import CheckRoundedIcon from "@mui/icons-material/CheckRounded";
import CheckCircleRoundedIcon from "@mui/icons-material/CheckCircleRounded";
import LockOutlinedIcon from "@mui/icons-material/LockOutlined";
import QrCode2RoundedIcon from "@mui/icons-material/QrCode2Rounded";
import ReplayRoundedIcon from "@mui/icons-material/ReplayRounded";
import EditOutlinedIcon from "@mui/icons-material/EditOutlined";
import AddCommentOutlinedIcon from "@mui/icons-material/AddCommentOutlined";
import PlaceRoundedIcon from "@mui/icons-material/PlaceRounded";
import AddRoundedIcon from "@mui/icons-material/AddRounded";
import RemoveRoundedIcon from "@mui/icons-material/RemoveRounded";
import DeleteOutlineRoundedIcon from "@mui/icons-material/DeleteOutlineRounded";
import HomeRoundedIcon from "@mui/icons-material/HomeRounded";
import CreditCardRoundedIcon from "@mui/icons-material/CreditCardRounded";
import AccountBalanceRoundedIcon from "@mui/icons-material/AccountBalanceRounded";
import AccountBalanceWalletRoundedIcon from "@mui/icons-material/AccountBalanceWalletRounded";
import GppGoodRoundedIcon from "@mui/icons-material/GppGoodRounded";
import VerifiedUserRoundedIcon from "@mui/icons-material/VerifiedUserRounded";
import LocalShippingRoundedIcon from "@mui/icons-material/LocalShippingRounded";
import LocalOfferOutlinedIcon from "@mui/icons-material/LocalOfferOutlined";
import ExpandMoreRoundedIcon from "@mui/icons-material/ExpandMoreRounded";
import Checkbox from "@mui/material/Checkbox";
import FormControlLabel from "@mui/material/FormControlLabel";
import Collapse from "@mui/material/Collapse";

import { useRouter } from "next/navigation";
import { useAuth } from "@/lib/auth-context";
import { useCartStore, cartSubtotal, cartLineKey, CartLine } from "@/lib/cart-store";
import Image from "next/image";
import MobileLayout from "@/components/layout/MobileLayout";
import { motion, AnimatePresence } from "framer-motion";
import { useLanguage } from "@/lib/i18n/LanguageContext";
import { productDisplayName } from "@/lib/live-products";

// Leaflet ต้องรันฝั่ง client เท่านั้น (ใช้ window) — โหลดแบบ dynamic ปิด SSR
const LocationPickerMap = dynamic(() => import("@/components/checkout/LocationPickerMap"), {
  ssr: false,
  loading: () => (
    <Box sx={{ height: 220, borderRadius: "14px", bgcolor: "#F3EDE2", display: "flex", alignItems: "center", justifyContent: "center" }}>
      <CircularProgress size={22} sx={{ color: "#C5A55A" }} />
    </Box>
  ),
});

const API_BASE = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000";
const SHIPPING_FEE = 50;
const FONT = '"Kanit", sans-serif';
const NAVY = "#1B2A4A";
const GOLD = "#C5A55A";
const IVORY = "#FAF6F0";
const CARD_BORDER = "#EFE9DD";

const fieldSx = {
  "& .MuiOutlinedInput-root": {
    borderRadius: "12px",
    bgcolor: "#FFFFFF",
    fontFamily: FONT,
    fontSize: "0.9rem",
    "& fieldset": { borderColor: "#E5DFD6" },
    "&:hover fieldset": { borderColor: "#C5A55A" },
    "&.Mui-focused fieldset": { borderColor: "#C5A55A", borderWidth: 1.5 },
  },
  "& .MuiInputLabel-root": { fontFamily: FONT, fontSize: "0.85rem" },
  "& .MuiInputLabel-root.Mui-focused": { color: "#C5A55A" },
};

/** การ์ดหลัก — ขาว มุมโค้ง 18px เงานุ่ม padding กว้างขึ้นตามสเปกพรีเมียม */
const cardSx = {
  bgcolor: "#FFFFFF",
  borderRadius: "18px",
  border: `1px solid ${CARD_BORDER}`,
  boxShadow: "0 2px 14px rgba(27,42,74,0.05)",
};

// ── Resume checkout session ──
// เก็บ orderGroupId ไว้ตอนสร้างออเดอร์สำเร็จ — ถ้าลูกค้าออกจากแอปไปจ่ายเงินแล้วกลับมา (ปิดแท็บ/รีโหลด)
// จะได้ resume ไปหน้าจ่ายเดิมแทนที่จะสร้างออเดอร์ใหม่ซ้ำ (ซึ่งจะตัดสต็อกซ้ำ)
const CHECKOUT_SESSION_KEY = "laya-checkout-session-v1";
const CHECKOUT_SESSION_MAX_AGE_MS = 15 * 60 * 1000; // ตรงกับ timeLeft เริ่มต้น 900 วินาที

interface CheckoutSession {
  orderGroupId: string;
  createdAt: number;
}

function saveCheckoutSession(orderGroupId: string) {
  try {
    localStorage.setItem(CHECKOUT_SESSION_KEY, JSON.stringify({ orderGroupId, createdAt: Date.now() }));
  } catch {
    // localStorage ไม่พร้อมใช้งาน (private mode ฯลฯ) — ไม่กระทบการสั่งซื้อปกติ แค่ resume ไม่ได้
  }
}

function loadCheckoutSession(): CheckoutSession | null {
  try {
    const raw = localStorage.getItem(CHECKOUT_SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed?.orderGroupId || !parsed?.createdAt) return null;
    return parsed as CheckoutSession;
  } catch {
    return null;
  }
}

function clearCheckoutSession() {
  try {
    localStorage.removeItem(CHECKOUT_SESSION_KEY);
  } catch {
    // เพิกเฉย
  }
}

interface PaymentInfo {
  id: string;
  shopName: string;
  amount: number;
  qrPayload: string;
  promptpayId: string;
  confirmed: boolean;
  slipUrl?: string;
  beamChargeId?: string | null;
  redirectUrl?: string | null;
}

interface CheckoutTotals {
  subtotal: number;
  shippingFee: number;
  shippingDiscount: number;
  couponCode: string | null;
  total: number;
}

/** วิธีจ่ายผ่านแอปธนาคาร (Beam REDIRECT flow) — โชว์เป็นทางเลือกคู่กับ QR PromptPay */
const BEAM_BANK_APPS: { id: string; label: string }[] = [
  { id: "kplus", label: "K PLUS" },
  { id: "scbEasy", label: "SCB EASY" },
  { id: "krungsriApp", label: "Krungsri App" },
  { id: "bangkokBankApp", label: "Bangkok Bank" },
  { id: "make", label: "MAKE by KBank" },
];

interface SavedAddress {
  id: string;
  label: string;
  recipientName: string;
  phone: string;
  addressLine1: string;
  subdistrict: string;
  district: string;
  province: string;
  postalCode: string;
  lat: number | null;
  lng: number | null;
  isDefault: boolean;
}

export default function CheckoutPage() {
  const router = useRouter();
  const { t, locale } = useLanguage();
  const { user, session, loading: authLoading } = useAuth();

  const STEPS = [t("checkout.steps.address"), t("checkout.steps.review"), t("checkout.steps.payment")];
  const PAYMENT_METHODS = [
    { id: "promptpay", label: t("checkout.paymentMethods.promptpay"), icon: QrCode2RoundedIcon, active: true },
    { id: "card", label: t("checkout.paymentMethods.card"), icon: CreditCardRoundedIcon, active: false },
    { id: "transfer", label: t("checkout.paymentMethods.transfer"), icon: AccountBalanceRoundedIcon, active: false },
    { id: "wallet", label: t("checkout.paymentMethods.wallet"), icon: AccountBalanceWalletRoundedIcon, active: false },
  ];
  const TRUST_BADGES = [
    { icon: LockOutlinedIcon, label: t("checkout.trustBadges.ssl") },
    { icon: GppGoodRoundedIcon, label: t("checkout.trustBadges.securePayment") },
    { icon: VerifiedUserRoundedIcon, label: t("checkout.trustBadges.satisfaction") },
    { icon: LocalShippingRoundedIcon, label: t("checkout.trustBadges.trackableShipping") },
  ];
  const items = useCartStore((s) => s.items);
  const clearCart = useCartStore((s) => s.clear);
  const updateQuantity = useCartStore((s) => s.updateQuantity);
  const removeItem = useCartStore((s) => s.removeItem);

  const [hydrated, setHydrated] = useState(false);
  const [step, setStep] = useState(0); // 0 address, 1 review, 2 payment
  const [shipping, setShipping] = useState({
    recipientName: "", phone: "", addressLine1: "", subdistrict: "", district: "",
    province: "", postalCode: "", note: "",
  });
  const [pin, setPin] = useState<LatLng | null>(null);
  const [addressGuess, setAddressGuess] = useState("");
  const [showNote, setShowNote] = useState(false);
  const [fieldError, setFieldError] = useState("");

  // ── สมุดที่อยู่ ──
  const [savedAddresses, setSavedAddresses] = useState<SavedAddress[]>([]);
  const [addressesLoaded, setAddressesLoaded] = useState(false);
  const [selectedAddressId, setSelectedAddressId] = useState<string | null>(null);
  const [showNewForm, setShowNewForm] = useState(false);
  const [saveNewAddress, setSaveNewAddress] = useState(true);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [payments, setPayments] = useState<PaymentInfo[]>([]);
  const [paying, setPaying] = useState(false);
  const [orderGroupId, setOrderGroupId] = useState<string | null>(null);
  const [timeLeft, setTimeLeft] = useState(900);
  // กำลังตรวจสอบ session checkout ค้างอยู่ไหม — กันหน้าเด้งกลับ /cart ก่อนเช็คเสร็จ (ตะกร้ายังไม่ว่าง แต่ payments ยังไม่ทันโหลด)
  const [resumingSession, setResumingSession] = useState(true);

  // ── คูปองค่าจัดส่ง — ตรวจสอบและคำนวณยอดซ้ำจาก backend เมื่อสร้างออเดอร์ ──
  const [showCoupon, setShowCoupon] = useState(true);
  const [couponCode, setCouponCode] = useState("");
  const [couponMsg, setCouponMsg] = useState("");
  const [applyingCoupon, setApplyingCoupon] = useState(false);
  const [appliedCoupon, setAppliedCoupon] = useState<{ couponCode: string; shippingDiscount: number } | null>(null);
  const [orderTotals, setOrderTotals] = useState<CheckoutTotals | null>(null);

  useEffect(() => setHydrated(true), []);
  useEffect(() => {
    if (!hydrated || authLoading) return; // รอ auth โหลดเสร็จก่อน — กัน redirect ทั้งที่ล็อกอินอยู่
    if (!user) { router.push("/auth/login"); return; }
    if (resumingSession) return; // รอเช็ค session ค้างก่อน กันเด้งกลับ /cart ทั้งที่กำลังจะ resume หน้าจ่ายเงิน
    if (items.length === 0 && payments.length === 0) router.push("/cart");
  }, [hydrated, authLoading, user, resumingSession, items.length, payments.length, router]);

  /**
   * Resume checkout ค้าง — ลูกค้าออกจากแอปไปจ่ายเงิน (สแกน QR ในแอปธนาคาร) แล้วกลับมา ไม่ควรต้องกดสั่งซื้อใหม่
   * (ซึ่งจะสร้างออเดอร์ซ้ำ + ตัดสต็อกซ้ำ) — เช็ค session ที่ค้างไว้ครั้งเดียวตอนโหลดหน้า
   */
  useEffect(() => {
    if (!hydrated || authLoading) return; // ยังโหลดไม่เสร็จ — รอ (resumingSession ยังเป็น true อยู่)
    if (!user || !session?.access_token) { setResumingSession(false); return; } // ไม่ได้ล็อกอิน — ไม่มีอะไรให้ resume

    const pending = loadCheckoutSession();
    if (!pending) { setResumingSession(false); return; }

    (async () => {
      try {
        const age = Date.now() - pending.createdAt;
        const groupRes = await authFetch(`${API_BASE}/api/product-orders/group/${pending.orderGroupId}`);
        if (!groupRes.ok) { clearCheckoutSession(); return; }
        const group = await groupRes.json();
        const childOrders: { id: string; status: string }[] = group.orders ?? [];

        if (age > CHECKOUT_SESSION_MAX_AGE_MS) {
          // หมดเวลา — ยกเลิกออเดอร์ย่อยที่ยังไม่จ่าย (draft) คืนสต็อกให้ ที่จ่ายไปแล้วปล่อยไว้ตามสถานะจริง
          await Promise.all(
            childOrders
              .filter((o) => o.status === "draft")
              .map((o) =>
                authFetch(`${API_BASE}/api/product-orders/${o.id}/status`, {
                  method: "PATCH",
                  body: JSON.stringify({ status: "cancelled", note: "หมดเวลาชำระเงิน — ยกเลิกอัตโนมัติ" }),
                }).catch(() => {})
              )
          );
          clearCheckoutSession();
          return;
        }

        // A cancelled checkout must return to the editable form, not the paid success page.
        if (childOrders.length > 0 && childOrders.every((o) => o.status === "cancelled")) {
          clearCheckoutSession();
          return;
        }
        const stillDraft = childOrders.some((o) => o.status === "draft");
        if (!stillDraft) {
          // จ่ายเงินสำเร็จไปแล้วตอนที่ลูกค้าไม่อยู่หน้านี้ — ไปหน้าสำเร็จเลย
          clearCheckoutSession();
          clearCart();
          router.push(`/orders/product/${pending.orderGroupId}/success`);
          return;
        }

        // ยังไม่จ่าย และยังไม่หมดเวลา — resume หน้าสแกนจ่ายด้วย QR เดิม (payments.ts รียูส payment row เดิมให้)
        const payRes = await authFetch(`${API_BASE}/api/payments`, {
          method: "POST",
          body: JSON.stringify({ productOrderGroupId: pending.orderGroupId }),
        });
        const pay = await payRes.json();
        if (!payRes.ok || !(pay.payments ?? []).length) { clearCheckoutSession(); return; }

        const list: PaymentInfo[] = (pay.payments as { id: string; shopName: string; amount: number; qrPayload: string; promptpayId: string; beamChargeId?: string | null; redirectUrl?: string | null }[]).map((p) => ({
          id: p.id, shopName: p.shopName, amount: p.amount, qrPayload: p.qrPayload, promptpayId: p.promptpayId, confirmed: false,
          beamChargeId: p.beamChargeId ?? null, redirectUrl: p.redirectUrl ?? null,
        }));
        setOrderGroupId(pending.orderGroupId);
        setOrderTotals({ subtotal: group.subtotal, shippingFee: group.shippingFee,
          shippingDiscount: group.shippingDiscount ?? 0, couponCode: group.couponCode ?? null, total: group.total });
        setCouponCode(group.couponCode ?? "");
        setPayments(list);
        setTimeLeft(Math.max(0, 900 - Math.floor(age / 1000)));
        setStep(2);
      } catch {
        clearCheckoutSession();
      } finally {
        setResumingSession(false);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hydrated, authLoading, user, session?.access_token]);

  useEffect(() => {
    let timer: NodeJS.Timeout;
    if (step === 2 && payments.length > 0 && timeLeft > 0) timer = setInterval(() => setTimeLeft((t) => t - 1), 1000);
    return () => clearInterval(timer);
  }, [step, payments.length, timeLeft]);

  /** จ่ายผ่าน Beam ทุกใบไหม (all-or-nothing ตามการตั้งค่า Beam ฝั่ง backend) — ถ้าใช่ไม่ต้องแนบสลิปมือ */
  const usingBeam = payments.length > 0 && payments.every((p) => !!p.beamChargeId);

  const completeCheckoutSuccess = () => {
    clearCheckoutSession();
    clearCart();
    router.push(`/orders/product/${orderGroupId}/success`);
  };

  /**
   * Poll สถานะ payment ที่จ่ายผ่าน Beam ทุก 4 วิ — backend ตรวจสถานะผ่าน Beam API
   * (mark paid อัตโนมัติ) หน้านี้แค่รอเช็คแล้วพาไปหน้าสำเร็จเมื่อครบทุกใบ
   */
  useEffect(() => {
    if (step !== 2 || !usingBeam) return;
    const pendingIds = payments.filter((p) => !p.confirmed).map((p) => p.id);
    if (!pendingIds.length) { completeCheckoutSuccess(); return; }

    const poll = async () => {
      try {
        const results = await Promise.all(
          pendingIds.map((id) => authFetch(`${API_BASE}/api/payments/${id}`).then((r) => r.json()).catch(() => null))
        );
        setPayments((prev) => prev.map((p) => {
          const idx = pendingIds.indexOf(p.id);
          if (idx === -1) return p;
          const status = results[idx]?.status;
          return status === "paid" ? { ...p, confirmed: true } : p;
        }));
      } catch {
        // เช็คไม่สำเร็จ — เดี๋ยว interval รอบถัดไปลองใหม่
      }
    };
    const interval = setInterval(poll, 4000);
    return () => clearInterval(interval);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step, usingBeam, payments.map((p) => `${p.id}:${p.confirmed}`).join(",")]);

  /** โหลดสมุดที่อยู่ — เลือก default (หรือใบแรก) ให้อัตโนมัติ, ถ้าไม่มีเลยให้เปิดฟอร์มใหม่ทันที */
  useEffect(() => {
    if (!user || !session?.access_token) return;
    authFetch(`${API_BASE}/api/addresses`)
      .then((res) => res.json())
      .then((data: SavedAddress[]) => {
        setSavedAddresses(data);
        if (data.length > 0) {
          const def = data.find((a) => a.isDefault) ?? data[0];
          applyAddress(def);
          setShowNewForm(false);
        } else {
          setShowNewForm(true);
        }
      })
      .catch(() => setShowNewForm(true))
      .finally(() => setAddressesLoaded(true));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, session?.access_token]);

  const applyAddress = (a: SavedAddress) => {
    setSelectedAddressId(a.id);
    setShipping({
      recipientName: a.recipientName, phone: a.phone, addressLine1: a.addressLine1,
      subdistrict: a.subdistrict, district: a.district, province: a.province,
      postalCode: a.postalCode, note: "",
    });
    setPin(a.lat != null && a.lng != null ? { lat: a.lat, lng: a.lng } : null);
  };

  const startNewAddress = () => {
    setSelectedAddressId(null);
    setShowNewForm(true);
    setShipping({ recipientName: "", phone: "", addressLine1: "", subdistrict: "", district: "", province: "", postalCode: "", note: "" });
    setPin(null);
  };

  const handleDeleteAddress = async (id: string) => {
    try {
      await authFetch(`${API_BASE}/api/addresses/${id}`, { method: "DELETE" });
      const next = savedAddresses.filter((a) => a.id !== id);
      setSavedAddresses(next);
      if (selectedAddressId === id) {
        if (next.length > 0) applyAddress(next[0]);
        else startNewAddress();
      }
    } catch {
      // ลบไม่สำเร็จ — เงียบไว้ ผู้ใช้กดใหม่ได้
    }
  };

  const cartTotal = useMemo(() => cartSubtotal(items), [items]);
  const subtotal = orderTotals?.subtotal ?? cartTotal;
  const shippingDiscount = orderTotals?.shippingDiscount ?? (items.length ? appliedCoupon?.shippingDiscount ?? 0 : 0);
  const shippingBeforeDiscount = orderTotals
    ? orderTotals.shippingFee + orderTotals.shippingDiscount
    : (items.length > 0 ? SHIPPING_FEE : 0);
  const total = orderTotals?.total ?? (subtotal + shippingBeforeDiscount - shippingDiscount);
  const couponLocked = loading || applyingCoupon || !!orderGroupId;
  const activeCouponCode = orderTotals?.couponCode ?? appliedCoupon?.couponCode;

  /** จัดกลุ่มสินค้าตามร้าน — ให้ลูกค้าเห็นชัดว่าตะกร้ามาจากกี่ร้าน */
  const byShop = useMemo(() => {
    const groups = new Map<string, CartLine[]>();
    for (const line of items) {
      const key = line.product.shopName ?? "LAYA";
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key)!.push(line);
    }
    return [...groups.entries()];
  }, [items]);

  const handleSessionExpired = () => {
    setError(t("checkout.errors.sessionExpired"));
    setTimeout(() => router.push("/auth/login"), 1500);
  };

  const validateAddress = () => {
    const { recipientName, phone, addressLine1, subdistrict, district, province, postalCode } = shipping;
    if (!recipientName || !phone || !addressLine1 || !province || !district || !subdistrict || !postalCode) {
      setFieldError(t("checkout.errors.fillAllFields"));
      return false;
    }
    if (!/^0\d{9}$/.test(phone)) {
      setFieldError(t("checkout.errors.invalidPhone"));
      return false;
    }
    if (postalCode.length !== 5) {
      setFieldError(t("checkout.errors.invalidPostalCode"));
      return false;
    }
    setFieldError("");
    return true;
  };

  /** บันทึกที่อยู่ใหม่ไว้ในสมุดที่อยู่ (best-effort — ไม่บล็อกการสั่งซื้อถ้าบันทึกไม่สำเร็จ) */
  const persistNewAddressIfNeeded = async () => {
    if (!showNewForm || !saveNewAddress) return;
    try {
      await authFetch(`${API_BASE}/api/addresses`, {
        method: "POST",
        body: JSON.stringify({
          label: savedAddresses.length === 0 ? "บ้าน" : "ที่อยู่ใหม่",
          recipientName: shipping.recipientName,
          phone: shipping.phone,
          addressLine1: shipping.addressLine1,
          subdistrict: shipping.subdistrict,
          district: shipping.district,
          province: shipping.province,
          postalCode: shipping.postalCode,
          lat: pin?.lat,
          lng: pin?.lng,
        }),
      });
    } catch {
      // บันทึกที่อยู่ไม่สำเร็จ — ไม่กระทบการสั่งซื้อ ผู้ใช้บันทึกเองทีหลังได้
    }
  };

  /** สร้างออเดอร์ + payment (คนละ QR ต่อร้าน จ่ายตรงเข้าบัญชีร้าน) แล้วเข้าขั้นสแกนจ่าย */
  const handleSubmitOrder = async () => {
    if (applyingCoupon || loading) return;
    setLoading(true);
    setError("");
    try {
      await persistNewAddressIfNeeded();

      let paymentGroupId = orderGroupId;
      if (!paymentGroupId) {
        const orderRes = await authFetch(`${API_BASE}/api/product-orders`, {
          method: "POST",
          body: JSON.stringify({
            items: items.map((i) => ({ productId: i.productId, variantId: i.variantId, quantity: i.quantity })),
            shipping: {
              recipientName: shipping.recipientName,
              phone: shipping.phone,
              addressLine1: shipping.addressLine1,
              subdistrict: shipping.subdistrict,
              district: shipping.district,
              province: shipping.province,
              postalCode: shipping.postalCode,
              note: shipping.note || undefined,
              lat: pin?.lat,
              lng: pin?.lng,
            },
            couponCode: appliedCoupon?.couponCode,
          }),
        });
        const order = await orderRes.json();
        if (!orderRes.ok) throw new Error(order.error ?? t("checkout.errors.orderFailed"));
        setOrderGroupId(order.id);
        setOrderTotals({ subtotal: order.subtotal, shippingFee: order.shippingFee,
          shippingDiscount: order.shippingDiscount ?? 0, couponCode: order.couponCode ?? null, total: order.total });
        saveCheckoutSession(order.id);
        paymentGroupId = order.id;
      }

      const payRes = await authFetch(`${API_BASE}/api/payments`, {
        method: "POST",
        body: JSON.stringify({ productOrderGroupId: paymentGroupId }),
      });
      const pay = await payRes.json();
      if (!payRes.ok) throw new Error(pay.error ?? t("checkout.errors.paymentCreateFailed"));

      const list: PaymentInfo[] = (pay.payments ?? []).map((p: {
        id: string; shopName: string; amount: number; qrPayload: string; promptpayId: string; beamChargeId?: string | null; redirectUrl?: string | null;
      }) => ({
        id: p.id, shopName: p.shopName, amount: p.amount, qrPayload: p.qrPayload, promptpayId: p.promptpayId,
        confirmed: false, beamChargeId: p.beamChargeId ?? null, redirectUrl: p.redirectUrl ?? null,
      }));
      if (!list.length) throw new Error(t("checkout.errors.paymentCreateFailed"));
      setPayments(list);
      setTimeLeft(900);
      setStep(2);
    } catch (err) {
      if (err instanceof SessionExpiredError) { handleSessionExpired(); return; }
      setError(err instanceof Error ? err.message : t("checkout.errors.genericFailed"));
    } finally {
      setLoading(false);
    }
  };

  /** ยืนยันจ่ายแล้วทุกร้านที่ยังไม่ยืนยัน — ต้องแนบสลิปทุกร้านก่อน (ตรวจผ่าน SlipOk ฝั่ง backend) */
  /** ยืนยันจ่ายแล้วด้วยสลิป — ใช้เฉพาะ fallback ตอน Beam ยังไม่ได้ตั้งค่า (payment ที่จ่ายผ่าน Beam ยืนยันอัตโนมัติผ่าน webhook อยู่แล้ว) */
  const handleConfirmPaid = async () => {
    const pending = payments.filter((p) => !p.confirmed && !p.beamChargeId);
    if (!pending.length) return;
    if (pending.some((p) => !p.slipUrl)) { setError(t("checkout.errors.attachAllSlips")); return; }
    setPaying(true);
    setError("");
    try {
      for (const p of pending) {
        const res = await authFetch(`${API_BASE}/api/payments/${p.id}/confirm`, {
          method: "POST",
          body: JSON.stringify({ slipUrl: p.slipUrl }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error ?? t("checkout.errors.confirmShopFailed").replace("{shop}", p.shopName));
      }
      completeCheckoutSuccess();
    } catch (err) {
      if (err instanceof SessionExpiredError) { handleSessionExpired(); return; }
      setError(err instanceof Error ? err.message : t("checkout.errors.confirmFailed"));
    } finally {
      setPaying(false);
    }
  };

  const setPaymentSlip = (paymentId: string, slipUrl: string) => {
    setPayments((prev) => prev.map((p) => (p.id === paymentId ? { ...p, slipUrl } : p)));
  };

  /** ลูกค้าเลือกจ่ายผ่านแอปธนาคาร (Beam REDIRECT) แทน QR — พาไปแอปธนาคารทันที */
  const handlePayWithBankApp = async (paymentId: string, method: string) => {
    setError("");
    try {
      const res = await authFetch(`${API_BASE}/api/payments/${paymentId}/beam-method`, {
        method: "POST",
        body: JSON.stringify({ method }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? t("checkout.errors.genericFailed"));
      if (data.redirectUrl) window.location.href = data.redirectUrl;
    } catch (err) {
      if (err instanceof SessionExpiredError) { handleSessionExpired(); return; }
      setError(err instanceof Error ? err.message : t("checkout.errors.genericFailed"));
    }
  };

  /** QR หมดอายุ — ขอ charge ใหม่จาก Beam (ถ้าใช้ Beam) แล้วรีเซ็ตนาฬิกาถอยหลัง */
  const handleShowQrAgain = async () => {
    if (!usingBeam) { setTimeLeft(900); return; }
    try {
      const refreshed = await Promise.all(
        payments.map(async (p) => {
          const res = await authFetch(`${API_BASE}/api/payments/${p.id}/beam-method`, {
            method: "POST",
            body: JSON.stringify({ method: "qrPromptPay" }),
          });
          const data = await res.json();
          if (!res.ok) return p;
          return { ...p, beamChargeId: data.beamChargeId ?? p.beamChargeId, qrPayload: data.qrPayload ?? p.qrPayload };
        })
      );
      setPayments(refreshed);
    } catch {
      // ขอ QR ใหม่ไม่สำเร็จ — อย่างน้อยยังรีเซ็ตนาฬิกาให้กดลองใหม่ได้
    } finally {
      setTimeLeft(900);
    }
  };

  const handleBack = () => {
    if (step === 2) { setStep(1); return; } // QR ยังอยู่ กลับมาดูรายการได้
    if (step === 1) { setStep(0); return; }
    router.back();
  };

  const handlePrimary = () => {
    if (step === 0) { if (validateAddress()) setStep(1); return; }
    if (step === 1) { handleSubmitOrder(); return; }
    handleConfirmPaid();
  };

  const handleApplyCoupon = async () => {
    if (couponLocked || !couponCode.trim() || !items.length) return;
    setApplyingCoupon(true);
    setCouponMsg("");
    try {
      const res = await authFetch(`${API_BASE}/api/product-orders/coupon`, {
        method: "POST", body: JSON.stringify({ couponCode }),
      });
      const data = await res.json();
      if (!res.ok) {
        setAppliedCoupon(null);
        setCouponMsg(t(res.status === 400 ? "checkout.couponInvalid" : "checkout.couponCheckFailed"));
        return;
      }
      setAppliedCoupon({ couponCode: data.couponCode, shippingDiscount: data.shippingDiscount });
      setCouponCode(data.couponCode);
    } catch (err) {
      if (err instanceof SessionExpiredError) { handleSessionExpired(); return; }
      setCouponMsg(t("checkout.couponCheckFailed"));
    } finally {
      setApplyingCoupon(false);
    }
  };

  const primaryLabel = loading ? t("checkout.creatingOrder") : paying ? t("checkout.verifying")
    : step === 0 ? t("checkout.continueAction")
    : step === 1 ? t("checkout.confirmAndPay").replace("{n}", total.toLocaleString())
    : usingBeam ? t("checkout.waitingAutoConfirm")
    : t("checkout.paidConfirm");

  // ต้องแนบสลิปครบทุกร้านที่ยังไม่ยืนยันก่อนกดยืนยันได้ — ยกเว้น payment ที่จ่ายผ่าน Beam (ยืนยันอัตโนมัติ ไม่ต้องแนบสลิป)
  const allSlipsAttached = payments.filter((p) => !p.confirmed && !p.beamChargeId).every((p) => !!p.slipUrl);

  if (!hydrated || authLoading || resumingSession) {
    return (
      <Box sx={{ minHeight: "100vh", bgcolor: IVORY, display: "flex", alignItems: "center", justifyContent: "center" }}>
        <CircularProgress size={30} sx={{ color: GOLD }} />
      </Box>
    );
  }
  if (!user) return null;

  /** สรุปคำสั่งซื้อ + CTA + trust badges สำหรับ sidebar เดสก์ท็อป */
  const orderSummaryCard = (
    <Box sx={{ ...cardSx, p: { xs: 2, md: 2.5 } }}>
      <Typography sx={{ fontFamily: FONT, fontWeight: 700, fontSize: "1.05rem", color: NAVY, mb: 2 }}>
        {t("cart.orderSummary")}
      </Typography>

      <Box sx={{ display: "flex", justifyContent: "space-between", mb: 1.2 }}>
        <Typography sx={{ fontFamily: FONT, fontSize: "0.85rem", color: "#6B7280" }}>
          {t("cart.itemsSubtotal").replace("{n}", String(items.reduce((n, i) => n + i.quantity, 0)))}
        </Typography>
        <Typography sx={{ fontFamily: FONT, fontSize: "0.9rem", color: NAVY, fontWeight: 600 }}>฿{subtotal.toLocaleString()}</Typography>
      </Box>
      <Box sx={{ display: "flex", justifyContent: "space-between", mb: 1.2 }}>
        <Typography sx={{ fontFamily: FONT, fontSize: "0.85rem", color: "#6B7280" }}>{t("checkout.shippingFee")}</Typography>
        <Typography sx={{ fontFamily: FONT, fontSize: "0.9rem", color: NAVY, fontWeight: 600 }}>฿{shippingBeforeDiscount.toLocaleString()}</Typography>
      </Box>
      {shippingDiscount > 0 && (
        <Box sx={{ display: "flex", justifyContent: "space-between", mb: 1.2, gap: 1 }}>
          <Typography sx={{ fontFamily: FONT, fontSize: "0.85rem", color: "#15803D" }}>{t("checkout.shippingDiscount")} ({activeCouponCode})</Typography>
          <Typography sx={{ fontFamily: FONT, fontSize: "0.9rem", fontWeight: 600, color: "#15803D" }}>−฿{shippingDiscount.toLocaleString()}</Typography>
        </Box>
      )}

      <Divider sx={{ my: 1.5, borderColor: "#F3EDE2" }} />

      <Box sx={{ display: "flex", justifyContent: "space-between", alignItems: "flex-end", mb: 2 }}>
        <Typography sx={{ fontFamily: FONT, fontSize: "0.95rem", color: NAVY, fontWeight: 700 }}>{t("checkout.grandTotal")}</Typography>
        <Typography sx={{ fontFamily: FONT, fontSize: "1.6rem", color: GOLD, fontWeight: 700, lineHeight: 1 }}>฿{total.toLocaleString()}</Typography>
      </Box>

      <Button
        variant="contained" fullWidth
        disabled={loading || paying || applyingCoupon || (step === 2 && (usingBeam || timeLeft <= 0 || !allSlipsAttached))}
        onClick={handlePrimary}
        startIcon={loading || paying ? <CircularProgress size={18} color="inherit" /> : step === 2 ? <CheckCircleRoundedIcon /> : null}
        sx={{
          py: 1.6, bgcolor: step === 2 ? GOLD : NAVY, color: "#FFFFFF", borderRadius: "14px",
          fontWeight: 700, fontSize: "0.98rem", fontFamily: FONT, textTransform: "none",
          boxShadow: step === 2 ? "0 6px 18px rgba(197,165,90,0.35)" : "0 6px 18px rgba(27,42,74,0.22)",
          transition: "all 0.2s",
          "&:hover": { bgcolor: step === 2 ? "#B8964D" : "#0F1A30", transform: "translateY(-1px)" },
          "&.Mui-disabled": { bgcolor: "rgba(27,42,74,0.35)", color: "#FFFFFF" },
        }}
      >
        {primaryLabel}
      </Button>

      {/* Trust badges */}
      <Box sx={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 1, mt: 2.5 }}>
        {TRUST_BADGES.map(({ icon: Icon, label }) => (
          <Box key={label} sx={{ display: "flex", alignItems: "center", gap: 0.6 }}>
            <Icon sx={{ fontSize: 15, color: GOLD }} />
            <Typography sx={{ fontFamily: FONT, fontSize: "0.66rem", color: "#9CA3AF", lineHeight: 1.2 }}>{label}</Typography>
          </Box>
        ))}
      </Box>
    </Box>
  );

  return (
    <MobileLayout>
      <Box sx={{ flex: 1, display: "flex", flexDirection: "column", bgcolor: IVORY, minHeight: "100vh" }}>

        {/* ── Header ── */}
        <Box sx={{
          px: { xs: 1.5, md: 4 }, pt: { xs: 4, md: 3 }, pb: { xs: 1.5, md: 2 }, display: "flex", alignItems: "center",
          bgcolor: "#FFFFFF", position: "sticky", top: 0, zIndex: 10, borderBottom: "1px solid #EFE9DD",
        }}>
          <Box sx={{ display: "flex", alignItems: "center", maxWidth: 1280, width: "100%", mx: "auto" }}>
            <IconButton onClick={handleBack} sx={{ color: NAVY }}>
              <ArrowBackIosNewRoundedIcon sx={{ fontSize: 18 }} />
            </IconButton>
            <Typography sx={{ flex: 1, textAlign: { xs: "center", md: "left" }, ml: { md: 1 }, fontFamily: FONT, fontSize: { xs: "1.05rem", md: "1.25rem" }, fontWeight: 700, color: NAVY }}>
              {t("checkout.title")}
            </Typography>
            <Box sx={{ display: "flex", alignItems: "center", gap: 0.5, pr: 1 }}>
              <LockOutlinedIcon sx={{ fontSize: 14, color: "#9CA3AF" }} />
              <Typography sx={{ fontFamily: FONT, fontSize: "0.7rem", color: "#9CA3AF" }}>{t("checkout.securePaymentNote")}</Typography>
            </Box>
          </Box>
        </Box>

        {/* ── เนื้อหา — จำกัดความกว้างสูงสุด 1280px กึ่งกลางจอ ── */}
        <Box sx={{ maxWidth: 1280, width: "100%", mx: "auto", px: { xs: 2, md: 4 }, pt: { xs: 1, md: 4 }, pb: { xs: 13, md: 6 }, flex: 1 }}>

          {/* ── Stepper ── */}
          <Box sx={{ display: "flex", alignItems: "center", justifyContent: "center", px: { xs: 1, md: 0 }, pt: { xs: 2, md: 0 }, pb: { xs: 2, md: 4 } }}>
            {STEPS.map((label, idx) => {
              const done = step > idx;
              const active = step === idx;
              return (
                <Box key={label} sx={{ display: "flex", alignItems: "center", flex: { md: idx < STEPS.length - 1 ? 1 : "0 0 auto" } }}>
                  <Box sx={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 0.6 }}>
                    <Box sx={{
                      width: { xs: 32, md: 42 }, height: { xs: 32, md: 42 }, borderRadius: "50%", display: "flex", alignItems: "center", justifyContent: "center",
                      bgcolor: done ? GOLD : active ? NAVY : "#FFFFFF",
                      border: done || active ? "none" : "1.5px solid #E5DFD6",
                      color: done || active ? "#FFFFFF" : "#9CA3AF",
                      fontWeight: 700, fontSize: { xs: "0.8rem", md: "1rem" }, fontFamily: FONT,
                      boxShadow: active ? "0 4px 14px rgba(27,42,74,0.28)" : done ? "0 4px 14px rgba(197,165,90,0.3)" : "none",
                      transition: "all 0.3s",
                    }}>
                      {done ? <CheckRoundedIcon sx={{ fontSize: { xs: 16, md: 20 } }} /> : idx + 1}
                    </Box>
                    <Typography sx={{ fontFamily: FONT, fontSize: { xs: "0.65rem", md: "0.8rem" }, fontWeight: active ? 700 : 400, color: active ? NAVY : done ? GOLD : "#9CA3AF", whiteSpace: "nowrap" }}>
                      {label}
                    </Typography>
                  </Box>
                  {idx < STEPS.length - 1 && (
                    <Box sx={{ flex: 1, minWidth: { xs: 32, md: 60 }, height: 2, borderRadius: 1, bgcolor: step > idx ? GOLD : "#E5DFD6", mx: { xs: 1, md: 2 }, mb: { xs: 2.2, md: 2.8 }, transition: "all 0.3s" }} />
                  )}
                </Box>
              );
            })}
          </Box>

          {error && (
            <Box sx={{ mb: 2 }}>
              <Alert severity="error" sx={{ borderRadius: "12px", fontFamily: FONT }} onClose={() => setError("")}>{error}</Alert>
            </Box>
          )}

          {/* Show the coupon before checkout actions at every viewport size. */}
          <Box sx={{ ...cardSx, p: { xs: 2, md: 2.5 }, mb: 2.5 }} data-testid="checkout-coupon">
            {/* คูปอง */}
            <Box
              component="button" type="button" aria-expanded={showCoupon}
              onClick={() => setShowCoupon((v) => !v)}
              sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", cursor: "pointer", width: "100%", border: 0, bgcolor: "transparent", px: 0, py: 0.6 }}
            >
              <Box sx={{ display: "flex", alignItems: "center", gap: 0.6 }}>
                <LocalOfferOutlinedIcon sx={{ fontSize: 15, color: GOLD }} />
                <Typography sx={{ fontFamily: FONT, fontSize: "0.82rem", color: NAVY, fontWeight: 600 }}>{t("checkout.couponPrompt")}</Typography>
              </Box>
              <ExpandMoreRoundedIcon sx={{ fontSize: 18, color: "#9CA3AF", transform: showCoupon ? "rotate(180deg)" : "none", transition: "transform 0.2s" }} />
            </Box>
            <Collapse in={showCoupon}>
              <Typography sx={{ fontFamily: FONT, fontSize: "0.75rem", color: "#6B7280", mt: 1 }}>{t("checkout.couponHint")}</Typography>
              <Box sx={{ display: "flex", gap: 1, mt: 1, mb: 0.5 }}>
                <TextField
                  size="small" placeholder={t("checkout.couponPlaceholder")} value={couponCode}
                  disabled={couponLocked}
                  slotProps={{ htmlInput: { "aria-label": t("checkout.couponPlaceholder"), maxLength: 40 } }}
                  onChange={(e) => { setCouponCode(e.target.value); setAppliedCoupon(null); setCouponMsg(""); }}
                  onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void handleApplyCoupon(); } }}
                  sx={{ ...fieldSx, flex: 1 }}
                />
                <Button
                  onClick={handleApplyCoupon}
                  disabled={couponLocked || !couponCode.trim() || !items.length}
                  sx={{ px: 2, borderRadius: "10px", bgcolor: "#F0EBE3", color: NAVY, fontFamily: FONT, fontWeight: 700, textTransform: "none", "&:hover": { bgcolor: "#E5DFD1" } }}
                >
                  {applyingCoupon ? <CircularProgress size={16} /> : t("common.apply")}
                </Button>
              </Box>
              {couponMsg && <Typography role="alert" sx={{ fontFamily: FONT, fontSize: "0.75rem", color: "#B91C1C", mb: 0.5 }}>{couponMsg}</Typography>}
              {shippingDiscount > 0 && <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 1 }}>
                <Typography role="status" sx={{ fontFamily: FONT, fontSize: "0.75rem", color: "#15803D" }}>{t("checkout.couponApplied")}</Typography>
                {!orderGroupId && <Button size="small" disabled={couponLocked} onClick={() => { setAppliedCoupon(null); setCouponCode(""); setCouponMsg(""); }} sx={{ fontFamily: FONT, minWidth: 0 }}>{t("checkout.couponRemove")}</Button>}
              </Box>}
              {orderGroupId && <>
                <Typography sx={{ fontFamily: FONT, fontSize: "0.72rem", color: "#6B7280", mt: 0.5 }}>{t("checkout.couponLocked")}</Typography>
                <Button href="/orders" size="small" sx={{ fontFamily: FONT, px: 0, mt: 0.5 }}>{t("checkout.couponViewOrders")}</Button>
              </>}
            </Collapse>

          </Box>

          {/* ── 2-column layout: เนื้อหาซ้าย 66% / สรุปคำสั่งซื้อขวา sticky 34% (เดสก์ท็อป) ── */}
          <Box sx={{ display: "flex", flexDirection: { xs: "column", md: "row" }, gap: { xs: 0, md: 4 }, alignItems: "flex-start" }}>

            {/* ── LEFT: เนื้อหาตามขั้น ── */}
            <Box sx={{ flex: { md: "1 1 0" }, minWidth: 0, width: "100%" }}>
              <AnimatePresence initial={false}>

                {/* ── STEP 1: ที่อยู่ ── */}
                {step === 0 && (
                  <motion.div key="addr" initial={{ opacity: 0, x: 16 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -16 }} transition={{ duration: 0.2 }}>
                    {/* แถบสรุปตะกร้าย่อ — เฉพาะมือถือ (เดสก์ท็อปเห็นสรุปเต็มในคอลัมน์ขวาอยู่แล้ว) */}
                    <Box sx={{ display: { xs: "flex", md: "none" }, ...cardSx, p: 1.5, mb: 2, alignItems: "center", gap: 1.5 }}>
                      <Box sx={{ display: "flex" }}>
                        {items.slice(0, 3).map((line, i) => (
                          <Box key={cartLineKey(line.productId, line.variantId)} sx={{
                            width: 38, height: 38, borderRadius: "10px", overflow: "hidden", position: "relative",
                            border: "2px solid #FFFFFF", ml: i > 0 ? -1.2 : 0, boxShadow: "0 1px 4px rgba(27,42,74,0.15)",
                            bgcolor: "#F0EBE3",
                          }}>
                            {line.product.image && <Image src={line.product.image} alt="" fill style={{ objectFit: "cover" }} />}
                          </Box>
                        ))}
                      </Box>
                      <Box sx={{ flex: 1, minWidth: 0 }}>
                        <Typography sx={{ fontFamily: FONT, fontSize: "0.8rem", fontWeight: 600, color: NAVY }}>
                          {t("checkout.mobileSummary").replace("{n}", String(items.reduce((n, i) => n + i.quantity, 0))).replace("{m}", String(byShop.length))}
                        </Typography>
                        <Typography sx={{ fontFamily: FONT, fontSize: "0.72rem", color: "#9CA3AF" }}>{t("checkout.payOnceHint")}</Typography>
                      </Box>
                      <Typography sx={{ fontFamily: FONT, fontSize: "1rem", fontWeight: 700, color: GOLD }}>
                        ฿{total.toLocaleString()}
                      </Typography>
                    </Box>

                    <Typography sx={{ fontFamily: FONT, fontWeight: 700, fontSize: { xs: "1rem", md: "1.15rem" }, color: NAVY, mb: 1.8, display: "flex", alignItems: "center" }}>
                      <LocationOnOutlinedIcon sx={{ mr: 0.8, fontSize: 22, color: GOLD }} /> {t("checkout.shipToWhere")}
                    </Typography>

                    {/* ── สมุดที่อยู่ที่บันทึกไว้ ── */}
                    {!addressesLoaded ? (
                      <Box sx={{ display: "flex", justifyContent: "center", py: 3 }}>
                        <CircularProgress size={20} sx={{ color: GOLD }} />
                      </Box>
                    ) : savedAddresses.length > 0 && !showNewForm ? (
                      <Box sx={{ mb: 2, display: "flex", flexDirection: "column", gap: 1.2 }}>
                        {savedAddresses.map((a) => {
                          const active = selectedAddressId === a.id;
                          return (
                            <Box
                              key={a.id}
                              onClick={() => applyAddress(a)}
                              sx={{
                                ...cardSx, p: 2, cursor: "pointer",
                                border: active ? `1.5px solid ${GOLD}` : `1px solid ${CARD_BORDER}`,
                                boxShadow: active ? "0 4px 16px rgba(197,165,90,0.2)" : "0 2px 14px rgba(27,42,74,0.05)",
                                display: "flex", alignItems: "flex-start", gap: 1.4, transition: "all 0.2s",
                                "&:hover": { transform: "translateY(-2px)", boxShadow: "0 6px 20px rgba(27,42,74,0.1)" },
                              }}
                            >
                              <Box sx={{
                                width: 36, height: 36, borderRadius: "50%", flexShrink: 0,
                                bgcolor: active ? NAVY : "#F5F1E8", display: "flex", alignItems: "center", justifyContent: "center",
                              }}>
                                <HomeRoundedIcon sx={{ fontSize: 18, color: active ? GOLD : "#9CA3AF" }} />
                              </Box>
                              <Box sx={{ flex: 1, minWidth: 0 }}>
                                <Box sx={{ display: "flex", alignItems: "center", gap: 0.8, flexWrap: "wrap" }}>
                                  <Typography sx={{ fontFamily: FONT, fontSize: "0.9rem", fontWeight: 700, color: NAVY }}>{a.label}</Typography>
                                  {a.isDefault && (
                                    <Box sx={{ bgcolor: "#FDF8F0", color: "#8E601C", fontSize: "0.65rem", fontFamily: FONT, fontWeight: 600, px: 0.8, py: 0.15, borderRadius: "6px" }}>
                                      {t("checkout.defaultBadge")}
                                    </Box>
                                  )}
                                </Box>
                                <Typography sx={{ fontFamily: FONT, fontSize: "0.82rem", color: NAVY, mt: 0.3 }}>
                                  {a.recipientName} · {a.phone}
                                </Typography>
                                <Typography sx={{ fontFamily: FONT, fontSize: "0.78rem", color: "#9CA3AF", lineHeight: 1.6 }}>
                                  {a.addressLine1} {a.subdistrict} {a.district} {a.province} {a.postalCode}
                                </Typography>
                              </Box>
                              {active && <CheckCircleRoundedIcon sx={{ fontSize: 20, color: GOLD, flexShrink: 0 }} />}
                              <IconButton
                                size="small"
                                onClick={(e) => { e.stopPropagation(); handleDeleteAddress(a.id); }}
                                sx={{ color: "#D1D5DB", flexShrink: 0, "&:hover": { color: "#D32F2F" } }}
                              >
                                <DeleteOutlineRoundedIcon sx={{ fontSize: 17 }} />
                              </IconButton>
                            </Box>
                          );
                        })}

                        {/* Add New Address — outlined dashed card */}
                        <Box
                          onClick={startNewAddress}
                          sx={{
                            border: "1.5px dashed #C9BFA8", borderRadius: "18px", py: 1.8, textAlign: "center",
                            cursor: "pointer", color: NAVY, transition: "all 0.2s",
                            "&:hover": { bgcolor: "#FDF8F0", borderColor: GOLD },
                          }}
                        >
                          <AddRoundedIcon sx={{ fontSize: 18, verticalAlign: "middle", mr: 0.5, color: GOLD }} />
                          <Typography component="span" sx={{ fontFamily: FONT, fontSize: "0.85rem", fontWeight: 600 }}>{t("checkout.addNewAddress")}</Typography>
                        </Box>
                      </Box>
                    ) : null}

                    {/* ── ฟอร์มที่อยู่ใหม่ (แสดงตอนไม่มีที่อยู่บันทึกไว้ หรือกด "เพิ่มที่อยู่ใหม่") ── */}
                    {addressesLoaded && showNewForm && (
                      <>
                        {savedAddresses.length > 0 && (
                          <Button
                            onClick={() => { setShowNewForm(false); const def = savedAddresses.find(a => a.isDefault) ?? savedAddresses[0]; applyAddress(def); }}
                            sx={{ mb: 1.5, color: "#8E9199", fontFamily: FONT, fontSize: "0.78rem", textTransform: "none", p: 0.5 }}
                          >
                            {t("checkout.useSavedAddress")}
                          </Button>
                        )}

                        {/* แผนที่ปักหมุด — ช่วยยืนยันตำแหน่งให้ร้าน/คนส่งของแม่นขึ้น (ไม่บังคับ) */}
                        <Box sx={{ mb: 2 }}>
                          <LocationPickerMap
                            value={pin}
                            onChange={setPin}
                            onAddressGuess={setAddressGuess}
                            onGeoResolved={(addr) => setShipping((prev) => ({
                              ...prev,
                              ...(addr.province ? { province: addr.province } : {}),
                              ...(addr.district ? { district: addr.district } : {}),
                              ...(addr.subdistrict ? { subdistrict: addr.subdistrict } : {}),
                              ...(addr.postalCode ? { postalCode: addr.postalCode } : {}),
                            }))}
                          />
                          {addressGuess && (
                            <Box sx={{ display: "flex", alignItems: "flex-start", gap: 0.6, mt: 1, px: 0.5 }}>
                              <PlaceRoundedIcon sx={{ fontSize: 14, color: GOLD, mt: 0.2, flexShrink: 0 }} />
                              <Typography sx={{ fontFamily: FONT, fontSize: "0.72rem", color: "#6B7280", lineHeight: 1.5 }}>
                                {t("checkout.pinnedLocation").replace("{n}", addressGuess)}
                              </Typography>
                            </Box>
                          )}
                        </Box>

                        <Box sx={{ ...cardSx, p: { xs: 2, md: 2.8 }, display: "flex", flexDirection: "column", gap: 1.8 }}>
                          <Box sx={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 1.8 }}>
                            <TextField size="small" label={t("checkout.recipientName")} sx={fieldSx} required
                              value={shipping.recipientName} onChange={(e) => setShipping({ ...shipping, recipientName: e.target.value })} />
                            <TextField size="small" label={t("checkout.phone")} inputProps={{ maxLength: 10, inputMode: "numeric" }} sx={fieldSx} required
                              value={shipping.phone} onChange={(e) => setShipping({ ...shipping, phone: e.target.value.replace(/\D/g, "") })} />
                          </Box>
                          <TextField size="small" label={t("checkout.addressLine1")} sx={fieldSx} required
                            value={shipping.addressLine1} onChange={(e) => setShipping({ ...shipping, addressLine1: e.target.value })} />

                          <Divider sx={{ borderColor: "#F3EDE2" }} />

                          <AddressGeoFields
                            fieldSx={fieldSx}
                            value={{
                              province: shipping.province, district: shipping.district,
                              subdistrict: shipping.subdistrict, postalCode: shipping.postalCode,
                            }}
                            onChange={(next) => setShipping({ ...shipping, ...next })}
                          />

                          {fieldError && <Alert severity="warning" sx={{ borderRadius: "10px", fontFamily: FONT }}>{fieldError}</Alert>}

                          {!showNote ? (
                            <Button
                              onClick={() => setShowNote(true)} startIcon={<AddCommentOutlinedIcon sx={{ fontSize: 16 }} />}
                              sx={{ alignSelf: "flex-start", color: "#8E9199", fontFamily: FONT, fontSize: "0.78rem", textTransform: "none", p: 0.5 }}
                            >
                              {t("checkout.addNote")}
                            </Button>
                          ) : (
                            <TextField fullWidth multiline rows={2} label={t("checkout.noteLabel")} autoFocus
                              value={shipping.note} onChange={(e) => setShipping({ ...shipping, note: e.target.value })} sx={fieldSx} />
                          )}

                          <Divider sx={{ borderColor: "#F3EDE2" }} />

                          <FormControlLabel
                            control={
                              <Checkbox
                                checked={saveNewAddress}
                                onChange={(e) => setSaveNewAddress(e.target.checked)}
                                sx={{ color: "#D1D5DB", "&.Mui-checked": { color: GOLD }, p: 0.6 }}
                              />
                            }
                            label={<Typography sx={{ fontFamily: FONT, fontSize: "0.8rem", color: "#4A5468" }}>{t("checkout.saveAddressCheckbox")}</Typography>}
                            sx={{ m: 0 }}
                          />
                        </Box>
                      </>
                    )}
                  </motion.div>
                )}

                {/* ── STEP 2: ตรวจสอบ ── */}
                {step === 1 && (
                  <motion.div key="review" initial={{ opacity: 0, x: 16 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -16 }} transition={{ duration: 0.2 }}>

                    <Typography sx={{ fontFamily: FONT, fontWeight: 700, fontSize: { xs: "1rem", md: "1.15rem" }, color: NAVY, mb: 1.8 }}>
                      {t("checkout.orderItems")}
                    </Typography>

                    {/* สินค้าจัดกลุ่มตามร้าน */}
                    {byShop.map(([shopName, lines]) => (
                      <Box key={shopName} sx={{ ...cardSx, p: { xs: 2, md: 2.4 }, mb: 1.5 }}>
                        <Box sx={{ display: "flex", alignItems: "center", gap: 0.8, mb: 1.5 }}>
                          <StorefrontOutlinedIcon sx={{ fontSize: 17, color: GOLD }} />
                          <Typography sx={{ fontFamily: FONT, fontWeight: 600, fontSize: "0.9rem", color: NAVY }}>{shopName}</Typography>
                        </Box>
                        {lines.map((line) => {
                          const lineKey = cartLineKey(line.productId, line.variantId);
                          return (
                          <Box key={lineKey} sx={{
                            display: "flex", gap: 1.6, mb: 1.4, pb: 1.4,
                            borderBottom: "1px solid #F5F1E8", "&:last-child": { borderBottom: "none", mb: 0, pb: 0 },
                          }}>
                            <Box sx={{ width: { xs: 64, md: 76 }, height: { xs: 64, md: 76 }, borderRadius: "14px", overflow: "hidden", position: "relative", flexShrink: 0, bgcolor: "#F0EBE3" }}>
                              {line.product.image && <Image src={line.product.image} alt="" fill style={{ objectFit: "cover" }} />}
                            </Box>
                            <Box sx={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", justifyContent: "center" }}>
                              <Typography noWrap sx={{ fontFamily: FONT, fontSize: "0.9rem", fontWeight: 600, color: NAVY }}>{productDisplayName(line.product, locale)}</Typography>
                              {line.variantLabel && (
                                <Typography sx={{ fontFamily: FONT, fontSize: "0.74rem", color: "#8E601C", mt: 0.2 }}>
                                  {t("cart.optionLabel")}: {line.variantLabel}
                                </Typography>
                              )}
                              <Typography sx={{ fontFamily: FONT, fontSize: "0.78rem", color: "#9CA3AF", mt: 0.2 }}>
                                ฿{line.product.price.toLocaleString()} / {line.product.priceUnit}
                              </Typography>
                              <Box sx={{ display: "flex", alignItems: "center", gap: 1, mt: 0.8 }}>
                                <Box sx={{ display: "flex", alignItems: "center", border: "1px solid #E5DFD6", borderRadius: "8px", bgcolor: "#FFFFFF" }}>
                                  <IconButton
                                    size="small" sx={{ p: 0.4 }}
                                    disabled={loading || !!orderGroupId}
                                    onClick={() => updateQuantity(lineKey, line.quantity - 1)}
                                  >
                                    <RemoveRoundedIcon sx={{ fontSize: 15 }} />
                                  </IconButton>
                                  <Typography sx={{ px: 1.2, fontWeight: 600, fontSize: "0.82rem", color: NAVY, minWidth: 22, textAlign: "center" }}>
                                    {line.quantity}
                                  </Typography>
                                  <IconButton
                                    size="small" sx={{ p: 0.4 }}
                                    disabled={loading || !!orderGroupId}
                                    onClick={() => updateQuantity(lineKey, Math.min(line.quantity + 1, line.product.stock || 99))}
                                  >
                                    <AddRoundedIcon sx={{ fontSize: 15 }} />
                                  </IconButton>
                                </Box>
                                <IconButton size="small" disabled={loading || !!orderGroupId} onClick={() => removeItem(lineKey)} sx={{ color: "#D1D5DB", "&:hover": { color: "#D32F2F" } }}>
                                  <DeleteOutlineRoundedIcon sx={{ fontSize: 16 }} />
                                </IconButton>
                              </Box>
                            </Box>
                            <Typography sx={{ fontFamily: FONT, fontSize: "0.95rem", fontWeight: 700, color: NAVY, alignSelf: "center", flexShrink: 0 }}>
                              ฿{(line.product.price * line.quantity).toLocaleString()}
                            </Typography>
                          </Box>
                          );
                        })}
                      </Box>
                    ))}

                    {/* ที่อยู่ */}
                    <Box sx={{ ...cardSx, p: { xs: 2, md: 2.4 }, mb: 1.5, display: "flex", gap: 1.2 }}>
                      <LocationOnOutlinedIcon sx={{ fontSize: 19, color: GOLD, mt: 0.3 }} />
                      <Box sx={{ flex: 1, minWidth: 0 }}>
                        <Typography sx={{ fontFamily: FONT, fontSize: "0.88rem", fontWeight: 600, color: NAVY }}>
                          {shipping.recipientName} · {shipping.phone}
                        </Typography>
                        <Typography sx={{ fontFamily: FONT, fontSize: "0.8rem", color: "#6B7280", lineHeight: 1.6 }}>
                          {shipping.addressLine1} {shipping.subdistrict} {shipping.district} {shipping.province} {shipping.postalCode}
                        </Typography>
                        {shipping.note && (
                          <Typography sx={{ fontFamily: FONT, fontSize: "0.74rem", color: "#9CA3AF", mt: 0.3 }}>{t("checkout.noteInline").replace("{n}", shipping.note)}</Typography>
                        )}
                      </Box>
                      <Button
                        size="small" onClick={() => setStep(0)} startIcon={<EditOutlinedIcon sx={{ fontSize: 15 }} />}
                        sx={{ color: NAVY, border: `1px solid ${CARD_BORDER}`, borderRadius: "10px", fontFamily: FONT, fontSize: "0.75rem", textTransform: "none", flexShrink: 0, alignSelf: "flex-start", "&:hover": { bgcolor: "#FDF8F0", borderColor: GOLD } }}
                      >
                        {t("checkout.edit")}
                      </Button>
                    </Box>

                    {/* hint บนมือถือ (เดสก์ท็อปมี order summary column ขวาอยู่แล้ว) */}
                    <Box sx={{ display: { xs: "flex", md: "none" }, alignItems: "center", gap: 0.6, bgcolor: "#FDF8F0", borderRadius: "10px", px: 1.2, py: 0.8 }}>
                      <QrCode2RoundedIcon sx={{ fontSize: 15, color: "#8E601C" }} />
                      <Typography sx={{ fontFamily: FONT, fontSize: "0.72rem", color: "#8E601C" }}>
                        {t("checkout.mobileHint")}
                      </Typography>
                    </Box>
                  </motion.div>
                )}

                {/* ── STEP 3: สแกนจ่าย (คนละ QR ต่อร้าน จ่ายตรงเข้าบัญชีร้านนั้นๆ) ── */}
                {step === 2 && payments.length > 0 && (
                  <motion.div key="pay" initial={{ opacity: 0, scale: 0.97 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.25 }}>

                    <Typography sx={{ fontFamily: FONT, fontWeight: 700, fontSize: { xs: "1rem", md: "1.15rem" }, color: NAVY, mb: 1.8 }}>
                      {payments.length > 1 ? t("checkout.selectPaymentMethodMulti").replace("{n}", String(payments.length)) : t("checkout.selectPaymentMethod")}
                    </Typography>

                    {/* Payment method tabs — ตอนนี้เปิดใช้เฉพาะ PromptPay */}
                    <Box sx={{ display: "flex", gap: 1, mb: 2.5, overflowX: "auto", pb: 0.5 }}>
                      {PAYMENT_METHODS.map((m) => (
                        <Box
                          key={m.id}
                          sx={{
                            display: "flex", alignItems: "center", gap: 0.7, flexShrink: 0,
                            px: 1.8, py: 1, borderRadius: "12px",
                            bgcolor: m.active ? NAVY : "#F5F1E8",
                            color: m.active ? "#FFFFFF" : "#B0AA9C",
                            border: m.active ? "none" : "1px solid #EFE9DD",
                            cursor: m.active ? "default" : "not-allowed",
                            opacity: m.active ? 1 : 0.75,
                          }}
                        >
                          <m.icon sx={{ fontSize: 17 }} />
                          <Typography sx={{ fontFamily: FONT, fontSize: "0.8rem", fontWeight: 600, whiteSpace: "nowrap" }}>{m.label}</Typography>
                          {!m.active && (
                            <Typography sx={{ fontFamily: FONT, fontSize: "0.62rem", color: "#B0AA9C", ml: 0.3 }}>{t("checkout.comingSoon")}</Typography>
                          )}
                        </Box>
                      ))}
                    </Box>

                    <Box sx={{ display: "flex", flexDirection: "column", alignItems: "center" }}>
                      {/* การ์ด QR — คนละใบต่อร้าน จ่ายตรงเข้าบัญชีร้านนั้นๆ */}
                      {payments.map((p) => (
                        <Box key={p.id} sx={{
                          width: "100%", maxWidth: 380, bgcolor: "#FFFFFF", borderRadius: "20px", overflow: "hidden",
                          border: `1px solid ${CARD_BORDER}`, boxShadow: "0 10px 34px rgba(27,42,74,0.12)", mb: 2.5,
                        }}>
                          <Box sx={{ bgcolor: NAVY, py: 1.3, textAlign: "center", display: "flex", alignItems: "center", justifyContent: "center", gap: 0.8 }}>
                            <StorefrontOutlinedIcon sx={{ fontSize: 16, color: GOLD }} />
                            <Typography sx={{ fontFamily: FONT, fontSize: "0.8rem", fontWeight: 600, color: "#FFFFFF", letterSpacing: "0.06em" }}>
                              {p.shopName}
                            </Typography>
                          </Box>
                          <Box sx={{ p: 3, display: "flex", flexDirection: "column", alignItems: "center" }}>
                            <Box sx={{ display: "flex", alignItems: "center", gap: 0.6, mb: 1.4 }}>
                              <QrCode2RoundedIcon sx={{ fontSize: 15, color: GOLD }} />
                              <Typography sx={{ fontFamily: FONT, fontSize: "0.72rem", color: "#9CA3AF", letterSpacing: "0.04em" }}>
                                {t("checkout.thaiQrLabel")}
                              </Typography>
                            </Box>
                            <Box sx={{ position: "relative", p: 1.8, borderRadius: "16px", border: `1.5px dashed ${GOLD}` }}>
                              <QRCodeSVG value={p.qrPayload} size={200} level="M" style={{ opacity: timeLeft <= 0 ? 0.12 : 1, transition: "opacity .3s" }} />
                              {timeLeft <= 0 && (
                                <Button onClick={handleShowQrAgain} startIcon={<ReplayRoundedIcon />}
                                  sx={{ position: "absolute", inset: 0, m: "auto", width: "fit-content", height: "fit-content", bgcolor: NAVY, color: "#FFF", borderRadius: "10px", px: 2, fontFamily: FONT, "&:hover": { bgcolor: "#0F1A30" } }}>
                                  {t("checkout.showQrAgain")}
                                </Button>
                              )}
                            </Box>
                            <Typography sx={{ fontFamily: FONT, fontSize: "0.8rem", color: "#6B7280", mt: 1.8 }}>
                              {p.beamChargeId
                                ? t("checkout.beamPromptpayLine").replace("{shop}", p.shopName)
                                : t("checkout.promptpayLine").replace("{id}", formatPromptPayIdDisplay(p.promptpayId)).replace("{shop}", p.shopName)}
                            </Typography>
                            <Typography sx={{ fontFamily: FONT, fontSize: "1.75rem", color: NAVY, fontWeight: 700, mt: 0.4 }}>
                              ฿{p.amount.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                            </Typography>

                            {p.beamChargeId ? (
                              <>
                                <Box sx={{ display: "flex", alignItems: "center", gap: 0.8, mt: 1.8, px: 1.4, py: 0.8, borderRadius: "10px", bgcolor: p.confirmed ? "#F1F8F2" : "#FDF8F0" }}>
                                  {p.confirmed
                                    ? <CheckCircleRoundedIcon sx={{ fontSize: 18, color: "#2E7D32" }} />
                                    : <CircularProgress size={14} sx={{ color: "#C5A55A" }} />}
                                  <Typography sx={{ fontFamily: FONT, fontSize: "0.78rem", color: p.confirmed ? "#2E7D32" : "#8E601C" }}>
                                    {p.confirmed ? t("checkout.beamPaidConfirmed") : t("checkout.waitingAutoConfirm")}
                                  </Typography>
                                </Box>
                                {!p.confirmed && (
                                  <Box sx={{ width: "100%", mt: 1.6 }}>
                                    <Typography sx={{ fontFamily: FONT, fontSize: "0.72rem", color: "#9CA3AF", textAlign: "center", mb: 0.8 }}>
                                      {t("checkout.orPayWithBankApp")}
                                    </Typography>
                                    <Box sx={{ display: "flex", flexWrap: "wrap", gap: 0.7, justifyContent: "center" }}>
                                      {BEAM_BANK_APPS.map((app) => (
                                        <Button
                                          key={app.id}
                                          size="small"
                                          onClick={() => handlePayWithBankApp(p.id, app.id)}
                                          sx={{
                                            px: 1.4, py: 0.5, borderRadius: "999px", border: `1px solid ${CARD_BORDER}`,
                                            color: NAVY, fontFamily: FONT, fontSize: "0.72rem", fontWeight: 600, textTransform: "none",
                                            "&:hover": { bgcolor: "#FDF8F0", borderColor: GOLD },
                                          }}
                                        >
                                          {app.label}
                                        </Button>
                                      ))}
                                    </Box>
                                  </Box>
                                )}
                              </>
                            ) : (
                              <SlipUploadBox
                                paymentId={p.id}
                                slipUrl={p.slipUrl}
                                onUploaded={(url) => setPaymentSlip(p.id, url)}
                                onError={(msg) => setError(msg)}
                              />
                            )}
                          </Box>
                        </Box>
                      ))}

                      <Box sx={{ display: "flex", alignItems: "center", gap: 0.6, bgcolor: timeLeft <= 60 ? "#FDF0F0" : "#FDF8F0", px: 1.6, py: 0.5, borderRadius: "999px" }}>
                        <Typography sx={{ fontFamily: FONT, fontSize: "0.78rem", color: timeLeft <= 60 ? "#D32F2F" : "#8E601C", fontWeight: 600 }}>
                          {t("checkout.payWithin").replace("{mm}", String(Math.floor(timeLeft / 60))).replace("{ss}", String(timeLeft % 60).padStart(2, "0"))}
                        </Typography>
                      </Box>
                      <Box sx={{ display: "flex", alignItems: "center", gap: 0.5, mt: 1.2 }}>
                        <GppGoodRoundedIcon sx={{ fontSize: 15, color: GOLD }} />
                        <Typography sx={{ fontFamily: FONT, fontSize: "0.72rem", color: "#9CA3AF" }}>{t("checkout.secureEmvco")}</Typography>
                      </Box>

                      {/* วิธีจ่าย */}
                      <Box sx={{ width: "100%", maxWidth: 380, mt: 2, ...cardSx, p: 2.2 }}>
                        <Typography sx={{ fontFamily: FONT, fontWeight: 700, fontSize: "0.85rem", color: NAVY, mb: 1.4 }}>{t("checkout.howToPayTitle")}</Typography>
                        {t<string[]>("checkout.howToPaySteps").map((step, i, arr) => (
                          <Box key={step} sx={{ display: "flex", gap: 1.2, mb: i < arr.length - 1 ? 1.1 : 0 }}>
                            <Box sx={{ width: 20, height: 20, borderRadius: "50%", bgcolor: "#FDF8F0", color: "#8E601C", fontSize: "0.68rem", fontWeight: 700, display: "flex", alignItems: "center", justifyContent: "center", fontFamily: FONT, flexShrink: 0, mt: 0.1 }}>
                              {i + 1}
                            </Box>
                            <Typography sx={{ fontFamily: FONT, fontSize: "0.8rem", color: "#4A5468" }}>{step}</Typography>
                          </Box>
                        ))}
                      </Box>

                      <Typography sx={{ fontFamily: FONT, fontSize: "0.72rem", color: "#9CA3AF", textAlign: "center", mt: 1.5, maxWidth: 340 }}>
                        {t("checkout.afterConfirmNote")}
                      </Typography>
                    </Box>
                  </motion.div>
                )}
              </AnimatePresence>
            </Box>

            {/* ── RIGHT: สรุปคำสั่งซื้อ sticky (เดสก์ท็อปเท่านั้น) ── */}
            <Box sx={{ display: { xs: "none", md: "block" }, flex: "0 0 360px", width: 360, position: "sticky", top: 100 }}>
              {orderSummaryCard}
            </Box>
          </Box>
        </Box>

        {/* ── Sticky CTA (มือถือเท่านั้น — เดสก์ท็อปมีปุ่มอยู่ใน order summary column ขวาแล้ว) ── */}
        <Box sx={{
          display: { xs: "block", md: "none" },
          position: "fixed", bottom: 0, left: "50%", transform: "translateX(-50%)",
          width: "100%", maxWidth: 430, zIndex: 1300, bgcolor: "#FFFFFF",
          px: 2, pt: 1.5, pb: "calc(env(safe-area-inset-bottom, 0px) + 16px)",
          borderTop: "1px solid #EFE9DD", boxShadow: "0 -4px 16px rgba(27,42,74,0.06)",
        }}>
          {step < 2 && (
            <Box sx={{ display: "flex", justifyContent: "space-between", alignItems: "center", mb: 1 }}>
              <Typography sx={{ fontFamily: FONT, fontSize: "0.75rem", color: "#9CA3AF" }}>{t("checkout.grandTotal")}</Typography>
              <Typography sx={{ fontFamily: FONT, fontSize: "1.1rem", fontWeight: 700, color: NAVY }}>฿{total.toLocaleString()}</Typography>
            </Box>
          )}
          <Button
            variant="contained" fullWidth
            disabled={loading || paying || applyingCoupon || (step === 2 && (usingBeam || timeLeft <= 0 || !allSlipsAttached))}
            onClick={handlePrimary}
            startIcon={loading || paying ? <CircularProgress size={18} color="inherit" /> : step === 2 ? <CheckCircleRoundedIcon /> : null}
            sx={{
              py: 1.5, bgcolor: step === 2 ? GOLD : NAVY, color: "#FFFFFF", borderRadius: "14px",
              fontWeight: 700, fontSize: "0.95rem", fontFamily: FONT, textTransform: "none",
              "&:hover": { bgcolor: step === 2 ? "#B8964D" : "#0F1A30" },
              "&.Mui-disabled": { bgcolor: "rgba(27,42,74,0.4)", color: "#FFFFFF" },
            }}
          >
            {primaryLabel}
          </Button>
          <Box sx={{ display: "flex", justifyContent: "center", gap: 1.5, mt: 1.2 }}>
            {TRUST_BADGES.slice(0, 2).map(({ icon: Icon, label }) => (
              <Box key={label} sx={{ display: "flex", alignItems: "center", gap: 0.4 }}>
                <Icon sx={{ fontSize: 12, color: GOLD }} />
                <Typography sx={{ fontFamily: FONT, fontSize: "0.62rem", color: "#9CA3AF" }}>{label}</Typography>
              </Box>
            ))}
          </Box>
        </Box>
      </Box>
    </MobileLayout>
  );
}
