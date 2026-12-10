import { Schema, type NodeSpec } from 'prosemirror-model';
import type {
  XmlAttributeEntry,
  XmlDeclaration,
  XmlPrologItem,
} from '../xml/types.js';

export type RawAttrs = XmlAttributeEntry[];

function baseAttrs(extra: Record<string, { default: unknown }> = {}) {
  return {
    rawAttrs: { default: [] as RawAttrs },
    namespaceURI: { default: null as string | null },
    ...extra,
  };
}

function attrsToDomDataset(tagName: string, rawAttrs: RawAttrs): Record<string, string> {
  const domAttrs: Record<string, string> = {
    'data-dita-tag': tagName,
  };
  for (const attr of rawAttrs) {
    if (attr.name === 'id') {
      domAttrs['data-dita-id'] = attr.value;
    } else if (attr.name === 'keyref') {
      domAttrs['data-dita-keyref'] = attr.value;
    } else if (attr.name === 'conref') {
      domAttrs['data-dita-conref'] = attr.value;
    } else if (attr.name === 'conkeyref') {
      domAttrs['data-dita-conkeyref'] = attr.value;
    } else if (attr.name === 'type') {
      domAttrs['data-dita-type'] = attr.value;
    }
  }
  return domAttrs;
}

/**
 * `NodeSpec` plus `prosemirror-gapcursor`'s `createGapCursor` flag.
 *
 * `GapCursor.valid($pos)` requires `closedBefore($pos) && closedAfter($pos)`, and "closed" means
 * `isAtom || isolating || createGapCursor` on the adjacent node. `createGapCursor` is a documented
 * gapcursor flag but is missing from `prosemirror-model`'s `NodeSpec` type, so a local narrow
 * extension (not `any`) carries it to the runtime schema.
 */
type GapCursorNodeSpec = NodeSpec & { createGapCursor?: boolean };

/** Gap/selection behaviour flags shared by the block spec factories. */
interface BlockGapOptions {
  /** Isolating blocks stop Backspace/Enter from leaking across the element boundary. */
  isolating?: boolean;
  /** Allow a `GapCursor` directly next to this node even when it is not isolating. */
  createGapCursor?: boolean;
}

function makeBlockContainerSpec(
  tagName: string,
  domTag: string,
  content = 'any_block*',
  group = 'any_block',
  options: BlockGapOptions = {},
): GapCursorNodeSpec {
  return {
    group,
    content,
    // Structural block containers are isolating so `prosemirror-gapcursor` treats their boundaries
    // as gap-cursor targets and Backspace/Enter never leak across the tag: the author can always
    // place the caret *outside* the element before deleting or pasting around it. Paragraphs
    // (`dita_p`, `xml_text_block`) deliberately stay non-isolating so Backspace still joins them;
    // they get `createGapCursor` instead, which makes their boundaries legal gap positions without
    // changing how Enter/Backspace split or merge them.
    isolating: options.isolating || undefined,
    createGapCursor: options.createGapCursor || undefined,
    attrs: baseAttrs(),
    toDOM(node) {
      return [domTag, attrsToDomDataset(tagName, node.attrs.rawAttrs as RawAttrs), 0];
    },
  };
}

function makeTextBlockSpec(
  tagName: string,
  domTag: string,
  options: {
    group?: string;
    code?: boolean;
    whitespace?: 'pre' | 'normal';
    isolating?: boolean;
    createGapCursor?: boolean;
  } = {},
): GapCursorNodeSpec {
  return {
    group: options.group ?? 'any_block',
    content: 'inline*',
    code: options.code,
    whitespace: options.whitespace,
    isolating: options.isolating,
    // Text blocks (`<p>`, `<title>`, `<cmd>`, `<dt>`, …) are the most common gap neighbours. Their
    // boundaries must accept a `GapCursor`, otherwise clicking a between-block divider jumps the
    // caret *inside* the next tag; `createGapCursor` does that without making them isolating.
    createGapCursor: options.createGapCursor ?? true,
    attrs: baseAttrs(),
    toDOM(node) {
      return [domTag, attrsToDomDataset(tagName, node.attrs.rawAttrs as RawAttrs), 0];
    },
  };
}

function makeInlineNodeSpec(tagName: string, domTag: string): NodeSpec {
  return {
    group: 'inline',
    inline: true,
    content: 'inline*',
    attrs: baseAttrs(),
    toDOM(node) {
      return [domTag, attrsToDomDataset(tagName, node.attrs.rawAttrs as RawAttrs), 0];
    },
  };
}

/**
 * Void atom block node for EMPTY DITA elements whose entire payload is an attribute
 * (`<glossPartOfSpeech value="noun"/>`, `<glossStatus value="preferred"/>`).
 * `rawAttrs` keeps the original attribute order; the node has no content hole, so the
 * serializer writes a self-closing element.
 */
function makeAtomValueSpec(tagName: string, domTag: string): NodeSpec {
  return {
    group: 'any_block',
    atom: true,
    selectable: true,
    attrs: baseAttrs(),
    toDOM(node) {
      const rawAttrs = node.attrs.rawAttrs as RawAttrs;
      const domAttrs = attrsToDomDataset(tagName, rawAttrs);
      const value = rawAttrs.find((attr) => attr.name === 'value')?.value;
      if (value !== undefined) domAttrs['data-dita-value'] = value;
      return [domTag, domAttrs];
    },
  };
}

const nodes: Record<string, GapCursorNodeSpec> = {
  doc: {
    content: 'any_block+',
    attrs: {
      xmlDeclaration: { default: null as XmlDeclaration | null },
      prolog: { default: [] as XmlPrologItem[] },
      epilog: { default: [] as XmlPrologItem[] },
    },
  },

  text: {
    group: 'inline',
  },

  // --- Implicit mixed-content textblock (emits NO wrapper XML tag on serialization) ---
  xml_text_block: {
    group: 'any_block',
    content: 'inline*',
    // Mixed-content text lives directly in `<li>`, `<note>`, `<entry>`, … so its boundaries are the
    // hottest gap-cursor spots; keep it non-isolating (Enter still splits it) and allow a gap.
    createGapCursor: true,
    toDOM() {
      return ['div', { 'data-dita-virtual': 'text-block' }, 0];
    },
  },

  // --- Lossless XML metadata nodes (comments, PIs, CDATA) ---
  xml_comment_block: {
    group: 'any_block',
    atom: true,
    attrs: {
      data: { default: '' },
    },
    toDOM(node) {
      return ['div', { 'data-xml-comment': 'true' }, `<!--${String(node.attrs.data)}-->`];
    },
  },

  xml_comment_inline: {
    group: 'inline',
    inline: true,
    atom: true,
    attrs: {
      data: { default: '' },
    },
    toDOM(node) {
      return ['span', { 'data-xml-comment': 'true' }, `<!--${String(node.attrs.data)}-->`];
    },
  },

  xml_pi_block: {
    group: 'any_block',
    atom: true,
    attrs: {
      target: { default: '' },
      data: { default: '' },
    },
    toDOM(node) {
      const target = String(node.attrs.target);
      const data = String(node.attrs.data);
      return ['div', { 'data-xml-pi': target }, data ? `<?${target} ${data}?>` : `<?${target}?>`];
    },
  },

  xml_pi_inline: {
    group: 'inline',
    inline: true,
    atom: true,
    attrs: {
      target: { default: '' },
      data: { default: '' },
    },
    toDOM(node) {
      const target = String(node.attrs.target);
      const data = String(node.attrs.data);
      return ['span', { 'data-xml-pi': target }, data ? `<?${target} ${data}?>` : `<?${target}?>`];
    },
  },

  xml_cdata_block: {
    group: 'any_block',
    atom: true,
    attrs: {
      data: { default: '' },
    },
    toDOM(node) {
      return ['pre', { 'data-xml-cdata': 'true' }, String(node.attrs.data)];
    },
  },

  xml_cdata_inline: {
    group: 'inline',
    inline: true,
    atom: true,
    // BUG-04: never expose the CDATA atom as a NodeSelection target. Clicking it should place a
    // text caret next to the atom instead of selecting it, because a NodeSelection is blindly
    // replaced by the next keystroke and would silently delete the `<![CDATA[...]]>` payload.
    selectable: false,
    attrs: {
      data: { default: '' },
    },
    toDOM(node) {
      return ['code', { 'data-xml-cdata': 'true' }, String(node.attrs.data)];
    },
  },

  // --- DITA 1.3 Topic roots ---
  dita_topic: makeBlockContainerSpec('topic', 'article'),
  dita_concept: makeBlockContainerSpec('concept', 'article'),
  dita_task: makeBlockContainerSpec('task', 'article'),
  dita_reference: makeBlockContainerSpec('reference', 'article'),
  /** OASIS DITA 1.3 `<troubleshooting>` root (troubleshooting.mod). */
  dita_troubleshooting: makeBlockContainerSpec('troubleshooting', 'article'),
  /** OASIS DITA 1.3 `<glossentry>` root (glossentry.mod). */
  dita_glossentry: makeBlockContainerSpec('glossentry', 'article'),

  // --- Troubleshooting structures (troubleshooting.mod) ---
  dita_troublebody: makeBlockContainerSpec('troublebody', 'section', 'any_block*', 'any_block', { isolating: true }),
  dita_condition: makeBlockContainerSpec('condition', 'section', 'any_block*', 'any_block', { isolating: true }),
  dita_troubleSolution: makeBlockContainerSpec('troubleSolution', 'section', 'any_block*', 'any_block', { isolating: true }),
  dita_cause: makeBlockContainerSpec('cause', 'section', 'any_block*', 'any_block', { isolating: true }),
  dita_remedy: makeBlockContainerSpec('remedy', 'section', 'any_block*', 'any_block', { isolating: true }),
  dita_responsibleParty: makeTextBlockSpec('responsibleParty', 'p'),

  // --- Glossary entry structures (glossentry.mod) ---
  dita_glossterm: makeTextBlockSpec('glossterm', 'h1'),
  dita_glossdef: makeBlockContainerSpec('glossdef', 'section', 'any_block*', 'any_block', { isolating: true }),
  dita_glossBody: makeBlockContainerSpec('glossBody', 'section', 'any_block*', 'any_block', { isolating: true }),
  dita_glossSurfaceForm: makeTextBlockSpec('glossSurfaceForm', 'p'),
  dita_glossUsage: makeTextBlockSpec('glossUsage', 'p'),
  dita_glossAlt: makeBlockContainerSpec('glossAlt', 'div', 'any_block*', 'any_block', { createGapCursor: true }),
  dita_glossAcronym: makeTextBlockSpec('glossAcronym', 'p'),
  dita_glossAbbreviation: makeTextBlockSpec('glossAbbreviation', 'p'),
  dita_glossShortForm: makeTextBlockSpec('glossShortForm', 'p'),
  dita_glossSynonym: makeTextBlockSpec('glossSynonym', 'p'),
  /**
   * `<glossPartOfSpeech>` / `<glossStatus>` are EMPTY elements in OASIS DITA 1.3: the whole
   * payload lives in `@value`. They are modeled as void atoms carrying `rawAttrs` so the
   * attribute order survives round-trip and the visual editor can render a read-only badge.
   */
  dita_glossPartOfSpeech: makeAtomValueSpec('glossPartOfSpeech', 'span'),
  dita_glossStatus: makeAtomValueSpec('glossStatus', 'span'),

  // --- Topic header & metadata ---
  dita_title: makeTextBlockSpec('title', 'h1'),
  /** DITA `<titlealts>` — optional alternate titles (`navtitle?`, `searchtitle?`). */
  dita_titlealts: makeBlockContainerSpec('titlealts', 'div'),
  dita_navtitle: makeTextBlockSpec('navtitle', 'div'),
  dita_searchtitle: makeTextBlockSpec('searchtitle', 'div'),
  dita_shortdesc: makeTextBlockSpec('shortdesc', 'p'),
  /** `<abstract>` is a shortdesc alternative for topics (`(abstract | shortdesc)?`). */
  dita_abstract: makeBlockContainerSpec('abstract', 'section', 'any_block*', 'any_block', {
    createGapCursor: true,
  }),
  dita_prolog: makeBlockContainerSpec('prolog', 'aside', 'any_block*', 'any_block', { isolating: true }),

  // --- Bodies & structural sections ---
  dita_body: makeBlockContainerSpec('body', 'section'),
  dita_conbody: makeBlockContainerSpec('conbody', 'section'),
  dita_taskbody: makeBlockContainerSpec('taskbody', 'section'),
  dita_refbody: makeBlockContainerSpec('refbody', 'section'),
  dita_section: makeBlockContainerSpec('section', 'section', 'any_block*', 'any_block', { isolating: true }),
  dita_example: makeBlockContainerSpec('example', 'section', 'any_block*', 'any_block', { isolating: true }),
  dita_refsyn: makeBlockContainerSpec('refsyn', 'section', 'any_block*', 'any_block', { isolating: true }),
  /** `<refbodydiv>` groups blocks/sections inside `<refbody>` like `<bodydiv>` does for `<body>`. */
  dita_refbodydiv: makeBlockContainerSpec('refbodydiv', 'div', 'any_block*', 'any_block', {
    createGapCursor: true,
  }),

  // --- Reference parameter tables (properties / prophead / property) ---
  dita_properties: makeBlockContainerSpec('properties', 'div'),
  dita_prophead: makeTextBlockSpec('prophead', 'div'),
  dita_property: makeTextBlockSpec('property', 'div'),

  // --- Task structures ---
  dita_prereq: makeBlockContainerSpec('prereq', 'section', 'any_block*', 'any_block', { isolating: true }),
  dita_context: makeBlockContainerSpec('context', 'section', 'any_block*', 'any_block', { isolating: true }),
  dita_steps: makeBlockContainerSpec('steps', 'ol', 'any_block*', 'any_block', { isolating: true }),
  dita_steps_unordered: makeBlockContainerSpec('steps-unordered', 'ul', 'any_block*', 'any_block', { isolating: true }),
  dita_step: makeBlockContainerSpec('step', 'li', 'any_block*', 'any_block', { createGapCursor: true }),
  dita_cmd: makeTextBlockSpec('cmd', 'p'),
  dita_info: makeBlockContainerSpec('info', 'div', 'any_block*', 'any_block', { createGapCursor: true }),
  dita_stepxmp: makeBlockContainerSpec('stepxmp', 'div', 'any_block*', 'any_block', {
    createGapCursor: true,
  }),
  dita_stepresult: makeBlockContainerSpec('stepresult', 'div', 'any_block*', 'any_block', {
    createGapCursor: true,
  }),
  dita_substeps: makeBlockContainerSpec('substeps', 'ol'),
  dita_substep: makeBlockContainerSpec('substep', 'li', 'any_block*', 'any_block', {
    createGapCursor: true,
  }),
  dita_choices: makeBlockContainerSpec('choices', 'ul'),
  dita_choice: makeBlockContainerSpec('choice', 'li', 'any_block*', 'any_block', {
    createGapCursor: true,
  }),
  dita_result: makeBlockContainerSpec('result', 'section', 'any_block*', 'any_block', { isolating: true }),
  dita_postreq: makeBlockContainerSpec('postreq', 'section', 'any_block*', 'any_block', { isolating: true }),
  /** `<tasktroubleshooting>` follows `<result>` in a taskbody. */
  dita_tasktroubleshooting: makeBlockContainerSpec('tasktroubleshooting', 'section', 'any_block*', 'any_block', { isolating: true }),
  /** `<steps-informal>` is a prose-only alternative to `<steps>` / `<steps-unordered>`. */
  dita_steps_informal: makeBlockContainerSpec('steps-informal', 'div', 'any_block*', 'any_block', { isolating: true }),
  /** `<stepsection>` groups steps without restarting numbering (`(stepsection?, step)+`). */
  dita_stepsection: makeBlockContainerSpec('stepsection', 'li'),
  dita_steptroubleshooting: makeBlockContainerSpec('steptroubleshooting', 'div', 'any_block*', 'any_block', {
    createGapCursor: true,
  }),
  dita_tutorialinfo: makeBlockContainerSpec('tutorialinfo', 'div', 'any_block*', 'any_block', {
    createGapCursor: true,
  }),
  /** `<itemgroup>` groups sibling items inside `info` / `stepxmp` / `tutorialinfo`. */
  dita_itemgroup: makeBlockContainerSpec('itemgroup', 'div', 'any_block*', 'any_block', {
    createGapCursor: true,
  }),
  /** `<choicetable>` rows (`chrow` / `choption` / `chdesc`) stay lossless passthrough children. */
  dita_choicetable: makeBlockContainerSpec('choicetable', 'div', 'any_block*', 'any_block', {
    createGapCursor: true,
  }),

  // --- Related links ---
  dita_related_links: makeBlockContainerSpec('related-links', 'nav', 'any_block*', 'any_block', { isolating: true }),
  dita_link: makeBlockContainerSpec('link', 'div', 'any_block*', 'any_block', { createGapCursor: true }),
  /** DITA `<linklist>` — titled group of links (topic.mod: title?, desc?, (linklist | link)*, linkinfo?). */
  dita_linklist: makeBlockContainerSpec('linklist', 'div', 'any_block*', 'any_block', {
    createGapCursor: true,
  }),
  /** DITA `<linkpool>` — title-less container of links (topic.mod: (linkpool | link)*). */
  dita_linkpool: makeBlockContainerSpec('linkpool', 'div', 'any_block*', 'any_block', {
    createGapCursor: true,
  }),
  /** DITA `<linkinfo>` — extra prose appended after a link list (topic.mod: desc.cnt). */
  dita_linkinfo: makeBlockContainerSpec('linkinfo', 'div', 'any_block*', 'any_block', {
    createGapCursor: true,
  }),

  // --- Common block elements ---
  dita_p: makeTextBlockSpec('p', 'p'),
  /**
   * Block-container variant of <p> when a DITA <p> contains nested block children (e.g. <ul>,
   * <codeblock>). `compactLayout` records that the original XML `<p>` was authored on a single
   * line (no `\n` / `\r` in any descendant text node) so the serializer can keep it on one line
   * on save (BUG-03). It is editor state only and never reaches `rawAttrs` or the XML output.
   */
  dita_p_block: {
    ...makeBlockContainerSpec('p', 'div', 'any_block*', 'any_block', { createGapCursor: true }),
    attrs: baseAttrs({ compactLayout: { default: false } }),
  },
  dita_note: makeBlockContainerSpec('note', 'aside', 'any_block*', 'any_block', { isolating: true }),
  dita_ul: makeBlockContainerSpec('ul', 'ul', 'any_block*', 'any_block', { isolating: true }),
  dita_ol: makeBlockContainerSpec('ol', 'ol', 'any_block*', 'any_block', { isolating: true }),
  dita_li: makeBlockContainerSpec('li', 'li', 'any_block*', 'any_block', { createGapCursor: true }),
  dita_dl: makeBlockContainerSpec('dl', 'dl', 'any_block*', 'any_block', { isolating: true }),
  dita_dlentry: makeBlockContainerSpec('dlentry', 'div', 'any_block*', 'any_block', {
    createGapCursor: true,
  }),
  dita_dt: makeTextBlockSpec('dt', 'dt'),
  dita_dd: makeBlockContainerSpec('dd', 'dd', 'any_block*', 'any_block', { createGapCursor: true }),
  dita_fig: makeBlockContainerSpec('fig', 'figure', 'any_block*', 'any_block', { isolating: true }),
  dita_desc: makeTextBlockSpec('desc', 'figcaption'),
  dita_codeblock: makeTextBlockSpec('codeblock', 'pre', { code: true, whitespace: 'pre', isolating: true }),
  dita_pre: makeTextBlockSpec('pre', 'pre', { code: true, whitespace: 'pre', isolating: true }),
  /** Block image (`placement="break"` or direct child of `<fig>`/`<figgroup>`); isolating so
   *  editing commands never merge prose across the figure boundary. */
  dita_image_block: makeTextBlockSpec('image', 'figure', { isolating: true }),
  /** DITA 1.3 `<conbodydiv>` — groups sections/examples inside `<conbody>`. */
  dita_conbodydiv: makeBlockContainerSpec('conbodydiv', 'div', 'any_block*', 'any_block', {
    createGapCursor: true,
  }),
  /** DITA `<bodydiv>` — title-less group of body content (topic.mod: blocks | section | bodydiv). */
  dita_bodydiv: makeBlockContainerSpec('bodydiv', 'div', 'any_block*', 'any_block', {
    createGapCursor: true,
  }),
  /** DITA 1.3 `<sectiondiv>` — groups blocks inside `<section>`. */
  dita_sectiondiv: makeBlockContainerSpec('sectiondiv', 'div', 'any_block*', 'any_block', {
    createGapCursor: true,
  }),

  // --- Simpletable ---
  dita_simpletable: makeBlockContainerSpec('simpletable', 'table', 'any_block*', 'any_block', { isolating: true }),
  dita_sthead: makeBlockContainerSpec('sthead', 'tr'),
  dita_strow: makeBlockContainerSpec('strow', 'tr'),
  dita_stentry: makeBlockContainerSpec('stentry', 'td', 'any_block*', 'any_block', { isolating: true }),

  // --- OASIS CALS Table ---
  cals_table: makeBlockContainerSpec('table', 'div', 'any_block*', 'any_block', { isolating: true }),
  cals_tgroup: {
    group: 'any_block',
    content: 'any_block*',
    attrs: baseAttrs({
      cols: { default: 1 },
    }),
    toDOM(node) {
      return [
        'table',
        {
          ...attrsToDomDataset('tgroup', node.attrs.rawAttrs as RawAttrs),
          'data-cals-cols': String(node.attrs.cols),
        },
        0,
      ];
    },
  },
  cals_colspec: {
    group: 'any_block',
    atom: true,
    attrs: baseAttrs({
      colnum: { default: 1 },
      colname: { default: '' },
      colwidth: { default: null as string | null },
    }),
    toDOM(node) {
      return [
        'col',
        {
          'data-dita-tag': 'colspec',
          'data-colname': String(node.attrs.colname),
        },
      ];
    },
  },
  cals_thead: makeBlockContainerSpec('thead', 'thead'),
  cals_tbody: makeBlockContainerSpec('tbody', 'tbody'),
  cals_row: makeBlockContainerSpec('row', 'tr'),
  cals_entry: {
    group: 'any_block',
    content: 'any_block*',
    isolating: true,
    attrs: baseAttrs({
      colspan: { default: 1 },
      rowspan: { default: 1 },
    }),
    toDOM(node) {
      const domAttrs: Record<string, string> = attrsToDomDataset(
        'entry',
        node.attrs.rawAttrs as RawAttrs,
      );
      if (Number(node.attrs.colspan) > 1) {
        domAttrs.colspan = String(node.attrs.colspan);
      }
      if (Number(node.attrs.rowspan) > 1) {
        domAttrs.rowspan = String(node.attrs.rowspan);
      }
      return ['td', domAttrs, 0];
    },
  },

  // --- Core DITA 1.3 inline elements ---
  dita_b: makeInlineNodeSpec('b', 'strong'),
  dita_i: makeInlineNodeSpec('i', 'em'),
  dita_u: makeInlineNodeSpec('u', 'u'),
  dita_codeph: makeInlineNodeSpec('codeph', 'code'),
  dita_uicontrol: makeInlineNodeSpec('uicontrol', 'span'),
  dita_filepath: makeInlineNodeSpec('filepath', 'code'),
  dita_varname: makeInlineNodeSpec('varname', 'var'),
  dita_ph: makeInlineNodeSpec('ph', 'span'),
  dita_keyword: makeInlineNodeSpec('keyword', 'span'),
  dita_xref: makeInlineNodeSpec('xref', 'a'),
  dita_fn: makeInlineNodeSpec('fn', 'span'),
  /** Block-containing variant of inline <fn> (e.g., <fn><p>...</p></fn>). */
  dita_fn_block: {
    group: 'inline',
    inline: true,
    atom: true,
    content: 'any_block*',
    attrs: baseAttrs(),
    toDOM(node) {
      return ['span', attrsToDomDataset('fn', node.attrs.rawAttrs as RawAttrs), 0];
    },
  },
  dita_image_inline: makeInlineNodeSpec('image', 'span'),
  dita_alt: makeInlineNodeSpec('alt', 'span'),
  dita_cmdname: makeInlineNodeSpec('cmdname', 'code'),
  dita_parmname: makeInlineNodeSpec('parmname', 'code'),
  dita_userinput: makeInlineNodeSpec('userinput', 'kbd'),
  dita_systemoutput: makeInlineNodeSpec('systemoutput', 'samp'),
  dita_wintitle: makeInlineNodeSpec('wintitle', 'span'),
  dita_menucascade: makeInlineNodeSpec('menucascade', 'span'),
  dita_term: makeInlineNodeSpec('term', 'dfn'),
  dita_option: makeInlineNodeSpec('option', 'code'),
  dita_apiname: makeInlineNodeSpec('apiname', 'code'),
  dita_cite: makeInlineNodeSpec('cite', 'cite'),
  dita_msgnum: makeInlineNodeSpec('msgnum', 'code'),
  dita_proptypehd: makeInlineNodeSpec('proptypehd', 'strong'),
  dita_propvaluehd: makeInlineNodeSpec('propvaluehd', 'strong'),
  dita_propdeschd: makeInlineNodeSpec('propdeschd', 'strong'),
  dita_proptype: makeInlineNodeSpec('proptype', 'code'),
  dita_propvalue: makeInlineNodeSpec('propvalue', 'code'),
  dita_propdesc: makeInlineNodeSpec('propdesc', 'span'),
  /**
   * OASIS DITA 1.3 `<abbreviated-form>` — EMPTY inline element whose display text comes from
   * the referenced `<glossentry>` key (`@keyref`). Modeled as an inline node (never a Mark) so
   * `@keyref` / `@outputclass` stay in `rawAttrs` and the element can stay empty.
   */
  dita_abbreviated_form: makeInlineNodeSpec('abbreviated-form', 'abbr'),

  // --- Passthrough fallback nodes for unknown / specialized DITA elements ---
  unknown_block: {
    group: 'any_block',
    content: 'any_block*',
    isolating: true,
    attrs: baseAttrs({
      tagName: { default: '' },
      preserveWhitespace: { default: false },
    }),
    toDOM(node) {
      const tagName = String(node.attrs.tagName);
      return [
        'div',
        {
          ...attrsToDomDataset(tagName, node.attrs.rawAttrs as RawAttrs),
          'data-dita-unknown': 'block',
        },
        0,
      ];
    },
  },

  /** Whitespace-preserving variant of unknown_block (e.g., <screen>, <lines>, <msgblock>, or xml:space="preserve"). */
  unknown_pre_block: {
    group: 'any_block',
    content: 'inline*',
    code: true,
    whitespace: 'pre',
    isolating: true,
    attrs: baseAttrs({
      tagName: { default: '' },
    }),
    toDOM(node) {
      const tagName = String(node.attrs.tagName);
      return [
        'pre',
        {
          ...attrsToDomDataset(tagName, node.attrs.rawAttrs as RawAttrs),
          'data-dita-unknown': 'pre-block',
        },
        0,
      ];
    },
  },

  unknown_inline: {
    group: 'inline',
    inline: true,
    content: 'inline*',
    attrs: baseAttrs({
      tagName: { default: '' },
    }),
    toDOM(node) {
      const tagName = String(node.attrs.tagName);
      return [
        'span',
        {
          ...attrsToDomDataset(tagName, node.attrs.rawAttrs as RawAttrs),
          'data-dita-unknown': 'inline',
        },
        0,
      ];
    },
  },

  /** Block-containing variant of unknown_inline when an inline specialized tag contains block children. */
  unknown_inline_block: {
    group: 'inline',
    inline: true,
    atom: true,
    content: 'any_block*',
    attrs: baseAttrs({
      tagName: { default: '' },
    }),
    toDOM(node) {
      const tagName = String(node.attrs.tagName);
      return [
        'span',
        {
          ...attrsToDomDataset(tagName, node.attrs.rawAttrs as RawAttrs),
          'data-dita-unknown': 'inline-block',
        },
        0,
      ];
    },
  },
};

export const ditaSchema = new Schema({ nodes, marks: {} });
