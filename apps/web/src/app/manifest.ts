import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Kvali · 个人知识库",
    short_name: "Kvali",
    description: "让知识有迹可循，把零散笔记整理成可复习、可连接的个人知识库",
    start_url: "/today",
    display: "standalone",
    background_color: "#F7F8F5",
    theme_color: "#1F4E4A",
    icons: [
      { src: "/icons/kvali-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icons/kvali-512.png", sizes: "512x512", type: "image/png" }
    ]
  };
}
