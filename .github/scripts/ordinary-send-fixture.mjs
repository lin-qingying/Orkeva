/** Synthetic ordinary server contract: a complete user/assistant pair, two
 * committed append revisions, with histories isolated by task incarnation. */
export function syntheticOrdinaryPair(taskId, body, ordinal, reply = 'Synthetic acknowledgement') {
  const id = role => body.submissionId ? 'msg_send_' + body.submissionId + '_' + role : 'msg_fixture_' + ordinal + '_' + role;
  const message = (role, content, attachments) => ({ id: id(role), taskId, role, content, eventKind: 'message',
    attachments, toolSteps: [], actionCards: [], createdAt: 1000 + ordinal });
  return { userMessage: message('user', body.content.trim(), body.attachments ?? []), assistantMessage: message('assistant', reply, []) };
}
export function syntheticChatHistories() {
  const records = new Map();
  const key = task => JSON.stringify([task.id, task.createdAt]);
  const read = task => records.get(key(task)) ?? { messages: [], revision: 0 };
  return { read, append(task, messages) {
    const previous = read(task);
    const next = { messages: [...previous.messages, ...messages], revision: previous.revision + messages.length };
    records.set(key(task), next); return next;
  } };
}
