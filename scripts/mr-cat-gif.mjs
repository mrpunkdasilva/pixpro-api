#!/usr/bin/env node

const MARKER = '<!-- mr-cat-gif-bot -->';
const DEFAULT_GIF_URL = 'https://cataas.com/cat/gif';

const readEnv = (name) => process.env[name]?.trim() ?? '';
const log = (message) => console.log(`[mr-cat-gif] ${message}`);

const token = readEnv('GITLAB_BOT_TOKEN');
const apiUrl = (
  readEnv('CI_API_V4_URL') || 'https://gitlab.com/api/v4'
).replace(/\/+$/, '');
const projectId = readEnv('CI_PROJECT_ID');
const mergeRequestIid = readEnv('CI_MERGE_REQUEST_IID');
const pipelineSource = readEnv('CI_PIPELINE_SOURCE');

if (!token) {
  log('GITLAB_BOT_TOKEN não configurado; comentário ignorado.');
  process.exit(0);
}

if (!projectId || !mergeRequestIid) {
  log('Fora de um pipeline de merge request; comentário ignorado.');
  process.exit(0);
}

if (pipelineSource && pipelineSource !== 'merge_request_event') {
  log(
    `Pipeline "${pipelineSource}" não é de merge request; comentário ignorado.`,
  );
  process.exit(0);
}

const gifBaseUrl = readEnv('CAT_GIF_URL') || DEFAULT_GIF_URL;
const separator = gifBaseUrl.includes('?') ? '&' : '?';
const gifUrl = `${gifBaseUrl}${separator}ts=${Date.now()}`;
const body = [
  '## GIF do MR',
  '',
  `![GIF de gato](${gifUrl})`,
  '',
  '<sub>GIF de gato enviado automaticamente pelo bot.</sub>',
  '',
  MARKER,
].join('\n');

const notesPath = `/projects/${encodeURIComponent(projectId)}/merge_requests/${encodeURIComponent(mergeRequestIid)}/notes`;

async function request(path, options = {}) {
  const response = await fetch(`${apiUrl}${path}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      'PRIVATE-TOKEN': token,
      ...options.headers,
    },
    signal: AbortSignal.timeout(15_000),
  });
  const text = await response.text();

  if (!response.ok) {
    throw new Error(
      `${options.method ?? 'GET'} ${path} retornou ${response.status}: ${text.slice(0, 300)}`,
    );
  }

  return text ? JSON.parse(text) : null;
}

try {
  const notes = await request(
    `${notesPath}?per_page=100&sort=desc&order_by=updated_at`,
  );
  const existingNote = Array.isArray(notes)
    ? notes.find(
        (note) => typeof note.body === 'string' && note.body.includes(MARKER),
      )
    : null;

  if (existingNote) {
    await request(`${notesPath}/${encodeURIComponent(existingNote.id)}`, {
      method: 'PUT',
      body: JSON.stringify({ body }),
    });
    log(`Comentário atualizado no MR !${mergeRequestIid}.`);
  } else {
    await request(notesPath, {
      method: 'POST',
      body: JSON.stringify({ body }),
    });
    log(`GIF de gato publicado no MR !${mergeRequestIid}.`);
  }
} catch (error) {
  console.error(
    `[mr-cat-gif] ${error instanceof Error ? error.message : String(error)}`,
  );
  process.exitCode = 1;
}
