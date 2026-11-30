import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { materializeMarkdownAssets } from '../src/modules/ingest/parsers/assets.js';
import { parseWithMarkItDownCli } from '../src/modules/ingest/parsers/markitdown-parser.js';
import { resolveMarkItDownPython } from '../src/modules/ingest/parsers/markitdown-media-helper.js';
import { writeStagingAsset } from '../src/modules/ingest/agent/validator-repair-agent.js';
import type { ResolvedParserConfig } from '../src/modules/ingest/parsers/types.js';

const PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function tempDir(prefix = 'dita-mdmedia-'): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function config(overrides: Partial<ResolvedParserConfig> = {}): ResolvedParserConfig {
  return {
    defaultEngine: 'auto',
    preferMarkitdownForOffice: true,
    doclingMode: 'auto',
    doclingServeUrl: null,
    doclingApiKey: null,
    doclingCliCommand: 'docling',
    doclingDoOcr: true,
    doclingTableMode: 'accurate',
    markitdownEnabled: true,
    markitdownCliCommand: 'markitdown',
    markitdownKeepDataUris: true,
    timeoutMs: 120_000,
    maxFileMb: 20,
    ...overrides,
  };
}

/* ------------------------------------------------------------------------------------------ */
/* 1. Asset materialisation (no Python required)                                              */
/* ------------------------------------------------------------------------------------------ */

describe('materializeMarkdownAssets', () => {
  it('never duplicates images when assetsDir sits inside the parser output directory', async () => {
    const root = tempDir();
    const outputDir = path.join(root, 'out');
    const assetsDir = path.join(outputDir, 'assets');
    mkdirSync(path.join(outputDir, 'media'), { recursive: true });
    mkdirSync(assetsDir, { recursive: true });
    writeFileSync(path.join(outputDir, 'media', 'picture.png'), Buffer.from(PNG_BASE64, 'base64'));

    const markdown = [
      '# Title',
      '',
      `![inline](data:image/png;base64,${PNG_BASE64})`,
      '',
      '![copied](media/picture.png)',
      '',
    ].join('\n');

    const result = await materializeMarkdownAssets(markdown, assetsDir, [outputDir]);

    expect(result.assets.map((asset) => asset.fileName)).toEqual(['img_001.png', 'img_002.png']);
    expect(readdirSync(assetsDir).sort()).toEqual(['img_001.png', 'img_002.png']);
    expect(result.markdown).toContain('asset://img_001.png');
    expect(result.markdown).toContain('asset://img_002.png');
  });

  it('keeps the space before a quoted title when rewriting a referenced image', async () => {
    const root = tempDir();
    const assetsDir = path.join(root, 'assets');
    const mediaDir = path.join(root, 'media');
    mkdirSync(assetsDir, { recursive: true });
    mkdirSync(mediaDir, { recursive: true });
    writeFileSync(path.join(mediaDir, 'photo.png'), Buffer.from(PNG_BASE64, 'base64'));

    const result = await materializeMarkdownAssets(
      '![alt](media/photo.png "My \\"Title\\"")',
      assetsDir,
      [root],
    );

    expect(result.markdown).toBe('![alt](asset://img_001.png "My \\"Title\\"")');
  });

  it('warns about left-over data URIs that could not be extracted', async () => {
    const root = tempDir();
    const assetsDir = path.join(root, 'assets');
    const result = await materializeMarkdownAssets(
      'Body text ![weird](data:image/vnd.ms-photo;base64,AAAA) tail',
      assetsDir,
    );

    expect(result.assets).toEqual([]);
    expect(result.markdown).not.toContain('data:image');
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toMatch(/Removed 1 unextracted inline image data URI/u);
    expect(result.warnings[0]).toContain('image/vnd.ms-photo');
  });
});

/* ------------------------------------------------------------------------------------------ */
/* 2. Layer 2 staging reads materialised assets instead of the (stripped) base64 payload      */
/* ------------------------------------------------------------------------------------------ */

describe('writeStagingAsset', () => {
  it('prefers the materialised file in assetsDir when base64 was stripped from metadata', () => {
    const root = tempDir();
    const assetsDir = path.join(root, 'assets');
    const stagingDir = path.join(root, 'staged');
    mkdirSync(assetsDir, { recursive: true });
    writeFileSync(path.join(assetsDir, 'img_007.png'), Buffer.from('disk-bytes'));

    writeStagingAsset(
      stagingDir,
      {
        assetId: 'img_007',
        fileName: 'img_007.png',
        mediaType: 'image/png',
        extension: 'png',
        byteLength: 10,
        origin: 'referenced',
      },
      'assets/img_007.png',
      assetsDir,
    );

    expect(readFileSync(path.join(stagingDir, 'assets', 'img_007.png'), 'utf8')).toBe('disk-bytes');
  });

  it('falls back to base64 when the asset file is missing', () => {
    const root = tempDir();
    const stagingDir = path.join(root, 'staged');
    writeStagingAsset(
      stagingDir,
      {
        assetId: 'img_008',
        fileName: 'img_008.png',
        mediaType: 'image/png',
        extension: 'png',
        byteLength: 3,
        base64: Buffer.from('abc').toString('base64'),
        origin: 'data-uri',
      },
      'assets/img_008.png',
      path.join(root, 'missing-assets'),
    );

    expect(readFileSync(path.join(stagingDir, 'assets', 'img_008.png'), 'utf8')).toBe('abc');
  });
});

/* ------------------------------------------------------------------------------------------ */
/* 3. Python interpreter resolution                                                           */
/* ------------------------------------------------------------------------------------------ */

describe('resolveMarkItDownPython', () => {
  it.skipIf(process.platform === 'win32')(
    'resolves a versioned Python from a console-script shebang',
    () => {
      const binDir = path.join(tempDir('dita-python-'), 'bin');
      mkdirSync(binDir, { recursive: true });
      const pythonPath = path.join(binDir, 'python3.12');
      writeFileSync(pythonPath, '#!/bin/sh\nexit 0\n');
      chmodSync(pythonPath, 0o755);
      const launcher = path.join(binDir, 'markitdown');
      writeFileSync(launcher, `#!${pythonPath}\nfrom markitdown.cli import main\n`);
      chmodSync(launcher, 0o755);

      expect(resolveMarkItDownPython(launcher)).toBe(pythonPath);
    },
  );

  it.skipIf(process.platform === 'win32')('accepts a versioned Python executable directly', () => {
    const binDir = path.join(tempDir('dita-python-'), 'bin');
    mkdirSync(binDir, { recursive: true });
    const pythonPath = path.join(binDir, 'python3.13');
    writeFileSync(pythonPath, '#!/bin/sh\nexit 0\n');
    chmodSync(pythonPath, 0o755);

    expect(resolveMarkItDownPython(pythonPath)).toBe(pythonPath);
  });

  it('returns null when the configured command cannot be found', () => {
    expect(resolveMarkItDownPython(path.join(tempDir('dita-python-'), 'markitdown-nope'))).toBeNull();
  });
});

/* ------------------------------------------------------------------------------------------ */
/* 4. Real MarkItDown/Pillow integration (gated on the local Python environment)              */
/* ------------------------------------------------------------------------------------------ */

const MARKITDOWN_PYTHON = resolveMarkItDownPython('markitdown');

const PYTHON_DEPS_READY = (() => {
  if (!MARKITDOWN_PYTHON) return false;
  const probe = spawnSync(
    MARKITDOWN_PYTHON,
    [
      '-c',
      'import mammoth, pdfplumber, pypdfium2, PIL, markitdown, markdownify, bs4, lxml',
    ],
    { encoding: 'utf8', timeout: 60_000 },
  );
  return probe.status === 0;
})();

const describePython = PYTHON_DEPS_READY ? describe : describe.skip;

function crc32(buffer: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** Writes a deterministic (stored, no compression) ZIP archive — enough for a .docx package. */
function zipStored(entries: ReadonlyArray<{ name: string; data: Buffer }>): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const checksum = crc32(entry.data);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0x21, 12);
    local.writeUInt32LE(checksum, 14);
    local.writeUInt32LE(entry.data.length, 18);
    local.writeUInt32LE(entry.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    localParts.push(local, name, entry.data);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0x21, 14);
    central.writeUInt32LE(checksum, 16);
    central.writeUInt32LE(entry.data.length, 20);
    central.writeUInt32LE(entry.data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, name);

    offset += local.length + name.length + entry.data.length;
  }

  const centralDirectory = Buffer.concat(centralParts);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralDirectory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...localParts, centralDirectory, end]);
}

const DOCX_NS =
  'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" ' +
  'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ' +
  'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" ' +
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
  'xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture" ' +
  'xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" ' +
  'xmlns:wpg="http://schemas.microsoft.com/office/word/2010/wordprocessingGroup" ' +
  'xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape" ' +
  'xmlns:v="urn:schemas-microsoft-com:vml" ' +
  'xmlns:o="urn:schemas-microsoft-com:office:office"';

function picXml(id: string, descr: string, relId: string, cx = 457200, cy = 457200): string {
  return [
    '<pic:pic>',
    `<pic:nvPicPr><pic:cNvPr id="${id}" name="Picture ${id}" descr="${descr}"/><pic:cNvPicPr/></pic:nvPicPr>`,
    `<pic:blipFill><a:blip r:embed="${relId}"/></pic:blipFill>`,
    `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm></pic:spPr>`,
    '</pic:pic>',
  ].join('');
}

function inlineDrawing(inner: string, extentX = 914400, extentY = 914400): string {
  return [
    '<w:drawing><wp:inline>',
    `<wp:extent cx="${extentX}" cy="${extentY}"/>`,
    '<wp:docPr id="1" name="Drawing"/>',
    `<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">${inner}</a:graphicData></a:graphic>`,
    '</wp:inline></w:drawing>',
  ].join('');
}

function groupDrawing(): string {
  return inlineDrawing(
    [
      '<wpg:wgp>',
      '<wpg:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="914400" cy="914400"/></a:xfrm></wpg:grpSpPr>',
      '<wpg:grpSp>',
      picXml('11', 'Grouped red', 'rIdImg1', 457200, 457200),
      picXml('12', 'Grouped green', 'rIdImg2', 457200, 457200),
      '</wpg:grpSp>',
      '</wpg:wgp>',
    ].join(''),
  );
}

function shapeFillDrawing(): string {
  return [
    '<w:drawing><wp:inline><wp:extent cx="457200" cy="457200"/>',
    '<wp:docPr id="2" name="Shape"/>',
    '<a:graphic><a:graphicData uri="http://schemas.microsoft.com/office/word/2010/wordprocessingShape">',
    '<wps:wsp><wps:cNvSpPr/><wps:spPr>',
    '<a:xfrm><a:off x="0" y="0"/><a:ext cx="457200" cy="457200"/></a:xfrm>',
    '<a:blipFill><a:blip r:embed="rIdImg3"/></a:blipFill>',
    '</wps:spPr></wps:wsp>',
    '</a:graphicData></a:graphic></wp:inline></w:drawing>',
  ].join('');
}

function alternateContentDrawing(): string {
  return [
    '<mc:AlternateContent><mc:Choice Requires="wps">',
    inlineDrawing(
      [
        '<wps:wsp><wps:cNvSpPr/><wps:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="457200" cy="457200"/></a:xfrm>',
        '<a:blipFill><a:blip r:embed="rIdImg4"/></a:blipFill></wps:spPr></wps:wsp>',
      ].join(''),
    ),
    '</mc:Choice><mc:Fallback><w:pict><v:shape id="fallback" style="width:10pt;height:10pt">',
    '<v:textbox><w:txbxContent><w:p><w:r><w:t>fallback</w:t></w:r></w:p></w:txbxContent></v:textbox>',
    '</v:shape></w:pict></mc:Fallback></mc:AlternateContent>',
  ].join('');
}

function textParagraph(text: string): string {
  return `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
}

/** `<mc:Choice>` carrying the only image — Word writes no `<mc:Fallback>` for these. */
function choiceOnlyDrawing(): string {
  return [
    '<mc:AlternateContent><mc:Choice Requires="wps">',
    inlineDrawing(
      [
        '<wps:wsp><wps:cNvSpPr/><wps:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="457200" cy="457200"/></a:xfrm>',
        '<a:blipFill><a:blip r:embed="rIdImg7"/></a:blipFill></wps:spPr></wps:wsp>',
      ].join(''),
    ),
    '</mc:Choice></mc:AlternateContent>',
  ].join('');
}

function vmlDrawing(): string {
  return [
    '<w:pict><v:shape id="vml" style="width:40pt;height:30pt">',
    '<v:imagedata r:id="" o:relid="rIdImg5" o:title="VML bitmap"/>',
    '</v:shape></w:pict>',
  ].join('');
}

function bracketedAltDrawing(): string {
  return [
    '<w:drawing><wp:inline><wp:extent cx="457200" cy="457200"/>',
    '<wp:docPr id="9" name="Alt" descr="alt [with brackets] and more]"/>',
    '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">',
    picXml('19', 'alt [with brackets] and more]', 'rIdImg6'),
    '</a:graphicData></a:graphic></wp:inline></w:drawing>',
  ].join('');
}

function paragraph(...runs: string[]): string {
  return `<w:p><w:r>${runs.join('')}</w:r></w:p>`;
}

function buildDocx(media: Record<string, Buffer>): Buffer {
  const documentXml = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    `<w:document ${DOCX_NS}><w:body>`,
    paragraph(groupDrawing()),
    paragraph(shapeFillDrawing()),
    textParagraph('Paragraph before AlternateContent.'),
    paragraph(alternateContentDrawing()),
    textParagraph('Paragraph between AlternateContent and Choice-only.'),
    paragraph(choiceOnlyDrawing()),
    textParagraph('Paragraph after Choice-only.'),
    paragraph(vmlDrawing()),
    paragraph(bracketedAltDrawing()),
    textParagraph('Body text after the images.'),
    '</w:body></w:document>',
  ].join('');

  const contentTypes = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">',
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>',
    '<Default Extension="xml" ContentType="application/xml"/>',
    '<Default Extension="png" ContentType="image/png"/>',
    '<Default Extension="bmp" ContentType="image/bmp"/>',
    '<Default Extension="tiff" ContentType="image/tiff"/>',
    '<Default Extension="jpg" ContentType="image/pjpeg"/>',
    '<Default Extension="xpng" ContentType="image/x-png"/>',
    '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>',
    '</Types>',
  ].join('');

  const rootRels = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>',
    '</Relationships>',
  ].join('');

  const targets: Array<[string, string]> = [
    ['rIdImg1', 'media/img_a.png'],
    ['rIdImg2', 'media/img_b.png'],
    ['rIdImg3', 'media/img_shape.tiff'],
    ['rIdImg4', 'media/img_mc.jpg'],
    ['rIdImg5', 'media/img_vml.bmp'],
    ['rIdImg6', 'media/img_alt.xpng'],
    ['rIdImg7', 'media/img_choice.png'],
  ];
  const documentRels = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
    ...targets.map(
      ([id, target]) =>
        `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="${target}"/>`,
    ),
    '</Relationships>',
  ].join('');

  const entries = [
    { name: '[Content_Types].xml', data: Buffer.from(contentTypes) },
    { name: '_rels/.rels', data: Buffer.from(rootRels) },
    { name: 'word/document.xml', data: Buffer.from(documentXml) },
    { name: 'word/_rels/document.xml.rels', data: Buffer.from(documentRels) },
    ...Object.entries(media).map(([name, data]) => ({ name: `word/media/${name}`, data })),
  ];
  return zipStored(entries);
}

/** Raw RGB gradient used by the synthetic PDFs (160x100). */
function gradientPixels(width = 160, height = 100): Buffer {
  const pixels = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const index = (y * width + x) * 3;
      pixels[index] = Math.round((255 * x) / (width - 1));
      pixels[index + 1] = Math.round((255 * y) / (height - 1));
      pixels[index + 2] = 160;
    }
  }
  return pixels;
}

interface SyntheticPdf {
  pages: string[];
  image?: { width: number; height: number; pixels: Buffer };
}

/**
 * Builds a minimal, dependency-free PDF. Object layout: 1 catalog, 2 pages, 3 font, 4 image
 * (optional), then a page/content pair per page, so text and image extraction can be tested
 * without pypdf/pymupdf.
 */
function buildPdf({ pages, image }: SyntheticPdf): Buffer {
  const pageIds = pages.map((_page, index) => 5 + index * 2);
  const objects: Buffer[] = [
    Buffer.from('<< /Type /Catalog /Pages 2 0 R >>', 'latin1'),
    Buffer.from(
      `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pages.length} >>`,
      'latin1',
    ),
    Buffer.from('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>', 'latin1'),
  ];
  if (image) {
    objects.push(
      Buffer.concat([
        Buffer.from(
          `<< /Type /XObject /Subtype /Image /Width ${image.width} /Height ${image.height} ` +
            `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Length ${image.pixels.length} >>\nstream\n`,
          'latin1',
        ),
        image.pixels,
        Buffer.from('\nendstream', 'latin1'),
      ]),
    );
  }
  const xobjects = image ? ' /XObject << /Im1 4 0 R >>' : '';
  pages.forEach((content, index) => {
    objects.push(
      Buffer.from(
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] ` +
          `/Resources << /Font << /F1 3 0 R >>${xobjects} >> /Contents ${pageIds[index]! + 1} 0 R >>`,
        'latin1',
      ),
      Buffer.concat([
        Buffer.from(`<< /Length ${Buffer.byteLength(content, 'latin1')} >>\nstream\n`, 'latin1'),
        Buffer.from(content, 'latin1'),
        Buffer.from('\nendstream', 'latin1'),
      ]),
    );
  });

  const parts: Buffer[] = [Buffer.from('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n', 'latin1')];
  const offsets: number[] = [];
  let position = parts[0]!.length;
  objects.forEach((body, index) => {
    offsets.push(position);
    const chunk = Buffer.concat([
      Buffer.from(`${index + 1} 0 obj\n`, 'latin1'),
      body,
      Buffer.from('\nendobj\n', 'latin1'),
    ]);
    parts.push(chunk);
    position += chunk.length;
  });

  const xref = [
    'xref',
    `0 ${objects.length + 1}`,
    '0000000000 65535 f ',
    ...offsets.map((offset) => `${String(offset).padStart(10, '0')} 00000 n `),
    'trailer',
    `<< /Size ${objects.length + 1} /Root 1 0 R >>`,
    'startxref',
    String(position),
    '%%EOF',
    '',
  ].join('\n');
  parts.push(Buffer.from(xref, 'latin1'));
  return Buffer.concat(parts);
}

/** Builds a minimal but valid PDF with one embedded raw RGB image between two text blocks. */
function buildPdfWithImage(): Buffer {
  const content = [
    'BT /F1 18 Tf 72 720 Td (Heading Before Figure) Tj ET',
    'BT /F1 11 Tf 72 690 Td (Intro paragraph before the figure.) Tj ET',
    'q 340 0 0 220 140 360 cm /Im1 Do Q',
    'BT /F1 11 Tf 72 300 Td (Following paragraph after the figure.) Tj ET',
  ].join('\n');

  return buildPdf({
    pages: [content],
    image: { width: 160, height: 100, pixels: gradientPixels() },
  });
}

function digest(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex');
}

describePython('MarkItDown media helper (real Python)', () => {
  it('extracts grouped, shape-fill, AlternateContent, VML and BMP/TIFF images from DOCX', async () => {
    const root = tempDir();
    const mediaDir = path.join(root, 'generated-media');
    mkdirSync(mediaDir, { recursive: true });

    const generator = [
      'from PIL import Image',
      'import os',
      `out = ${JSON.stringify(mediaDir)}`,
      "Image.new('RGB', (40, 30), (220, 40, 40)).save(os.path.join(out, 'img_a.png'))",
      "Image.new('RGB', (42, 32), (40, 200, 60)).save(os.path.join(out, 'img_b.png'))",
      "Image.new('RGB', (44, 34), (30, 60, 220)).save(os.path.join(out, 'img_shape.tiff'))",
      "Image.new('RGB', (46, 36), (240, 200, 20)).save(os.path.join(out, 'img_mc.jpg'), quality=90)",
      "Image.new('RGB', (48, 38), (120, 40, 200)).save(os.path.join(out, 'img_vml.bmp'))",
      "Image.new('RGB', (50, 40), (20, 200, 200)).save(os.path.join(out, 'img_alt.png'))",
      "Image.new('RGB', (52, 42), (200, 60, 160)).save(os.path.join(out, 'img_choice.png'))",
    ].join('\n');
    const generated = spawnSync(MARKITDOWN_PYTHON!, ['-c', generator], { encoding: 'utf8' });
    expect(generated.status, generated.stderr).toBe(0);

    const media = {
      'img_a.png': readFileSync(path.join(mediaDir, 'img_a.png')),
      'img_b.png': readFileSync(path.join(mediaDir, 'img_b.png')),
      'img_shape.tiff': readFileSync(path.join(mediaDir, 'img_shape.tiff')),
      'img_mc.jpg': readFileSync(path.join(mediaDir, 'img_mc.jpg')),
      'img_vml.bmp': readFileSync(path.join(mediaDir, 'img_vml.bmp')),
      'img_alt.xpng': readFileSync(path.join(mediaDir, 'img_alt.png')),
      'img_choice.png': readFileSync(path.join(mediaDir, 'img_choice.png')),
    };

    const outputDir = path.join(root, 'out');
    const assetsDir = path.join(root, 'assets');
    mkdirSync(outputDir, { recursive: true });
    mkdirSync(assetsDir, { recursive: true });
    const inputPath = path.join(root, 'grouped.docx');
    writeFileSync(inputPath, buildDocx(media));

    const result = await parseWithMarkItDownCli({
      inputPath,
      outputDir,
      assetsDir,
      extension: '.docx',
      config: config(),
    });

    expect(result.assets).toHaveLength(7);
    const uniqueNames = new Set(result.assets.map((asset) => asset.fileName));
    expect(uniqueNames.size).toBe(7);
    for (const asset of result.assets) {
      expect(asset.extension).toBe('png');
      expect(result.markdown).toContain(`asset://${asset.fileName}`);
      const file = path.join(assetsDir, asset.fileName);
      expect(existsSync(file)).toBe(true);
      const bytes = readFileSync(file);
      expect(bytes.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    }
    const digests = new Set(
      result.assets.map((asset) => digest(readFileSync(path.join(assetsDir, asset.fileName)))),
    );
    expect(digests.size).toBe(7);
    expect(readdirSync(assetsDir)).toHaveLength(7);
    expect(result.markdown.match(/!\[/gu)).toHaveLength(7);
    expect(result.markdown).toContain('Grouped red');
    expect(result.markdown).toContain('alt (with brackets)');

    // `<mc:Choice>` without `<mc:Fallback>` must be promoted in place, not appended at the end.
    const betweenStart = result.markdown.indexOf('Paragraph between AlternateContent and Choice-only.');
    const betweenEnd = result.markdown.indexOf('Paragraph after Choice-only.');
    expect(betweenStart).toBeGreaterThanOrEqual(0);
    expect(betweenEnd).toBeGreaterThan(betweenStart);
    const between = result.markdown.slice(betweenStart, betweenEnd);
    expect(between).toMatch(/!\[[^\]]*\]\(asset:\/\/img_\d{3}\.png\)/u);
    expect(result.warnings.filter((warning) => /recover|document\.xml|already/iu.test(warning))).toEqual(
      [],
    );
    // Helper media must live beside the Markdown, never inside the published asset folder.
    expect(readdirSync(assetsDir).every((name) => /^img_\d{3}\.png$/u.test(name))).toBe(true);
  });

  it('extracts a PDF figure and interleaves it between the surrounding paragraphs', async () => {
    const root = tempDir();
    const outputDir = path.join(root, 'out');
    const assetsDir = path.join(root, 'assets');
    mkdirSync(outputDir, { recursive: true });
    mkdirSync(assetsDir, { recursive: true });
    const inputPath = path.join(root, 'figure.pdf');
    writeFileSync(inputPath, buildPdfWithImage());

    const result = await parseWithMarkItDownCli({
      inputPath,
      outputDir,
      assetsDir,
      extension: '.pdf',
      config: config(),
    });

    expect(result.assets).toHaveLength(1);
    const imageName = result.assets[0]!.fileName;
    expect(imageName).toMatch(/^img_\d{3}\.png$/u);
    expect(result.markdown).toContain(`asset://${imageName}`);
    const imageBytes = readFileSync(path.join(assetsDir, imageName));
    expect(imageBytes.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));

    const before = result.markdown.indexOf('Intro paragraph before the figure.');
    const image = result.markdown.indexOf(imageName);
    const after = result.markdown.indexOf('Following paragraph after the figure.');
    expect(before).toBeGreaterThanOrEqual(0);
    expect(after).toBeGreaterThan(before);
    expect(image).toBeGreaterThan(before);
    expect(image).toBeLessThan(after);
  });

  it('suppresses a header logo that repeats on every page, including the first ones', async () => {
    const root = tempDir();
    const outputDir = path.join(root, 'out');
    const assetsDir = path.join(root, 'assets');
    mkdirSync(outputDir, { recursive: true });
    mkdirSync(assetsDir, { recursive: true });
    const inputPath = path.join(root, 'logo.pdf');
    writeFileSync(
      inputPath,
      buildPdf({
        pages: [1, 2, 3].map((page) =>
          [
            'q 40 0 0 40 72 740 cm /Im1 Do Q',
            `BT /F1 12 Tf 72 700 Td (Page ${page} body paragraph.) Tj ET`,
          ].join('\n'),
        ),
        image: { width: 40, height: 40, pixels: gradientPixels(40, 40) },
      }),
    );

    const result = await parseWithMarkItDownCli({
      inputPath,
      outputDir,
      assetsDir,
      extension: '.pdf',
      config: config(),
    });

    expect(result.assets).toEqual([]);
    for (const page of [1, 2, 3]) {
      expect(result.markdown).toContain(`Page ${page} body paragraph.`);
    }
    expect(result.warnings.join('\n')).toMatch(/No raster or vector figures/u);
  });

  it('does not repeat table text when the same page also has an image', async () => {
    const root = tempDir();
    const outputDir = path.join(root, 'out');
    const assetsDir = path.join(root, 'assets');
    mkdirSync(outputDir, { recursive: true });
    mkdirSync(assetsDir, { recursive: true });
    const inputPath = path.join(root, 'table-figure.pdf');
    writeFileSync(
      inputPath,
      buildPdf({
        pages: [
          [
            '0.7 w',
            '72 500 m 372 500 l S',
            '72 470 m 372 470 l S',
            '72 440 m 372 440 l S',
            '72 440 m 72 500 l S',
            '222 440 m 222 500 l S',
            '372 440 m 372 500 l S',
            'BT /F1 10 Tf 80 480 Td (Cell North) Tj ET',
            'BT /F1 10 Tf 230 480 Td (Cell East) Tj ET',
            'BT /F1 10 Tf 80 450 Td (Cell South) Tj ET',
            'BT /F1 10 Tf 230 450 Td (Cell West) Tj ET',
            'q 200 0 0 130 200 200 cm /Im1 Do Q',
            'BT /F1 11 Tf 72 150 Td (Caption text below the table and figure.) Tj ET',
          ].join('\n'),
        ],
        image: { width: 160, height: 100, pixels: gradientPixels() },
      }),
    );

    const result = await parseWithMarkItDownCli({
      inputPath,
      outputDir,
      assetsDir,
      extension: '.pdf',
      config: config(),
    });

    expect(result.assets.length).toBeGreaterThanOrEqual(1);
    expect(result.markdown).toContain('| --- | --- |');
    for (const cell of ['Cell North', 'Cell East', 'Cell South', 'Cell West']) {
      expect(result.markdown.match(new RegExp(cell, 'gu'))).toHaveLength(1);
    }
    expect(result.markdown).toContain('Caption text below the table and figure.');
  });
});
