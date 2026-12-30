/**
 * AI tools installed on this computer, used to write answers with the user's own login.
 * They run in the background and are spoken to over ACP, the Agent Client Protocol.
 */

import { spawn, execFile } from 'child_process';
import { createInterface } from 'readline';
import { randomUUID } from 'crypto';
import { promisify } from 'util';
import { join } from 'path';
import fs from 'fs';
import { DATA_DIR } from './dataDir.js';

// Adding a tool: how to start it over ACP, how to list its models,
// and settings that let it use nothing but the library search
export const agents = {
  opencode: {
    name: 'OpenCode',
    command: 'opencode',
    args: ['acp'],
    modelArgs: ['models', '--standalone'], // the shared background server does not see our settings
    allowedModel: /^opencode\/\S*free\S*$/, // free models from OpenCode itself, nothing that can cost money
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

// Library access for the question being answered: secret -> { passages, sourceId }
export const openLibraries = new Map();
const connections = new Map();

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
  const configPath = join(folder(id), agent.configPath);
  fs.mkdirSync(work, { recursive: true });
  fs.mkdirSync(join(configPath, '..'), { recursive: true });
  fs.writeFileSync(configPath, JSON.stringify(agent.config, null, 2));
  return { cwd: work, env: { ...process.env, ...agent.env(folder(id)) } };
}

/**
 * Tools that are installed, with the models they offer
 */
export async function listAgents() {
  const found = await Promise.all(Object.entries(agents).map(async ([id, agent]) => {
    try {
      const { stdout } = await promisify(execFile)(agent.command, agent.modelArgs, { ...prepare(id), timeout: 20000 });
      return { id, name: agent.name, models: stdout.split('\n').map(line => line.trim()).filter(line => agent.allowedModel.test(line)) };
    } catch {
      return null; // not installed
    }
  }));
  return found.filter(Boolean);
}

function connect(id) {
  if (connections.has(id)) return connections.get(id);

  const agent = agents[id];
  const options = prepare(id);
  const child = spawn(agent.command, agent.args, { ...options, stdio: ['pipe', 'pipe', 'ignore'] });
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
  child.stdin.on('error', () => {}); // reported by exit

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
      // The library search is allowed in the settings, so this is always something else
      const refuse = params.options?.find(option => option.kind === 'reject_once');
      send({ id: messageId, result: { outcome: refuse ? { outcome: 'selected', optionId: refuse.optionId } : { outcome: 'cancelled' } } });
    } else if (messageId !== undefined) {
      send({ id: messageId, error: { code: -32601, message: 'Not supported' } });
    }
  });

  const connection = {
    cwd: options.cwd,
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
    'If the passages above do not cover the question, call the search_library tool with a full question to find more. Tag what you take from its passages in the same way. Every other tool is blocked, so do not try to use one: no files, no commands, no web. Do not mention tools or searching, only write the answer.',
    history && `CHAT SO FAR:\n\n${history}`,
    `QUESTION:\n${chat.at(-1).content}`,
  ].filter(Boolean).join('\n\n---\n\n');
}

/**
 * Ask an AI tool and yield its answer piece by piece.
 * Passages it finds with the search tool are added to library.passages.
 */
export async function* askAgent({ id, model }, messages, library) {
  const agent = agents[id];
  const connection = connect(id);
  const secret = randomUUID();
  const pieces = [];
  let wake = () => {};
  let silence;
  const orSilence = (promise) => Promise.race([promise, new Promise((resolve, reject) => {
    silence = setTimeout(() => {
      reject(new Error(`${agent.name} did not answer. Try again or pick another model.`));
      connection.close(`${agent.name} was restarted.`);
    }, agent.silenceMs);
  })]).finally(() => clearTimeout(silence));

  openLibraries.set(secret, library);
  let sessionId;
  try {
    await orSilence(connection.ready);
    ({ sessionId } = await orSilence(connection.request('session/new', {
      cwd: connection.cwd,
      mcpServers: [{ type: 'http', name: 'fastfrwd', url: `http://127.0.0.1:${process.env.PORT || 3001}/mcp/${secret}`, headers: [] }],
    })));
    await orSilence(connection.request('session/set_config_option', { sessionId, configId: 'model', value: model }));

    connection.listeners.set(sessionId, (update) => {
      if (update.sessionUpdate === 'agent_message_chunk' && update.content.text) pieces.push(update.content.text);
      wake();
    });

    let finished = false;
    let failure;
    const prompt = (text) => connection.request('session/prompt', { sessionId, prompt: [{ type: 'text', text }] });
    prompt(toPrompt(messages))
      // Refusing a blocked tool ends the turn, so ask once more for the answer itself
      .then(({ stopReason }) => stopReason === 'cancelled' && prompt('That tool is blocked. Answer the question now, using only the passages and search_library.'))
      .catch((err) => { failure = err; })
      .finally(() => { finished = true; wake(); });

    while (!finished || pieces.length > 0) {
      if (pieces.length > 0) yield pieces.shift();
      else await orSilence(new Promise((resolve) => { wake = resolve; }));
    }
    if (failure) throw failure;
  } finally {
    connection.listeners.delete(sessionId);
    openLibraries.delete(secret);
  }
}

export function stopAgents() {
  for (const connection of [...connections.values()]) connection.close('FastFrwd is closing.');
}
process.on('exit', stopAgents);
