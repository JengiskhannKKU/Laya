"use client";

import { useEffect, useMemo, useState, Suspense } from "react";
import Box from "@mui/material/Box";
import Typography from "@mui/material/Typography";
import IconButton from "@mui/material/IconButton";
import CircularProgress from "@mui/material/CircularProgress";
import Select, { type SelectChangeEvent } from "@mui/material/Select";
import MenuItem from "@mui/material/MenuItem";
import { useRouter, useSearchParams } from "next/navigation";
import { motion, AnimatePresence } from "framer-motion";

import ArrowBackIosNewRoundedIcon from "@mui/icons-material/ArrowBackIosNewRounded";
import ChevronRightRoundedIcon from "@mui/icons-material/ChevronRightRounded";
import SwapVertRoundedIcon from "@mui/icons-material/SwapVertRounded";

import MobileLayout from "@/components/layout/MobileLayout";
import ProductCard from "@/components/home/ProductCard";
import { fetchCategories, type Category } from "@/lib/categories";
import { fetchLiveProducts, type Product } from "@/lib/live-products";
import { useLanguage } from "@/lib/i18n/LanguageContext";

const FONT = '"Kanit", sans-serif';
const SERIF = 'var(--font-cormorant), "Cormorant Garamond", "Kanit", serif';
const NAVY = "#1B2A4A";
const GOLD = "#C5A55A";

type SortKey = "relevance" | "priceAsc" | "priceDesc" | "rating";

function CategoryContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { t } = useLanguage();
  const initialCategory = searchParams.get("c") || "";

  const [selected, setSelected] = useState(initialCategory);
  const [sortBy, setSortBy] = useState<SortKey>("relevance");
  const [categories, setCategories] = useState<Category[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    fetchCategories().then(setCategories).catch(() => setCategories([]));
  }, []);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    fetchLiveProducts(selected ? { category: selected } : undefined)
      .then((list) => { if (!cancelled) setProducts(list); })
      .catch(() => { if (!cancelled) setProducts([]); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [selected]);

  const activeLabel = useMemo(
    () => categories.find((c) => c.id === selected)?.name ?? t("common.all"),
    [selected, categories, t]
  );

  const sortedProducts = useMemo(() => {
    const list = [...products];
    switch (sortBy) {
      case "priceAsc": return list.sort((a, b) => a.price - b.price);
      case "priceDesc": return list.sort((a, b) => b.price - a.price);
      case "rating": return list.sort((a, b) => b.rating - a.rating);
      default: return list;
    }
  }, [products, sortBy]);

  // padding มาตรฐานให้เนื้อหาตรงแนวเดียวกับ TopNav — bar เต็มขอบ แต่คอนเทนต์ยังมีระยะขอบ
  const CONTENT_PX = { xs: 2.5, sm: 3, md: 5 };

  return (
    <MobileLayout>
      {/* mx: calc(50% - 50vw) ดึงทั้งหน้าออกจาก padding ของ MobileLayout ให้เต็มความกว้าง viewport —
          bar (header + filter bar) จึงชนขอบเหมือน top bar ส่วนคอนเทนต์ด้านล่างจัดระยะขอบเองผ่าน CONTENT_PX */}
      <Box sx={{ mx: "calc(50% - 50vw)", bgcolor: "#FAF6F0", minHeight: "100vh" }}>

        {/* ── Editorial header — breadcrumb + eyebrow + serif title + subtitle (แนวเดียวกับ home hero) ── */}
        <Box sx={{ bgcolor: "#FFFFFF" }}>
          <Box sx={{ maxWidth: 1440, mx: "auto", px: CONTENT_PX, pt: { xs: 3, md: 5 }, pb: { xs: 2.5, md: 3.5 } }}>
            <Box sx={{ display: "flex", alignItems: "center", gap: 0.6, mb: { xs: 2, md: 3 } }}>
              <IconButton onClick={() => router.back()} size="small" sx={{ color: NAVY, mr: 0.4, display: { md: "none" } }}>
                <ArrowBackIosNewRoundedIcon sx={{ fontSize: 16 }} />
              </IconButton>
              <Typography
                onClick={() => router.push("/")}
                sx={{ fontFamily: FONT, fontSize: "0.78rem", color: "#9CA3AF", cursor: "pointer", "&:hover": { color: NAVY } }}
              >
                {t("category.breadcrumbHome")}
              </Typography>
              <ChevronRightRoundedIcon sx={{ fontSize: 15, color: "#D1D5DB" }} />
              <Typography sx={{ fontFamily: FONT, fontSize: "0.78rem", color: selected ? "#9CA3AF" : NAVY, fontWeight: selected ? 400 : 600 }}>
                {t("category.title")}
              </Typography>
              {selected && (
                <>
                  <ChevronRightRoundedIcon sx={{ fontSize: 15, color: "#D1D5DB" }} />
                  <Typography sx={{ fontFamily: FONT, fontSize: "0.78rem", color: NAVY, fontWeight: 600 }}>
                    {activeLabel}
                  </Typography>
                </>
              )}
            </Box>

            <Typography sx={{ fontFamily: FONT, fontSize: "0.72rem", fontWeight: 600, letterSpacing: "0.14em", color: GOLD, textTransform: "uppercase", mb: 1 }}>
              {t("category.title")}
            </Typography>
            <Typography sx={{ fontFamily: SERIF, fontStyle: "italic", fontWeight: 600, fontSize: { xs: "1.9rem", md: "2.6rem" }, color: NAVY, lineHeight: 1.15 }}>
              {selected ? activeLabel : t("category.title")}
            </Typography>
            <Typography sx={{ fontFamily: FONT, fontSize: { xs: "0.85rem", md: "0.95rem" }, color: "#6B7280", mt: 1.2, maxWidth: 560 }}>
              {t("category.subtitle")}
            </Typography>
          </Box>
        </Box>

        {/* ── Filter bar — pill rail (หมวดหมู่) ซ้าย + เรียงตาม ขวา, sticky ใต้ TopNav ── */}
        <Box sx={{ bgcolor: "#FFFFFF", position: "sticky", top: 0, zIndex: 10, borderTop: "1px solid #EFE9DD", borderBottom: "1px solid #E5DFD6" }}>
          <Box sx={{ maxWidth: 1440, mx: "auto", px: CONTENT_PX, py: 1.6, display: "flex", alignItems: "center", gap: 1.5 }}>
            <Box
              sx={{
                display: "flex", gap: 0.8, overflowX: "auto", flex: 1, minWidth: 0,
                "&::-webkit-scrollbar": { display: "none" }, msOverflowStyle: "none", scrollbarWidth: "none",
              }}
            >
              <Box
                onClick={() => setSelected("")}
                sx={{
                  flexShrink: 0, px: 1.8, py: 0.7, borderRadius: "999px", cursor: "pointer",
                  border: `1px solid ${selected === "" ? NAVY : "#E5DFD6"}`,
                  bgcolor: selected === "" ? NAVY : "transparent",
                  transition: "all 0.2s",
                  "&:hover": { borderColor: NAVY },
                }}
              >
                <Typography sx={{ fontFamily: FONT, fontSize: "0.8rem", fontWeight: 500, color: selected === "" ? "#FFFFFF" : NAVY, whiteSpace: "nowrap" }}>
                  {t("common.all")}
                </Typography>
              </Box>
              {categories.map((cat) => {
                const active = selected === cat.id;
                return (
                  <Box
                    key={cat.id}
                    onClick={() => setSelected(cat.id)}
                    sx={{
                      flexShrink: 0, px: 1.8, py: 0.7, borderRadius: "999px", cursor: "pointer",
                      border: `1px solid ${active ? NAVY : "#E5DFD6"}`,
                      bgcolor: active ? NAVY : "transparent",
                      transition: "all 0.2s",
                      "&:hover": { borderColor: NAVY },
                    }}
                  >
                    <Typography sx={{ fontFamily: FONT, fontSize: "0.8rem", fontWeight: 500, color: active ? "#FFFFFF" : NAVY, whiteSpace: "nowrap" }}>
                      {cat.name}
                    </Typography>
                  </Box>
                );
              })}
            </Box>

            <Box sx={{ display: "flex", alignItems: "center", gap: 0.6, flexShrink: 0, pl: 1, borderLeft: "1px solid #E5DFD6" }}>
              <SwapVertRoundedIcon sx={{ fontSize: 17, color: "#9CA3AF", display: { xs: "none", sm: "block" } }} />
              <Select
                value={sortBy}
                onChange={(e: SelectChangeEvent) => setSortBy(e.target.value as SortKey)}
                variant="standard"
                disableUnderline
                sx={{
                  fontFamily: FONT, fontSize: "0.8rem", fontWeight: 500, color: NAVY,
                  "& .MuiSelect-select": { py: 0.4, pr: "24px !important" },
                }}
              >
                <MenuItem value="relevance" sx={{ fontFamily: FONT, fontSize: "0.85rem" }}>{t("category.sort.relevance")}</MenuItem>
                <MenuItem value="priceAsc" sx={{ fontFamily: FONT, fontSize: "0.85rem" }}>{t("category.sort.priceAsc")}</MenuItem>
                <MenuItem value="priceDesc" sx={{ fontFamily: FONT, fontSize: "0.85rem" }}>{t("category.sort.priceDesc")}</MenuItem>
                <MenuItem value="rating" sx={{ fontFamily: FONT, fontSize: "0.85rem" }}>{t("category.sort.rating")}</MenuItem>
              </Select>
            </Box>
          </Box>
        </Box>

        {/* ── Results — จัดกึ่งกลาง maxWidth 1440 มีระยะขอบ ── */}
        <Box sx={{ maxWidth: 1440, mx: "auto", px: CONTENT_PX, pt: 2.5, pb: 10 }}>
          <Typography sx={{ fontFamily: FONT, fontSize: "0.8rem", color: "#9CA3AF", mb: 2.5 }}>
            {loading ? t("common.loading") : t("category.resultsCount").replace("{n}", String(sortedProducts.length))}
          </Typography>

          {loading ? (
            <Box sx={{ display: "flex", justifyContent: "center", py: 10 }}>
              <CircularProgress size={28} sx={{ color: GOLD }} />
            </Box>
          ) : sortedProducts.length === 0 ? (
            <Box sx={{ textAlign: "center", py: 10 }}>
              <Typography sx={{ fontFamily: FONT, fontSize: "1rem", fontWeight: 700, color: NAVY, mb: 1 }}>
                {t("category.emptyTitle")}
              </Typography>
              <Typography sx={{ fontFamily: FONT, fontSize: "0.85rem", color: "#6B7280" }}>
                {t("category.emptySubtitle")}
              </Typography>
            </Box>
          ) : (
            <Box sx={{
              display: "grid",
              gridTemplateColumns: { xs: "repeat(2, minmax(0, 1fr))", sm: "repeat(3, minmax(0, 1fr))", md: "repeat(4, minmax(0, 1fr))" },
              gap: { xs: 2, md: 3 },
            }}>
              <AnimatePresence>
                {sortedProducts.map((product, idx) => (
                  <Box key={product.id} component={motion.div} initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: idx * 0.03 }}>
                    <ProductCard product={product} />
                  </Box>
                ))}
              </AnimatePresence>
            </Box>
          )}
        </Box>
      </Box>
    </MobileLayout>
  );
}

function CategoryFallback() {
  const { t } = useLanguage();
  return (
    <MobileLayout>
      <Box sx={{ p: 4, textAlign: "center" }}>
        <Typography sx={{ color: "#6B7280" }}>{t("common.loading")}</Typography>
      </Box>
    </MobileLayout>
  );
}

export default function CategoryPage() {
  return (
    <Suspense fallback={<CategoryFallback />}>
      <CategoryContent />
    </Suspense>
  );
}
