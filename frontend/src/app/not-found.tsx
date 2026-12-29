import Link from 'next/link';

import { BrandLogo } from '@/components/brand/brand-logo';
import { Button } from '@/components/ui/button';

export default function NotFound() {
  return (
    <main className="mx-auto flex min-h-[70vh] w-full max-w-xl flex-col items-center justify-center gap-5 px-4 py-16 text-center">
      <BrandLogo size={48} />
      <p className="text-sm font-semibold text-muted-foreground">Agentic Business OS</p>
      <h1 className="text-3xl font-bold tracking-tight">We could not find this page</h1>
      <p className="text-sm text-muted-foreground">
        The link may be old or typed wrong. Your books are safe.
      </p>
      <div className="flex flex-wrap items-center justify-center gap-3">
        <Button asChild className="min-h-11">
          <Link href="/">Back to home</Link>
        </Button>
        <Button asChild variant="outline" className="min-h-11">
          <Link href="/demo">Try sample demo</Link>
        </Button>
      </div>
    </main>
  );
}
