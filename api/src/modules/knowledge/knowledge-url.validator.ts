import { createHash } from 'node:crypto';
import type { LookupAddress } from 'node:dns';
import { lookup } from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import { isIP } from 'node:net';
import { UnprocessableEntityError } from '../../errors/app-error.js';
import {
  MAX_KNOWLEDGE_URL_LENGTH,
  URL_PROBE_MAX_REDIRECTS,
  URL_PROBE_TIMEOUT_MS,
} from './knowledge.constants.js';

export interface NormalizedUrlResult {
  normalizedUrl: string;
  contentHash: string;
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

export function normalizeAndHashUrl(rawUrl: string): NormalizedUrlResult {
  const parsed = parseAllowedHttpUrl(rawUrl);

  parsed.hash = '';

  const filteredParams = Array.from(parsed.searchParams.entries())
    .filter(([key]) => !key.toLowerCase().startsWith('utm_'))
    .sort(([keyA, valA], [keyB, valB]) => {
      if (keyA !== keyB) {
        return keyA < keyB ? -1 : 1;
      }
      if (valA === valB) {
        return 0;
      }
      return valA < valB ? -1 : 1;
    });

  parsed.search = '';
  for (const [key, value] of filteredParams) {
    parsed.searchParams.append(key, value);
  }

  const normalizedUrl = parsed.toString();
  if (normalizedUrl.length > MAX_KNOWLEDGE_URL_LENGTH) {
    throw new UnprocessableEntityError('URL exceeds maximum length', 'VALIDATION_ERROR', [
      { field: 'url', code: 'too_big' },
    ]);
  }

  const contentHash = createHash('sha256').update(normalizedUrl).digest('hex');
  return { normalizedUrl, contentHash };
}

export async function assertUrlReachable(normalizedUrl: string): Promise<void> {
  const signal = AbortSignal.timeout(URL_PROBE_TIMEOUT_MS);
  let currentUrl = normalizedUrl;

  for (let redirects = 0; redirects <= URL_PROBE_MAX_REDIRECTS; redirects += 1) {
    const parsed = parseAllowedHttpUrl(currentUrl);
    const response = await probeOnceWithPinnedLookup(parsed, signal);

    if (REDIRECT_STATUSES.has(response.statusCode)) {
      const location = response.location;
      if (!location || redirects >= URL_PROBE_MAX_REDIRECTS) {
        throw urlUnreachableError();
      }
      try {
        currentUrl = new URL(location, parsed).toString();
      } catch (err) {
        throw urlNotAllowedError(err);
      }
      continue;
    }

    // 2xx (including 206 Partial Content) and 416 (resource exists, range rejected) count as reachable.
    if ((response.statusCode >= 200 && response.statusCode < 300) || response.statusCode === 416) {
      return;
    }

    throw urlUnreachableError();
  }

  throw urlUnreachableError();
}

export function isBlockedIpAddress(rawIp: string): boolean {
  const ip = stripZoneId(rawIp).toLowerCase();
  const family = isIP(ip);
  if (family === 4) {
    return isBlockedIpv4(ip);
  }
  if (family === 6) {
    return isBlockedIpv6(ip);
  }
  return true;
}

function parseAllowedHttpUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch (err) {
    throw urlNotAllowedError(err);
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw urlNotAllowedError();
  }
  if (parsed.username || parsed.password || !parsed.hostname) {
    throw urlNotAllowedError();
  }

  return parsed;
}

function probeOnceWithPinnedLookup(
  parsed: URL,
  signal: AbortSignal,
): Promise<{ statusCode: number; location: string | undefined }> {
  // Reject blocked hostnames and literal private IPs upfront (net.connect skips lookup for IP literals).
  const normalizedHost = normalizeHostname(parsed.hostname);
  assertAllowedHostname(normalizedHost);
  if (isIP(stripZoneId(normalizedHost)) !== 0 && isBlockedIpAddress(normalizedHost)) {
    return Promise.reject(urlNotAllowedError());
  }

  const transport = parsed.protocol === 'https:' ? https : http;

  return new Promise((resolve, reject) => {
    let settled = false;
    const finishError = (err: unknown) => {
      if (settled) {
        return;
      }
      settled = true;
      reject(err instanceof UnprocessableEntityError ? err : urlUnreachableError(err));
    };

    const req = transport.request(
      parsed,
      {
        method: 'GET',
        headers: { Range: 'bytes=0-0' },
        signal,
        // Pin DNS resolution inside the socket connect path to eliminate DNS-rebinding TOCTOU.
        lookup: (rawHostname, options, callback) => {
          void resolvePublicAddresses(rawHostname, signal)
            .then((records) => {
              if (options.all) {
                callback(null, records);
                return;
              }
              callback(null, records[0].address, records[0].family);
            })
            .catch((err: unknown) => {
              const error = err instanceof Error ? err : new Error(String(err));
              callback(error, '', 4);
            });
        },
      },
      (res) => {
        // Discard body immediately; we only verify reachability, never buffer remote pages.
        res.destroy();
        if (settled) {
          return;
        }
        settled = true;
        const rawLocation = res.headers.location;
        const location = Array.isArray(rawLocation) ? rawLocation[0] : rawLocation;
        resolve({ statusCode: res.statusCode ?? 0, location });
      },
    );

    req.once('error', finishError);
    req.end();
  });
}

async function resolvePublicAddresses(
  rawHostname: string,
  signal: AbortSignal,
): Promise<LookupAddress[]> {
  const hostname = normalizeHostname(rawHostname);
  assertAllowedHostname(hostname);

  const ipFamily = isIP(stripZoneId(hostname));
  if (ipFamily !== 0) {
    if (isBlockedIpAddress(hostname)) {
      throw urlNotAllowedError();
    }
    return [{ address: hostname, family: ipFamily }];
  }

  let records: LookupAddress[];
  try {
    records = await raceWithAbort(lookup(hostname, { all: true, verbatim: true }), signal);
  } catch (err) {
    throw urlUnreachableError(err);
  }

  if (records.length === 0) {
    throw urlUnreachableError();
  }

  for (const record of records) {
    if (isBlockedIpAddress(record.address)) {
      throw urlNotAllowedError();
    }
  }

  return records;
}

function normalizeHostname(rawHostname: string): string {
  return rawHostname
    .replace(/^\[|\]$/g, '')
    .replace(/\.+$/, '')
    .toLowerCase();
}

function assertAllowedHostname(hostname: string): void {
  if (
    !hostname ||
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal')
  ) {
    throw urlNotAllowedError();
  }
}

async function raceWithAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    throw signal.reason ?? new DOMException('Aborted', 'AbortError');
  }

  let onAbort: (() => void) | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        onAbort = () => reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
        signal.addEventListener('abort', onAbort, { once: true });
      }),
    ]);
  } finally {
    if (onAbort) {
      signal.removeEventListener('abort', onAbort);
    }
  }
}

function isBlockedIpv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (
    parts.length !== 4 ||
    parts.some((octet) => Number.isNaN(octet) || octet < 0 || octet > 255)
  ) {
    return true;
  }
  const [a, b, c] = parts;

  if (a === 0 || a === 10 || a === 127) {
    return true;
  }
  if (a === 100 && b >= 64 && b <= 127) {
    return true;
  }
  if (a === 169 && b === 254) {
    return true;
  }
  if (a === 172 && b >= 16 && b <= 31) {
    return true;
  }
  if (a === 192 && b === 0 && (c === 0 || c === 2)) {
    return true;
  }
  if (a === 192 && b === 168) {
    return true;
  }
  if (a === 198 && (b === 18 || b === 19)) {
    return true;
  }
  if (a === 198 && b === 51 && c === 100) {
    return true;
  }
  if (a === 203 && b === 0 && c === 113) {
    return true;
  }
  if (a >= 224) {
    return true;
  }
  return false;
}

function isBlockedIpv6(ip: string): boolean {
  const normalized = expandIpv6(ip);
  if (!normalized) {
    return true;
  }

  const [h0, h1, h2, h3, h4, h5, h6, h7] = normalized;

  // ::/96 (unspecified, ::1 loopback, and deprecated IPv4-compatible IPv6)
  if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0) {
    return true;
  }

  // ::ffff:0:0/96 (IPv4-mapped IPv6)
  if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0xffff) {
    const ipv4 = `${h6 >> 8}.${h6 & 0xff}.${h7 >> 8}.${h7 & 0xff}`;
    return isBlockedIpv4(ipv4);
  }

  // ::ffff:0:0:0/96 (IPv4-translated IPv6)
  if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0xffff && h5 === 0) {
    return true;
  }

  // 64:ff9b::/96 (NAT64 well-known) and 64:ff9b:1::/48 (NAT64 local-use)
  if (h0 === 0x0064 && h1 === 0xff9b) {
    if ((h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0) || h2 === 0x0001) {
      return true;
    }
  }

  // 100::/64 (discard-only)
  if (h0 === 0x0100 && h1 === 0 && h2 === 0 && h3 === 0) {
    return true;
  }

  // 2001::/32 (Teredo) and 2001:db8::/32 (documentation)
  if (h0 === 0x2001 && (h1 === 0 || h1 === 0x0db8)) {
    return true;
  }

  // 2002::/16 (6to4 tunneling; embeds IPv4)
  if (h0 === 0x2002) {
    return true;
  }

  // fc00::/7 (unique local), fe80::/10 (link-local), fec0::/10 (deprecated site-local), ff00::/8 (multicast)
  if ((h0 & 0xfe00) === 0xfc00) {
    return true;
  }
  if ((h0 & 0xffc0) === 0xfe80 || (h0 & 0xffc0) === 0xfec0) {
    return true;
  }
  if ((h0 & 0xff00) === 0xff00) {
    return true;
  }

  return false;
}

function expandIpv6(ip: string): number[] | null {
  let working = ip;
  const lastColon = working.lastIndexOf(':');
  const tail = working.slice(lastColon + 1);
  if (tail.includes('.')) {
    const octets = tail.split('.').map(Number);
    if (octets.length !== 4 || octets.some((o) => Number.isNaN(o) || o < 0 || o > 255)) {
      return null;
    }
    const high = ((octets[0] << 8) | octets[1]).toString(16);
    const low = ((octets[2] << 8) | octets[3]).toString(16);
    working = `${working.slice(0, lastColon + 1)}${high}:${low}`;
  }

  const halves = working.split('::');
  if (halves.length > 2) {
    return null;
  }

  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - (left.length + right.length);
  if (halves.length === 1 && missing !== 0) {
    return null;
  }
  if (halves.length === 2 && missing < 1) {
    return null;
  }

  const groups = [...left, ...Array<string>(missing).fill('0'), ...right];
  if (groups.length !== 8) {
    return null;
  }

  const parsed = groups.map((group) => Number.parseInt(group, 16));
  if (parsed.some((value) => Number.isNaN(value) || value < 0 || value > 0xffff)) {
    return null;
  }
  return parsed;
}

function stripZoneId(ip: string): string {
  const idx = ip.indexOf('%');
  return idx === -1 ? ip : ip.slice(0, idx);
}

function urlNotAllowedError(cause?: unknown): UnprocessableEntityError {
  return new UnprocessableEntityError(
    'URL is not allowed',
    'VALIDATION_ERROR',
    [{ field: 'url', code: 'url_not_allowed' }],
    cause ? { cause } : undefined,
  );
}

function urlUnreachableError(cause?: unknown): UnprocessableEntityError {
  return new UnprocessableEntityError(
    'URL is not reachable',
    'VALIDATION_ERROR',
    [{ field: 'url', code: 'url_unreachable' }],
    cause ? { cause } : undefined,
  );
}
