import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getLogger } from '@/config/logger.js';
import {
  dispatchKnowledgeSource,
  purgeKnowledgeSource,
  retryKnowledgeSourceIngestion,
} from '@/infra/ai-service/knowledge-client.js';
import {
  clearPendingMockIngestions,
  MOCK_INGESTION_DELAY_MS,
  registerMockIngestionCompletionHandler,
} from '@/infra/ai-service/knowledge-mock-client.js';
import { initTestConfig } from '../helpers/test-runtime.js';

const fetchMock = vi.fn();

describe('ai-service knowledge-client', () => {
  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
    initTestConfig();
  });

  describe('dispatchKnowledgeSource', () => {
    it('sends POST /workspaces/:id/knowledge-sources with bearer token and omits null description', async () => {
      fetchMock.mockResolvedValue(
        new Response(JSON.stringify({ source_id: 101, status: 'processing' }), {
          status: 202,
          headers: { 'content-type': 'application/json' },
        }),
      );

      await dispatchKnowledgeSource({
        workspaceId: 7,
        sourceId: 101,
        type: 'pdf',
        ref: 'https://signed.example.test/doc.pdf',
        name: 'Company Policies',
        description: null,
      });

      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(url).toBe('http://ai-service.test/workspaces/7/knowledge-sources');
      expect(init.method).toBe('POST');
      expect(init.redirect).toBe('manual');
      expect(init.signal).toBeInstanceOf(AbortSignal);
      expect(new Headers(init.headers).get('authorization')).toBe(
        'Bearer test-backend-identity-token-32-chars-min!',
      );
      expect(JSON.parse(init.body as string)).toEqual({
        source_id: 101,
        type: 'pdf',
        ref: 'https://signed.example.test/doc.pdf',
        name: 'Company Policies',
      });
    });

    it('includes description when non-null', async () => {
      fetchMock.mockResolvedValue(
        new Response(JSON.stringify({ source_id: 102, status: 'processing' }), { status: 202 }),
      );

      await dispatchKnowledgeSource({
        workspaceId: 7,
        sourceId: 102,
        type: 'url',
        ref: 'https://docs.example.com',
        name: 'Docs',
        description: 'Product guide',
      });

      const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(JSON.parse(init.body as string)).toMatchObject({ description: 'Product guide' });
    });

    it('throws 503 UPSTREAM_UNAVAILABLE on network errors and 5xx responses', async () => {
      fetchMock.mockRejectedValueOnce(new Error('connect ECONNREFUSED'));

      await expect(
        dispatchKnowledgeSource({
          workspaceId: 7,
          sourceId: 101,
          type: 'url',
          ref: 'https://docs.example.com',
          name: 'Docs',
          description: null,
        }),
      ).rejects.toMatchObject({
        statusCode: 503,
        code: 'UPSTREAM_UNAVAILABLE',
        details: [{ service: 'ai_service' }],
      });

      fetchMock.mockResolvedValueOnce(new Response('Internal Error', { status: 503 }));

      await expect(
        dispatchKnowledgeSource({
          workspaceId: 7,
          sourceId: 101,
          type: 'url',
          ref: 'https://docs.example.com',
          name: 'Docs',
          description: null,
        }),
      ).rejects.toMatchObject({
        statusCode: 503,
        code: 'UPSTREAM_UNAVAILABLE',
        details: [{ service: 'ai_service' }],
      });
      fetchMock.mockResolvedValueOnce(new Response('Too Many Requests', { status: 429 }));

      await expect(
        dispatchKnowledgeSource({
          workspaceId: 7,
          sourceId: 101,
          type: 'url',
          ref: 'https://docs.example.com',
          name: 'Docs',
          description: null,
        }),
      ).rejects.toMatchObject({
        statusCode: 503,
        code: 'UPSTREAM_UNAVAILABLE',
        details: [{ service: 'ai_service' }],
      });

      const timeoutResponse = new Response(null, { status: 202 });
      vi.spyOn(timeoutResponse, 'json').mockRejectedValueOnce(
        Object.assign(new Error('timed out'), { name: 'TimeoutError' }),
      );
      fetchMock.mockResolvedValueOnce(timeoutResponse);

      await expect(
        dispatchKnowledgeSource({
          workspaceId: 7,
          sourceId: 101,
          type: 'url',
          ref: 'https://docs.example.com',
          name: 'Docs',
          description: null,
        }),
      ).rejects.toMatchObject({
        statusCode: 503,
        code: 'UPSTREAM_UNAVAILABLE',
        details: [{ service: 'ai_service' }],
      });
    });

    it('throws 502 UPSTREAM_INVALID_RESPONSE on redirect, malformed, or mismatched 202 payload', async () => {
      fetchMock.mockResolvedValueOnce(new Response(null, { status: 302 }));

      await expect(
        dispatchKnowledgeSource({
          workspaceId: 7,
          sourceId: 101,
          type: 'url',
          ref: 'https://docs.example.com',
          name: 'Docs',
          description: null,
        }),
      ).rejects.toMatchObject({
        statusCode: 502,
        code: 'UPSTREAM_INVALID_RESPONSE',
      });

      fetchMock.mockResolvedValueOnce(new Response('not-json', { status: 202 }));

      await expect(
        dispatchKnowledgeSource({
          workspaceId: 7,
          sourceId: 101,
          type: 'url',
          ref: 'https://docs.example.com',
          name: 'Docs',
          description: null,
        }),
      ).rejects.toMatchObject({
        statusCode: 502,
        code: 'UPSTREAM_INVALID_RESPONSE',
      });

      fetchMock.mockResolvedValueOnce(
        new Response(JSON.stringify({ source_id: 999, status: 'processing' }), { status: 202 }),
      );

      await expect(
        dispatchKnowledgeSource({
          workspaceId: 7,
          sourceId: 101,
          type: 'url',
          ref: 'https://docs.example.com',
          name: 'Docs',
          description: null,
        }),
      ).rejects.toMatchObject({
        statusCode: 502,
        code: 'UPSTREAM_INVALID_RESPONSE',
      });

      fetchMock.mockResolvedValueOnce(
        new Response(JSON.stringify({ source_id: 101, status: 'failed' }), { status: 202 }),
      );

      await expect(
        dispatchKnowledgeSource({
          workspaceId: 7,
          sourceId: 101,
          type: 'url',
          ref: 'https://docs.example.com',
          name: 'Docs',
          description: null,
        }),
      ).rejects.toMatchObject({
        statusCode: 502,
        code: 'UPSTREAM_INVALID_RESPONSE',
      });
    });
  });

  describe('retryKnowledgeSourceIngestion', () => {
    it('sends POST /workspaces/:id/knowledge-sources/:sourceId/retry with ref or empty body and accepts 202', async () => {
      fetchMock.mockResolvedValueOnce(new Response(null, { status: 202 }));
      fetchMock.mockResolvedValueOnce(new Response(null, { status: 202 }));

      await retryKnowledgeSourceIngestion({
        workspaceId: 7,
        sourceId: 101,
        ref: 'https://fresh-signed.example.test/doc.pdf',
      });

      const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(url).toBe('http://ai-service.test/workspaces/7/knowledge-sources/101/retry');
      expect(init.method).toBe('POST');
      expect(JSON.parse(init.body as string)).toEqual({
        ref: 'https://fresh-signed.example.test/doc.pdf',
      });

      await retryKnowledgeSourceIngestion({ workspaceId: 7, sourceId: 101 });
      const [, secondInit] = fetchMock.mock.calls[1] as [string, RequestInit];
      expect(JSON.parse(secondInit.body as string)).toEqual({});
    });

    it('throws 503 on 5xx and 502 on unexpected 4xx', async () => {
      fetchMock.mockResolvedValueOnce(new Response(null, { status: 502 }));
      await expect(
        retryKnowledgeSourceIngestion({ workspaceId: 7, sourceId: 101 }),
      ).rejects.toMatchObject({
        statusCode: 503,
        code: 'UPSTREAM_UNAVAILABLE',
        details: [{ service: 'ai_service' }],
      });

      fetchMock.mockResolvedValueOnce(new Response(null, { status: 400 }));
      await expect(
        retryKnowledgeSourceIngestion({ workspaceId: 7, sourceId: 101 }),
      ).rejects.toMatchObject({
        statusCode: 502,
        code: 'UPSTREAM_INVALID_RESPONSE',
      });
    });
  });

  describe('purgeKnowledgeSource', () => {
    it('accepts 204, 200, and idempotent 404 responses', async () => {
      fetchMock
        .mockResolvedValueOnce(new Response(null, { status: 204 }))
        .mockResolvedValueOnce(new Response(null, { status: 200 }))
        .mockResolvedValueOnce(new Response(null, { status: 404 }));

      await expect(
        purgeKnowledgeSource({ workspaceId: 7, sourceId: 101 }),
      ).resolves.toBeUndefined();
      await expect(
        purgeKnowledgeSource({ workspaceId: 7, sourceId: 101 }),
      ).resolves.toBeUndefined();
      await expect(
        purgeKnowledgeSource({ workspaceId: 7, sourceId: 101 }),
      ).resolves.toBeUndefined();

      const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(url).toBe('http://ai-service.test/workspaces/7/knowledge-sources/101');
      expect(init.method).toBe('DELETE');
    });

    it('throws 503 UPSTREAM_UNAVAILABLE on 5xx or network failure', async () => {
      fetchMock.mockResolvedValueOnce(new Response(null, { status: 503 }));

      await expect(purgeKnowledgeSource({ workspaceId: 7, sourceId: 101 })).rejects.toMatchObject({
        statusCode: 503,
        code: 'UPSTREAM_UNAVAILABLE',
        details: [{ service: 'ai_service' }],
      });

      fetchMock.mockRejectedValueOnce(new Error('connect ECONNREFUSED'));

      await expect(purgeKnowledgeSource({ workspaceId: 7, sourceId: 101 })).rejects.toMatchObject({
        statusCode: 503,
        code: 'UPSTREAM_UNAVAILABLE',
        details: [{ service: 'ai_service' }],
      });
    });
  });

  describe('AI_SERVICE_MODE=mock', () => {
    beforeEach(() => {
      initTestConfig({
        AI_SERVICE_MODE: 'mock',
        AI_SERVICE_BASE_URL: undefined,
        BACKEND_IDENTITY_TOKEN: undefined,
      });
      registerMockIngestionCompletionHandler(null);
      clearPendingMockIngestions();
    });

    afterEach(() => {
      vi.useRealTimers();
      vi.restoreAllMocks();
      registerMockIngestionCompletionHandler(null);
      clearPendingMockIngestions();
    });

    it('accepts dispatch, retry, and purge without making outbound HTTP calls', async () => {
      await expect(
        dispatchKnowledgeSource({
          workspaceId: 7,
          sourceId: 101,
          type: 'pdf',
          ref: 'https://signed.example.test/doc.pdf',
          name: 'Policies',
          description: null,
        }),
      ).resolves.toBeUndefined();
      await expect(
        retryKnowledgeSourceIngestion({ workspaceId: 7, sourceId: 102 }),
      ).resolves.toBeUndefined();
      await expect(
        purgeKnowledgeSource({ workspaceId: 7, sourceId: 103 }),
      ).resolves.toBeUndefined();

      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('triggers completion callback after ~1s on dispatch/retry, cancels on purge, and catches handler rejections', async () => {
      vi.useFakeTimers();
      const handler = vi.fn().mockResolvedValue(undefined);
      registerMockIngestionCompletionHandler(handler);

      await dispatchKnowledgeSource({
        workspaceId: 7,
        sourceId: 101,
        type: 'pdf',
        ref: 'https://signed.example.test/doc.pdf',
        name: 'Policies',
        description: null,
      });
      await retryKnowledgeSourceIngestion({ workspaceId: 7, sourceId: 102 });
      await dispatchKnowledgeSource({
        workspaceId: 7,
        sourceId: 103,
        type: 'url',
        ref: 'https://example.com',
        name: 'Site',
        description: null,
      });
      await purgeKnowledgeSource({ workspaceId: 7, sourceId: 103 });

      await vi.advanceTimersByTimeAsync(MOCK_INGESTION_DELAY_MS - 1);
      expect(handler).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(1);
      expect(handler).toHaveBeenCalledTimes(2);
      expect(handler).toHaveBeenCalledWith({
        workspaceId: 7,
        sourceId: 101,
        status: 'ready',
        chunks: 1,
        error: null,
      });
      expect(handler).toHaveBeenCalledWith({
        workspaceId: 7,
        sourceId: 102,
        status: 'ready',
        chunks: 1,
        error: null,
      });

      const errorSpy = vi.spyOn(getLogger(), 'error');
      registerMockIngestionCompletionHandler(async () => {
        throw new Error('simulated callback failure');
      });

      await retryKnowledgeSourceIngestion({ workspaceId: 7, sourceId: 104 });
      await vi.advanceTimersByTimeAsync(MOCK_INGESTION_DELAY_MS);
      expect(errorSpy).toHaveBeenCalledTimes(1);
    });
  });
});
