import { pool } from "../../db";

const DB_TIMEOUT_MS = 2000;

/** true when the database answers a trivial query within the timeout. */
export async function pingDatabase(): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), DB_TIMEOUT_MS);
  });
  const query = pool
    .query("SELECT 1")
    .then(() => true)
    .catch(() => false);

  try {
    return await Promise.race([query, timeout]);
  } finally {
    clearTimeout(timer);
  }
}
