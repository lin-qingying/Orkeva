import { EventEmitter } from 'node:events';
import { expect, it, vi } from 'vitest';
import { WsServerEventSchema } from '@orkeva/shared';
import type { WebSocketServer } from 'ws';
import { WsHub } from './hub.js';

it('reconciles each actual subscription/reconnect privately with a scoped chat snapshot', () => {
  const hub = new WsHub();
  const turn = { chatTurnId: 'a'.repeat(32), phase: 'running' as const };
  const activity = { taskId: 'a', taskCreatedAt: 10, epoch: 'f'.repeat(32), revision: 2, turn, endedTurnId: null };
  const read = vi.fn((id:string) => id === 'a' ? activity : null);
  hub.setChatActivityReader(read);
  const server = new EventEmitter();
  hub.attach(server as unknown as WebSocketServer);
  const socket = () => Object.assign(new EventEmitter(), { readyState: 1, send: vi.fn(), terminate: vi.fn() });
  const a = socket(), b = socket();
  server.emit('connection', a); server.emit('connection', b);
  a.emit('message', JSON.stringify({ type:'subscribe', taskId:'a' }));
  expect(read).toHaveBeenCalledWith('a');
  expect(WsServerEventSchema.parse(JSON.parse(a.send.mock.calls[0]![0]))).toMatchObject({type:'chat.activity',taskId:'a',chatActivity:activity});
  expect(b.send).not.toHaveBeenCalled();
  b.emit('message', JSON.stringify({ type:'subscribe', taskId:'b' }));
  expect(b.send).not.toHaveBeenCalled();
  a.emit('message',JSON.stringify({type:'subscribe',taskId:null}));
  expect(a.send).toHaveBeenCalledTimes(1);
  b.emit('message',JSON.stringify({type:'subscribe',taskId:'a'}));
  expect(b.send).toHaveBeenCalledTimes(1);
  expect(a.send).toHaveBeenCalledTimes(1);
});
