import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'Login — Agentic Business OS',
  description: 'Log in to Agentic Business OS, AI bookkeeping from bank statements.',
  alternates: { canonical: '/login' },
  robots: { index: false, follow: true },
};

export default function LoginLayout({ children }: { children: React.ReactNode }) {
  return children;
}
