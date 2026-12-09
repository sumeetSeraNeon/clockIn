import { createInterface } from 'readline';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

export function databaseHost(url = process.env.DATABASE_URL): string | null {
  if (!url) return null;
  try {
    return new URL(url).hostname || null;
  } catch {
    return null;
  }
}

export function isLocalDatabaseHost(host: string | null): boolean {
  return host !== null && LOCAL_HOSTS.has(host);
}

/**
 * API startup: log the DB host and refuse a non-local database unless running
 * on Render (RENDER is set by the platform) or ALLOW_REMOTE_DATABASE=1.
 * A `$env:DATABASE_URL` left in a terminal overrides .env silently otherwise.
 */
export function assertSafeDatabaseForServer(): void {
  const host = databaseHost();
  console.log(`Database: ${host ?? '(DATABASE_URL not set)'}`);
  if (isLocalDatabaseHost(host)) return;
  if (process.env.RENDER || process.env.ALLOW_REMOTE_DATABASE === '1') return;
  throw new Error(
    `Refusing to start: DATABASE_URL points at "${host ?? 'unknown'}", not a local database. ` +
      'This terminal probably has DATABASE_URL set (check with: echo $env:DATABASE_URL). ' +
      'Open a fresh terminal so .env is used, or set ALLOW_REMOTE_DATABASE=1 if you really mean to use a remote database.',
  );
}

/**
 * Scripts: print the DB host and require typing it back before touching a
 * non-local database. Non-interactive runs must set CONFIRM_REMOTE_DB=<host>.
 */
export async function confirmRemoteDatabase(
  scriptName: string,
  options: { allowOnRender?: boolean } = {},
): Promise<void> {
  const host = databaseHost();
  console.log(`[${scriptName}] Database: ${host ?? '(DATABASE_URL not set)'}`);
  if (isLocalDatabaseHost(host)) return;
  if (options.allowOnRender && process.env.RENDER) return;
  if (!host) {
    throw new Error(`[${scriptName}] DATABASE_URL is missing or invalid`);
  }
  if (process.env.CONFIRM_REMOTE_DB === host) return;
  if (!process.stdin.isTTY) {
    throw new Error(
      `[${scriptName}] Refusing to run against remote database "${host}" without confirmation. ` +
        `Set CONFIRM_REMOTE_DB=${host} to run non-interactively.`,
    );
  }

  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await new Promise<string>((resolve) =>
    rl.question(
      `[${scriptName}] This is a REMOTE database. Type the host to continue: `,
      resolve,
    ),
  );
  rl.close();
  if (answer.trim() !== host) {
    throw new Error(`[${scriptName}] Host did not match — aborted.`);
  }
}
