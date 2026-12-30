import { Metadata } from 'next';
import { LandingNav } from './_components/landing/landing-nav';
import { LandingHero } from './_components/landing/landing-hero';
import { LandingPreview } from './_components/landing/landing-preview';
import { LandingHowItWorks } from './_components/landing/landing-how-it-works';
import { LandingPricing } from './_components/landing/landing-pricing';
import { LandingFaq } from './_components/landing/landing-faq';
import { LandingFooter } from './_components/landing/landing-footer';

export const metadata: Metadata = {
  title: 'Agentic Business OS — AI Bookkeeping from Bank Statements',
  description:
    'Upload a bank statement (PDF, CSV or photo), review only the rows that need your OK, and get sorted books and profit reports. Early access.',
  alternates: { canonical: '/' },
};


const HOME_SCHEMA = {
  '@context': 'https://schema.org',
  '@graph': [
    {
      '@type': 'Organization',
      '@id': 'https://crm.ghulam-mustafa.com/#organization',
      name: 'Agentic Business OS',
      url: 'https://crm.ghulam-mustafa.com/',
      logo: 'https://crm.ghulam-mustafa.com/icon.png',
    },
    {
      '@type': 'WebSite',
      '@id': 'https://crm.ghulam-mustafa.com/#website',
      name: 'Agentic Business OS',
      url: 'https://crm.ghulam-mustafa.com/',
      publisher: { '@id': 'https://crm.ghulam-mustafa.com/#organization' },
    },
    {
      '@type': 'SoftwareApplication',
      name: 'Agentic Business OS',
      applicationCategory: 'FinanceApplication',
      operatingSystem: 'Web',
      url: 'https://crm.ghulam-mustafa.com/',
      image: 'https://crm.ghulam-mustafa.com/opengraph-image',
      description:
        'AI bookkeeping from bank statements. Upload a statement (PDF, CSV or photo), approve only the rows that need your OK, and get sorted books and a profit report. Early access free now; founding pricing Free, Pro US$19/month, Firm US$49/month.',
      offers: [
        { '@type': 'Offer', name: 'Free', price: '0', priceCurrency: 'USD' },
        { '@type': 'Offer', name: 'Pro', price: '19', priceCurrency: 'USD' },
        { '@type': 'Offer', name: 'Firm', price: '49', priceCurrency: 'USD' },
      ],
    },
    {
      '@type': 'FAQPage',
      mainEntity: [
        ['What does Agentic Business OS do?', 'Upload a bank statement (PDF, CSV or photo). We sort the rows and suggest categories. You check only the rows that need your OK, then see a clear profit report.'],
        ['Is it free?', 'Early access is free now and no card is charged. Founding pricing is Free, Pro US$19/month and Firm US$49/month; billing is not enforced yet. Free limit is 5 statements per month, up to 2,000 pages each.'],
        ['Does AI record entries without asking?', 'No. Unsure rows wait for your OK as review cards. Nothing is recorded from a card until you tap Yes, and Undo can reverse a record.'],
        ['How is my data protected?', 'Each business workspace is isolated. Statement text or images may be processed by AI providers to extract and sort rows. See the Privacy Policy for details.'],
      ].map(([question, answer]) => ({
        '@type': 'Question',
        name: question,
        acceptedAnswer: { '@type': 'Answer', text: answer },
      })),
    },
  ],
};

export default function LandingPage() {
  return (
    <div className="min-h-screen bg-background text-foreground flex flex-col selection:bg-primary/20 selection:text-primary">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(HOME_SCHEMA) }} />
      <LandingNav />
      <main className="flex-1">
        <LandingHero />
        <LandingPreview />
        <LandingHowItWorks />
        <LandingPricing />
        <LandingFaq />
      </main>
      <LandingFooter />
    </div>
  );
}
