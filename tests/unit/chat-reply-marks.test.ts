import {expect,it} from 'vitest';
import {replyMarks} from '../../apps/web/src/chat/reply-marks.ts';

it('recognizes a bounded set of inert decorations and keeps exact UTF-16 offsets across CRLF',()=>{
  const text='## 标题🌙\r\n**强调** 和 `行内`\r\n```ts\r\nlet a = "**保留**";\r\n```\r\n结尾';
  const marks=replyMarks(text);
  expect(marks.map(m=>[m.kind,text.slice(m.start,m.end)])).toEqual([
    ['title','标题🌙'],['bold','强调'],['code','行内'],['block','let a = "**保留**";']
  ]);
  expect(marks.at(-1)?.language).toBe('ts');
  expect(text.slice(marks[3]!.from,marks[3]!.to)).toBe('```ts\r\nlet a = "**保留**";\r\n```');
  expect(replyMarks('~~~\nabc\n~~~')[0]?.kind).toBe('block');
});

it('keeps complex, unclosed, oversized, escaped and untrusted constructs as literal text',()=>{
  for(const text of ['<img src=x> [click](data:text/html,...)', '\\`literal` \\**literal**',
    '**ok**\n```html\nunfinished','```html"onload="\n<b>\n```','```\n\n```',
    '~~~ts\nconst a\n```','**a** '.repeat(161),'```a\nx\n```\n'.repeat(17),
    '## a\n'+'x'.repeat(32000),'## a\n'+'x\n'.repeat(768)
  ])expect(replyMarks(text)).toEqual([]);
});
