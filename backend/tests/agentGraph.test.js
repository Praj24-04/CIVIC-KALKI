/**
 * G1 — the LangGraph engine (AGENT_ENGINE=graph) must behave exactly like the
 * classic engine. This file runs the whole civic assistant suite
 * (tests/agent.test.js) again, with every turn going through the graph, and the
 * HTTP route set to the graph too.
 *
 * agent.test.js is required first so its mocks (AI SDK, workflow engine) are in
 * place before the graph loads the modules they replace.
 */

process.env.AGENT_ENGINE = 'graph';

describe('G1 — civic assistant suite through the graph', () => {
  require('./agent.test.js');
});

describe('G1 — graph wiring', () => {
  const { _graph, engineName } = require('../services/agentGraph');

  test('AGENT_ENGINE=graph selects the graph', () => {
    expect(engineName()).toBe('graph');
  });

  test('graph is understand → next_job → (check_status | escalate | file_request) → next_job … → finish', () => {
    const nodes = Object.keys(_graph.getGraph().nodes).sort();
    expect(nodes).toEqual(['__end__', '__start__', 'check_status', 'escalate', 'file_request', 'finish', 'next_job', 'understand']);
  });
});
