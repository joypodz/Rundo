import {expect,it} from 'vitest';
import {agentChatHtml,runtimeChatSurface} from '../../apps/web/src/chat/assets.ts';
import {answerRundoLookup,rundoLookup,type ChatTopic} from '../../apps/web/src/chat/guide.ts';

const counts={total:4,pending:1,running:2,succeeded:1,other:0};
function answer(text:string,topic?:ChatTopic){
  const result=rundoLookup(text,topic);
  if(!result)throw Error('Expected a local lookup');
  return answerRundoLookup(result,counts);
}

it('answers and follows up on the current Web task snapshot without guessing global status',()=>{
  const first=answer('后台任务进度如何？');
  expect(first.topic).toBe('status');
  expect(first.answer).toContain('共 4 项');
  const followup=answer('那还有几个在跑？',first.topic);
  expect(followup.answer).toContain('其中有 2 项');
  expect(answer('那已经完成几个？',followup.topic).answer).toContain('其中已完成 1 项');
  expect(answer('其中几个待批准？',followup.topic).answer).toContain('其中有 1 项尚未批准');
  expect(answer('/status')).toEqual(first);
  expect(answer('最近有几个任务？')).toEqual(first);
  expect(answer('现在有几个任务在跑？')).toEqual(first);
});

it('keeps help, explicit local commands and typed decisions free of task effects',()=>{
  const approval=answer('为什么每次发送要批准？');
  expect(approval.answer).toContain('点击「批准执行」后');
  expect(approval.answer).toContain('帮我审批');
  expect(approval.answer).toContain('完全审批');
  expect(answer('/help 替我修改代码').answer).toContain('没有建任务');
  expect(answer('/help '+'审批'.repeat(2000)).topic).toBeUndefined();
  expect(answer('/run 改一下').answer).toContain('未识别此命令');
  expect(answer('/status 修改代码').answer).toContain('未识别此命令');
  expect(answer('帮我取消后台任务').answer).toContain('问答不会停止任务');
  expect(answer('批准').answer).toContain('不会授权');
  expect(answer('拒绝').answer).toContain('不会授权');
  expect(answer('怎么用？')).toEqual(answer('/help'));
});

it('does not silently consume goals, paths or compound messages mentioning local commands',()=>{
  for(const text of [
    '请整理这周的项目进展。','给状态按钮增加提示','那已经完成几个？帮我写到周报。','帮我查后台任务进度，再发我邮件',
    '进度\n修改测试','批准后更新审批文档','把这段文字翻译成英文','/Users/example/test.md 审查这份文档',
    '钉钉有哪些待办？整理出来发邮件','查看钉钉消息并列出风险','钉钉群消息自动去重','修复钉钉状态栏','/Users/example/notes.md',
    '请检查 /status 是否正确','这周进度如何？','你好，帮我阅读当前目录','审批'.repeat(99)
  ])expect(rundoLookup(text,'status'),text).toBeUndefined();
  expect(rundoLookup('那还有几个在跑？')).toBeUndefined();
});

it('offers one default submit action with a clear storage and approval boundary',()=>{
  const html=agentChatHtml(runtimeChatSurface);
  expect(html).toContain('Enter 发送给 Rundo');
  expect(html).toContain('不调用 Agent');
  expect(html).toContain('新请求会保存在 Rundo，执行前由你确认');
  expect(html).toContain('默认等你批准后执行');
  expect(html).toContain('id="chat-confirm-first" aria-pressed="true"');
  expect(html).toContain('id="chat-approve-on-send" aria-pressed="false"');
  expect(html).toContain('id="chat-full-access" aria-pressed="false"');
  expect(html).not.toMatch(/逐条确认|发送即批准/);
  expect(html).not.toMatch(/chat-(agent-mode|local-mode|delegate|model-mode)/);
  expect(html.split('<form id="chat-form"')[1]?.split('</form>')[0]?.match(/type="submit"/g)).toHaveLength(1);
});

it('resolves only explicit inbox, channel and task-state questions to local actions',()=>{
  for(const text of ['钉钉有哪些待办？','查看钉钉任务','钉钉上有几个任务？','DingTalk 状态'])expect(rundoLookup(text)).toBe('dingtalk');
  expect(rundoLookup('/inbox')).toBe('channels');
  expect(rundoLookup('看看飞书有哪些任务？')).toBe('feishu');
  expect(rundoLookup('Telegram 进度')).toBe('telegram');
  expect(rundoLookup('Slack 的待办')).toBe('slack');
  expect(rundoLookup('帮忙做一个 Slack 的待办组件')).toBeUndefined();
  expect(rundoLookup('有哪些任务需要我批准？')).toBe('pending');
  expect(rundoLookup('哪些任务在运行？')).toBe('running');
  expect(rundoLookup('你好')).toBe('hello');
});
