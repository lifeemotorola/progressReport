'use strict';

function createNodemailerMailer(env) {
  if (!env.EMAIL_USER || !env.EMAIL_PASS) {
    console.warn('WARNING: EMAIL_USER or EMAIL_PASS is missing. Email features will fail.');
  }
  // Require Nodemailer only for the local Node bootstrap. In particular, do
  // not construct an SMTP transport in a Worker's global scope.
  const nodemailer = require('nodemailer');
  const transporter = nodemailer.createTransport({
    service: 'gmail',
    auth: {
      user: env.EMAIL_USER,
      pass: env.EMAIL_PASS
    }
  });
  return {
    sendMail: message => transporter.sendMail(message)
  };
}

function createHttpMailer(env, fetchImpl) {
  const fetchMail = fetchImpl || ((...args) => globalThis.fetch(...args));
  return {
    async sendMail(message) {
      if (!env.EMAIL_API_URL) {
        throw new Error('EMAIL_API_URL is not configured.');
      }
      const headers = { 'content-type': 'application/json' };
      if (env.EMAIL_API_KEY) headers.authorization = `Bearer ${env.EMAIL_API_KEY}`;
      const response = await fetchMail(env.EMAIL_API_URL, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          from: message.from || env.EMAIL_FROM || env.EMAIL_USER,
          to: message.to,
          subject: message.subject,
          text: message.text || '',
          html: message.html || '',
          attachments: message.attachments || []
        })
      });
      if (!response.ok) {
        throw new Error(`Email provider returned HTTP ${response.status}.`);
      }
      return response;
    }
  };
}

function createUnavailableMailer(reason) {
  return {
    async sendMail() {
      throw new Error(reason);
    }
  };
}

/**
 * Workers have no SMTP socket transport. EMAIL_API_URL identifies an HTTP
 * email provider with the JSON contract implemented by createHttpMailer.
 */
function createWorkerMailer(env, fetchImpl) {
  if (env.EMAIL_API_URL) return createHttpMailer(env, fetchImpl);
  return createUnavailableMailer(
    'Worker email requires EMAIL_API_URL; SMTP/Nodemailer is only available in local Node.'
  );
}

function createMailer(env, fetchImpl) {
  return env.EMAIL_API_URL
    ? createHttpMailer(env, fetchImpl)
    : createNodemailerMailer(env);
}

module.exports = {
  createMailer,
  createWorkerMailer,
  createNodemailerMailer,
  createHttpMailer,
  createUnavailableMailer
};
