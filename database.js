'use strict';

/**
 * D1Client uses a direct D1 binding when one is supplied (Cloudflare Workers),
 * or the authenticated HTTP proxy used by the local Express server. SQL values
 * are always normalized and bound as parameters.
 */
class D1Client {
  constructor(env = process.env, fetchImpl, binding = env.DB || null) {
    this.binding = binding && typeof binding.prepare === 'function' ? binding : null;
    this.baseUrl = (env.D1_PROXY_URL || '').replace(/\/+$/, '');
    this.secret = env.D1_PROXY_SECRET || '';
    this.fetchImpl = fetchImpl || ((...args) => globalThis.fetch(...args));
  }

  async request(path, body) {
    if (!this.baseUrl || !this.secret) {
      throw new Error('D1 proxy is not configured. Set D1_PROXY_URL and D1_PROXY_SECRET.');
    }

    let response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${this.secret}`,
          'content-type': 'application/json'
        },
        body: JSON.stringify(body)
      });
    } catch (error) {
      throw new Error(`Unable to reach the D1 proxy: ${error.message}`);
    }

    let payload;
    try {
      payload = await response.json();
    } catch (error) {
      throw new Error(`D1 proxy returned an invalid response (${response.status}).`);
    }

    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      throw new Error('D1 proxy returned an unexpected response.');
    }

    if (!response.ok || payload.error) {
      const error = new Error(payload.error || `D1 request failed (${response.status}).`);
      error.status = response.status;
      throw error;
    }
    return payload;
  }

  async all(sql, params = []) {
    if (this.binding) {
      const result = await this.binding.prepare(sql).bind(...normalizeParams(params)).all();
      return Array.isArray(result.results) ? result.results : [];
    }
    const payload = await this.request('/__internal/d1/query', {
      sql,
      params: normalizeParams(params),
      mode: 'all'
    });
    return Array.isArray(payload.results) ? payload.results : [];
  }

  async first(sql, params = []) {
    const rows = await this.all(sql, params);
    return rows.length > 0 ? rows[0] : null;
  }

  async run(sql, params = []) {
    if (this.binding) {
      const result = await this.binding.prepare(sql).bind(...normalizeParams(params)).run();
      return {
        results: Array.isArray(result.results) ? result.results : [],
        meta: result.meta || {}
      };
    }
    return this.request('/__internal/d1/query', {
      sql,
      params: normalizeParams(params),
      mode: 'run'
    });
  }

  async batch(statements) {
    if (!Array.isArray(statements) || statements.length === 0) return [];
    if (this.binding) {
      const prepared = statements.map(statement =>
        this.binding.prepare(statement.sql).bind(...normalizeParams(statement.params || []))
      );
      const results = await this.binding.batch(prepared);
      return results.map(result => ({
        results: Array.isArray(result.results) ? result.results : [],
        meta: result.meta || {}
      }));
    }
    const payload = await this.request('/__internal/d1/batch', {
      statements: statements.map(statement => ({
        sql: statement.sql,
        params: normalizeParams(statement.params || [])
      }))
    });
    return Array.isArray(payload.responses) ? payload.responses : [];
  }
}

function normalizeParams(params) {
  if (!Array.isArray(params)) throw new TypeError('D1 parameters must be an array.');
  return params.map(value => {
    if (value === undefined) return null;
    if (value === null) return null;
    if (typeof value === 'boolean') return value ? 1 : 0;
    if (value instanceof Date) {
      if (Number.isNaN(value.getTime())) throw new TypeError('Invalid Date parameter.');
      return value.toISOString();
    }
    if (typeof value === 'bigint') return value.toString();
    if (typeof value === 'number' && !Number.isFinite(value)) return null;
    if (typeof value === 'object') {
      throw new TypeError('D1 parameters must be scalar values.');
    }
    return value;
  });
}

function now() {
  return new Date().toISOString();
}

function asDate(value, fallback) {
  if (!value) return fallback;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? fallback : date.toISOString();
}

function parseGrades(value) {
  if (Array.isArray(value)) return value;
  if (!value) return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch (error) {
    return [];
  }
}

function studentFromRow(row) {
  if (!row) return null;
  return {
    _id: row.id,
    name: row.name,
    className: row.class_name ?? null,
    rollNumber: row.roll_number ?? null,
    schoolName: row.school_name ?? null,
    academicYear: row.academic_year ?? null,
    principalComment: row.principal_comment ?? null,
    isArchived: Boolean(row.is_archived),
    sponsorId: row.sponsor_id ?? null,
    grades: parseGrades(row.grades_json),
    loginCount: Number(row.login_count || 0),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function settingsFromRow(row) {
  if (!row) return null;
  return {
    // sponsor_id is the primary key, so it also provides a stable backup _id.
    _id: row.sponsor_id,
    sponsorId: row.sponsor_id,
    instructorName: row.instructor_name ?? null,
    instructorEmail: row.instructor_email ?? null,
    academicYear: row.academic_year || '2023-2024',
    schoolName: row.school_name || 'Emmanuel Suah Academy',
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function logFromRow(row) {
  if (!row) return null;
  return {
    _id: row.id,
    instructorId: row.instructor_id ?? null,
    instructorEmail: row.instructor_email ?? null,
    instructorName: row.instructor_name ?? null,
    studentId: row.student_id ?? null,
    studentName: row.student_name ?? null,
    userType: row.user_type || 'INSTRUCTOR',
    action: row.action,
    details: row.details ?? null,
    timestamp: row.timestamp
  };
}

const STUDENT_LIMITS = {
  name: 60,
  className: 20,
  rollNumber: 15,
  schoolName: 100,
  academicYear: 15,
  principalComment: 250
};

function validateOptionalString(value, field, maxLength) {
  if (value === undefined || value === null) return;
  if (typeof value !== 'string') throw new Error(`${field} must be a string.`);
  if (value.length > maxLength) throw new Error(`${field} exceeds the ${maxLength} character limit.`);
}

function cleanStudent(input = {}, existing = null) {
  const value = (key, fallback = null) => {
    if (input[key] !== undefined) return input[key];
    return existing ? existing[key] : fallback;
  };
  const rawId = input.id ?? input._id ?? (existing && existing._id);
  const student = {
    _id: typeof rawId === 'number' ? String(rawId) : rawId,
    name: value('name'),
    className: value('className'),
    rollNumber: value('rollNumber'),
    schoolName: value('schoolName'),
    academicYear: value('academicYear'),
    principalComment: value('principalComment'),
    isArchived: Boolean(value('isArchived', false)),
    sponsorId: value('sponsorId'),
    grades: value('grades', []),
    loginCount: Number(value('loginCount', 0) || 0)
  };

  if (typeof student._id !== 'string' || student._id.trim() === '') {
    throw new Error('A student ID is required.');
  }
  if (typeof student.name !== 'string' || student.name.trim() === '') {
    throw new Error('Student name is required.');
  }
  for (const [field, limit] of Object.entries(STUDENT_LIMITS)) {
    validateOptionalString(student[field], field, limit);
  }
  if (student.name.length > STUDENT_LIMITS.name) {
    throw new Error(`name exceeds the ${STUDENT_LIMITS.name} character limit.`);
  }
  if (!Array.isArray(student.grades) || student.grades.length > 15) {
    throw new Error('grades must be an array containing at most 15 subjects.');
  }
  for (const grade of student.grades) {
    if (!grade || typeof grade !== 'object' || Array.isArray(grade)) {
      throw new Error('Each grade must be an object.');
    }
    validateOptionalString(grade.subject, 'grade.subject', 40);
    validateOptionalString(grade.comment, 'grade.comment', 100);
    validateOptionalString(grade.attachment, 'grade.attachment', 500);
  }
  if (!Number.isInteger(student.loginCount) || student.loginCount < 0) {
    throw new Error('loginCount must be a non-negative integer.');
  }

  // Retain the old application's approximate 1 KB document limit. D1 stores
  // the grades as JSON, so check the complete API representation as well.
  const size = new TextEncoder().encode(JSON.stringify(student)).length;
  if (size > 1024) {
    throw new Error(`Student document size (${size} bytes) exceeds the 1KB limit.`);
  }
  return student;
}

function studentParams(student, createdAt, updatedAt) {
  return [
    student._id,
    student.name,
    student.className ?? null,
    student.rollNumber ?? null,
    student.schoolName ?? null,
    student.academicYear ?? null,
    student.principalComment ?? null,
    student.isArchived ? 1 : 0,
    student.sponsorId ?? null,
    JSON.stringify(student.grades || []),
    student.loginCount || 0,
    createdAt,
    updatedAt
  ];
}

const STUDENT_COLUMNS = `id, name, class_name, roll_number, school_name, academic_year,
  principal_comment, is_archived, sponsor_id, grades_json, login_count, created_at, updated_at`;

class StudentRepository {
  constructor(client) {
    this.client = client;
  }

  async get(id) {
    return studentFromRow(await this.client.first('SELECT * FROM students WHERE id = ?', [id]));
  }

  async getForOwner(id, sponsorId = null) {
    const row = sponsorId
      ? await this.client.first('SELECT * FROM students WHERE id = ? AND sponsor_id = ?', [id, sponsorId])
      : await this.client.first('SELECT * FROM students WHERE id = ?', [id]);
    return studentFromRow(row);
  }

  async listBySponsor(sponsorId) {
    const rows = await this.client.all(
      'SELECT * FROM students WHERE sponsor_id = ? ORDER BY name COLLATE NOCASE ASC',
      [sponsorId]
    );
    return rows.map(studentFromRow);
  }

  async listAll() {
    const rows = await this.client.all('SELECT * FROM students ORDER BY name COLLATE NOCASE ASC');
    return rows.map(studentFromRow);
  }

  async create(input) {
    const student = cleanStudent(input);
    const timestamp = now();
    await this.client.run(
      `INSERT INTO students (${STUDENT_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      studentParams(student, timestamp, timestamp)
    );
    return this.get(student._id);
  }

  async update(id, input, { sponsorId = null, resetLoginCount = true, allowTransfer = false } = {}) {
    const existing = await this.getForOwner(id, sponsorId);
    if (!existing) return null;
    const nextSponsorId = allowTransfer && input.sponsorId !== undefined
      ? input.sponsorId
      : existing.sponsorId;
    const student = cleanStudent({
      ...input,
      _id: id,
      sponsorId: nextSponsorId,
      loginCount: resetLoginCount ? 0 : existing.loginCount
    }, existing);
    const timestamp = now();
    const ownershipClause = sponsorId ? ' AND sponsor_id = ?' : '';
    const params = [
      student.name,
      student.className ?? null,
      student.rollNumber ?? null,
      student.schoolName ?? null,
      student.academicYear ?? null,
      student.principalComment ?? null,
      student.isArchived ? 1 : 0,
      student.sponsorId ?? null,
      JSON.stringify(student.grades || []),
      student.loginCount,
      timestamp,
      id
    ];
    if (sponsorId) params.push(sponsorId);
    const result = await this.client.run(
      `UPDATE students SET name = ?, class_name = ?, roll_number = ?, school_name = ?,
        academic_year = ?, principal_comment = ?, is_archived = ?, sponsor_id = ?,
        grades_json = ?, login_count = ?, updated_at = ? WHERE id = ?${ownershipClause}`,
      params
    );
    if (result.meta && Number(result.meta.changes || 0) === 0) return null;
    return this.get(id);
  }

  async incrementLoginCount(id) {
    const timestamp = now();
    await this.client.run(
      'UPDATE students SET login_count = login_count + 1, updated_at = ? WHERE id = ?',
      [timestamp, id]
    );
    return this.get(id);
  }

  async remove(id, sponsorId = null) {
    const existing = await this.getForOwner(id, sponsorId);
    if (!existing) return null;
    const params = sponsorId ? [id, sponsorId] : [id];
    const ownershipClause = sponsorId ? ' AND sponsor_id = ?' : '';
    const result = await this.client.run(`DELETE FROM students WHERE id = ?${ownershipClause}`, params);
    if (result.meta && Number(result.meta.changes || 0) === 0) return null;
    return existing;
  }

  restoreStatements(records) {
    return records.map(record => {
      const student = cleanStudent(record);
      const createdAt = asDate(record.createdAt, now());
      const updatedAt = asDate(record.updatedAt, createdAt);
      return {
        sql: `INSERT INTO students (${STUDENT_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET name = excluded.name, class_name = excluded.class_name,
          roll_number = excluded.roll_number, school_name = excluded.school_name,
          academic_year = excluded.academic_year, principal_comment = excluded.principal_comment,
          is_archived = excluded.is_archived, sponsor_id = excluded.sponsor_id,
          grades_json = excluded.grades_json, login_count = excluded.login_count,
          created_at = excluded.created_at, updated_at = excluded.updated_at`,
        params: studentParams(student, createdAt, updatedAt)
      };
    });
  }
}

function cleanSettings(input = {}, existing = null) {
  const value = (key, fallback = null) => {
    if (input[key] !== undefined) return input[key];
    return existing ? existing[key] : fallback;
  };
  const rawId = input.sponsorId ?? input._id ?? (existing && existing.sponsorId);
  const settings = {
    sponsorId: rawId,
    instructorName: value('instructorName'),
    instructorEmail: value('instructorEmail'),
    academicYear: value('academicYear', '2023-2024') || '2023-2024',
    schoolName: value('schoolName', 'Emmanuel Suah Academy') || 'Emmanuel Suah Academy'
  };
  if (typeof settings.sponsorId !== 'string' || settings.sponsorId.trim() === '') {
    throw new Error('A sponsor ID is required for settings.');
  }
  for (const field of ['instructorName', 'instructorEmail', 'academicYear', 'schoolName']) {
    validateOptionalString(settings[field], field, 500);
  }
  return settings;
}

function settingsParams(settings, createdAt, updatedAt) {
  return [
    settings.sponsorId,
    settings.instructorName ?? null,
    settings.instructorEmail ?? null,
    settings.academicYear,
    settings.schoolName,
    createdAt,
    updatedAt
  ];
}

const SETTINGS_COLUMNS = `sponsor_id, instructor_name, instructor_email, academic_year,
  school_name, created_at, updated_at`;

class SettingsRepository {
  constructor(client) {
    this.client = client;
  }

  async get(sponsorId) {
    return settingsFromRow(await this.client.first('SELECT * FROM settings WHERE sponsor_id = ?', [sponsorId]));
  }

  async getOrCreate(sponsorId) {
    const existing = await this.get(sponsorId);
    if (existing) return existing;
    const timestamp = now();
    const settings = cleanSettings({ sponsorId });
    await this.client.run(
      `INSERT INTO settings (${SETTINGS_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(sponsor_id) DO NOTHING`,
      settingsParams(settings, timestamp, timestamp)
    );
    return (await this.get(sponsorId)) || settingsFromRow({
      sponsor_id: settings.sponsorId,
      instructor_name: settings.instructorName,
      instructor_email: settings.instructorEmail,
      academic_year: settings.academicYear,
      school_name: settings.schoolName,
      created_at: timestamp,
      updated_at: timestamp
    });
  }

  async upsert(sponsorId, input = {}) {
    const existing = await this.get(sponsorId);
    const settings = cleanSettings({ ...input, sponsorId }, existing);
    const timestamp = now();
    const createdAt = existing && existing.createdAt ? existing.createdAt : timestamp;
    await this.client.run(
      `INSERT INTO settings (${SETTINGS_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(sponsor_id) DO UPDATE SET instructor_name = excluded.instructor_name,
       instructor_email = excluded.instructor_email, academic_year = excluded.academic_year,
       school_name = excluded.school_name, updated_at = excluded.updated_at`,
      settingsParams(settings, createdAt, timestamp)
    );
    return this.get(sponsorId);
  }

  async listAll() {
    const rows = await this.client.all('SELECT * FROM settings ORDER BY sponsor_id ASC');
    return rows.map(settingsFromRow);
  }

  async remove(sponsorId) {
    const result = await this.client.run('DELETE FROM settings WHERE sponsor_id = ?', [sponsorId]);
    return Number(result.meta?.changes || 0);
  }

  restoreStatements(records) {
    return records.map(record => {
      const settings = cleanSettings(record);
      const createdAt = asDate(record.createdAt, now());
      const updatedAt = asDate(record.updatedAt, createdAt);
      return {
        sql: `INSERT INTO settings (${SETTINGS_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(sponsor_id) DO UPDATE SET instructor_name = excluded.instructor_name,
          instructor_email = excluded.instructor_email, academic_year = excluded.academic_year,
          school_name = excluded.school_name, created_at = excluded.created_at,
          updated_at = excluded.updated_at`,
        params: settingsParams(settings, createdAt, updatedAt)
      };
    });
  }
}

function logDate(value, endOfDay = false) {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw new Error(`Invalid log date: ${value}`);
  if (endOfDay && /^\d{4}-\d{2}-\d{2}$/.test(String(value))) {
    date.setUTCHours(23, 59, 59, 999);
  }
  return date.toISOString();
}

class LogRepository {
  constructor(client) {
    this.client = client;
  }

  async create(fields = {}) {
    if (!fields.action) throw new Error('Log action is required.');
    const timestamp = asDate(fields.timestamp, now());
    await this.client.run(
      `INSERT INTO logs (instructor_id, instructor_email, instructor_name, student_id,
        student_name, user_type, action, details, timestamp)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        fields.instructorId ?? null,
        fields.instructorEmail ?? null,
        fields.instructorName ?? null,
        fields.studentId ?? null,
        fields.studentName ?? null,
        fields.userType || 'INSTRUCTOR',
        fields.action,
        fields.details ?? '',
        timestamp
      ]
    );
    return { ...fields, timestamp };
  }

  async list(query = {}) {
    const where = [];
    const params = [];
    if (query.userType) {
      where.push('user_type = ?');
      params.push(String(query.userType).trim());
    }
    if (query.actionType || query.action) {
      where.push('action = ?');
      params.push(String(query.actionType || query.action).trim());
    }
    const startDate = logDate(query.startDate);
    const endDate = logDate(query.endDate, true);
    if (startDate) {
      where.push('timestamp >= ?');
      params.push(startDate);
    }
    if (endDate) {
      where.push('timestamp <= ?');
      params.push(endDate);
    }
    if (query.search && String(query.search).trim()) {
      const search = `%${String(query.search).trim().toLowerCase()}%`;
      where.push(`(LOWER(COALESCE(instructor_email, '')) LIKE ?
        OR LOWER(COALESCE(student_name, '')) LIKE ?
        OR LOWER(COALESCE(student_id, '')) LIKE ?
        OR LOWER(COALESCE(action, '')) LIKE ?
        OR LOWER(COALESCE(details, '')) LIKE ?)`);
      params.push(search, search, search, search, search);
    }
    const requestedLimit = Number(query.limit || ((startDate || endDate || query.search || query.actionType || query.userType) ? 1000 : 200));
    const limit = Number.isInteger(requestedLimit) ? Math.max(1, Math.min(requestedLimit, 5000)) : 200;
    params.push(limit);
    const whereSql = where.length ? ` WHERE ${where.join(' AND ')}` : '';
    const rows = await this.client.all(
      `SELECT * FROM logs${whereSql} ORDER BY timestamp DESC, id DESC LIMIT ?`,
      params
    );
    return rows.map(logFromRow);
  }

  async listAll() {
    const rows = await this.client.all('SELECT * FROM logs ORDER BY timestamp DESC, id DESC');
    return rows.map(logFromRow);
  }

  async deleteOlderThan(date) {
    const threshold = logDate(date);
    if (!threshold) throw new Error('A cutoff date is required.');
    const result = await this.client.run('DELETE FROM logs WHERE timestamp < ?', [threshold]);
    return Number(result.meta?.changes || 0);
  }

  async lastLogins() {
    const rows = await this.client.all(
      `SELECT instructor_id, MAX(timestamp) AS last_login FROM logs
       WHERE action = 'LOGIN' AND instructor_id IS NOT NULL GROUP BY instructor_id`
    );
    return rows.map(row => ({ instructorId: row.instructor_id, lastLogin: row.last_login }));
  }
}

const db = new D1Client();
const students = new StudentRepository(db);
const settings = new SettingsRepository(db);
const logs = new LogRepository(db);

async function createBackup(client = db) {
  const [studentRows, settingRows, logRows] = await Promise.all([
    client.all('SELECT * FROM students ORDER BY created_at ASC, id ASC'),
    client.all('SELECT * FROM settings ORDER BY sponsor_id ASC'),
    client.all('SELECT * FROM logs ORDER BY timestamp ASC, id ASC')
  ]);
  return {
    timestamp: now(),
    version: '1.0',
    data: {
      students: studentRows.map(studentFromRow),
      settings: settingRows.map(settingsFromRow),
      logs: logRows.map(logFromRow)
    }
  };
}

async function restoreBackup(data, client = db) {
  if (!data || !Array.isArray(data.students)) {
    throw new Error('Invalid backup file format: data.students must be an array.');
  }
  if (data.settings !== undefined && !Array.isArray(data.settings)) {
    throw new Error('Invalid backup file format: data.settings must be an array.');
  }

  // Keep the existing restore behavior: students and settings are restored,
  // while activity logs are intentionally left untouched.
  const statements = [
    ...new StudentRepository(client).restoreStatements(data.students),
    ...new SettingsRepository(client).restoreStatements(data.settings || [])
  ];
  // D1 batch sizes are intentionally conservative; each batch is atomic.
  for (let index = 0; index < statements.length; index += 50) {
    await client.batch(statements.slice(index, index + 50));
  }
  return { students: data.students.length, settings: (data.settings || []).length };
}

function createDatabase(env = process.env) {
  const client = new D1Client(env, undefined, env.DB || null);
  return {
    db: client,
    students: new StudentRepository(client),
    settings: new SettingsRepository(client),
    logs: new LogRepository(client),
    createBackup: () => createBackup(client),
    restoreBackup: data => restoreBackup(data, client)
  };
}

module.exports = {
  D1Client,
  createDatabase,
  db,
  students,
  settings,
  logs,
  createBackup,
  restoreBackup,
  studentFromRow,
  settingsFromRow,
  logFromRow,
  cleanStudent,
  cleanSettings,
  normalizeParams
};
