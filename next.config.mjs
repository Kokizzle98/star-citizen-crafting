/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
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
