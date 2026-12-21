'use strict';

async function sendWeeklyBackup({ env, database, mailer }) {
  const superAdmins = env.SUPER_ADMIN_EMAILS
    ? env.SUPER_ADMIN_EMAILS.split(',').map(email => email.trim()).filter(Boolean)
    : [];
  if (superAdmins.length === 0) {
    throw new Error('SUPER_ADMIN_EMAILS must contain at least one backup recipient.');
  }
  console.log('Starting scheduled weekly backup...');
  const backupData = await database.createBackup();
  await mailer.sendMail({
    from: env.EMAIL_FROM || env.EMAIL_USER,
    to: superAdmins.join(','),
    subject: `Weekly Backup - ${new Date().toDateString()}`,
    text: 'Attached is the automated weekly backup of your database.',
    attachments: [{
      filename: `backup-${new Date().toISOString().split('T')[0]}.json`,
      content: JSON.stringify(backupData, null, 2)
    }]
  });
  await database.logs.create({
    action: 'SYSTEM_BACKUP',
    details: 'Weekly automated backup sent via email',
    userType: 'SYSTEM',
    instructorEmail: 'system@scheduler',
    instructorName: 'System'
  });
  console.log('Weekly backup email sent.');
}

module.exports = { sendWeeklyBackup };
