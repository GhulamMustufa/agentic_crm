'use client';

import * as React from 'react';
import Link from 'next/link';
import { ArrowRight, Sparkles, ShieldCheck, Heart } from 'lucide-react';
import { BrandLogo } from '@/components/brand/brand-logo';
import { Button } from '@/components/ui/button';
import { authStorage } from '@/lib/auth-storage';
import { ThemeToggle } from '@/components/shared/theme-toggle';

export function LandingFooter() {
  const [isLoggedIn, setIsLoggedIn] = React.useState(false);
  React.useEffect(() => { setIsLoggedIn(authStorage.isAuthenticated()); }, []);
  return (
    <footer className="bg-background border-t border-border/70">
      {/* High-Impact Closing CTA Banner */}
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 py-10">
        <div className="relative rounded-3xl bg-gradient-to-b from-primary/10 via-primary/5 to-transparent border border-primary/25 p-8 sm:p-12 text-center overflow-hidden">
          <div className="relative z-10 max-w-2xl mx-auto flex flex-col items-center">
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-primary bg-primary/10 px-3 py-1 rounded-full mb-4">
              <Sparkles className="w-3.5 h-3.5" />
              Early access
            </span>
            <h2 className="text-2xl sm:text-4xl font-extrabold tracking-tight text-foreground">
              Ready to sort your books faster?
            </h2>
            <p className="mt-4 text-sm sm:text-base text-muted-foreground leading-relaxed">
              Agentic Business OS is in early access. Upload a bank statement, review only the items
              that need your OK, and see your numbers sorted — no card charged today.
            </p>
            <div className="mt-8 flex flex-col sm:flex-row items-center gap-3 w-full sm:w-auto">
              {isLoggedIn ? (
                <Link href="/overview" className="w-full sm:w-auto">
                  <Button size="lg" className="w-full sm:w-auto h-12 px-8 font-semibold shadow-lg gap-2 cursor-pointer">
                    <span>Go to Dashboard</span>
                    <ArrowRight className="w-4 h-4" />
                  </Button>
                </Link>
              ) : (
                <>
                  <Link href="/register" className="w-full sm:w-auto">
                    <Button size="lg" className="w-full sm:w-auto h-12 px-8 font-semibold shadow-lg gap-2 cursor-pointer">
                      <span>Start early access</span>
                      <ArrowRight className="w-4 h-4" />
                    </Button>
                  </Link>
                  <Link href="/login" className="w-full sm:w-auto">
                    <Button variant="outline" size="lg" className="w-full sm:w-auto h-12 px-6 cursor-pointer">
                      Sign In to Account
                    </Button>
                  </Link>
                </>
              )}
            </div>
            <p className="mt-3 text-xs text-muted-foreground">
              No card charged today &nbsp;•&nbsp; Early access
            </p>
          </div>
        </div>

        {/* Links & Brand Bar */}
        <div className="mt-8 pt-6 border-t border-border/60 flex flex-col sm:flex-row items-center justify-between gap-6 text-xs text-muted-foreground">
          <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-center">
            <BrandLogo size={24} />
            <span className="font-bold text-sm text-foreground">Agentic Business OS</span>
            <span>© {new Date().getFullYear()} All rights reserved.</span>
          </div>

          <div className="flex flex-wrap items-center gap-6">
            <a href="#preview" className="inline-flex min-h-11 items-center hover:text-foreground transition-colors">
              Preview
            </a>
            <a href="#how-it-works" className="inline-flex min-h-11 items-center hover:text-foreground transition-colors">
              How It Works
            </a>
            <a href="#pricing" className="inline-flex min-h-11 items-center hover:text-foreground transition-colors">
              Pricing
            </a>
            <a href="#faq" className="inline-flex min-h-11 items-center hover:text-foreground transition-colors">
              FAQ
            </a>
            <Link href="/privacy" className="inline-flex min-h-11 items-center hover:text-foreground transition-colors">
              Privacy
            </Link>
            <Link href="/terms" className="inline-flex min-h-11 items-center hover:text-foreground transition-colors">
              Terms
            </Link>
            <Link href="/contact" className="inline-flex min-h-11 items-center hover:text-foreground transition-colors">
              Contact
            </Link>
            <Link
              href="/ai-bookkeeping-from-bank-statements"
              className="inline-flex min-h-11 items-center hover:text-foreground transition-colors"
            >
              AI Bookkeeping
            </Link>
            <Link
              href="/bank-statement-to-profit-report"
              className="inline-flex min-h-11 items-center hover:text-foreground transition-colors"
            >
              Profit Report
            </Link>
            <Link
              href="/bookkeeping-for-small-business-malaysia"
              className="inline-flex min-h-11 items-center hover:text-foreground transition-colors"
            >
              Malaysia Small Business
            </Link>
            <Link href={isLoggedIn ? '/overview' : '/login'} className="inline-flex min-h-11 items-center hover:text-foreground transition-colors font-medium">
              {isLoggedIn ? 'Dashboard' : 'Sign In'}
            </Link>
          </div>

          {/* Small phones: nav theme hides to save space, footer carries it.
              Wider screens use nav one — only one visible at a time. */}
          <div className="flex items-center gap-3 min-[420px]:hidden">
            <ThemeToggle />
          </div>
        </div>
      </div>
    </footer>
  );
}
