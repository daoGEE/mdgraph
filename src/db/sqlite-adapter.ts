import { createRequire } from "node:module";

export interface SqliteStatement {
  run(...params: unknown[]): { changes: number; lastInsertRowid: number | bigint };
  get(...params: unknown[]): unknown;
  all(...params: unknown[]): unknown[];
  iterate?(...params: unknown[]): Iterable<unknown>;
}

export interface SqliteDatabase {
  prepare(sql: string): SqliteStatement;
  exec(sql: string): void;
  pragma(str: string, options?: { simple?: boolean }): unknown;
  transaction<T>(fn: (...args: unknown[]) => T): (...args: unknown[]) => T;
  close(): void;
}

interface SqliteOpenOptions {
  readOnly?: boolean;
  onClose?: () => void;
}

class NodeSqliteAdapter implements SqliteDatabase {
  private closed = false;
  private readonly legacyEmptyGet: boolean;
  private readonly db: {
    close: () => void;
    exec: (sql: string) => void;
    isOpen: boolean;
    prepare: (sql: string) => {
      run: (...params: unknown[]) => { changes?: number; lastInsertRowid?: number | bigint };
      get: (...params: unknown[]) => unknown;
      all: (...params: unknown[]) => unknown[];
      iterate?: (...params: unknown[]) => Iterable<unknown>;
    };
  };

  constructor(dbPath: string, private readonly options: SqliteOpenOptions) {
    const require = createRequire(import.meta.url);
    const { DatabaseSync } = require("node:sqlite") as {
      DatabaseSync: new (path: string, options: { readOnly: boolean }) => NodeSqliteAdapter["db"];
    };
    this.db = new DatabaseSync(dbPath, { readOnly: options.readOnly ?? false });
    // Early node:sqlite returns a null-filled object instead of undefined for an
    // empty get(). Probe the behavior rather than tying compatibility to versions.
    this.legacyEmptyGet = this.db.prepare("SELECT 1 AS value WHERE 0").get() !== undefined;
  }

  prepare(sql: string): SqliteStatement {
    const statement = this.db.prepare(sql);
    return {
      run: (...params: unknown[]) => {
        const result = statement.run(...params);
        return {
          changes: Number(result?.changes ?? 0),
          lastInsertRowid: result?.lastInsertRowid ?? 0
        };
      },
      get: (...params: unknown[]) => this.legacyEmptyGet ? (statement.all(...params) as unknown[])[0] : statement.get(...params),
      all: (...params: unknown[]) => statement.all(...params),
      iterate: statement.iterate?.bind(statement)
    };
  }

  exec(sql: string): void {
    this.db.exec(sql);
  }

  pragma(str: string, options?: { simple?: boolean }): unknown {
    const trimmed = str.trim();
    if (trimmed.includes("=")) {
      this.db.exec(`PRAGMA ${trimmed}`);
      return undefined;
    }
    const row = this.db.prepare(`PRAGMA ${trimmed}`).get();
    if (options?.simple && row && typeof row === "object") {
      return Object.values(row)[0];
    }
    return row;
  }

  transaction<T>(fn: (...args: unknown[]) => T): (...args: unknown[]) => T {
    return (...args: unknown[]) => {
      this.db.exec("BEGIN IMMEDIATE");
      try {
        const result = fn(...args);
        this.db.exec("COMMIT");
        return result;
      } catch (error) {
        this.db.exec("ROLLBACK");
        throw error;
      }
    };
  }

  close(): void {
    if (!this.closed) {
      this.db.close();
      this.closed = true;
      this.options.onClose?.();
    }
  }
}

export function createDatabase(dbPath: string, options: SqliteOpenOptions = {}): SqliteDatabase {
  return new NodeSqliteAdapter(dbPath, options);
}
