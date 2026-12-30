import type { Metadata } from 'next';
import { DiscoveryPage } from '../_components/discovery-page';

export const metadata: Metadata = {
  title: 'AI Bookkeeping from Bank Statements — Agentic Business OS',
  description:
    'Upload a bank statement (PDF, CSV or photo), let AI sort the rows, review only what needs your OK, and get sorted books. Early access.',
  alternates: { canonical: '/ai-bookkeeping-from-bank-statements' },
  openGraph: {
    title: 'AI Bookkeeping from Bank Statements — Agentic Business OS',
    description:
      'Upload a bank statement, review only the rows that need your OK, and get sorted books. Early access.',
    url: '/ai-bookkeeping-from-bank-statements',
    images: [{ url: '/opengraph-image', width: 1200, height: 630, alt: 'Agentic Business OS — Bank statement in. Sorted books out.' }],
  },
  twitter: { card: 'summary_large_image', images: ['/opengraph-image'] },
};

export default function AiBookkeepingPage() {
  return (
    <DiscoveryPage
      eyebrow="AI bookkeeping"
      title="AI bookkeeping from bank statements"
      intro="Most small-business bookkeeping starts in the bank account. Agentic Business OS reads your bank statement, sorts each row into a suggested category, and asks you to check only the rows it is unsure about — one simple card at a time."
      currentPath="/ai-bookkeeping-from-bank-statements"
      directAnswer="AI bookkeeping means software reads your bank statement, sorts each row, and suggests a category. In Agentic Business OS you approve only unsure rows, one card at a time, before anything is recorded. Early access is free (5 statements a month, up to 2,000 pages each); founding pricing is Free, Pro $19/month, Firm $49/month."
      sections={[
        {
          heading: 'You stay in control',
          body: 'The AI suggests; it does not silently post your books. Each unsure row becomes a card showing who was paid, the date, money in or out, and the suggested category in plain words. You tap Yes to record it, Personal if it was not business spending, or Skip for later.',
          bullets: [
            'Wrong category? Change it before recording — an unknown category is rejected, never silently replaced.',
            'Recorded by mistake? Undo puts the card back and reverses the entry. History is not deleted.',
            'Already uploaded the same statement? You get a plain message instead of duplicate rows.',
          ],
        },
        {
          heading: 'What files work',
          body: 'Upload a statement as PDF, CSV, PNG, JPG or WebP, up to 25 MB (photos up to 10 MB). A clear, complete statement gives the best result. If a file is empty, damaged, or the wrong type, you get a plain message saying what to check — not a crash or a blank screen.',
        },
        {
          heading: 'Honest early access',
          body: 'Agentic Business OS is in early access. It is built for owners and bookkeepers who want the sorting done for them while keeping the final say. Try the sample statement first: it runs through the real flow with fake SAMPLE rows, so you can see the review cards before using your own statement.',
        },
      ]}
      faqs={[
        {
          question: 'Does the AI record entries without asking me?',
          answer:
            'No. Rows that need your OK wait as review cards. Nothing is recorded from a card until you tap Yes, and you can Undo a recorded row.',
        },
        {
          question: 'What bank statement formats are supported?',
          answer:
            'PDF, CSV, PNG, JPG and WebP files up to 25 MB (photos up to 10 MB). Results depend on how clear and complete the statement file is.',
        },
        {
          question: 'What if a row is personal spending?',
          answer:
            'Tap Personal on the card. The row is kept out of your business profit report instead of being counted as a business expense.',
        },
        {
          question: 'Is my statement data shared with other users?',
          answer:
            'No. Each workspace is isolated from other workspaces. Statement text or images may be processed by AI providers to extract and sort rows — see the Privacy Policy for details.',
        },
      ]}
    />
  );
}
