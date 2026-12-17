import type { MetadataRoute } from 'next';

const BASE_URL = 'https://crm.ghulam-mustafa.com';

export default function sitemap(): MetadataRoute.Sitemap {
  return [
    { url: `${BASE_URL}/`, changeFrequency: 'weekly', priority: 1 },
    {
      url: `${BASE_URL}/ai-bookkeeping-from-bank-statements`,
      changeFrequency: 'monthly',
      priority: 0.9,
    },
    {
      url: `${BASE_URL}/bank-statement-to-profit-report`,
      changeFrequency: 'monthly',
      priority: 0.9,
    },
    {
      url: `${BASE_URL}/bookkeeping-for-small-business-malaysia`,
      changeFrequency: 'monthly',
      priority: 0.9,
    },
    { url: `${BASE_URL}/privacy`, changeFrequency: 'monthly', priority: 0.5 },
    { url: `${BASE_URL}/terms`, changeFrequency: 'monthly', priority: 0.5 },
    { url: `${BASE_URL}/contact`, changeFrequency: 'monthly', priority: 0.5 },
    { url: `${BASE_URL}/register`, changeFrequency: 'monthly', priority: 0.8 },
    { url: `${BASE_URL}/login`, changeFrequency: 'monthly', priority: 0.5 },
  ];
}
