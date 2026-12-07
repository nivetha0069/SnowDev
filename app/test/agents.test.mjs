// Switching a role's agent, running out of tokens, and an agent that isn't signed in, against fake harnesses.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBackend, isAgentAuthError } from '../src/backend.mjs';

const settle = () => new Promise((res) => setTimeout(res, 20));

function fakeHarness({ agents = true, result = {}, lines = [] } = {}) {
  const started = [];
  const h = {
    started,
    startRole: async (slug, role, opts) => {
      started.push({ role, agent: opts.agent ?? null });
      for (const l of lines) opts.onLog(l);
      const agent = opts.agent || (role.startsWith('tester') ? 'codex' : 'claude');
      return { done: Promise.resolve({ code: 0, agent, problems: [], needsInstall: false, limited: false, ...result }), stop: async () => {} };
    },
  };
  if (agents) {
    h.roleAgents = async () => ({ agents: ['claude', 'codex'], roles: { developer: { default: 'claude', current: 'claude' }, 'tester-1': { default: 'codex', current: 'codex' } } });
    h.setRoleAgent = async () => h.roleAgents();
  }
  return h;
}

test('an agent for one run reaches startRole, and the session records the agent that ran', async () => {
  const harness = fakeHarness();
  const b = await createBackend({ harness });
  assert.equal(b.features.agents, true);
  const r = await b.startRole('s1', 'tester-1', { agent: 'claude' });
  assert.ok(r.ok, r.message);
  await settle();
  assert.deepEqual(harness.started, [{ role: 'tester-1', agent: 'claude' }]);
  assert.equal(b.roleSessions('s1')['tester-1'].agent, 'claude');
  assert.deepEqual((await b.call('roleAgents')).value.agents, ['claude', 'codex']);
  await b.close();
});

test('a harness without the agent switch refuses an agent instead of running the default', async () => {
  const harness = fakeHarness({ agents: false });
  const b = await createBackend({ harness });
  assert.equal(b.features.agents, false);
  assert.equal((await b.startRole('s1', 'tester-1', { agent: 'claude' })).code, 'NOT_IN_HARNESS');
  assert.equal((await b.call('setRoleAgent', ['tester-1', 'claude'])).code, 'NOT_IN_HARNESS');
  assert.equal(harness.started.length, 0);
  await b.close();
});

test('out of tokens is its own status', async () => {
  const b = await createBackend({ harness: fakeHarness({ result: { code: 1, agent: 'codex', limited: true } }) });
  await b.startRole('s1', 'tester-1');
  await settle();
  const s = b.roleSessions('s1')['tester-1'];
  assert.equal(s.status, 'limited');
  assert.equal(s.result.limited, true);
  await b.close();
});

test("an agent's 401 marks the session as not signed in; a ServiceNow 401 inside the run doesn't", async () => {
  const codex401 = JSON.stringify({ type: 'error', message: 'unexpected status 401 Unauthorized: Missing bearer or basic authentication in header' });
  const b = await createBackend({ harness: fakeHarness({ lines: ['> creating sandbox', codex401], result: { code: 1, agent: 'codex' } }) });
  await b.startRole('s1', 'tester-1');
  await settle();
  const s = b.roleSessions('s1')['tester-1'];
  assert.equal(s.authError, true);
  assert.equal(s.status, 'failed');
  await b.close();

  const snCall = JSON.stringify({ type: 'item.completed', item: { type: 'mcp_tool_call', server: 'kiwi-sn-tester', tool: 'sn_query', result: 'HTTP 401 Unauthorized' } });
  assert.equal(isAgentAuthError(snCall), false);
  assert.equal(isAgentAuthError('> sn_query answered 401'), false);
  assert.equal(isAgentAuthError('Error: 401 Unauthorized'), true);
});
