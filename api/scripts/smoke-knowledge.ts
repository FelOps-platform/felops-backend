import {
  arg,
  assert,
  describe,
  loadSmokeEnv,
  normalizeApiBaseUrl,
  readJson,
  resolveInput,
} from './smoke-shared.js';

loadSmokeEnv();

interface SmokeOptions {
  apiBase: string;
  email: string;
  password: string;
  workspaceId?: number;
  publicUrl: string;
  waitReadySeconds: number;
}

interface ApiEnvelope<T> {
  data: T;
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

function usage(exitCode = 1): never {
  console.error(
    [
      'Usage: npm run smoke:knowledge --prefix api [-- --url <api-base-url> --email <email>]',
      '',
      'Reads api/.env.smoke automatically, prompts interactively in a terminal if missing,',
      'or accepts CLI overrides:',
      '  --url <api-base-url>       Default: SMOKE_API_URL or http://localhost:3000',
      '  --email <email>            Default: SMOKE_EMAIL (or prompted)',
      '  --password <value>         Default: SMOKE_PASSWORD (or prompted, default SmokePassword123!)',
      '  --workspace-id <id>        Optional. Uses first owned workspace or creates one.',
      '  --public-url <url>         Default: https://example.com',
      '  --wait-ready-seconds <n>   Poll up to N seconds for ready/failed (default: 5).',
      '  --help                     Show this message.',
    ].join('\n'),
  );
  process.exit(exitCode);
}

if (process.argv.includes('--help') || process.argv.includes('-h')) {
  usage(0);
}

async function readOptions(): Promise<SmokeOptions> {
  const rawUrl = arg('url') ?? process.env.SMOKE_API_URL ?? 'http://localhost:3000';
  const email = await resolveInput({ flag: 'email', env: 'SMOKE_EMAIL', prompt: 'Email' });
  const password = await resolveInput({
    flag: 'password',
    env: 'SMOKE_PASSWORD',
    prompt: 'Password',
    defaultValue: 'SmokePassword123!',
  });

  const rawWorkspaceId = arg('workspace-id') ?? process.env.SMOKE_WORKSPACE_ID;
  let workspaceId: number | undefined;
  if (rawWorkspaceId) {
    workspaceId = Number(rawWorkspaceId);
    if (!Number.isInteger(workspaceId) || workspaceId <= 0) {
      throw new Error(`Invalid workspace-id: ${rawWorkspaceId}`);
    }
  }

  const rawWait = arg('wait-ready-seconds');
  const waitReadySeconds = rawWait ? Number(rawWait) : 5;
  if (!Number.isFinite(waitReadySeconds) || waitReadySeconds < 0) {
    throw new Error(`Invalid wait-ready-seconds: ${rawWait}`);
  }

  return {
    apiBase: normalizeApiBaseUrl(rawUrl),
    email,
    password,
    workspaceId,
    publicUrl: arg('public-url') ?? 'https://example.com',
    waitReadySeconds,
  };
}

async function signIn(options: SmokeOptions): Promise<string> {
  const res = await fetch(`${options.apiBase}/auth/sign-in`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: options.email, password: options.password }),
  });
  const body = await readJson<ApiEnvelope<{ accessToken: string }>>(res);
  assert(res.status === 200 && body.data?.accessToken, `sign-in failed: ${describe(res, body)}`);
  return body.data.accessToken;
}

async function resolveWorkspaceId(
  apiBase: string,
  authHeaders: Record<string, string>,
  preferredId?: number,
): Promise<number> {
  if (preferredId) {
    return preferredId;
  }

  const listRes = await fetch(`${apiBase}/workspaces`, { headers: authHeaders });
  const listBody = await readJson<ApiEnvelope<Array<{ id: number }>>>(listRes);
  assert(listRes.status === 200, `list workspaces failed: ${describe(listRes, listBody)}`);
  if (listBody.data.length > 0) {
    return listBody.data[0].id;
  }

  const createRes = await fetch(`${apiBase}/workspaces`, {
    method: 'POST',
    headers: { ...authHeaders, 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Smoke Workspace' }),
  });
  const createBody = await readJson<ApiEnvelope<{ id: number }>>(createRes);
  assert(createRes.status === 201, `create workspace failed: ${describe(createRes, createBody)}`);
  return createBody.data.id;
}

function buildFileForm(input: {
  name: string;
  fileName: string;
  mimeType: string;
  content: Uint8Array | string;
}): FormData {
  const form = new FormData();
  form.set('name', input.name);
  const blobPart = typeof input.content === 'string' ? input.content : Buffer.from(input.content);
  form.set('file', new Blob([blobPart], { type: input.mimeType }), input.fileName);
  return form;
}

async function uploadFileSource(input: {
  knowledgeBaseUrl: string;
  authHeaders: Record<string, string>;
  name: string;
  fileName: string;
  mimeType: string;
  content: Uint8Array | string;
  expectedType: 'txt' | 'pdf' | 'docx';
}): Promise<number> {
  const res = await fetch(input.knowledgeBaseUrl, {
    method: 'POST',
    headers: input.authHeaders,
    body: buildFileForm(input),
  });
  const body = await readJson<ApiEnvelope<KnowledgeSummaryDto>>(res);
  assert(
    res.status === 202 && body.data?.type === input.expectedType,
    `${input.expectedType.toUpperCase()} upload failed: ${describe(res, body)}`,
  );
  return body.data.id;
}

async function pollSourceStatus(input: {
  knowledgeUrl: string;
  sourceId: number;
  authHeaders: Record<string, string>;
  waitSeconds: number;
}): Promise<KnowledgeDetailDto> {
  const deadline = Date.now() + input.waitSeconds * 1000;
  let latest: KnowledgeDetailDto | undefined;

  while (true) {
    const res = await fetch(`${input.knowledgeUrl}/${input.sourceId}`, {
      headers: input.authHeaders,
    });
    const body = await readJson<ApiEnvelope<KnowledgeDetailDto>>(res);
    assert(res.status === 200, `detail failed: ${describe(res, body)}`);
    latest = body.data;

    if (latest.availability === 'failed') {
      throw new Error(
        `Source ${input.sourceId} failed ingestion: ${latest.errorMessage ?? 'unknown error'}`,
      );
    }
    if (latest.availability === 'ready' || Date.now() >= deadline) {
      return latest;
    }

    await new Promise((resolveDelay) => setTimeout(resolveDelay, 500));
  }
}

async function main(): Promise<void> {
  const options = await readOptions();
  const runTag = Date.now();
  const createdIds: number[] = [];

  console.log(`1/9 Signing in as ${options.email} against ${options.apiBase}`);
  const token = await signIn(options);
  const authHeaders = { Authorization: `Bearer ${token}` };

  const workspaceId = await resolveWorkspaceId(options.apiBase, authHeaders, options.workspaceId);
  const knowledgeUrl = `${options.apiBase}/workspaces/${workspaceId}/knowledge`;
  console.log(`    Using workspaceId=${workspaceId}`);

  try {
    console.log('2/9 Checking SSRF rejection for private IP URL');
    const ssrfRes = await fetch(knowledgeUrl, {
      method: 'POST',
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Smoke SSRF', url: 'http://127.0.0.1:8080/secret' }),
    });
    const ssrfBody = await readJson<{ error?: { details?: Array<{ code?: string }> } }>(ssrfRes);
    assert(
      ssrfRes.status === 422 && ssrfBody.error?.details?.[0]?.code === 'url_not_allowed',
      `expected 422 url_not_allowed, got ${describe(ssrfRes, ssrfBody)}`,
    );

    console.log('3/9 Uploading TXT file (diskStorage + streaming + Cloudinary + AI dispatch)');
    const txtContent = `FelOps smoke test ${runTag}\n`;
    const txtId = await uploadFileSource({
      knowledgeBaseUrl: knowledgeUrl,
      authHeaders,
      name: `Smoke TXT ${runTag}`,
      fileName: `smoke-${runTag}.txt`,
      mimeType: 'text/plain',
      content: txtContent,
      expectedType: 'txt',
    });
    createdIds.push(txtId);

    console.log('4/9 Checking duplicate file rejection (409 DUPLICATE_SOURCE)');
    const dupRes = await fetch(knowledgeUrl, {
      method: 'POST',
      headers: authHeaders,
      body: buildFileForm({
        name: `Smoke TXT Dup ${runTag}`,
        fileName: `smoke-${runTag}-dup.txt`,
        mimeType: 'text/plain',
        content: txtContent,
      }),
    });
    const dupBody = await readJson<{ error?: { code?: string } }>(dupRes);
    assert(
      dupRes.status === 409 && dupBody.error?.code === 'DUPLICATE_SOURCE',
      `expected 409 DUPLICATE_SOURCE, got ${describe(dupRes, dupBody)}`,
    );

    console.log('5/9 Uploading PDF file (Cloudinary raw PDF delivery)');
    const pdfId = await uploadFileSource({
      knowledgeBaseUrl: knowledgeUrl,
      authHeaders,
      name: `Smoke PDF ${runTag}`,
      fileName: `smoke-${runTag}.pdf`,
      mimeType: 'application/pdf',
      content: `%PDF-1.7\n% smoke ${runTag}\n`,
      expectedType: 'pdf',
    });
    createdIds.push(pdfId);

    console.log('6/9 Uploading DOCX file (Cloudinary raw ZIP/DOCX delivery)');
    const docxBytes = Buffer.concat([
      Buffer.from([0x50, 0x4b, 0x03, 0x04]),
      Buffer.from(`[Content_Types].xml word/document.xml smoke-${runTag}`),
    ]);
    const docxId = await uploadFileSource({
      knowledgeBaseUrl: knowledgeUrl,
      authHeaders,
      name: `Smoke DOCX ${runTag}`,
      fileName: `smoke-${runTag}.docx`,
      mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      content: docxBytes,
      expectedType: 'docx',
    });
    createdIds.push(docxId);

    console.log('7/9 Creating public URL source');
    const targetUrl = new URL(options.publicUrl);
    targetUrl.searchParams.set('smoke', String(runTag));
    const urlRes = await fetch(knowledgeUrl, {
      method: 'POST',
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: `Smoke URL ${runTag}`, url: targetUrl.toString() }),
    });
    const urlBody = await readJson<ApiEnvelope<KnowledgeSummaryDto>>(urlRes);
    assert(
      urlRes.status === 202 && urlBody.data?.type === 'url',
      `URL create failed: ${describe(urlRes, urlBody)}`,
    );
    createdIds.push(urlBody.data.id);

    console.log('8/9 Verifying list, detail, and ingestion status polling');
    const listRes = await fetch(`${knowledgeUrl}?search=${encodeURIComponent(String(runTag))}`, {
      headers: authHeaders,
    });
    const listBody = await readJson<ApiEnvelope<KnowledgeSummaryDto[]>>(listRes);
    assert(
      listRes.status === 200 && listBody.data.length === 4,
      `list failed: ${describe(listRes, listBody)}`,
    );

    const detail = await pollSourceStatus({
      knowledgeUrl,
      sourceId: txtId,
      authHeaders,
      waitSeconds: options.waitReadySeconds,
    });
    console.log(`    TXT final availability=${detail.availability}`);
  } finally {
    if (createdIds.length > 0) {
      console.log(`9/9 Cleaning up ${createdIds.length} smoke sources`);
      for (const sourceId of createdIds) {
        const delRes = await fetch(`${knowledgeUrl}/${sourceId}`, {
          method: 'DELETE',
          headers: authHeaders,
        });
        if (delRes.status !== 204) {
          const body = await readJson<unknown>(delRes);
          console.warn(`    Cleanup warning for sourceId=${sourceId}: ${describe(delRes, body)}`);
        }
      }
    }
  }

  console.log('Knowledge smoke check passed.');
}

void main().catch((err: unknown) => {
  console.error(
    `Knowledge smoke check failed: ${err instanceof Error ? err.message : String(err)}`,
  );
  process.exitCode = 1;
});
