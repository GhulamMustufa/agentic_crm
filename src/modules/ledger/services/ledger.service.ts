import { randomUUID } from 'crypto';

import { Inject, Injectable } from '@nestjs/common';

import {
  ValidationError,
  NotFoundError,
  UnprocessableEntityError,
} from '../../../core/errors/app-error';
import { AuditService } from '../../audit/services/audit.service';
import { type AccountEntity, isDebitNormal } from '../domain/account.entity';
import {
  LEDGER_REPOSITORY_TOKEN,
  type ILedgerRepository,
} from '../domain/ledger.repository.interface';
import {
  type CreateAccountDto,
  type CreateJournalEntryDto,
  type ReverseJournalEntryDto,
  createAccountSchema,
  createJournalEntrySchema,
  reverseJournalEntrySchema,
} from '../dto/ledger.dto';

import type {
  TrialBalanceReport,
  TrialBalanceItem,
  ProfitAndLossReport,
  BalanceSheetReport,
  StatementLineItem,
} from '../domain/balance.entity';
import type { JournalEntryEntity } from '../domain/journal-entry.entity';
import type {
  AccountingPeriodEntity,
  FiscalYearEntity,
  AccountingPeriodStatus,
} from '../domain/period.entity';

@Injectable()
export class LedgerService {
  constructor(
    @Inject(LEDGER_REPOSITORY_TOKEN)
    private readonly ledgerRepo: ILedgerRepository,
    private readonly auditService: AuditService,
  ) {}

  /**
   * Seeds standard Chart of Accounts for a newly created organization.
   */
  async seedStandardChartOfAccounts(tenantId: string): Promise<AccountEntity[]> {
    const defaultAccounts = [
      {
        accountCode: '1010',
        name: 'Operating Checking Account',
        classification: 'ASSET' as const,
        subClassification: 'CASH',
        isSystemLocked: true,
      },
      {
        accountCode: '1200',
        name: 'Accounts Receivable',
        classification: 'ASSET' as const,
        subClassification: 'CURRENT_ASSET',
        isSystemLocked: true,
      },
      {
        accountCode: '1500',
        name: 'Inventory Asset',
        classification: 'ASSET' as const,
        subClassification: 'CURRENT_ASSET',
      },
      {
        accountCode: '2010',
        name: 'Accounts Payable',
        classification: 'LIABILITY' as const,
        subClassification: 'CURRENT_LIABILITY',
        isSystemLocked: true,
      },
      {
        accountCode: '2200',
        name: 'Sales Tax Payable',
        classification: 'LIABILITY' as const,
        subClassification: 'CURRENT_LIABILITY',
      },
      {
        accountCode: '3010',
        name: "Owner's Equity / Common Stock",
        classification: 'EQUITY' as const,
        subClassification: 'EQUITY',
      },
      {
        accountCode: '3999',
        name: "Owner's Equity Draw (Personal / Non-Business)",
        classification: 'EQUITY' as const,
        subClassification: 'EQUITY',
      },
      {
        accountCode: '3999',
        name: 'Retained Earnings',
        classification: 'EQUITY' as const,
        subClassification: 'EQUITY',
        isSystemLocked: true,
      },
      {
        accountCode: '4010',
        name: 'Sales Revenue',
        classification: 'REVENUE' as const,
        subClassification: 'OPERATING_REVENUE',
      },
      {
        accountCode: '5010',
        name: 'Cost of Goods Sold',
        classification: 'EXPENSE' as const,
        subClassification: 'DIRECT_COST',
      },
      {
        accountCode: '6010',
        name: 'General & Administrative Expense',
        classification: 'EXPENSE' as const,
        subClassification: 'OPERATING_EXPENSE',
      },
      {
        accountCode: '6030',
        name: 'Bank Fees & Charges',
        classification: 'EXPENSE' as const,
        subClassification: 'OPERATING_EXPENSE',
      },
      {
        accountCode: '6020',
        name: 'Payroll Expense',
        classification: 'EXPENSE' as const,
        subClassification: 'PAYROLL',
      },
    ];

    const created: AccountEntity[] = [];
    for (const acc of defaultAccounts) {
      const existing = await this.ledgerRepo.findAccountByCode(tenantId, acc.accountCode);
      if (!existing) {
        const item = await this.ledgerRepo.createAccount({
          tenantId,
          ...acc,
        });
        created.push(item);
      }
    }
    // A fresh workspace also needs months to record into and to pick in
    // reports. Without them, approving a statement row cannot post and
    // the profit report shows zero with an empty month list.
    await this.createFiscalYearAndPeriods(tenantId, new Date().getFullYear());
    return created;
  }

  async createAccount(tenantId: string, rawDto: CreateAccountDto): Promise<AccountEntity> {
    const parseResult = createAccountSchema.safeParse(rawDto);
    if (!parseResult.success) {
      throw new ValidationError(
        'Account validation failed',
        parseResult.error.errors.map((e) => ({ field: e.path.join('.'), message: e.message })),
      );
    }
    const dto = parseResult.data;

    if (dto.parentAccountId) {
      const parent = await this.ledgerRepo.findAccountById(tenantId, dto.parentAccountId);
      if (!parent) {
        throw new NotFoundError('Parent Account', dto.parentAccountId);
      }
    }

    return this.ledgerRepo.createAccount({
      tenantId,
      accountCode: dto.accountCode,
      name: dto.name,
      classification: dto.classification,
      subClassification: dto.subClassification,
      parentAccountId: dto.parentAccountId,
    });
  }

  async listAccounts(tenantId: string, activeOnly = false): Promise<AccountEntity[]> {
    return this.ledgerRepo.listAccounts(tenantId, activeOnly);
  }

  async findAccountByCode(tenantId: string, code: string): Promise<AccountEntity | null> {
    return this.ledgerRepo.findAccountByCode(tenantId, code);
  }

  async getAccountById(tenantId: string, id: string): Promise<AccountEntity | null> {
    return this.ledgerRepo.findAccountById(tenantId, id);
  }

  async ensureAccount(
    tenantId: string,
    accountCode: string,
    name: string,
    classification: 'ASSET' | 'LIABILITY' | 'EQUITY' | 'REVENUE' | 'EXPENSE',
    subClassification?: string,
  ): Promise<AccountEntity> {
    const existing = await this.findAccountByCode(tenantId, accountCode);
    if (existing) {
      return existing;
    }
    return this.createAccount(tenantId, {
      accountCode,
      name,
      classification,
      subClassification,
    });
  }

  /**
   * Initializes a Fiscal Year and 12 monthly accounting periods.
   */
  async createFiscalYearAndPeriods(
    tenantId: string,
    year: number,
  ): Promise<{ fiscalYear: FiscalYearEntity; periods: AccountingPeriodEntity[] }> {
    const yearLabel = `FY-${year}`;
    const startDate = `${year}-01-01`;
    const endDate = `${year}-12-31`;

    let fiscalYear = await this.ledgerRepo.findFiscalYearByLabel(tenantId, yearLabel);
    if (!fiscalYear) {
      fiscalYear = await this.ledgerRepo.createFiscalYear({
        tenantId,
        yearLabel,
        startDate,
        endDate,
        isClosed: false,
      });
    } else {
      const existingPeriods = await this.ledgerRepo.listPeriods(tenantId, fiscalYear.id);
      if (existingPeriods.length > 0) {
        return { fiscalYear, periods: existingPeriods };
      }
    }

    const periods: AccountingPeriodEntity[] = [];
    const monthDays = [
      31,
      year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : 28,
      31,
      30,
      31,
      30,
      31,
      31,
      30,
      31,
      30,
      31,
    ];
    const monthNames = [
      'January',
      'February',
      'March',
      'April',
      'May',
      'June',
      'July',
      'August',
      'September',
      'October',
      'November',
      'December',
    ];

    for (let m = 0; m < 12; m++) {
      const periodNum = m + 1;
      const mm = String(periodNum).padStart(2, '0');
      const pStart = `${year}-${mm}-01`;
      const pEnd = `${year}-${mm}-${String(monthDays[m]).padStart(2, '0')}`;

      const period = await this.ledgerRepo.createPeriod({
        tenantId,
        fiscalYearId: fiscalYear.id,
        periodNumber: periodNum,
        periodName: `${monthNames[m]} ${year}`,
        startDate: pStart,
        endDate: pEnd,
        status: 'OPEN',
      });
      periods.push(period);
    }

    return { fiscalYear, periods };
  }

  async listPeriods(tenantId: string, fiscalYearId?: string): Promise<AccountingPeriodEntity[]> {
    return this.ledgerRepo.listPeriods(tenantId, fiscalYearId);
  }

  /**
   * Period covering a date. If the workspace has no fiscal year for that
   * date yet (fresh setup, or a statement from another year), create that
   * year's 12 open months first. An existing CLOSED/LOCKED period is
   * returned as-is, so period locking still blocks posting.
   */
  async getPeriodByDate(tenantId: string, date: string): Promise<AccountingPeriodEntity | null> {
    const existing = await this.ledgerRepo.findPeriodByDate(tenantId, date);
    if (existing) {
      return existing;
    }
    const year = Number(date.slice(0, 4));
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isInteger(year)) {
      return null;
    }
    try {
      await this.createFiscalYearAndPeriods(tenantId, year);
    } catch {
      // A parallel request may have created the year first; re-read below.
    }
    return this.ledgerRepo.findPeriodByDate(tenantId, date);
  }

  /**
   * Which month a report shows when the user did not pick one: the
   * current month if it has recorded money, otherwise the latest month
   * that has recorded money, otherwise the current month (zero report).
   * This stops a December visit hiding November statement rows.
   */
  private async resolveReportPeriod(
    tenantId: string,
    periodId?: string,
  ): Promise<AccountingPeriodEntity | null> {
    if (periodId) {
      return this.ledgerRepo.findPeriodById(tenantId, periodId);
    }
    const periods = (await this.ledgerRepo.listPeriods(tenantId)).sort((a, b) =>
      b.startDate.localeCompare(a.startDate),
    );
    const today = new Date().toISOString().slice(0, 10);
    const current = periods.find((p) => today >= p.startDate && today <= p.endDate) ?? null;
    const ordered = current ? [current, ...periods.filter((p) => p.id !== current.id)] : periods;
    for (const period of ordered) {
      const balances = await this.ledgerRepo.listBalancesForPeriod(tenantId, period.id);
      if (balances.some((b) => b.totalDebitCents !== 0n || b.totalCreditCents !== 0n)) {
        return period;
      }
    }
    return current;
  }

  async closeAccountingPeriod(
    tenantId: string,
    userId: string,
    periodId: string,
  ): Promise<AccountingPeriodEntity> {
    const period = await this.ledgerRepo.findPeriodById(tenantId, periodId);
    if (!period) {
      throw new NotFoundError('Accounting Period', periodId);
    }
    return this.ledgerRepo.updatePeriodStatus(tenantId, periodId, 'CLOSED', userId);
  }

  async updatePeriodStatus(
    tenantId: string,
    userId: string,
    periodId: string,
    status: AccountingPeriodStatus,
  ): Promise<AccountingPeriodEntity> {
    const period = await this.ledgerRepo.findPeriodById(tenantId, periodId);
    if (!period) {
      throw new NotFoundError('Accounting Period', periodId);
    }
    const updated = await this.ledgerRepo.updatePeriodStatus(
      tenantId,
      periodId,
      status,
      status !== 'OPEN' ? userId : undefined,
    );
    await this.auditService.recordEvent({
      tenantId,
      action: status === 'OPEN' ? 'PERIOD_REOPENED' : 'PERIOD_CLOSED',
      entityType: 'ACCOUNTING_PERIOD',
      entityId: periodId,
      actorId: userId,
      actorType: 'USER',
      previousState: { status: period.status },
      newState: { status, periodName: period.periodName },
    });
    return updated;
  }

  /**
   * Posts an authoritative double-entry Journal Entry to the General Ledger.
   * Deterministically validates accounting invariants: sum(Debits) === sum(Credits).
   */
  async postJournalEntry(
    tenantId: string,
    userId: string,
    rawDto: CreateJournalEntryDto,
    agentId?: string,
  ): Promise<JournalEntryEntity> {
    const parseResult = createJournalEntrySchema.safeParse(rawDto);
    if (!parseResult.success) {
      throw new ValidationError(
        'Journal Entry validation failed',
        parseResult.error.errors.map((e) => ({ field: e.path.join('.'), message: e.message })),
      );
    }
    const dto = parseResult.data;

    // 1. Validate accounting period
    const period = await this.getPeriodByDate(tenantId, dto.entryDate);
    if (!period) {
      throw new NotFoundError(
        'Accounting Period',
        `No open fiscal period found covering entry date '${dto.entryDate}'`,
      );
    }

    if (period.status !== 'OPEN') {
      throw new UnprocessableEntityError(
        `Accounting period '${period.periodName}' is ${period.status}. Transactions cannot be posted to closed/locked periods.`,
      );
    }

    // 2. Validate all accounts exist and belong to tenant
    const accountMap = new Map<string, AccountEntity>();
    for (const line of dto.lines) {
      if (!accountMap.has(line.accountId)) {
        const account = await this.ledgerRepo.findAccountById(tenantId, line.accountId);
        if (!account) {
          throw new NotFoundError('Account', line.accountId);
        }
        if (!account.isActive) {
          throw new UnprocessableEntityError(
            `Account '${account.accountCode} - ${account.name}' is inactive.`,
          );
        }
        accountMap.set(line.accountId, account);
      }
    }

    // 3. Compute totals and generate entry number
    const totalDebits = dto.lines.reduce((sum, l) => sum + l.debitCents, 0n);
    const totalCredits = dto.lines.reduce((sum, l) => sum + l.creditCents, 0n);

    const count = (await this.countEntries(tenantId)) + 1;
    const entryNumber = `JE-${dto.entryDate.replace(/-/g, '')}-${String(count).padStart(5, '0')}`;

    // 4. Persist Journal Entry and Lines
    const entry = await this.ledgerRepo.createEntry({
      tenantId,
      accountingPeriodId: period.id,
      entryNumber,
      entryDate: dto.entryDate,
      description: dto.description,
      status: 'POSTED',
      sourceType: dto.sourceType,
      sourceId: dto.sourceId,
      totalDebitCents: totalDebits,
      totalCreditCents: totalCredits,
      createdByUserId: userId,
      createdByAgentId: agentId,
      postedAt: new Date(),
      lines: dto.lines.map((line, idx) => ({
        accountId: line.accountId,
        lineNumber: idx + 1,
        debitCents: line.debitCents,
        creditCents: line.creditCents,
        memo: line.memo,
      })),
    });

    // 5. Update Monthly Rollup Balances
    await this.applyLinesToBalances(tenantId, period.id, entry.lines, accountMap, false);

    // 6. Record Audit Event
    await this.auditService.recordEvent({
      tenantId,
      action: 'JOURNAL_ENTRY_POSTED',
      entityType: 'JOURNAL_ENTRY',
      entityId: entry.id,
      actorType: agentId ? 'AI_AGENT' : 'USER',
      actorId: agentId || userId,
      newState: {
        entryNumber: entry.entryNumber,
        totalDebitCents: entry.totalDebitCents.toString(),
        totalCreditCents: entry.totalCreditCents.toString(),
        lineCount: entry.lines.length,
      },
    });

    return entry;
  }

  /**
   * Reverses a previously posted Journal Entry with an immutable inverse entry.
   */
  async reverseJournalEntry(
    tenantId: string,
    userId: string,
    entryId: string,
    rawDto: ReverseJournalEntryDto,
  ): Promise<JournalEntryEntity> {
    const parseResult = reverseJournalEntrySchema.safeParse(rawDto);
    if (!parseResult.success) {
      throw new ValidationError(
        'Reversal validation failed',
        parseResult.error.errors.map((e) => ({ field: e.path.join('.'), message: e.message })),
      );
    }
    const dto = parseResult.data;

    const original = await this.ledgerRepo.findEntryById(tenantId, entryId);
    if (!original) {
      throw new NotFoundError('Journal Entry', entryId);
    }

    if (original.status !== 'POSTED') {
      throw new UnprocessableEntityError(
        `Cannot reverse journal entry with status '${original.status}'. Only POSTED entries can be reversed.`,
      );
    }

    const reversalDate = dto.reversalDate || (new Date().toISOString().split('T')[0] ?? '');
    const period = await this.getPeriodByDate(tenantId, reversalDate);
    if (!period || period.status !== 'OPEN') {
      throw new UnprocessableEntityError('No open accounting period available for reversal date');
    }

    // 1. Invert lines: swap debits and credits
    const invertedLines = original.lines.map((l) => ({
      accountId: l.accountId,
      debitCents: l.creditCents,
      creditCents: l.debitCents,
      memo: `Reversal of ${original.entryNumber}: ${dto.reason}`,
    }));

    // 2. Post reversing entry
    const count = (await this.countEntries(tenantId)) + 1;
    const entryNumber = `REV-${original.entryNumber}-${String(count).padStart(3, '0')}`;

    const reversingEntry = await this.ledgerRepo.createEntry({
      tenantId,
      accountingPeriodId: period.id,
      entryNumber,
      entryDate: reversalDate,
      description: `Reversal of ${original.entryNumber}: ${dto.reason}`,
      status: 'POSTED',
      sourceType: original.sourceType,
      sourceId: original.sourceId,
      reversesEntryId: original.id,
      totalDebitCents: original.totalCreditCents,
      totalCreditCents: original.totalDebitCents,
      createdByUserId: userId,
      postedAt: new Date(),
      lines: invertedLines.map((line, idx) => ({
        accountId: line.accountId,
        lineNumber: idx + 1,
        debitCents: line.debitCents,
        creditCents: line.creditCents,
        memo: line.memo,
      })),
    });

    // 3. Mark original entry as REVERSED
    await this.ledgerRepo.updateEntryStatus(tenantId, original.id, 'REVERSED', reversingEntry.id);

    // 4. Update balances with reversal lines
    const accountMap = new Map<string, AccountEntity>();
    for (const line of reversingEntry.lines) {
      if (!accountMap.has(line.accountId)) {
        const account = await this.ledgerRepo.findAccountById(tenantId, line.accountId);
        if (account) {
          accountMap.set(line.accountId, account);
        }
      }
    }
    await this.applyLinesToBalances(tenantId, period.id, reversingEntry.lines, accountMap, false);

    // 5. Audit Event
    await this.auditService.recordEvent({
      tenantId,
      action: 'JOURNAL_ENTRY_REVERSED',
      entityType: 'JOURNAL_ENTRY',
      entityId: original.id,
      actorType: 'USER',
      actorId: userId,
      previousState: { status: 'POSTED' },
      newState: { status: 'REVERSED', reversingEntryId: reversingEntry.id },
    });

    return reversingEntry;
  }

  private async countEntries(tenantId: string): Promise<number> {
    // Count query only. Loading every entry + line per row made bulk
    // approve crawl once a workspace had thousands of entries.
    if (this.ledgerRepo.countEntries) {
      return this.ledgerRepo.countEntries(tenantId);
    }
    return (await this.ledgerRepo.listEntries(tenantId)).length;
  }

  /**
   * Fast bulk post (23 Dec 2026): validate accounts/periods once,
   * insert all entries+lines in bulk, update each account+month
   * balance once, one audit event. Rows stay separate entries.
   */
  async postJournalEntries(
    tenantId: string,
    userId: string,
    rawDtos: CreateJournalEntryDto[],
  ): Promise<JournalEntryEntity[]> {
    if (rawDtos.length === 0) {
      return [];
    }
    const dtos = rawDtos.map((raw) => {
      const parsed = createJournalEntrySchema.safeParse(raw);
      if (!parsed.success) {
        throw new ValidationError(
          'Journal Entry validation failed',
          parsed.error.errors.map((e) => ({ field: e.path.join('.'), message: e.message })),
        );
      }
      return parsed.data;
    });

    const accounts = await this.ledgerRepo.listAccounts(tenantId);
    const accountMap = new Map(accounts.map((a) => [a.id, a]));
    for (const dto of dtos) {
      for (const line of dto.lines) {
        const account = accountMap.get(line.accountId);
        if (!account) {
          throw new NotFoundError('Account', line.accountId);
        }
        if (!account.isActive) {
          throw new UnprocessableEntityError(
            `Account '${account.accountCode} - ${account.name}' is inactive.`,
          );
        }
      }
    }

    // Period per distinct date, creating missing years once.
    const periodByDate = new Map<string, AccountingPeriodEntity>();
    for (const date of new Set(dtos.map((d) => d.entryDate))) {
      const period = await this.getPeriodByDate(tenantId, date);
      if (!period) {
        throw new NotFoundError(
          'Accounting Period',
          `No open fiscal period found covering entry date '${date}'`,
        );
      }
      if (period.status !== 'OPEN') {
        throw new UnprocessableEntityError(
          `Accounting period '${period.periodName}' is ${period.status}. Transactions cannot be posted to closed/locked periods.`,
        );
      }
      periodByDate.set(date, period);
    }

    const baseCount = await this.countEntries(tenantId);
    const batchTag = randomUUID().slice(0, 8);
    const inputs = dtos.map((dto, idx) => ({
      id: randomUUID(),
      tenantId,
      accountingPeriodId: periodByDate.get(dto.entryDate)!.id,
      entryNumber: `JE-${dto.entryDate.replace(/-/g, '')}-${String(baseCount + idx + 1).padStart(5, '0')}-${batchTag}`,
      entryDate: dto.entryDate,
      description: dto.description,
      status: 'POSTED' as const,
      sourceType: dto.sourceType,
      sourceId: dto.sourceId,
      totalDebitCents: dto.lines.reduce((sum, l) => sum + l.debitCents, 0n),
      totalCreditCents: dto.lines.reduce((sum, l) => sum + l.creditCents, 0n),
      createdByUserId: userId,
      postedAt: new Date(),
      lines: dto.lines.map((line, lineIdx) => ({
        accountId: line.accountId,
        lineNumber: lineIdx + 1,
        debitCents: line.debitCents,
        creditCents: line.creditCents,
        memo: line.memo,
      })),
    }));

    const entries = this.ledgerRepo.createEntries
      ? await this.ledgerRepo.createEntries(inputs)
      : await Promise.all(inputs.map((input) => this.ledgerRepo.createEntry(input)));

    await this.applyBulkLinesToBalances(
      tenantId,
      entries.map((entry) => ({ periodId: entry.accountingPeriodId, lines: entry.lines })),
      accountMap,
    );

    await this.auditService.recordEvent({
      tenantId,
      action: 'JOURNAL_ENTRIES_POSTED_BULK',
      entityType: 'JOURNAL_ENTRY',
      entityId: entries[0]!.id,
      actorType: 'USER',
      actorId: userId,
      newState: { entryCount: entries.length, batchTag },
    });
    return entries;
  }

  /** Fast bulk reverse for Undo: same bulk shape as postJournalEntries. */
  async reverseJournalEntries(
    tenantId: string,
    userId: string,
    items: Array<{ entryId: string; reason: string; reversalDate?: string }>,
  ): Promise<JournalEntryEntity[]> {
    if (items.length === 0) {
      return [];
    }
    const originals = this.ledgerRepo.findEntriesByIds
      ? await this.ledgerRepo.findEntriesByIds(
          tenantId,
          items.map((i) => i.entryId),
        )
      : (
          await Promise.all(items.map((i) => this.ledgerRepo.findEntryById(tenantId, i.entryId)))
        ).filter((e): e is JournalEntryEntity => !!e);
    const byId = new Map(originals.map((e) => [e.id, e]));
    const toReverse = items.filter((i) => byId.get(i.entryId)?.status === 'POSTED');
    if (toReverse.length === 0) {
      return [];
    }

    const accounts = await this.ledgerRepo.listAccounts(tenantId);
    const accountMap = new Map(accounts.map((a) => [a.id, a]));
    const periodByDate = new Map<string, AccountingPeriodEntity>();
    for (const item of toReverse) {
      const date = item.reversalDate || (new Date().toISOString().split('T')[0] ?? '');
      if (!periodByDate.has(date)) {
        const period = await this.getPeriodByDate(tenantId, date);
        if (!period || period.status !== 'OPEN') {
          throw new UnprocessableEntityError(
            'No open accounting period available for reversal date',
          );
        }
        periodByDate.set(date, period);
      }
    }

    const baseCount = await this.countEntries(tenantId);
    const batchTag = randomUUID().slice(0, 8);
    const inputs = toReverse.map((item, idx) => {
      const original = byId.get(item.entryId)!;
      const reversalDate = item.reversalDate || (new Date().toISOString().split('T')[0] ?? '');
      return {
        id: randomUUID(),
        tenantId,
        accountingPeriodId: periodByDate.get(reversalDate)!.id,
        entryNumber: `REV-${original.entryNumber}-${String(baseCount + idx + 1).padStart(3, '0')}-${batchTag}`,
        entryDate: reversalDate,
        description: `Reversal of ${original.entryNumber}: ${item.reason}`,
        status: 'POSTED' as const,
        sourceType: original.sourceType,
        sourceId: original.sourceId,
        reversesEntryId: original.id,
        totalDebitCents: original.totalCreditCents,
        totalCreditCents: original.totalDebitCents,
        createdByUserId: userId,
        postedAt: new Date(),
        lines: original.lines.map((l, lineIdx) => ({
          accountId: l.accountId,
          lineNumber: lineIdx + 1,
          debitCents: l.creditCents,
          creditCents: l.debitCents,
          memo: `Reversal of ${original.entryNumber}: ${item.reason}`,
        })),
      };
    });

    const reversing = this.ledgerRepo.createEntries
      ? await this.ledgerRepo.createEntries(inputs)
      : await Promise.all(inputs.map((input) => this.ledgerRepo.createEntry(input)));

    const reversedByById: Record<string, string> = {};
    toReverse.forEach((item, idx) => {
      reversedByById[item.entryId] = inputs[idx]!.id;
    });
    if (this.ledgerRepo.updateEntryStatuses) {
      await this.ledgerRepo.updateEntryStatuses(
        tenantId,
        toReverse.map((i) => i.entryId),
        'REVERSED',
        reversedByById,
      );
    } else {
      for (const item of toReverse) {
        await this.ledgerRepo.updateEntryStatus(
          tenantId,
          item.entryId,
          'REVERSED',
          reversedByById[item.entryId],
        );
      }
    }

    await this.applyBulkLinesToBalances(
      tenantId,
      reversing.map((entry) => ({ periodId: entry.accountingPeriodId, lines: entry.lines })),
      accountMap,
    );

    await this.auditService.recordEvent({
      tenantId,
      action: 'JOURNAL_ENTRIES_REVERSED_BULK',
      entityType: 'JOURNAL_ENTRY',
      entityId: toReverse[0]!.entryId,
      actorType: 'USER',
      actorId: userId,
      newState: { entryCount: reversing.length, batchTag },
    });
    return reversing;
  }

  /** Aggregate all lines first, then one balance write per account+month. */
  private async applyBulkLinesToBalances(
    tenantId: string,
    groups: Array<{
      periodId: string;
      lines: Array<{ accountId: string; debitCents: bigint; creditCents: bigint }>;
    }>,
    accountMap: Map<string, AccountEntity>,
  ): Promise<void> {
    const totals = new Map<
      string,
      { periodId: string; accountId: string; debit: bigint; credit: bigint }
    >();
    for (const group of groups) {
      for (const line of group.lines) {
        const key = `${group.periodId}:${line.accountId}`;
        const existing = totals.get(key) ?? {
          periodId: group.periodId,
          accountId: line.accountId,
          debit: 0n,
          credit: 0n,
        };
        existing.debit += line.debitCents;
        existing.credit += line.creditCents;
        totals.set(key, existing);
      }
    }
    const periodIds = [...new Set([...totals.values()].map((t) => t.periodId))];
    const existingByKey = new Map<
      string,
      { openingBalanceCents: bigint; totalDebitCents: bigint; totalCreditCents: bigint }
    >();
    for (const periodId of periodIds) {
      const balances = await this.ledgerRepo.listBalancesForPeriod(tenantId, periodId);
      for (const b of balances) {
        existingByKey.set(`${periodId}:${b.accountId}`, b);
      }
    }
    for (const total of totals.values()) {
      const account = accountMap.get(total.accountId);
      if (!account) {
        continue;
      }
      const existing = existingByKey.get(`${total.periodId}:${total.accountId}`);
      const openingBalance = existing?.openingBalanceCents || 0n;
      const totalDebits = (existing?.totalDebitCents || 0n) + total.debit;
      const totalCredits = (existing?.totalCreditCents || 0n) + total.credit;
      const closingBalance = isDebitNormal(account.classification)
        ? openingBalance + totalDebits - totalCredits
        : openingBalance + totalCredits - totalDebits;
      await this.ledgerRepo.upsertBalance({
        tenantId,
        accountId: total.accountId,
        accountingPeriodId: total.periodId,
        openingBalanceCents: openingBalance,
        totalDebitCents: totalDebits,
        totalCreditCents: totalCredits,
        closingBalanceCents: closingBalance,
      });
    }
  }

  private async applyLinesToBalances(
    tenantId: string,
    periodId: string,
    lines: Array<{ accountId: string; debitCents: bigint; creditCents: bigint }>,
    accountMap: Map<string, AccountEntity>,
    isNegating: boolean,
  ): Promise<void> {
    for (const line of lines) {
      const account = accountMap.get(line.accountId);
      if (!account) {
        continue;
      }

      const existingBalance = await this.ledgerRepo.findBalance(tenantId, line.accountId, periodId);
      const openingBalance = existingBalance?.openingBalanceCents || 0n;
      let totalDebits = existingBalance?.totalDebitCents || 0n;
      let totalCredits = existingBalance?.totalCreditCents || 0n;

      const dr = isNegating ? -line.debitCents : line.debitCents;
      const cr = isNegating ? -line.creditCents : line.creditCents;

      totalDebits += dr;
      totalCredits += cr;

      // Normal balance calculation
      let closingBalance: bigint;
      if (isDebitNormal(account.classification)) {
        closingBalance = openingBalance + totalDebits - totalCredits;
      } else {
        closingBalance = openingBalance + totalCredits - totalDebits;
      }

      await this.ledgerRepo.upsertBalance({
        tenantId,
        accountId: line.accountId,
        accountingPeriodId: periodId,
        openingBalanceCents: openingBalance,
        totalDebitCents: totalDebits,
        totalCreditCents: totalCredits,
        closingBalanceCents: closingBalance,
      });
    }
  }

  // ---------------------------------------------------------------------------
  // Financial Statements Engine
  // ---------------------------------------------------------------------------

  /**
   * Generates a Trial Balance report for an accounting period.
   * Invariant: Total Debits must equal Total Credits.
   */
  async getTrialBalance(tenantId: string, periodId?: string): Promise<TrialBalanceReport> {
    const period = await this.resolveReportPeriod(tenantId, periodId);
    const targetPeriodId = period?.id;
    if (!targetPeriodId || !period) {
      return {
        tenantId,
        periodId: periodId ?? '',
        items: [],
        totalDebitCents: 0n,
        totalCreditCents: 0n,
        isBalanced: true,
      };
    }

    const accounts = await this.ledgerRepo.listAccounts(tenantId);
    const balances = await this.ledgerRepo.listBalancesForPeriod(tenantId, targetPeriodId);
    const balanceMap = new Map(balances.map((b) => [b.accountId, b]));

    const items: TrialBalanceItem[] = [];
    let totalDebitSum = 0n;
    let totalCreditSum = 0n;

    for (const acc of accounts) {
      const bal = balanceMap.get(acc.id);
      const net = bal?.closingBalanceCents || 0n;

      if (net === 0n && !bal) {
        continue;
      }

      let drBalance = 0n;
      let crBalance = 0n;

      if (isDebitNormal(acc.classification)) {
        if (net >= 0n) {
          drBalance = net;
        } else {
          crBalance = -net;
        }
      } else {
        if (net >= 0n) {
          crBalance = net;
        } else {
          drBalance = -net;
        }
      }

      items.push({
        accountId: acc.id,
        accountCode: acc.accountCode,
        accountName: acc.name,
        classification: acc.classification,
        debitBalanceCents: drBalance,
        creditBalanceCents: crBalance,
      });

      totalDebitSum += drBalance;
      totalCreditSum += crBalance;
    }

    const baseCurrency = await this.ledgerRepo.getTenantBaseCurrency(tenantId);

    return {
      tenantId,
      periodId: targetPeriodId,
      periodName: period.periodName,
      baseCurrency,
      items,
      totalDebitCents: totalDebitSum,
      totalCreditCents: totalCreditSum,
      isBalanced: totalDebitSum === totalCreditSum,
    };
  }

  /**
   * Generates a Profit & Loss (Income Statement) report.
   * Net Income = Total Revenues - Total Expenses.
   */
  async getProfitAndLoss(tenantId: string, periodId?: string): Promise<ProfitAndLossReport> {
    const period = await this.resolveReportPeriod(tenantId, periodId);
    const targetPeriodId = period?.id;
    if (!targetPeriodId || !period) {
      return {
        tenantId,
        periodId: periodId ?? '',
        revenues: [],
        expenses: [],
        totalRevenueCents: 0n,
        totalExpenseCents: 0n,
        netIncomeCents: 0n,
      };
    }

    const accounts = await this.ledgerRepo.listAccounts(tenantId);
    const balances = await this.ledgerRepo.listBalancesForPeriod(tenantId, targetPeriodId);
    const balanceMap = new Map(balances.map((b) => [b.accountId, b]));

    const revenues: StatementLineItem[] = [];
    const expenses: StatementLineItem[] = [];

    let totalRevenue = 0n;
    let totalExpense = 0n;

    for (const acc of accounts) {
      const bal = balanceMap.get(acc.id);
      const amount = bal?.closingBalanceCents || 0n;

      if (acc.classification === 'REVENUE') {
        revenues.push({
          accountId: acc.id,
          accountCode: acc.accountCode,
          accountName: acc.name,
          amountCents: amount,
        });
        totalRevenue += amount;
      } else if (acc.classification === 'EXPENSE') {
        expenses.push({
          accountId: acc.id,
          accountCode: acc.accountCode,
          accountName: acc.name,
          amountCents: amount,
        });
        totalExpense += amount;
      }
    }

    const baseCurrency = await this.ledgerRepo.getTenantBaseCurrency(tenantId);

    return {
      tenantId,
      periodId: targetPeriodId,
      periodName: period.periodName,
      baseCurrency,
      revenues,
      expenses,
      totalRevenueCents: totalRevenue,
      totalExpenseCents: totalExpense,
      netIncomeCents: totalRevenue - totalExpense,
    };
  }

  /**
   * Generates a Balance Sheet as of a specified accounting period.
   * Invariant: Assets === Liabilities + Equity + Net Income.
   */
  async getBalanceSheet(tenantId: string, asOfPeriodId?: string): Promise<BalanceSheetReport> {
    const period = await this.resolveReportPeriod(tenantId, asOfPeriodId);
    const targetPeriodId = period?.id;
    if (!targetPeriodId || !period) {
      return {
        tenantId,
        asOfPeriodId: asOfPeriodId ?? '',
        assets: [],
        liabilities: [],
        equity: [],
        totalAssetsCents: 0n,
        totalLiabilitiesCents: 0n,
        totalEquityCents: 0n,
        retainedEarningsCents: 0n,
        isBalanced: true,
      };
    }

    const accounts = await this.ledgerRepo.listAccounts(tenantId);
    const balances = await this.ledgerRepo.listBalancesForPeriod(tenantId, targetPeriodId);
    const balanceMap = new Map(balances.map((b) => [b.accountId, b]));

    const assets: StatementLineItem[] = [];
    const liabilities: StatementLineItem[] = [];
    const equity: StatementLineItem[] = [];

    let totalAssets = 0n;
    let totalLiabilities = 0n;
    let totalEquity = 0n;

    for (const acc of accounts) {
      const bal = balanceMap.get(acc.id);
      const amount = bal?.closingBalanceCents || 0n;

      if (acc.classification === 'ASSET') {
        assets.push({
          accountId: acc.id,
          accountCode: acc.accountCode,
          accountName: acc.name,
          amountCents: amount,
        });
        totalAssets += amount;
      } else if (acc.classification === 'LIABILITY') {
        liabilities.push({
          accountId: acc.id,
          accountCode: acc.accountCode,
          accountName: acc.name,
          amountCents: amount,
        });
        totalLiabilities += amount;
      } else if (acc.classification === 'EQUITY' && acc.accountCode !== '3999') {
        equity.push({
          accountId: acc.id,
          accountCode: acc.accountCode,
          accountName: acc.name,
          amountCents: amount,
        });
        totalEquity += amount;
      }
    }

    // Compute Net Income for current period to reflect in retained earnings
    const pnl = await this.getProfitAndLoss(tenantId, targetPeriodId);
    const retainedAccount = accounts.find((a) => a.accountCode === '3999');
    const retainedBalance = retainedAccount
      ? balanceMap.get(retainedAccount.id)?.closingBalanceCents || 0n
      : 0n;
    // Retained = prior retained balance + current net income, shown once.
    const retainedEarningsCents = retainedBalance + pnl.netIncomeCents;
    if (retainedEarningsCents !== 0n) {
      equity.push({
        accountId: retainedAccount?.id || 'retained-earnings',
        accountCode: '3999',
        accountName: 'Retained Earnings (incl. current profit/loss)',
        amountCents: retainedEarningsCents,
      });
    }

    const totalEquityWithIncome = totalEquity + retainedEarningsCents;
    const isBalanced = totalAssets === totalLiabilities + totalEquityWithIncome;

    const baseCurrency = await this.ledgerRepo.getTenantBaseCurrency(tenantId);

    return {
      tenantId,
      asOfPeriodId: targetPeriodId,
      periodName: period.periodName,
      baseCurrency,
      assets,
      liabilities,
      equity,
      totalAssetsCents: totalAssets,
      totalLiabilitiesCents: totalLiabilities,
      totalEquityCents: totalEquityWithIncome,
      retainedEarningsCents,
      isBalanced,
    };
  }

  async getTenantBaseCurrency(tenantId: string): Promise<string> {
    return this.ledgerRepo.getTenantBaseCurrency(tenantId);
  }

  async getEntryById(tenantId: string, entryId: string): Promise<JournalEntryEntity | null> {
    return this.ledgerRepo.findEntryById(tenantId, entryId);
  }

  async listEntries(
    tenantId: string,
    options?: { periodId?: string; status?: 'DRAFT' | 'POSTED' | 'REVERSED' },
  ) {
    return this.ledgerRepo.listEntries(tenantId, options);
  }
}
