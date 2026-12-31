/**
 * AI tools installed on this computer, used to write answers with the user's own login.
 * They run in the background and can search the library, but do nothing else.
 */

import { spawn, execFile } from 'child_process';
import { createInterface } from 'readline';
import { randomUUID } from 'crypto';
import { promisify } from 'util';
import { join } from 'path';
import fs from 'fs';
import { DATA_DIR } from './dataDir.js';
import { isSecret } from './providers.js';

// Adding a tool: how to start it, how to list its models, which ones are allowed,
// and settings that let it use nothing but the library search
export const agents = {
  opencode: {
    name: 'OpenCode',
    command: 'opencode',
    args: ['acp'],
    ask: askOverAcp,
    modelArgs: ['models', '--standalone'], // the shared background server does not see our settings
    readModels: (output) => output.split('\n').map(line => line.trim()),
    allowedModel: /^opencode\/\S*free\S*$/, // free models from OpenCode itself, nothing that can cost money
    testedModel: 'opencode/deepseek-v4.1-flash-free',
    login: 'opencode auth login',
    silenceMs: 90000,
    // Keep out everything personal: the user's settings, plugins, ~/.claude files and this repo's own
    env: (dir) => ({
      XDG_CONFIG_HOME: join(dir, 'config'),
      XDG_STATE_HOME: join(dir, 'state'),
      OPENCODE_DISABLE_CLAUDE_CODE: '1',
      OPENCODE_DISABLE_PROJECT_CONFIG: '1',
    }),
    configPath: join('config', 'opencode', 'opencode.json'),
    config: {
      $schema: 'https://opencode.ai/config.json',
      default_agent: 'tutor',
      agents: {
        tutor: {
          mode: 'primary',
          system: 'You are a tutor. Follow the rules in the message.',
          permissions: [
            // It has to ask first, and we always refuse. With "deny" its free models do not answer.
            { action: '*', resource: '*', effect: 'ask' },
            { action: 'skill', resource: '*', effect: 'deny' }, // hides the user's installed skills
            { action: 'fastfrwd_*', resource: '*', effect: 'allow' },
          ],
        },
      },
    },
  },
};

agents.codex = {
  name: 'Codex',
  command: 'codex',
  args: [
    'exec', '--json', '--ephemeral', '--skip-git-repo-check', '--effort', 'low',
    // Nothing personal
    '--ignore-user-config', '--ignore-rules', '--no-read-memories', '-c', 'project_doc_max_bytes=0',
    // No files, commands, web or helpers. Read-only is the safety net below that.
    '--sandbox', 'read-only', '--web-search', 'disabled', '--no-subagents',
    ...['shell_tool', 'unified_exec', 'apps', 'plugins', 'hooks', 'image_generation', 'view_image',
      'browser_use', 'browser_use_external', 'in_app_browser', 'computer_use'].flatMap(feature => ['--disable', feature]),
    '-c', 'mcp_servers.fastfrwd.default_tools_approval_mode="approve"',
  ],
  ask: askOnce,
  questionArgs: (model, url) => ['--model', model, '-c', `mcp_servers.fastfrwd.url=${JSON.stringify(url)}`, '-'],
  readEvent: ({ type, item, error }) => {
    // Earlier messages are notes to itself, the last one is the answer
    if (type === 'item.completed' && item.type === 'agent_message') return { lastMessage: item.text };
    if (type === 'turn.failed') return { failure: error.message };
  },
  modelArgs: ['debug', 'models'],
  readModels: (output) => JSON.parse(output).models.filter(m => m.visibility === 'list').map(m => m.slug),
  allowedModel: /^gpt-[\w.-]+$/,
  testedModel: 'gpt-6-luna',
  login: 'codex login',
  silenceMs: 120000,
};

// Runs the user's own unmodified Claude Code with their own login, which Anthropic's rules ask for:
// https://code.claude.com/docs/en/legal-and-compliance
agents.claude = {
  name: 'Claude Code',
  command: 'claude',
  args: [
    '-p', '--output-format', 'stream-json', '--verbose', '--include-partial-messages', '--effort', 'low',
    // Nothing personal, nothing saved
    '--restricted', '--setting-sources', '', '--disable-slash-commands', '--no-session-persistence',
    '--system-prompt', 'You are a tutor. Follow the rules in the message.',
    // No built-in tools, only the library search
    '--tools', '', '--strict-mcp-config', '--allowedTools', 'mcp__fastfrwd__search_library', '--permission-prompts', 'none',
  ],
  ask: askOnce,
  questionArgs: (model, url) => ['--model', model, '--mcp-config', JSON.stringify({ mcpServers: { fastfrwd: { type: 'http', url } } })],
  readEvent: ({ type, event, is_error: isError, result }) => {
    if (event?.content_block?.type === 'text') return { text: '\n\n' }; // a new paragraph after a search
    if (event?.delta?.type === 'text_delta') return { text: event.delta.text };
    if (type === 'result' && isError) return { failure: result || 'something went wrong. Try again.' };
  },
  modelArgs: ['--version'], // it cannot list its models
  readModels: () => ['haiku', 'sonnet', 'opus'],
  allowedModel: /^(haiku|sonnet|opus)$/, // not fable, which can bill extra credits without asking
  testedModel: 'haiku',
  login: 'claude auth login',
  silenceMs: 90000,
};

agents.antigravity = {
  name: 'Antigravity',
  command: 'agy',
  args: ['acp', '--disable-telemetry', '--agent', 'tutor'],
  ask: askOverAcp,
  modelArgs: ['models'],
  readModels: (output) => output.split('\n').map(line => line.split('\t')[0].trim()),
  allowedModel: /^gemini-[\w.-]+$/,
  testedModel: 'gemini-helium-low',
  login: 'agy acp --login',
  silenceMs: 90000,
  // Its own home folder keeps out the user's settings and rules. The login still works.
  env: (dir) => ({ HOME: join(dir, 'home'), USERPROFILE: join(dir, 'home') }),
  configPath: join('home', '.gemini', 'config', 'agents', 'tutor.md'),
  // Without the default components it has no file, command or web tools at all
  config: `---
name: tutor
description: Answers questions from the student's library
excludeDefaultComponents: true
mcpServers:
  - name: fastfrwd
---
You are a tutor. Follow the rules in the message.
To use search_library, call call_mcp_tool with ServerName "fastfrwd", ToolName "search_library" and Arguments {"question": "..."}.
Never write that something is not in the sources unless you searched for it with search_library in this turn, even if you already know the answer.
`,
  // If it ever ignores that file it gets every tool back, so anything else stops it
  tools: ['call_mcp_tool', 'manage_task', 'list_resources', 'read_resource'],
  // It asks before every call. Only the library search gets a yes.
  approves: ({ name, args }) => name === 'call_mcp_tool' && args?.ServerName === 'fastfrwd' && args.ToolName === 'search_library',
  notice: /^\s*⚠ (.+?)\s*$/, // its own warnings arrive as part of the answer
  history: ['conversations', 'brain'].map(name => join('home', '.gemini', 'antigravity-cli', name)),
};

// Library access for the question being answered: secret -> { passages, sourceIds }
export const openLibraries = new Map();
const connections = new Map();
export const runningAgents = new Set(); // every process we started

const folder = (id) => join(DATA_DIR, 'agents', id);

/**
 * Split "opencode:some/model" into the tool and the model. Null for anything unknown or not allowed.
 */
export function parseEngine(engine) {
  const [, id, model] = /^(\w+):(.+)$/.exec(engine) || [];
  return Object.hasOwn(agents, id) && agents[id].allowedModel.test(model) ? { id, model } : null;
}

function prepare(id) {
  const agent = agents[id];
  const work = join(folder(id), 'work'); // stays empty, so there is nothing to read
  fs.mkdirSync(work, { recursive: true });
  if (agent.config) {
    const configPath = join(folder(id), agent.configPath);
    fs.mkdirSync(join(configPath, '..'), { recursive: true });
    fs.writeFileSync(configPath, typeof agent.config === 'string' ? agent.config : JSON.stringify(agent.config, null, 2));
  }
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !isSecret(name))); // the keys are not theirs to use
  return { cwd: work, env: { ...env, ...agent.env?.(folder(id)) } };
}

function track(child) {
  runningAgents.add(child);
  child.on('close', () => runningAgents.delete(child));
}

function start(id, args) {
  const child = spawn(agents[id].command, args, { ...prepare(id), stdio: ['pipe', 'pipe', 'ignore'] });
  track(child);
  child.stdin.on('error', () => {}); // reported by the exit
  return child;
}

/**
 * Tools that are installed, with the models they offer.
 * Checked once, when the server starts. A newly installed tool shows up after a restart.
 */
let installed;
export function listAgents() {
  installed ??= findAgents();
  return installed;
}

async function findAgents() {
  const found = await Promise.all(Object.entries(agents).map(async ([id, agent]) => {
    try {
      const check = promisify(execFile)(agent.command, agent.modelArgs, { ...prepare(id), timeout: 20000 });
      track(check.child);
      const { stdout } = await check;
      const models = agent.readModels(stdout).filter(model => agent.allowedModel.test(model));
      // The page starts with the first one, so the one we tested goes first
      models.sort((a, b) => (b === agent.testedModel) - (a === agent.testedModel));
      return { id, name: agent.name, models };
    } catch {
      return null; // not installed
    }
  }));
  return found.filter(Boolean);
}

function connect(id) {
  if (connections.has(id)) return connections.get(id);

  const agent = agents[id];
  for (const path of agent.history || []) fs.rmSync(join(folder(id), path), { recursive: true, force: true }); // old chats, never read again
  const child = start(id, agent.args);
  const waiting = new Map(); // request id -> { resolve, reject }
  const listeners = new Map(); // session id -> called on every sign of life
  let nextId = 0;

  const send = (message) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  const close = (reason) => {
    // A late exit event must not remove the connection that replaced this one
    if (connections.get(id) === connection) connections.delete(id);
    child.kill();
    for (const { reject } of waiting.values()) reject(new Error(reason));
    waiting.clear();
  };

  child.on('error', () => close(`${agent.name} could not be started. Is it installed?`));
  child.on('exit', () => close(`${agent.name} stopped unexpectedly. Try again.`));

  createInterface({ input: child.stdout }).on('line', (line) => {
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      return; // log output
    }
    const { id: messageId, method, params, result, error } = message;

    if (!method) {
      const request = waiting.get(messageId);
      waiting.delete(messageId);
      if (error) request?.reject(toError(agent, error));
      else request?.resolve(result);
    } else if (method === 'session/update') {
      listeners.get(params.sessionId)?.(params.update);
    } else if (method === 'session/request_permission') {
      // Tools without "approves" have the library search allowed in their settings, so this is something else
      const kind = agent.approves?.(params.toolCall) ? 'allow_once' : 'reject_once';
      const choice = params.options?.find(option => option.kind === kind);
      send({ id: messageId, result: { outcome: choice ? { outcome: 'selected', optionId: choice.optionId } : { outcome: 'cancelled' } } });
    } else if (messageId !== undefined) {
      send({ id: messageId, error: { code: -32601, message: 'Not supported' } });
    }
  });

  const connection = {
    cwd: join(folder(id), 'work'),
    listeners,
    close,
    request: (method, params) => new Promise((resolve, reject) => {
      const requestId = ++nextId;
      waiting.set(requestId, { resolve, reject });
      send({ id: requestId, method, params });
    }),
  };
  connection.ready = connection.request('initialize', {
    protocolVersion: 1,
    clientCapabilities: {}, // no file or terminal access through us
    clientInfo: { name: 'fastfrwd', version: '1.0.0' },
  });
  connections.set(id, connection);
  return connection;
}

function toError(agent, { code, message }) {
  if (code === -32000) {
    return new Error(`${agent.name} needs a login for this model. Run "${agent.login}" in a terminal, or pick another model.`);
  }
  return new Error(`${agent.name}: ${message.replace(/^Internal error: /, '')}`);
}

function toPrompt(messages) {
  const text = (list) => list.map(m => m.content).join('\n\n');
  const chat = messages.filter(m => m.role !== 'system');
  const history = chat.slice(0, -1).map(m => `${m.role === 'user' ? 'Student' : 'You'}: ${m.content}`).join('\n\n');
  return [
    text(messages.filter(m => m.role === 'system')),
    'The passages above are only a first search. If they miss any topic in the question, you must call the search_library tool for that topic, with a full question, before you say it is not in the sources or answer from general knowledge. Tag what you take from its passages in the same way. Every other tool is blocked, so do not try to use one: no files, no commands, no web. Do not mention tools or searching, only write the answer. Write maths and arrows as plain text, the chat cannot show LaTeX.',
    history && `CHAT SO FAR:\n\n${history}`,
    `QUESTION:\n${chat.at(-1).content}`,
  ].filter(Boolean).join('\n\n---\n\n');
}

/**
 * Ask an AI tool and yield its answer piece by piece.
 * Passages it finds with the search tool are added to library.passages.
 */
export async function* askAgent({ id, model }, messages, library) {
  const secret = randomUUID();
  openLibraries.set(secret, library);
  try {
    const libraryUrl = `http://127.0.0.1:${process.env.PORT || 3001}/mcp/${secret}`;
    yield* agents[id].ask({ id, model, prompt: toPrompt(messages), libraryUrl });
  } finally {
    openLibraries.delete(secret);
  }
}

/**
 * Tools that run once per question, print their events as JSON lines and exit
 */
async function* askOnce({ id, model, prompt, libraryUrl }) {
  const agent = agents[id];
  const child = start(id, [...agent.args, ...agent.questionArgs(model, libraryUrl)]);
  const closed = new Promise((resolve) => { child.on('close', resolve); });
  let answered = false;
  let lastMessage;
  let failure;
  let problem = 'stopped unexpectedly. Try again.';
  child.on('error', () => { problem = 'could not be started. Is it installed?'; });
  const silence = setTimeout(() => {
    problem = 'did not answer. Try again or pick another model.';
    child.kill();
  }, agent.silenceMs);

  try {
    child.stdin.end(prompt);
    for await (const line of createInterface({ input: child.stdout })) {
      silence.refresh();
      let event;
      try {
        event = JSON.parse(line);
      } catch {
        continue; // log output
      }
      const found = agent.readEvent(event) || {};
      lastMessage = found.lastMessage || lastMessage;
      failure = found.failure || failure;
      if (found.text && (answered || found.text.trim())) {
        answered = true;
        yield found.text;
      }
    }
    await closed;
  } finally {
    clearTimeout(silence);
    child.kill(); // also when nobody waits for the answer any more
  }

  if (lastMessage) yield lastMessage;
  else if (/\b401\b|log ?in|unauthorized/i.test(failure)) throw new Error(`${agent.name} needs a login. Run "${agent.login}" in a terminal.`);
  else if (failure) throw new Error(`${agent.name}: ${failure}`);
  else if (!answered) throw new Error(`${agent.name} ${problem}`);
}

/**
 * Tools that speak ACP, the Agent Client Protocol, stay running between questions
 */
async function* askOverAcp({ id, model, prompt, libraryUrl }) {
  const agent = agents[id];
  const connection = connect(id);
  const pieces = [];
  let notice;
  let answered = false;
  let wake = () => {};
  let silence;
  const orSilence = (promise) => Promise.race([promise, new Promise((resolve, reject) => {
    silence = setTimeout(() => {
      reject(new Error(`${agent.name} did not answer. Try again or pick another model.`));
      connection.close(`${agent.name} was restarted.`);
    }, agent.silenceMs);
  })]).finally(() => clearTimeout(silence));

  let sessionId;
  try {
    await orSilence(connection.ready);
    ({ sessionId } = await orSilence(connection.request('session/new', {
      cwd: connection.cwd,
      mcpServers: [{ type: 'http', name: 'fastfrwd', url: libraryUrl, headers: [] }],
    })));
    await orSilence(connection.request('session/set_config_option', { sessionId, configId: 'model', value: model }));

    connection.listeners.set(sessionId, (update) => {
      if (update.sessionUpdate === 'tool_call' && agent.tools && !agent.tools.includes(update.name)) {
        connection.listeners.delete(sessionId);
        connection.close(`${agent.name} tried to use ${update.name}, so it was stopped.`);
      }
      const text = update.sessionUpdate === 'agent_message_chunk' && update.content.text;
      const warning = text && agent.notice?.exec(text)?.[1];
      if (warning) notice = warning;
      else if (text) pieces.push(text);
      wake();
    });

    let finished = false;
    let failure;
    const send = (text) => connection.request('session/prompt', { sessionId, prompt: [{ type: 'text', text }] });
    send(prompt)
      // Refusing a blocked tool ends the turn, so ask once more for the answer itself
      .then(({ stopReason }) => stopReason === 'cancelled' && send('That tool is blocked. Answer the question now, using only the passages and search_library.'))
      .catch((err) => { failure = err; })
      .finally(() => { finished = true; wake(); });

    while (!finished || pieces.length > 0) {
      if (pieces.length > 0) {
        answered = true;
        yield pieces.shift();
      } else await orSilence(new Promise((resolve) => { wake = resolve; }));
    }
    if (failure) throw failure;
    if (notice && !answered) throw new Error(`${agent.name}: ${notice}`);
  } finally {
    connection.listeners.delete(sessionId);
  }
}

export function stopAgents() {
  for (const connection of [...connections.values()]) connection.close('FastFrwd is closing.');
  for (const child of runningAgents) child.kill();
}
process.on('exit', stopAgents);
