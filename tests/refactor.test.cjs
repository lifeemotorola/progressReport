'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { D1Client, createDatabase } = require('../database');
const { createWorkerMailer } = require('../mailer');
const { sendWeeklyBackup } = require('../backup');

function directBinding() {
  const calls = [];
  const binding = {
    calls,
    prepare(sql) {
      return {
        bind(...params) {
          const statement = { sql, params };
          calls.push(statement);
          return {
            all: async () => ({ results: [{ id: 'student-1', name: 'A Student' }] }),
            run: async () => ({ meta: { changes: 1 } })
          };
        }
      };
    },
    async batch(statements) {
      return statements.map(() => ({ results: [], meta: { changes: 1 } }));
    }
  };
  return binding;
}

test('direct D1 binding handles all, run, and batch without HTTP fallback', async () => {
  const binding = directBinding();
  const client = new D1Client({}, async () => {
    throw new Error('HTTP fallback must not be used');
  }, binding);

  const rows = await client.all('SELECT * FROM students WHERE id = ?', ['student-1']);
  assert.equal(rows[0].id, 'student-1');
  const result = await client.run('UPDATE students SET is_archived = ?', [true]);
  assert.equal(result.meta.changes, 1);
  const batch = await client.batch([{ sql: 'DELETE FROM logs WHERE action = ?', params: ['OLD'] }]);
  assert.equal(batch[0].meta.changes, 1);
  assert.deepEqual(binding.calls[1].params, [1]);

  const database = createDatabase({ DB: binding });
  const student = await database.students.get('student-1');
  assert.equal(student._id, 'student-1');
  assert.equal(student.name, 'A Student');
});

test('Worker mailer uses the configured HTTP provider and fails closed without one', async () => {
  let request;
  const mailer = createWorkerMailer({
    EMAIL_API_URL: 'https://mail.example/send',
    EMAIL_API_KEY: 'test-key',
    EMAIL_FROM: 'sender@example.com'
  }, async (url, options) => {
    request = { url, options };
    return { ok: true, status: 200 };
  });

  await mailer.sendMail({ to: 'admin@example.com', subject: 'Backup', text: 'attached' });
  assert.equal(request.url, 'https://mail.example/send');
  assert.equal(request.options.headers.authorization, 'Bearer test-key');
  assert.equal(JSON.parse(request.options.body).from, 'sender@example.com');
  assert.equal(JSON.parse(request.options.body).to, 'admin@example.com');

  const unavailable = createWorkerMailer({});
  await assert.rejects(() => unavailable.sendMail({ to: 'admin@example.com' }), /EMAIL_API_URL/);
});

test('Worker cron uses Cloudflare-compatible Sunday syntax', () => {
  const config = fs.readFileSync(path.join(__dirname, '..', 'wrangler.jsonc'), 'utf8');
  const match = config.match(/"crons"\s*:\s*\[\s*"([^"]+)"\s*\]/);
  assert.ok(match, 'Worker cron trigger is configured');
  assert.equal(match[1], '0 0 * * SUN');
});

test('weekly backup emails an attachment and records the system log', async () => {
  const messages = [];
  const logs = [];
  const database = {
    createBackup: async () => ({ version: '1.0', data: { students: [] } }),
    logs: { create: async entry => logs.push(entry) }
  };
  const mailer = { sendMail: async message => messages.push(message) };

  await sendWeeklyBackup({
    env: { SUPER_ADMIN_EMAILS: 'admin@example.com, second@example.com' },
    database,
    mailer
  });
  assert.equal(messages.length, 1);
  assert.equal(messages[0].to, 'admin@example.com,second@example.com');
  assert.equal(messages[0].attachments.length, 1);
  assert.equal(logs[0].action, 'SYSTEM_BACKUP');

  await assert.rejects(() => sendWeeklyBackup({
    env: {}, database, mailer
  }), /SUPER_ADMIN_EMAILS/);
});
