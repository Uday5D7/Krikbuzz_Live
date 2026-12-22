import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import { ToastProvider } from '@/components/ToastProvider';
import { MobileBottomNav } from '@/components/MobileBottomNav';
import './globals.css';

export const metadata: Metadata = {
  title: 'Krikbuzz Live — Live Cricket Scores & Match Centre',
  description:
    'Live cricket scores, ball-by-ball commentary, upcoming fixtures, over predictions, fan chat, and instant match Q&A.',
  manifest: '/manifest.webmanifest',
  icons: {
    icon: '/icon.svg',
    apple: '/icon.svg',
  },
};

export const viewport: Viewport = {
  themeColor: '#007a5e',
  width: 'device-width',
  initialScale: 1,
};

export default function RootLayout({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <html lang="en">
      <body>
        <ToastProvider>
          {children}
          <MobileBottomNav />
        </ToastProvider>
      </body>
    </html>
  );
}
