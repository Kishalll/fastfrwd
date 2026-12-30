// Stands in for `claude -p --output-format stream-json`: reads the prompt from stdin, prints events, exits.
import { text } from 'node:stream/consumers';

const print = (event) => console.log(JSON.stringify(event));
const args = process.argv.slice(2);
const option = (name) => args[args.indexOf(name) + 1];
const say = (...chunks) => {
  print({ type: 'stream_event', event: { type: 'content_block_start', content_block: { type: 'text' } } });
  for (const chunk of chunks) print({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: chunk } } });
};
const prompt = await text(process.stdin);
const question = prompt.slice(prompt.lastIndexOf('QUESTION:'));

print({ type: 'system', subtype: 'init' });
if (question.includes('limit')) {
  print({ type: 'result', subtype: 'success', is_error: true, result: "You've hit your weekly limit" });
  process.exit(1);
}
if (question.includes('hang')) await new Promise((resolve) => { setTimeout(resolve, 60000); });
if (question.includes('locked')) {
  say(JSON.stringify([option('--tools'), option('--allowedTools'), args.includes('--restricted'), args.includes('--strict-mcp-config')]));
} else if (question.includes('dig')) {
  say('One moment.');
  const res = await fetch(JSON.parse(option('--mcp-config')).mcpServers.fastfrwd.url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'search_library', arguments: { question: 'loops' } } }),
  });
  say(`Found ${(await res.json()).result.content[0].text.match(/\[S\d+\]/g).at(-1)}`);
} else {
  say('Hello ', `from ${option('--model')} [S1]`);
}
print({ type: 'result', subtype: 'success', is_error: false, result: 'the whole answer again' });
