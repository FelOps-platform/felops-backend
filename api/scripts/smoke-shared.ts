import { dirname, resolve } from 'node:path';
import { stdin, stdout } from 'node:process';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const ENV_SMOKE_PATH = resolve(dirname(fileURLToPath(import.meta.url)), '../.env.smoke');

export function loadSmokeEnv(): void {
  dotenv.config({ path: ENV_SMOKE_PATH, quiet: true });
}

export function arg(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

export async function resolveInput(input: {
  flag: string;
  env: string;
  prompt: string;
  defaultValue?: string;
}): Promise<string> {
  const fromCli = arg(input.flag)?.trim();
  if (fromCli) {
    return fromCli;
  }

  const fromEnv = process.env[input.env]?.trim();
  if (fromEnv) {
    return fromEnv;
  }

  if (stdin.isTTY) {
    const suffix = input.defaultValue ? ` [${input.defaultValue}]` : '';
    const rl = createInterface({ input: stdin, output: stdout });
    try {
      const answer = (await rl.question(`${input.prompt}${suffix}: `)).trim();
      if (answer) {
        return answer;
      }
      if (input.defaultValue) {
        return input.defaultValue;
      }
    } finally {
      rl.close();
    }
  }

  if (input.defaultValue) {
    return input.defaultValue;
  }

  throw new Error(
    `Missing --${input.flag} (or ${input.env} in api/.env.smoke). Run with --help for usage.`,
  );
}

export function normalizeApiBaseUrl(rawUrl: string): string {
  const trimmed = rawUrl.replace(/\/+$/, '');
  return trimmed.endsWith('/api/v1') ? trimmed : `${trimmed}/api/v1`;
}

export function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(message);
  }
}

export async function readJson<T>(response: Response): Promise<T> {
  const text = await response.text();
  return text ? (JSON.parse(text) as T) : ({} as T);
}

export function describe(response: Response, body: unknown): string {
  return `status=${response.status} body=${JSON.stringify(body)}`;
}
