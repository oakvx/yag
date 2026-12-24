#!/usr/bin/env python3
"""Adapter tests against response shapes captured from real local runtimes.

Every reply below mirrors something Ollama 0.40 or llama.cpp returned for a
small reasoning model. The generic mocks in integration.py never emit reasoning
text, final usage chunks or runtime-specific error bodies, so adapters could
pass there and still fail against an actual model.
"""
import json
import unittest
import integration as base

PIXEL = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='


def tool(arguments, name='read', index=0, call='call_1'):
    return {'index': index, 'id': call, 'type': 'function',
            'function': {'name': name, 'arguments': arguments}}


# model -> list of (delta, finish_reason)
STREAMS = {
    'ollama-thinking': [({'role': 'assistant', 'content': '', 'reasoning': 'Let me '}, None),
                        ({'role': 'assistant', 'content': '', 'reasoning': 'think.'}, None),
                        ({'role': 'assistant', 'content': 'Answer'}, None),
                        ({'role': 'assistant', 'content': ''}, 'stop')],
    'llamacpp-thinking': [({'role': 'assistant', 'content': None}, None),
                          ({'reasoning_content': 'Let me '}, None),
                          ({'reasoning_content': 'think.'}, None),
                          ({'content': 'Answer'}, None), ({}, 'stop')],
    'empty-arguments': [({'tool_calls': [tool('')]}, None), ({}, 'tool_calls')],
    'repeated-id': [({'tool_calls': [tool('{"p":')]}, None),
                    ({'tool_calls': [tool('1}', name=None)]}, None), ({}, 'tool_calls')],
    'text-after-tool': [({'content': 'Reading'}, None), ({'tool_calls': [tool('{}')]}, None),
                        ({'content': '\n'}, None), ({}, 'tool_calls')],
    'truncated-tool': [({'content': 'Writing'}, None),
                       ({'tool_calls': [tool('{"path":"a')]}, None), ({}, 'length')],
    'filtered': [({'content': 'No'}, None), ({}, 'content_filter')],
}
MESSAGES = {
    'ollama-thinking': ({'role': 'assistant', 'content': 'Answer', 'reasoning': 'Let me think.'}, 'stop'),
    'llamacpp-thinking': ({'role': 'assistant', 'content': 'Answer',
                           'reasoning_content': 'Let me think.'}, 'stop'),
    # No "content" key, no arguments and a plain "stop" finish.
    'empty-arguments': ({'role': 'assistant', 'tool_calls': [
        {'id': 'call_1', 'type': 'function', 'function': {'name': 'read', 'arguments': ''}}]}, 'stop'),
    'empty-extensions': ({'role': 'assistant', 'content': 'Answer', 'annotations': [],
                          'tool_calls': []}, 'stop'),
}
ERRORS = {
    'context-overflow': (400, {'error': {'code': 400, 'type': 'exceed_context_size_error',
        'message': 'request (40009 tokens) exceeds the available context size (32768 tokens), try increasing it'}}),
    'missing-model': (404, {'error': {'message': "model 'missing-model' not found", 'type': 'not_found_error'}}),
    'bad-credential': (401, {'error': {'message': 'Incorrect API key provided: sk-hidden'}}),
    'no-tools': (400, {'error': {'message': 'model does not support tools', 'type': 'invalid_request_error'}}),
    'long-error': (400, {'error': {'message': 'è' * 600}}),
    'crashed': (500, {'error': 'llama runner process has terminated'}),
}
USAGE = {'prompt_tokens': 1200, 'completion_tokens': 7, 'total_tokens': 1207,
         'prompt_tokens_details': {'cached_tokens': 1000}}


class Runtime(base.Backend):
    seen = []

    def do_POST(self):
        data = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
        model = data['model']
        Runtime.seen.append(data)
        if model in ERRORS:
            return self.send(*ERRORS[model])
        if model == 'not-a-reasoner' and data.get('reasoning_effort', 'none') != 'none':
            return self.send(400, {'error': {'message': '"not-a-reasoner" does not support thinking',
                                             'type': 'invalid_request_error'}})
        if not data.get('stream'):
            message, finish = MESSAGES.get(model, ({'role': 'assistant', 'content': json.dumps(data)}, 'stop'))
            return self.send(200, {'object': 'chat.completion', 'usage': USAGE,
                'choices': [{'index': 0, 'message': message, 'finish_reason': finish}]})
        chunks = [{'choices': [{'index': 0, 'delta': delta, 'finish_reason': finish}]}
                  for delta, finish in STREAMS.get(model, [({'content': 'ok'}, None), ({}, 'stop')])]
        if (data.get('stream_options') or {}).get('include_usage'):
            chunks.append({'choices': [], 'usage': USAGE})
        frames = [json.dumps(chunk) for chunk in chunks] + ['[DONE]']
        self.send(200, ''.join('data: %s\n\n' % frame for frame in frames).encode(), 'text/event-stream')


class Shapes(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        original, base.Backend = base.Backend, Runtime
        try:
            base.Integration.setUpClass.__func__(cls)
        finally:
            base.Backend = original

    tearDownClass = classmethod(base.Integration.tearDownClass.__func__)

    def setUp(self):
        Runtime.seen.clear()

    def call(self, path, payload, expected=200):
        status, _, body = base.request(self.port, 'POST', path, payload)
        self.assertEqual(status, expected, body)
        return body

    def messages(self, model, expected=200, **extra):
        payload = {'model': model, 'max_tokens': 64, 'messages': [{'role': 'user', 'content': 'hi'}], **extra}
        return json.loads(self.call('/v1/messages', payload, expected))

    def responses(self, model, expected=200, **extra):
        return json.loads(self.call('/v1/responses', {'model': model, 'input': 'hi', **extra}, expected))

    def events(self, path, payload):
        body = self.call(path, dict(payload, stream=True)).decode()
        return [json.loads(line[6:]) for line in body.splitlines() if line.startswith('data: ')]

    def message_events(self, model, **extra):
        return self.events('/v1/messages', {'model': model, 'max_tokens': 64,
            'messages': [{'role': 'user', 'content': 'hi'}], **extra})

    def response_events(self, model, **extra):
        return self.events('/v1/responses', {'model': model, 'input': 'hi', **extra})

    # --- Responses ---------------------------------------------------------
    def test_responses_exposes_reasoning_as_its_own_item(self):
        for model in ('ollama-thinking', 'llamacpp-thinking'):
            with self.subTest(model=model):
                output = self.responses(model)['output']
                self.assertEqual([item['type'] for item in output], ['reasoning', 'message'])
                self.assertEqual(output[0]['summary'], [])
                self.assertEqual(output[0]['content'], [{'type': 'reasoning_text', 'text': 'Let me think.'}])
                self.assertEqual(output[1]['content'][0]['text'], 'Answer')

    def test_responses_streams_reasoning(self):
        for model in ('ollama-thinking', 'llamacpp-thinking'):
            with self.subTest(model=model):
                events = self.response_events(model)
                deltas = [e['delta'] for e in events if e['type'] == 'response.reasoning_text.delta']
                self.assertEqual(deltas, ['Let me ', 'think.'])
                self.assertEqual(events[-1]['type'], 'response.completed')
                self.assertEqual([i['type'] for i in events[-1]['response']['output']], ['reasoning', 'message'])

    def test_responses_accepts_replayed_reasoning(self):
        self.responses('echo', input=[
            {'type': 'message', 'role': 'user', 'content': 'hi'},
            {'type': 'reasoning', 'id': 'rs_1', 'summary': [], 'encrypted_content': None,
             'content': [{'type': 'reasoning_text', 'text': 'private'}]},
            {'type': 'message', 'role': 'user', 'content': 'again'}])
        self.assertEqual([m['content'] for m in Runtime.seen[-1]['messages']], ['hi', 'again'])

    def test_responses_stream_reports_usage(self):
        usage = self.response_events('echo')[-1]['response']['usage']
        self.assertEqual((usage['input_tokens'], usage['output_tokens'], usage['total_tokens']), (1200, 7, 1207))
        self.assertEqual(usage['input_tokens_details'], {'cached_tokens': 1000})

    def test_responses_completes_empty_arguments(self):
        self.assertEqual(self.responses('empty-arguments')['output'][0]['arguments'], '{}')
        self.assertEqual(self.response_events('empty-arguments')[-1]['response']['output'][0]['arguments'], '{}')

    def test_responses_ignores_empty_extensions(self):
        self.assertEqual(self.responses('empty-extensions')['output'][0]['content'][0]['text'], 'Answer')

    def test_responses_images_and_structured_tool_output(self):
        url = 'data:image/png;base64,' + PIXEL
        self.responses('echo', input=[
            {'role': 'user', 'content': [{'type': 'input_text', 'text': 'look'},
                                         {'type': 'input_image', 'image_url': url, 'detail': 'high'}]},
            {'type': 'function_call', 'call_id': 'a', 'name': 'view', 'arguments': '{}'},
            {'type': 'function_call', 'call_id': 'b', 'name': 'read', 'arguments': '{}'},
            {'type': 'function_call_output', 'call_id': 'a', 'output': [{'type': 'input_image', 'image_url': url}]},
            {'type': 'function_call_output', 'call_id': 'b', 'output': [
                {'type': 'input_text', 'text': 'one'}, {'type': 'input_text', 'text': 'two'}]}])
        sent = Runtime.seen[-1]['messages']
        self.assertEqual(sent[0]['content'][1], {'type': 'image_url', 'image_url': {'url': url, 'detail': 'high'}})
        # Both tool replies must directly follow the calls; the picture comes after.
        self.assertEqual([m['role'] for m in sent], ['user', 'assistant', 'tool', 'tool', 'user'])
        self.assertEqual(sent[3]['content'], 'one\ntwo')
        self.assertEqual(sent[4]['content'], [{'type': 'image_url', 'image_url': {'url': url}}])

    def test_responses_accepts_many_tools(self):
        tools = [{'type': 'function', 'name': 'tool_%d' % i, 'parameters': {'type': 'object'}} for i in range(150)]
        self.responses('echo', tools=tools)
        self.assertEqual(len(Runtime.seen[-1]['tools']), 150)

    # --- Anthropic Messages --------------------------------------------------
    def test_messages_accepts_claude_code_effort(self):
        for asked, sent in (('low', 'low'), ('high', 'high'), ('xhigh', 'high'), ('max', 'high')):
            self.messages('echo', thinking={'type': 'adaptive', 'display': 'omitted'},
                          output_config={'effort': asked})
            self.assertEqual(Runtime.seen[-1]['reasoning_effort'], sent)
        self.messages('echo', thinking={'type': 'disabled'}, output_config={'effort': 'high'})
        self.assertEqual(Runtime.seen[-1]['reasoning_effort'], 'none')
        self.messages('echo', expected=400, output_config={'effort': 'enormous'})
        self.messages('echo', expected=400, output_config={'unknown': 1})

    def test_messages_structured_output(self):
        schema = {'type': 'object', 'properties': {'a': {'type': 'string'}}}
        self.messages('echo', output_config={'format': {'type': 'json_schema', 'schema': schema}})
        self.assertEqual(Runtime.seen[-1]['response_format'],
                         {'type': 'json_schema', 'json_schema': {'name': 'output', 'schema': schema}})

    def test_effort_hint_is_dropped_for_models_without_thinking(self):
        self.messages('not-a-reasoner', thinking={'type': 'adaptive'}, output_config={'effort': 'high'})
        self.assertEqual([m.get('reasoning_effort') for m in Runtime.seen], ['high', None])
        self.assertEqual(self.message_events('not-a-reasoner', thinking={'type': 'adaptive'})[-1]['type'],
                         'message_stop')
        self.responses('not-a-reasoner', reasoning={'effort': 'high'})
        self.assertEqual(self.response_events('not-a-reasoner', reasoning={'effort': 'high'})[-1]['type'],
                         'response.completed')

    def test_other_rejections_are_not_retried(self):
        self.messages('no-tools', expected=400, thinking={'type': 'adaptive'})
        self.assertEqual(len(Runtime.seen), 1)

    def test_messages_thinking_only_when_requested(self):
        wanted = {'thinking': {'type': 'adaptive'}}
        for model in ('ollama-thinking', 'llamacpp-thinking'):
            with self.subTest(model=model):
                self.assertEqual([b['type'] for b in self.messages(model)['content']], ['text'])
                self.assertEqual(self.messages(model, **wanted)['content'], [
                    {'type': 'thinking', 'thinking': 'Let me think.', 'signature': ''},
                    {'type': 'text', 'text': 'Answer'}])
                starts = [e['content_block']['type'] for e in self.message_events(model)
                          if e['type'] == 'content_block_start']
                self.assertEqual(starts, ['text'])
                events = self.message_events(model, **wanted)
                self.assertEqual([(e['index'], e['content_block']['type']) for e in events
                                  if e['type'] == 'content_block_start'], [(0, 'thinking'), (1, 'text')])
                self.assertEqual(''.join(e['delta'].get('thinking', '') for e in events
                                         if e['type'] == 'content_block_delta'), 'Let me think.')
        omitted = self.messages('ollama-thinking', thinking={'type': 'adaptive', 'display': 'omitted'})
        self.assertEqual([b['type'] for b in omitted['content']], ['text'])

    def test_messages_accepts_replayed_thinking(self):
        self.messages('echo', messages=[
            {'role': 'user', 'content': 'hi'},
            {'role': 'assistant', 'content': [{'type': 'thinking', 'thinking': 'private', 'signature': ''},
                                              {'type': 'redacted_thinking', 'data': 'x'},
                                              {'type': 'text', 'text': 'hello'}]},
            {'role': 'user', 'content': 'again'}])
        self.assertEqual(Runtime.seen[-1]['messages'][1]['content'], [{'type': 'text', 'text': 'hello'}])
        self.messages('echo', expected=400, messages=[
            {'role': 'user', 'content': [{'type': 'thinking', 'thinking': 'x', 'signature': ''}]}])

    def test_messages_usage_separates_cached_input(self):
        expected = {'input_tokens': 200, 'cache_read_input_tokens': 1000, 'output_tokens': 7}
        self.assertEqual(self.messages('echo')['usage'], expected)
        self.assertEqual(self.message_events('echo')[-2]['usage'], expected)

    def test_messages_tool_edge_cases(self):
        answer = self.messages('empty-arguments')
        self.assertEqual(answer['content'], [{'type': 'tool_use', 'id': 'call_1', 'name': 'read', 'input': {}}])
        self.assertEqual(answer['stop_reason'], 'tool_use')
        for model, arguments in (('empty-arguments', {}), ('repeated-id', {'p': 1}), ('text-after-tool', {})):
            with self.subTest(model=model):
                events = self.message_events(model)
                self.assertEqual(events[-1]['type'], 'message_stop')
                self.assertEqual(events[-2]['delta']['stop_reason'], 'tool_use')
                block = [e['content_block'] for e in events if e['type'] == 'content_block_start'][-1]
                self.assertEqual((block['id'], block['name']), ('call_1', 'read'))
                self.assertEqual(json.loads([e['delta']['partial_json'] for e in events
                    if e['type'] == 'content_block_delta' and 'partial_json' in e['delta']][0]), arguments)

    def test_messages_never_emits_half_a_tool_call(self):
        events = self.message_events('truncated-tool')
        self.assertEqual(events[-2]['delta']['stop_reason'], 'max_tokens')
        self.assertEqual([e['content_block']['type'] for e in events if e['type'] == 'content_block_start'], ['text'])

    def test_messages_content_filter_is_a_refusal(self):
        self.assertEqual(self.message_events('filtered')[-2]['delta']['stop_reason'], 'refusal')

    def test_messages_images(self):
        image = {'type': 'image', 'source': {'type': 'base64', 'media_type': 'image/png', 'data': PIXEL}}
        part = {'type': 'image_url', 'image_url': {'url': 'data:image/png;base64,' + PIXEL}}
        self.messages('echo', messages=[
            {'role': 'user', 'content': [{'type': 'text', 'text': 'look'}, image]},
            {'role': 'assistant', 'content': [{'type': 'tool_use', 'id': 't1', 'name': 'Read', 'input': {}}]},
            {'role': 'user', 'content': [{'type': 'tool_result', 'tool_use_id': 't1', 'content': [image]},
                                         {'type': 'text', 'text': 'and now?'}]}])
        sent = Runtime.seen[-1]['messages']
        self.assertEqual(sent[0]['content'], [{'type': 'text', 'text': 'look'}, part])
        self.assertEqual([m['role'] for m in sent], ['user', 'assistant', 'tool', 'user'])
        self.assertTrue(sent[2]['content'])
        self.assertEqual(sent[3]['content'], [part, {'type': 'text', 'text': 'and now?'}])
        bad = {'type': 'image', 'source': {'type': 'base64', 'media_type': 'text/html', 'data': 'x'}}
        self.messages('echo', expected=400, messages=[{'role': 'user', 'content': [bad]}])

    def test_messages_accepts_harmless_tool_metadata(self):
        self.messages('echo', tools=[{'type': 'custom', 'name': 'read', 'input_schema': {'type': 'object'},
                                      'cache_control': {'type': 'ephemeral'}, 'eager_input_streaming': True}])
        self.assertEqual(Runtime.seen[-1]['tools'], [{'type': 'function', 'function': {
            'name': 'read', 'parameters': {'type': 'object'}}}])
        self.messages('echo', expected=400, tools=[{'type': 'web_search_20250305', 'name': 'web_search'}])
        self.messages('echo', expected=400, tools=[{'name': 'read', 'input_schema': {'type': 'object'},
                                                    'defer_loading': True}])

    def test_messages_names_the_unsupported_field(self):
        self.assertIn('top_k', self.messages('echo', expected=400, top_k=3)['error']['message'])
        hidden = self.messages('echo', expected=400, SECRET_FIELD=3)['error']['message']
        self.assertNotIn('SECRET_FIELD', hidden)

    # --- Upstream failures -----------------------------------------------------
    def test_messages_explain_upstream_errors(self):
        for stream in (False, True):
            with self.subTest(stream=stream):
                error = self.messages('missing-model', expected=404, stream=stream)
                self.assertEqual(error['type'], 'error')
                self.assertEqual(error['error']['type'], 'not_found_error')
                self.assertIn('not found', error['error']['message'])
                overflow = self.messages('context-overflow', expected=400, stream=stream)['error']
                self.assertEqual(overflow['type'], 'invalid_request_error')
                self.assertTrue(overflow['message'].startswith('prompt is too long'), overflow)
                self.assertIn('terminated', self.messages('crashed', expected=502, stream=stream)['error']['message'])
                self.assertIn('è', self.messages('long-error', expected=400, stream=stream)['error']['message'])

    def test_upstream_credentials_are_not_blamed_on_the_client(self):
        for stream in (False, True):
            message = self.messages('bad-credential', expected=502, stream=stream)['error']['message']
            self.assertIn('credential', message)
            self.assertNotIn('sk-hidden', message)

    def test_responses_keep_upstream_error_details(self):
        error = self.responses('context-overflow', expected=400, stream=True)['error']
        self.assertEqual(error['type'], 'exceed_context_size_error')
        self.assertIn('terminated', self.responses('crashed', expected=500)['error']['message'])


if __name__ == '__main__':
    unittest.main(argv=[__file__])
