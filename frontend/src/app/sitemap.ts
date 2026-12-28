import type { MetadataRoute } from 'next';

const BASE_URL = 'https://crm.ghulam-mustafa.com';
const UPDATED = new Date('2026-12-20');

export default function sitemap(): MetadataRoute.Sitemap {
  return [
    { url: `${BASE_URL}/`, lastModified: UPDATED, changeFrequency: 'weekly', priority: 1 },
    {
      url: `${BASE_URL}/ai-bookkeeping-from-bank-statements`,
      lastModified: UPDATED,
      changeFrequency: 'monthly',
      priority: 0.9,
    },
    {
      url: `${BASE_URL}/bank-statement-to-profit-report`,
      lastModified: UPDATED,
      changeFrequency: 'monthly',
      priority: 0.9,
    },
    {
      url: `${BASE_URL}/bookkeeping-for-small-business-malaysia`,
      lastModified: UPDATED,
      changeFrequency: 'monthly',
      priority: 0.9,
    },
    {
      url: `${BASE_URL}/demo`,
      lastModified: UPDATED,
      changeFrequency: 'monthly',
      priority: 0.9,
    },
    {
      url: `${BASE_URL}/register`,
      lastModified: UPDATED,
      changeFrequency: 'monthly',
      priority: 0.8,
    },
    {
      url: `${BASE_URL}/privacy`,
      lastModified: UPDATED,
      changeFrequency: 'monthly',
      priority: 0.5,
    },
    { url: `${BASE_URL}/terms`, lastModified: UPDATED, changeFrequency: 'monthly', priority: 0.5 },
    {
      url: `${BASE_URL}/contact`,
      lastModified: UPDATED,
      changeFrequency: 'monthly',
      priority: 0.5,
    },
  ];
}
