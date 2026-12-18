const express = require('express');
const cors = require('cors');
require('dotenv').config();
const path = require('path');
const admin = require('firebase-admin');
const nodemailer = require('nodemailer');
const cron = require('node-cron');
const { students, settings, logs, createBackup, restoreBackup } = require('./database');

// Define allowed super admin emails (Moved to top to prevent ReferenceErrors in routes)
const SUPER_ADMINS = process.env.SUPER_ADMIN_EMAILS
  ? process.env.SUPER_ADMIN_EMAILS.split(',').map(email => email.trim())
  : [];

// --- Firebase Admin Setup ---
try {
  let serviceAccount;
  if (process.env.FIREBASE_SERVICE_ACCOUNT) {
    const rawConfig = process.env.FIREBASE_SERVICE_ACCOUNT.trim();
    if (!rawConfig.startsWith('{')) {
      throw new Error('FIREBASE_SERVICE_ACCOUNT must be a JSON object containing the service-account credentials.');
    }
    serviceAccount = JSON.parse(rawConfig);
  } else {
    // Fallback for local development only. The file is gitignored.
    serviceAccount = require('./serviceAccountKey.json');
  }

  admin.initializeApp({
    credential: admin.credential.cert(serviceAccount)
  });
  console.log('Firebase Admin initialized successfully.');
} catch (error) {
  console.warn('Warning: Firebase Admin not initialized. API protection will fail.');
  console.error('Error details:', error.message);
}

if (!process.env.D1_PROXY_URL || !process.env.D1_PROXY_SECRET) {
  console.warn('Warning: D1_PROXY_URL and D1_PROXY_SECRET are required for database requests.');
}

// --- Express application ---
const app = express();
const PORT = process.env.PORT || 3000;
const HOST = process.env.HOST || '0.0.0.0';
app.use(cors());

if (!process.env.EMAIL_USER || !process.env.EMAIL_PASS) {
  console.warn('WARNING: EMAIL_USER or EMAIL_PASS is missing in environment variables. Email features will fail.');
}

const transporter = nodemailer.createTransport({
  service: 'gmail',
  auth: {
    user: process.env.EMAIL_USER,
    pass: process.env.EMAIL_PASS
  }
});

// Serve only known public assets: never expose environment files or server source.
const publicFiles = new Set(['index.html', 'admin.html', 'student.html', 'student-list.html',
  'superadmin.html', 'script.js', 'admin.js', 'style.css', 'logo.png',
  'apple-touch-icon.png', 'favicon-96x96.png', 'favicon.ico', 'favicon.svg',
  'site.webmanifest', 'web-app-manifest-192x192.png', 'web-app-manifest-512x512.png']);
app.get('/:file', (req, res, next) => {
  if (!publicFiles.has(req.params.file)) return next();
  res.sendFile(path.join(__dirname, req.params.file));
});

app.get('/admin', (req, res) => {
  res.sendFile(path.join(__dirname, 'admin.html'));
});
app.get('/student.html', (req, res) => {
  res.sendFile(path.join(__dirname, 'student.html'));
});
app.get('/superadmin', (req, res) => {
  res.sendFile(path.join(__dirname, 'superadmin.html'));
});

app.use(express.json({ limit: '16mb' }));

// --- Authentication Middleware ---
const verifyToken = async (req, res, next) => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Unauthorized: No token provided' });
  }

  const idToken = authHeader.split('Bearer ')[1];
  try {
    const decodedToken = await admin.auth().verifyIdToken(idToken);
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
    const result = await students.listBySponsor(req.user.uid);
    res.json(result);
  } catch (error) {
    console.error('Fetch students error:', error);
    res.status(500).json({ error: 'Server error while fetching students' });
  }
});

// API endpoint to GET a single student's data.
app.get('/api/students/:id', async (req, res) => {
  try {
    let isAdmin = false;
    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith('Bearer ')) {
      try {
        const idToken = authHeader.split('Bearer ')[1];
        await admin.auth().verifyIdToken(idToken);
        isAdmin = true;
      } catch (e) {
        // An invalid token is treated as a student request, as before.
      }
    }

    let student = await students.get(req.params.id);
    if (!student) return res.status(404).json({ error: 'Student not found' });

    if (!isAdmin) {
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

// API endpoint to CREATE a new student.
app.post('/api/students', verifyToken, async (req, res) => {
  try {
    const { id, name, className, rollNumber, schoolName, academicYear, principalComment, isArchived, grades } = req.body;
    const sponsorId = req.user.uid;

    const existingStudent = await students.get(id);
    if (existingStudent) {
      return res.status(409).json({ success: false, message: 'A student with this ID already exists.' });
    }
    const newStudent = await students.create({
      id, name, className, rollNumber, schoolName, academicYear,
      principalComment, isArchived, grades, sponsorId
    });

    await logs.create({
      instructorId: sponsorId,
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
    const { name, className, rollNumber, schoolName, academicYear, principalComment, isArchived, grades } = req.body;
    const isSuperAdmin = req.user.email && SUPER_ADMINS.includes(req.user.email);
    const updateData = { name, className, rollNumber, schoolName, academicYear, principalComment, isArchived, grades };
    Object.keys(updateData).forEach(key => updateData[key] === undefined && delete updateData[key]);

    const updatedStudent = await students.update(req.params.id, updateData, {
      sponsorId: isSuperAdmin ? null : req.user.uid,
      resetLoginCount: true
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

    res.json({ success: true, message: 'Student data updated successfully', data: updatedStudent });
  } catch (error) {
    console.error('Update student error:', error);
    res.status(500).json({ success: false, message: 'Failed to update student.', error: error.message });
  }
});

// API endpoint to DELETE a student.
app.delete('/api/students/:id', verifyToken, async (req, res) => {
  try {
    const isSuperAdmin = req.user.email && SUPER_ADMINS.includes(req.user.email);
    const deletedStudent = await students.remove(req.params.id, isSuperAdmin ? null : req.user.uid);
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
    apiKey: process.env.FIREBASE_API_KEY,
    authDomain: process.env.FIREBASE_AUTH_DOMAIN,
    projectId: process.env.FIREBASE_PROJECT_ID,
    storageBucket: process.env.FIREBASE_STORAGE_BUCKET,
    messagingSenderId: process.env.FIREBASE_MESSAGING_SENDER_ID,
    appId: process.env.FIREBASE_APP_ID
  });
});

// The Worker handles these routes first in Cloudflare. These proxies also make
// direct Express/local development work without duplicating R2 credentials in
// the container. The request body is forwarded before any multipart parser.
async function proxyFileRoute(req, res, pathname) {
  if (!process.env.D1_PROXY_URL) {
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
    const response = await fetch(`${process.env.D1_PROXY_URL.replace(/\/+$/, '')}${pathname}`, init);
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

// --- Super Admin / Logging Endpoints ---
app.get('/api/auth/is-superadmin', verifyToken, (req, res) => {
  const isSuperAdmin = req.user.email && SUPER_ADMINS.includes(req.user.email);
  res.json({ isSuperAdmin });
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
    if (!req.user.email || !SUPER_ADMINS.includes(req.user.email)) {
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
    if (!req.user.email || !SUPER_ADMINS.includes(req.user.email)) {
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
    if (!req.user.email || !SUPER_ADMINS.includes(req.user.email)) {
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

// Endpoint to get unique instructors and last login (For Super Admin).
app.get('/api/instructors', verifyToken, async (req, res) => {
  try {
    if (!req.user.email || !SUPER_ADMINS.includes(req.user.email)) {
      return res.status(403).json({ error: 'Access Denied' });
    }

    const allSettings = await settings.listAll();
    const lastLogins = await logs.lastLogins();
    const loginMap = {};
    lastLogins.forEach(entry => { loginMap[entry.instructorId] = entry.lastLogin; });

    const enrichedInstructors = await Promise.all(allSettings.map(async setting => {
      try {
        const userRecord = await admin.auth().getUser(setting.sponsorId);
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
    if (!req.user.email || !SUPER_ADMINS.includes(req.user.email)) {
      return res.status(403).json({ error: 'Access Denied' });
    }
    const { uid } = req.params;
    const { disabled } = req.body;
    await admin.auth().updateUser(uid, { disabled });
    if (disabled) await admin.auth().revokeRefreshTokens(uid);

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
    if (!req.user.email || !SUPER_ADMINS.includes(req.user.email)) {
      return res.status(403).json({ error: 'Access Denied' });
    }
    const { uid } = req.params;
    await admin.auth().deleteUser(uid);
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
    if (!req.user.email || !SUPER_ADMINS.includes(req.user.email)) {
      return res.status(403).json({ error: 'Access Denied' });
    }
    const { uid } = req.params;
    const userRecord = await admin.auth().getUser(uid);
    const email = userRecord.email;
    const link = await admin.auth().generatePasswordResetLink(email);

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
    await transporter.sendMail({ from: process.env.EMAIL_USER, to: email, subject: `Reset your password for ${appName}`, html: htmlTemplate });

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
    if (!req.user.email || !SUPER_ADMINS.includes(req.user.email)) {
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
    if (!req.user.email || !SUPER_ADMINS.includes(req.user.email)) {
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

// --- Scheduled Tasks ---
// A sleeping container cannot be relied on for this job. Use an independent
// backup schedule as well; this preserves the existing best-effort behavior.
cron.schedule('0 0 * * 0', async () => {
  console.log('Starting scheduled weekly backup...');
  try {
    const backupData = await createBackup();
    const mailOptions = {
      from: process.env.EMAIL_USER,
      to: SUPER_ADMINS.join(','),
      subject: `Weekly Backup - ${new Date().toDateString()}`,
      text: 'Attached is the automated weekly backup of your database.',
      attachments: [{
        filename: `backup-${new Date().toISOString().split('T')[0]}.json`,
        content: JSON.stringify(backupData, null, 2)
      }]
    };
    await transporter.sendMail(mailOptions);
    await logs.create({
      action: 'SYSTEM_BACKUP',
      details: 'Weekly automated backup sent via email',
      userType: 'SYSTEM',
      instructorEmail: 'system@scheduler',
      instructorName: 'System'
    });
    console.log('Weekly backup email sent.');
  } catch (error) {
    console.error('Scheduled backup failed:', error);
  }
});

// --- 404 Handler for API Routes ---
app.use('/api/*', (req, res) => {
  res.status(404).json({ error: 'API endpoint not found' });
});

app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

if (process.env.NODE_ENV !== 'production' || !process.env.VERCEL) {
  app.listen(PORT, HOST, () => {
    console.log(`Server is running on http://${HOST}:${PORT}`);
  });
}

module.exports = app;
