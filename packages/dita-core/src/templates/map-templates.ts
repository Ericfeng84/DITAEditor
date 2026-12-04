/**
 * Standard DITA 1.3 `.ditamap` / `.bookmap` creation templates.
 */

export type DitaMapTemplateType = 'map' | 'bookmap';

export interface CreateMapTemplateOptions {
  id?: string;
  title?: string;
  lang?: string;
  /** `<booktitlealt>` — only used by the `bookmap` template. */
  subtitle?: string;
  /** `<bookid>/<edition>` — only used by the `bookmap` template. */
  edition?: string;
}

function sanitizeId(raw: string, fallback: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (!cleaned) return fallback;
  return /^[a-z_]/.test(cleaned) ? cleaned : `id_${cleaned}`;
}

function escapeText(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * Generate a clean, OASIS-compliant DITA 1.3 Map XML document.
 */
export function createMapTemplate(
  kind: DitaMapTemplateType,
  options: CreateMapTemplateOptions = {},
): string {
  const lang = options.lang ?? 'zh-CN';
  const id = sanitizeId(options.id ?? `${kind}_${Date.now().toString(36)}`, `${kind}_root`);
  const english = /^en\b/i.test(lang);

  if (kind === 'bookmap') {
    return createBookmapTemplate(id, lang, english, options);
  }

  if (english) {
    const title = escapeText(options.title ?? 'New DITA Map');
    return [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<!DOCTYPE map PUBLIC "-//OASIS//DTD DITA Map//EN" "map.dtd">',
      `<map id="${id}" xml:lang="${lang}">`,
      `  <title>${title}</title>`,
      '  <topichead navtitle="Core Content"/>',
      '</map>',
      '',
    ].join('\n');
  }

  const title = escapeText(options.title ?? '新建 DITA Map');
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE map PUBLIC "-//OASIS//DTD DITA Map//EN" "map.dtd">',
    `<map id="${id}" xml:lang="${lang}">`,
    `  <title>${title}</title>`,
    '  <topichead navtitle="核心内容"/>',
    '</map>',
    '',
  ].join('\n');
}

/**
 * Generate a clean, OASIS-compliant DITA 1.3 Bookmap document.
 *
 * A `<bookmap>` has no `<title>`: the book's title lives in `<booktitle>/<mainbooktitle>`, and the
 * hierarchy is `booktitle -> bookmeta -> frontmatter -> (part | chapter)* -> appendix* ->
 * backmatter -> reltable*`.
 */
function createBookmapTemplate(
  id: string,
  lang: string,
  english: boolean,
  options: CreateMapTemplateOptions,
): string {
  const title = escapeText(
    options.title ?? (english ? 'New DITA Book' : '新建 DITA 书籍'),
  );
  const subtitle = options.subtitle?.trim();
  const edition = options.edition?.trim();

  const lines: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE bookmap PUBLIC "-//OASIS//DTD DITA BookMap//EN" "bookmap.dtd">',
    `<bookmap id="${id}" xml:lang="${lang}">`,
    '  <booktitle>',
    `    <mainbooktitle>${title}</mainbooktitle>`,
  ];
  if (subtitle) {
    lines.push(`    <booktitlealt>${escapeText(subtitle)}</booktitlealt>`);
  }
  lines.push('  </booktitle>');

  lines.push('  <bookmeta>');
  // `bookmeta.content` is ordered by OASIS DITA 1.3: author* precedes bookid?. Emitting `<bookid>`
  // first fails `--validate=yes` with "The content of element type bookmeta must match …".
  lines.push(`    <author>${english ? 'Author' : '作者'}</author>`);
  if (edition) {
    lines.push('    <bookid>');
    lines.push(`      <edition>${escapeText(edition)}</edition>`);
    lines.push('    </bookid>');
  }
  lines.push('  </bookmeta>');

  lines.push('  <frontmatter>');
  lines.push('    <booklists>');
  lines.push('      <toc/>');
  lines.push('    </booklists>');
  lines.push('  </frontmatter>');

  lines.push(`  <chapter navtitle="${english ? 'Chapter 1' : '第 1 章'}"/>`);

  lines.push('  <backmatter>');
  lines.push('    <booklists>');
  lines.push('      <glossarylist/>');
  lines.push('      <indexlist/>');
  lines.push('    </booklists>');
  lines.push('  </backmatter>');

  lines.push('</bookmap>');
  lines.push('');

  return lines.join('\n');
}
