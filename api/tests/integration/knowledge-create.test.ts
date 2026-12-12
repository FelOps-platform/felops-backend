import { EventEmitter } from 'node:events';
import { lookup } from 'node:dns/promises';
import type http from 'node:http';
import https from 'node:https';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '@/app.js';
import { getDb } from '@/config/db.js';
import { knowledgeSources } from '@/database/knowledge.js';
import { ServiceUnavailableError } from '@/errors/app-error.js';
import { dispatchKnowledgeSource } from '@/infra/ai-service/knowledge/knowledge-client.js';
import {
  createPresignedDownloadUrl,
  deleteObject,
  putObject,
} from '@/infra/storage/object-storage.js';
import * as knowledgeRepository from '@/modules/knowledge/knowledge.repository.js';
import { createTestRuntime, seedOwner } from '../helpers/test-runtime.js';
import type { TestRuntime } from '../helpers/test-runtime.js';

vi.mock('node:dns/promises', () => ({
  lookup: vi.fn(),
}));

vi.mock('@/infra/ai-service/knowledge/knowledge-client.js', () => ({
  dispatchKnowledgeSource: vi.fn(),
  retryKnowledgeSourceIngestion: vi.fn(),
  purgeKnowledgeSource: vi.fn(),
}));

vi.mock('@/infra/storage/object-storage.js', () => ({
  initObjectStorage: vi.fn(),
  putObject: vi.fn(),
  createPresignedDownloadUrl: vi.fn(),
  deleteObject: vi.fn(),
}));

const SAMPLE_PDF = Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n');
const SAMPLE_DOCX = Buffer.concat([
  Buffer.from([0x50, 0x4b, 0x03, 0x04]),
  Buffer.from('[Content_Types].xml word/document.xml'),
]);
const SAMPLE_TXT = Buffer.from('Return policy: 30-day refunds.');

describe('POST /api/v1/workspaces/:workspaceId/knowledge', () => {
  let runtime: TestRuntime;
  let app: ReturnType<typeof createApp>;

  beforeAll(async () => {
    runtime = await createTestRuntime();
    app = createApp();
  });

  let httpsProbeSpy: ReturnType<typeof vi.spyOn>;

  function mockHttpsProbeStatus(statusCode: number) {
    return vi.spyOn(https, 'request').mockImplementation(((
      url: string | URL,
      options: https.RequestOptions,
      cb?: (res: http.IncomingMessage) => void,
    ) => {
      const req = new EventEmitter() as http.ClientRequest;
      req.end = (() => {
        const target = typeof url === 'string' ? new URL(url) : url;
        const deliver = () => {
          const res = new EventEmitter() as http.IncomingMessage;
          res.statusCode = statusCode;
          res.headers = {};
          res.destroy = (() => res) as http.IncomingMessage['destroy'];
          cb?.(res);
        };
        if (typeof options.lookup === 'function') {
          options.lookup(target.hostname, { all: true }, (err) => {
            if (err) {
              req.emit('error', err);
              return;
            }
            deliver();
          });
        } else {
          deliver();
        }
        return req;
      }) as http.ClientRequest['end'];
      return req;
    }) as typeof https.request);
  }

  beforeEach(async () => {
    await runtime.reset();
    vi.mocked(lookup)
      .mockReset()
      .mockResolvedValue([{ address: '93.184.216.34', family: 4 }] as never);
    vi.mocked(dispatchKnowledgeSource).mockReset().mockResolvedValue(undefined);
    vi.mocked(putObject).mockReset().mockResolvedValue(undefined);
    vi.mocked(createPresignedDownloadUrl)
      .mockReset()
      .mockResolvedValue('https://res.cloudinary.com/signed-create');
    vi.mocked(deleteObject).mockReset().mockResolvedValue(undefined);
    httpsProbeSpy = mockHttpsProbeStatus(206);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await runtime.close();
  });

  it('rejects unauthenticated callers with 401 and non-owners with 404', async () => {
    const owner = await seedOwner({ email: 'create-owner@acme.com' });
    const other = await seedOwner({ email: 'create-other@acme.com', workspaceName: 'Other' });

    const unauth = await request(app)
      .post(`/api/v1/workspaces/${owner.workspace.id}/knowledge`)
      .send({ name: 'FAQ', url: 'https://example.com/faq' });
    expect(unauth.status).toBe(401);

    const nonOwner = await request(app)
      .post(`/api/v1/workspaces/${owner.workspace.id}/knowledge`)
      .set('Authorization', `Bearer ${other.token}`)
      .send({ name: 'FAQ', url: 'https://example.com/faq' });
    expect(nonOwner.status).toBe(404);
    expect(nonOwner.body).toEqual({
      error: { code: 'NOT_FOUND', details: [{ resource: 'workspace' }] },
    });
  });

  it('creates a URL source via JSON and rejects normalized duplicates before probing', async () => {
    const owner = await seedOwner({ email: 'url-create@acme.com' });

    const created = await request(app)
      .post(`/api/v1/workspaces/${owner.workspace.id}/knowledge`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({
        name: 'Help Center',
        description: 'Public help docs',
        url: 'HTTPS://Example.COM:443/faq?b=2&utm_source=ads&a=1#top',
      });

    expect(created.status).toBe(202);
    expect(created.body.data).toMatchObject({
      name: 'Help Center',
      description: 'Public help docs',
      type: 'url',
      availability: 'processing',
      assignedAgentsCount: 0,
    });
    expect(dispatchKnowledgeSource).toHaveBeenCalledWith({
      workspaceId: owner.workspace.id,
      sourceId: created.body.data.id,
      type: 'url',
      ref: 'https://example.com/faq?a=1&b=2',
      name: 'Help Center',
      description: 'Public help docs',
    });

    // Submitting an equivalent URL must fail with 409 DUPLICATE_SOURCE without probing again.
    httpsProbeSpy.mockClear();

    const duplicate = await request(app)
      .post(`/api/v1/workspaces/${owner.workspace.id}/knowledge`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({
        name: 'Duplicate Help Center',
        url: 'https://example.com/faq?a=1&b=2',
      });

    expect(duplicate.status).toBe(409);
    expect(duplicate.body).toEqual({
      error: {
        code: 'DUPLICATE_SOURCE',
        details: [
          {
            sourceId: created.body.data.id,
            name: 'Help Center',
            availability: 'processing',
          },
        ],
      },
    });
    expect(httpsProbeSpy).not.toHaveBeenCalled();
  });

  it('creates a URL source via multipart/form-data and rejects private or unreachable URLs', async () => {
    const owner = await seedOwner({ email: 'url-multipart@acme.com' });

    const ok = await request(app)
      .post(`/api/v1/workspaces/${owner.workspace.id}/knowledge`)
      .set('Authorization', `Bearer ${owner.token}`)
      .field('name', 'Status Page')
      .field('url', 'https://example.com/status');
    expect(ok.status).toBe(202);
    expect(ok.body.data.type).toBe('url');

    const privateUrl = await request(app)
      .post(`/api/v1/workspaces/${owner.workspace.id}/knowledge`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ name: 'Internal', url: 'http://127.0.0.1:8080/secret' });
    expect(privateUrl.status).toBe(422);
    expect(privateUrl.body).toEqual({
      error: { code: 'VALIDATION_ERROR', details: [{ field: 'url', code: 'url_not_allowed' }] },
    });

    httpsProbeSpy.mockRestore();
    mockHttpsProbeStatus(404);
    const unreachable = await request(app)
      .post(`/api/v1/workspaces/${owner.workspace.id}/knowledge`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ name: 'Missing', url: 'https://example.com/404' });
    expect(unreachable.status).toBe(422);
    expect(unreachable.body).toEqual({
      error: { code: 'VALIDATION_ERROR', details: [{ field: 'url', code: 'url_unreachable' }] },
    });
  });

  it('creates PDF, DOCX, and TXT sources via multipart/form-data and rejects duplicate files without uploading', async () => {
    const owner = await seedOwner({ email: 'file-create@acme.com' });

    const pdfRes = await request(app)
      .post(`/api/v1/workspaces/${owner.workspace.id}/knowledge`)
      .set('Authorization', `Bearer ${owner.token}`)
      .field('name', 'Guide PDF')
      .attach('file', SAMPLE_PDF, 'guide.pdf');

    expect(pdfRes.status).toBe(202);
    expect(pdfRes.body.data).toMatchObject({
      name: 'Guide PDF',
      type: 'pdf',
      availability: 'processing',
      assignedAgentsCount: 0,
    });
    expect(putObject).toHaveBeenCalledTimes(1);
    const uploadedKey = vi.mocked(putObject).mock.calls[0][0].key;
    expect(uploadedKey).toMatch(
      new RegExp(`^workspaces/${owner.workspace.id}/knowledge/[0-9a-f-]+\\.pdf$`),
    );
    expect(createPresignedDownloadUrl).toHaveBeenCalledWith({
      key: uploadedKey,
      expiresInSeconds: 1800,
    });
    expect(dispatchKnowledgeSource).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: owner.workspace.id,
        sourceId: pdfRes.body.data.id,
        type: 'pdf',
        ref: 'https://res.cloudinary.com/signed-create',
      }),
    );

    const docxRes = await request(app)
      .post(`/api/v1/workspaces/${owner.workspace.id}/knowledge`)
      .set('Authorization', `Bearer ${owner.token}`)
      .field('name', 'Handbook DOCX')
      .attach('file', SAMPLE_DOCX, 'handbook.docx');
    expect(docxRes.status).toBe(202);
    expect(docxRes.body.data.type).toBe('docx');

    const txtRes = await request(app)
      .post(`/api/v1/workspaces/${owner.workspace.id}/knowledge`)
      .set('Authorization', `Bearer ${owner.token}`)
      .field('name', 'Policy TXT')
      .attach('file', SAMPLE_TXT, 'policy.txt');
    expect(txtRes.status).toBe(202);
    expect(txtRes.body.data.type).toBe('txt');

    // Duplicate PDF upload must return 409 DUPLICATE_SOURCE and NOT call putObject.
    vi.mocked(putObject).mockClear();
    const dupPdf = await request(app)
      .post(`/api/v1/workspaces/${owner.workspace.id}/knowledge`)
      .set('Authorization', `Bearer ${owner.token}`)
      .field('name', 'Guide PDF Copy')
      .attach('file', SAMPLE_PDF, 'guide-copy.pdf');

    expect(dupPdf.status).toBe(409);
    expect(dupPdf.body).toEqual({
      error: {
        code: 'DUPLICATE_SOURCE',
        details: [
          {
            sourceId: pdfRes.body.data.id,
            name: 'Guide PDF',
            availability: 'processing',
          },
        ],
      },
    });
    expect(putObject).not.toHaveBeenCalled();
  });

  it('rejects empty files, spoofed files, >10 MB uploads, and missing/both file+url', async () => {
    const owner = await seedOwner({ email: 'file-errors@acme.com' });

    const empty = await request(app)
      .post(`/api/v1/workspaces/${owner.workspace.id}/knowledge`)
      .set('Authorization', `Bearer ${owner.token}`)
      .field('name', 'Empty')
      .attach('file', Buffer.alloc(0), 'empty.txt');
    expect(empty.status).toBe(422);
    expect(empty.body).toEqual({
      error: { code: 'VALIDATION_ERROR', details: [{ field: 'file', code: 'empty_file' }] },
    });

    const spoofed = await request(app)
      .post(`/api/v1/workspaces/${owner.workspace.id}/knowledge`)
      .set('Authorization', `Bearer ${owner.token}`)
      .field('name', 'Spoof')
      .attach('file', Buffer.from('plain text masquerading as pdf'), 'spoof.pdf');
    expect(spoofed.status).toBe(422);
    expect(spoofed.body).toEqual({
      error: {
        code: 'VALIDATION_ERROR',
        details: [{ field: 'file', code: 'unsupported_file_type' }],
      },
    });

    const oversized = await request(app)
      .post(`/api/v1/workspaces/${owner.workspace.id}/knowledge`)
      .set('Authorization', `Bearer ${owner.token}`)
      .field('name', 'Huge')
      .attach('file', Buffer.alloc(10 * 1024 * 1024 + 1, 0x41), 'huge.txt');
    expect(oversized.status).toBe(413);
    expect(oversized.body).toEqual({ error: { code: 'PAYLOAD_TOO_LARGE' } });

    const neither = await request(app)
      .post(`/api/v1/workspaces/${owner.workspace.id}/knowledge`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ name: 'Missing Content' });
    expect(neither.status).toBe(422);

    const both = await request(app)
      .post(`/api/v1/workspaces/${owner.workspace.id}/knowledge`)
      .set('Authorization', `Bearer ${owner.token}`)
      .field('name', 'Both')
      .field('url', 'https://example.com/both')
      .attach('file', SAMPLE_TXT, 'both.txt');
    expect(both.status).toBe(422);
  });

  it('cleans up uploaded blob on PG 23505 race and returns 409 DUPLICATE_SOURCE', async () => {
    const owner = await seedOwner({ email: 'race-23505@acme.com' });

    const first = await request(app)
      .post(`/api/v1/workspaces/${owner.workspace.id}/knowledge`)
      .set('Authorization', `Bearer ${owner.token}`)
      .field('name', 'First Copy')
      .attach('file', SAMPLE_PDF, 'first.pdf');
    expect(first.status).toBe(202);

    // Simulate pre-check missing the concurrent insert, causing insertKnowledgeSource to hit 23505.
    const realFindByHash = knowledgeRepository.findKnowledgeSourceByHash;
    vi.spyOn(knowledgeRepository, 'findKnowledgeSourceByHash')
      .mockResolvedValueOnce(null)
      .mockImplementation((input, tx) => realFindByHash(input, tx));

    vi.mocked(putObject).mockClear();
    vi.mocked(deleteObject).mockClear();

    const raced = await request(app)
      .post(`/api/v1/workspaces/${owner.workspace.id}/knowledge`)
      .set('Authorization', `Bearer ${owner.token}`)
      .field('name', 'Second Copy')
      .attach('file', SAMPLE_PDF, 'second.pdf');

    expect(raced.status).toBe(409);
    expect(raced.body).toEqual({
      error: {
        code: 'DUPLICATE_SOURCE',
        details: [
          {
            sourceId: first.body.data.id,
            name: 'First Copy',
            availability: 'processing',
          },
        ],
      },
    });
    expect(putObject).toHaveBeenCalledTimes(1);
    const orphanKey = vi.mocked(putObject).mock.calls[0][0].key;
    expect(deleteObject).toHaveBeenCalledWith({ key: orphanKey });
  });

  it('cleans up DB row and uploaded blob when AI dispatch fails with 503', async () => {
    const owner = await seedOwner({ email: 'dispatch-fail@acme.com' });
    vi.mocked(dispatchKnowledgeSource).mockRejectedValueOnce(
      new ServiceUnavailableError('AI offline', 'UPSTREAM_UNAVAILABLE', [
        { service: 'ai_service' },
      ]),
    );

    const res = await request(app)
      .post(`/api/v1/workspaces/${owner.workspace.id}/knowledge`)
      .set('Authorization', `Bearer ${owner.token}`)
      .field('name', 'Will Rollback')
      .attach('file', SAMPLE_PDF, 'rollback.pdf');

    expect(res.status).toBe(503);
    expect(res.body).toEqual({
      error: { code: 'UPSTREAM_UNAVAILABLE', details: [{ service: 'ai_service' }] },
    });

    const uploadedKey = vi.mocked(putObject).mock.calls[0][0].key;
    expect(deleteObject).toHaveBeenCalledWith({ key: uploadedKey });

    const remaining = await getDb()
      .select()
      .from(knowledgeSources)
      .where(eq(knowledgeSources.workspaceId, owner.workspace.id));
    expect(remaining).toHaveLength(0);
  });
});
