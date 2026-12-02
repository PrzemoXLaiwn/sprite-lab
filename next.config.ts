import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Pin the project root: git worktrees next to the repo (with their own
  // lockfiles) otherwise make Turbopack pick the parent folder as the root.
  turbopack: { root: __dirname },
  // ffmpeg-static decodes clips (ST Packs and I2V walks). Keep the binary out of
  // the bundle and trace it into every route that spawns it. /api/animate is the
  // page itself; /api/animate/** covers nested handlers on the same function.
  serverExternalPackages: ["ffmpeg-static"],
  outputFileTracingIncludes: {
    "/api/st-packs/**": ["./node_modules/ffmpeg-static/ffmpeg*"],
    "/api/animate": ["./node_modules/ffmpeg-static/ffmpeg*"],
    "/api/animate/**": ["./node_modules/ffmpeg-static/ffmpeg*"],
  },
  // ===========================================
  // IMAGE OPTIMIZATION
  // ===========================================
  images: {
    // Allow external image sources
    remotePatterns: [
      {
        protocol: "https",
        hostname: "replicate.delivery",
      },
      {
        protocol: "https",
        hostname: "replicate.com",
      },
      {
        protocol: "https",
        hostname: "pbxt.replicate.delivery",
      },
      {
        protocol: "https",
        hostname: "**.supabase.co",
      },
      {
        protocol: "https",
        hostname: "**.supabase.in",
      },
      // Cloudflare R2 storage
      {
        protocol: "https",
        hostname: "**.r2.dev",
      },
      {
        protocol: "https",
        hostname: "**.cloudflare.com",
      },
      // Runware AI generated images
      {
        protocol: "https",
        hostname: "**.runware.ai",
      },
      {
        protocol: "https",
        hostname: "im.runware.ai",
      },
    ],
    // Modern image formats for better compression
    formats: ["image/avif", "image/webp"],
    // Minimize layout shift
    deviceSizes: [640, 750, 828, 1080, 1200, 1920, 2048],
    imageSizes: [16, 32, 48, 64, 96, 128, 256, 384],
  },

  // ===========================================
  // SECURITY HEADERS
  // ===========================================
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
          // Prevent clickjacking
          {
            key: "X-Frame-Options",
            value: "DENY",
          },
          // Prevent MIME type sniffing
          {
            key: "X-Content-Type-Options",
            value: "nosniff",
          },
          // Enable XSS protection
          {
            key: "X-XSS-Protection",
            value: "1; mode=block",
          },
          // Referrer policy
          {
            key: "Referrer-Policy",
            value: "strict-origin-when-cross-origin",
          },
          // Permissions policy. identity-credentials-get lets FedCM (One Tap) run.
          // On rebase, keep any extra permissions production already sets.
          {
            key: "Permissions-Policy",
            value: "camera=(), microphone=(), geolocation=(), interest-cohort=(), identity-credentials-get=(self)",
          },
          // Content Security Policy (Google AdSense hosts: ads on content pages for signed-out visitors)
          // One Tap scripts and frames are path-specific. connect-src keeps the
          // accounts.google.com origin so FedCM can fetch /.well-known/web-identity.
          // Every AdSense / googlesyndication / doubleclick / fundingchoices host stays.
          {
            key: "Content-Security-Policy",
            value: [
              "default-src 'self'",
              "script-src 'self' 'unsafe-inline' https://accounts.google.com/gsi/client https://js.stripe.com https://*.js.stripe.com https://va.vercel-scripts.com https://vercel.live https://pagead2.googlesyndication.com https://*.googlesyndication.com https://*.google.com https://*.gstatic.com https://*.doubleclick.net https://*.googletagservices.com https://*.adtrafficquality.google https://fundingchoicesmessages.google.com https://www.googletagmanager.com",
              "style-src 'self' 'unsafe-inline' https://accounts.google.com/gsi/style",
              "font-src 'self' data:",
              "img-src 'self' data: blob: https:",
              // R2 (*.r2.dev) + Runware hosts: client-side "Download PNG" fetches
              // the image bytes; data:/blob: for guest fallbacks and canvas exports.
              "connect-src 'self' data: blob: https://accounts.google.com https://accounts.google.com/gsi/ https://*.r2.dev https://im.runware.ai https://*.supabase.co wss://*.supabase.co https://api.stripe.com https://replicate.delivery https://*.replicate.delivery https://va.vercel-scripts.com https://vitals.vercel-insights.com https://pagead2.googlesyndication.com https://*.googlesyndication.com https://*.google.com https://*.gstatic.com https://*.doubleclick.net https://*.googletagservices.com https://*.adtrafficquality.google https://fundingchoicesmessages.google.com https://www.googletagmanager.com https://*.google-analytics.com https://*.analytics.google.com",
              "frame-src 'self' https://accounts.google.com/gsi/ https://js.stripe.com https://*.js.stripe.com https://hooks.stripe.com https://vercel.live https://*.doubleclick.net https://*.googlesyndication.com https://*.google.com https://*.adtrafficquality.google",
              "worker-src 'self' blob:",
              "media-src 'self' blob: https:",
              "object-src 'none'",
              "base-uri 'self'",
              "form-action 'self'",
              "frame-ancestors 'none'",
              "upgrade-insecure-requests",
            ].join("; "),
          },
        ],
      },
      // Cache static assets aggressively
      {
        source: "/(.*)\\.(ico|png|jpg|jpeg|gif|webp|svg|woff|woff2)",
        headers: [
          {
            key: "Cache-Control",
            value: "public, max-age=31536000, immutable",
          },
        ],
      },
      // Cache JS/CSS bundles
      {
        source: "/_next/static/(.*)",
        headers: [
          {
            key: "Cache-Control",
            value: "public, max-age=31536000, immutable",
          },
        ],
      },
      // API routes - short cache for dynamic content.
      // sprite-thumb sets its own Cache-Control on 200s (immutable derivatives).
      // A global no-store here would override that and re-fetch multi-MB originals.
      {
        source: "/api/((?!sprite-thumb).*)",
        headers: [
          {
            key: "Cache-Control",
            value: "no-store, must-revalidate",
          },
        ],
      },
    ];
  },

  // ===========================================
  // PERFORMANCE OPTIMIZATIONS
  // ===========================================

  // Enable compression
  compress: true,

  // Strict mode for better debugging
  reactStrictMode: true,

  // Experimental features for performance
  experimental: {
    // Optimize package imports - tree shaking for smaller bundles
    optimizePackageImports: [
      "lucide-react",
      "@radix-ui/react-avatar",
      "@radix-ui/react-dialog",
      "@radix-ui/react-dropdown-menu",
      "@radix-ui/react-label",
      "@radix-ui/react-progress",
      "@radix-ui/react-select",
      "@radix-ui/react-slot",
      "@radix-ui/react-tabs",
      "@radix-ui/react-toast",
      "@stripe/react-stripe-js",
      "framer-motion",
      "date-fns",
      "zod",
    ],
  },

  // Powered by header - hide for security
  poweredByHeader: false,

  // Generate ETags for caching
  generateEtags: true,

  // Output standalone for smaller deployments
  output: "standalone",

  // ===========================================
  // REDIRECTS — route aliases
  // ===========================================
  async redirects() {
    return [
      { source: "/home", destination: "/", permanent: false },
      // /.well-known/security.txt is served directly from public/ (RFC 9116).
      {
        source: "/gallery",
        destination: "/assets",
        permanent: true,
      },
      {
        source: "/dashboard",
        destination: "/usage",
        permanent: true,
      },
      // Common URLs people type. permanent is a 308.
      { source: "/signup", destination: "/register", permanent: true },
      { source: "/sign-up", destination: "/register", permanent: true },
      { source: "/faq", destination: "/#faq", permanent: true },
    ];
  },

  // 8-frame direction sheet. The PNG is gone; callers use the lossless WebP.
  // This rewrite covers any leftover request for the old path.
  async rewrites() {
    return [
      {
        source: "/showcase/rotate-lizard.png",
        destination: "/showcase/rotate-lizard.webp",
      },
    ];
  },
};

export default nextConfig;
