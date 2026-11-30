import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, extname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { materializeMarkdownAssets, readTextFile } from './assets.js';
import { createCommandRunner, splitCommandLine } from './command-runner.js';
import { MARKITDOWN_MEDIA_HELPER_SCRIPT, resolveMarkItDownPython } from './markitdown-media-helper.js';
import {
  IngestParseError,
  type CommandRunner,
  type ParseDocumentInput,
  type ParsedDocumentOutput,
} from './types.js';

/** Below this many visible characters a PDF almost certainly has no text layer. */
const SCANNED_PDF_TEXT_THRESHOLD = 40;

const SCANNED_PDF_NOTE =
  '> **Note:** This PDF contains very little extractable text, so it may be a scanned document. ' +
  'Re-import it with the Docling engine (OCR enabled) to recover the page text.';

function visibleTextLength(markdown: string): number {
  return markdown
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/[#>*_`|[\]()-]/g, '')
    .replace(/\s+/g, '')
    .length;
}

interface MediaHelperResult {
  ran: boolean;
  imageCount: number;
  warnings: string[];
}

/**
 * Runs the embedded Python media helper with the interpreter backing `markitdownCliCommand`.
 * Writes the script to a temporary directory (deleted in `finally`) so `@dita/desktop`'s
 * single-file esbuild bundle needs no extra assets.
 */
async function runMediaHelper(
  input: ParseDocumentInput,
  runner: CommandRunner,
  python: string,
  mode: 'docx' | 'pdf',
  outputPath: string,
): Promise<MediaHelperResult> {
  const { config } = input;
  let scriptDir: string | null = null;
  try {
    scriptDir = await mkdtemp(join(tmpdir(), 'ditaeditor-mdmedia-'));
    const scriptPath = join(scriptDir, 'markitdown-media-helper.py');
    await writeFile(scriptPath, MARKITDOWN_MEDIA_HELPER_SCRIPT, 'utf8');

    // The helper writes its own `docx_img_NNN` / `pdf_pNNN_imgNNN` files next to the Markdown it
    // produces, never straight into `assetsDir`: only images this document actually references
    // should be adopted, and they must get canonical `img_001.<ext>` names when they are.
    const helperMediaDir = join(dirname(outputPath), '_md_media');
    await mkdir(helperMediaDir, { recursive: true });

    const result = await runner.run(
      python,
      [scriptPath, mode, input.inputPath, outputPath, helperMediaDir],
      { timeoutMs: config.timeoutMs, signal: input.signal },
    );
    if (result.exitCode !== 0) {
      const detail = (result.stderr || result.stdout).trim().slice(-500);
      return {
        ran: false,
        imageCount: 0,
        warnings: [
          `MarkItDown media extraction failed${
            detail ? `: ${detail}` : ` (exit code ${result.exitCode})`
          }. Fell back to the standard MarkItDown CLI.`,
        ],
      };
    }

    let imageCount = 0;
    const warnings: string[] = [];
    const jsonLine = result.stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.startsWith('{') && line.endsWith('}'))
      .pop();
    if (jsonLine) {
      try {
        const parsed = JSON.parse(jsonLine) as { imageCount?: unknown; warnings?: unknown };
        if (typeof parsed.imageCount === 'number') imageCount = parsed.imageCount;
        if (Array.isArray(parsed.warnings)) {
          for (const warning of parsed.warnings) {
            if (typeof warning === 'string' && warning.trim()) warnings.push(warning.trim());
          }
        }
      } catch {
        // Non-JSON stdout is harmless: the markdown file is the real contract.
      }
    }
    return { ran: true, imageCount, warnings };
  } catch (error) {
    return {
      ran: false,
      imageCount: 0,
      warnings: [
        `MarkItDown media extraction could not run (${(error as Error).message}). Fell back to the standard MarkItDown CLI.`,
      ],
    };
  } finally {
    if (scriptDir) await rm(scriptDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

/**
 * Converts a document with the local `markitdown` CLI. Embedded Office images arrive as data
 * URIs (`--keep-data-uris`) and are lifted into `assetsDir`; anything MarkItDown writes beside
 * its output is copied as well. Word/PDF sources first try the Python media helper, which
 * recovers grouped/floating images MarkItDown drops. A near-empty PDF gets a Docling hint.
 */
export async function parseWithMarkItDownCli(
  input: ParseDocumentInput,
): Promise<ParsedDocumentOutput> {
  const { config } = input;
  const runner = input.commandRunner ?? createCommandRunner();
  const { command, args: leadingArgs } = splitCommandLine(config.markitdownCliCommand);
  if (!command) {
    throw new IngestParseError('engine-unavailable', 'No MarkItDown CLI command is configured.');
  }

  const outputDir = join(input.outputDir, 'markitdown-out');
  await mkdir(outputDir, { recursive: true });
  const stem = basename(input.inputPath, extname(input.inputPath)) || 'document';
  const outputPath = join(outputDir, `${stem}.md`);

  /** Media helper only makes sense for the real CLI boundary, never an injected test runner. */
  const wantsMediaHelper =
    config.markitdownKeepDataUris &&
    (input.extension === '.docx' || input.extension === '.pdf') &&
    input.commandRunner === undefined;

  const warnings: string[] = [];
  let usedHelper = false;
  if (wantsMediaHelper) {
    const python = resolveMarkItDownPython(config.markitdownCliCommand);
    if (python) {
      const mode = input.extension === '.pdf' ? 'pdf' : 'docx';
      const helper = await runMediaHelper(input, runner, python, mode, outputPath);
      usedHelper = helper.ran;
      warnings.push(...helper.warnings);
    } else if (input.extension === '.pdf') {
      warnings.push(
        'PDF figure extraction needs a Python interpreter for MarkItDown; only the text layer was extracted. Docling is recommended for image-heavy PDFs.',
      );
    }
  }

  if (!usedHelper) {
    const args = [...leadingArgs, input.inputPath];
    if (config.markitdownKeepDataUris) args.push('--keep-data-uris');
    args.push('-o', outputPath);

    const result = await runner.run(command, args, {
      timeoutMs: config.timeoutMs,
      signal: input.signal,
    });
    if (result.exitCode !== 0) {
      const detail = (result.stderr || result.stdout).trim().slice(-800);
      throw new IngestParseError(
        'parse-failed',
        `MarkItDown exited with code ${result.exitCode}${detail ? `: ${detail}` : '.'}`,
        { exitCode: result.exitCode },
      );
    }
  }

  let rawMarkdown: string;
  try {
    rawMarkdown = await readTextFile(outputPath);
  } catch {
    throw new IngestParseError(
      'parse-failed',
      `MarkItDown did not write its expected output file (${outputPath}).`,
    );
  }

  const materialized = await materializeMarkdownAssets(rawMarkdown, input.assetsDir, [outputDir]);
  warnings.push(...materialized.warnings);
  const { markdown, assets } = materialized;
  let finalMarkdown = markdown;

  if (!markdown.trim()) {
    warnings.push('MarkItDown produced an empty Markdown document.');
  }
  if (input.extension === '.pdf' && visibleTextLength(markdown) < SCANNED_PDF_TEXT_THRESHOLD) {
    warnings.push(
      'The PDF appears to be scanned: very little text was extracted. Docling with OCR is recommended.',
    );
    finalMarkdown = `${markdown.trimEnd()}\n\n${SCANNED_PDF_NOTE}\n`;
  }

  return { markdown: finalMarkdown, engine: 'markitdown-cli', assets, warnings };
}
