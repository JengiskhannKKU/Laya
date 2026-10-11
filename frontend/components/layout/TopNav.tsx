"use client";

import { useState, useEffect } from "react";
import { usePathname, useRouter } from "next/navigation";
import LayaLogo from "@/components/common/LayaLogo";
import Box from "@mui/material/Box";
import Typography from "@mui/material/Typography";
import IconButton from "@mui/material/IconButton";
import Button from "@mui/material/Button";
import Avatar from "@mui/material/Avatar";
import Badge from "@mui/material/Badge";
import Drawer from "@mui/material/Drawer";
import { useTheme, useMediaQuery } from "@mui/material";
import MenuRoundedIcon from "@mui/icons-material/MenuRounded";
import CloseRoundedIcon from "@mui/icons-material/CloseRounded";
import ChevronRightRoundedIcon from "@mui/icons-material/ChevronRightRounded";
import SearchRoundedIcon from "@mui/icons-material/SearchRounded";
import FavoriteBorderRoundedIcon from "@mui/icons-material/FavoriteBorderRounded";
import ShoppingCartRoundedIcon from "@mui/icons-material/ShoppingCartRounded";
import NotificationsNoneRoundedIcon from "@mui/icons-material/NotificationsNoneRounded";
import ChatBubbleOutlineRoundedIcon from "@mui/icons-material/ChatBubbleOutlineRounded";
import { useAuth } from "@/lib/auth-context";
import { useCartStore } from "@/lib/cart-store";
import { useNotifications } from "@/lib/notification-context";
import { useChat } from "@/lib/chat-context";
import { useLanguage } from "@/lib/i18n/LanguageContext";

const NAV_BG = "#1B2A4A";

export default function AppTopNav() {
  const pathname = usePathname();
  const router = useRouter();
  const { user, openAuthModal } = useAuth();
  const theme = useTheme();
  const isMobileMQ = useMediaQuery(theme.breakpoints.down("md"));
  const [mounted, setMounted] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const cartItems = useCartStore((s) => s.items);
  const { unreadCount } = useNotifications();
  const { unreadCount: unreadChatCount } = useChat();
  const { locale, toggleLocale, t } = useLanguage();

  // หน้าแรกใช้ nav แบบ light editorial: โปร่งใสตอนอยู่บนสุด → glass ขาวเมื่อ scroll
  // หน้าอื่นใช้ navy: ทึบตอนอยู่บนสุด → glass navy เมื่อ scroll (glassmorphism ทุกหน้า)
  const light = pathname === "/";

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 12);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  // ชุดสีตาม variant — light (หน้าแรก) ตัวอักษร navy บนพื้นครีม/ขาว, navy (หน้าอื่น) ตามเดิม
  const NAV_ICON = light ? "#13284B" : "rgba(255,255,255,0.85)";

  const navLinks = [
    { label: t("nav.home"), path: "/" },
    { label: t("nav.explore"), path: "/search" },
    { label: t("nav.categories"), path: "/category" },
    { label: t("nav.community"), path: "/community" },
    { label: t("nav.stories"), path: "/community/heritage" },
    { label: t("nav.services"), path: "/services" },
  ];

  useEffect(() => { setMounted(true); }, []);
  const isMobile = !mounted || isMobileMQ;
  // อ่านหลัง mount เท่านั้น — กัน hydration mismatch (ตะกร้าอยู่ใน localStorage)
  const cartCount = mounted ? cartItems.reduce((sum, i) => sum + i.quantity, 0) : 0;

  // เลือก nav link ที่ตรงกับ pathname มากที่สุด (path ยาวสุด) กันไฮไลต์ซ้อนกันตอน path ซ้อนกัน เช่น /community กับ /community/heritage
  const activeLinkPath = navLinks.reduce<string | null>((best, link) => {
    const base = link.path.split("?")[0];
    const matches = base === "/" ? pathname === "/" : pathname.startsWith(base);
    if (!matches) return best;
    if (!best || base.length > best.length) return base;
    return best;
  }, null);

  const isActive = (path: string) => path.split("?")[0] === activeLinkPath;

  return (
    <>
      <Box
        component="header"
        sx={{
          position: "sticky",
          top: 0,
          zIndex: 1100,
          // Glassmorphism: พื้นหลังโปร่งแสง + blur เมื่อ scroll — ที่บนสุดคงหน้าตาเดิม
          // (home โปร่งใส, หน้าอื่น navy ทึบ) เพื่อไม่เปลี่ยน layout/ความสูงใดๆ
          bgcolor: light
            ? scrolled
              ? "rgba(255,255,255,0.72)"
              : "transparent"
            : scrolled
              ? "rgba(27,42,74,0.78)"
              : NAV_BG,
          backdropFilter: scrolled ? "blur(16px) saturate(160%)" : "none",
          WebkitBackdropFilter: scrolled ? "blur(16px) saturate(160%)" : "none",
          boxShadow: light
            ? scrolled
              ? "0 1px 0 rgba(19,40,75,0.06), 0 8px 28px rgba(19,40,75,0.08)"
              : "none"
            : scrolled
              ? "0 1px 0 rgba(255,255,255,0.08), 0 8px 28px rgba(11,20,40,0.32)"
              : "0 1px 0 rgba(255,255,255,0.06)",
          display: "flex",
          flexDirection: "column",
          transition:
            "background-color 0.35s ease, box-shadow 0.35s ease, backdrop-filter 0.35s ease",
        }}
      >
        {/* ── Row 1: wordmark กึ่งกลาง + ไอคอนขวา (แนว Mytheresa/Farfetch — โลโก้เป็นจุดศูนย์กลาง ไม่ใช่ชิดซ้าย) ── */}
        <Box
          sx={{
            maxWidth: 1440,
            width: "100%",
            mx: "auto",
            px: { xs: 2.5, sm: 3, md: 3, lg: 5 },
            display: "flex",
            alignItems: "center",
            height: { xs: 64, md: 76 },
            gap: { md: 1, lg: 2 },
          }}
        >
          {/* Left: Burger menu — เปิด sidebar นำทางหลัก (แทนแถวลิงก์เดิม) */}
          <Box sx={{ flex: 1, display: "flex", alignItems: "center" }}>
            <IconButton
              onClick={() => setDrawerOpen(true)}
              aria-label={t("nav.menu")}
              sx={{
                width: 36,
                height: 36,
                borderRadius: 0,
                color: NAV_ICON,
                "&:hover": { bgcolor: "transparent", opacity: 0.6 },
              }}
            >
              <MenuRoundedIcon fontSize="small" />
            </IconButton>
          </Box>

          {/* Center: Wordmark */}
          <Box
            onClick={() => router.push("/")}
            sx={{
              cursor: "pointer",
              flexShrink: 0,
              display: "flex",
              flexDirection: "column",
              alignItems: { xs: "flex-start", md: "center" },
              justifyContent: "center",
            }}
          >
            <LayaLogo variant={light ? "navy" : "white"} height={30} priority />
            <Typography
              sx={{
                fontFamily: '"Cormorant Garamond", "Georgia", serif',
                fontStyle: "italic",
                fontSize: "10px",
                color: "#be8e1d",
                letterSpacing: "0.15em",
                lineHeight: 1.4,
                display: { xs: "none", md: "block" },
              }}
            >
              Every Pattern Tells a Story
            </Typography>
          </Box>

          {/* Right: Actions */}
          <Box
            sx={{
              flex: 1,
              flexShrink: 0,
              display: "flex",
              alignItems: "center",
              justifyContent: "flex-end",
              gap: { xs: "2px", md: "4px" },
              ml: "auto",
            }}
          >
            {/* Search — desktop only */}
            {!isMobile && (
              <IconButton
                onClick={() => router.push("/search")}
                sx={{
                  width: 36,
                  height: 36,
                  borderRadius: "999px",
                  color: NAV_ICON,
                  "&:hover": { bgcolor: "transparent", opacity: 0.6 },
                }}
              >
                <SearchRoundedIcon fontSize="small" />
              </IconButton>
            )}

            {/* Wishlist — desktop only */}
            {!isMobile && (
              <IconButton
                onClick={() => router.push(user ? "/wishlist" : "/auth/login")}
                aria-label={t("nav.wishlist")}
                sx={{
                  width: 36,
                  height: 36,
                  borderRadius: "999px",
                  color: NAV_ICON,
                  "&:hover": { bgcolor: "transparent", opacity: 0.6 },
                }}
              >
                <FavoriteBorderRoundedIcon fontSize="small" />
              </IconButton>
            )}

            {/* Cart */}
            <IconButton
              onClick={() => router.push("/cart")}
              aria-label={t("nav.cart")}
              sx={{
                width: 36,
                height: 36,
                borderRadius: "999px",
                color: NAV_ICON,
                "&:hover": { bgcolor: "transparent", opacity: 0.6 },
              }}
            >
              <Badge
                badgeContent={mounted && user ? cartCount : 0}
                sx={{
                  "& .MuiBadge-badge": {
                    bgcolor: "#C5A55A",
                    color: "#1B2A4A",
                    fontSize: "0.6rem",
                    fontWeight: 700,
                    minWidth: 16,
                    height: 16,
                  },
                }}
              >
                <ShoppingCartRoundedIcon fontSize="small" />
              </Badge>
            </IconButton>

            {/* Messages — desktop only */}
            {!isMobile && (
              <IconButton
                onClick={() => router.push(user ? "/messages" : "/auth/login")}
                aria-label={t("nav.messages")}
                sx={{
                  width: 36,
                  height: 36,
                  borderRadius: "999px",
                  color: NAV_ICON,
                  "&:hover": { bgcolor: "transparent", opacity: 0.6 },
                }}
              >
                <Badge
                  badgeContent={mounted && user ? unreadChatCount : 0}
                  sx={{
                    "& .MuiBadge-badge": {
                      bgcolor: "#C5A55A",
                      color: "#1B2A4A",
                      fontSize: "0.6rem",
                      fontWeight: 700,
                      minWidth: 16,
                      height: 16,
                    },
                  }}
                >
                  <ChatBubbleOutlineRoundedIcon fontSize="small" />
                </Badge>
              </IconButton>
            )}

            {/* Notifications — desktop only */}
            {!isMobile && (
              <IconButton
                onClick={() => router.push(user ? "/notifications" : "/auth/login")}
                sx={{
                  width: 36,
                  height: 36,
                  borderRadius: "999px",
                  color: NAV_ICON,
                  "&:hover": { bgcolor: "transparent", opacity: 0.6 },
                }}
              >
                <Badge
                  badgeContent={mounted && user ? unreadCount : 0}
                  sx={{
                    "& .MuiBadge-badge": {
                      bgcolor: "#C5A55A",
                      color: "#1B2A4A",
                      fontSize: "0.6rem",
                      fontWeight: 700,
                      minWidth: 16,
                      height: 16,
                    },
                  }}
                >
                  <NotificationsNoneRoundedIcon fontSize="small" />
                </Badge>
              </IconButton>
            )}

            {/* Language toggle — ข้อความเปล่าไม่มีกรอบ แนว "Thailand | English" ของ mytheresa */}
            <Button
              onClick={toggleLocale}
              size="small"
              aria-label="Toggle language"
              sx={{
                minWidth: 0,
                flexShrink: 0,
                ml: { xs: 0.25, md: 1 },
                borderRadius: 0,
                color: NAV_ICON,
                fontFamily: '"Kanit", sans-serif',
                fontWeight: 500,
                fontSize: "0.72rem",
                letterSpacing: "0.04em",
                px: 0.75,
                textTransform: "none",
                "&:hover": { bgcolor: "transparent", opacity: 0.65 },
              }}
            >
              {locale === "th" ? "EN" : "TH"}
            </Button>

            {/* User */}
            {user ? (
              <Avatar
                onClick={() => router.push("/profile")}
                sx={{
                  width: 34,
                  height: 34,
                  bgcolor: "rgba(197,165,90,0.2)",
                  border: "1.5px solid #C5A55A",
                  fontSize: "0.875rem",
                  fontFamily: '"Kanit", sans-serif',
                  color: "#C5A55A",
                  cursor: "pointer",
                  "&:hover": { opacity: 0.85 },
                }}
              >
                {(user.email?.[0] ?? "U").toUpperCase()}
              </Avatar>
            ) : (
              <Button
                size="small"
                onClick={openAuthModal}
                sx={{
                  bgcolor: light ? "#13284B" : "transparent",
                  color: light ? "#FFFFFF" : "#C5A55A",
                  border: light ? "1px solid #13284B" : "1px solid rgba(197,165,90,0.5)",
                  borderRadius: "2px",
                  fontSize: "0.75rem",
                  fontFamily: '"Kanit", sans-serif',
                  fontWeight: 500,
                  px: 2,
                  py: 0.5,
                  textTransform: "none",
                  whiteSpace: "nowrap",
                  "&:hover": light
                    ? { bgcolor: "#0e1f3c", borderColor: "#0e1f3c" }
                    : {
                        bgcolor: "rgba(197,165,90,0.12)",
                        borderColor: "#C5A55A",
                      },
                }}
              >
                {t("nav.login")}
              </Button>
            )}
          </Box>
        </Box>
      </Box>

      {/* ── Sidebar นำทางหลัก — เปิดจากปุ่ม burger ซ้าย, ชิดซ้าย ตามแนว Sirivannavari/Jim Thompson ── */}
      <Drawer
        anchor="left"
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        slotProps={{ paper: { sx: { width: { xs: "82vw", sm: 340 }, bgcolor: "#FFFFFF", borderRadius: 0 } } }}
      >
        <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", px: 3, py: 2.5 }}>
          <LayaLogo variant="navy" height={26} />
          <IconButton onClick={() => setDrawerOpen(false)} sx={{ color: "#1B2A4A", borderRadius: 0 }}>
            <CloseRoundedIcon fontSize="small" />
          </IconButton>
        </Box>
        <Box sx={{ borderTop: "1px solid #EFE9DD" }} />
        <Box component="nav" sx={{ py: 1.5 }}>
          {navLinks.map((link) => {
            const active = isActive(link.path);
            return (
              <Box
                key={link.path}
                onClick={() => { setDrawerOpen(false); router.push(link.path); }}
                sx={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  px: 3,
                  py: 1.6,
                  cursor: "pointer",
                  "&:hover": { bgcolor: "#FAF6F0" },
                }}
              >
                <Typography
                  sx={{
                    fontFamily: '"Kanit", sans-serif',
                    fontWeight: active ? 600 : 400,
                    fontSize: "0.92rem",
                    letterSpacing: "0.02em",
                    color: active ? "#C5A55A" : "#1B2A4A",
                  }}
                >
                  {link.label}
                </Typography>
                <ChevronRightRoundedIcon sx={{ fontSize: 18, color: "#C9C2B3" }} />
              </Box>
            );
          })}
        </Box>
      </Drawer>
    </>
  );
}
