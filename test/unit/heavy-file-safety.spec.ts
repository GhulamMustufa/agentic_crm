import { describe, expect, it, vi } from 'vitest';

import { JwtAuthGuard } from '../../src/core/security/guards/jwt-auth.guard';
import {
  MAX_CSV_ROWS,
  MAX_IMAGE_STATEMENT_BYTES,
  MAX_STATEMENT_BYTES,
  validateStatementSize,
} from '../../src/core/storage/statement-upload';
import { plainStatementError } from '../../src/modules/banking/controllers/banking.controller';
import { CsvStatementParser } from '../../src/modules/banking/parsers/csv-statement.parser';
import {
  DocumentInspectorService,
  estimatePdfPageCount,
} from '../../src/modules/banking/parsers/layout/document-inspector.service';

describe('heavy-file limits', () => {
  it('rejects files over 25 MB with a plain split message', () => {
    expect(() => validateStatementSize(MAX_STATEMENT_BYTES + 1, 'application/pdf')).toThrow(
      /split it into smaller statements/,
    );
    expect(() => validateStatementSize(MAX_STATEMENT_BYTES, 'application/pdf')).not.toThrow();
  });

  it('rejects images over 10 MB', () => {
    expect(() => validateStatementSize(MAX_IMAGE_STATEMENT_BYTES + 1, 'image/jpeg')).toThrow(
      /over 10 MB/,
    );
    expect(() => validateStatementSize(MAX_IMAGE_STATEMENT_BYTES + 1, 'text/csv')).not.toThrow();
  });

  it('rejects CSVs over the row cap before parsing rows', async () => {
    const rows = Array.from(
      { length: MAX_CSV_ROWS + 1 },
      (_, i) => `2026-11-01,Row ${i},10.00`,
    ).join('\n');
    await expect(
      new CsvStatementParser().parse(`Date,Description,Amount\n${rows}`),
    ).rejects.toThrow(/split the file by month/);
  });

  it('estimates PDF pages from the page tree and rejects over 2000 before extraction', async () => {
    const pdf = Buffer.from(
      '%PDF-1.4\n1 0 obj\n<< /Type /Pages /Kids [] /Count 2500 >>\nendobj\n%%EOF',
    );
    expect(estimatePdfPageCount(pdf)).toBe(2500);
    const result = await new DocumentInspectorService().inspect(pdf);
    expect(result.isValidPdf).toBe(false);
    expect(result.pageCount).toBe(2500);
    expect(result.reasons[0]).toMatch(/split it by month/);
  });

  it('plain errors strip hashes and IDs', () => {
    const msg = plainStatementError(
      'Duplicate statement rejected: hash abcdef0123456789abcdef0123456789abcdef01 statement 123e4567-e89b-42d3-a456-426614174000 [Exception 99]',
    );
    expect(msg).toMatch(/already uploaded/);
    expect(msg).not.toMatch(/abcdef0123/);
  });
});

describe('JwtAuthGuard workspace bootstrap', () => {
  function guardWithInactiveMembership() {
    const tokenService = {
      verifyAccessToken: () => ({ sub: 'user-1', email: 'a@b.c', tenantId: 'old-tenant' }),
    };
    const reflector = { getAllAndOverride: () => false };
    const tenants = {
      findMembership: vi.fn(async () => ({ status: 'INACTIVE', roleCode: 'USER' })),
    };
    return new JwtAuthGuard(tokenService as never, reflector as never, tenants as never);
  }

  function context(method: string, url: string) {
    const request: Record<string, unknown> = {
      method,
      url,
      headers: { authorization: 'Bearer token' },
    };
    return {
      ctx: {
        getHandler: () => undefined,
        getClass: () => undefined,
        switchToHttp: () => ({ getRequest: () => request }),
      } as never,
      request,
    };
  }

  it('allows creating/listing organizations despite inactive old membership', async () => {
    const guard = guardWithInactiveMembership();
    await expect(guard.canActivate(context('POST', '/api/v1/organizations').ctx)).resolves.toBe(
      true,
    );
    await expect(guard.canActivate(context('GET', '/api/v1/organizations').ctx)).resolves.toBe(
      true,
    );
  });

  it('still blocks other routes with inactive membership', async () => {
    const guard = guardWithInactiveMembership();
    await expect(
      guard.canActivate(context('POST', '/api/v1/banking/statements/queue-upload').ctx),
    ).rejects.toThrow(/Active workspace membership required/);
    await expect(
      guard.canActivate(context('GET', '/api/v1/organizations/some-id').ctx),
    ).rejects.toThrow(/Active workspace membership required/);
  });
});
