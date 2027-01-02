'use strict';

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[character]);
}

function studentLabel(student) {
  return `${student.name || 'Student'}${student.className ? ` (${student.className})` : ''}`;
}

function makeMessage({ subject, greeting, lines }) {
  return {
    subject: String(subject).replace(/[\r\n]+/g, ' '),
    text: [greeting, '', ...lines].join('\n'),
    html: `<p>${escapeHtml(greeting)}</p>${lines.map(line =>
      `<p>${escapeHtml(line).replace(/\n/g, '<br>')}</p>`
    ).join('')}`
  };
}

function messageForAttendance({ student, contact, record }) {
  const lines = [
    `Attendance for ${studentLabel(student)} was updated.`,
    `Date: ${record.date}`,
    `Status: ${record.status}`
  ];
  if (record.note) lines.push(`Note: ${record.note}`);
  lines.push('Please contact the school if you have questions.');
  return makeMessage({
    subject: `Attendance update for ${student.name}`,
    greeting: `Hello ${contact.name || 'Parent/Guardian'},`,
    lines
  });
}

function messageForReportCard({ student, contact }) {
  const lines = [`The report card for ${studentLabel(student)} has been updated.`];
  if (student.academicYear) lines.push(`Academic year: ${student.academicYear}`);
  lines.push('Please contact the school for report card details.');
  return makeMessage({
    subject: `Report card update for ${student.name}`,
    greeting: `Hello ${contact.name || 'Parent/Guardian'},`,
    lines
  });
}

function messageForAnnouncement({ contact, announcement, action }) {
  const actionLabel = action === 'updated' ? 'updated' : 'published';
  const audience = announcement.className ? `class ${announcement.className}` : 'your school group';
  return makeMessage({
    subject: `${action === 'updated' ? 'Updated' : 'New'} school announcement: ${announcement.title}`,
    greeting: `Hello ${contact.name || 'Parent/Guardian'},`,
    lines: [
      `A school announcement for ${audience} was ${actionLabel}:`,
      announcement.title,
      announcement.body,
      'Please contact the school if you have questions.'
    ]
  });
}

async function deliverToStudents({ database, mailer, env, students, buildMessage, dedupeEmail = false }) {
  let sent = 0;
  let failed = 0;
  const seen = new Set();
  for (const student of students) {
    let contacts;
    try {
      contacts = await database.parentGuardians.listForStudent(student._id);
    } catch (error) {
      failed += 1;
      console.error('Parent notification contact lookup failed');
      continue;
    }
    for (const contact of contacts) {
      const emailKey = String(contact.email || '').trim().toLowerCase();
      const key = dedupeEmail ? emailKey : `${student._id}|${emailKey}`;
      if (seen.has(key)) continue;
      seen.add(key);
      try {
        const message = buildMessage({ student, contact });
        await mailer.sendMail({
          from: env.EMAIL_FROM || env.EMAIL_USER,
          to: contact.email,
          subject: message.subject,
          text: message.text,
          html: message.html
        });
        sent += 1;
      } catch (error) {
        failed += 1;
        console.error('Parent notification email failed');
      }
    }
  }
  return { sent, failed, triggered: true };
}

function createNotificationService({ database, mailer, env }) {
  const unavailable = () => ({ sent: 0, failed: 0, triggered: false });
  const enabled = () => Boolean(
    database.parentGuardians && mailer && typeof mailer.sendMail === 'function'
  );

  async function attendance(student, record) {
    if (!enabled() || !student || !record) return unavailable();
    try {
      return await deliverToStudents({
        database, mailer, env, students: [student],
        buildMessage: ({ student: currentStudent, contact }) => messageForAttendance({
          student: currentStudent, contact, record
        })
      });
    } catch (error) {
      console.error('Parent attendance notification failed');
      return { sent: 0, failed: 1, triggered: true };
    }
  }

  async function reportCard(student) {
    if (!enabled() || !student) return unavailable();
    try {
      return await deliverToStudents({
        database, mailer, env, students: [student],
        buildMessage: ({ student: currentStudent, contact }) => messageForReportCard({
          student: currentStudent, contact
        })
      });
    } catch (error) {
      console.error('Parent report card notification failed');
      return { sent: 0, failed: 1, triggered: true };
    }
  }

  async function announcement(announcement, action = 'published') {
    if (!enabled() || !announcement?.sponsorId) return unavailable();
    try {
      const students = await database.students.listBySponsor(announcement.sponsorId);
      const className = String(announcement.className || '').trim().toLowerCase();
      const recipients = students.filter(student => !className ||
        String(student.className || '').trim().toLowerCase() === className
      );
      return await deliverToStudents({
        database, mailer, env, students: recipients,
        dedupeEmail: true,
        buildMessage: ({ contact }) => messageForAnnouncement({ contact, announcement, action })
      });
    } catch (error) {
      console.error('Parent announcement notification failed');
      return { sent: 0, failed: 1, triggered: true };
    }
  }

  return { attendance, reportCard, announcement };
}

module.exports = { createNotificationService, escapeHtml };
