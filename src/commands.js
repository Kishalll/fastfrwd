// Used by the page and the server

// The ones with a short text are also buttons in a new chat
export const COMMANDS = [
  { name: 'summarize', note: 'The main ideas, each with its minute', short: 'Get the main ideas' },
  { name: 'quiz', note: 'Questions with answer buttons, one at a time', short: 'Test yourself' },
  { name: 'diagram', note: 'Draws how something works, step by step', short: 'See how it works' },
  { name: 'find', note: 'Every minute where something is said' },
];

/**
 * "/quiz bottleneck" is the command quiz with the topic bottleneck. Null for a normal question.
 */
export function parseCommand(message) {
  const [, name, topic = ''] = /^\/(\w+)(?:\s+([^]*))?$/.exec(message.trim()) || [];
  const command = COMMANDS.find((c) => c.name === name?.toLowerCase());
  return command ? { name: command.name, topic: topic.trim() } : null;
}
