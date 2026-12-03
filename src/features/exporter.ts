import { runReadOnlySql } from './sql-playground';

export async function exportEventsCsv(
  clickhouseUrl: string,
  projectId: string,
  limit = 500
): Promise<string> {
  const safeId = projectId.replace(/'/g, "''");
  const safeLimit = Math.min(Math.max(Math.round(limit), 1), 500);
  const res = await runReadOnlySql(
    clickhouseUrl,
    `SELECT id, created_at, name, profile_id, device_id, session_id, path, browser, os, device, properties
FROM events
WHERE project_id = '${safeId}'
ORDER BY created_at DESC
LIMIT ${safeLimit}`
  );
  return res.csv;
}

export async function exportProfilesCsv(
  clickhouseUrl: string,
  projectId: string,
  limit = 500
): Promise<string> {
  const safeId = projectId.replace(/'/g, "''");
  const safeLimit = Math.min(Math.max(Math.round(limit), 1), 500);
  const res = await runReadOnlySql(
    clickhouseUrl,
    `SELECT id, first_name, last_name, email, is_external, properties, created_at, last_seen_at
FROM profiles FINAL
WHERE project_id = '${safeId}'
ORDER BY last_seen_at DESC
LIMIT ${safeLimit}`
  );
  return res.csv;
}
