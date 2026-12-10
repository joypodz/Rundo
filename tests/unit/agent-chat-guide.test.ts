import {expect,it} from 'vitest';
import {agentChatHtml,runtimeChatSurface} from '../../apps/web/src/chat/assets.ts';
import {answerRundoQuestion} from '../../apps/web/src/chat/guide.ts';

const counts={total:4,pending:1,running:2,succeeded:1,other:0};

it('answers and follows up on the current Web task snapshot without guessing global status',()=>{
  const first=answerRundoQuestion('后台任务进度如何？',undefined,counts);
  expect(first.topic).toBe('status');
  expect(first.answer).toContain('共 4 项');
  const followup=answerRundoQuestion('那还有几个在跑？',first.topic,counts);
  expect(followup.answer).toContain('其中有 2 项');
  expect(answerRundoQuestion('那已经完成几个？',followup.topic,counts).answer).toContain('其中已完成 1 项');
});

it('does not treat unrecognized questions or instructions as task submission or claim to use a model',()=>{
  expect(answerRundoQuestion('为什么每次发送要批准？',undefined,counts).answer).toContain('只有明确点「交给 Agent」');
  expect(answerRundoQuestion('替我修改代码',undefined,counts).answer).toContain('尚未连接通用对话模型');
  expect(answerRundoQuestion('替我修改代码',undefined,counts).answer).toContain('没有建任务');
  expect(answerRundoQuestion('帮我取消后台任务',undefined,counts).answer).toContain('问答不会停止任务');
});

it('distinguishes local question mode before input and only offers a draft for unhandled messages',()=>{
  const html=agentChatHtml(runtimeChatSurface);
  expect(html).toContain('Enter 本机问答');
  expect(html).toContain('不调用 Agent');
  expect(html).toContain('等你批准后执行');
  expect(answerRundoQuestion('把这段文字翻译成英文',undefined,counts).topic).toBeUndefined();
  expect(answerRundoQuestion('怎么用？',undefined,counts).topic).toBe('guide');
});
