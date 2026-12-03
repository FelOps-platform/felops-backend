import { EventEmitter } from 'node:events';
import { lookup } from 'node:dns/promises';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { UnprocessableEntityError } from '@/errors/app-error.js';
import { validateAndHashKnowledgeFile } from '@/modules/knowledge/knowledge-file.validator.js';
import {
  assertUrlReachable,
  isBlockedIpAddress,
  normalizeAndHashUrl,
} from '@/modules/knowledge/knowledge-url.validator.js';

vi.mock('node:dns/promises', () => ({
  lookup: vi.fn(),
}));

function mockProbeRequests(
  outcomes: Array<{ statusCode: number; location?: string } | { error: Error }>,
) {
  let index = 0;
  const handler = (
    url: string | URL,
    options: https.RequestOptions,
    cb?: (res: http.IncomingMessage) => void,
  ) => {
    const req = new EventEmitter() as http.ClientRequest;
    req.end = (() => {
      const target = typeof url === 'string' ? new URL(url) : url;
      const runOutcome = () => {
        const next = outcomes[index++] ?? { statusCode: 200 };
        if ('error' in next) {
          req.emit('error', next.error);
          return;
        }
        const res = new EventEmitter() as http.IncomingMessage;
        res.statusCode = next.statusCode;
        res.headers = next.location ? { location: next.location } : {};
        res.destroy = (() => res) as http.IncomingMessage['destroy'];
        cb?.(res);
      };

      if (typeof options.lookup === 'function') {
        options.lookup(target.hostname, { all: true }, (err) => {
          if (err) {
            req.emit('error', err);
            return;
          }
          runOutcome();
        });
      } else {
        runOutcome();
      }
      return req;
    }) as http.ClientRequest['end'];
    return req;
  };

  return {
    httpsSpy: vi.spyOn(https, 'request').mockImplementation(handler as typeof https.request),
    httpSpy: vi.spyOn(http, 'request').mockImplementation(handler as typeof http.request),
  };
}

describe('knowledge-url.validator', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.mocked(lookup).mockReset();
  });

  it('normalizes scheme/host casing, default ports, fragments, utm_* params, and query order to the same hash', () => {
    const a = normalizeAndHashUrl(
      'HTTPS://Example.COM:443/docs?b=2&utm_source=google&a=1&UTM_CAMPAIGN=fall#section',
    );
    const b = normalizeAndHashUrl('https://example.com/docs?a=1&b=2');

    expect(a.normalizedUrl).toBe('https://example.com/docs?a=1&b=2');
    expect(a.contentHash).toBe(b.contentHash);
  });

  it('rejects non-http(s) schemes, embedded credentials, and URLs exceeding 2048 chars', () => {
    expect(() => normalizeAndHashUrl('ftp://example.com/file.txt')).toThrow(
      UnprocessableEntityError,
    );
    expect(() => normalizeAndHashUrl('javascript:alert(1)')).toThrow(UnprocessableEntityError);
    expect(() => normalizeAndHashUrl('https://user:pass@example.com/')).toThrow(
      UnprocessableEntityError,
    );

    const longUrl = `https://example.com/${'a'.repeat(2040)}`;
    try {
      normalizeAndHashUrl(longUrl);
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(UnprocessableEntityError);
      expect((err as UnprocessableEntityError).details).toEqual([
        { field: 'url', code: 'too_big' },
      ]);
    }
  });

  it('blocks private, loopback, link-local, metadata, CGNAT, and IPv4-mapped IPv6 addresses', () => {
    for (const blocked of [
      '127.0.0.1',
      '10.0.0.1',
      '172.16.0.1',
      '192.168.1.1',
      '169.254.169.254',
      '100.64.0.1',
      '0.0.0.0',
      '::1',
      '::',
      '::127.0.0.1',
      '::169.254.169.254',
      '::ffff:0:127.0.0.1',
      '64:ff9b::169.254.169.254',
      '64:ff9b:1::1',
      '2002:7f00:1::1',
      '2001::1',
      'fc00::1',
      'fd12:3456::1',
      'fe80::1',
      'fec0::1',
      '::ffff:127.0.0.1',
      '::ffff:169.254.169.254',
    ]) {
      expect(isBlockedIpAddress(blocked), blocked).toBe(true);
    }

    for (const allowed of ['93.184.216.34', '1.1.1.1', '2606:2800:220:1:248:1893:25c8:1946']) {
      expect(isBlockedIpAddress(allowed), allowed).toBe(false);
    }
  });

  it('follows up to 5 SSRF-checked redirects and blocks redirects to private IPs or >5 hops', async () => {
    vi.mocked(lookup).mockResolvedValue([{ address: '93.184.216.34', family: 4 }] as never);
    const { httpsSpy } = mockProbeRequests([
      { statusCode: 302, location: 'https://example.com/step-2' },
      { statusCode: 206 },
    ]);

    await expect(assertUrlReachable('https://example.com/start')).resolves.toBeUndefined();
    expect(httpsSpy).toHaveBeenCalledTimes(2);
    expect(httpsSpy).toHaveBeenCalledWith(
      expect.objectContaining({ href: 'https://example.com/start' }),
      expect.objectContaining({
        method: 'GET',
        headers: { Range: 'bytes=0-0' },
      }),
      expect.any(Function),
    );

    // Redirect to private IP must be rejected with url_not_allowed inside pinned lookup.
    vi.restoreAllMocks();
    mockProbeRequests([{ statusCode: 302, location: 'http://169.254.169.254/latest' }]);
    await expect(assertUrlReachable('https://example.com/ssrf')).rejects.toMatchObject({
      statusCode: 422,
      code: 'VALIDATION_ERROR',
      details: [{ field: 'url', code: 'url_not_allowed' }],
    });

    // Exceeding 5 redirects must fail with url_unreachable.
    vi.restoreAllMocks();
    mockProbeRequests(
      Array.from({ length: 6 }, (_unused, i) => ({
        statusCode: 302,
        location: `https://example.com/hop-${i}`,
      })),
    );
    await expect(assertUrlReachable('https://example.com/loop')).rejects.toMatchObject({
      statusCode: 422,
      code: 'VALIDATION_ERROR',
      details: [{ field: 'url', code: 'url_unreachable' }],
    });
  });

  it('maps request timeout / abort errors to url_unreachable and blocks trailing-dot internal hosts', async () => {
    await expect(assertUrlReachable('http://localhost./secret')).rejects.toMatchObject({
      statusCode: 422,
      code: 'VALIDATION_ERROR',
      details: [{ field: 'url', code: 'url_not_allowed' }],
    });
    await expect(
      assertUrlReachable('http://metadata.google.internal./computeMetadata/v1/'),
    ).rejects.toMatchObject({
      statusCode: 422,
      code: 'VALIDATION_ERROR',
      details: [{ field: 'url', code: 'url_not_allowed' }],
    });

    vi.mocked(lookup).mockResolvedValue([{ address: '93.184.216.34', family: 4 }] as never);
    mockProbeRequests([
      { error: new DOMException('Timed out', 'TimeoutError') as unknown as Error },
    ]);

    await expect(assertUrlReachable('https://example.com/slow')).rejects.toMatchObject({
      statusCode: 422,
      code: 'VALIDATION_ERROR',
      details: [{ field: 'url', code: 'url_unreachable' }],
    });
  });
});

describe('knowledge-file.validator', () => {
  it('validates PDF, DOCX, and UTF-8 TXT buffers by magic bytes and rejects empty or spoofed files', async () => {
    const pdf = await validateAndHashKnowledgeFile({
      buffer: Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n'),
      originalName: 'guide.pdf',
    });
    expect(pdf.fileType).toBe('pdf');
    expect(pdf.contentType).toBe('application/pdf');
    expect(pdf.contentHash).toHaveLength(64);

    const docx = await validateAndHashKnowledgeFile({
      buffer: Buffer.concat([
        Buffer.from([0x50, 0x4b, 0x03, 0x04]),
        Buffer.from('[Content_Types].xml...word/document.xml'),
      ]),
      originalName: 'handbook.docx',
    });
    expect(docx.fileType).toBe('docx');

    const txt = await validateAndHashKnowledgeFile({
      buffer: Buffer.from('Hello FelOps — UTF-8 text!\nLine 2.'),
      originalName: 'notes.txt',
    });
    expect(txt.fileType).toBe('txt');

    // Empty file -> empty_file
    await expect(validateAndHashKnowledgeFile({ buffer: Buffer.alloc(0) })).rejects.toMatchObject({
      statusCode: 422,
      details: [{ field: 'file', code: 'empty_file' }],
    });

    // Plain text spoofed as .pdf -> unsupported_file_type
    await expect(
      validateAndHashKnowledgeFile({
        buffer: Buffer.from('not actually a pdf'),
        originalName: 'spoof.pdf',
      }),
    ).rejects.toMatchObject({
      statusCode: 422,
      details: [{ field: 'file', code: 'unsupported_file_type' }],
    });

    // Generic ZIP without DOCX OOXML markers -> unsupported_file_type
    await expect(
      validateAndHashKnowledgeFile({
        buffer: Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from('random.bin')]),
        originalName: 'archive.docx',
      }),
    ).rejects.toMatchObject({
      statusCode: 422,
      details: [{ field: 'file', code: 'unsupported_file_type' }],
    });

    // Invalid UTF-8 binary bytes -> unsupported_file_type
    await expect(
      validateAndHashKnowledgeFile({
        buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        originalName: 'image.txt',
      }),
    ).rejects.toMatchObject({
      statusCode: 422,
      details: [{ field: 'file', code: 'unsupported_file_type' }],
    });
  });

  it('streams validation from disk across 64 KB chunk boundaries', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'felops-validator-'));
    try {
      const filePath = join(dir, 'boundary.docx');
      // Place [Content_Types].xml right across the 64 KB stream chunk boundary.
      const padding = Buffer.alloc(64 * 1024 - 8, 0x41);
      const docxBytes = Buffer.concat([
        Buffer.from([0x50, 0x4b, 0x03, 0x04]),
        padding,
        Buffer.from('[Content_Types].xml...word/document.xml'),
      ]);
      await writeFile(filePath, docxBytes);

      const fromDisk = await validateAndHashKnowledgeFile({
        filePath,
        originalName: 'boundary.docx',
      });
      const fromBuffer = await validateAndHashKnowledgeFile({
        buffer: docxBytes,
        originalName: 'boundary.docx',
      });

      expect(fromDisk).toEqual(fromBuffer);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
