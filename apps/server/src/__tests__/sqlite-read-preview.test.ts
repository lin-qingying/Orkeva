import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync, StatementSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { extractEdgePayload } from '@orkeva/core';
import { NodeSchema, ToolNodeSnapshotSchema } from '@orkeva/shared';
import { executeDatabaseToolNode } from '../infrastructure/tools/live-tool-runtime.js';

const workspaces: string[] = [];
function fixture() {
  const workspace = mkdtempSync(path.join(tmpdir(), 'orkeva-sqlite-preview-'));
  workspaces.push(workspace);
  const file = path.join(workspace, 'samples.db');
  const db = new DatabaseSync(file);
  try {
    db.exec('CREATE TABLE items (id INTEGER PRIMARY KEY, label TEXT NOT NULL)');
    db.exec("WITH RECURSIVE seed(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM seed WHERE i<500) INSERT INTO items SELECT i, 'item-' || i FROM seed");
    db.exec('CREATE TABLE wide (label TEXT NOT NULL)');
    const put = db.prepare('INSERT INTO wide VALUES (?)');
    put.run('"汉字\\\n'.repeat(10_000));
    put.run('"汉字\\\n'.repeat(10_000));
    db.exec('CREATE TABLE oversized (label TEXT NOT NULL)');
    db.prepare('INSERT INTO oversized VALUES (?)').run('长字符'.repeat(60_000));
  } finally {
    db.close();
  }
  return (sql: string) => executeDatabaseToolNode({ toolKind: 'database', dbPath: file, sql }, workspace, file);
}

afterEach(() => {
  vi.restoreAllMocks();
  for (const workspace of workspaces.splice(0)) rmSync(workspace, { recursive: true, force: true });
});

describe('bounded SQLite database workbench previews', () => {
  it('streams ordinary rows in query order without materializing a complete result or fabricating its count', () => {
    const execute = fixture();
    const query = 'SELECT id, label FROM items ORDER BY id';
    const originalAll = StatementSync.prototype.all;
    const fullyMaterialized: string[] = [];
    vi.spyOn(StatementSync.prototype, 'all').mockImplementation(function (this: StatementSync) {
      fullyMaterialized.push(this.sourceSQL);
      return Reflect.apply(originalAll, this, []);
    });
    const preview = execute(query);
    expect(preview).toMatchObject({ status: 'ok', columns: ['id', 'label'], rowsTruncated: true });
    expect(preview.rows).toHaveLength(200);
    expect(preview.rows![0]).toEqual([1, 'item-1']);
    expect(preview.rows![199]).toEqual([200, 'item-200']);
    expect(preview.rowCount).toBeUndefined();
    expect(fullyMaterialized).not.toContain(query);
    expect(ToolNodeSnapshotSchema.parse(preview).rowsTruncated).toBe(true);
    const source = NodeSchema.parse({
      id: 'read-fixture', type: 'tool', title: 'Read report', prompt: '', position: { x: 0, y: 0 },
      toolConfig: { toolKind: 'database' }, toolSnapshot: preview,
    });
    const summary = extractEdgePayload(source, 'summary').content;
    expect(summary).toContain('total row count was not calculated');
    expect(summary).not.toContain('Rows: 200');
    expect(extractEdgePayload(source, 'full').content).toContain('Preview rows (25)');
  });

  it('recognizes actual SELECT/VALUES after comments and a quoted, nested CTE header', () => {
    const execute = fixture();
    const plain = execute("/* read-only fixture; UPDATE is a word here */ SELECT 'delete' AS label");
    expect(plain).toMatchObject({ status: 'ok', columns: ['label'], rows: [['delete']], rowCount: 1 });
    const view = execute(
      "WITH [series(source)](x) AS NOT MATERIALIZED (SELECT id FROM items WHERE label <> 'INSERT()'), " +
      '"values"(x) AS (SELECT (x) FROM [series(source)]) SELECT x FROM "values" ORDER BY x',
    );
    expect(view).toMatchObject({ status: 'ok', columns: ['x'], rowsTruncated: true });
    expect(view.rows!.slice(0, 2)).toEqual([[1], [2]]);

    expect(execute("WITH RECURSIVE n(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM n WHERE x<3) SELECT x FROM n"))
      .toMatchObject({ status: 'ok', rows: [[1], [2], [3]], rowCount: 3 });
    expect(execute('VALUES (1, NULL)')).toMatchObject({ status: 'ok', rows: [[1, null]], rowCount: 1 });
  });

  it('counts JSON escaping and UTF-8 bytes, and omits a row that cannot fit even by itself', () => {
    const execute = fixture();
    const wide = execute('SELECT label FROM wide ORDER BY rowid');
    expect(wide).toMatchObject({ status: 'ok', columns: ['label'], rowsTruncated: true });
    expect(wide.rows).toHaveLength(1);
    expect(Buffer.byteLength(JSON.stringify(wide.rows))).toBeLessThanOrEqual(128 * 1024);
    expect(wide.rowCount).toBeUndefined();
    const tooLarge = execute('SELECT label FROM oversized');
    expect(tooLarge).toMatchObject({ status: 'ok', columns: ['label'], rows: [], rowsTruncated: true });
    expect(tooLarge.rowCount).toBeUndefined();
  });

  it('reports an exact count only when the iterator reaches the end, including empty and exact-cap results', () => {
    const execute = fixture();
    const exact = execute('SELECT id FROM items ORDER BY id LIMIT 200');
    expect(exact).toMatchObject({ status: 'ok', columns: ['id'], rowCount: 200 });
    expect(exact.rows).toHaveLength(200);
    expect(exact.rowsTruncated).toBeUndefined();
    expect(execute('SELECT id, label FROM items WHERE id < 0')).toMatchObject({
      status: 'ok', columns: ['id', 'label'], rows: [], rowCount: 0,
    });
  });

  it.each([undefined, false])('shows the known total when the model receives only 25 rows (flag %s)', (rowsTruncated) => {
    const execute = fixture();
    const source = (limit: number) => NodeSchema.parse({
      id: 'bounded-model-read', type: 'tool', title: 'Read report', prompt: '', position: { x: 0, y: 0 },
      toolConfig: { toolKind: 'database' },
      toolSnapshot: { ...execute('SELECT id, label FROM items ORDER BY id LIMIT ' + limit), rowsTruncated },
    });
    const exact = source(30);
    expect(extractEdgePayload(exact, 'summary').content).toContain('Rows: 30');
    const modelPreview = extractEdgePayload(exact, 'full').content;
    expect(modelPreview).toContain('Preview rows (25 of 30):');
    expect(modelPreview).not.toContain('total row count was not calculated');
    expect(modelPreview).toContain('25 | item-25');
    expect(modelPreview).not.toContain('26 | item-26');
    expect(extractEdgePayload(source(2), 'full').content).toContain('Rows (2):');
  });

  it('does not route writes with RETURNING, including WITH-prefixed writes, through the preview', () => {
    const execute = fixture();
    const normal = execute("INSERT INTO items VALUES (501, 'created') RETURNING id");
    expect(normal).toMatchObject({
      status: 'ok', columns: ['changes', 'lastInsertRowid'], rows: [[1, 501]], rowCount: 1,
    });
    const withClause = execute("WITH label(x) AS (VALUES('edited')) UPDATE items SET label = (SELECT x FROM label) WHERE id = 501 RETURNING id");
    expect(withClause).toMatchObject({ status: 'ok', columns: ['changes', 'lastInsertRowid'], rowCount: 1 });
    expect(withClause.rows?.[0]?.[0]).toBe(1);
    expect(execute('SELECT label FROM items WHERE id = 501')).toMatchObject({
      status: 'ok', rows: [['edited']], rowCount: 1,
    });
  });

  it('keeps ordinary inspection statements on their existing path', () => {
    const execute = fixture();
    expect(execute('PRAGMA table_info(items)')).toMatchObject({
      status: 'ok', columns: ['cid', 'name', 'type', 'notnull', 'dflt_value', 'pk'], rowCount: 2,
    });
    expect(execute('EXPLAIN QUERY PLAN SELECT id FROM items')).toMatchObject({
      status: 'ok', columns: ['id', 'parent', 'notused', 'detail'],
    });
  });
});
