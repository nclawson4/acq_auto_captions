import './globals.css';
import type { Metadata } from 'next';
import Link from 'next/link';

export const metadata: Metadata = {
  title: 'AI Caption Pipeline',
  description: 'Agentic captioning for short-form video',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen">
        <header className="border-b border-edge bg-panel/60 backdrop-blur sticky top-0 z-10">
          <div className="mx-auto max-w-6xl px-6 py-3 flex items-center gap-6">
            <Link href="/" className="font-bold tracking-tight">AI Caption Pipeline</Link>
            <nav className="flex items-center gap-4 text-sm text-muted">
              <Link href="/" className="hover:text-text">Upload</Link>
              <Link href="/dashboard" className="hover:text-text">Jobs</Link>
              <Link href="/settings" className="hover:text-text">Settings</Link>
            </nav>
            <form action="/api/auth/logout" method="post" className="ml-auto">
              <button className="btn">Sign out</button>
            </form>
          </div>
        </header>
        <main className="mx-auto max-w-screen-2xl px-6 py-6">{children}</main>
      </body>
    </html>
  );
}
