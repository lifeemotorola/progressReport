'use strict';

function unavailableAuth(error) {
  const fail = () => Promise.reject(error);
  return {
    verifyIdToken: fail,
    getUser: fail,
    updateUser: fail,
    revokeRefreshTokens: fail,
    deleteUser: fail,
    generatePasswordResetLink: fail,
    createUser: fail,
    generateEmailVerificationLink: fail
  };
}

function parseServiceAccount(serviceAccount) {
  let credentials = serviceAccount;
  if (typeof credentials === 'string') {
    const raw = credentials.trim();
    if (!raw.startsWith('{')) {
      throw new Error('Firebase service account must be a JSON object.');
    }
    credentials = JSON.parse(raw);
  }
  if (!credentials || typeof credentials !== 'object' || Array.isArray(credentials)) {
    throw new Error('Firebase service account is not configured.');
  }
  return credentials;
}

/**
 * Firebase Admin is initialized on the first auth operation, not while the
 * Worker module is being evaluated. Workers forbids random generation and
 * asynchronous I/O in global scope; some Admin SDK setup paths use both.
 * Every method still returns a rejected promise when credentials are absent.
 */
function createFirebaseAdminAuth(env, serviceAccount) {
  let auth = null;
  let initializationError = null;

  function getAuth() {
    if (auth) return auth;
    if (initializationError) throw initializationError;
    try {
      const credentials = parseServiceAccount(serviceAccount || env.FIREBASE_SERVICE_ACCOUNT);
      // Keep this require inside the handler path so the Worker does not run
      // Firebase Admin's Node initialization during global module evaluation.
      const admin = require('firebase-admin');
      if (!admin.apps.length) {
        admin.initializeApp({ credential: admin.credential.cert(credentials) });
      }
      auth = admin.auth();
      return auth;
    } catch (error) {
      initializationError = error;
      console.warn('Warning: Firebase Admin not initialized. Protected API checks will fail.');
      console.error('Error details:', error.message);
      throw error;
    }
  }

  function invoke(method, ...args) {
    return Promise.resolve().then(() => getAuth()[method](...args));
  }

  return {
    verifyIdToken: token => invoke('verifyIdToken', token),
    getUser: uid => invoke('getUser', uid),
    updateUser: (uid, properties) => invoke('updateUser', uid, properties),
    revokeRefreshTokens: uid => invoke('revokeRefreshTokens', uid),
    deleteUser: uid => invoke('deleteUser', uid),
    generatePasswordResetLink: email => invoke('generatePasswordResetLink', email),
    createUser: properties => invoke('createUser', properties),
    generateEmailVerificationLink: email => invoke('generateEmailVerificationLink', email)
  };
}

module.exports = { createFirebaseAdminAuth, unavailableAuth, parseServiceAccount };
