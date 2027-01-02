import { randomUUID } from 'node:crypto';

import { ValidationError } from '../errors/app-error';

import type { Readable } from 'node:stream';

export const MAX_STATEMENT_BYTES = 25 * 1024 * 1024;
export const MAX_IMAGE_STATEMENT_BYTES = 10 * 1024 * 1024;
export const MAX_PDF_PAGES = 2000;
/** Pages parsed per sequential batch; page text is dropped after each batch. */
export const PDF_PAGE_BATCH_SIZE = 25;
export const MAX_CSV_ROWS = 10_000;

function statementPrefix(tenantId: string): string {
  return `tenants/${tenantId}/statements/`;
}

export function createStatementUploadKey(tenantId: string): string {
  return statementPrefix(tenantId) + randomUUID();
}

export function isStatementUploadKey(tenantId: string, key: string): boolean {
  const prefix = statementPrefix(tenantId);
  return (
    key.startsWith(prefix) &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
      key.slice(prefix.length),
    )
  );
}

export function validateStatementSize(size: number, mimeType?: string): void {
  // Empty file: stop friendly before any background job exists,
  // so the bell never shows a false Failed entry for it (retest).
  if (!Number.isFinite(size) || size <= 0) {
    throw new ValidationError(
      'This file is empty. Nothing was added. Choose a PDF or CSV with rows.',
    );
  }
  if (mimeType?.startsWith('image/') && size > MAX_IMAGE_STATEMENT_BYTES) {
    throw new ValidationError(
      'This image is over 10 MB. Please upload a smaller photo or a PDF/CSV statement instead.',
    );
  }
  if (size > MAX_STATEMENT_BYTES) {
    throw new ValidationError(
      'This file is over 25 MB. Please split it into smaller statements and upload them one by one.',
    );
  }
}

export async function readStatementStream(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of stream.iterator({ destroyOnReturn: false })) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > 0) {
      validateStatementSize(size);
    }
    chunks.push(buffer);
  }
  validateStatementSize(size);
  return Buffer.concat(chunks, size);
}
