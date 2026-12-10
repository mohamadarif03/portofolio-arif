import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  images: {
    formats: ["image/avif", "image/webp"],
    remotePatterns: [
      { protocol: "https", hostname: "images.unsplash.com", pathname: "/photo-**" },
    ],
  },
  experimental: {
    optimizePackageImports: ["framer-motion", "motion", "lucide-react", "react-icons"],
  },
};

export default nextConfig;
