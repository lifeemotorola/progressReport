'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  D1Client,
  createDatabase,
  cleanStudent,
  studentFromRow,
  normalizeParams
} = require('../database');

function response(payload, ok = true, status = 200) {
  return { ok, status, json: async () => payload };
}

test('D1Client sends parameterized queries to the protected Worker', async () => {
  const calls = [];
  const client = new D1Client({
    D1_PROXY_URL: 'https://worker.example/',
    D1_PROXY_SECRET: 'test-secret'
  }, async (url, options) => {
    calls.push({ url, options });
    return response({ results: [{ id: 's1' }], meta: {} });
  });

  const rows = await client.all('SELECT * FROM students WHERE id = ?', ['s1']);
  assert.deepEqual(rows, [{ id: 's1' }]);
  assert.equal(calls[0].url, 'https://worker.example/__internal/d1/query');
  assert.equal(calls[0].options.headers.authorization, 'Bearer test-secret');
  assert.deepEqual(JSON.parse(calls[0].options.body), {
    sql: 'SELECT * FROM students WHERE id = ?',
    params: ['s1'],
    mode: 'all'
  });
});

test('D1Client normalizes booleans, dates, and missing values', async () => {
  let body;
  const client = new D1Client({
    D1_PROXY_URL: 'https://worker.example',
    D1_PROXY_SECRET: 'test-secret'
  }, async (url, options) => {
    body = JSON.parse(options.body);
    return response({ results: [], meta: { changes: 1 } });
  });
  const date = new Date('2026-01-02T03:04:05.000Z');
  await client.run('UPDATE students SET is_archived = ? WHERE id = ?', [true, undefined]);
  assert.deepEqual(body.params, [1, null]);
  assert.deepEqual(normalizeParams([date, false]), [date.toISOString(), 0]);
});

test('D1Client returns batch responses and surfaces proxy errors', async () => {
  const client = new D1Client({
    D1_PROXY_URL: 'https://worker.example',
    D1_PROXY_SECRET: 'test-secret'
  }, async () => response({ responses: [{ results: [], meta: { changes: 2 } }] }));
  const result = await client.batch([{ sql: 'DELETE FROM logs WHERE action = ?', params: ['OLD'] }]);
  assert.equal(result[0].meta.changes, 2);

  const failing = new D1Client({
    D1_PROXY_URL: 'https://worker.example',
    D1_PROXY_SECRET: 'test-secret'
  }, async () => response({ error: 'constraint failed' }, false, 400));
  await assert.rejects(() => failing.all('SELECT 1'), /constraint failed/);
});

test('student rows retain the frontend API shape', () => {
  const student = studentFromRow({
    id: 'student-1',
    name: 'A Student',
    class_name: 'Class A',
    roll_number: '7',
    school_name: 'School',
    academic_year: '2026-2027',
    principal_comment: 'Good work',
    is_archived: 1,
    sponsor_id: 'instructor-1',
    grades_json: '[{"subject":"Math","p1":90}]',
    login_count: 3,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-02T00:00:00.000Z'
  });
  assert.equal(student._id, 'student-1');
  assert.equal(student.className, 'Class A');
  assert.equal(student.isArchived, true);
  assert.deepEqual(student.grades, [{ subject: 'Math', p1: 90 }]);
  assert.equal(student.loginCount, 3);
});

test('student validation keeps dynamic grade fields and enforces subject limit', () => {
  const student = cleanStudent({
    id: 'student-1',
    name: 'A Student',
    sponsorId: 'instructor-1',
    grades: [{ subject: 'Math', p1: 90, exam1: 85 }]
  });
  assert.deepEqual(student.grades[0], { subject: 'Math', p1: 90, exam1: 85 });
  assert.throws(() => cleanStudent({
    id: 'student-2',
    name: 'Another Student',
    grades: Array.from({ length: 16 }, (_, index) => ({ subject: `Subject ${index}` }))
  }), /at most 15/);
});

test('superadmin transfer persists the requested sponsor in D1', async () => {
  const existingRow = {
    id: 'student-1',
    name: 'A Student',
    class_name: 'Class A',
    roll_number: '7',
    school_name: 'School',
    academic_year: '2026-2027',
    principal_comment: '',
    is_archived: 0,
    sponsor_id: 'instructor-1',
    grades_json: '[]',
    login_count: 0,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z'
  };
  let updateParams;
  const binding = {
    prepare(sql) {
      return {
        bind(...params) {
          return {
            all: async () => ({
              results: [updateParams ? { ...existingRow, sponsor_id: updateParams[7] } : existingRow]
            }),
            run: async () => {
              updateParams = params;
              return { meta: { changes: 1 } };
            }
          };
        }
      };
    }
  };
  const database = createDatabase({ DB: binding });
  const updated = await database.students.update('student-1', { sponsorId: 'instructor-2' }, {
    allowTransfer: true,
    resetLoginCount: false
  });
  assert.equal(updateParams[7], 'instructor-2');
  assert.equal(updated.sponsorId, 'instructor-2');
});
