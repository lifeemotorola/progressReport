CREATE TABLE IF NOT EXISTS students (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  class_name TEXT,
  roll_number TEXT,
  school_name TEXT,
  academic_year TEXT,
  principal_comment TEXT,
  is_archived INTEGER NOT NULL DEFAULT 0 CHECK (is_archived IN (0, 1)),
  sponsor_id TEXT,
  grades_json TEXT NOT NULL DEFAULT '[]',
  login_count INTEGER NOT NULL DEFAULT 0 CHECK (login_count >= 0),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_students_sponsor_id ON students(sponsor_id);
CREATE INDEX IF NOT EXISTS idx_students_updated_at ON students(updated_at);

CREATE TABLE IF NOT EXISTS settings (
  sponsor_id TEXT PRIMARY KEY,
  instructor_name TEXT,
  instructor_email TEXT,
  academic_year TEXT NOT NULL DEFAULT '2023-2024',
  school_name TEXT NOT NULL DEFAULT 'Emmanuel Suah Academy',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  instructor_id TEXT,
  instructor_email TEXT,
  instructor_name TEXT,
  student_id TEXT,
  student_name TEXT,
  user_type TEXT NOT NULL DEFAULT 'INSTRUCTOR',
  action TEXT NOT NULL,
  details TEXT,
  timestamp TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_logs_timestamp ON logs(timestamp);
CREATE INDEX IF NOT EXISTS idx_logs_instructor_id ON logs(instructor_id);
CREATE INDEX IF NOT EXISTS idx_logs_action ON logs(action);
