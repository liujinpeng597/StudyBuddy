import type { Metadata, Viewport } from "next";
import { ToastProvider } from "@/components/ui/toast-provider";
import "@fontsource/noto-serif-sc/600.css";
import "./globals.css";

export const metadata: Metadata = {
  title: "Kvali · 个人知识库",
  description: "让知识有迹可循，把零散笔记整理成可复习、可连接的个人知识库",
  icons: {
    icon: [
      { url: "/icons/kvali-32.png", sizes: "32x32", type: "image/png" },
      { url: "/icons/kvali-64.png", sizes: "64x64", type: "image/png" },
      { url: "/icons/kvali-192.png", sizes: "192x192", type: "image/png" }
    ]
  }
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#1F4E4A"
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="zh-CN">
      <body>
        <ToastProvider>{children}</ToastProvider>
      </body>
    </html>
  );
}
