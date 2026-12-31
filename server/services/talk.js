/**
 * A command gets the whole message, and the AI decides what is meant. When the sources
 * have nothing for it, the AI answers in its own words instead of with a quiz or diagram.
 */

export const talkInstead = (wanted, example) => `If the sources do not cover what the student asks for, do not make ${wanted}. Talk to them instead, in two to four short sentences, the way you would in a conversation: say their sources do not cover it, say in one sentence what it is if you know, as your own knowledge, and suggest two or three things their sources do explain. Write those as commands of the form ${example}, with a short topic in natural words in place of the dots, each on a line of its own with nothing else on it. There are no other commands. No headings, lists, tags or apology, do not explain how to type it, and never say "passages".`;

// A quiz or diagram is JSON, so without a brace it is meant for the student
export const isTalk = (text) => text.trim() !== '' && !text.includes('{');
