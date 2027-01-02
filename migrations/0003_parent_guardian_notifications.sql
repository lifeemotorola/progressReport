CREATE TABLE IF NOT EXISTS parent_guardians (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  student_id TEXT NOT NULL,
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  relationship TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  FOREIGN KEY (student_id) REFERENCES students(id) ON DELETE CASCADE,
  UNIQUE(student_id, email)
);

CREATE INDEX IF NOT EXISTS idx_parent_guardians_student ON parent_guardians(student_id);
CREATE INDEX IF NOT EXISTS idx_parent_guardians_email ON parent_guardians(email);
