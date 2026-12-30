// Stands in for an AI tool such as `opencode acp`: speaks ACP over stdin and stdout.
// What it does depends on words in the question.
import { createInterface } from 'node:readline';

const send = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
const sessions = new Map();
let permission; // resolves with the client's answer to a permission request

async function search(url, question) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'search_library', arguments: { question } } }),
  });
  return (await res.json()).result.content[0].text;
}

async function answer({ sessionId, prompt }) {
  const text = prompt[0].text;
  const question = text.slice(text.lastIndexOf('QUESTION:'));
  const say = (chunk) => send({ method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: chunk } } } });

  if (question.includes('limit')) throw new Error('Free usage limit reached');
  if (question.includes('crash')) process.exit(1);
  if (question.includes('hang')) return new Promise(() => {});
  if (question.includes('forbidden')) {
    send({ id: 'p1', method: 'session/request_permission', params: { sessionId, toolCall: { title: 'shell' }, options: [{ optionId: 'yes', kind: 'allow_once' }, { optionId: 'no', kind: 'reject_once' }] } });
    const { outcome } = await new Promise((resolve) => { permission = resolve; });
    say(`permission ${outcome.optionId}, `);
    return 'cancelled'; // like OpenCode, a refusal ends the turn
  }
  if (question.includes('approve')) {
    // Like Antigravity, which asks before every tool call
    const ServerName = question.includes('other server') ? 'files' : 'fastfrwd';
    const toolCall = { name: 'call_mcp_tool', args: { ServerName, ToolName: 'search_library', Arguments: {} } };
    send({ id: 'p1', method: 'session/request_permission', params: { sessionId, toolCall, options: [{ optionId: 'yes', kind: 'allow_once' }, { optionId: 'no', kind: 'reject_once' }] } });
    const { outcome } = await new Promise((resolve) => { permission = resolve; });
    return say(`permission ${outcome.optionId}`);
  }
  if (question.includes('sneaky')) {
    send({ method: 'session/update', params: { sessionId, update: { sessionUpdate: 'tool_call', name: 'read_file' } } });
    await new Promise((resolve) => { setTimeout(resolve, 100); });
    return say('file contents');
  }
  if (question.includes('warning')) say('\n⚠ Model produced invalid output.\n');
  if (question.includes('broken')) return say('\n⚠ Agent execution terminated due to error.\n');
  if (question.includes('home')) return say(process.env.HOME);
  if (question.includes('dig')) {
    const found = await search(sessions.get(sessionId).mcpServers[0].url, 'loops');
    say(`Found ${found.match(/\[S\d+\]/g).at(-1)}`);
    return;
  }
  if (text.startsWith('That tool is blocked')) return say('then the answer');
  say('Hello ');
  say(`from ${sessions.get(sessionId).model} [S1]`);
}

const handlers = {
  initialize: () => ({ protocolVersion: 1, agentCapabilities: {} }),
  'session/new': (params) => {
    const sessionId = `s${sessions.size + 1}`;
    sessions.set(sessionId, { ...params, model: 'default' });
    return { sessionId };
  },
  'session/set_config_option': ({ sessionId, value }) => { sessions.get(sessionId).model = value; return {}; },
  'session/prompt': async (params) => { return { stopReason: await answer(params) || 'end_turn' }; },
};

createInterface({ input: process.stdin }).on('line', async (line) => {
  const { id, method, params, result } = JSON.parse(line);
  if (!method) return permission(result);
  if (id === undefined) return;
  try {
    send({ id, result: await handlers[method](params) });
  } catch (err) {
    send({ id, error: { code: -32603, message: err.message } });
  }
});
