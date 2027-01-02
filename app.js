'use strict';

const express = require('express');
const cors = require('cors');
const path = require('path');
const { createNotificationService } = require('./notifications');

function createApp({ env, database, auth, mailer, publicDirectory = null }) {
  if (!env || !database || !auth || !mailer) {
    throw new Error('createApp requires env, database, auth, and mailer.');
  }

  const { students, settings, logs, attendance, announcements, parentGuardians, createBackup, restoreBackup } = database;
  const notificationService = createNotificationService({ database, mailer, env });
  const SUPER_ADMINS = env.SUPER_ADMIN_EMAILS
    ? env.SUPER_ADMIN_EMAILS.split(',').map(email => email.trim().toLowerCase()).filter(Boolean)
    : [];
  const isSuperAdmin = user => Boolean(
    user?.email && SUPER_ADMINS.includes(user.email.trim().toLowerCase())
  );
  const comparable = value => {
    if (Array.isArray(value)) return value.map(comparable);
    if (value && typeof value === 'object') {
      return Object.keys(value).sort().reduce((result, key) => {
        result[key] = comparable(value[key]);
        return result;
      }, {});
    }
    return value;
  };
  const gradesEqual = (left, right) =>
    JSON.stringify(comparable(left || [])) === JSON.stringify(comparable(right || []));

  const getAccessibleStudent = async (user, studentId) => {
    const student = await students.get(studentId);
    if (!student) return null;
    if (!isSuperAdmin(user) && student.sponsorId !== user.uid) return null;
    return student;
  };

  const getAccessibleGuardian = async (user, guardianId) => {
    if (!parentGuardians) return null;
    const guardian = await parentGuardians.get(guardianId);
    if (!guardian) return null;
    const student = await getAccessibleStudent(user, guardian.studentId);
    return student ? { guardian, student } : null;
  };

  const handleFeatureError = (res, error, fallback) => {
    const status = error.status || 500;
    if (status >= 500) console.error(fallback, error);
    return res.status(status).json({
      error: status === 400 ? error.message : fallback
    });
  };

  const logClassroomAction = (req, action, details, student = null) => logs.create({
    instructorId: req.user.uid,
    instructorEmail: req.user.email || 'Unknown',
    instructorName: req.user.name || 'Unknown',
    studentId: student?._id || null,
    studentName: student?.name || null,
    action,
    details
  });

  const summarizeAttendance = records => {
    const summary = { total: records.length, present: 0, absent: 0, late: 0, excused: 0 };
    records.forEach(record => {
      if (Object.prototype.hasOwnProperty.call(summary, record.status)) summary[record.status] += 1;
    });
    return summary;
  };

  const app = express();
  app.use(cors());

// Local Node serves the same dedicated asset directory used by Workers.
// The Worker passes publicDirectory: null and serves these paths through
// env.ASSETS instead, so no Node filesystem access is needed in the bundle.
if (publicDirectory) {
  const publicFiles = new Set(['index.html', 'admin.html', 'student.html', 'student-list.html',
    'superadmin.html', 'script.js', 'admin.js', 'classroom.js', 'style.css', 'logo.png',
    'apple-touch-icon.png', 'favicon-96x96.png', 'favicon.ico', 'favicon.svg',
    'site.webmanifest', 'web-app-manifest-192x192.png', 'web-app-manifest-512x512.png']);
  app.get('/:file', (req, res, next) => {
    if (!publicFiles.has(req.params.file)) return next();
    res.sendFile(path.join(publicDirectory, req.params.file));
  });

  app.get('/admin', (req, res) => {
    res.sendFile(path.join(publicDirectory, 'admin.html'));
  });
  app.get('/student.html', (req, res) => {
    res.sendFile(path.join(publicDirectory, 'student.html'));
  });
  app.get('/superadmin', (req, res) => {
    res.sendFile(path.join(publicDirectory, 'superadmin.html'));
  });
}

app.use(express.json({ limit: '16mb' }));

// --- Authentication Middleware ---
const verifyToken = async (req, res, next) => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Unauthorized: No token provided' });
  }

  const idToken = authHeader.split('Bearer ')[1];
  try {
    const decodedToken = await auth.verifyIdToken(idToken);
    if (!decodedToken.email_verified) {
      return res.status(403).json({ error: 'Unauthorized: Your email must be verified to access this platform.' });
    }
    req.user = decodedToken;
    next();
  } catch (error) {
    console.error('Token verification failed:', error);
    return res.status(403).json({ error: 'Unauthorized: Invalid token' });
  }
};

// API endpoint to GET all students belonging to the authenticated sponsor.
app.get('/api/students', verifyToken, async (req, res) => {
  try {
    const result = isSuperAdmin(req.user)
      ? await students.listAll()
      : await students.listBySponsor(req.user.uid);
    res.json(result);
  } catch (error) {
    console.error('Fetch students error:', error);
    res.status(500).json({ error: 'Server error while fetching students' });
  }
});

// API endpoint to GET a single student's data.
app.get('/api/students/:id', async (req, res) => {
  try {
    let authenticatedUser = null;
    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith('Bearer ')) {
      try {
        const idToken = authHeader.split('Bearer ')[1];
        authenticatedUser = await auth.verifyIdToken(idToken);
      } catch (e) {
        // An invalid token is treated as a student request, as before.
      }
    }

    if (authenticatedUser && !authenticatedUser.email_verified) {
      return res.status(403).json({ error: 'Unauthorized: Your email must be verified to access this platform.' });
    }

    let student = await students.get(req.params.id);
    if (!student) return res.status(404).json({ error: 'Student not found' });

    if (authenticatedUser && !isSuperAdmin(authenticatedUser) && student.sponsorId !== authenticatedUser.uid) {
      return res.status(404).json({ error: 'Student not found' });
    }

    if (!authenticatedUser) {
      if (student.loginCount >= 10) {
        return res.status(403).json({ error: 'Maximum view limit (10) reached for this period. Please contact administration.' });
      }
      student = await students.incrementLoginCount(student._id);
      if (!student) return res.status(404).json({ error: 'Student not found' });
    }

    const studentObj = { ...student };
    if (studentObj.sponsorId) {
      const sponsorSettings = await settings.get(studentObj.sponsorId);
      if (sponsorSettings && sponsorSettings.schoolName) {
        studentObj.schoolName = sponsorSettings.schoolName;
      }
    }
    res.json(studentObj);
  } catch (error) {
    console.error('Fetch student error:', error);
    res.status(500).json({ error: 'Server error while fetching student' });
  }
});

// Student portal login with attendance and class announcements. The existing
// student portal uses a name and ID rather than a student account; verify both
// values here before returning any additional classroom information.
app.post('/api/student/portal', async (req, res) => {
  try {
    const body = req.body || {};
    const studentId = body.studentId ?? body.id;
    const studentName = body.studentName ?? body.name;
    if (typeof studentId !== 'string' || !studentId.trim() ||
        typeof studentName !== 'string' || !studentName.trim()) {
      return res.status(400).json({ error: 'Student name and ID are required.' });
    }

    let student = await students.get(studentId.trim());
    if (!student) return res.status(404).json({ error: 'Invalid name or student ID.' });
    const suppliedName = studentName.trim().toLowerCase();
    const storedName = String(student.name || '').trim().toLowerCase();
    if (suppliedName !== storedName) {
      return res.status(403).json({ error: 'Invalid name or student ID.' });
    }
    if (student.loginCount >= 10) {
      return res.status(403).json({ error: 'Maximum view limit (10) reached for this period. Please contact administration.' });
    }

    student = await students.incrementLoginCount(student._id);
    if (!student) return res.status(404).json({ error: 'Student not found' });
    if (student.sponsorId) {
      const sponsorSettings = await settings.get(student.sponsorId);
      if (sponsorSettings && sponsorSettings.schoolName) student.schoolName = sponsorSettings.schoolName;
    }

    const [attendanceRecords, announcementRecords] = await Promise.all([
      attendance.listForStudent(student._id, { limit: 365 }),
      announcements.listForStudent(student)
    ]);
    // Do not expose staff email addresses or ownership metadata to students.
    const studentAttendance = attendanceRecords.map(record => ({
      studentId: record.studentId,
      date: record.date,
      status: record.status,
      note: record.note,
      updatedAt: record.updatedAt
    }));
    const studentAnnouncements = announcementRecords.map(record => ({
      _id: record._id,
      className: record.className,
      title: record.title,
      body: record.body,
      createdAt: record.createdAt
    }));
    res.json({ student, attendance: studentAttendance, announcements: studentAnnouncements });
  } catch (error) {
    console.error('Student portal error:', error);
    res.status(500).json({ error: 'Unable to load the student portal.' });
  }
});

// API endpoint to CREATE a new student.
app.post('/api/students', verifyToken, async (req, res) => {
  try {
    const { id, name, className, rollNumber, schoolName, academicYear, principalComment, isArchived, grades } = req.body;
    const superAdmin = isSuperAdmin(req.user);
    let sponsorId = req.user.uid;

    if (!superAdmin && req.body.sponsorId !== undefined && req.body.sponsorId !== sponsorId) {
      return res.status(403).json({ success: false, message: 'Instructors cannot assign students to another instructor.' });
    }
    if (superAdmin && req.body.sponsorId !== undefined) {
      sponsorId = req.body.sponsorId;
      if (typeof sponsorId !== 'string' || !sponsorId.trim()) {
        return res.status(400).json({ success: false, message: 'A valid instructor sponsor is required.' });
      }
      try {
        await auth.getUser(sponsorId);
      } catch (error) {
        return res.status(400).json({ success: false, message: 'The selected instructor does not exist.' });
      }
    }

    const existingStudent = await students.get(id);
    if (existingStudent) {
      return res.status(409).json({ success: false, message: 'A student with this ID already exists.' });
    }
    const newStudent = await students.create({
      id, name, className, rollNumber, schoolName, academicYear,
      principalComment, isArchived, grades, sponsorId
    });

    await logs.create({
      instructorId: req.user.uid,
      instructorEmail: req.user.email || 'Unknown',
      instructorName: req.user.name || 'Unknown',
      action: 'ADD_STUDENT',
      details: `Added student: ${name} (ID: ${id})`
    });

    res.status(201).json({ success: true, message: 'Student added successfully!', data: newStudent });
  } catch (error) {
    if (error.message && error.message.includes('UNIQUE constraint')) {
      return res.status(409).json({ success: false, message: 'A student with this ID already exists.' });
    }
    console.error('Create student error:', error);
    res.status(500).json({ success: false, message: 'Failed to add student.', error: error.message });
  }
});

// API endpoint to UPDATE an existing student's data.
app.put('/api/students/:id', verifyToken, async (req, res) => {
  try {
    const superAdmin = isSuperAdmin(req.user);
    const existingStudent = await students.get(req.params.id);
    if (!existingStudent) {
      return res.status(404).json({ success: false, message: 'Student not found' });
    }
    if (!superAdmin && existingStudent.sponsorId !== req.user.uid) {
      return res.status(404).json({ success: false, message: 'Student not found' });
    }

    const requestedSponsorId = req.body.sponsorId;
    if (!superAdmin && requestedSponsorId !== undefined && requestedSponsorId !== existingStudent.sponsorId) {
      return res.status(403).json({ success: false, message: 'Instructors cannot transfer students.' });
    }

    const gradesChanged = req.body.grades !== undefined &&
      !gradesEqual(req.body.grades, existingStudent.grades);
    const reportCardFields = ['name', 'className', 'rollNumber', 'schoolName', 'academicYear', 'principalComment'];
    const reportCardChanged = gradesChanged || reportCardFields.some(field =>
      req.body[field] !== undefined &&
      JSON.stringify(comparable(req.body[field] ?? null)) !== JSON.stringify(comparable(existingStudent[field] ?? null))
    );
    if (!superAdmin && existingStudent.grades?.length && gradesChanged) {
      return res.status(403).json({ success: false, message: 'Instructors cannot change grades after initial entry.' });
    }

    const { name, className, rollNumber, schoolName, academicYear, principalComment, isArchived, grades } = req.body;
    const updateData = { name, className, rollNumber, schoolName, academicYear, principalComment, isArchived, grades };
    Object.keys(updateData).forEach(key => updateData[key] === undefined && delete updateData[key]);

    if (superAdmin && requestedSponsorId !== undefined) {
      if (typeof requestedSponsorId !== 'string' || !requestedSponsorId.trim()) {
        return res.status(400).json({ success: false, message: 'A valid instructor sponsor is required.' });
      }
      try {
        await auth.getUser(requestedSponsorId);
      } catch (error) {
        return res.status(400).json({ success: false, message: 'The selected instructor does not exist.' });
      }
      updateData.sponsorId = requestedSponsorId;
    }

    const updatedStudent = await students.update(req.params.id, updateData, {
      sponsorId: superAdmin ? null : req.user.uid,
      resetLoginCount: true,
      allowTransfer: superAdmin
    });
    if (!updatedStudent) {
      return res.status(404).json({ success: false, message: 'Student not found' });
    }

    if (updateData.isArchived === true) {
      await logs.create({
        instructorId: req.user.uid,
        instructorEmail: req.user.email || 'Unknown',
        instructorName: req.user.name || 'Unknown',
        action: 'ARCHIVE_STUDENT',
        details: `Archived student: ${updatedStudent.name} (ID: ${updatedStudent._id})`
      });
    }
    if (superAdmin && updateData.sponsorId !== undefined &&
        updateData.sponsorId !== existingStudent.sponsorId) {
      await logs.create({
        instructorId: req.user.uid,
        instructorEmail: req.user.email || 'Unknown',
        instructorName: req.user.name || 'Unknown',
        action: 'TRANSFER_STUDENT',
        details: `Transferred student: ${updatedStudent.name} (ID: ${updatedStudent._id}) from ${existingStudent.sponsorId || 'System'} to ${updateData.sponsorId}`
      });
    }
    if (superAdmin && gradesChanged) {
      await logs.create({
        instructorId: req.user.uid,
        instructorEmail: req.user.email || 'Unknown',
        instructorName: req.user.name || 'Unknown',
        action: 'UPDATE_GRADES',
        details: `Updated grades for student: ${updatedStudent.name} (ID: ${updatedStudent._id})`
      });
    }

    const notifications = reportCardChanged
      ? await notificationService.reportCard(updatedStudent)
      : { sent: 0, failed: 0, triggered: false };
    res.json({
      success: true,
      message: 'Student data updated successfully',
      data: updatedStudent,
      notifications
    });
  } catch (error) {
    console.error('Update student error:', error);
    res.status(500).json({ success: false, message: 'Failed to update student.', error: error.message });
  }
});

// API endpoint to DELETE a student.
app.delete('/api/students/:id', verifyToken, async (req, res) => {
  try {
    if (!isSuperAdmin(req.user)) {
      return res.status(403).json({ success: false, message: 'Only superadmin can delete students.' });
    }
    const deletedStudent = await students.remove(req.params.id, null);
    if (!deletedStudent) {
      return res.status(404).json({ success: false, message: 'Student not found' });
    }

    await logs.create({
      instructorId: req.user.uid,
      instructorEmail: req.user.email || 'Unknown',
      instructorName: req.user.name || 'Unknown',
      action: 'DELETE_STUDENT',
      details: `Deleted student: ${deletedStudent.name} (ID: ${deletedStudent._id})`
    });
    res.json({ success: true, message: 'Student deleted successfully.' });
  } catch (error) {
    console.error('Delete student error:', error);
    res.status(500).json({ success: false, message: 'Failed to delete student.', error: error.message });
  }
});

// Staff-managed parent/guardian contacts. These routes never create parent
// accounts and are never included in the public student portal response.
app.get('/api/students/:studentId/guardians', verifyToken, async (req, res) => {
  try {
    const student = await getAccessibleStudent(req.user, req.params.studentId);
    if (!student) return res.status(404).json({ error: 'Student not found' });
    const guardians = await parentGuardians.listForStudent(student._id);
    res.json({ guardians });
  } catch (error) {
    handleFeatureError(res, error, 'Failed to fetch parent/guardian contacts.');
  }
});

app.post('/api/students/:studentId/guardians', verifyToken, async (req, res) => {
  try {
    const student = await getAccessibleStudent(req.user, req.params.studentId);
    if (!student) return res.status(404).json({ error: 'Student not found' });
    const guardian = await parentGuardians.create({
      ...(req.body || {}),
      studentId: student._id
    });
    await logClassroomAction(
      req,
      'ADD_PARENT_GUARDIAN',
      `Added parent/guardian contact ${guardian.name} for ${student.name}`,
      student
    );
    res.status(201).json({ success: true, data: guardian });
  } catch (error) {
    if (error.message && error.message.includes('UNIQUE constraint')) {
      return res.status(409).json({ error: 'This email is already registered for the student.' });
    }
    handleFeatureError(res, error, 'Failed to add parent/guardian contact.');
  }
});

app.put('/api/guardians/:id', verifyToken, async (req, res) => {
  try {
    const access = await getAccessibleGuardian(req.user, req.params.id);
    if (!access) return res.status(404).json({ error: 'Parent/guardian contact not found' });
    const guardian = await parentGuardians.update(req.params.id, {
      name: req.body?.name,
      email: req.body?.email,
      relationship: req.body?.relationship
    });
    if (!guardian) return res.status(404).json({ error: 'Parent/guardian contact not found' });
    await logClassroomAction(
      req,
      'UPDATE_PARENT_GUARDIAN',
      `Updated parent/guardian contact ${guardian.name} for ${access.student.name}`,
      access.student
    );
    res.json({ success: true, data: guardian });
  } catch (error) {
    if (error.message && error.message.includes('UNIQUE constraint')) {
      return res.status(409).json({ error: 'This email is already registered for the student.' });
    }
    handleFeatureError(res, error, 'Failed to update parent/guardian contact.');
  }
});

app.delete('/api/guardians/:id', verifyToken, async (req, res) => {
  try {
    const access = await getAccessibleGuardian(req.user, req.params.id);
    if (!access) return res.status(404).json({ error: 'Parent/guardian contact not found' });
    const guardian = await parentGuardians.remove(req.params.id);
    if (!guardian) return res.status(404).json({ error: 'Parent/guardian contact not found' });
    await logClassroomAction(
      req,
      'DELETE_PARENT_GUARDIAN',
      `Deleted parent/guardian contact ${guardian.name} for ${access.student.name}`,
      access.student
    );
    res.json({ success: true });
  } catch (error) {
    handleFeatureError(res, error, 'Failed to delete parent/guardian contact.');
  }
});

// API endpoint to GET settings, creating the sponsor's defaults on first use.
app.get('/api/settings', verifyToken, async (req, res) => {
  try {
    const result = await settings.getOrCreate(req.user.uid);
    res.json(result);
  } catch (error) {
    console.error('Fetch settings error:', error);
    res.status(500).json({ error: 'Failed to fetch settings' });
  }
});

// API endpoint to UPDATE settings.
app.put('/api/settings', verifyToken, async (req, res) => {
  try {
    const { academicYear, schoolName, instructorName } = req.body;
    const result = await settings.upsert(req.user.uid, { academicYear, schoolName, instructorName });
    res.json({ success: true, data: result });
  } catch (error) {
    console.error('Update settings error:', error);
    res.status(500).json({ error: 'Failed to update settings' });
  }
});

// API endpoint to serve Firebase config to frontend.
app.get('/api/config/firebase', (req, res) => {
  res.json({
    apiKey: env.FIREBASE_API_KEY,
    authDomain: env.FIREBASE_AUTH_DOMAIN,
    projectId: env.FIREBASE_PROJECT_ID,
    storageBucket: env.FIREBASE_STORAGE_BUCKET,
    messagingSenderId: env.FIREBASE_MESSAGING_SENDER_ID,
    appId: env.FIREBASE_APP_ID
  });
});

// The Worker handles these routes first in Cloudflare. These proxies also make
// direct Express/local development work without duplicating R2 credentials in
// the browser or local process. The request body is forwarded before any
// multipart parser.
async function proxyFileRoute(req, res, pathname) {
  if (!env.D1_PROXY_URL) {
    return res.status(503).json({ error: 'File storage requires D1_PROXY_URL.' });
  }
  try {
    const headers = {};
    if (req.headers['content-type']) headers['content-type'] = req.headers['content-type'];
    if (req.headers.authorization) headers.authorization = req.headers.authorization;
    const init = { method: req.method, headers };
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      init.body = req;
      init.duplex = 'half';
    }
    const response = await fetch(`${env.D1_PROXY_URL.replace(/\/+$/, '')}${pathname}`, init);
    res.status(response.status);
    response.headers.forEach((value, key) => {
      if (!['content-encoding', 'transfer-encoding', 'connection'].includes(key)) {
        res.setHeader(key, value);
      }
    });
    if (req.method === 'HEAD') return res.end();
    const body = Buffer.from(await response.arrayBuffer());
    res.send(body);
  } catch (error) {
    console.error('File proxy error:', error);
    if (!res.headersSent) res.status(502).json({ error: 'File storage is unavailable.' });
  }
}

app.post('/api/upload', (req, res) => proxyFileRoute(req, res, '/api/upload'));
app.get('/api/files/:filename', (req, res) => proxyFileRoute(req, res, `/api/files/${encodeURIComponent(req.params.filename)}`));
app.head('/api/files/:filename', (req, res) => proxyFileRoute(req, res, `/api/files/${encodeURIComponent(req.params.filename)}`));

// --- Attendance and class announcements ---
app.get('/api/attendance', verifyToken, async (req, res) => {
  try {
    const superAdmin = isSuperAdmin(req.user);
    const query = { ...req.query };
    if (query.studentId) {
      const student = await getAccessibleStudent(req.user, String(query.studentId));
      if (!student) return res.status(404).json({ error: 'Student not found' });
    } else if (!superAdmin) {
      // Never honor a sponsor query supplied by an instructor.
      query.sponsorId = req.user.uid;
    }
    const records = await attendance.list(query);
    res.json({ attendance: records, summary: summarizeAttendance(records) });
  } catch (error) {
    handleFeatureError(res, error, 'Failed to fetch attendance.');
  }
});

app.put('/api/attendance/:studentId', verifyToken, async (req, res) => {
  try {
    const student = await getAccessibleStudent(req.user, req.params.studentId);
    if (!student) return res.status(404).json({ error: 'Student not found' });
    const previousRecord = typeof attendance.get === 'function'
      ? await attendance.get(student._id, req.body?.date)
      : null;
    const record = await attendance.upsert(student._id, req.body || {}, {
      markedBy: req.user.uid,
      markedByEmail: req.user.email || null
    });
    const attendanceChanged = !previousRecord || previousRecord.date !== record.date ||
      previousRecord.status !== record.status || previousRecord.note !== record.note;
    await logClassroomAction(
      req,
      'MARK_ATTENDANCE',
      `Marked ${student.name} attendance as ${record.status} for ${record.date}`,
      student
    );
    const notifications = attendanceChanged
      ? await notificationService.attendance(student, record)
      : { sent: 0, failed: 0, triggered: false };
    res.json({ success: true, data: record, notifications });
  } catch (error) {
    handleFeatureError(res, error, 'Failed to save attendance.');
  }
});

app.get('/api/announcements', verifyToken, async (req, res) => {
  try {
    const query = { ...req.query };
    if (!isSuperAdmin(req.user)) query.sponsorId = req.user.uid;
    const records = await announcements.list(query);
    res.json({ announcements: records });
  } catch (error) {
    handleFeatureError(res, error, 'Failed to fetch announcements.');
  }
});

app.post('/api/announcements', verifyToken, async (req, res) => {
  try {
    const body = req.body || {};
    const superAdmin = isSuperAdmin(req.user);
    const sponsorId = body.sponsorId || req.user.uid;
    if (!superAdmin && sponsorId !== req.user.uid) {
      return res.status(403).json({ error: 'Instructors can only post announcements for their own students.' });
    }
    if (superAdmin && !body.sponsorId) {
      return res.status(400).json({ error: 'Select an instructor for this announcement.' });
    }
    if (superAdmin) {
      try {
        await auth.getUser(sponsorId);
      } catch (error) {
        return res.status(400).json({ error: 'The selected instructor does not exist.' });
      }
    }
    const record = await announcements.create({ ...body, sponsorId }, {
      createdBy: req.user.uid,
      createdByEmail: req.user.email || null
    });
    await logClassroomAction(
      req,
      'CREATE_ANNOUNCEMENT',
      `Created announcement "${record.title}" for sponsor ${record.sponsorId}`
    );
    const notifications = await notificationService.announcement(record, 'published');
    res.status(201).json({ success: true, data: record, notifications });
  } catch (error) {
    handleFeatureError(res, error, 'Failed to create announcement.');
  }
});

app.put('/api/announcements/:id', verifyToken, async (req, res) => {
  try {
    const body = req.body || {};
    const superAdmin = isSuperAdmin(req.user);
    const existing = await announcements.get(req.params.id);
    if (!existing) return res.status(404).json({ error: 'Announcement not found' });
    if (!superAdmin && existing.sponsorId !== req.user.uid) {
      return res.status(404).json({ error: 'Announcement not found' });
    }
    if (body.sponsorId !== undefined && body.sponsorId !== existing.sponsorId) {
      return res.status(403).json({ error: 'Announcement ownership cannot be changed here.' });
    }
    const record = await announcements.update(req.params.id, body, {
      sponsorId: superAdmin ? null : req.user.uid
    });
    if (!record) return res.status(404).json({ error: 'Announcement not found' });
    await logClassroomAction(req, 'UPDATE_ANNOUNCEMENT', `Updated announcement "${record.title}"`);
    const announcementChanged = existing.className !== record.className ||
      existing.title !== record.title || existing.body !== record.body;
    const notifications = announcementChanged
      ? await notificationService.announcement(record, 'updated')
      : { sent: 0, failed: 0, triggered: false };
    res.json({ success: true, data: record, notifications });
  } catch (error) {
    handleFeatureError(res, error, 'Failed to update announcement.');
  }
});

app.delete('/api/announcements/:id', verifyToken, async (req, res) => {
  try {
    const superAdmin = isSuperAdmin(req.user);
    const existing = await announcements.get(req.params.id);
    if (!existing) return res.status(404).json({ error: 'Announcement not found' });
    if (!superAdmin && existing.sponsorId !== req.user.uid) {
      return res.status(404).json({ error: 'Announcement not found' });
    }
    const record = await announcements.remove(req.params.id, {
      sponsorId: superAdmin ? null : req.user.uid
    });
    if (!record) return res.status(404).json({ error: 'Announcement not found' });
    await logClassroomAction(req, 'DELETE_ANNOUNCEMENT', `Deleted announcement "${record.title}"`);
    res.json({ success: true });
  } catch (error) {
    handleFeatureError(res, error, 'Failed to delete announcement.');
  }
});

// --- Super Admin / Logging Endpoints ---
app.get('/api/auth/is-superadmin', verifyToken, (req, res) => {
  res.json({ isSuperAdmin: isSuperAdmin(req.user) });
});

app.post('/api/activity', verifyToken, async (req, res) => {
  try {
    const { action, details, instructorName } = req.body;
    if (action === 'LOGIN') {
      await settings.upsert(req.user.uid, {
        instructorEmail: req.user.email,
        instructorName: instructorName || req.user.name || 'Unknown'
      });
    }

    await logs.create({
      instructorId: req.user.uid,
      instructorEmail: req.user.email || 'Unknown',
      instructorName: instructorName || req.user.name || 'Unknown',
      userType: 'INSTRUCTOR',
      action,
      details: details || ''
    });
    res.json({ success: true });
  } catch (error) {
    console.error('Logging error:', error);
    res.status(500).json({ error: 'Failed to log activity' });
  }
});

// Endpoint to record STUDENT activities (Public/No Token required).
app.post('/api/student/activity', async (req, res) => {
  try {
    const { studentId, studentName, action, details } = req.body;
    await logs.create({
      studentId,
      studentName,
      userType: 'STUDENT',
      action: action || 'STUDENT_LOGIN',
      details: details || ''
    });
    res.json({ success: true });
  } catch (error) {
    console.error('Student logging error:', error);
    res.status(500).json({ error: 'Failed to log student activity' });
  }
});

// Endpoint to fetch ALL students (For Super Admin).
app.get('/api/admin/students', verifyToken, async (req, res) => {
  try {
    if (!isSuperAdmin(req.user)) {
      return res.status(403).json({ error: 'Access Denied: You are not a Super Admin.' });
    }
    const result = await students.listAll();
    res.json(result);
  } catch (error) {
    console.error('Fetch all students error:', error);
    res.status(500).json({ error: 'Failed to fetch students' });
  }
});

// Endpoint to fetch logs (For Super Admin).
app.get('/api/logs', verifyToken, async (req, res) => {
  try {
    if (!isSuperAdmin(req.user)) {
      return res.status(403).json({ error: 'Access Denied: You are not a Super Admin.' });
    }
    const { startDate, endDate, search, actionType, userType } = req.query;
    const limit = (startDate || endDate || search || actionType || userType) ? 1000 : 200;
    const result = await logs.list({ startDate, endDate, search, actionType, userType, limit });
    res.json(result);
  } catch (error) {
    console.error('Fetch logs error:', error);
    res.status(500).json({ error: 'Failed to fetch logs' });
  }
});

// Endpoint to delete old logs (For Super Admin).
app.delete('/api/logs', verifyToken, async (req, res) => {
  try {
    if (!isSuperAdmin(req.user)) {
      return res.status(403).json({ error: 'Access Denied: You are not a Super Admin.' });
    }
    const { olderThan } = req.query;
    if (!olderThan) return res.status(400).json({ error: 'Missing olderThan date parameter' });
    const dateThreshold = new Date(olderThan);
    if (Number.isNaN(dateThreshold.getTime())) {
      return res.status(400).json({ error: 'Invalid date format' });
    }

    const deletedCount = await logs.deleteOlderThan(dateThreshold);
    await logs.create({
      instructorId: req.user.uid,
      instructorEmail: req.user.email || 'Unknown',
      instructorName: req.user.name || 'Unknown',
      action: 'CLEANUP_LOGS',
      details: `Deleted ${deletedCount} logs older than ${olderThan}`
    });
    res.json({ success: true, deletedCount });
  } catch (error) {
    console.error('Delete logs error:', error);
    res.status(500).json({ error: 'Failed to delete logs' });
  }
});

// Endpoint to create an instructor account (For Super Admin).
app.post('/api/instructors', verifyToken, async (req, res) => {
  if (!isSuperAdmin(req.user)) {
    return res.status(403).json({ error: 'Access Denied: You are not a Super Admin.' });
  }

  const { email, password, name, schoolName, academicYear } = req.body;
  const normalizedEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
    return res.status(400).json({ error: 'A valid instructor email is required.' });
  }
  if (typeof password !== 'string' || password.length < 6) {
    return res.status(400).json({ error: 'Password must be at least 6 characters.' });
  }
  if (typeof name !== 'string' || !name.trim()) {
    return res.status(400).json({ error: 'Instructor name is required.' });
  }

  try {
    const user = await auth.createUser({
      email: normalizedEmail,
      password,
      displayName: name.trim(),
      emailVerified: false
    });
    const settingsInput = {
      instructorName: name.trim(),
      instructorEmail: user.email || normalizedEmail
    };
    if (typeof schoolName === 'string') settingsInput.schoolName = schoolName.trim();
    if (typeof academicYear === 'string') settingsInput.academicYear = academicYear.trim();
    await settings.upsert(user.uid, settingsInput);

    let verificationLink = null;
    try {
      verificationLink = await auth.generateEmailVerificationLink(user.email || normalizedEmail);
    } catch (error) {
      console.error('Generate instructor verification link error:', error);
    }

    await logs.create({
      instructorId: req.user.uid,
      instructorEmail: req.user.email || 'Unknown',
      instructorName: req.user.name || 'Super Admin',
      action: 'CREATE_INSTRUCTOR',
      details: `Created instructor: ${user.email || normalizedEmail} (UID: ${user.uid})`
    });

    res.status(201).json({
      success: true,
      user: { uid: user.uid, email: user.email || normalizedEmail },
      verificationLink
    });
  } catch (error) {
    console.error('Create instructor error:', error);
    if (error.code === 'auth/email-already-exists' || error.code === 'auth/email-already-in-use') {
      return res.status(409).json({ error: 'An instructor with this email already exists.' });
    }
    res.status(500).json({ error: 'Failed to create instructor: ' + error.message });
  }
});

// Endpoint to get unique instructors and last login (For Super Admin).
app.get('/api/instructors', verifyToken, async (req, res) => {
  try {
    if (!isSuperAdmin(req.user)) {
      return res.status(403).json({ error: 'Access Denied' });
    }

    const allSettings = await settings.listAll();
    const lastLogins = await logs.lastLogins();
    const loginMap = {};
    lastLogins.forEach(entry => { loginMap[entry.instructorId] = entry.lastLogin; });

    const enrichedInstructors = await Promise.all(allSettings.map(async setting => {
      try {
        const userRecord = await auth.getUser(setting.sponsorId);
        return {
          instructorId: setting.sponsorId,
          email: setting.instructorEmail || 'Unknown',
          name: setting.instructorName || 'N/A',
          schoolName: setting.schoolName,
          lastLogin: loginMap[setting.sponsorId] || null,
          disabled: userRecord.disabled
        };
      } catch (e) {
        return {
          instructorId: setting.sponsorId,
          email: setting.instructorEmail || 'Unknown',
          name: setting.instructorName || 'N/A',
          schoolName: setting.schoolName,
          lastLogin: loginMap[setting.sponsorId] || null,
          disabled: null
        };
      }
    }));

    enrichedInstructors.sort((a, b) => {
      const aTime = a.lastLogin ? new Date(a.lastLogin).getTime() : 0;
      const bTime = b.lastLogin ? new Date(b.lastLogin).getTime() : 0;
      return bTime - aTime;
    });
    res.json(enrichedInstructors);
  } catch (error) {
    console.error('Fetch instructors error:', error);
    res.status(500).json({ error: 'Failed to fetch instructors' });
  }
});

// Endpoint to toggle instructor ban status (For Super Admin).
app.post('/api/instructors/:uid/status', verifyToken, async (req, res) => {
  try {
    if (!isSuperAdmin(req.user)) {
      return res.status(403).json({ error: 'Access Denied' });
    }
    const { uid } = req.params;
    const { disabled } = req.body;
    await auth.updateUser(uid, { disabled });
    if (disabled) await auth.revokeRefreshTokens(uid);

    await logs.create({
      instructorId: req.user.uid,
      instructorEmail: req.user.email || 'Unknown',
      instructorName: req.user.name || 'Unknown',
      action: disabled ? 'BAN_INSTRUCTOR' : 'UNBAN_INSTRUCTOR',
      details: `Target UID: ${uid}`
    });
    res.json({ success: true });
  } catch (error) {
    console.error('Update instructor status error:', error);
    res.status(500).json({ error: 'Failed to update instructor status' });
  }
});

// Endpoint to permanently DELETE an instructor (For Super Admin).
app.delete('/api/instructors/:uid', verifyToken, async (req, res) => {
  try {
    if (!isSuperAdmin(req.user)) {
      return res.status(403).json({ error: 'Access Denied' });
    }
    const { uid } = req.params;
    await auth.deleteUser(uid);
    await settings.remove(uid);
    await logs.create({
      instructorId: req.user.uid,
      instructorEmail: req.user.email || 'Unknown',
      instructorName: req.user.name || 'Unknown',
      action: 'DELETE_INSTRUCTOR',
      details: `Permanently deleted instructor account and settings (Target UID: ${uid})`
    });
    res.json({ success: true, message: 'Instructor and associated settings deleted successfully.' });
  } catch (error) {
    console.error('Delete instructor error:', error);
    res.status(500).json({ error: 'Failed to delete instructor: ' + error.message });
  }
});

// Endpoint to generate password reset link (For Super Admin).
app.post('/api/instructors/:uid/reset-password', verifyToken, async (req, res) => {
  try {
    if (!isSuperAdmin(req.user)) {
      return res.status(403).json({ error: 'Access Denied' });
    }
    const { uid } = req.params;
    const userRecord = await auth.getUser(uid);
    const email = userRecord.email;
    const link = await auth.generatePasswordResetLink(email);

    const appName = 'Emmanuel Suah Academy';
    const htmlTemplate = `
      <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px; border: 1px solid #e0e0e0; border-radius: 8px; background-color: #ffffff;">
        <div style="text-align: center; margin-bottom: 20px;"><h2 style="color: #4f46e5; margin: 0;">${appName}</h2></div>
        <div style="color: #333333; font-size: 16px; line-height: 1.5;">
          <p>Hello,</p>
          <p>We received a request to reset the password for your <strong>${email}</strong> account.</p>
          <div style="text-align: center; margin: 30px 0;">
            <a href="${link}" style="background-color: #4f46e5; color: #ffffff; padding: 12px 24px; text-decoration: none; border-radius: 5px; font-weight: bold; display: inline-block;">Reset Password</a>
          </div>
          <p>If you didn’t ask to reset your password, you can safely ignore this email.</p>
          <p>Thanks,<br>The ${appName} Team</p>
        </div>
        <div style="margin-top: 30px; padding-top: 20px; border-top: 1px solid #e0e0e0; text-align: center; color: #888; font-size: 12px;">
          <p>&copy; ${new Date().getFullYear()} ${appName}. All rights reserved.</p>
        </div>
      </div>`;
    await mailer.sendMail({ from: env.EMAIL_FROM || env.EMAIL_USER, to: email, subject: `Reset your password for ${appName}`, html: htmlTemplate });

    await logs.create({
      instructorId: req.user.uid,
      instructorEmail: req.user.email || 'Unknown',
      instructorName: req.user.name || 'Unknown',
      action: 'GENERATE_RESET_LINK',
      details: `Generated password reset link for ${email} (UID: ${uid})`
    });
    res.json({ success: true, message: 'Reset email sent successfully.', link });
  } catch (error) {
    console.error('Generate reset link error:', error);
    res.status(500).json({ error: 'Failed to generate reset link' });
  }
});

// Endpoint to BACKUP database (For Super Admin).
app.get('/api/backup', verifyToken, async (req, res) => {
  try {
    if (!isSuperAdmin(req.user)) {
      return res.status(403).json({ error: 'Access Denied' });
    }
    const backupData = await createBackup();
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Content-Disposition', `attachment; filename=backup-${new Date().toISOString().slice(0, 10)}.json`);
    res.json(backupData);
  } catch (error) {
    console.error('Backup error:', error);
    res.status(500).json({ error: 'Backup failed' });
  }
});

// Endpoint to RESTORE database (For Super Admin).
app.post('/api/restore', verifyToken, async (req, res) => {
  try {
    if (!isSuperAdmin(req.user)) {
      return res.status(403).json({ error: 'Access Denied' });
    }
    const { data } = req.body;
    if (!data || !Array.isArray(data.students)) {
      return res.status(400).json({ error: 'Invalid backup file format' });
    }
    const result = await restoreBackup(data);
    res.json({ success: true, message: `Restored ${result.students} student records.` });
  } catch (error) {
    console.error('Restore error:', error);
    res.status(500).json({ error: 'Restore failed: ' + error.message });
  }
});

// --- 404 Handler for API Routes ---
app.use('/api', (req, res) => {
  res.status(404).json({ error: 'API endpoint not found' });
});

if (publicDirectory) {
  app.get('*', (req, res) => {
    res.sendFile(path.join(publicDirectory, 'index.html'));
  });
}

  return app;
}

module.exports = { createApp };
