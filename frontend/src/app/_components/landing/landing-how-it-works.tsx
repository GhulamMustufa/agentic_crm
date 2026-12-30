'use client';

import * as React from 'react';
import { UploadCloud, Cpu, CheckCircle2, Sparkles } from 'lucide-react';
import { Badge } from '@/components/ui/badge';

const STEPS = [
  {
    step: '01',
    icon: UploadCloud,
    title: 'Upload your statement',
    description: 'PDF, CSV or photo. No typing rows by hand.',
    details: ['PDF up to 2,000 pages', 'Totals checked for you', 'Try a sample first if you like'],
  },
  {
    step: '02',
    icon: Cpu,
    title: 'We sort the rows',
    description: 'Names are cleaned, categories suggested, duplicates blocked.',
    details: ['Clean names', 'Suggested categories', 'Invoice matching'],
  },
  {
    step: '03',
    icon: CheckCircle2,
    title: 'You say yes or no',
    description: 'Check only unsure rows, one card at a time. Then see your profit report.',
    details: [
      'Repeated rows can be approved together',
      'It learns your choices',
      'Undo if you change your mind',
    ],
  },
];

export function LandingHowItWorks() {
  return (
    <section
      id="how-it-works"
      className="py-10 sm:py-12 bg-muted/20 border-y border-border/60 scroll-mt-20"
    >
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <div className="text-center max-w-3xl mx-auto mb-8">
          <Badge
            variant="outline"
            className="text-xs font-semibold border-primary/30 text-primary bg-primary/5 mb-3"
          >
            <Sparkles className="w-3 h-3 mr-1" />3 simple steps
          </Badge>
          <h2 className="text-2xl sm:text-4xl font-bold tracking-tight text-foreground">
            How it works
          </h2>
          <p className="mt-3 text-sm sm:text-base text-muted-foreground">
            Three simple steps. No accounting degree needed.
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-6 sm:gap-8 relative">
          {STEPS.map((s, index) => {
            const Icon = s.icon;
            return (
              <div
                key={s.step}
                className="relative rounded-2xl border border-border/80 bg-card p-6 sm:p-7 shadow-xs hover:border-primary/40 hover:shadow-md transition-all flex flex-col justify-between"
              >
                <div>
                  <div className="flex items-center justify-between mb-5">
                    <div className="p-3 rounded-xl bg-primary/10 text-primary">
                      <Icon className="w-6 h-6" />
                    </div>
                    <span
                      aria-hidden="true"
                      className="text-3xl font-extrabold font-mono text-muted-foreground/60"
                    >
                      {s.step}
                    </span>
                  </div>

                  <h3 className="text-lg sm:text-xl font-bold text-foreground mb-2">{s.title}</h3>
                  <p className="text-xs sm:text-sm text-muted-foreground leading-relaxed mb-6">
                    {s.description}
                  </p>
                </div>

                <div className="pt-4 border-t border-border/60 space-y-2">
                  {s.details.map((item) => (
                    <div key={item} className="flex items-center gap-2 text-xs text-foreground">
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                      <span>{item}</span>
                    </div>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}
