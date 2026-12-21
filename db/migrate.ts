import dotenv from "dotenv";
dotenv.config();
import fs from "fs";
import path from "path";
import { Pool, PoolClient } from "pg";

// Minimal SQL migration runner (no extra dependencies).
// Files: db/migrations/NNN_name.up.sql + NNN_name.down.sql, applied in name order.
// Usage: npm run migrate:up | migrate:down | migrate:status

const MIGRATIONS_DIR = path.join(__dirname, "migrations");

function listMigrations(): string[] {
  return fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((file) => file.endsWith(".up.sql"))
    .map((file) => file.replace(/\.up\.sql$/, ""))
    .sort();
}

function readSql(name: string, direction: "up" | "down"): string {
  return fs.readFileSync(path.join(MIGRATIONS_DIR, `${name}.${direction}.sql`), "utf8");
}

async function getApplied(client: PoolClient): Promise<string[]> {
  await client.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      name       TEXT PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )`);
  const result = await client.query("SELECT name FROM schema_migrations ORDER BY name");
  return result.rows.map((row) => row.name);
}

async function inTransaction(client: PoolClient, fn: () => Promise<void>) {
  await client.query("BEGIN");
  try {
    await fn();
    await client.query("COMMIT");
  } catch (e) {
    await client.query("ROLLBACK");
    throw e;
  }
}

export async function migrateUp(pool: Pool): Promise<string[]> {
  const client = await pool.connect();
  try {
    const applied = new Set(await getApplied(client));
    const pending = listMigrations().filter((name) => !applied.has(name));
    for (const name of pending) {
      await inTransaction(client, async () => {
        await client.query(readSql(name, "up"));
        await client.query("INSERT INTO schema_migrations (name) VALUES ($1)", [name]);
      });
    }
    return pending;
  } finally {
    client.release();
  }
}

export async function migrateDown(pool: Pool, steps = 1): Promise<string[]> {
  const client = await pool.connect();
  try {
    const toRevert = (await getApplied(client)).reverse().slice(0, steps);
    for (const name of toRevert) {
      await inTransaction(client, async () => {
        await client.query(readSql(name, "down"));
        await client.query("DELETE FROM schema_migrations WHERE name = $1", [name]);
      });
    }
    return toRevert;
  } finally {
    client.release();
  }
}

async function main() {
  const { pool } = await import("./database");
  const command = process.argv[2];
  try {
    if (command === "up") {
      const done = await migrateUp(pool);
      console.log(done.length ? `Applied: ${done.join(", ")}` : "Nothing to apply");
    } else if (command === "down") {
      const steps = Number(process.argv[3] ?? 1);
      const done = await migrateDown(pool, steps);
      console.log(done.length ? `Reverted: ${done.join(", ")}` : "Nothing to revert");
    } else if (command === "status") {
      const client = await pool.connect();
      const applied = new Set(await getApplied(client));
      client.release();
      for (const name of listMigrations()) {
        console.log(`${applied.has(name) ? "[x]" : "[ ]"} ${name}`);
      }
    } else {
      console.log("Usage: ts-node db/migrate.ts up | down [steps] | status");
      process.exitCode = 1;
    }
  } catch (e: any) {
    console.error(`Migration failed: ${e?.message ?? e}`);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}

if (require.main === module) {
  main();
}
