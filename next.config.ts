import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Lets a phone on the home network open the dev server by the PC's address
  // (http://192.168.x.x:3000) with hot reload; dev only, Next ignores it in production.
  allowedDevOrigins: ["192.168.*.*"],
  async headers() {
    if (process.env.NODE_ENV !== "development") return [];
    return [
      {
        source: "/api/:path*",
        headers: [
          { key: "Access-Control-Allow-Origin", value: "http://localhost:8081" },
          { key: "Access-Control-Allow-Methods", value: "GET, POST, PUT, PATCH, DELETE, OPTIONS" },
          { key: "Access-Control-Allow-Headers", value: "Content-Type, Authorization, If-None-Match" },
          { key: "Access-Control-Expose-Headers", value: "ETag" },
        ],
      },
    ];
  },
};

export default nextConfig;
