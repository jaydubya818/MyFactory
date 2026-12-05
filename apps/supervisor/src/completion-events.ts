/**
 * The protected paid completion may only produce text: an agent message or reasoning.
 * Codex also emits one non-fatal diagnostic `error` item when its bundled model catalog lacks the pinned model id
 * ("Model metadata for `<model>` not found. Defaulting to fallback metadata…"). That item is not a tool call and
 * changes nothing, so it is tolerated. Every other item type (commands, file changes, tool calls, other errors) still refuses.
 */
const MODEL_METADATA_DIAGNOSTIC = /^Model metadata for `[^`\n]{1,200}` not found\. /;

export function assertCompletionEvent(item: { type?: string; message?: unknown } | undefined): void {
  if (!item || item.type === 'agent_message' || item.type === 'reasoning') return;
  if (item.type === 'error' && typeof item.message === 'string' && MODEL_METADATA_DIAGNOSTIC.test(item.message)) return;
  throw Error('Completion tools are not permitted');
}
