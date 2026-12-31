import { afterEach, describe, it, expect, vi } from "vitest";
import type { Sql } from "postgres";
import { toPgPlaceholders, rewriteDialect, d1Compat, TRANSIENT_CONN_RE } from "./d1-compat";

describe("toPgPlaceholders", () => {
  it("rewrites sequential ? to $1,$2,...", () => {
    expect(toPgPlaceholders("SELECT * FROM t WHERE a = ? AND b = ?")).toBe(
      "SELECT * FROM t WHERE a = $1 AND b = $2",
    );
  });

  it("handles adjacent placeholders in VALUES", () => {
    expect(toPgPlaceholders("INSERT INTO t (x,y) VALUES (?,?)")).toBe(
      "INSERT INTO t (x,y) VALUES ($1,$2)",
    );
  });

  it("leaves ? inside single-quoted literals alone", () => {
    expect(toPgPlaceholders("WHERE name = 'a?b' AND id = ?")).toBe(
      "WHERE name = 'a?b' AND id = $1",
    );
  });

  it("leaves ? inside double-quoted identifiers alone", () => {
    expect(toPgPlaceholders('WHERE j = "k?l" AND z = ?')).toBe(
      'WHERE j = "k?l" AND z = $1',
    );
  });

  it("counts only real placeholders across mixed quotes", () => {
    expect(
      toPgPlaceholders("a=? AND b='x' AND c=? AND d='?' AND e=?"),
    ).toBe("a=$1 AND b='x' AND c=$2 AND d='?' AND e=$3");
  });

  it("is a no-op when there are no placeholders", () => {
    expect(toPgPlaceholders("SELECT 1")).toBe("SELECT 1");
  });

  it("maps numbered ?N directly to $N, preserving reuse", () => {
    // global search / projects.ts:2800 pattern — one bound arg reused.
    expect(
      toPgPlaceholders("WHERE code LIKE ?1 OR name LIKE ?1 OR venue LIKE ?1"),
    ).toBe("WHERE code LIKE $1 OR name LIKE $1 OR venue LIKE $1");
  });

  it("maps mixed numbered placeholders with reuse (uniqueProjectCode)", () => {
    expect(
      toPgPlaceholders(
        "WHERE code = ?1 OR (length(code) > ?2 AND substr(code, 1, ?2) = ?3)",
      ),
    ).toBe(
      "WHERE code = $1 OR (length(code) > $2 AND substr(code, 1, $2) = $3)",
    );
  });

  it("leaves numbered ?N inside string literals alone", () => {
    expect(toPgPlaceholders("WHERE note = 'see ?1 ref' AND id = ?1")).toBe(
      "WHERE note = 'see ?1 ref' AND id = $1",
    );
  });
});

describe("rewriteDialect LIKE handling", () => {
  it("rewrites LIKE to ILIKE", () => {
    expect(rewriteDialect("WHERE doc_no LIKE ?1 OR ref like ?1")).toBe(
      "WHERE doc_no ILIKE ?1 OR ref ILIKE ?1",
    );
  });

  it("keeps NOT LIKE working as NOT ILIKE", () => {
    expect(rewriteDialect("WHERE a NOT LIKE ?")).toBe("WHERE a NOT ILIKE ?");
  });

  it("leaves LIKE inside string literals alone", () => {
    expect(rewriteDialect("WHERE note = 'I LIKE THIS' AND b LIKE ?")).toBe(
      "WHERE note = 'I LIKE THIS' AND b ILIKE ?",
    );
  });

  it("does not double-rewrite ILIKE or touch identifiers containing like", () => {
    expect(rewriteDialect("WHERE a ILIKE ? AND liked_by = ?")).toBe(
      "WHERE a ILIKE ? AND liked_by = ?",
    );
  });
});

describe("a full session pool is retried (Conts-ERP #610)", () => {
  const FULL = "(EMAXCONNSESSION) max clients reached in session mode - max clients are limited to pool_size: 15";

  it("matches Supavisor's refusal as a transient connection failure", () => {
    expect(TRANSIENT_CONN_RE.test(FULL)).toBe(true);
  });

  it("still refuses to treat a real SQL error as transient", () => {
    expect(TRANSIENT_CONN_RE.test('column "x" does not exist')).toBe(false);
  });

  it("runs the query again on a fresh client and answers with its rows", async () => {
    let calls = 0;
    let made = 0;
    const client = (fail: boolean) => ({
      unsafe: async () => {
        calls++;
        if (fail) throw new Error(FULL);
        return Object.assign([{ n: 1 }], { count: 1 });
      },
    });
    const db = d1Compat(() => client(made++ === 0) as never);
    const r = await db.prepare("SELECT 1 AS n").all<{ n: number }>();
    expect([...(r.results as Array<{ n: number }>)]).toEqual([{ n: 1 }]);
    expect(calls).toBe(2);
  });
});

describe("a save whose answer is lost", () => {
  const LOST = "write CONNECTION_CLOSED";
  const REFUSED = "too many clients already";

  function databaseFailingOnce(message: string) {
    const sent: string[] = [];
    let opened = 0;
    const db = d1Compat(() => {
      const isFirst = opened++ === 0;
      return {
        unsafe: async (text: string) => {
          sent.push(text);
          if (isFirst) throw new Error(message);
          return Object.assign([{ id: 7 }], { count: 1 });
        },
      } as unknown as Sql;
    });
    return { db, sent };
  }

  afterEach(() => { vi.useRealTimers(); });

  it.each([
    "INSERT INTO payments (amount) VALUES (1)",
    "UPDATE payments SET amount = 1",
    "DELETE FROM payments",
    "WITH u AS (UPDATE payments SET amount = 1 RETURNING id) SELECT id FROM u",
    "SELECT scm.next_doc_no_n(?, ?) AS n",
  ])("is not sent a second time: %s", async (statement) => {
    const { db, sent } = databaseFailingOnce(LOST);
    await expect(db.prepare(statement).run()).rejects.toThrow(LOST);
    expect(sent).toHaveLength(1);
  });

  it("is sent again when the connection was refused before it ran", async () => {
    const { db, sent } = databaseFailingOnce(REFUSED);
    expect((await db.prepare("INSERT INTO payments (amount) VALUES (1)").run()).meta.last_row_id).toBe(7);
    expect(sent).toHaveLength(2);
  });

  it.each(["SELECT id, updated_at FROM payments", "WITH p AS (SELECT id FROM payments) SELECT id FROM p"])(
    "does not stop a read from being asked again: %s",
    async (statement) => {
      const { db, sent } = databaseFailingOnce(LOST);
      expect(await db.prepare(statement).first("id")).toBe(7);
      expect(sent).toHaveLength(2);
    },
  );

  function databaseThatTakesItsTime() {
    const sent: string[] = [];
    let answer = (_rows: unknown): void => {};
    const db = d1Compat(() => ({
      unsafe: (text: string) => {
        sent.push(text);
        return new Promise((resolve) => { answer = resolve; });
      },
    }) as unknown as Sql);
    return { db, sent, finish: () => answer(Object.assign([{ id: 7 }], { count: 1 })) };
  }

  it("waits for a slow save instead of sending it again", async () => {
    vi.useFakeTimers();
    const { db, sent, finish } = databaseThatTakesItsTime();
    const saved = db.prepare("INSERT INTO payments (amount) VALUES (1)").run();
    await vi.advanceTimersByTimeAsync(20_000);
    finish();
    expect((await saved).meta.last_row_id).toBe(7);
    expect(sent).toHaveLength(1);
  });
});
