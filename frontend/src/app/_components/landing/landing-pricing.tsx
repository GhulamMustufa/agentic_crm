'use client';

import * as React from 'react';
import Link from 'next/link';
import { Check, ArrowRight, Sparkles } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';

export function LandingPricing() {
  const [pub, setPub] = React.useState({
    freeMonthlyLimit: 5,
    freeMaxPdfPages: 100,
    proPriceUsd: 19,
    firmPriceUsd: 49,
  });
  React.useEffect(() => {
    fetch(`${process.env.NEXT_PUBLIC_API_URL || ''}/public/settings`)
      .then((r) => r.json())
      .then((j) => {
        if (j?.data) setPub((p) => ({ ...p, ...j.data }));
      })
      .catch(() => {});
  }, []);

  const tiers = [
    {
      id: 'free',
      name: 'Free',
      badge: null,
      priceMonthly: 0,
      priceAnnual: 0,
      description: 'Try it with real monthly statements. No card needed.',
      features: [
        `${pub.freeMonthlyLimit} statements / month`,
        `Up to ${pub.freeMaxPdfPages} pages each`,
        'Upload PDF, CSV or photo statements',
        'Sample statement does not count',
        'Failed uploads do not count',
        'Sorted books and profit report',
      ],
      ctaText: 'Start free',
      popular: false,
    },
    {
      id: 'pro',
      name: 'Pro',
      badge: 'MOST POPULAR',
      priceMonthly: pub.proPriceUsd,
      priceAnnual: pub.proPriceUsd,
      description: 'For owners who want every statement sorted, including big files.',
      features: [
        'Unlimited statements',
        'Big files up to 2,000 pages',
        'Approve repeated rows together',
        'Match invoices to bank rows',
        'Reports you can share with your accountant',
      ],
      ctaText: 'Start early access',
      popular: true,
    },
    {
      id: 'firm',
      name: 'Firm',
      badge: 'FOR FIRMS & PROS',
      priceMonthly: pub.firmPriceUsd,
      priceAnnual: pub.firmPriceUsd,
      description: 'For bookkeepers and accounting firms with many clients.',
      features: [
        'Many client businesses',
        'Unlimited statements and big files',
        'Audit trail for reviewed entries',
        'Your own category list',
        'Help getting started',
      ],
      ctaText: 'Start early access',
      popular: false,
    },
  ];

  return (
    <section
      id="pricing"
      className="py-10 sm:py-12 bg-muted/20 border-y border-border/60 scroll-mt-20"
    >
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <div className="text-center max-w-3xl mx-auto mb-8">
          <Badge
            variant="outline"
            className="text-xs font-semibold border-primary/30 text-primary bg-primary/5 mb-3"
          >
            <Sparkles className="w-3 h-3 mr-1" />
            Simple, Transparent Pricing
          </Badge>
          <h2 className="text-2xl sm:text-4xl font-bold tracking-tight text-foreground">
            Simple planned pricing.
          </h2>
          <p className="mt-3 text-sm sm:text-base text-muted-foreground">
            Free now. No card. Founding price stays locked when billing opens.
          </p>
        </div>

        {/* Pricing Cards Grid */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 sm:gap-8 items-stretch max-w-7xl mx-auto">
          {tiers.map((tier) => {
            const price = tier.priceMonthly;

            return (
              <div
                key={tier.name}
                className={`relative rounded-3xl border p-7 sm:p-8 flex flex-col justify-between transition-all ${
                  tier.popular
                    ? 'border-primary shadow-xl bg-card ring-1 ring-primary/40 lg:-translate-y-2'
                    : 'border-border/80 bg-card shadow-xs hover:border-border'
                }`}
              >
                {tier.popular && (
                  <div className="absolute -top-3.5 left-1/2 -translate-x-1/2">
                    <span className="px-3 py-1 rounded-full text-xs font-bold tracking-wide uppercase bg-primary text-primary-foreground shadow-sm">
                      {tier.badge}
                    </span>
                  </div>
                )}

                <div>
                  <div className="flex justify-between items-start mb-2">
                    <h3 className="text-xl font-bold text-foreground">{tier.name}</h3>
                    {!tier.popular && tier.badge && (
                      <Badge
                        variant="outline"
                        className="text-xs font-semibold border-border px-2 py-0.5"
                      >
                        {tier.badge}
                      </Badge>
                    )}
                  </div>

                  <p className="text-xs text-muted-foreground mb-6 min-h-[36px]">
                    {tier.description}
                  </p>

                  <div className="flex items-baseline gap-1 mb-6">
                    <span className="text-4xl font-extrabold font-mono text-foreground">
                      ${price}
                    </span>
                    <span className="text-xs text-muted-foreground font-medium">/ month</span>
                  </div>

                  <div className="space-y-3 pt-6 border-t border-border/60 mb-8">
                    {tier.features.map((feature) => (
                      <div
                        key={feature}
                        className="flex items-start gap-2.5 text-xs text-foreground/90"
                      >
                        <div className="p-0.5 rounded-full bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5">
                          <Check className="w-3.5 h-3.5" />
                        </div>
                        <span>{feature}</span>
                      </div>
                    ))}
                  </div>
                </div>

                <div>
                  <Link href={`/register?plan=${tier.id}`}>
                    <Button
                      variant={tier.popular ? 'default' : 'outline'}
                      className="w-full h-11 text-xs sm:text-sm font-semibold shadow-xs gap-1.5 cursor-pointer"
                    >
                      <span>{tier.ctaText}</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </Button>
                  </Link>
                  <div className="text-xs text-muted-foreground text-center mt-2.5">
                    Early access free now • Founding price locked
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}
