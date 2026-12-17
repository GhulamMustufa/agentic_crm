import type { Metadata } from 'next';
import Link from 'next/link';
import { InfoPage, InfoSection } from '../_components/info-page';

export const metadata: Metadata = {
  title: 'Privacy Policy — Agentic Business OS',
  description:
    'How Agentic Business OS handles your account details and uploaded bank statements during early access.',
  alternates: { canonical: '/privacy' },
};

export default function PrivacyPage() {
  return (
    <InfoPage
      title="Privacy Policy"
      intro="Agentic Business OS is in early access. This page explains, in plain words, what data the app holds and why. Last updated 17 December 2026."
    >
      <InfoSection heading="What we collect">
        <p>
          Your account details (name and email), your workspace details (company name and currency),
          and the bank statements you upload (PDF, CSV, PNG, JPG or WebP files), together with the
          transaction rows, categories and reports created from them.
        </p>
      </InfoSection>

      <InfoSection heading="Where statements are stored">
        <p>
          Uploaded statement files are kept in object storage. The rows extracted from them are kept
          in the app database, inside your workspace. Each workspace is isolated from other
          workspaces, so other users cannot see your statements or numbers.
        </p>
      </InfoSection>

      <InfoSection heading="AI processing">
        <p>
          To read a statement and suggest categories, the statement text or image may be sent to AI
          providers for processing. That is how rows are extracted and sorted. Only upload
          statements you are allowed to share for bookkeeping, and avoid uploading files that
          contain unrelated personal information.
        </p>
      </InfoSection>

      <InfoSection heading="How long we keep data">
        <p>
          We keep your account, workspace and statement data while your account exists, so your
          books stay available to you. If you ask us to delete your data, we will delete your
          workspace data and uploaded statements. Email{' '}
          <a
            href="mailto:ghulammustafa.mf@gmail.com"
            className="text-primary hover:underline underline-offset-4"
          >
            ghulammustafa.mf@gmail.com
          </a>{' '}
          from your account email address to request deletion.
        </p>
      </InfoSection>

      <InfoSection heading="What we do not do">
        <p>
          We do not sell your financial records. This is an early-access product, so features and
          providers may change; if how we handle data changes in an important way, we will update
          this page.
        </p>
      </InfoSection>

      <InfoSection heading="Contact">
        <p>
          Questions about privacy: see our{' '}
          <Link href="/contact" className="text-primary hover:underline underline-offset-4">
            contact page
          </Link>{' '}
          or email{' '}
          <a
            href="mailto:ghulammustafa.mf@gmail.com"
            className="text-primary hover:underline underline-offset-4"
          >
            ghulammustafa.mf@gmail.com
          </a>
          . See also our{' '}
          <Link href="/terms" className="text-primary hover:underline underline-offset-4">
            Terms of Service
          </Link>
          .
        </p>
      </InfoSection>
    </InfoPage>
  );
}
