import type { Metadata, Viewport } from 'next';
import { IM_Fell_English, IM_Fell_English_SC, Inter, JetBrains_Mono } from 'next/font/google';
import { SiteHeader } from '@/components/SiteHeader';
import './globals.css';

const inter = Inter({ subsets: ['latin'], variable: '--font-inter', display: 'swap' });
const fellSc = IM_Fell_English_SC({
  subsets: ['latin'],
  weight: '400',
  variable: '--font-fell-sc',
  display: 'swap',
});
const fell = IM_Fell_English({
  subsets: ['latin'],
  weight: '400',
  style: ['normal', 'italic'],
  variable: '--font-fell',
  display: 'swap',
});
const mono = JetBrains_Mono({ subsets: ['latin'], variable: '--font-jetbrains', display: 'swap' });

export const metadata: Metadata = {
  title: { default: 'RepoRevive — bring dead repositories back to life', template: '%s · RepoRevive' },
  description:
    'Paste a GitHub URL. RepoRevive diagnoses why an abandoned Node.js, Python or Rust project no longer installs, builds, or tests, repairs it in a sandbox, and hands you a verified patch.',
};

export const viewport: Viewport = { themeColor: '#050706', colorScheme: 'dark' };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${inter.variable} ${fellSc.variable} ${fell.variable} ${mono.variable}`}>
      <body>
        <a
          href="#main"
          className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-md focus:bg-crypt-800 focus:px-3 focus:py-2"
        >
          Skip to content
        </a>
        <SiteHeader />
        <main id="main">{children}</main>
      </body>
    </html>
  );
}
