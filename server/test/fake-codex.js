// Stands in for `codex exec --json`: reads the prompt from stdin, prints events, exits.
import { text } from 'node:stream/consumers';

const print = (event) => console.log(JSON.stringify(event));
const say = (message) => print({ type: 'item.completed', item: { type: 'agent_message', text: message } });
const args = process.argv.slice(2);
const prompt = await text(process.stdin);
const question = prompt.slice(prompt.lastIndexOf('QUESTION:'));

print({ type: 'turn.started' });
if (question.includes('limit')) {
  print({ type: 'turn.failed', error: { message: "You've hit your usage limit." } });
  process.exit(1);
}
if (question.includes('hang')) await new Promise((resolve) => { setTimeout(resolve, 60000); });
if (question.includes('key')) {
  say(`key ${process.env.NVIDIA_API_KEY || process.env.FASTFRWD_OPENAI_KEY || 'hidden'}`);
} else if (question.includes('dig')) {
  const url = JSON.parse(args.find((a) => a.startsWith('mcp_servers.fastfrwd.url=')).split('=')[1]);
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'search_library', arguments: { question: 'loops' } } }),
  });
  say('Let me look that up.');
  say(`Found ${(await res.json()).result.content[0].text.match(/\[S\d+\]/g).at(-1)}`);
} else {
  say(`Hello from ${args[args.indexOf('--model') + 1]} [S1]`);
}
print({ type: 'turn.completed' });
