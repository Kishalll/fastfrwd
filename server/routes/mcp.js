/**
 * Library search for the AI tool that is answering a question, over MCP.
 * The address holds a secret that only works until the answer is finished.
 */

import { Router } from 'express';
import { findPassages, describePassage } from '../services/ragEngine.js';
import { openLibraries } from '../services/agents.js';

const router = Router();

const SEARCH_TOOL = {
  name: 'search_library',
  description: "Search the student's videos and files. Returns the passages that best match, each with a tag to cite.",
  inputSchema: {
    type: 'object',
    properties: { question: { type: 'string', description: 'A full question that names its topic' } },
    required: ['question'],
  },
};

async function searchLibrary(library, question) {
  const found = await findPassages(question, undefined, library.sourceIds);
  return found.map((passage) => {
    // Keep the numbers of passages the tool has already seen
    let index = library.passages.findIndex(p => p.id === passage.id);
    if (index === -1) index = library.passages.push(passage) - 1;
    return describePassage(passage, index + 1);
  }).join('\n\n---\n\n') || 'Nothing found.';
}

const handlers = {
  initialize: ({ protocolVersion }) => ({
    protocolVersion,
    capabilities: { tools: {} },
    serverInfo: { name: 'fastfrwd', version: '1.0.0' },
  }),
  ping: () => ({}),
  'tools/list': () => ({ tools: [SEARCH_TOOL] }),
  'tools/call': async ({ name, arguments: args }, library) => {
    const question = args?.question;
    if (name !== SEARCH_TOOL.name || typeof question !== 'string' || !question.trim()) {
      return { content: [{ type: 'text', text: 'Call search_library with a question.' }], isError: true };
    }
    return { content: [{ type: 'text', text: await searchLibrary(library, question) }] };
  },
};

router.post('/:secret', async (req, res) => {
  const library = openLibraries.get(req.params.secret);
  if (!library) return res.status(404).json({ error: 'No question is being answered here' });

  const { id, method, params } = req.body;
  if (id === undefined) return res.status(202).end(); // a notification needs no reply
  if (!Object.hasOwn(handlers, method)) {
    return res.json({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } });
  }
  try {
    res.json({ jsonrpc: '2.0', id, result: await handlers[method](params, library) });
  } catch (err) {
    res.json({ jsonrpc: '2.0', id, error: { code: -32603, message: err.message } });
  }
});

export default router;
