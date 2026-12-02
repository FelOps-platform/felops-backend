import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

dotenv.config({
  path: resolve(dirname(fileURLToPath(import.meta.url)), '../.env.smoke'),
  quiet: true,
});

interface SmokeOptions {
  baseUrl: string;
  email: string;
  password: string;
  workspaceId?: number;
  publicUrl: string;
}

interface ApiEnvelope<T> {
  data: T;
}

interface AuthSession {
  accessToken: string;
}

interface WorkspaceDto {
  id: number;
  name: string;
}

interface KnowledgeSummaryDto {
  id: number;
  name: string;
  type: string;
  availability: 'processing' | 'ready' | 'failed';
}

interface KnowledgeDetailDto extends KnowledgeSummaryDto {
  url: string | null;
  errorMessage: string | null;
}

function arg(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

function usage(exitCode = 1): never {
  console.error(
    [
      'Usage: npm run smoke:knowledge --prefix api [-- --url <api-base-url> --email <email>]',
      '',
      'Configure once in api/.env.smoke (copy from api/.env.smoke.example), or pass options:',
      '  --url <api-base-url>     Default: SMOKE_API_URL or http://localhost:3000',
      '  --email <email>          Required (or set SMOKE_EMAIL in api/.env.smoke)',
      '  --password <value>       Default: SMOKE_PASSWORD or SmokePassword123!',
      '  --workspace-id <id>      Optional. Uses first owned workspace or creates one if omitted.',
      '  --public-url <url>       Default: https://example.com',
      '  --help                   Show this message.',
    ].join('\n'),
  );
  process.exit(exitCode);
}

if (process.argv.includes('--help') || process.argv.includes('-h')) {
  usage(0);
}

function readOptions(): SmokeOptions {
  const baseUrl = arg('url') ?? process.env.SMOKE_API_URL ?? 'http://localhost:3000';
  const email = arg('email') ?? process.env.SMOKE_EMAIL;
  const rawWorkspaceId = arg('workspace-id') ?? process.env.SMOKE_WORKSPACE_ID;

  if (!email) {
    usage();
  }

  let workspaceId: number | undefined;
  if (rawWorkspaceId) {
    workspaceId = Number(rawWorkspaceId);
    if (!Number.isInteger(workspaceId) || workspaceId <= 0) {
      throw new Error(`Invalid workspace-id: ${rawWorkspaceId}`);
    }
  }

  return {
    baseUrl: baseUrl.replace(/\/+$/, ''),
    email,
    password: arg('password') ?? process.env.SMOKE_PASSWORD ?? 'SmokePassword123!',
    workspaceId,
    publicUrl: arg('public-url') ?? 'https://example.com',
  };
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(message);
  }
}

async function readJson<T>(response: Response): Promise<T> {
  const text = await response.text();
  return text ? (JSON.parse(text) as T) : ({} as T);
}

function describe(response: Response, body: unknown): string {
  return `status=${response.status} body=${JSON.stringify(body)}`;
}

async function main(): Promise<void> {
  const options = readOptions();
  const base = options.baseUrl.endsWith('/api/v1') ? options.baseUrl : `${options.baseUrl}/api/v1`;
  const runTag = Date.now();
  const createdIds: number[] = [];

  console.log(`1. Signing in as ${options.email} against ${base}`);
  const signInRes = await fetch(`${base}/auth/sign-in`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: options.email, password: options.password }),
  });
  const signInBody = await readJson<ApiEnvelope<AuthSession>>(signInRes);
  assert(signInRes.status === 200, `sign-in failed: ${describe(signInRes, signInBody)}`);
  const token = signInBody.data.accessToken;
  const authHeaders = { Authorization: `Bearer ${token}` };

  let workspaceId = options.workspaceId;
  if (!workspaceId) {
    const wsListRes = await fetch(`${base}/workspaces`, { headers: authHeaders });
    const wsListBody = await readJson<ApiEnvelope<WorkspaceDto[]>>(wsListRes);
    assert(wsListRes.status === 200, `list workspaces failed: ${describe(wsListRes, wsListBody)}`);
    if (wsListBody.data.length > 0) {
      workspaceId = wsListBody.data[0].id;
    } else {
      const wsCreateRes = await fetch(`${base}/workspaces`, {
        method: 'POST',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Smoke Workspace' }),
      });
      const wsCreateBody = await readJson<ApiEnvelope<WorkspaceDto>>(wsCreateRes);
      assert(
        wsCreateRes.status === 201,
        `create workspace failed: ${describe(wsCreateRes, wsCreateBody)}`,
      );
      workspaceId = wsCreateBody.data.id;
    }
  }
  console.log(`   Using workspaceId=${workspaceId}`);

  try {
    console.log('2. Checking SSRF rejection for private IP URL');
    const ssrfRes = await fetch(`${base}/workspaces/${workspaceId}/knowledge`, {
      method: 'POST',
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Smoke SSRF', url: 'http://127.0.0.1:8080/secret' }),
    });
    const ssrfBody = await readJson<{
      error?: { code?: string; details?: Array<{ code?: string }> };
    }>(ssrfRes);
    assert(
      ssrfRes.status === 422 && ssrfBody.error?.details?.[0]?.code === 'url_not_allowed',
      `expected 422 url_not_allowed, got ${describe(ssrfRes, ssrfBody)}`,
    );

    console.log('3. Uploading TXT file (tests diskStorage + streaming + Cloudinary + AI dispatch)');
    const txtForm = new FormData();
    txtForm.set('name', `Smoke TXT ${runTag}`);
    txtForm.set(
      'file',
      new Blob([`FelOps smoke test ${runTag}\n`], { type: 'text/plain' }),
      `smoke-${runTag}.txt`,
    );
    const txtRes = await fetch(`${base}/workspaces/${workspaceId}/knowledge`, {
      method: 'POST',
      headers: authHeaders,
      body: txtForm,
    });
    const txtBody = await readJson<ApiEnvelope<KnowledgeSummaryDto>>(txtRes);
    assert(
      txtRes.status === 202 && txtBody.data.type === 'txt',
      `TXT upload failed: ${describe(txtRes, txtBody)}`,
    );
    createdIds.push(txtBody.data.id);

    console.log('4. Uploading PDF file (tests Cloudinary raw PDF delivery)');
    const pdfForm = new FormData();
    pdfForm.set('name', `Smoke PDF ${runTag}`);
    pdfForm.set(
      'file',
      new Blob([`%PDF-1.7\n% smoke ${runTag}\n`], { type: 'application/pdf' }),
      `smoke-${runTag}.pdf`,
    );
    const pdfRes = await fetch(`${base}/workspaces/${workspaceId}/knowledge`, {
      method: 'POST',
      headers: authHeaders,
      body: pdfForm,
    });
    const pdfBody = await readJson<ApiEnvelope<KnowledgeSummaryDto>>(pdfRes);
    assert(
      pdfRes.status === 202 && pdfBody.data.type === 'pdf',
      `PDF upload failed: ${describe(pdfRes, pdfBody)}`,
    );
    createdIds.push(pdfBody.data.id);

    console.log('5. Creating public URL source');
    const urlTarget = new URL(options.publicUrl);
    urlTarget.searchParams.set('smoke', String(runTag));
    const urlRes = await fetch(`${base}/workspaces/${workspaceId}/knowledge`, {
      method: 'POST',
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: `Smoke URL ${runTag}`, url: urlTarget.toString() }),
    });
    const urlBody = await readJson<ApiEnvelope<KnowledgeSummaryDto>>(urlRes);
    assert(
      urlRes.status === 202 && urlBody.data.type === 'url',
      `URL create failed: ${describe(urlRes, urlBody)}`,
    );
    createdIds.push(urlBody.data.id);

    console.log('6. Verifying list & detail endpoints');
    const listRes = await fetch(
      `${base}/workspaces/${workspaceId}/knowledge?search=${encodeURIComponent(String(runTag))}`,
      { headers: authHeaders },
    );
    const listBody = await readJson<ApiEnvelope<KnowledgeSummaryDto[]>>(listRes);
    assert(
      listRes.status === 200 && listBody.data.length === 3,
      `list failed: ${describe(listRes, listBody)}`,
    );

    const detailRes = await fetch(
      `${base}/workspaces/${workspaceId}/knowledge/${txtBody.data.id}`,
      {
        headers: authHeaders,
      },
    );
    const detailBody = await readJson<ApiEnvelope<KnowledgeDetailDto>>(detailRes);
    assert(detailRes.status === 200, `detail failed: ${describe(detailRes, detailBody)}`);
    console.log(`   TXT source current availability=${detailBody.data.availability}`);
  } finally {
    if (createdIds.length > 0) {
      console.log(`7. Cleaning up ${createdIds.length} smoke sources`);
      for (const sourceId of createdIds) {
        const delRes = await fetch(`${base}/workspaces/${workspaceId}/knowledge/${sourceId}`, {
          method: 'DELETE',
          headers: authHeaders,
        });
        if (delRes.status !== 204) {
          const body = await readJson<unknown>(delRes);
          console.warn(`   Cleanup warning for sourceId=${sourceId}: ${describe(delRes, body)}`);
        }
      }
    }
  }

  console.log('Knowledge smoke check passed.');
}

void main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
