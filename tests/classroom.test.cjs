'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../app');
const { cleanAttendance, cleanAnnouncement, createBackup, restoreBackup } = require('../database');

const instructor = {
  uid: 'instructor-1',
  email: 'instructor@example.com',
  email_verified: true,
  name: 'Instructor One'
};
const otherInstructor = {
  uid: 'instructor-2',
  email: 'other@example.com',
  email_verified: true,
  name: 'Instructor Two'
};
const superAdmin = {
  uid: 'super-1',
  email: 'admin@example.com',
  email_verified: true,
  name: 'Super Admin'
};

function makeDatabase() {
  const students = new Map([
    ['student-1', { _id: 'student-1', name: 'Alice', className: '5A', sponsorId: 'instructor-1', grades: [], loginCount: 0 }],
    ['student-2', { _id: 'student-2', name: 'Bob', className: '5B', sponsorId: 'instructor-2', grades: [], loginCount: 0 }]
  ]);
  const attendance = new Map();
  const announcements = new Map();
  const logs = [];
  let nextAnnouncementId = 1;
  const attendanceKey = (studentId, date) => `${studentId}|${date}`;
  const withStudent = record => {
    const student = students.get(record.studentId);
    return {
      ...record,
      studentName: student?.name || null,
      className: student?.className || null,
      sponsorId: student?.sponsorId || null
    };
  };

  return {
    studentStore: students,
    attendanceRecords: attendance,
    announcementRecords: announcements,
    logEntries: logs,
    students: {
      get: async id => students.get(id) || null,
      incrementLoginCount: async id => {
        const student = students.get(id);
        if (!student) return null;
        student.loginCount += 1;
        return student;
      },
      listBySponsor: async sponsorId => [...students.values()].filter(student => student.sponsorId === sponsorId),
      listAll: async () => [...students.values()]
    },
    settings: {
      get: async sponsorId => sponsorId === 'instructor-1'
        ? { sponsorId, schoolName: 'Test School' }
        : null
    },
    logs: { create: async entry => { logs.push(entry); return entry; } },
    attendance: {
      list: async (query = {}) => {
        let records = [...attendance.values()].map(withStudent);
        if (query.studentId) records = records.filter(record => record.studentId === query.studentId);
        if (query.sponsorId) records = records.filter(record => record.sponsorId === query.sponsorId);
        if (query.startDate) records = records.filter(record => record.date >= query.startDate);
        if (query.endDate) records = records.filter(record => record.date <= query.endDate);
        return records.sort((a, b) => b.date.localeCompare(a.date));
      },
      listForStudent: async function (studentId, query = {}) {
        return this.list({ ...query, studentId });
      },
      upsert: async (studentId, input, metadata) => {
        const value = cleanAttendance(input);
        const record = {
          _id: attendance.size + 1,
          studentId,
          date: value.date,
          status: value.status,
          note: value.note,
          markedBy: metadata.markedBy,
          markedByEmail: metadata.markedByEmail,
          createdAt: '2026-12-18T00:00:00.000Z',
          updatedAt: '2026-12-18T00:00:00.000Z'
        };
        attendance.set(attendanceKey(studentId, value.date), record);
        return withStudent(record);
      }
    },
    announcements: {
      get: async id => announcements.get(Number(id)) || null,
      list: async (query = {}) => {
        let records = [...announcements.values()];
        if (query.sponsorId) records = records.filter(record => record.sponsorId === query.sponsorId);
        if (query.className) records = records.filter(record => record.className === query.className);
        return records;
      },
      listForStudent: async student => {
        const studentClass = String(student.className || '').trim().toLowerCase();
        return [...announcements.values()].filter(record =>
          record.sponsorId === student.sponsorId &&
          (record.className === null || String(record.className || '').trim().toLowerCase() === studentClass)
        );
      },
      create: async (input, metadata) => {
        const value = cleanAnnouncement(input);
        const record = {
          _id: nextAnnouncementId++,
          ...value,
          createdBy: metadata.createdBy,
          createdByEmail: metadata.createdByEmail,
          createdAt: '2026-12-18T00:00:00.000Z',
          updatedAt: '2026-12-18T00:00:00.000Z'
        };
        announcements.set(record._id, record);
        return record;
      },
      update: async (id, input, { sponsorId = null } = {}) => {
        const existing = announcements.get(Number(id));
        if (!existing || (sponsorId && existing.sponsorId !== sponsorId)) return null;
        const value = cleanAnnouncement({ ...input, sponsorId: existing.sponsorId }, existing);
        const updated = { ...existing, ...value, updatedAt: '2026-12-18T00:00:00.000Z' };
        announcements.set(existing._id, updated);
        return updated;
      },
      remove: async (id, { sponsorId = null } = {}) => {
        const existing = announcements.get(Number(id));
        if (!existing || (sponsorId && existing.sponsorId !== sponsorId)) return null;
        announcements.delete(existing._id);
        return existing;
      }
    },
    createBackup: async () => ({ data: {} }),
    restoreBackup: async () => ({})
  };
}

function makeAuth() {
  const users = {
    'instructor-token': instructor,
    'other-token': otherInstructor,
    'super-token': superAdmin
  };
  return {
    verifyIdToken: async token => {
      if (!users[token]) throw new Error('Invalid token');
      return users[token];
    },
    getUser: async uid => {
      if (uid === 'instructor-1' || uid === 'instructor-2') return users[uid === 'instructor-1' ? 'instructor-token' : 'other-token'];
      throw new Error('User not found');
    }
  };
}

async function withApp(database, callback) {
  const app = createApp({
    env: { SUPER_ADMIN_EMAILS: 'admin@example.com' },
    database,
    auth: makeAuth(),
    mailer: { sendMail: async () => {} }
  });
  const server = app.listen(0);
  await new Promise(resolve => server.once('listening', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  try {
    await callback(baseUrl);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}

async function request(baseUrl, path, { method = 'GET', token = 'instructor-token', body } = {}) {
  const response = await fetch(baseUrl + path, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {})
    },
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  return { status: response.status, body: await response.json() };
}

test('instructors can mark their own attendance but cannot access another instructor student', async () => {
  const database = makeDatabase();
  await withApp(database, async baseUrl => {
    const saved = await request(baseUrl, '/api/attendance/student-1', {
      method: 'PUT',
      body: { date: '2026-12-18', status: 'present', note: 'On time' }
    });
    assert.equal(saved.status, 200);
    assert.equal(saved.body.data.markedBy, 'instructor-1');

    const forbidden = await request(baseUrl, '/api/attendance/student-2', {
      method: 'PUT',
      body: { date: '2026-12-18', status: 'absent' }
    });
    assert.equal(forbidden.status, 404);
    const forbiddenRead = await request(baseUrl, '/api/attendance?studentId=student-2');
    assert.equal(forbiddenRead.status, 404);

    const own = await request(baseUrl, '/api/attendance');
    assert.equal(own.status, 200);
    assert.equal(own.body.attendance.length, 1);
    assert.equal(own.body.summary.present, 1);

    const adminSaved = await request(baseUrl, '/api/attendance/student-2', {
      method: 'PUT', token: 'super-token', body: { date: '2026-12-18', status: 'late' }
    });
    assert.equal(adminSaved.status, 200);
  });
});

test('attendance requires authentication and validates calendar dates and statuses', async () => {
  const database = makeDatabase();
  await withApp(database, async baseUrl => {
    const unauthenticated = await request(baseUrl, '/api/attendance/student-1', {
      method: 'PUT', token: null, body: { date: '2026-12-18', status: 'present' }
    });
    assert.equal(unauthenticated.status, 401);

    const badStatus = await request(baseUrl, '/api/attendance/student-1', {
      method: 'PUT', body: { date: '2026-12-18', status: 'unknown' }
    });
    assert.equal(badStatus.status, 400);
    const badDate = await request(baseUrl, '/api/attendance/student-1', {
      method: 'PUT', body: { date: '2026-02-30', status: 'present' }
    });
    assert.equal(badDate.status, 400);
    const longNote = await request(baseUrl, '/api/attendance/student-1', {
      method: 'PUT', body: { date: '2026-12-18', status: 'present', note: 'x'.repeat(501) }
    });
    assert.equal(longNote.status, 400);
    assert.equal(database.attendanceRecords.size, 0);
  });
});

test('announcements are scoped to the instructor and superadmin can publish for a class', async () => {
  const database = makeDatabase();
  await withApp(database, async baseUrl => {
    const own = await request(baseUrl, '/api/announcements', {
      method: 'POST',
      body: { title: 'Friday assembly', body: 'Assembly at 9 AM', className: '5A' }
    });
    assert.equal(own.status, 201);
    assert.equal(own.body.data.sponsorId, 'instructor-1');

    const forbidden = await request(baseUrl, '/api/announcements', {
      method: 'POST',
      body: { sponsorId: 'instructor-2', title: 'Not mine', body: 'No' }
    });
    assert.equal(forbidden.status, 403);

    const admin = await request(baseUrl, '/api/announcements', {
      method: 'POST', token: 'super-token',
      body: { sponsorId: 'instructor-2', title: 'Other class', body: 'Other update', className: '5B' }
    });
    assert.equal(admin.status, 201);

    const ownList = await request(baseUrl, '/api/announcements');
    assert.deepEqual(ownList.body.announcements.map(record => record.title), ['Friday assembly']);
    const allList = await request(baseUrl, '/api/announcements', { token: 'super-token' });
    assert.equal(allList.body.announcements.length, 2);
  });
});

test('announcement updates and deletes enforce ownership', async () => {
  const database = makeDatabase();
  await withApp(database, async baseUrl => {
    const created = await request(baseUrl, '/api/announcements', {
      method: 'POST', token: 'super-token',
      body: { sponsorId: 'instructor-2', title: 'Private class', body: 'Bob only' }
    });
    const id = created.body.data._id;
    const forbiddenUpdate = await request(baseUrl, `/api/announcements/${id}`, {
      method: 'PUT', body: { title: 'Changed' }
    });
    assert.equal(forbiddenUpdate.status, 404);
    const forbiddenDelete = await request(baseUrl, `/api/announcements/${id}`, { method: 'DELETE' });
    assert.equal(forbiddenDelete.status, 404);

    const adminDelete = await request(baseUrl, `/api/announcements/${id}`, { method: 'DELETE', token: 'super-token' });
    assert.equal(adminDelete.status, 200);
    assert.equal(database.announcementRecords.has(id), false);
  });
});

test('student portal verifies name and returns only attendance and announcements for that student', async () => {
  const database = makeDatabase();
  await withApp(database, async baseUrl => {
    await request(baseUrl, '/api/attendance/student-1', {
      method: 'PUT', body: { date: '2026-12-18', status: 'present', note: 'Alice note' }
    });
    await request(baseUrl, '/api/attendance/student-2', {
      method: 'PUT', token: 'super-token', body: { date: '2026-12-18', status: 'absent', note: 'Bob note' }
    });
    await request(baseUrl, '/api/announcements', {
      method: 'POST', body: { title: 'Grade 5A update', body: 'For Alice', className: '5a' }
    });
    await request(baseUrl, '/api/announcements', {
      method: 'POST', body: { title: 'Whole group update', body: 'For everyone', className: '' }
    });
    await request(baseUrl, '/api/announcements', {
      method: 'POST', token: 'super-token',
      body: { sponsorId: 'instructor-2', title: 'Bob private update', body: 'For Bob', className: '5B' }
    });

    const wrongName = await request(baseUrl, '/api/student/portal', {
      method: 'POST', token: null, body: { id: 'student-1', name: 'Bob' }
    });
    assert.equal(wrongName.status, 403);
    assert.equal(database.studentStore.get('student-1').loginCount, 0);

    const response = await request(baseUrl, '/api/student/portal', {
      method: 'POST', token: null, body: { id: 'student-1', name: 'alice' }
    });
    assert.equal(response.status, 200);
    assert.equal(response.body.student._id, 'student-1');
    assert.equal(response.body.student.loginCount, 1);
    assert.deepEqual(response.body.attendance.map(record => record.studentId), ['student-1']);
    assert.deepEqual(response.body.announcements.map(record => record.title).sort(), ['Grade 5A update', 'Whole group update']);
    assert.equal(response.body.attendance[0].markedByEmail, undefined);
    assert.equal(response.body.announcements[0].createdByEmail, undefined);
  });
});

test('classroom validators reject malformed content', () => {
  assert.throws(() => cleanAttendance({ date: 'not-a-date', status: 'present' }), /YYYY-MM-DD/);
  assert.throws(() => cleanAttendance({ date: '2026-12-18', status: 'present', note: 'x'.repeat(501) }), /500/);
  assert.throws(() => cleanAnnouncement({ sponsorId: 'instructor-1', title: '', body: 'Body' }), /title is required/);
  assert.throws(() => cleanAnnouncement({ sponsorId: 'instructor-1', title: 'Title', body: 'x'.repeat(5001) }), /5000/);
});

test('backup and restore include attendance and announcements while accepting older backups', async () => {
  const batches = [];
  const client = {
    all: async sql => {
      if (sql.includes('FROM attendance')) return [{
        id: 1, student_id: 'student-1', attendance_date: '2026-12-18', status: 'present',
        note: null, marked_by: 'instructor-1', marked_by_email: 'instructor@example.com',
        created_at: '2026-12-18T00:00:00.000Z', updated_at: '2026-12-18T00:00:00.000Z'
      }];
      if (sql.includes('FROM announcements')) return [{
        id: 2, sponsor_id: 'instructor-1', class_name: '5A', title: 'Assembly', body: 'At 9 AM',
        created_by: 'instructor-1', created_by_email: 'instructor@example.com',
        created_at: '2026-12-18T00:00:00.000Z', updated_at: '2026-12-18T00:00:00.000Z'
      }];
      return [];
    },
    batch: async statements => {
      batches.push(statements);
      return statements.map(() => ({ meta: { changes: 1 } }));
    }
  };

  const backup = await createBackup(client);
  assert.equal(backup.data.attendance.length, 1);
  assert.equal(backup.data.announcements.length, 1);
  assert.equal(backup.data.attendance[0].studentId, 'student-1');
  assert.equal(backup.data.announcements[0].title, 'Assembly');

  const restored = await restoreBackup(backup.data, client);
  assert.equal(restored.attendance, 1);
  assert.equal(restored.announcements, 1);
  assert.ok(batches.flat().some(statement => statement.sql.includes('INSERT INTO attendance')));
  assert.ok(batches.flat().some(statement => statement.sql.includes('INSERT INTO announcements')));

  const oldBackup = await restoreBackup({ students: [] }, client);
  assert.equal(oldBackup.attendance, 0);
  assert.equal(oldBackup.announcements, 0);
});
