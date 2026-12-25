import { describe, expect, it } from 'vitest';
import { ordinaryChatMessageId, type ChatMessage, type SendChatMessageRequest } from '@orkeva/shared';
import { readOrdinaryReceipt } from './ordinary-send';

const submissionId = 'a'.repeat(32);
const wire: SendChatMessageRequest & { submissionId: string } = {
  content: ' Exact prompt ', submissionId, expectedTaskCreatedAt: 11,
  attachments: [{ kind: 'file', label: 'draft.txt', value: 'draft.txt', content: 'synthetic bytes' }],
};
const scope = { taskId: 'task', createdAt: 11, projectId: 'project', visit: 2, revision: 9, priorIds: ['older-user', 'older-assistant'] };
const message = (role: 'user' | 'assistant', id = ordinaryChatMessageId(submissionId, role)): ChatMessage => ({
  id, taskId: scope.taskId, role, content: role === 'user' ? 'Exact prompt' : 'Synthetic reply',
  attachments: role === 'user' ? wire.attachments : [], toolSteps: [], actionCards: [], eventKind: 'message', createdAt: 12,
});
const pair = () => ({ userMessage: message('user'), assistantMessage: message('assistant') });

describe('ordinary send receipts', () => {
  it('accepts the exact correlated pair and a legitimate new legacy pair, neither requiring a history snapshot', () => {
    expect(readOrdinaryReceipt(scope, wire, pair())).toEqual(pair());
    const legacy = {userMessage: message('user','legacy-user'), assistantMessage: message('assistant','legacy-assistant')};
    expect(readOrdinaryReceipt(scope, wire, legacy)).toEqual(legacy);
  });
  it('rejects a transport ACK, missing messages, previous message IDs, other submissions, tasks, roles, text or attachments', () => {
    const cases = [
      {ok:true}, {}, {userMessage: {}, assistantMessage: {}},
      {...pair(), userMessage: message('user','older-user')},
      {...pair(), userMessage: message('user',ordinaryChatMessageId('b'.repeat(32),'user'))},
      {...pair(), assistantMessage: {...message('assistant'),taskId:'foreign'}},
      {...pair(), userMessage: {...message('user'),role:'assistant'}},
      {...pair(), userMessage: {...message('user'),content:'Same but different'}},
      {...pair(), userMessage: {...message('user'),attachments:[]}},
      {...pair(), userMessage: {...message('user'),attachments:[{...wire.attachments[0]!,content:'wrong bytes'}]}},
      {...pair(), assistantMessage: {...message('assistant'),id:message('user').id}},
      {...pair(), assistantMessage: {...message('assistant'),toolSteps:undefined}},
    ];
    for (const item of cases) expect(readOrdinaryReceipt(scope, wire, item)).toBeUndefined();
  });
});
