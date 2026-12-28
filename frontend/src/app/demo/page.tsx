import type { Metadata } from 'next';
import { DemoClient } from './demo-client';

export const metadata: Metadata = {
  title: 'Sample Demo — Agentic Business OS',
  description:
    'Try a sample bookkeeping demo with made-up rows. No login needed. You approve or reject each row.',
  alternates: { canonical: '/demo' },
};

export default function DemoPage() {
  return <DemoClient />;
}
