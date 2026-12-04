import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  AssistantRuntimeProvider,
  MessagePrimitive,
  ThreadPrimitive,
  useExternalStoreRuntime,
} from '@assistant-ui/react';
import {
  AiMarkdownText,
  escapeDitaTagsOutsideCode,
} from '../src/ai/AiMarkdownText';

/**
 * The model writes DITA tags as prose (`wrap it in <shortdesc>`). `react-markdown` treats raw
 * `<shortdesc>` as HTML and — without `rehype-raw` — silently drops it, so the escape pass turns
 * those tags into inline-code chips *before* markdown parsing. Everything inside fenced or inline
 * code must survive byte-for-byte.
 */
describe('escapeDitaTagsOutsideCode', () => {
  it('turns a raw DITA start tag in prose into an inline code chip', () => {
    expect(escapeDitaTagsOutsideCode('使用 <shortdesc> 包裹')).toBe('使用 `<shortdesc>` 包裹');
  });

  it('escapes closing and self-closing tags with attributes', () => {
    expect(escapeDitaTagsOutsideCode('</step> then <xref href="a.dita" scope="external"/>')).toBe(
      '`</step>` then `<xref href="a.dita" scope="external"/>`',
    );
  });

  it('leaves fenced code blocks untouched', () => {
    const markdown = ['```xml', '<shortdesc>Hi</shortdesc>', '```'].join('\n');
    expect(escapeDitaTagsOutsideCode(markdown)).toBe(markdown);
  });

  it('leaves inline code untouched', () => {
    const markdown = 'keep `<step>` and `<cmd>` as is, but escape <p>';
    expect(escapeDitaTagsOutsideCode(markdown)).toBe(
      'keep `<step>` and `<cmd>` as is, but escape `<p>`',
    );
  });

  it('does not double-escape an already escaped tag', () => {
    const once = escapeDitaTagsOutsideCode('see <li>');
    expect(escapeDitaTagsOutsideCode(once)).toBe(once);
  });

  it('is idempotent for plain prose without tags', () => {
    const prose = '纯文本，含 **粗体**、`代码` 与一段 1 < 2 的比较。';
    expect(escapeDitaTagsOutsideCode(prose)).toBe(prose);
  });
});

/** Mirrors the panel's wrapper: assistant-ui hands the part component the part's state props. */
function MarkdownTextPart() {
  return createElement(AiMarkdownText);
}

function AiThread({ children }: { children: string }) {
  const runtime = useExternalStoreRuntime<{
    id: string;
    role: 'assistant';
    content: string;
  }>({
    messages: [{ id: 'm1', role: 'assistant', content: children }],
    isRunning: false,
    onNew: async () => {},
    convertMessage: (message) => ({
      id: message.id,
      role: message.role,
      content: [{ type: 'text', text: message.content }],
    }),
  });
  return createElement(
    AssistantRuntimeProvider,
    { runtime },
    createElement(
      ThreadPrimitive.Root,
      null,
      createElement(ThreadPrimitive.Messages, {
        children: ({ message }: { message: { id: string } }) =>
          createElement(
            MessagePrimitive.Root,
            { key: message.id },
            createElement(MessagePrimitive.Parts, {
              components: { Text: MarkdownTextPart },
            }),
          ),
      }),
    ),
  );
}

function renderMarkdown(markdown: string): string {
  return renderToStaticMarkup(createElement(AiThread, null, markdown));
}

describe('AiMarkdownText', () => {
  it('renders DITA tags as inline code instead of dropping them', () => {
    const html = renderMarkdown('Add a <shortdesc> element, then close </step> properly.');
    expect(html).not.toContain('<shortdesc>');
    expect(html).not.toContain('</step>');
    expect(html).toContain('&lt;shortdesc&gt;');
    expect(html).toContain('&lt;/step&gt;');
    expect(html).toContain('<code');
  });

  it('renders a self-closing xref tag from the model as text', () => {
    const html = renderMarkdown('Link with <xref href="a.dita"/> here.');
    expect(html).toContain('&lt;xref href=&quot;a.dita&quot;/&gt;');
  });

  it('renders GFM emphasis, lists and tables', () => {
    const html = renderMarkdown(
      ['**bold**', '', '- one', '- two', '', '| a | b |', '| - | - |', '| 1 | 2 |'].join('\n'),
    );
    expect(html).toContain('<strong');
    expect(html).toContain('bold');
    expect(html).toContain('<ul');
    expect(html).toContain('<table');
  });

  it('keeps a fenced code block verbatim with a language header and copy button', () => {
    const html = renderMarkdown(['```xml', '<steps>', '  <step/>', '</steps>', '```'].join('\n'));
    expect(html).toContain('data-language="xml"');
    expect(html).toContain('&lt;steps&gt;');
    expect(html).toContain('data-testid="ai-copy-code"');
    // The escape pass must not have wrapped the block's tags in backticks.
    expect(html).not.toContain('`');
  });

  it('renders inline code without the fenced-code header', () => {
    const html = renderMarkdown('Run `<step>` inside a task.');
    expect(html).toContain('&lt;step&gt;');
    expect(html).not.toContain('data-testid="ai-copy-code"');
  });
});
