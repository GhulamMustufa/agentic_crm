import { describe, it, expect, vi } from 'vitest';
import { EmailService } from '../../src/core/email/email.service';
import { createStatementUploadKey } from '../../src/core/storage/statement-upload';
import { StatementProcessor } from '../../src/modules/banking/queues/statement.processor';

const uploadKey = createStatementUploadKey('tenant-001');
const stmt = { id:'s1', fileName:'x.pdf', status:'PARSED', statementStartDate:'2026-06-01', statementEndDate:'2026-06-30', pageCount:1275, totalDebitsCents:1n, totalCreditsCents:2n };
function job(id='job-1', attemptsMade=0, attempts=2) {
  return { id, attemptsMade, opts:{attempts}, data:{tenantId:'tenant-001',userId:'user-001',dto:{fileName:'x.pdf',mimeType:'application/pdf',objectKey:uploadKey}}, updateProgress:vi.fn().mockResolvedValue(undefined) } as any;
}
function make(email:any, prisma:any, processImpl?:any) {
  const svc={processStatementUpload: processImpl||vi.fn().mockResolvedValue({statement:stmt,transactions:[],proposals:[],exceptions:[],lineCount:13781,proposalsCount:13781,exceptionsCount:500})};
  const storage={getObject:vi.fn().mockResolvedValue(Buffer.from('%PDF'))};
  return new StatementProcessor(svc as any, storage as any, email, prisma);
}
const prismaOk={user:{findUnique:vi.fn().mockResolvedValue({email:'owner@example.com',fullName:'Owner'})}};

describe('statement-ready email',()=>{
  it('email content: easy words, rows + link, no transaction details', async()=>{
    const svc=new EmailService({get:()=>undefined} as any);
    const spy=vi.spyOn(svc,'sendEmail').mockResolvedValue(true);
    await (svc as any).sendStatementReadyEmail('owner@example.com',{rows:13781,needOk:500});
    const arg=spy.mock.calls[0]![0] as any;
    expect(arg.subject).toContain('ready');
    expect(arg.text).toContain('13,781');
    expect(arg.text).toContain('https://crm.ghulam-mustafa.com/banking');
    expect(arg.text.toLowerCase()).not.toContain('payee');
  });
  it('no Resend key = log only, returns true, never throws', async()=>{
    const svc=new EmailService({get:()=>undefined} as any);
    await expect((svc as any).sendStatementReadyEmail('a@b.com',{rows:6,needOk:2})).resolves.toBe(true);
  });
  it('sends once on complete; duplicate complete does not double-email', async()=>{
    const email={sendStatementReadyEmail:vi.fn().mockResolvedValue(true),sendStatementFailedEmail:vi.fn()};
    const p=make(email,prismaOk);
    await p.process(job()); await p.process(job());
    expect(email.sendStatementReadyEmail).toHaveBeenCalledTimes(1);
    expect(email.sendStatementReadyEmail).toHaveBeenCalledWith('owner@example.com',expect.objectContaining({rows:13781}));
  });
  it('email failure never fails the job', async()=>{
    const email={sendStatementReadyEmail:vi.fn().mockRejectedValue(new Error('resend down')),sendStatementFailedEmail:vi.fn()};
    const p=make(email,prismaOk);
    await expect(p.process(job('job-2'))).resolves.toMatchObject({transactionCount:13781});
  });
  it('final failure emails plain message; retryable first attempt does not', async()=>{
    const email={sendStatementReadyEmail:vi.fn(),sendStatementFailedEmail:vi.fn().mockResolvedValue(true)};
    const fail=vi.fn().mockRejectedValue(new Error('Duplicate statement rejected'));
    await expect(make(email,prismaOk,fail).process(job('job-3'))).rejects.toThrow();
    expect(email.sendStatementFailedEmail).toHaveBeenCalledTimes(1);
    const email2={sendStatementReadyEmail:vi.fn(),sendStatementFailedEmail:vi.fn()};
    const transient=vi.fn().mockRejectedValue(new Error('ECONNRESET'));
    await expect(make(email2,prismaOk,transient).process(job('job-4',0,2))).rejects.toThrow('ECONNRESET');
    expect(email2.sendStatementFailedEmail).not.toHaveBeenCalled();
  });
  it('progress rowsSoFar is monotonic', async()=>{
    const email={sendStatementReadyEmail:vi.fn(),sendStatementFailedEmail:vi.fn()};
    const impl=vi.fn().mockImplementation(async(_t:any,_u:any,_d:any,opts:any)=>{
      await opts.onProgress({stage:'EXTRACTING',pagesDone:25,totalPages:100,rowsSoFar:200});
      await opts.onProgress({stage:'EXTRACTING',pagesDone:50,totalPages:100,rowsSoFar:150});
      return {statement:stmt,transactions:[],proposals:[],exceptions:[],lineCount:300,proposalsCount:0,exceptionsCount:0};
    });
    const j=job('job-5'); await make(email,prismaOk,impl).process(j);
    const rows=j.updateProgress.mock.calls.map((c:any)=>c[0]?.rowsSoFar).filter((v:any)=>typeof v==='number');
    expect(rows).toEqual([200,200]);
  });
});
