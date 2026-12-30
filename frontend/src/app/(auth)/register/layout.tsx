import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'Start free — Agentic Business OS',
  description:
    'Create a free early-access account for AI bookkeeping from bank statements. 5 free statements a month, up to 2,000 pages each. No card charged.',
  alternates: { canonical: '/register' },
  openGraph: {
    title: 'Start free — Agentic Business OS',
    description: 'Bank statement in. Sorted books out. Free early access, no card charged.',
    url: '/register',
    images: [{ url: '/opengraph-image', width: 1200, height: 630, alt: 'Agentic Business OS — Bank statement in. Sorted books out.' }],
  },
  twitter: { card: 'summary_large_image', images: ['/opengraph-image'] },
};

export default function RegisterLayout({ children }: { children: React.ReactNode }) {
  return children;
}
