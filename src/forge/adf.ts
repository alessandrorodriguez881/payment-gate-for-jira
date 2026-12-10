// Pure helpers for Atlassian Document Format, kept apart from @forge/api so the tests can load them.
import type { Note } from './issue-notes';

// A note as Atlassian Document Format: text, and a person's account as a mention.
export const noteDoc = (note: Note) => ({
  type: 'doc', version: 1,
  content: note.map((para) => ({
    type: 'paragraph',
    content: para.filter((p) => p !== '').map((p) => (typeof p === 'string' ? { type: 'text', text: p } : { type: 'mention', attrs: { id: p.mention } })),
  })),
});

/**
 * The app's comment, internal in Jira Service Management (fresh-eyes review, 10-dec). Without this
 * property JSM makes a comment sent through the REST API public and emails it to the reporter: a
 * fraudster who wrote to the service desk would get the warning signs and the checks still missing.
 * Other projects keep the property and ignore it.
 */
export const commentBody = (note: Note) => ({
  body: noteDoc(note),
  properties: [{ key: 'sd.public.comment', value: { internal: true } }],
});

export type Transition = { id: string; name: string; to?: { statusCategory?: { key?: string } } };
// Never a cancel, a decline or a duplicate (in JSM the first transition into a done status can be
// "Cancel request"), in the languages a Jira site is often set to.
const NEGATIVE = /cancel|annul|anul|abbrech|stornier|declin|rechaz|rifiut|refus|ablehn|reject|won.?t|duplicate|duplicad|obsolete/i;
const FINISHED = /resolve|resuel|risolt|résolu|complet|close|cerrad|chius|ferm|done|hecho|erledigt|fertig|terminad|finish|finaliz|abgeschlossen/i;
/**
 * Where a finished change goes: "Done" if the workflow has it, else a transition into a done status
 * named like resolve, complete or close (also "Hecho", "Erledigt"…), else the only one into a done
 * status that is not a cancel (second review, 10-dec). With none, the issue stays where it is.
 */
export function pickDoneTransition(transitions: Transition[] | undefined): Transition | undefined {
  const done = (transitions ?? []).filter((t) => t.to?.statusCategory?.key === 'done' && !NEGATIVE.test(t.name));
  return done.find((t) => /^\s*done\s*$/i.test(t.name))
    ?? done.find((t) => FINISHED.test(t.name))
    ?? (done.length === 1 ? done[0] : undefined);
}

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
