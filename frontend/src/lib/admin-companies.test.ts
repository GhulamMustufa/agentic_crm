import { describe, expect, it } from 'vitest';
import {
  COMPANY_PAGE_SIZE,
  companyStats,
  filterCompanies,
  visibleCompanies,
  type AdminCompany,
} from './admin-companies';

const base = {
  currency: 'MYR',
  members: 1,
  statements: 1,
  rows: 10,
  invoices: 0,
};
const companies: AdminCompany[] = [
  {
    ...base,
    id: '1',
    name: 'Alpha Sdn Bhd',
    status: 'ACTIVE',
    ownerEmails: ['owner@alpha.my'],
    isTest: false,
    createdAt: '2026-12-20T00:00:00Z',
  },
  {
    ...base,
    id: '2',
    name: 'TEST Audit',
    status: 'ACTIVE',
    ownerEmails: ['a+agentic-test@gmail.com'],
    isTest: true,
    createdAt: '2026-12-22T00:00:00Z',
  },
  {
    ...base,
    id: '3',
    name: 'Beta Trading',
    status: 'SUSPENDED',
    ownerEmails: ['boss@beta.my'],
    isTest: false,
    createdAt: '2026-12-21T00:00:00Z',
  },
  {
    ...base,
    id: '4',
    name: 'Gamma',
    status: 'ACTIVE',
    ownerEmails: ['hi@gamma.my'],
    isTest: false,
    createdAt: '2026-12-23T00:00:00Z',
  },
];

describe('filterCompanies', () => {
  it('default REAL hides TEST, newest first', () => {
    expect(filterCompanies(companies, '', 'REAL').map((c) => c.id)).toEqual(['4', '3', '1']);
  });
  it('TEST filter shows only test', () => {
    expect(filterCompanies(companies, '', 'TEST').map((c) => c.id)).toEqual(['2']);
  });
  it('DISABLED filter shows suspended only', () => {
    expect(filterCompanies(companies, '', 'DISABLED').map((c) => c.id)).toEqual(['3']);
  });
  it('ALL shows everything newest first', () => {
    expect(filterCompanies(companies, '', 'ALL').map((c) => c.id)).toEqual(['4', '2', '3', '1']);
  });
  it('searches name and owner email case-insensitively', () => {
    expect(filterCompanies(companies, 'ALPHA', 'ALL').map((c) => c.id)).toEqual(['1']);
    expect(filterCompanies(companies, 'boss@', 'REAL').map((c) => c.id)).toEqual(['3']);
    expect(filterCompanies(companies, 'test audit', 'REAL')).toEqual([]);
  });
});

describe('companyStats', () => {
  it('counts total real test disabled statements', () => {
    expect(companyStats(companies)).toEqual({
      total: 4,
      real: 3,
      test: 1,
      disabled: 1,
      statements: 4,
    });
  });
  it('empty list is zeros', () => {
    expect(companyStats([])).toEqual({ total: 0, real: 0, test: 0, disabled: 0, statements: 0 });
  });
});

describe('visibleCompanies', () => {
  it('shows 10 first, rest on see more', () => {
    const many = Array.from({ length: 25 }, (_, i) => ({ id: String(i) }));
    expect(COMPANY_PAGE_SIZE).toBe(10);
    expect(visibleCompanies(many, false)).toHaveLength(10);
    expect(visibleCompanies(many, true)).toHaveLength(25);
  });
});
