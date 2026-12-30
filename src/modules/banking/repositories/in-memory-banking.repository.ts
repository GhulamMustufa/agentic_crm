import { Injectable } from '@nestjs/common';
import { v4 as uuidv4 } from 'uuid';

import { NotFoundError } from '../../../core/errors/app-error';
import { matchesSearch } from '../utils/search-query';

import type { BankAccountEntity } from '../domain/bank-account.entity';
import type { BankStatementEntity, BankStatementStatus } from '../domain/bank-statement.entity';
import type {
  BankTransactionEntity,
  BankTransactionStatus,
} from '../domain/bank-transaction.entity';
import type {
  IBankingRepository,
  CreateBankAccountInput,
  CreateBankStatementInput,
  CreateBankTransactionInput,
  CreateProposalInput,
  CreateExceptionInput,
  TransactionTotals,
  BankAccountSummary,
} from '../domain/banking.repository.interface';
import type {
  ExceptionItemEntity,
  ExceptionStatus,
  ExceptionSeverity,
} from '../domain/exception-item.entity';
import type { ProposalEntity, ProposalStatus } from '../domain/proposal.entity';
import type {
  ReconciledTransactionEntity,
  ReconciliationMethod,
} from '../domain/reconciled-transaction.entity';

@Injectable()
export class InMemoryBankingRepository implements IBankingRepository {
  private readonly accounts = new Map<string, BankAccountEntity>();
  private readonly statements = new Map<string, BankStatementEntity>();
  private readonly transactions = new Map<string, BankTransactionEntity>();
  private readonly proposals = new Map<string, ProposalEntity>();
  private readonly exceptions = new Map<string, ExceptionItemEntity>();
  private readonly reconciliations = new Map<string, ReconciledTransactionEntity>();

  private txMatchesSearch(t: BankTransactionEntity, search?: string): boolean {
    return matchesSearch(
      search,
      [t.rawDescription, t.normalizedPayee, t.referenceNumber, t.categorySuggestion],
      t.signedAmountCents,
      t.currency || this.accounts.get(t.bankAccountId)?.currency,
    );
  }

  private exceptionMatchesSearch(e: ExceptionItemEntity, search?: string): boolean {
    if (!search?.trim()) {
      return true;
    }
    const proposal = e.entityId ? this.proposals.get(e.entityId) : undefined;
    const tx = proposal ? this.transactions.get(proposal.bankTransactionId) : undefined;
    return matchesSearch(
      search,
      [
        e.reason,
        e.exceptionType,
        tx?.rawDescription,
        tx?.normalizedPayee,
        tx?.referenceNumber,
        tx?.categorySuggestion,
      ],
      tx?.signedAmountCents,
      tx ? tx.currency || this.accounts.get(tx.bankAccountId)?.currency : undefined,
    );
  }

  // Bank Accounts
  async createBankAccount(input: CreateBankAccountInput): Promise<BankAccountEntity> {
    const account: BankAccountEntity = {
      id: uuidv4(),
      tenantId: input.tenantId,
      ledgerAccountId: input.ledgerAccountId,
      accountName: input.accountName,
      institutionName: input.institutionName,
      accountType: input.accountType,
      currency: input.currency || 'USD',
      accountNumberLast4: input.accountNumberLast4,
      currentBalanceCents: 0n,
      reconciledBalanceCents: 0n,
      isActive: true,
      createdAt: new Date(),
      updatedAt: new Date(),
      version: 1,
    };
    this.accounts.set(account.id, { ...account });
    return { ...account };
  }

  async findBankAccountById(tenantId: string, id: string): Promise<BankAccountEntity | null> {
    const acc = this.accounts.get(id);
    if (!acc || acc.tenantId !== tenantId) {
      return null;
    }
    return { ...acc };
  }

  async listBankAccounts(tenantId: string, activeOnly = false): Promise<BankAccountEntity[]> {
    return Array.from(this.accounts.values())
      .filter((a) => a.tenantId === tenantId && (!activeOnly || a.isActive))
      .map((a) => ({ ...a }));
  }

  async updateBankAccountBalances(
    tenantId: string,
    id: string,
    currentBalanceCents: bigint,
    reconciledBalanceCents?: bigint,
  ): Promise<BankAccountEntity> {
    const acc = await this.findBankAccountById(tenantId, id);
    if (!acc) {
      throw new NotFoundError('Bank Account', id);
    }
    acc.currentBalanceCents = currentBalanceCents;
    if (reconciledBalanceCents !== undefined) {
      acc.reconciledBalanceCents = reconciledBalanceCents;
    }
    acc.updatedAt = new Date();
    acc.version += 1;
    this.accounts.set(acc.id, { ...acc });
    return { ...acc };
  }

  // Bank Statements
  async createBankStatement(input: CreateBankStatementInput): Promise<BankStatementEntity> {
    const statement: BankStatementEntity = {
      id: uuidv4(),
      tenantId: input.tenantId,
      bankAccountId: input.bankAccountId,
      sourceDocumentId: input.sourceDocumentId,
      fileName: input.fileName,
      fileSha256: input.fileSha256,
      mimeType: input.mimeType,
      statementStartDate: input.statementStartDate,
      statementEndDate: input.statementEndDate,
      openingBalanceCents: input.openingBalanceCents,
      closingBalanceCents: input.closingBalanceCents,
      totalDebitsCents: input.totalDebitsCents,
      totalCreditsCents: input.totalCreditsCents,
      pageCount: input.pageCount || 1,
      extractionMode: input.extractionMode || 'NATIVE_TEXT',
      bankDetected: input.bankDetected,
      formatDetected: input.formatDetected,
      parserVersion: input.parserVersion || '2.0.0',
      bankAdapterVersion: input.bankAdapterVersion,
      extractionPromptVersion: input.extractionPromptVersion,
      aiModelVersion: input.aiModelVersion,
      validationStatus: input.validationStatus || 'PENDING',
      reprocessingOfId: input.reprocessingOfId,
      metadata: input.metadata,
      status: input.status || 'UPLOADED',
      retryCount: 0,
      createdAt: new Date(),
      updatedAt: new Date(),
      version: 1,
    };
    this.statements.set(statement.id, { ...statement });
    return { ...statement };
  }

  async deleteFailedBankStatementWithoutTransactions(
    tenantId: string,
    id: string,
  ): Promise<boolean> {
    const stmt = this.statements.get(id);
    if (stmt?.tenantId !== tenantId || stmt.status !== 'FAILED') {
      return false;
    }
    if ([...this.transactions.values()].some((transaction) => transaction.bankStatementId === id)) {
      return false;
    }
    return this.statements.delete(id);
  }

  async deleteBankStatementCascade(
    tenantId: string,
    id: string,
  ): Promise<{ deleted: boolean; transactionCount: number; approvedCount: number }> {
    const stmt = this.statements.get(id);
    if (!stmt || stmt.tenantId !== tenantId) {
      return { deleted: false, transactionCount: 0, approvedCount: 0 };
    }
    const txs = [...this.transactions.values()].filter(
      (row) => row.tenantId === tenantId && row.bankStatementId === id,
    );
    const txIds = new Set(txs.map((row) => row.id));
    const approvedCount =
      [...this.proposals.values()].filter(
        (row) =>
          row.tenantId === tenantId &&
          txIds.has(row.bankTransactionId) &&
          (row.status === 'APPROVED' || row.postedJournalEntryId),
      ).length +
      [...this.reconciliations.values()].filter(
        (row) => row.tenantId === tenantId && txIds.has(row.bankTransactionId),
      ).length +
      txs.filter((row) => row.status === 'RECONCILED' || row.status === 'MATCHED').length;
    if (approvedCount > 0) {
      return { deleted: false, transactionCount: txs.length, approvedCount };
    }
    const proposalIds = new Set(
      [...this.proposals.values()]
        .filter((row) => txIds.has(row.bankTransactionId))
        .map((row) => row.id),
    );
    for (const [key, row] of this.exceptions) {
      if (
        row.tenantId === tenantId &&
        (row.entityId === id || txIds.has(row.entityId) || proposalIds.has(row.entityId))
      ) {
        this.exceptions.delete(key);
      }
    }
    for (const pid of proposalIds) {
      this.proposals.delete(pid);
    }
    for (const txId of txIds) {
      this.transactions.delete(txId);
    }
    this.statements.delete(id);
    return { deleted: true, transactionCount: txs.length, approvedCount: 0 };
  }

  async deleteEmptyBankAccount(
    tenantId: string,
    id: string,
  ): Promise<{ deleted: boolean; statementCount: number; transactionCount: number }> {
    const acc = this.accounts.get(id);
    if (!acc || acc.tenantId !== tenantId) {
      return { deleted: false, statementCount: 0, transactionCount: 0 };
    }
    const statementCount = [...this.statements.values()].filter(
      (row) => row.tenantId === tenantId && row.bankAccountId === id,
    ).length;
    const transactionCount = [...this.transactions.values()].filter(
      (row) => row.tenantId === tenantId && row.bankAccountId === id,
    ).length;
    if (statementCount > 0 || transactionCount > 0) {
      return { deleted: false, statementCount, transactionCount };
    }
    this.accounts.delete(id);
    return { deleted: true, statementCount: 0, transactionCount: 0 };
  }

  async findBankStatementById(tenantId: string, id: string): Promise<BankStatementEntity | null> {
    const stmt = this.statements.get(id);
    if (!stmt || stmt.tenantId !== tenantId) {
      return null;
    }
    return { ...stmt };
  }

  async findBankStatementByHash(
    tenantId: string,
    fileSha256: string,
  ): Promise<BankStatementEntity | null> {
    for (const stmt of this.statements.values()) {
      if (stmt.tenantId === tenantId && stmt.fileSha256 === fileSha256) {
        return { ...stmt };
      }
    }
    return null;
  }

  async findBankStatementByPeriod(
    tenantId: string,
    bankAccountId: string,
    startDate: string,
    endDate: string,
  ): Promise<BankStatementEntity | null> {
    for (const stmt of this.statements.values()) {
      if (
        stmt.tenantId === tenantId &&
        stmt.bankAccountId === bankAccountId &&
        stmt.statementStartDate === startDate &&
        stmt.statementEndDate === endDate
      ) {
        return { ...stmt };
      }
    }
    return null;
  }

  async listBankStatements(
    tenantId: string,
    bankAccountId?: string,
  ): Promise<BankStatementEntity[]> {
    return Array.from(this.statements.values())
      .filter(
        (s) => s.tenantId === tenantId && (!bankAccountId || s.bankAccountId === bankAccountId),
      )
      .map((s) => ({ ...s }));
  }

  async updateBankStatementStatus(
    tenantId: string,
    id: string,
    status: BankStatementStatus,
    errorMessage?: string,
  ): Promise<BankStatementEntity> {
    const stmt = await this.findBankStatementById(tenantId, id);
    if (!stmt) {
      throw new NotFoundError('Bank Statement', id);
    }
    stmt.status = status;
    if (errorMessage !== undefined) {
      stmt.errorMessage = errorMessage;
    }
    stmt.updatedAt = new Date();
    stmt.version += 1;
    this.statements.set(stmt.id, { ...stmt });
    return { ...stmt };
  }

  async updateBankStatementTotals(
    tenantId: string,
    id: string,
    totalDebitsCents: bigint,
    totalCreditsCents: bigint,
    closingBalanceCents: bigint,
  ): Promise<BankStatementEntity> {
    const stmt = await this.findBankStatementById(tenantId, id);
    if (!stmt) {
      throw new NotFoundError('Bank Statement', id);
    }
    stmt.totalDebitsCents = totalDebitsCents;
    stmt.totalCreditsCents = totalCreditsCents;
    stmt.closingBalanceCents = closingBalanceCents;
    stmt.updatedAt = new Date();
    stmt.version += 1;
    this.statements.set(stmt.id, { ...stmt });
    return { ...stmt };
  }

  async updateBankStatementMetadata(
    tenantId: string,
    id: string,
    metadata: Record<string, unknown>,
  ): Promise<BankStatementEntity> {
    const stmt = await this.findBankStatementById(tenantId, id);
    if (!stmt) {
      throw new NotFoundError('Bank Statement', id);
    }
    stmt.metadata = metadata;
    stmt.updatedAt = new Date();
    this.statements.set(stmt.id, { ...stmt });
    return { ...stmt };
  }

  async incrementStatementRetryCount(tenantId: string, id: string): Promise<BankStatementEntity> {
    const stmt = await this.findBankStatementById(tenantId, id);
    if (!stmt) {
      throw new NotFoundError('Bank Statement', id);
    }
    stmt.retryCount += 1;
    stmt.updatedAt = new Date();
    this.statements.set(stmt.id, { ...stmt });
    return { ...stmt };
  }

  // Bank Transactions
  async createBankTransactions(
    inputs: CreateBankTransactionInput[],
  ): Promise<BankTransactionEntity[]> {
    const results: BankTransactionEntity[] = [];
    for (const input of inputs) {
      const tx: BankTransactionEntity = {
        id: uuidv4(),
        tenantId: input.tenantId,
        bankStatementId: input.bankStatementId,
        bankAccountId: input.bankAccountId,
        pageNumber: input.pageNumber || 1,
        sourceSequence: input.sourceSequence || 1,
        sourceRowIndex: input.sourceRowIndex || 0,
        transactionDate: input.transactionDate,
        valueDate: input.valueDate,
        direction: input.direction || (input.amountCents < 0n ? 'DEBIT' : 'CREDIT'),
        amountCents: input.amountCents,
        signedAmountCents:
          input.signedAmountCents !== undefined ? input.signedAmountCents : input.amountCents,
        runningBalanceCents: input.runningBalanceCents,
        rawDescription: input.rawDescription,
        rawPrimaryText: input.rawPrimaryText,
        rawContinuationText: input.rawContinuationText,
        rawReferenceText: input.rawReferenceText,
        bankReference: input.bankReference,
        counterpartyAccount: input.counterpartyAccount,
        normalizedPayee: input.normalizedPayee,
        normalizedDescription: input.normalizedDescription,
        categorySuggestion: input.categorySuggestion,
        extractionMethod: input.extractionMethod || 'NATIVE_LAYOUT',
        extractionConfidence: input.extractionConfidence ?? 1.0,
        entityResolutionConfidence: input.entityResolutionConfidence,
        accountingConfidence: input.accountingConfidence,
        riskLevel: input.riskLevel || 'LOW',
        sourceEvidence: input.sourceEvidence,
        transactionFingerprint: input.transactionFingerprint,
        referenceNumber: input.referenceNumber,
        transactionHash: input.transactionHash,
        status: 'UNRECONCILED',
        createdAt: new Date(),
      };
      this.transactions.set(tx.id, { ...tx });
      results.push({ ...tx });
    }
    return results;
  }

  async findBankTransactionById(
    tenantId: string,
    id: string,
  ): Promise<BankTransactionEntity | null> {
    const tx = this.transactions.get(id);
    if (!tx || tx.tenantId !== tenantId) {
      return null;
    }
    return { ...tx };
  }

  async findBankTransactionByHash(
    tenantId: string,
    bankAccountId: string,
    transactionHash: string,
  ): Promise<BankTransactionEntity | null> {
    for (const tx of this.transactions.values()) {
      if (
        tx.tenantId === tenantId &&
        tx.bankAccountId === bankAccountId &&
        tx.transactionHash === transactionHash
      ) {
        return { ...tx };
      }
    }
    return null;
  }

  async findBankTransactionsByHashes(
    tenantId: string,
    bankAccountId: string,
    transactionHashes: string[],
  ): Promise<Map<string, BankTransactionEntity>> {
    const hashSet = new Set(transactionHashes);
    const result = new Map<string, BankTransactionEntity>();
    for (const tx of this.transactions.values()) {
      if (
        tx.tenantId === tenantId &&
        tx.bankAccountId === bankAccountId &&
        hashSet.has(tx.transactionHash)
      ) {
        result.set(tx.transactionHash, { ...tx });
      }
    }
    return result;
  }

  async listTransactionsByStatementId(
    tenantId: string,
    statementId: string,
  ): Promise<BankTransactionEntity[]> {
    return Array.from(this.transactions.values())
      .filter((t) => t.tenantId === tenantId && t.bankStatementId === statementId)
      .sort((a, b) => a.sourceSequence - b.sourceSequence)
      .map((t) => ({ ...t }));
  }

  async countTransactions(
    tenantId: string,
    options?: {
      bankAccountId?: string;
      status?: BankTransactionStatus;
      statuses?: BankTransactionStatus[];
      search?: string;
    },
  ): Promise<number> {
    return Array.from(this.transactions.values()).filter((t) => {
      if (t.tenantId !== tenantId) {
        return false;
      }
      if (options?.bankAccountId && t.bankAccountId !== options.bankAccountId) {
        return false;
      }
      if (
        (options?.statuses?.length && !options.statuses.includes(t.status)) ||
        (options?.status && t.status !== options.status)
      ) {
        return false;
      }
      if (!this.txMatchesSearch(t, options?.search)) {
        return false;
      }
      return true;
    }).length;
  }

  private filterTransactions(
    tenantId: string,
    options?: {
      bankAccountId?: string;
      status?: BankTransactionStatus;
      statuses?: BankTransactionStatus[];
      search?: string;
    },
  ) {
    const q = options?.search?.trim().toLowerCase();
    return Array.from(this.transactions.values()).filter((t) => {
      if (t.tenantId !== tenantId) {
        return false;
      }
      if (options?.bankAccountId && t.bankAccountId !== options.bankAccountId) {
        return false;
      }
      if (
        (options?.statuses?.length && !options.statuses.includes(t.status)) ||
        (options?.status && t.status !== options.status)
      ) {
        return false;
      }
      if (!this.txMatchesSearch(t, q)) {
        return false;
      }
      return true;
    });
  }

  async aggregateTransactions(
    tenantId: string,
    options?: {
      bankAccountId?: string;
      status?: BankTransactionStatus;
      statuses?: BankTransactionStatus[];
      search?: string;
    },
  ): Promise<TransactionTotals> {
    const rows = this.filterTransactions(tenantId, options);
    let inflow = 0n;
    let outflow = 0n;
    let reconciled = 0;
    for (const t of rows) {
      if (t.signedAmountCents >= 0n) {
        inflow += t.signedAmountCents;
      } else {
        outflow += -t.signedAmountCents;
      }
      if (t.status === 'RECONCILED') {
        reconciled += 1;
      }
    }
    return {
      totalCount: rows.length,
      inflowCents: inflow,
      outflowCents: outflow,
      netCents: inflow - outflow,
      reconciledCount: reconciled,
    };
  }

  async getBankAccountSummaries(tenantId: string): Promise<Map<string, BankAccountSummary>> {
    const out = new Map<string, BankAccountSummary>();
    const rows = Array.from(this.transactions.values())
      .filter((t) => t.tenantId === tenantId)
      .sort(
        (a, b) =>
          a.transactionDate.localeCompare(b.transactionDate) || a.sourceSequence - b.sourceSequence,
      );
    for (const t of rows) {
      const cur =
        out.get(t.bankAccountId) ??
        ({
          statementNetCents: 0n,
          approvedNetCents: 0n,
          latestStatementBalanceCents: null,
          rowCount: 0,
          waitingCount: 0,
        } as BankAccountSummary);
      cur.statementNetCents += t.signedAmountCents;
      if (t.status === 'RECONCILED') {
        cur.approvedNetCents += t.signedAmountCents;
      } else if (t.status !== 'EXCLUDED') {
        cur.waitingCount += 1;
      }
      if (t.runningBalanceCents !== undefined) {
        cur.latestStatementBalanceCents = t.runningBalanceCents;
      }
      cur.rowCount += 1;
      out.set(t.bankAccountId, cur);
    }
    return out;
  }

  async listTransactions(
    tenantId: string,
    options?: {
      bankAccountId?: string;
      status?: BankTransactionStatus;
      statuses?: BankTransactionStatus[];
      limit?: number;
      offset?: number;
      page?: number;
      pageSize?: number;
      search?: string;
    },
  ): Promise<BankTransactionEntity[]> {
    const limit = options?.limit ?? (options?.pageSize ? Number(options.pageSize) : undefined);
    const page = options?.page ? Number(options.page) : 1;
    const offset = options?.offset ?? (options?.page && limit ? (page - 1) * limit : undefined);

    const filtered = Array.from(this.transactions.values())
      .filter((t) => {
        if (t.tenantId !== tenantId) {
          return false;
        }
        if (options?.bankAccountId && t.bankAccountId !== options.bankAccountId) {
          return false;
        }
        if (
          (options?.statuses?.length && !options.statuses.includes(t.status)) ||
          (options?.status && t.status !== options.status)
        ) {
          return false;
        }
        if (!this.txMatchesSearch(t, options?.search)) {
          return false;
        }
        return true;
      })
      .map((t) => ({ ...t }));

    if (offset !== undefined || limit !== undefined) {
      const start = offset || 0;
      const end = limit !== undefined ? start + limit : undefined;
      return filtered.slice(start, end);
    }
    return filtered;
  }

  async updateTransactionStatus(
    tenantId: string,
    id: string,
    status: BankTransactionStatus,
  ): Promise<BankTransactionEntity> {
    const tx = await this.findBankTransactionById(tenantId, id);
    if (!tx) {
      throw new NotFoundError('Bank Transaction', id);
    }
    tx.status = status;
    this.transactions.set(tx.id, { ...tx });
    return { ...tx };
  }

  async updateTransactionStatuses(
    tenantId: string,
    ids: string[],
    status: BankTransactionStatus,
  ): Promise<void> {
    const idSet = new Set(ids);
    for (const [id, tx] of this.transactions.entries()) {
      if (tx.tenantId === tenantId && idSet.has(id)) {
        this.transactions.set(id, { ...tx, status });
      }
    }
  }

  async updateTransactionCategories(
    tenantId: string,
    updates: Array<{ id: string; categorySuggestion: string }>,
  ): Promise<void> {
    for (const u of updates) {
      const tx = this.transactions.get(u.id);
      if (tx && tx.tenantId === tenantId) {
        this.transactions.set(u.id, { ...tx, categorySuggestion: u.categorySuggestion });
      }
    }
  }

  // Proposals
  async createProposal(input: CreateProposalInput): Promise<ProposalEntity> {
    const prop: ProposalEntity = {
      id: uuidv4(),
      tenantId: input.tenantId,
      bankTransactionId: input.bankTransactionId,
      invoiceId: input.invoiceId,
      counterpartyId: input.counterpartyId,
      proposalType: input.proposalType,
      debitAccountId: input.debitAccountId,
      creditAccountId: input.creditAccountId,
      amountCents: input.amountCents,
      confidenceScore: input.confidenceScore,
      evidence: input.evidence,
      rationale: input.rationale,
      status: 'PROPOSED',
      autoPostEligible: input.autoPostEligible,
      createdAt: new Date(),
    };
    this.proposals.set(prop.id, { ...prop });
    return { ...prop };
  }

  async createProposals(inputs: CreateProposalInput[]): Promise<ProposalEntity[]> {
    const results: ProposalEntity[] = [];
    for (const input of inputs) {
      const prop: ProposalEntity = {
        id: uuidv4(),
        tenantId: input.tenantId,
        bankTransactionId: input.bankTransactionId,
        invoiceId: input.invoiceId,
        counterpartyId: input.counterpartyId,
        proposalType: input.proposalType,
        debitAccountId: input.debitAccountId,
        creditAccountId: input.creditAccountId,
        amountCents: input.amountCents,
        confidenceScore: input.confidenceScore,
        evidence: input.evidence,
        rationale: input.rationale,
        status: 'PROPOSED',
        autoPostEligible: input.autoPostEligible,
        createdAt: new Date(),
      };
      this.proposals.set(prop.id, { ...prop });
      results.push({ ...prop });
    }
    return results;
  }

  async findProposalById(tenantId: string, id: string): Promise<ProposalEntity | null> {
    const p = this.proposals.get(id);
    if (!p || p.tenantId !== tenantId) {
      return null;
    }
    return { ...p };
  }

  async findProposalByTransactionId(
    tenantId: string,
    transactionId: string,
  ): Promise<ProposalEntity | null> {
    for (const p of this.proposals.values()) {
      if (p.tenantId === tenantId && p.bankTransactionId === transactionId) {
        return { ...p };
      }
    }
    return null;
  }

  async listProposals(tenantId: string, status?: ProposalStatus): Promise<ProposalEntity[]> {
    return Array.from(this.proposals.values())
      .filter((p) => p.tenantId === tenantId && (!status || p.status === status))
      .map((p) => ({ ...p }));
  }

  async updateProposalStatus(
    tenantId: string,
    id: string,
    status: ProposalStatus,
    options?: {
      userId?: string;
      postedJournalEntryId?: string;
      modifications?: { debitAccountId?: string; creditAccountId?: string };
      clearPostedJournalEntry?: boolean;
    },
  ): Promise<ProposalEntity> {
    const p = await this.findProposalById(tenantId, id);
    if (!p) {
      throw new NotFoundError('Proposal', id);
    }
    p.status = status;
    if (options?.userId) {
      p.resolvedByUserId = options.userId;
      p.resolvedAt = new Date();
    }
    if (options?.postedJournalEntryId) {
      p.postedJournalEntryId = options.postedJournalEntryId;
    }
    if (options?.clearPostedJournalEntry) {
      p.postedJournalEntryId = undefined;
      p.resolvedByUserId = undefined;
      p.resolvedAt = undefined;
    }
    if (options?.modifications?.debitAccountId) {
      p.debitAccountId = options.modifications.debitAccountId;
    }
    if (options?.modifications?.creditAccountId) {
      p.creditAccountId = options.modifications.creditAccountId;
    }
    this.proposals.set(p.id, { ...p });
    return { ...p };
  }

  // Exception Items
  async createExceptionItem(input: CreateExceptionInput): Promise<ExceptionItemEntity> {
    const exc: ExceptionItemEntity = {
      id: uuidv4(),
      tenantId: input.tenantId,
      entityType: input.entityType,
      entityId: input.entityId,
      exceptionType: input.exceptionType,
      severity: input.severity,
      reason: input.reason,
      evidence: input.evidence,
      proposedResolution: input.proposedResolution,
      status: 'OPEN',
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    this.exceptions.set(exc.id, { ...exc });
    return { ...exc };
  }

  async createExceptionItems(inputs: CreateExceptionInput[]): Promise<ExceptionItemEntity[]> {
    const results: ExceptionItemEntity[] = [];
    for (const input of inputs) {
      const exc: ExceptionItemEntity = {
        id: uuidv4(),
        tenantId: input.tenantId,
        entityType: input.entityType,
        entityId: input.entityId,
        exceptionType: input.exceptionType,
        severity: input.severity,
        reason: input.reason,
        evidence: input.evidence,
        proposedResolution: input.proposedResolution,
        status: 'OPEN',
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      this.exceptions.set(exc.id, { ...exc });
      results.push({ ...exc });
    }
    return results;
  }

  async findExceptionItemById(tenantId: string, id: string): Promise<ExceptionItemEntity | null> {
    const e = this.exceptions.get(id);
    if (!e || e.tenantId !== tenantId) {
      return null;
    }
    return { ...e };
  }

  async findExceptionByEntity(tenantId: string, entityType: string, entityId: string) {
    const e = [...this.exceptions.values()].find(
      (x) =>
        x.tenantId === tenantId &&
        x.entityType === entityType &&
        x.entityId === entityId &&
        x.status !== 'OPEN',
    );
    return e ? { ...e } : null;
  }
  async countExceptionItems(
    tenantId: string,
    options?: { status?: ExceptionStatus; severity?: ExceptionSeverity; search?: string },
  ): Promise<number> {
    return Array.from(this.exceptions.values()).filter((e) => {
      if (e.tenantId !== tenantId) {
        return false;
      }
      if (options?.status && e.status !== options.status) {
        return false;
      }
      if (options?.severity && e.severity !== options.severity) {
        return false;
      }
      // Same search as list, or counts disagree.
      if (!this.exceptionMatchesSearch(e, options?.search)) {
        return false;
      }
      return true;
    }).length;
  }

  async listExceptionItems(
    tenantId: string,
    options?: {
      status?: ExceptionStatus;
      severity?: ExceptionSeverity;
      limit?: number;
      offset?: number;
      page?: number;
      pageSize?: number;
      search?: string;
    },
  ): Promise<ExceptionItemEntity[]> {
    const limit = options?.limit ?? (options?.pageSize ? Number(options.pageSize) : undefined);
    const page = options?.page ? Number(options.page) : 1;
    const offset = options?.offset ?? (options?.page && limit ? (page - 1) * limit : undefined);

    const filtered = Array.from(this.exceptions.values())
      .filter((e) => {
        if (e.tenantId !== tenantId) {
          return false;
        }
        if (options?.status && e.status !== options.status) {
          return false;
        }
        if (options?.severity && e.severity !== options.severity) {
          return false;
        }
        if (!this.exceptionMatchesSearch(e, options?.search)) {
          return false;
        }
        return true;
      })
      .map((e) => ({ ...e }));

    if (offset !== undefined || limit !== undefined) {
      const start = offset || 0;
      const end = limit !== undefined ? start + limit : undefined;
      return filtered.slice(start, end);
    }
    return filtered;
  }

  async updateExceptionStatus(
    tenantId: string,
    id: string,
    status: ExceptionStatus,
    resolvedByUserId?: string,
  ): Promise<ExceptionItemEntity> {
    const exc = await this.findExceptionItemById(tenantId, id);
    if (!exc) {
      throw new NotFoundError('Exception Item', id);
    }
    exc.status = status;
    if (status === 'OPEN' && !resolvedByUserId) {
      exc.resolvedByUserId = undefined;
      exc.resolvedAt = undefined;
    }
    if (resolvedByUserId) {
      exc.resolvedByUserId = resolvedByUserId;
      exc.resolvedAt = new Date();
    }
    exc.updatedAt = new Date();
    this.exceptions.set(exc.id, { ...exc });
    return { ...exc };
  }

  // Reconciled Transactions
  async createReconciledTransaction(input: {
    tenantId: string;
    bankTransactionId: string;
    journalEntryId: string;
    reconciliationMethod: ReconciliationMethod;
    confidenceScore?: number;
    reconciledByUserId?: string;
  }): Promise<ReconciledTransactionEntity> {
    const recon: ReconciledTransactionEntity = {
      id: uuidv4(),
      tenantId: input.tenantId,
      bankTransactionId: input.bankTransactionId,
      journalEntryId: input.journalEntryId,
      reconciliationMethod: input.reconciliationMethod,
      confidenceScore: input.confidenceScore,
      reconciledByUserId: input.reconciledByUserId,
      reconciledAt: new Date(),
    };
    this.reconciliations.set(recon.bankTransactionId, { ...recon });
    return { ...recon };
  }

  async findReconciliationByTransactionId(
    tenantId: string,
    bankTransactionId: string,
  ): Promise<ReconciledTransactionEntity | null> {
    const r = this.reconciliations.get(bankTransactionId);
    if (!r || r.tenantId !== tenantId) {
      return null;
    }
    return { ...r };
  }

  async deleteReconciliationByTransactionId(
    tenantId: string,
    bankTransactionId: string,
  ): Promise<boolean> {
    const r = this.reconciliations.get(bankTransactionId);
    if (!r || r.tenantId !== tenantId) {
      return false;
    }
    this.reconciliations.delete(bankTransactionId);
    return true;
  }
  // --- Fast bulk approve (23 Dec 2026) ---
  async findBankTransactionsByIds(tenantId: string, ids: string[]) {
    return ids
      .map((id) => this.transactions.get(id))
      .filter((t): t is BankTransactionEntity => !!t && t.tenantId === tenantId)
      .map((t) => ({ ...t }));
  }

  async findBankStatementsByIds(tenantId: string, ids: string[]) {
    return ids
      .map((id) => this.statements.get(id))
      .filter((t): t is BankStatementEntity => !!t && t.tenantId === tenantId)
      .map((t) => ({ ...t }));
  }

  async findProposalsByIds(tenantId: string, ids: string[]) {
    return ids
      .map((id) => this.proposals.get(id))
      .filter((t): t is ProposalEntity => !!t && t.tenantId === tenantId)
      .map((t) => ({ ...t }));
  }

  async findExceptionItemsByIds(tenantId: string, ids: string[]) {
    return ids
      .map((id) => this.exceptions.get(id))
      .filter((t): t is ExceptionItemEntity => !!t && t.tenantId === tenantId)
      .map((t) => ({ ...t }));
  }

  async updateProposalsApproved(
    tenantId: string,
    userId: string,
    updates: Array<{
      id: string;
      postedJournalEntryId: string;
      debitAccountId: string;
      creditAccountId: string;
    }>,
  ): Promise<void> {
    for (const u of updates) {
      const proposal = this.proposals.get(u.id);
      if (proposal && proposal.tenantId === tenantId && proposal.status === 'PROPOSED') {
        this.proposals.set(u.id, {
          ...proposal,
          status: 'APPROVED',
          postedJournalEntryId: u.postedJournalEntryId,
          debitAccountId: u.debitAccountId,
          creditAccountId: u.creditAccountId,
          resolvedByUserId: userId,
          resolvedAt: new Date(),
        });
      }
    }
  }

  async updateProposalsStatusBulk(
    tenantId: string,
    ids: string[],
    status: ProposalStatus,
    options?: { clearPostedJournalEntry?: boolean },
  ): Promise<void> {
    for (const id of ids) {
      const proposal = this.proposals.get(id);
      if (proposal && proposal.tenantId === tenantId) {
        this.proposals.set(id, {
          ...proposal,
          status,
          ...(options?.clearPostedJournalEntry
            ? {
                postedJournalEntryId: undefined,
                resolvedByUserId: undefined,
                resolvedAt: undefined,
              }
            : {}),
        });
      }
    }
  }

  async updateExceptionStatuses(
    tenantId: string,
    ids: string[],
    status: ExceptionStatus,
    resolvedByUserId?: string,
  ): Promise<void> {
    for (const id of ids) {
      const exc = this.exceptions.get(id);
      if (exc && exc.tenantId === tenantId) {
        this.exceptions.set(id, {
          ...exc,
          status,
          resolvedByUserId: status === 'OPEN' ? undefined : resolvedByUserId,
          resolvedAt: status === 'OPEN' ? undefined : new Date(),
          updatedAt: new Date(),
        });
      }
    }
  }

  async createReconciledTransactions(
    inputs: Array<{
      tenantId: string;
      bankTransactionId: string;
      journalEntryId: string;
      reconciliationMethod: ReconciliationMethod;
      confidenceScore?: number;
      reconciledByUserId?: string;
    }>,
  ): Promise<void> {
    for (const input of inputs) {
      this.reconciliations.set(input.bankTransactionId, {
        id: uuidv4(),
        ...input,
        reconciledAt: new Date(),
      });
    }
  }

  async findReconciliationsByTransactionIds(tenantId: string, bankTransactionIds: string[]) {
    return bankTransactionIds
      .map((id) => this.reconciliations.get(id))
      .filter((r): r is ReconciledTransactionEntity => !!r && r.tenantId === tenantId)
      .map((r) => ({ ...r }));
  }

  async deleteReconciliationsByTransactionIds(
    tenantId: string,
    bankTransactionIds: string[],
  ): Promise<void> {
    for (const id of bankTransactionIds) {
      const r = this.reconciliations.get(id);
      if (r && r.tenantId === tenantId) {
        this.reconciliations.delete(id);
      }
    }
  }
}
