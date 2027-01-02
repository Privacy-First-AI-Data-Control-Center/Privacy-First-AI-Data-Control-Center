import type { Metadata } from 'next';
import localFont from 'next/font/local';
import '../index.css';

const inter = localFont({
  src: '../../node_modules/@fontsource-variable/inter/files/inter-latin-wght-normal.woff2',
  weight: '100 900',
  display: 'swap',
});
export const metadata: Metadata = {
  title: {
    default: 'Privacy Control Center',
    template: '%s | Privacy Control Center',
  },
  description:
    'Connect devices, manage workspace rules and review privacy decisions.',
  manifest: '/manifest.webmanifest',
  icons: { icon: '/icon-192.png' },
  robots: { index: false, follow: false },
};
export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className={inter.className}>{children}</body>
    </html>
  );
}
