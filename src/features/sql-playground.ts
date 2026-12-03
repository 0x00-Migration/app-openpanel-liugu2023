export interface SqlQueryResult {
  columns: string[];
  rows: Array<Record<string, unknown>>;
  rowCount: number;
  elapsedMs: number;
  csv: string;
}

const ALLOWED_FIRST_TOKENS = new Set(['SELECT', 'WITH', 'SHOW', 'DESCRIBE', 'DESC', 'EXPLAIN']);
const FORBIDDEN_KEYWORDS =
  /\b(INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|TRUNCATE|RENAME|ATTACH|DETACH|KILL|SYSTEM|OPTIMIZE|GRANT|REVOKE|SET)\b/i;

export function getSqlTemplates(projectId: string) {
  const safeId = projectId.replace(/'/g, "''");
  return [
    {
      id: 'top_events',
      label: '事件 TOP 统计',
      sql: `SELECT name, count() AS total_events, uniq(profile_id) AS unique_users\nFROM events\nWHERE project_id = '${safeId}'\nGROUP BY name\nORDER BY total_events DESC\nLIMIT 50`,
    },
    {
      id: 'recent_events',
      label: '最近 50 条事件明细',
      sql: `SELECT created_at, name, profile_id, path, browser, os, properties\nFROM events\nWHERE project_id = '${safeId}'\nORDER BY created_at DESC\nLIMIT 50`,
    },
    {
      id: 'identified_profiles',
      label: '已识别用户画像列表',
      sql: `SELECT id, first_name, last_name, email, properties, last_seen_at\nFROM profiles FINAL\nWHERE project_id = '${safeId}' AND is_external = 1\nORDER BY last_seen_at DESC\nLIMIT 50`,
    },
    {
      id: 'two_step_funnel',
      label: '两步漏斗原始统计',
      sql: `SELECT\n  uniqIf(profile_id, name = 'view_product') AS step1_view_product,\n  uniqIf(profile_id, name = 'checkout_completed') AS step2_checkout_completed\nFROM events\nWHERE project_id = '${safeId}'`,
    },
    {
      id: 'table_sizes',
      label: 'ClickHouse 表体积与行数诊断',
      sql: `SELECT name AS table_name, engine, total_rows, formatReadableSize(total_bytes) AS size\nFROM system.tables\nWHERE database = 'openpanel'\nORDER BY total_bytes DESC\nLIMIT 30`,
    },
  ];
}

export function toCsv(
  columns: string[],
  rows: Array<Record<string, unknown>>
): string {
  const escapeCell = (val: unknown): string => {
    if (val === null || val === undefined) return '';
    const str =
      typeof val === 'object' ? JSON.stringify(val) : String(val);
    if (str.includes(',') || str.includes('"') || str.includes('\n') || str.includes('\r')) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };
  const header = columns.map(escapeCell).join(',');
  const lines = rows.map((row) =>
    columns.map((col) => escapeCell(row[col])).join(',')
  );
  return [header, ...lines].join('\n');
}

export async function runReadOnlySql(
  clickhouseUrl: string,
  rawSql: string
): Promise<SqlQueryResult> {
  const trimmed = rawSql.trim().replace(/;+\s*$/, '');
  if (!trimmed) {
    throw new Error('SQL query cannot be empty');
  }
  if (trimmed.includes(';')) {
    throw new Error('Only a single read-only statement is allowed');
  }
  const firstToken = trimmed.split(/\s+/)[0]?.toUpperCase() ?? '';
  if (!ALLOWED_FIRST_TOKENS.has(firstToken)) {
    throw new Error(
      `Only read-only queries (${[...ALLOWED_FIRST_TOKENS].join(', ')}) are permitted`
    );
  }
  if (FORBIDDEN_KEYWORDS.test(trimmed)) {
    throw new Error('Query contains a disallowed write/DDL keyword');
  }

  const base = clickhouseUrl.replace(/\/openpanel\/?$/, '');
  const queryUrl = `${base}/?database=openpanel&readonly=1&max_result_rows=500&max_execution_time=10&default_format=JSON`;
  const startedAt = performance.now();
  const res = await fetch(queryUrl, {
    method: 'POST',
    body: trimmed,
  });
  const elapsedMs = Math.round(performance.now() - startedAt);
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`ClickHouse error (${res.status}): ${text.trim()}`);
  }

  const parsed = JSON.parse(text) as {
    meta?: Array<{ name: string }>;
    data?: Array<Record<string, unknown>>;
    rows?: number;
  };
  const columns = (parsed.meta ?? []).map((m) => m.name);
  const rows = parsed.data ?? [];
  return {
    columns,
    rows,
    rowCount: parsed.rows ?? rows.length,
    elapsedMs,
    csv: toCsv(columns, rows),
  };
}
