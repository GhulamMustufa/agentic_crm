export type AdminCompany = {
  id: string;
  name: string;
  status: string;
  currency: string;
  members: number;
  statements: number;
  rows: number;
  invoices: number;
  ownerEmails: string[];
  isTest: boolean;
  createdAt: string;
};

export type CompanyFilter = 'REAL' | 'TEST' | 'DISABLED' | 'ALL';

export const COMPANY_PAGE_SIZE = 10;

export function isDisabledCompany(c: Pick<AdminCompany, 'status'>): boolean {
  return c.status === 'SUSPENDED';
}

export function filterCompanies(
  companies: AdminCompany[],
  search: string,
  filter: CompanyFilter,
): AdminCompany[] {
  const q = search.trim().toLowerCase();
  return companies
    .filter((c) => {
      if (filter === 'REAL' && c.isTest) return false;
      if (filter === 'TEST' && !c.isTest) return false;
      if (filter === 'DISABLED' && !isDisabledCompany(c)) return false;
      if (!q) return true;
      return (
        c.name.toLowerCase().includes(q) ||
        c.ownerEmails.some((e) => e.toLowerCase().includes(q))
      );
    })
    .sort((a, b) => +new Date(b.createdAt) - +new Date(a.createdAt));
}

export function companyStats(companies: AdminCompany[]) {
  return {
    total: companies.length,
    real: companies.filter((c) => !c.isTest).length,
    test: companies.filter((c) => c.isTest).length,
    disabled: companies.filter(isDisabledCompany).length,
    statements: companies.reduce((sum, c) => sum + c.statements, 0),
  };
}

export function visibleCompanies<T>(companies: T[], showAll: boolean): T[] {
  return showAll ? companies : companies.slice(0, COMPANY_PAGE_SIZE);
}
