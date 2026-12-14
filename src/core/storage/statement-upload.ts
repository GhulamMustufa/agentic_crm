import { randomUUID } from 'node:crypto';

import { ValidationError } from '../errors/app-error';

import type { Readable } from 'node:stream';

export const MAX_STATEMENT_BYTES = 15 * 1024 * 1024;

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

export function validateStatementSize(size: number): void {
  if (size > MAX_STATEMENT_BYTES) {
    throw new ValidationError('Statement exceeds the maximum supported limit of 15 MB');
  }
}

export async function readStatementStream(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of stream.iterator({ destroyOnReturn: false })) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    validateStatementSize(size);
    chunks.push(buffer);
  }
  return Buffer.concat(chunks, size);
}
