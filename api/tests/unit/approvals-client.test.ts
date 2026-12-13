import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getLogger } from '@/config/logger.js';
import { submitApprovalDecision } from '@/infra/ai-service/approvals/approvals-client.js';
import type { SubmitApprovalDecisionInput } from '@/infra/ai-service/approvals/approvals-client.js';
import { initTestConfig } from '../helpers/test-runtime.js';

const fetchMock = vi.fn();
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function makeDecisionInput(
  overrides: Partial<SubmitApprovalDecisionInput> = {},
): SubmitApprovalDecisionInput {
  return {
    workspaceId: 7,
    approvalId: '550e8400-e29b-41d4-a716-446655440000',
    decision: 'approved',
    approverId: 77,
    note: null,
    agentConfig: {
      catalog_version: 1,
      name: 'Support Bot',
      instructions: {
        role: 'Help customers resolve order questions.',
        language_constraints: 'Follow the agent instructions and workspace policies.',
        locale: 'en',
        response_format: 'Concise and friendly.',
      },
      tools: [{ tool_key: 'shopify__refund_order', requires_approval: true }],
      knowledge_source_ids: [101, 102],
    },
    ...overrides,
  };
}

describe('ai-service approvals-client', () => {
  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
    initTestConfig();
  });

  describe('HTTP mode', () => {
    it('sends POST /workspaces/:id/approvals/:approvalId/decision, omits null note, and returns jobId', async () => {
      const input = makeDecisionInput({ note: null });
      fetchMock.mockResolvedValue(
        new Response(JSON.stringify({ job_id: 'c41d8a07-1234-4567-89ab-cdef01234567' }), {
          status: 202,
          headers: { 'content-type': 'application/json' },
        }),
      );

      const result = await submitApprovalDecision(input);

      expect(result).toEqual({ jobId: 'c41d8a07-1234-4567-89ab-cdef01234567' });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(url).toBe(
        'http://ai-service.test/workspaces/7/approvals/550e8400-e29b-41d4-a716-446655440000/decision',
      );
      expect(init.method).toBe('POST');
      expect(init.redirect).toBe('manual');
      expect(init.signal).toBeInstanceOf(AbortSignal);
      const headers = new Headers(init.headers);
      expect(headers.get('authorization')).toBe('Bearer test-backend-identity-token-32-chars-min!');
      expect(headers.get('content-type')).toBe('application/json');
      expect(headers.get('accept')).toBe('application/json');
      expect(JSON.parse(init.body as string)).toEqual({
        decision: 'approved',
        approver_id: 77,
        agent_config: input.agentConfig,
      });
    });

    it('includes note when non-null and URL-encodes approvalId', async () => {
      const input = makeDecisionInput({
        approvalId: 'approval/with space',
        decision: 'rejected',
        note: 'Refund exceeds policy limit',
      });
      fetchMock.mockResolvedValue(
        new Response(JSON.stringify({ job_id: 'job-999' }), { status: 202 }),
      );

      const result = await submitApprovalDecision(input);

      expect(result).toEqual({ jobId: 'job-999' });
      const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(url).toBe(
        'http://ai-service.test/workspaces/7/approvals/approval%2Fwith%20space/decision',
      );
      expect(JSON.parse(init.body as string)).toEqual({
        decision: 'rejected',
        approver_id: 77,
        note: 'Refund exceeds policy limit',
        agent_config: input.agentConfig,
      });
    });

    it('throws 503 UPSTREAM_UNAVAILABLE on network errors, 5xx, 429, and response-read timeouts', async () => {
      const input = makeDecisionInput();
      const expectedError = {
        statusCode: 503,
        code: 'UPSTREAM_UNAVAILABLE',
        details: [{ service: 'ai_service' }],
      };

      fetchMock.mockRejectedValueOnce(new Error('connect ECONNREFUSED'));
      await expect(submitApprovalDecision(input), 'network error').rejects.toMatchObject(
        expectedError,
      );

      fetchMock.mockResolvedValueOnce(new Response('Internal Error', { status: 503 }));
      await expect(submitApprovalDecision(input), '503 status').rejects.toMatchObject(
        expectedError,
      );

      fetchMock.mockResolvedValueOnce(new Response('Too Many Requests', { status: 429 }));
      await expect(submitApprovalDecision(input), '429 status').rejects.toMatchObject(
        expectedError,
      );

      const failingBody = new ReadableStream({
        start(controller) {
          controller.error(Object.assign(new Error('timed out'), { name: 'TimeoutError' }));
        },
      });
      fetchMock.mockResolvedValueOnce(new Response(failingBody, { status: 202 }));
      await expect(submitApprovalDecision(input), 'response-read timeout').rejects.toMatchObject(
        expectedError,
      );
    });

    it('throws 502 UPSTREAM_INVALID_RESPONSE on unexpected 2xx, 302 redirect, 4xx, non-JSON, or invalid 202 payload', async () => {
      const input = makeDecisionInput();
      const expectedError = {
        statusCode: 502,
        code: 'UPSTREAM_INVALID_RESPONSE',
      };

      fetchMock.mockResolvedValueOnce(
        new Response(JSON.stringify({ job_id: 'wrong-status' }), { status: 200 }),
      );
      await expect(submitApprovalDecision(input), 'unexpected 200').rejects.toMatchObject(
        expectedError,
      );

      fetchMock.mockResolvedValueOnce(new Response(null, { status: 302 }));
      await expect(submitApprovalDecision(input), '302 redirect').rejects.toMatchObject(
        expectedError,
      );

      fetchMock.mockResolvedValueOnce(new Response('Bad Request', { status: 400 }));
      await expect(submitApprovalDecision(input), '400 status').rejects.toMatchObject(
        expectedError,
      );

      fetchMock.mockResolvedValueOnce(new Response('not-json', { status: 202 }));
      await expect(submitApprovalDecision(input), 'non-JSON 202').rejects.toMatchObject(
        expectedError,
      );

      fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({}), { status: 202 }));
      await expect(submitApprovalDecision(input), 'missing job_id').rejects.toMatchObject(
        expectedError,
      );

      fetchMock.mockResolvedValueOnce(
        new Response(JSON.stringify({ job_id: '   ' }), { status: 202 }),
      );
      await expect(submitApprovalDecision(input), 'empty job_id').rejects.toMatchObject(
        expectedError,
      );
    });
  });

  describe('AI_SERVICE_MODE=mock', () => {
    beforeEach(() => {
      initTestConfig({
        AI_SERVICE_MODE: 'mock',
        AI_SERVICE_BASE_URL: undefined,
        BACKEND_IDENTITY_TOKEN: undefined,
      });
    });

    it('returns a valid UUID jobId without calling fetch and omits note from logs', async () => {
      const infoSpy = vi.spyOn(getLogger(), 'info');
      const input = makeDecisionInput({ note: 'Sensitive reviewer note' });

      const result = await submitApprovalDecision(input);

      expect(result.jobId).toMatch(UUID_REGEX);
      expect(fetchMock).not.toHaveBeenCalled();
      expect(infoSpy).toHaveBeenCalledTimes(1);
      const [loggedPayload] = infoSpy.mock.calls[0] as [Record<string, unknown>, string];
      expect(loggedPayload).toEqual({
        workspaceId: input.workspaceId,
        approvalId: input.approvalId,
        decision: input.decision,
        jobId: result.jobId,
      });
      expect(loggedPayload).not.toHaveProperty('note');
    });
  });
});
