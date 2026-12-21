import { expect, it } from 'vitest';
import { _getLastUserMsg, _extractAssistantMsg, _parseLiveContent } from '@/lib/conversationPreview';

it('selects the latest user or tool message', () => {
  const tool = { role: 'tool', content: 'result' };
  expect(_getLastUserMsg([{ role: 'user' }, tool, { role: 'assistant' }])).toBe(tool);
});

it('separates live reasoning from final text', () => {
  expect(_parseLiveContent('<thinking>\n思考\n</thinking>\n\n回答'))
    .toEqual({ thinking: '思考', text: '回答' });
  expect(_parseLiveContent('回答')).toEqual({ thinking: null, text: '回答' });
});

it('renders Anthropic thinking, text and fragmented tool arguments', () => {
  const events = [
    { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'plan' } },
    { type: 'content_block_delta', delta: { type: 'text_delta', text: 'answer' } },
    { type: 'content_block_start', index: 2, content_block: { type: 'tool_use', name: 'calc', id: 't' } },
    ...['{"a":', '1}'].map(partial_json => ({ type: 'content_block_delta', index: 2,
      delta: { type: 'input_json_delta', partial_json } })),
  ];
  const stream = events.map(e => 'event: ' + e.type + '\ndata: ' + JSON.stringify(e) + '\n\n').join('');
  expect(_extractAssistantMsg(stream)).toEqual({ thinking: 'plan', content: 'answer',
    tool_calls: [{ id: 't', function: { name: 'calc', arguments: '{"a":1}' } }] });
});

it('preserves OpenAI reasoning in both JSON and SSE', () => {
  const message = { reasoning_content: 'plan', content: 'answer' };
  const json = _extractAssistantMsg({ choices: [{ message }] });
  expect(json).toMatchObject({ thinking: 'plan', content: 'answer' });
  expect(_extractAssistantMsg('data: ' + JSON.stringify({ choices: [{ delta: message }] }))).toEqual(json);
});
