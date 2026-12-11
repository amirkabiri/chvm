import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const repository = 'amirkabiri/chvm';
const sha = /^[a-f0-9]{40}$/;
const decimal = /^[1-9][0-9]{0,14}$/;

export function parseBetaRequest(event, env) {
  assert.equal(env.GITHUB_REPOSITORY, repository, 'Unexpected repository');
  assert.equal(env.GITHUB_REF, 'refs/heads/main', 'Requires trusted main');
  assert.equal(env.GITHUB_EVENT_NAME, 'issue_comment', 'Requires original comment event');
  assert.equal(env.GITHUB_RUN_ATTEMPT, '1', 'Request must be a new run');
  assert.equal(event.action, 'created', 'Edited comments cannot request a beta');
  assert.equal(event.repository?.full_name, repository);
  const repoId = String(event.repository.id);
  assert.match(repoId, decimal);
  assert.equal(repoId, env.GITHUB_REPOSITORY_ID);
  const ownerId = String(event.repository.owner?.id);
  assert.match(ownerId, decimal);
  assert.equal(ownerId, env.GITHUB_REPOSITORY_OWNER_ID);
  assert.equal(ownerId, env.GITHUB_ACTOR_ID, 'Requires repository owner identity');
  assert.equal(ownerId, String(event.sender?.id));
  assert.equal(ownerId, String(event.comment?.user?.id));
  assert.equal(event.comment?.author_association, 'OWNER');
  const requestId = String(event.comment?.id);
  assert.match(requestId, decimal);
  const pr = String(event.issue?.number);
  assert.match(pr, decimal);
  assert.equal(event.issue?.state, 'open');
  assert.equal(event.issue?.pull_request?.url, `https://api.github.com/repos/${repository}/pulls/${pr}`);
  const body = event.comment?.body;
  assert.equal(typeof body, 'string');
  const match = /^\/chvm-beta-check ([a-f0-9]{40})$/.exec(body);
  assert.ok(match && match[0] === body, 'Requires an exact dry-run command');
  return Object.freeze({ pr, head: match[1], repoId, requestId });
}

export function verifyActiveHead(request, pull) {
  assert.equal(String(pull?.number), request.pr);
  assert.equal(pull.state, 'open');
  assert.equal(pull.draft, false);
  assert.equal(pull.base?.ref, 'main');
  for (const selector of [pull.base, pull.head]) {
    assert.equal(selector?.repo?.full_name, repository, 'Only same-repository PRs');
    assert.equal(String(selector?.repo?.id), request.repoId, 'Repository identity changed');
  }
  assert.match(pull.head?.sha, sha);
  assert.equal(pull.head.sha, request.head, 'Reviewed PR head changed');
}

async function proof() {
  const env = process.env;
  const request = parseBetaRequest(JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, 'utf8')), env);
  assert.ok(env.GH_TOKEN, 'Missing read-only GitHub token');
  const res = await fetch(`https://api.github.com/repos/${repository}/pulls/${request.pr}`, {
    redirect: 'error',
    signal: AbortSignal.timeout(15_000),
    headers: {
      Accept: 'application/vnd.github+json',
      'Cache-Control': 'no-cache',
      Authorization: `Bearer ${env.GH_TOKEN}`,
      'X-GitHub-Api-Version': '2022-11-28',
    },
  });
  assert.equal(res.status, 200, 'GitHub did not return PR evidence');
  verifyActiveHead(request, await res.json());
  console.log(`Read-only trigger verified: PR #${request.pr} at ${request.head}. No build or publication attempted.`);
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url)
  await proof();
