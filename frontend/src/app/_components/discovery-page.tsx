import Link from 'next/link';
import { ArrowRight, CheckCircle2, ChevronDown } from 'lucide-react';
import { BrandLogo } from '@/components/brand/brand-logo';
import { Button } from '@/components/ui/button';

export interface DiscoveryFaq {
  question: string;
  answer: string;
}

export interface DiscoverySection {
  heading: string;
  body: string;
  bullets?: string[];
}

const DISCOVERY_LINKS = [
  { href: '/ai-bookkeeping-from-bank-statements', label: 'AI bookkeeping from bank statements' },
  { href: '/bank-statement-to-profit-report', label: 'Bank statement to profit report' },
  {
    href: '/bookkeeping-for-small-business-malaysia',
    label: 'Bookkeeping for small business in Malaysia',
  },
];

export function DiscoveryPage({
  eyebrow,
  title,
  intro,
  sections,
  faqs,
  currentPath,
  directAnswer,
}: {
  eyebrow: string;
  title: string;
  intro: string;
  sections: DiscoverySection[];
  faqs: DiscoveryFaq[];
  currentPath: string;
  directAnswer?: string;
}) {
  const faqSchema = {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: faqs.map((faq) => ({
      '@type': 'Question',
      name: faq.question,
      acceptedAnswer: { '@type': 'Answer', text: faq.answer },
    })),
  };

  const breadcrumbSchema = {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: 'Home', item: 'https://crm.ghulam-mustafa.com/' },
      {
        '@type': 'ListItem',
        position: 2,
        name: title,
        item: `https://crm.ghulam-mustafa.com${currentPath}`,
      },
    ],
  };

  return (
    <div className="min-h-screen bg-background text-foreground flex flex-col">
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(faqSchema) }}
      />
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(breadcrumbSchema) }}
      />
      <header className="w-full border-b border-border/60">
        <div className="mx-auto max-w-3xl px-4 sm:px-6 h-16 flex items-center justify-between gap-4">
          <Link href="/" className="flex items-center gap-2.5 min-w-0">
            <BrandLogo size={28} />
            <span className="font-bold text-base tracking-tight whitespace-nowrap">
              <span className="sm:hidden">Agentic Business OS</span>
              <span className="hidden sm:inline">Agentic Business OS</span>
            </span>
          </Link>
          <Link href="/register" className="shrink-0">
            <Button size="sm" className="min-h-11 font-semibold gap-1.5">
              Start early access
              <ArrowRight className="w-3.5 h-3.5" />
            </Button>
          </Link>
        </div>
      </header>

      <main className="flex-1 w-full">
        <div className="mx-auto max-w-3xl px-4 sm:px-6 py-8 sm:py-10">
          <p className="text-xs font-semibold uppercase tracking-wide text-primary">{eyebrow}</p>
          <h1 className="mt-2 text-3xl sm:text-4xl font-bold tracking-tight">{title}</h1>
          <p className="mt-3 text-sm sm:text-base text-muted-foreground leading-relaxed">{intro}</p>
          {directAnswer ? (
            <div className="mt-5 rounded-2xl border border-primary/30 bg-primary/5 p-4 sm:p-5">
              <p className="text-sm sm:text-base leading-relaxed">
                <strong>Short answer:</strong> {directAnswer}
              </p>
            </div>
          ) : null}

          <div className="mt-6 flex flex-col sm:flex-row gap-3">
            <Link href="/register" className="w-full sm:w-auto">
              <Button size="lg" className="w-full sm:w-auto h-12 px-6 font-semibold gap-2">
                Start early access
                <ArrowRight className="w-4 h-4" />
              </Button>
            </Link>
            <Link href="/banking?sample=1" className="w-full sm:w-auto">
              <Button variant="outline" size="lg" className="w-full sm:w-auto h-12 px-6">
                Try a sample statement
              </Button>
            </Link>
          </div>
          <p className="mt-3 text-xs text-muted-foreground">
            Early access. No card charged today. The sample uses fake SAMPLE rows, not your money.
          </p>

          <section className="mt-8">
            <h2 className="text-xl font-semibold tracking-tight">How it works</h2>
            <ol className="mt-4 grid gap-3 sm:grid-cols-3">
              {[
                ['1. Upload', 'Add a bank statement as PDF, CSV, PNG, JPG or WebP (up to 15 MB).'],
                [
                  '2. Review',
                  'Rows are sorted for you. You check only the cards that need your OK: Yes, Personal, or Skip.',
                ],
                [
                  '3. See reports',
                  'Approved rows build your profit report. Made a mistake? Undo it.',
                ],
              ].map(([heading, body]) => (
                <li key={heading} className="rounded-xl border border-border/70 p-4">
                  <h3 className="font-semibold text-sm">{heading}</h3>
                  <p className="mt-1.5 text-sm text-muted-foreground leading-relaxed">{body}</p>
                </li>
              ))}
            </ol>
          </section>

          <div className="mt-8 space-y-6">
            {sections.map((section) => (
              <section key={section.heading} className="space-y-2">
                <h2 className="text-xl font-semibold tracking-tight">{section.heading}</h2>
                <p className="text-sm sm:text-base text-muted-foreground leading-relaxed">
                  {section.body}
                </p>
                {section.bullets && (
                  <ul className="space-y-1.5 pt-1">
                    {section.bullets.map((bullet) => (
                      <li
                        key={bullet}
                        className="flex items-start gap-2 text-sm sm:text-base text-muted-foreground"
                      >
                        <CheckCircle2 className="w-4 h-4 mt-0.5 shrink-0 text-primary" />
                        <span>{bullet}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            ))}
          </div>

          <section className="mt-8">
            <h2 className="text-xl font-semibold tracking-tight">Common questions</h2>
            <div className="mt-4 divide-y divide-border/70 rounded-xl border border-border/70">
              {faqs.map((faq) => (
                <details key={faq.question} name="discovery-faq" className="group px-4">
                  <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 py-3.5 text-sm sm:text-base font-medium [&::-webkit-details-marker]:hidden">
                    {faq.question}
                    <ChevronDown className="w-4 h-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180" />
                  </summary>
                  <p className="pb-4 text-sm sm:text-base text-muted-foreground leading-relaxed">
                    {faq.answer}
                  </p>
                </details>
              ))}
            </div>
          </section>

          <nav aria-label="Related guides" className="mt-8">
            <h2 className="text-xl font-semibold tracking-tight">Keep reading</h2>
            <ul className="mt-3 space-y-2 text-sm sm:text-base">
              {DISCOVERY_LINKS.filter((link) => link.href !== currentPath).map((link) => (
                <li key={link.href}>
                  <Link
                    href={link.href}
                    className="text-primary hover:underline underline-offset-4"
                  >
                    {link.label}
                  </Link>
                </li>
              ))}
              <li>
                <Link href="/" className="text-primary hover:underline underline-offset-4">
                  Agentic Business OS home
                </Link>
              </li>
            </ul>
          </nav>
        </div>
      </main>

      <footer className="border-t border-border/60">
        <div className="mx-auto max-w-3xl px-4 sm:px-6 py-6 flex flex-wrap items-center gap-x-6 gap-y-2 text-xs text-muted-foreground">
          <span>© {new Date().getFullYear()} Agentic Business OS — early access</span>
          <Link href="/privacy" className="hover:text-foreground">
            Privacy
          </Link>
          <Link href="/terms" className="hover:text-foreground">
            Terms
          </Link>
          <Link href="/contact" className="hover:text-foreground">
            Contact
          </Link>
          <Link href="/" className="hover:text-foreground">
            Home
          </Link>
        </div>
      </footer>
    </div>
  );
}
