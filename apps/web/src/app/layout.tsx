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
  themeColor: '#0b2545',
  width: 'device-width',
  initialScale: 1,
};

const themeInitScript = `(function(){try{var t=localStorage.getItem('krikbuzz_theme');if(t!=='dark'&&t!=='light'){t=window.matchMedia&&window.matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light';}document.documentElement.dataset.theme=t;var m=document.querySelector('meta[name="theme-color"]');if(m)m.setAttribute('content',t==='dark'?'#070d19':'#0b2545');}catch(e){}})();`;

export default function RootLayout({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeInitScript }} />
      </head>
      <body>
        <ToastProvider>
          {children}
          <MobileBottomNav />
        </ToastProvider>
      </body>
    </html>
  );
}
