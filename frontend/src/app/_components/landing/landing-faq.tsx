'use client';

import * as React from 'react';
import { ChevronDown, ChevronUp, HelpCircle, Sparkles } from 'lucide-react';
import { Badge } from '@/components/ui/badge';

interface FaqItem {
  question: string;
  answer: string;
}

const FAQS: FaqItem[] = [
  {
    question: 'What does Agentic Business OS do?',
    answer:
      'Upload a bank statement (PDF, CSV or photo). We sort the rows and suggest categories. You check only the rows that need your OK, then see a clear profit report.',
  },
  {
    question: 'Do I need accounting knowledge?',
    answer:
      'No. Cards ask simple questions: Yes, record it, Personal, or Skip for now. Accountant reports are grouped under For your accountant.',
  },
  {
    question: 'What if AI is unsure or wrong?',
    answer:
      'Unsure rows wait for your OK. Nothing is recorded until you approve, and Undo can reverse a record.',
  },
  {
    question: 'What files can I upload?',
    answer:
      'PDF, CSV, PNG, JPG or WebP, up to 25 MB (photos up to 10 MB). Free plan: 5 statements a month, up to 2,000 pages each. Large PDFs are read in batches with progress. Clear files work best.',
  },
  {
    question: 'What about personal spending?',
    answer: 'Tap Personal on the card. It is kept out of your business profit report.',
  },
  {
    question: 'Is it free?',
    answer:
      'Early access is free now: no card is charged and billing is not enforced yet. Founding pricing: Free, Pro US$19/month, Firm US$49/month.',
  },
  {
    question: 'How is my data protected?',
    answer:
      'Each business is kept separate. To read a statement, its text or image may be processed by AI providers. See our Privacy Policy for details and deletion requests.',
  },
];

export function LandingFaq() {
  const [openIndex, setOpenIndex] = React.useState<number | null>(0);

  const toggle = (idx: number) => {
    setOpenIndex((prev) => (prev === idx ? null : idx));
  };

  return (
    <section id="faq" className="py-10 sm:py-12 scroll-mt-20">
      <div className="mx-auto max-w-4xl px-4 sm:px-6 lg:px-8">
        <div className="text-center max-w-2xl mx-auto mb-8">
          <Badge
            variant="outline"
            className="text-xs font-semibold border-primary/30 text-primary bg-primary/5 mb-3"
          >
            <HelpCircle className="w-3.5 h-3.5 mr-1" />
            Got Questions?
          </Badge>
          <h2 className="text-2xl sm:text-4xl font-bold tracking-tight text-foreground">
            Common questions
          </h2>
          <p className="mt-3 text-sm sm:text-base text-muted-foreground">
            Simple answers, in plain words.
          </p>
        </div>

        <div className="space-y-3.5">
          {FAQS.map((faq, idx) => {
            const isOpen = openIndex === idx;

            return (
              <div
                key={faq.question}
                className="rounded-2xl border border-border/80 bg-card overflow-hidden transition-all shadow-xs"
              >
                <button
                  type="button"
                  onClick={() => toggle(idx)}
                  className="w-full min-h-11 p-4 sm:p-5 text-left flex items-center justify-between gap-4 font-semibold text-sm sm:text-base text-foreground hover:text-primary transition-colors cursor-pointer"
                  aria-expanded={isOpen}
                >
                  <span>{faq.question}</span>
                  <div className="p-1 rounded-full bg-muted shrink-0 text-muted-foreground">
                    {isOpen ? (
                      <ChevronUp className="w-4 h-4 text-foreground" />
                    ) : (
                      <ChevronDown className="w-4 h-4" />
                    )}
                  </div>
                </button>

                {isOpen && (
                  <div className="px-4 pb-5 sm:px-5 sm:pb-6 pt-1 text-xs sm:text-sm text-muted-foreground leading-relaxed border-t border-border/40 animate-in fade-in duration-150">
                    {faq.answer}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}
