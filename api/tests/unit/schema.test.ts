import { getTableName, isTable } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { isPgEnum } from 'drizzle-orm/pg-core';
import type { PgTable } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import { relations } from '@/database/relations.js';
import * as schema from '@/database/schema.js';

const schemaEntries: unknown[] = Object.values(schema);
const tables = schemaEntries.filter((entry): entry is PgTable => isTable(entry));
const enums = schemaEntries.filter((entry) => isPgEnum(entry));

const EXPECTED_TABLES = [
  'agents',
  'agents_actions',
  'agents_knowledge_sources',
  'approvals',
  'auth_codes',
  'conversations',
  'executions',
  'knowledge_sources',
  'messages',
  'oauth_states',
  'processed_webhook_events',
  'sessions',
  'users',
  'workspace_action_settings',
  'workspaces',
  'workspaces_channels',
  'workspaces_integrations',
];

describe('Database schema & relations wiring', () => {
  it('exports all expected tables and enums from schema.ts', () => {
    expect(tables.map((table) => getTableName(table)).sort()).toEqual(EXPECTED_TABLES);
    expect(enums.map((entry) => entry.enumName).sort()).toEqual([
      'approval_status',
      'auth_code_purpose',
      'channel_type',
      'execution_status',
      'integration_connection_status',
      'knowledge_source_type',
      'knowledge_status',
      'message_sender_type',
    ]);
  });

  it('wires Drizzle Relations v2 across all 17 tables without collisions', () => {
    const db = drizzle.mock({ relations });
    expect(Object.keys(db.query).sort()).toEqual(
      [
        'users',
        'sessions',
        'authCodes',
        'workspaces',
        'agents',
        'agentsActions',
        'workspacesChannels',
        'workspaceActionSettings',
        'workspacesIntegrations',
        'oauthStates',
        'knowledgeSources',
        'agentsKnowledgeSources',
        'conversations',
        'messages',
        'executions',
        'approvals',
        'processedWebhookEvents',
      ].sort(),
    );
  });
});
