import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseBetaRequest, verifyActiveHead } from './beta-request.mjs';

const name = 'amirkabiri/chvm', head = 'a'.repeat(40);
const repo = { id: 100, full_name: name, owner: { id: 20 } };
const fixture = () => ({
  action: 'created',
  repository: repo,
  sender: { id: 20 },
  comment: { id: 30, user: { id: 20 }, author_association: 'OWNER', body: '/chvm-beta-check ' + head },
  issue: { number: 290, state: 'open', pull_request: { url: 'https://api.github.com/repos/' + name + '/pulls/290' } },
});
const env = {
  GITHUB_REPOSITORY: name, GITHUB_REPOSITORY_ID: '100', GITHUB_REPOSITORY_OWNER_ID: '20',
  GITHUB_ACTOR_ID: '20', GITHUB_REF: 'refs/heads/main', GITHUB_EVENT_NAME: 'issue_comment', GITHUB_RUN_ATTEMPT: '1',
};
const pr = () => ({ number: 290, state: 'open', draft: false, base: { ref: 'main', repo }, head: { sha: head, repo } });

test('only accepts an owner-created exact-head dry run on a same-repository PR', () => {
  const req = parseBetaRequest(fixture(), env);
  assert.deepEqual(req, { pr: '290', head, repoId: '100', requestId: '30' });
  assert.doesNotThrow(() => verifyActiveHead(req, pr()));
});

test('rejects another commenter, mismatched sender, edited comment, non-PR and malformed body', () => {
  for (const edit of [
    e => { e.comment.user.id = 21; }, e => { e.sender.id = 21; },
    e => { e.comment.author_association = 'COLLABORATOR'; }, e => { e.action = 'edited'; },
    e => { delete e.issue.pull_request; }, e => { e.comment.body += '\n'; },
    e => { e.comment.body = '/chvm-beta-publish ' + head; }, e => { e.comment.body = '/chvm-beta-check ' + head.slice(1); },
  ]) {
    const event = fixture(); edit(event);
    assert.throws(() => parseBetaRequest(event, env));
  }
});

test('rejects reruns, another actor or repository, alternate refs and alternate events', () => {
  for (const changes of [
    { GITHUB_RUN_ATTEMPT: '2' }, { GITHUB_REPOSITORY_ID: '101' }, { GITHUB_REPOSITORY_OWNER_ID: '21' },
    { GITHUB_REF: 'refs/heads/work' }, { GITHUB_EVENT_NAME: 'workflow_dispatch' }, { GITHUB_ACTOR_ID: '21' },
  ])
    assert.throws(() => parseBetaRequest(fixture(), { ...env, ...changes }));
});

test('rejects stale, draft, closed, wrong-number and fork PR metadata', () => {
  const req = parseBetaRequest(fixture(), env);
  for (const edit of [
    p => { p.head.sha = 'b'.repeat(40); }, p => { p.draft = true; }, p => { p.state = 'closed'; },
    p => { p.head.repo = { ...repo, id: 101 }; }, p => { p.number = 10; }, p => { p.base.ref = 'dev'; },
  ]) {
    const p = pr(); edit(p);
    assert.throws(() => verifyActiveHead(req, p));
  }
});
