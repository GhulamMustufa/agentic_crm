import type { MetadataRoute } from 'next';

const DISALLOW = [
  '/overview',
  '/banking',
  '/transactions',
  '/exceptions',
  '/invoices',
  '/reports',
  '/settings',
  '/setup',
];
const AI_CRAWLERS = [
  'GPTBot',
  'ChatGPT-User',
  'OAI-SearchBot',
  'ClaudeBot',
  'Claude-User',
  'PerplexityBot',
  'Perplexity-User',
  'Google-Extended',
  'CCBot',
  'Applebot-Extended',
];

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      { userAgent: '*', allow: ['/'], disallow: DISALLOW },
      ...AI_CRAWLERS.map((userAgent) => ({ userAgent, allow: ['/'], disallow: DISALLOW })),
    ],
    sitemap: 'https://crm.ghulam-mustafa.com/sitemap.xml',
  };
}
