'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../app');

const instructorUser = {
  uid: 'instructor-1',
  email: 'instructor@example.com',
  email_verified: true,
  name: 'Instructor One'
};
const superAdminUser = {
  uid: 'super-1',
  email: 'admin@example.com',
  email_verified: true,
  name: 'Super Admin'
};

function makeDatabase(initialStudents = []) {
  const students = new Map(initialStudents.map(student => [student._id, { ...student }]));
  const settings = new Map();
  const logs = [];
  const settingsWrites = [];

  return {
    studentsStore: students,
    settingsStore: settings,
    logEntries: logs,
    settingsWrites,
    students: {
      get: async id => students.get(id) || null,
      create: async input => {
        const student = {
          loginCount: 0,
          grades: [],
          ...input,
          _id: input.id
        };
        students.set(student._id, student);
        return student;
      },
      update: async (id, input, options = {}) => {
        const existing = students.get(id);
        if (!existing) return null;
        if (options.sponsorId && existing.sponsorId !== options.sponsorId) return null;
        const updated = { ...existing, ...input, _id: id };
        if (options.sponsorId) updated.sponsorId = options.sponsorId;
        students.set(id, updated);
        return updated;
      },
      remove: async (id, sponsorId = null) => {
        const existing = students.get(id);
        if (!existing) return null;
        if (sponsorId && existing.sponsorId !== sponsorId) return null;
        students.delete(id);
        return existing;
      },
      listBySponsor: async sponsorId => [...students.values()].filter(student => student.sponsorId === sponsorId),
      listAll: async () => [...students.values()]
    },
    settings: {
      get: async sponsorId => settings.get(sponsorId) || null,
      upsert: async (sponsorId, input) => {
        const value = { sponsorId, ...input };
        settings.set(sponsorId, value);
        settingsWrites.push(value);
        return value;
      },
      listAll: async () => [...settings.values()],
      remove: async sponsorId => settings.delete(sponsorId)
    },
    logs: {
      create: async entry => {
        logs.push(entry);
        return entry;
      }
    },
    createBackup: async () => ({ version: '1', data: { students: [] } }),
    restoreBackup: async () => ({ students: 0 })
  };
}

function makeAuth() {
  const calls = { createUser: [], verifyIdToken: [], deleteUser: [] };
  const users = {
    'instructor-token': instructorUser,
    'super-token': superAdminUser,
    'unverified-token': { ...instructorUser, email_verified: false }
  };
  return {
    calls,
    verifyIdToken: async token => {
      calls.verifyIdToken.push(token);
      if (!users[token]) throw new Error('Invalid token');
      return users[token];
    },
    getUser: async uid => {
      if (uid === 'instructor-1' || uid === 'instructor-2') return { uid, email: `${uid}@example.com` };
      throw new Error('User not found');
    },
    createUser: async properties => {
      calls.createUser.push(properties);
      return { uid: 'new-instructor', ...properties };
    },
    generateEmailVerificationLink: async email => `https://example.test/verify?email=${encodeURIComponent(email)}`,
    updateUser: async () => ({}),
    revokeRefreshTokens: async () => {},
    deleteUser: async uid => {
      calls.deleteUser.push(uid);
      return {};
    },
    generatePasswordResetLink: async () => 'https://example.test/reset'
  };
}

async function withApp(database, auth, callback) {
  const app = createApp({
    env: { SUPER_ADMIN_EMAILS: 'admin@example.com' },
    database,
    auth,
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

test('instructor can enter grades initially but cannot change them later', async () => {
  const database = makeDatabase([{ _id: 'student-1', name: 'Student', sponsorId: 'instructor-1', grades: [] }]);
  const auth = makeAuth();
  await withApp(database, auth, async baseUrl => {
    const initial = await request(baseUrl, '/api/students/student-1', {
      method: 'PUT',
      body: { grades: [{ subject: 'Math', p1: 90 }] }
    });
    assert.equal(initial.status, 200);

    const changed = await request(baseUrl, '/api/students/student-1', {
      method: 'PUT',
      body: { grades: [{ subject: 'Math', p1: 70 }] }
    });
    assert.equal(changed.status, 403);
    assert.match(changed.body.message, /cannot change grades/);
    assert.equal(database.studentsStore.get('student-1').grades[0].p1, 90);
  });
});

test('instructor cannot delete or transfer a student', async () => {
  const database = makeDatabase([{ _id: 'student-1', name: 'Student', sponsorId: 'instructor-1', grades: [] }]);
  const auth = makeAuth();
  await withApp(database, auth, async baseUrl => {
    const transferred = await request(baseUrl, '/api/students/student-1', {
      method: 'PUT',
      body: { sponsorId: 'instructor-2' }
    });
    assert.equal(transferred.status, 403);
    assert.equal(database.studentsStore.get('student-1').sponsorId, 'instructor-1');

    const deleted = await request(baseUrl, '/api/students/student-1', { method: 'DELETE' });
    assert.equal(deleted.status, 403);
    assert.ok(database.studentsStore.has('student-1'));
  });
});

test('superadmin can change grades and transfer a student', async () => {
  const database = makeDatabase([{ _id: 'student-1', name: 'Student', sponsorId: 'instructor-1', grades: [{ subject: 'Math', p1: 90 }] }]);
  const auth = makeAuth();
  await withApp(database, auth, async baseUrl => {
    const response = await request(baseUrl, '/api/students/student-1', {
      method: 'PUT',
      token: 'super-token',
      body: { grades: [{ subject: 'Math', p1: 75 }], sponsorId: 'instructor-2' }
    });
    assert.equal(response.status, 200);
    assert.equal(database.studentsStore.get('student-1').grades[0].p1, 75);
    assert.equal(database.studentsStore.get('student-1').sponsorId, 'instructor-2');
  });
});

test('superadmin can delete a student', async () => {
  const database = makeDatabase([{ _id: 'student-1', name: 'Student', sponsorId: 'instructor-1', grades: [] }]);
  const auth = makeAuth();
  await withApp(database, auth, async baseUrl => {
    const response = await request(baseUrl, '/api/students/student-1', { method: 'DELETE', token: 'super-token' });
    assert.equal(response.status, 200);
    assert.equal(database.studentsStore.has('student-1'), false);
  });
});

test('only superadmin can create an instructor with email verification', async () => {
  const database = makeDatabase();
  const auth = makeAuth();
  await withApp(database, auth, async baseUrl => {
    const forbidden = await request(baseUrl, '/api/instructors', {
      method: 'POST',
      body: { email: 'new@example.com', password: 'secret12', name: 'New Instructor' }
    });
    assert.equal(forbidden.status, 403);
    assert.equal(auth.calls.createUser.length, 0);

    const created = await request(baseUrl, '/api/instructors', {
      method: 'POST',
      token: 'super-token',
      body: {
        email: 'new@example.com',
        password: 'secret12',
        name: 'New Instructor',
        schoolName: 'Test School',
        academicYear: '2026-2027'
      }
    });
    assert.equal(created.status, 201);
    assert.equal(auth.calls.createUser.length, 1);
    assert.equal(auth.calls.createUser[0].emailVerified, false);
    assert.equal(database.settingsWrites.length, 1);
    assert.equal(database.settingsWrites[0].sponsorId, 'new-instructor');
    assert.match(created.body.verificationLink, /verify/);
    assert.equal(database.logEntries.at(-1).action, 'CREATE_INSTRUCTOR');
  });
});

test('instructor can create a student with initial grades but cannot assign another owner', async () => {
  const database = makeDatabase();
  const auth = makeAuth();
  await withApp(database, auth, async baseUrl => {
    const created = await request(baseUrl, '/api/students', {
      method: 'POST',
      body: {
        id: 'student-new',
        name: 'New Student',
        sponsorId: 'instructor-1',
        grades: [{ subject: 'Math', p1: 85 }]
      }
    });
    assert.equal(created.status, 201);
    assert.equal(database.studentsStore.get('student-new').sponsorId, 'instructor-1');

    const reassigned = await request(baseUrl, '/api/students', {
      method: 'POST',
      body: { id: 'student-other', name: 'Other Student', sponsorId: 'instructor-2' }
    });
    assert.equal(reassigned.status, 403);
    assert.equal(database.studentsStore.has('student-other'), false);
  });
});

test('instructor cannot read another instructor student but superadmin can', async () => {
  const database = makeDatabase([{ _id: 'student-1', name: 'Student', sponsorId: 'instructor-2', grades: [] }]);
  const auth = makeAuth();
  await withApp(database, auth, async baseUrl => {
    const forbidden = await request(baseUrl, '/api/students/student-1');
    assert.equal(forbidden.status, 404);

    const allowed = await request(baseUrl, '/api/students/student-1', { token: 'super-token' });
    assert.equal(allowed.status, 200);
    assert.equal(allowed.body._id, 'student-1');
  });
});

test('unchanged grades with different object key order do not block a non-grade update', async () => {
  const database = makeDatabase([{
    _id: 'student-1',
    name: 'Student',
    sponsorId: 'instructor-1',
    grades: [{ subject: 'Math', p1: 90 }]
  }]);
  const auth = makeAuth();
  await withApp(database, auth, async baseUrl => {
    const response = await request(baseUrl, '/api/students/student-1', {
      method: 'PUT',
      body: { name: 'Updated Student', grades: [{ p1: 90, subject: 'Math' }] }
    });
    assert.equal(response.status, 200);
    assert.equal(database.studentsStore.get('student-1').name, 'Updated Student');
  });
});

test('superadmin can create a student for another instructor', async () => {
  const database = makeDatabase();
  const auth = makeAuth();
  await withApp(database, auth, async baseUrl => {
    const response = await request(baseUrl, '/api/students', {
      method: 'POST',
      token: 'super-token',
      body: { id: 'student-new', name: 'New Student', sponsorId: 'instructor-2' }
    });
    assert.equal(response.status, 201);
    assert.equal(database.studentsStore.get('student-new').sponsorId, 'instructor-2');
  });
});

test('an unverified email identity cannot use authenticated student lookup', async () => {
  const database = makeDatabase([{ _id: 'student-1', name: 'Student', sponsorId: 'instructor-1', grades: [] }]);
  const auth = makeAuth();
  await withApp(database, auth, async baseUrl => {
    const response = await request(baseUrl, '/api/students/student-1', { token: 'unverified-token' });
    assert.equal(response.status, 403);
    assert.match(response.body.error, /must be verified/);
  });
});

test('only superadmin can permanently remove an instructor', async () => {
  const database = makeDatabase();
  database.settingsStore.set('instructor-2', { sponsorId: 'instructor-2' });
  const auth = makeAuth();
  await withApp(database, auth, async baseUrl => {
    const forbidden = await request(baseUrl, '/api/instructors/instructor-2', { method: 'DELETE' });
    assert.equal(forbidden.status, 403);
    assert.equal(auth.calls.deleteUser.length, 0);

    const removed = await request(baseUrl, '/api/instructors/instructor-2', {
      method: 'DELETE',
      token: 'super-token'
    });
    assert.equal(removed.status, 200);
    assert.deepEqual(auth.calls.deleteUser, ['instructor-2']);
    assert.equal(database.settingsStore.has('instructor-2'), false);
    assert.equal(database.logEntries.at(-1).action, 'DELETE_INSTRUCTOR');
  });
});
