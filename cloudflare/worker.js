import { Container, getContainer } from '@cloudflare/containers';

const D1_QUERY_PATH = '/__internal/d1/query';
const D1_BATCH_PATH = '/__internal/d1/batch';
const MAX_UPLOAD_SIZE = 16 * 1024 * 1024;

export class ReportContainer extends Container {
  defaultPort = 8080;
  sleepAfter = '10m';
  enableInternet = true;
  envVars = Object.fromEntries([
    'D1_PROXY_URL', 'D1_PROXY_SECRET', 'SUPER_ADMIN_EMAILS',
    'FIREBASE_SERVICE_ACCOUNT', 'FIREBASE_API_KEY', 'FIREBASE_AUTH_DOMAIN',
    'FIREBASE_PROJECT_ID', 'FIREBASE_STORAGE_BUCKET', 'FIREBASE_MESSAGING_SENDER_ID',
    'FIREBASE_APP_ID', 'EMAIL_USER', 'EMAIL_PASS'
  ].filter(key => typeof this.env[key] === 'string').map(key => [key, this.env[key]]));
}

function jsonError(message, status = 400) {
  return Response.json({ error: message }, { status });
}

function isAuthorized(request, env) {
  if (!env.D1_PROXY_SECRET) return false;
  return request.headers.get('authorization') === `Bearer ${env.D1_PROXY_SECRET}`;
}

function normalizeParams(params) {
  if (!Array.isArray(params)) throw new Error('params must be an array.');
  return params.map(value => {
    if (value === undefined) return null;
    if (typeof value === 'boolean') return value ? 1 : 0;
    if (value instanceof Date) return value.toISOString();
    if (value && typeof value === 'object') throw new Error('D1 parameters must be scalar values.');
    return value;
  });
}

function prepareStatement(env, statement) {
  if (!statement || typeof statement.sql !== 'string' || statement.sql.trim() === '') {
    throw new Error('Each statement requires a SQL string.');
  }
  const params = normalizeParams(statement.params || []);
  return env.DB.prepare(statement.sql).bind(...params);
}

async function handleD1Query(request, env) {
  if (request.method !== 'POST') {
    return jsonError('Method not allowed.', 405);
  }
  if (!isAuthorized(request, env)) return jsonError('Not found.', 404);
  if (!env.DB) return jsonError('D1 binding is not configured.', 503);

  let body;
  try {
    body = await request.json();
  } catch (error) {
    return jsonError('Invalid JSON body.');
  }

  try {
    const statement = prepareStatement(env, body);
    const result = body.mode === 'run' ? await statement.run() : await statement.all();
    return Response.json({
      results: Array.isArray(result.results) ? result.results : [],
      meta: result.meta || {}
    }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return jsonError(error.message || 'D1 query failed.');
  }
}

async function handleD1Batch(request, env) {
  if (request.method !== 'POST') {
    return jsonError('Method not allowed.', 405);
  }
  if (!isAuthorized(request, env)) return jsonError('Not found.', 404);
  if (!env.DB) return jsonError('D1 binding is not configured.', 503);

  let body;
  try {
    body = await request.json();
  } catch (error) {
    return jsonError('Invalid JSON body.');
  }
  if (!body || typeof body !== 'object' || !Array.isArray(body.statements) || body.statements.length === 0 || body.statements.length > 100) {
    return jsonError('statements must contain between 1 and 100 queries.');
  }

  try {
    const statements = body.statements.map(statement => prepareStatement(env, statement));
    const results = await env.DB.batch(statements);
    return Response.json({
      responses: results.map(result => ({
        results: Array.isArray(result.results) ? result.results : [],
        meta: result.meta || {}
      }))
    }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return jsonError(error.message || 'D1 batch failed.');
  }
}

function fileExtension(name) {
  const match = typeof name === 'string' ? name.match(/\.[a-zA-Z0-9]{1,10}$/) : null;
  return match ? match[0].toLowerCase() : '';
}

async function handleUpload(request, env) {
  if (request.method !== 'POST') {
    return jsonError('Method not allowed.', 405);
  }
  if (!env.UPLOADS) return jsonError('R2 upload binding is not configured.', 503);

  let form;
  try {
    form = await request.formData();
  } catch (error) {
    return jsonError('Send the file as multipart form data using the file field.');
  }
  const file = form.get('file');
  if (!file || typeof file === 'string' || typeof file.arrayBuffer !== 'function') {
    return jsonError('No file was provided in the file field.');
  }
  if (file.size > MAX_UPLOAD_SIZE) return jsonError('File exceeds the 16 MB limit.', 413);

  const originalName = typeof file.name === 'string' ? file.name : 'upload';
  const filename = `${crypto.randomUUID().replace(/-/g, '')}${fileExtension(originalName)}`;
  const contentType = file.type || 'application/octet-stream';
  try {
    const body = typeof file.stream === 'function' ? file.stream() : await file.arrayBuffer();
    await env.UPLOADS.put(filename, body, {
      httpMetadata: { contentType },
      customMetadata: { originalName: originalName.slice(0, 255) }
    });
    return Response.json({
      file: {
        fieldname: 'file',
        originalname: originalName,
        mimetype: contentType,
        filename,
        size: file.size
      }
    });
  } catch (error) {
    console.error('R2 upload failed:', error);
    return jsonError('File upload failed.', 500);
  }
}

async function handleDownload(request, env, encodedFilename) {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return jsonError('Method not allowed.', 405);
  }
  if (!env.UPLOADS) return jsonError('R2 upload binding is not configured.', 503);

  let filename;
  try {
    filename = decodeURIComponent(encodedFilename);
  } catch (error) {
    return jsonError('Invalid filename.');
  }
  // Uploaded keys are generated by this Worker. Restrict downloads to that
  // format rather than accepting arbitrary R2 keys.
  if (!/^[a-f0-9]{32}(?:\.[a-z0-9]{1,10})?$/.test(filename)) {
    return jsonError('File not found.', 404);
  }

  try {
    const object = await env.UPLOADS.get(filename);
    if (!object) return jsonError('File not found.', 404);
    const headers = new Headers();
    headers.set('Content-Type', object.httpMetadata?.contentType || 'application/octet-stream');
    headers.set('Content-Length', String(object.size));
    headers.set('Cache-Control', 'private, max-age=300');
    if (object.httpMetadata?.contentDisposition) {
      headers.set('Content-Disposition', object.httpMetadata.contentDisposition);
    }
    if (object.etag) headers.set('ETag', object.etag);
    return new Response(request.method === 'HEAD' ? null : object.body, { headers });
  } catch (error) {
    console.error('R2 download failed:', error);
    return jsonError('Error retrieving file.', 500);
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    // D1 is a Worker binding. The container reaches it through these two
    // authenticated endpoints; the secret is never sent to the browser.
    if (url.pathname === D1_QUERY_PATH) return handleD1Query(request, env);
    if (url.pathname === D1_BATCH_PATH) return handleD1Batch(request, env);

    // R2 replaces GridFS for attachments. Handling these routes here keeps
    // multipart parsing and object streaming in the Workers runtime.
    if (url.pathname === '/api/upload') return handleUpload(request, env);
    const fileMatch = url.pathname.match(/^\/api\/files\/([^/]+)$/);
    if (fileMatch) return handleDownload(request, env, fileMatch[1]);

    if (!env.REPORT_CONTAINER) return jsonError('Container binding is not configured.', 503);
    return getContainer(env.REPORT_CONTAINER, 'portal').fetch(request);
  }
};
