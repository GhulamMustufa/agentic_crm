import { createHash } from 'crypto';

import request from 'supertest';

import type { INestApplication } from '@nestjs/common';

export interface UploadResult {
  status: number;
  message: string;
  data: {
    statement?: { id: string; status: string };
    transactions: unknown[];
    proposals: unknown[];
  };
}

/**
 * Upload through the real flow: presigned-url -> PUT file -> queue-upload ->
 * poll job. The old synchronous base64 endpoint was removed in PR 2.
 * Returns a small summary so specs can assert success or plain failure.
 */
export async function uploadStatement(
  app: INestApplication,
  token: string,
  tenantId: string,
  input: { bankAccountId?: string; fileName: string; mimeType: string; content: Buffer },
): Promise<UploadResult> {
  const auth = (req: request.Test) =>
    req.set('Authorization', `Bearer ${token}`).set('x-tenant-id', tenantId);
  const fileSha256 = createHash('sha256').update(input.content).digest('hex');

  const presign = await auth(
    request(app.getHttpServer()).post('/api/v1/banking/statements/presigned-url'),
  ).send({
    fileName: input.fileName,
    mimeType: input.mimeType,
    fileSize: input.content.length,
  });
  if (presign.status !== 200) {
    return { status: presign.status, message: presign.body.message ?? '', data: empty() };
  }
  const { url, objectKey } = presign.body.data as { url: string; objectKey: string };
  const putUrl = new URL(url);
  const put = await request(app.getHttpServer())
    .put(`${putUrl.pathname}${putUrl.search}`)
    .set('Content-Type', input.mimeType)
    .send(input.content);
  if (put.status !== 200) {
    return { status: put.status, message: put.body.message ?? 'upload failed', data: empty() };
  }

  const queued = await auth(
    request(app.getHttpServer()).post('/api/v1/banking/statements/queue-upload'),
  ).send({
    bankAccountId: input.bankAccountId,
    fileName: input.fileName,
    mimeType: input.mimeType,
    objectKey,
    fileSha256,
  });
  if (queued.status !== 202) {
    return { status: queued.status, message: queued.body.message ?? '', data: empty() };
  }

  const jobId = queued.body.data.jobId as string;
  for (let attempt = 0; attempt < 60; attempt++) {
    const job = await auth(
      request(app.getHttpServer()).get(`/api/v1/banking/statements/jobs/${jobId}`),
    );
    const state = job.body.data?.state as string;
    if (state === 'completed') {
      const result = job.body.data.result as {
        statement: { id: string; status: string };
      };
      const [tx, proposals] = await Promise.all([
        auth(request(app.getHttpServer()).get('/api/v1/banking/transactions')),
        auth(request(app.getHttpServer()).get('/api/v1/banking/proposals')),
      ]);
      return {
        status: 201,
        message: '',
        data: {
          statement: result.statement,
          transactions: ((tx.body.data as Array<{ bankStatementId?: string }>) ?? []).filter(
            (t) => t.bankStatementId === result.statement.id,
          ),
          proposals: (proposals.body.data as unknown[]) ?? [],
        },
      };
    }
    if (state === 'failed' || state === 'not_found') {
      return {
        status: 400,
        message: (job.body.data.failedReason as string) ?? 'processing failed',
        data: empty(),
      };
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  return { status: 408, message: 'statement job timed out', data: empty() };
}

function empty() {
  return { transactions: [], proposals: [] };
}
