import type { Metadata } from 'next';
import { DiscoveryPage } from '../_components/discovery-page';

export const metadata: Metadata = {
  title: 'Bank Statement to Profit Report — Agentic Business OS',
  description:
    'Turn a bank statement into a profit report: upload PDF, CSV or photo, approve the unsure rows one by one, and see money in, money out and profit. Early access.',
  alternates: { canonical: '/bank-statement-to-profit-report' },
  openGraph: {
    title: 'Bank Statement to Profit Report — Agentic Business OS',
    description:
      'Upload a bank statement, approve the unsure rows, and see your profit report. Early access.',
    url: '/bank-statement-to-profit-report',
    images: [{ url: '/opengraph-image', width: 1200, height: 630, alt: 'Agentic Business OS — Bank statement in. Sorted books out.' }],
  },
  twitter: { card: 'summary_large_image', images: ['/opengraph-image'] },
};

export default function ProfitReportPage() {
  return (
    <DiscoveryPage
      eyebrow="Profit report"
      title="From bank statement to profit report"
      intro="A bank statement already holds most of your story: money in, money out, and who it went to. Agentic Business OS sorts those rows with you, then builds the profit report from the rows you approved — so the number at the end is one you can explain."
      currentPath="/bank-statement-to-profit-report"
      directAnswer="Upload a bank statement (PDF, CSV or photo), approve the rows that need your OK, and Agentic Business OS builds sorted books and a profit report from the approved rows. Personal spending can be kept out. Early access is free now; check totals against your statement before tax filing."
      sections={[
        {
          heading: 'What you see at the end',
          body: 'After review, recorded rows feed your ledger and reports, including a profit and loss view for the statement period. The result screen tells you plainly how many rows were sorted and how many still need your OK, instead of hiding unfinished work inside a report.',
          bullets: [
            'Money in and money out totals come from the statement rows themselves.',
            'Personal rows you mark stay out of business profit.',
            'Skipped rows stay visible as needing your OK — they are not quietly dropped.',
          ],
        },
        {
          heading: 'Why review comes before the report',
          body: 'A profit number is only useful if the rows under it are right. That is why unsure rows wait for your decision instead of being guessed into the books, and why Undo exists: if you approve the wrong category, you can reverse it and choose again.',
        },
        {
          heading: 'See it with the sample first',
          body: 'Not ready to upload a real statement? The built-in sample runs the same flow with clearly labelled fake SAMPLE rows. You will see the sorted result, the review cards, and where the profit report comes from. Agentic Business OS is in early access, and no card is charged today.',
        },
      ]}
      faqs={[
        {
          question: 'How do I get a profit report from a bank statement?',
          answer:
            'Upload the statement (PDF, CSV or photo), review the cards that need your OK, and record them. The recorded rows build your ledger and profit report for that period.',
        },
        {
          question: 'What happens to rows I skip?',
          answer:
            'They stay waiting for your OK. They are not recorded and not counted in profit until you decide.',
        },
        {
          question: 'Can I fix a row after recording it?',
          answer:
            'Yes. Undo reverses the recorded entry and puts the card back, so you can pick the right category and record it again.',
        },
        {
          question: 'Does the sample use real money?',
          answer:
            'No. The sample statement uses fake SAMPLE rows through the real flow, so you can learn the steps safely.',
        },
      ]}
    />
  );
}
