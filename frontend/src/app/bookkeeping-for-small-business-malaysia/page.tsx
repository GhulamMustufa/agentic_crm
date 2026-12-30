import type { Metadata } from 'next';
import { DiscoveryPage } from '../_components/discovery-page';

export const metadata: Metadata = {
  title: 'Bookkeeping for Small Business in Malaysia — Agentic Business OS',
  description:
    'Simple bookkeeping for Malaysian small businesses: upload a bank statement in MYR, review unsure rows in plain words, and see your profit report. Early access.',
  alternates: { canonical: '/bookkeeping-for-small-business-malaysia' },
  openGraph: {
    title: 'Bookkeeping for Small Business in Malaysia — Agentic Business OS',
    description:
      'Upload a bank statement in MYR, review unsure rows in plain words, and see your profit report. Early access.',
    url: '/bookkeeping-for-small-business-malaysia',
    images: [{ url: '/opengraph-image', width: 1200, height: 630, alt: 'Agentic Business OS — Bank statement in. Sorted books out.' }],
  },
  twitter: { card: 'summary_large_image', images: ['/opengraph-image'] },
};

export default function MalaysiaBookkeepingPage() {
  return (
    <DiscoveryPage
      eyebrow="Malaysia small business"
      title="Bookkeeping for small business in Malaysia"
      intro="Running a small business in Malaysia usually means the bank account tells the real story — customer payments in, supplier and rent payments out, all in ringgit. Agentic Business OS sorts your bank statement rows and asks you, in plain words, only about the ones that need your OK."
      currentPath="/bookkeeping-for-small-business-malaysia"
      directAnswer="Malaysian small businesses can upload a bank statement (for example a Maybank PDF, CSV or photo), let AI sort the rows in MYR, approve unsure rows, and get a profit report. Early access is free (5 statements a month, up to 2,000 pages each). It is bookkeeping help, not tax advice — confirm filings with your accountant."
      sections={[
        {
          heading: 'Set up in ringgit, in plain words',
          body: 'Create your workspace with your company name and MYR as the currency, then upload a statement or try the sample. Review cards show the payee, date, and amount with money in or out, plus a suggested category name first — no accounting codes to memorise before you can start.',
          bullets: [
            'Works with statement files as PDF, CSV, PNG, JPG or WebP (up to 25 MB).',
            'Personal spending can be marked Personal so it stays out of business profit.',
            'Duplicate uploads are stopped with a plain message, so rows are not counted twice.',
          ],
        },
        {
          heading: 'Guidance, not tax advice',
          body: 'Agentic Business OS helps you organise your books and see a profit report. It does not file taxes and it is not a substitute for a qualified accountant or tax agent for Malaysian tax matters. Clean, sorted records simply make that conversation easier when you have it.',
        },
        {
          heading: 'Try before your real statement',
          body: 'The product is in early access. Start with the sample statement — fake SAMPLE rows through the real flow — to see the review cards and result screen. When it feels clear, upload your own statement and work through only the rows that need your OK.',
        },
      ]}
      faqs={[
        {
          question: 'Can I keep my books in MYR?',
          answer:
            'Yes. When you create your workspace you choose your currency, including MYR, and amounts are shown in that currency.',
        },
        {
          question: 'Do I need accounting knowledge to review rows?',
          answer:
            'No. Each card uses plain words: who was paid, when, how much, money in or out, and the suggested category. You tap Yes, Personal, or Skip.',
        },
        {
          question: 'Does this handle Malaysian tax filing?',
          answer:
            'No. It organises your bookkeeping and profit report. For tax filing and advice, please use a qualified accountant or tax agent.',
        },
        {
          question: 'What if my statement file is a photo?',
          answer:
            'Photos (PNG, JPG or WebP up to 10 MB) are accepted. A clear, complete photo of the statement gives the best result.',
        },
      ]}
    />
  );
}
