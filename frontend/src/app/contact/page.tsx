import type { Metadata } from 'next';
import Link from 'next/link';
import { InfoPage, InfoSection } from '../_components/info-page';

export const metadata: Metadata = {
  title: 'Contact — Agentic Business OS',
  description: 'Contact Agentic Business OS support during early access.',
  alternates: { canonical: '/contact' },
};

export default function ContactPage() {
  return (
    <InfoPage
      title="Contact"
      intro="Agentic Business OS is in early access, and support is handled directly by email."
    >
      <InfoSection heading="Email support">
        <p>
          Email{' '}
          <a
            href="mailto:ghulammustafa.mf@gmail.com"
            className="text-primary hover:underline underline-offset-4"
          >
            ghulammustafa.mf@gmail.com
          </a>{' '}
          for help with your account, an upload that did not process, or a question about the
          product. If the question is about your workspace, email from your account email address so
          we can find it.
        </p>
      </InfoSection>

      <InfoSection heading="Delete my data">
        <p>
          To ask us to delete your workspace data and uploaded statements, email the same address
          from your account email address with the subject &ldquo;Delete my data&rdquo;. See the{' '}
          <Link href="/privacy" className="text-primary hover:underline underline-offset-4">
            Privacy Policy
          </Link>{' '}
          for what is stored and why.
        </p>
      </InfoSection>

      <InfoSection heading="Before you write">
        <p>
          Please do not email bank statements or passwords. Upload statements inside the app, and
          never share your password with anyone, including us.
        </p>
      </InfoSection>
    </InfoPage>
  );
}
