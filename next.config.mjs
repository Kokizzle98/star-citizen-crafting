/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // No page uses next/image. This closes the public endpoint /_next/image, whose
  // known flaws are not repaired in Next.js 14.
  images: { unoptimized: true },
  // A page is read again on every visit: the copy of an earlier one could show
  // the stock of another player or rights that have ended.
  experimental: { staleTimes: { dynamic: 0 } },
  // The consent page of the desktop sign-in must not be cached or framed, and
  // its address (with the request id) must not be sent to other sites.
  headers: async () => [{
    source: '/oauth/consent',
    headers: [
      { key: 'Cache-Control', value: 'no-store' },
      { key: 'Referrer-Policy', value: 'no-referrer' },
      { key: 'X-Frame-Options', value: 'DENY' },
      { key: 'Content-Security-Policy', value: "frame-ancestors 'none'" },
    ],
  }],
}
export default nextConfig
