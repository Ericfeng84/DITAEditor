import { useEffect, useMemo, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import remarkGfm from 'remark-gfm';
import { MarkdownTextPrimitive } from '@assistant-ui/react-markdown';
import type {
  CodeHeaderProps,
  MarkdownTextPrimitiveProps,
  SyntaxHighlighterProps,
} from '@assistant-ui/react-markdown';
import { useI18n } from '../i18n/index.js';

/**
 * `react-markdown` drops raw HTML unless `rehype-raw` is added, and adding `rehype-raw` would let a
 * model's `<script>` through. DITA answers are full of tags the author must see verbatim
 * (`<shortdesc>`, `</step>`, `<xref href="a.dita"/>`), so we turn every tag-looking token that sits
 * *outside* code into an inline-code span. Inside fenced or inline code nothing is touched: that is
 * where the model shows real XML and where escaping would corrupt the example.
 */
const FENCE = /^(\s{0,3})(`{3,}|~{3,})(.*)$/;
const TAG = /<\/?[A-Za-z][\w.:-]*(?:\s[^<>]*?)?\/?>/g;

function wrapTags(text: string): string {
  return text.replace(TAG, (tag) => `\`${tag}\``);
}

/** Escapes inline-code spans on one line, leaving the code content byte-identical. */
function escapeInlineCode(line: string): string {
  if (!line.includes('<')) return line;
  let plain = '';
  let out = '';
  const flush = () => {
    if (plain) out += wrapTags(plain);
    plain = '';
  };
  let index = 0;
  while (index < line.length) {
    const char = line[index] ?? '';
    if (char === '\\' && index + 1 < line.length) {
      plain += line.slice(index, index + 2);
      index += 2;
      continue;
    }
    if (char !== '`') {
      plain += char;
      index += 1;
      continue;
    }
    let runEnd = index;
    while (line[runEnd] === '`') runEnd += 1;
    const run = line.slice(index, runEnd);
    const close = line.indexOf(run, runEnd);
    flush();
    if (close < 0) {
      // An unterminated run opens code to the end of the line: keep it verbatim.
      out += line.slice(index);
      return out + (plain ? wrapTags(plain) : '');
    }
    out += line.slice(index, close + run.length);
    index = close + run.length;
  }
  flush();
  return out;
}

export function escapeDitaTagsOutsideCode(markdown: string): string {
  if (!markdown.includes('<')) return markdown;
  const lines = markdown.split('\n');
  const out: string[] = [];
  let fence: { char: string; length: number } | null = null;
  for (const line of lines) {
    const match = FENCE.exec(line);
    if (fence) {
      out.push(line);
      if (
        match &&
        match[2]?.startsWith(fence.char) &&
        (match[2]?.length ?? 0) >= fence.length &&
        (match[3] ?? '').trim() === ''
      ) {
        fence = null;
      }
      continue;
    }
    if (match) {
      fence = { char: match[2]?.[0] ?? '`', length: match[2]?.length ?? 3 };
      out.push(line);
      continue;
    }
    out.push(escapeInlineCode(line));
  }
  return out.join('\n');
}

function CopyButton({
  text,
  label,
  copiedLabel,
  testId,
  className,
}: {
  text: string;
  label: string;
  copiedLabel: string;
  testId: string;
  className: string;
}) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1600);
    return () => clearTimeout(timer);
  }, [copied]);

  return (
    <button
      type="button"
      data-testid={testId}
      aria-label={copied ? copiedLabel : label}
      title={copied ? copiedLabel : label}
      onClick={() => {
        const clipboard = globalThis.navigator?.clipboard;
        if (!clipboard?.writeText) {
          setCopied(true);
          return;
        }
        void clipboard
          .writeText(text)
          .then(() => setCopied(true))
          .catch(() => setCopied(false));
      }}
      className={className}
    >
      {copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
    </button>
  );
}

type Translator = ReturnType<typeof useI18n>['t'];

function createComponents(
  t: Translator,
): NonNullable<MarkdownTextPrimitiveProps['components']> {
  return {
    p: ({ children }: { children?: React.ReactNode }) => (
      <p className="mb-1.5 whitespace-pre-wrap break-words last:mb-0">{children}</p>
    ),
    h1: ({ children }: { children?: React.ReactNode }) => (
      <h1 className="mb-1 mt-2 text-[12px] font-semibold text-slate-900">{children}</h1>
    ),
    h2: ({ children }: { children?: React.ReactNode }) => (
      <h2 className="mb-1 mt-2 text-[11.5px] font-semibold text-slate-900">{children}</h2>
    ),
    h3: ({ children }: { children?: React.ReactNode }) => (
      <h3 className="mb-1 mt-2 text-[11px] font-semibold text-slate-900">{children}</h3>
    ),
    h4: ({ children }: { children?: React.ReactNode }) => (
      <h4 className="mb-1 mt-2 text-[11px] font-semibold text-slate-900">{children}</h4>
    ),
    ul: ({ children }: { children?: React.ReactNode }) => (
      <ul className="mb-1.5 list-disc space-y-0.5 pl-4 last:mb-0">{children}</ul>
    ),
    ol: ({ children }: { children?: React.ReactNode }) => (
      <ol className="mb-1.5 list-decimal space-y-0.5 pl-4 last:mb-0">{children}</ol>
    ),
    li: ({ children }: { children?: React.ReactNode }) => (
      <li className="marker:text-slate-400">{children}</li>
    ),
    strong: ({ children }: { children?: React.ReactNode }) => (
      <strong className="font-semibold text-slate-900">{children}</strong>
    ),
    em: ({ children }: { children?: React.ReactNode }) => <em className="italic">{children}</em>,
    blockquote: ({ children }: { children?: React.ReactNode }) => (
      <blockquote className="mb-1.5 border-l-2 border-slate-300 pl-2 text-slate-600 last:mb-0">
        {children}
      </blockquote>
    ),
    hr: () => <hr className="my-2 border-slate-200" />,
    a: ({ href, children }: { href?: string; children?: React.ReactNode }) => (
      <a
        href={href}
        target="_blank"
        rel="noreferrer"
        className="text-[#2563eb] underline decoration-blue-300 underline-offset-2 hover:text-[#1d4ed8]"
      >
        {children}
      </a>
    ),
    table: ({ children }: { children?: React.ReactNode }) => (
      <div className="mb-1.5 overflow-x-auto last:mb-0">
        <table className="w-full border-collapse text-left">{children}</table>
      </div>
    ),
    thead: ({ children }: { children?: React.ReactNode }) => (
      <thead className="bg-slate-100/80 text-slate-600">{children}</thead>
    ),
    th: ({ children }: { children?: React.ReactNode }) => (
      <th className="border border-slate-200 px-1.5 py-1 font-medium">{children}</th>
    ),
    td: ({ children }: { children?: React.ReactNode }) => (
      <td className="border border-slate-200 px-1.5 py-1 align-top">{children}</td>
    ),
    code: ({ children }: { children?: React.ReactNode }) => (
      <code className="inline-block max-w-full break-words rounded border border-slate-200/80 bg-slate-100 px-1 py-0.5 align-baseline font-mono text-[11px] text-[#1e40af]">
        {children}
      </code>
    ),
    pre: ({ children }: { children?: React.ReactNode }) => (
      <pre className="dita-scroller mb-1.5 overflow-x-auto whitespace-pre-wrap break-words rounded-md border border-slate-200 bg-slate-50 p-2 font-mono text-[11px] leading-relaxed text-slate-900 last:mb-0">
        {children}
      </pre>
    ),
    CodeHeader: ({ language, code }: CodeHeaderProps) => (
      <div className="flex items-center justify-between gap-2 rounded-t-md border border-b-0 border-slate-200 bg-slate-100/80 px-2 py-1">
        <span className="font-mono text-[9.5px] uppercase tracking-wide text-slate-500">
          {language ?? 'text'}
        </span>
        <CopyButton
          text={code}
          label={t('ai.copyCode')}
          copiedLabel={t('ai.copied')}
          testId="ai-copy-code"
          className="inline-flex items-center gap-1 rounded px-1 py-0.5 text-[9.5px] text-slate-500 transition-colors hover:bg-white hover:text-slate-700"
        />
      </div>
    ),
    SyntaxHighlighter: ({ language, code }: SyntaxHighlighterProps) => (
      <pre className="dita-scroller mb-1.5 overflow-x-auto whitespace-pre-wrap break-words rounded-b-md border border-slate-200 bg-slate-50 p-2 font-mono text-[11px] leading-relaxed text-slate-900 last:mb-0">
        <code data-language={language} className="font-mono">
          {code}
        </code>
      </pre>
    ),
  };
}

/**
 * Rendered as `MessagePrimitive.Parts`' `Text` component: `MarkdownTextPrimitive` reads the text
 * part from context, so it deliberately takes no `text` prop of its own.
 */
export function AiMarkdownText({ className }: { className?: string }) {
  const { t } = useI18n();
  const components = useMemo(() => createComponents(t), [t]);
  return (
    <MarkdownTextPrimitive
      className={`ai-markdown text-[11.5px] leading-relaxed text-slate-800 ${className ?? ''}`}
      remarkPlugins={[remarkGfm]}
      smooth={false}
      preprocess={escapeDitaTagsOutsideCode}
      components={components}
    />
  );
}

export { CopyButton };
