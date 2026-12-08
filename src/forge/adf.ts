// Pure helpers for Atlassian Document Format, kept apart from @forge/api so the tests can load them.
// Plain text from Atlassian Document Format: an email that reached Jira Service Management, or a
// description typed by hand. Blocks end with a new line; mentions and links keep their text.
const BLOCKS = new Set(['paragraph', 'heading', 'listItem', 'codeBlock', 'blockquote', 'tableRow']);
export const adfText = (node: any): string => {
  if (!node || typeof node !== 'object') return '';
  if (node.type === 'text') return String(node.text ?? '');
  if (node.type === 'hardBreak') return '\n';
  if (node.type === 'mention') return String(node.attrs?.text ?? '');
  if (node.type === 'inlineCard') return String(node.attrs?.url ?? '');
  const inner = (Array.isArray(node.content) ? node.content : []).map(adfText).join('');
  return BLOCKS.has(node.type) ? `${inner}\n` : inner;
};
