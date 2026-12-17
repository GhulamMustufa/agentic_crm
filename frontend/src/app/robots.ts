import type { MetadataRoute } from 'next';

export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: '*',
      allow: ['/', '/privacy', '/terms', '/contact', '/register', '/login'],
      disallow: [
        '/overview',
        '/banking',
        '/transactions',
        '/exceptions',
        '/invoices',
        '/reports',
        '/settings',
        '/setup',
      ],
    },
    sitemap: 'https://crm.ghulam-mustafa.com/sitemap.xml',
  };
}
