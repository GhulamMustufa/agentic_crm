import type { Metadata } from 'next';
import Link from 'next/link';
import { InfoPage, InfoSection } from '../_components/info-page';

export const metadata: Metadata = {
  title: 'Terms of Service — Agentic Business OS',
  description: 'Plain-word terms for using Agentic Business OS during early access.',
  alternates: { canonical: '/terms' },
};

export default function TermsPage() {
  return (
    <InfoPage
      title="Terms of Service"
      intro="Agentic Business OS is in early access. These plain-word terms apply when you create an account and use the app. Last updated 17 December 2026."
    >
      <InfoSection heading="Early access">
        <p>
          The product is still being built. Features may change, be added or be removed, and the
          service may occasionally be unavailable. Plan prices shown on the site are planned prices:
          billing and trials are not enforced yet, and no card is charged when you sign up.
        </p>
      </InfoSection>

      <InfoSection heading="Your account and data">
        <p>
          Keep your login details to yourself. Only upload bank statements and business records you
          own or are allowed to process. You remain responsible for your records and for checking
          the results before using them for tax, accounting or business decisions.
        </p>
      </InfoSection>

      <InfoSection heading="AI suggestions need your review">
        <p>
          The app uses AI to read statements and suggest categories. Suggestions can be wrong. Items
          that need your OK are shown for review, and you should confirm categories and amounts
          before relying on reports. The app is a bookkeeping helper, not an accountant, tax adviser
          or auditor.
        </p>
      </InfoSection>

      <InfoSection heading="Acceptable use">
        <p>
          Do not use the service for anything unlawful, do not try to access another workspace, and
          do not upload files designed to harm the service or other users. We may suspend accounts
          that break these rules.
        </p>
      </InfoSection>

      <InfoSection heading="Ending use and deleting data">
        <p>
          You can stop using the service at any time. To ask us to delete your workspace data and
          uploaded statements, email{' '}
          <a
            href="mailto:ghulammustafa.mf@gmail.com"
            className="text-primary hover:underline underline-offset-4"
          >
            ghulammustafa.mf@gmail.com
          </a>{' '}
          from your account email address. How data is handled is described in our{' '}
          <Link href="/privacy" className="text-primary hover:underline underline-offset-4">
            Privacy Policy
          </Link>
          .
        </p>
      </InfoSection>

      <InfoSection heading="Contact">
        <p>
          Questions about these terms: see our{' '}
          <Link href="/contact" className="text-primary hover:underline underline-offset-4">
            contact page
          </Link>
          .
        </p>
      </InfoSection>
    </InfoPage>
  );
}
