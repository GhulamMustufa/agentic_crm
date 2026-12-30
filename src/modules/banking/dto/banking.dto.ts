import { z } from 'zod';

export const createBankAccountSchema = z.object({
  ledgerAccountId: z.string().uuid(),
  accountName: z.string().min(2).max(150),
  institutionName: z.string().min(2).max(150),
  accountType: z.enum(['CHECKING', 'SAVINGS', 'CREDIT_CARD']),
  currency: z.string().length(3).default('USD'),
  accountNumberLast4: z.string().regex(/^\d{4}$/, 'Must be 4 digits'),
});

export type CreateBankAccountInput = z.input<typeof createBankAccountSchema>;
export type CreateBankAccountDto = z.infer<typeof createBankAccountSchema>;

export const supportedStatementMimeTypes = [
  'text/csv',
  'application/pdf',
  'application/x-pdf',
  'image/png',
  'image/jpeg',
  'image/webp',
] as const;

export type SupportedStatementMimeType = (typeof supportedStatementMimeTypes)[number];

export const uploadStatementSchema = z.object({
  bankAccountId: z.string().uuid().optional(),
  fileName: z.string().min(1).max(255),
  mimeType: z.enum(supportedStatementMimeTypes),
  content: z.union([
    z.string().min(10, 'Statement content is required'),
    z.custom<Buffer>((b) => Buffer.isBuffer(b), 'Statement content must be string or Buffer'),
  ]), // Raw CSV string, Base64 PDF/image, or raw Buffer
  manualBankName: z.string().min(2).optional(),
  manualAccountType: z.enum(['CHECKING', 'SAVINGS', 'CREDIT_CARD']).optional(),
  manualAccountNumberLast4: z
    .string()
    .regex(/^\d{4}$/, 'Must be 4 digits')
    .optional(),
});

export type UploadStatementInput = z.input<typeof uploadStatementSchema>;
export type UploadStatementDto = z.infer<typeof uploadStatementSchema>;

export const presignedUrlSchema = z.object({
  fileName: z.string().min(1).max(255),
  mimeType: z.enum(supportedStatementMimeTypes),
  fileSize: z.number().int().positive().optional(),
});

export type PresignedUrlInput = z.input<typeof presignedUrlSchema>;
export type PresignedUrlDto = z.infer<typeof presignedUrlSchema>;

export const queueStatementUploadSchema = z.object({
  bankAccountId: z.string().uuid().optional(),
  fileName: z.string().min(1).max(255),
  mimeType: z.enum(supportedStatementMimeTypes),
  objectKey: z.string().min(5),
  // Optional client-computed hash for duplicate pre-check before queueing.
  fileSha256: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  manualBankName: z.string().min(2).optional(),
  manualAccountType: z.enum(['CHECKING', 'SAVINGS', 'CREDIT_CARD']).optional(),
  manualAccountNumberLast4: z
    .string()
    .regex(/^\d{4}$/, 'Must be 4 digits')
    .optional(),
});

export type QueueStatementUploadInput = z.input<typeof queueStatementUploadSchema>;
export type QueueStatementUploadDto = z.infer<typeof queueStatementUploadSchema>;

export const correctProposalSchema = z.object({
  debitAccountId: z.string().uuid().optional(),
  creditAccountId: z.string().uuid().optional(),
  notes: z.string().min(3).max(500),
});

export type CorrectProposalInput = z.input<typeof correctProposalSchema>;
export type CorrectProposalDto = z.infer<typeof correctProposalSchema>;

export const rejectProposalSchema = z.object({
  reason: z.string().min(5).max(500),
});

export type RejectProposalInput = z.input<typeof rejectProposalSchema>;
export type RejectProposalDto = z.infer<typeof rejectProposalSchema>;

export const splitAllocationSchema = z.object({
  accountId: z.string().uuid().optional(),
  accountCode: z.string().optional(),
  amountCents: z.union([z.string(), z.number(), z.bigint()]),
  memo: z.string().max(255).optional(),
});

export type SplitAllocationInput = z.input<typeof splitAllocationSchema>;
export type SplitAllocationDto = z.infer<typeof splitAllocationSchema>;

export const resolveExceptionSchema = z.object({
  status: z.enum(['RESOLVED', 'DISMISSED']),
  resolutionNotes: z.string().min(1).max(500).optional().default('Resolved by supervisor'),
  accountCode: z.string().optional(),
  accountId: z.string().uuid().optional(),
  splits: z.array(splitAllocationSchema).min(2).max(20).optional(),
});

export type ResolveExceptionInput = z.input<typeof resolveExceptionSchema>;
export type ResolveExceptionDto = z.infer<typeof resolveExceptionSchema>;

export const batchResolveExceptionsSchema = z.object({
  exceptionIds: z.array(z.string().min(1)).min(1).max(200),
  status: z.enum(['RESOLVED', 'DISMISSED']),
  resolutionNotes: z.string().min(1).max(500).optional().default('Batch resolved by supervisor'),
  accountCode: z.string().optional(),
  categoryChosenByUser: z.boolean().optional().default(false),
});

export type BatchResolveExceptionsInput = z.input<typeof batchResolveExceptionsSchema>;
export type BatchResolveExceptionsDto = z.infer<typeof batchResolveExceptionsSchema>;

export const resolveExceptionClusterSchema = z.object({
  payee: z.string().min(1),
  accountId: z.string().uuid().optional(),
  accountCode: z.string().optional(),
  action: z.enum(['APPROVE', 'REJECT']).default('APPROVE'),
  rememberRule: z.boolean().optional().default(true),
  exceptionIds: z.array(z.string().min(1)).optional(),
  // True only when the user explicitly picked the category (or Personal).
  // Suggested-category bulk approve must pass the safe-group bar instead.
  categoryChosenByUser: z.boolean().optional().default(false),
});

export type ResolveExceptionClusterInput = z.input<typeof resolveExceptionClusterSchema>;
export type ResolveExceptionClusterDto = z.infer<typeof resolveExceptionClusterSchema>;

// Fast bulk approve (23 Dec 2026): many groups in ONE server call.
// Each group keeps its own direction/category rules; the server
// validates every group before recording any row.
export const resolveExceptionGroupsSchema = z.object({
  groups: z
    .array(
      z.object({
        payee: z.string().min(1),
        accountId: z.string().uuid().optional(),
        accountCode: z.string().optional(),
        exceptionIds: z.array(z.string().min(1)).min(1).max(5000),
        categoryChosenByUser: z.boolean().optional().default(false),
      }),
    )
    .min(1)
    .max(100),
  rememberRule: z.boolean().optional().default(true),
});

export type ResolveExceptionGroupsInput = z.input<typeof resolveExceptionGroupsSchema>;
export type ResolveExceptionGroupsDto = z.infer<typeof resolveExceptionGroupsSchema>;

export const undoExceptionResolutionsSchema = z.object({
  exceptionIds: z.array(z.string().min(1)).min(1).max(5000),
});

export type UndoExceptionResolutionsInput = z.input<typeof undoExceptionResolutionsSchema>;
export type UndoExceptionResolutionsDto = z.infer<typeof undoExceptionResolutionsSchema>;

// Pattern bulk approve (23 Dec 2026): first statement, almost every
// name is new, so approve by pattern not name. The client sends ONLY
// the pattern, amount limit, currency and (for expense) the picked
// category. The server re-selects matching open rows for the tenant —
// a client row-id list is never trusted for thousands of rows.
export const patternBulkPatternSchema = z.enum([
  'MONEY_IN_SALES',
  'MONEY_OUT_EXPENSE',
  'OWN_NAME_PERSONAL',
]);

export type PatternBulkPattern = z.infer<typeof patternBulkPatternSchema>;

// Amount limit choices in the UI are 50 / 100 / 500. Server cap is 500
// so a tampered client cannot pattern-approve big rows.
export const PATTERN_BULK_MAX_AMOUNT_CENTS = 50000;
// One approve records at most this many rows; the rest stay for the
// next round (same cap as fast bulk / Undo).
export const PATTERN_BULK_MAX_ROWS = 5000;

export const patternBulkPreviewSchema = z.object({
  maxAmountCents: z.number().int().positive().max(PATTERN_BULK_MAX_AMOUNT_CENTS),
  // Top page search: pattern counts only rows matching it.
  search: z.string().max(200).optional(),
});

export type PatternBulkPreviewInput = z.input<typeof patternBulkPreviewSchema>;
export type PatternBulkPreviewDto = z.infer<typeof patternBulkPreviewSchema>;

export const resolvePatternBulkSchema = z.object({
  pattern: patternBulkPatternSchema,
  maxAmountCents: z.number().int().positive().max(PATTERN_BULK_MAX_AMOUNT_CENTS),
  currency: z.string().length(3),
  // Only for MONEY_OUT_EXPENSE: the expense category picked once.
  // Sales (4010) and Personal (3020) are fixed by the server.
  accountCode: z.string().optional(),
  // Top page search: server re-selects only matching rows.
  search: z.string().max(200).optional(),
});

export type ResolvePatternBulkInput = z.input<typeof resolvePatternBulkSchema>;
export type ResolvePatternBulkDto = z.infer<typeof resolvePatternBulkSchema>;
