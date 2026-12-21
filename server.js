'use strict';

require('dotenv').config();
const path = require('node:path');
const cron = require('node-cron');
const { createApp } = require('./app');
const { createDatabase } = require('./database');
const { createFirebaseAdminAuth } = require('./firebase-auth');
const { createMailer } = require('./mailer');
const { sendWeeklyBackup } = require('./backup');

const env = process.env;
const database = createDatabase(env);
let serviceAccount = env.FIREBASE_SERVICE_ACCOUNT;
if (!serviceAccount) {
  try {
    // Local development fallback. This file is gitignored.
    serviceAccount = require('./serviceAccountKey.json');
  } catch (error) {
    // The auth adapter reports the missing configuration and fails closed.
  }
}
const auth = createFirebaseAdminAuth(env, serviceAccount);
const mailer = createMailer(env);
const app = createApp({
  env,
  database,
  auth,
  mailer,
  publicDirectory: path.join(__dirname, 'worker-public')
});

if (!env.D1_PROXY_URL || !env.D1_PROXY_SECRET) {
  console.warn('Warning: D1_PROXY_URL and D1_PROXY_SECRET are required for local database proxy requests.');
}

if (require.main === module) {
  if (env.NODE_ENV !== 'production' || !env.VERCEL) {
    const port = env.PORT || 3000;
    const host = env.HOST || '0.0.0.0';
    app.listen(port, host, () => {
      console.log(`Server is running on http://${host}:${port}`);
    });
  }

  cron.schedule('0 0 * * 0', async () => {
    try {
      await sendWeeklyBackup({ env, database, mailer });
    } catch (error) {
      console.error('Scheduled backup failed:', error);
    }
  });
}

module.exports = app;
