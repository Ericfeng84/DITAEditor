import { describe, expect, it } from 'vitest';
import {
  createTopicTemplate,
  DitaSemanticIndex,
  extractDitaDocumentTitle,
  extractDitaTopicType,
  getPmDocTitle,
  pmDocToXml,
  validateChildSequence,
  xmlToPmDoc,
  type GlossaryEntrySummary,
  type RawAttrs,
  type StructureIssue,
} from '../src/index.js';

const codes = (issues: readonly StructureIssue[]): string[] => issues.map((issue) => issue.code);

/* ------------------------------------------------------------------------------------------ */
/* Golden XML                                                                                  */
/* ------------------------------------------------------------------------------------------ */

const TROUBLESHOOTING_XML = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE troubleshooting PUBLIC "-//OASIS//DTD DITA Troubleshooting//EN" "troubleshooting.dtd">
<?xml-model href="urn:oasis:names:tc:dita:xsd:troubleshooting.xsd" type="application/xml"?>
<!-- Phase 25 Stage 1 golden troubleshooting topic -->
<troubleshooting id="ts_conn_refused" xml:lang="zh-CN" outputclass="golden">
  <title>排查校验服务连接被拒绝错误</title>
  <shortdesc>保存文档时底部问题面板提示连接被拒绝。</shortdesc>
  <prolog>
    <metadata>
      <keywords>
        <keyword>troubleshooting</keyword>
      </keywords>
    </metadata>
  </prolog>
  <troublebody>
    <condition id="cond_err">
      <p>保存文档时底部问题面板提示 <systemoutput translate="no" dir="ltr">ECONNREFUSED 127.0.0.1:8090</systemoutput>。</p>
    </condition>
    <troubleSolution id="sol_worker">
      <cause id="cause_worker">
        <title>可能原因</title>
        <p>常驻 Java Worker 容器尚未启动完成。</p>
      </cause>
      <remedy id="remedy_worker">
        <title>解决步骤</title>
        <responsibleParty>运维工程师</responsibleParty>
        <steps>
          <step>
            <cmd>检查容器状态：<cmdname>docker compose ps</cmdname>。</cmd>
          </step>
        </steps>
      </remedy>
    </troubleSolution>
  </troublebody>
  <related-links>
    <link keyref="gloss_dita" scope="local" format="dita"/>
  </related-links>
</troubleshooting>
`;

const GLOSSENTRY_XML = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE glossentry PUBLIC "-//OASIS//DTD DITA Glossary Entry//EN" "glossentry.dtd">
<!-- Phase 25 Stage 1 golden glossary entry -->
<glossentry id="gloss_dita" xml:lang="zh-CN">
  <glossterm>DITA</glossterm>
  <glossdef>
    <p>Darwin Information Typing Architecture，一种基于主题的模块化技术写作架构。</p>
  </glossdef>
  <prolog>
    <metadata>
      <keywords>
        <keyword>glossary</keyword>
      </keywords>
    </metadata>
  </prolog>
  <glossBody>
    <glossPartOfSpeech value="noun"/>
    <glossStatus value="preferred"/>
    <glossSurfaceForm>DITA</glossSurfaceForm>
    <glossUsage>在技术文档中首次出现时建议使用完整形式。</glossUsage>
    <glossAlt>
      <glossAcronym>DITA</glossAcronym>
      <glossSynonym>Darwin Information Typing Architecture</glossSynonym>
    </glossAlt>
  </glossBody>
</glossentry>
`;

const ABBREVIATED_FORM_XML = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE concept PUBLIC "-//OASIS//DTD DITA Concept//EN" "concept.dtd">
<concept id="c_abbrev">
  <title>Abbreviated Form Usage</title>
  <conbody>
    <p>See <abbreviated-form keyref="gloss_dita"/> and <term keyref="gloss_dita">DITA</term>.</p>
  </conbody>
</concept>
`;

/* ------------------------------------------------------------------------------------------ */
/* Lossless round-trip                                                                         */
/* ------------------------------------------------------------------------------------------ */

describe('troubleshooting / glossentry lossless round-trip', () => {
  it('round-trips a rich troubleshooting topic byte-for-byte', () => {
    const { pmDoc } = xmlToPmDoc(TROUBLESHOOTING_XML);

    const root = pmDoc.firstChild!;
    expect(root.type.name).toBe('dita_troubleshooting');

    const tagNames: string[] = [];
    pmDoc.descendants((node) => {
      tagNames.push(node.type.name);
    });
    expect(tagNames).toContain('dita_troublebody');
    expect(tagNames).toContain('dita_condition');
    expect(tagNames).toContain('dita_troubleSolution');
    expect(tagNames).toContain('dita_cause');
    expect(tagNames).toContain('dita_remedy');
    expect(tagNames).toContain('dita_responsibleParty');

    // Attribute order survives verbatim (id -> xml:lang -> outputclass).
    const rootAttrs = root.attrs.rawAttrs as RawAttrs;
    expect(rootAttrs.map((attr) => attr.name)).toEqual(['id', 'xml:lang', 'outputclass']);

    expect(pmDocToXml(pmDoc)).toBe(TROUBLESHOOTING_XML);
  });

  it('round-trips a rich glossentry topic byte-for-byte, including atom value elements', () => {
    const { pmDoc } = xmlToPmDoc(GLOSSENTRY_XML);

    const root = pmDoc.firstChild!;
    expect(root.type.name).toBe('dita_glossentry');

    const partOfSpeech: { attrs: Record<string, unknown>; isAtom: boolean; childCount: number }[] = [];
    pmDoc.descendants((node) => {
      if (node.type.name === 'dita_glossPartOfSpeech' || node.type.name === 'dita_glossStatus') {
        partOfSpeech.push({ attrs: node.attrs, isAtom: node.isAtom, childCount: node.childCount });
      }
    });
    expect(partOfSpeech).toHaveLength(2);
    expect(partOfSpeech.every((node) => node.isAtom && node.childCount === 0)).toBe(true);
    expect((partOfSpeech[0]!.attrs.rawAttrs as RawAttrs).map((a) => [a.name, a.value])).toEqual([
      ['value', 'noun'],
    ]);
    expect((partOfSpeech[1]!.attrs.rawAttrs as RawAttrs).map((a) => [a.name, a.value])).toEqual([
      ['value', 'preferred'],
    ]);

    expect(pmDocToXml(pmDoc)).toBe(GLOSSENTRY_XML);
  });

  it('models <abbreviated-form> as an empty inline node (never a Mark) and keeps @keyref', () => {
    const { pmDoc } = xmlToPmDoc(ABBREVIATED_FORM_XML);

    let abbreviatedForm: { attrs: Record<string, unknown>; isInline: boolean; childCount: number } | null =
      null;
    pmDoc.descendants((node) => {
      if (node.type.name === 'dita_abbreviated_form') {
        abbreviatedForm = {
          attrs: node.attrs,
          isInline: node.isInline,
          childCount: node.childCount,
        };
      }
    });

    expect(abbreviatedForm).not.toBeNull();
    expect(abbreviatedForm!.isInline).toBe(true);
    expect(abbreviatedForm!.childCount).toBe(0);
    expect((abbreviatedForm!.attrs.rawAttrs as RawAttrs).map((a) => [a.name, a.value])).toEqual([
      ['keyref', 'gloss_dita'],
    ]);

    expect(pmDocToXml(pmDoc)).toBe(ABBREVIATED_FORM_XML);
  });

  it('keeps serialization idempotent for both topic types', () => {
    for (const xml of [TROUBLESHOOTING_XML, GLOSSENTRY_XML, ABBREVIATED_FORM_XML]) {
      const once = pmDocToXml(xmlToPmDoc(xml).pmDoc);
      const twice = pmDocToXml(xmlToPmDoc(once).pmDoc);
      expect(twice).toBe(once);
    }
  });
});

/* ------------------------------------------------------------------------------------------ */
/* Ordered content models                                                                      */
/* ------------------------------------------------------------------------------------------ */

describe('DITA 1.3 sequence model for troubleshooting', () => {
  it('accepts the canonical troubleshooting sequence', () => {
    expect(
      validateChildSequence('troubleshooting', [
        'title',
        'shortdesc',
        'prolog',
        'troublebody',
        'related-links',
      ]),
    ).toEqual([]);
  });

  it('requires <title> and flags an out-of-order <troublebody>', () => {
    expect(codes(validateChildSequence('troubleshooting', []))).toContain('missing-required-child');
    expect(
      codes(validateChildSequence('troubleshooting', ['troublebody', 'title'])),
    ).toContain('child-out-of-order');
  });

  it('requires at least one <troubleSolution> inside <troublebody>', () => {
    expect(validateChildSequence('troublebody', ['condition', 'troubleSolution'])).toEqual([]);
    expect(codes(validateChildSequence('troublebody', ['condition']))).toContain(
      'missing-required-child',
    );
    expect(codes(validateChildSequence('troublebody', ['troubleSolution', 'condition']))).toContain(
      'child-out-of-order',
    );
  });

  it('allows many <cause> followed by an optional <remedy>', () => {
    expect(validateChildSequence('troubleSolution', ['cause', 'cause', 'remedy'])).toEqual([]);
    expect(validateChildSequence('troubleSolution', [])).toEqual([]);
    expect(codes(validateChildSequence('troubleSolution', ['remedy', 'cause']))).toContain(
      'child-out-of-order',
    );
  });

  it('requires exactly one step container inside <remedy>', () => {
    expect(
      validateChildSequence('remedy', ['title', 'responsibleParty', 'steps']),
    ).toEqual([]);
    expect(codes(validateChildSequence('remedy', ['title']))).toContain('missing-required-child');
    expect(
      codes(validateChildSequence('remedy', ['steps', 'steps-unordered'])),
    ).toContain('slot-exclusive');
  });
});

describe('DITA 1.3 sequence model for glossentry', () => {
  it('accepts the canonical glossentry sequence', () => {
    expect(
      validateChildSequence('glossentry', ['glossterm', 'glossdef', 'prolog', 'glossBody']),
    ).toEqual([]);
  });

  it('requires <glossterm> and flags a reversed <glossdef>/<prolog> pair', () => {
    expect(codes(validateChildSequence('glossentry', []))).toContain('missing-required-child');
    expect(codes(validateChildSequence('glossentry', ['glossterm', 'prolog', 'glossdef']))).toContain(
      'child-out-of-order',
    );
  });

  it('keeps undeclared tags transparent (lossless passthrough, never a hard block)', () => {
    // `<title>` is not part of the OASIS `glossentry.content` model, but unknown/specialized
    // elements must stay lossless: the sequence model guides, it never blocks.
    expect(validateChildSequence('glossentry', ['glossterm', 'title'])).toEqual([]);
  });

  it('accepts the canonical glossBody sequence and flags reversed glossAlt ordering', () => {
    expect(
      validateChildSequence('glossBody', [
        'glossPartOfSpeech',
        'glossStatus',
        'glossSurfaceForm',
        'glossUsage',
        'glossAlt',
      ]),
    ).toEqual([]);
    expect(
      codes(validateChildSequence('glossBody', ['glossSurfaceForm', 'glossStatus'])),
    ).toContain('child-out-of-order');
  });

  it('models the glossAlt alternate-form slot as exclusive', () => {
    expect(validateChildSequence('glossAlt', ['glossAcronym', 'glossStatus'])).toEqual([]);
    expect(codes(validateChildSequence('glossAlt', ['glossAcronym', 'glossShortForm']))).toContain(
      'slot-exclusive',
    );
  });
});

/* ------------------------------------------------------------------------------------------ */
/* Titles & topic types                                                                        */
/* ------------------------------------------------------------------------------------------ */

describe('glossentry title extraction', () => {
  it('uses <glossterm> when the root has no <title>', () => {
    expect(extractDitaDocumentTitle(GLOSSENTRY_XML)).toBe('DITA');
    expect(getPmDocTitle(xmlToPmDoc(GLOSSENTRY_XML).pmDoc)).toBe('DITA');
  });

  it('still prefers <title> for regular topics', () => {
    expect(extractDitaDocumentTitle(TROUBLESHOOTING_XML)).toBe('排查校验服务连接被拒绝错误');
    expect(getPmDocTitle(xmlToPmDoc(TROUBLESHOOTING_XML).pmDoc)).toBe('排查校验服务连接被拒绝错误');
  });

  it('reports the modeled topic type for both new roots', () => {
    expect(extractDitaTopicType(TROUBLESHOOTING_XML)).toBe('troubleshooting');
    expect(extractDitaTopicType(GLOSSENTRY_XML)).toBe('glossentry');
  });
});

/* ------------------------------------------------------------------------------------------ */
/* Templates                                                                                   */
/* ------------------------------------------------------------------------------------------ */

describe('troubleshooting / glossentry topic templates', () => {
  it('creates a well-formed bilingual troubleshooting template', () => {
    for (const locale of ['zh-CN', 'en'] as const) {
      const xml = createTopicTemplate('troubleshooting', { id: 'ts_new', locale });
      expect(xml).toContain(
        '<!DOCTYPE troubleshooting PUBLIC "-//OASIS//DTD DITA Troubleshooting//EN" "troubleshooting.dtd">',
      );
      expect(xml).toContain('<troubleshooting id="ts_new"');
      expect(xml).toContain('<troublebody>');
      expect(xml).toContain('<condition>');
      expect(xml).toContain('<troubleSolution>');
      expect(xml).toContain('<cause>');
      expect(xml).toContain('<remedy>');
      expect(xml).toContain('<cmd>');
      expect(() => xmlToPmDoc(xml)).not.toThrow();
      expect(pmDocToXml(xmlToPmDoc(xml).pmDoc)).toBe(xml);
    }
  });

  it('creates a well-formed bilingual glossentry template without <title>', () => {
    for (const locale of ['zh-CN', 'en'] as const) {
      const xml = createTopicTemplate('glossentry', { id: 'gloss_new', locale });
      expect(xml).toContain(
        '<!DOCTYPE glossentry PUBLIC "-//OASIS//DTD DITA Glossary Entry//EN" "glossentry.dtd">',
      );
      expect(xml).toContain('<glossentry id="gloss_new"');
      expect(xml).toContain('<glossterm>');
      expect(xml).toContain('<glossdef>');
      expect(xml).toContain('<glossPartOfSpeech value="noun"/>');
      expect(xml).toContain('<glossStatus value="preferred"/>');
      expect(xml).not.toContain('<title>');
      expect(() => xmlToPmDoc(xml)).not.toThrow();
      expect(pmDocToXml(xmlToPmDoc(xml).pmDoc)).toBe(xml);
    }
  });
});

/* ------------------------------------------------------------------------------------------ */
/* Semantics                                                                                   */
/* ------------------------------------------------------------------------------------------ */

const WORKSPACE: Record<string, string> = {
  'root.ditamap': `<?xml version="1.0" encoding="UTF-8"?>
<map id="root_map">
  <title>Root Map</title>
  <keydef keys="gloss_dita" href="glossary/dita.dita" format="dita"/>
  <topicref href="topics/usage.dita"/>
</map>`,
  'glossary/dita.dita': GLOSSENTRY_XML,
  'topics/usage.dita': ABBREVIATED_FORM_XML,
};

function createIndex(files: Record<string, string> = WORKSPACE): DitaSemanticIndex {
  const index = new DitaSemanticIndex();
  index.loadFiles(files);
  return index;
}

describe('DitaSemanticIndex glossary indexing', () => {
  it('indexes a GlossaryEntrySummary for a <glossentry> topic', () => {
    const index = createIndex();
    const summary = index.getGlossaryEntry('glossary/dita.dita');

    expect(summary).not.toBeNull();
    const glossary = summary as GlossaryEntrySummary;
    expect(glossary.filePath).toBe('glossary/dita.dita');
    expect(glossary.id).toBe('gloss_dita');
    expect(glossary.term).toBe('DITA');
    expect(glossary.definition).toContain('Darwin Information Typing Architecture');
    expect(glossary.partOfSpeech).toBe('noun');
    expect(glossary.status).toBe('preferred');
    expect(glossary.surfaceForm).toBe('DITA');
    expect(glossary.acronym).toBe('DITA');
    expect(glossary.usage).toContain('首次出现');
    expect(glossary.synonyms).toEqual(['Darwin Information Typing Architecture']);

    expect(index.getGlossaryEntry('topics/usage.dita')).toBeNull();
    expect(index.getGlossaryEntries().map((entry) => entry.filePath)).toEqual([
      'glossary/dita.dita',
    ]);
  });

  it('attaches the glossary summary to a resolved <term keyref>', () => {
    const index = createIndex();
    const result = index.resolveKeyref('gloss_dita', 'root.ditamap');

    expect(result.status).toBe('resolved');
    expect(result.targetFilePath).toBe('glossary/dita.dita');
    expect(result.glossary?.term).toBe('DITA');
  });

  it('resolves <abbreviated-form keyref> display text with surfaceForm > acronym > glossterm', () => {
    const index = createIndex();
    const overlay = index.buildDocumentOverlay('topics/usage.dita', 'root.ditamap');
    const resolved = overlay.keyrefs['gloss_dita'];

    expect(resolved).toBeDefined();
    expect(resolved!.status).toBe('resolved');
    expect(resolved!.glossary?.term).toBe('DITA');
    expect(resolved!.resolvedText).toBe('DITA');
  });

  it('falls back to <glossAcronym> then <glossterm> when <glossSurfaceForm> is absent', () => {
    const withoutSurfaceForm = GLOSSENTRY_XML.replace(
      '    <glossSurfaceForm>DITA</glossSurfaceForm>\n',
      '',
    );
    const index = createIndex({ ...WORKSPACE, 'glossary/dita.dita': withoutSurfaceForm });
    expect(index.buildDocumentOverlay('topics/usage.dita', 'root.ditamap').keyrefs['gloss_dita']!
      .resolvedText).toBe('DITA');

    const withoutAcronym = withoutSurfaceForm.replace(
      '      <glossAcronym>DITA</glossAcronym>\n',
      '',
    );
    const fallbackIndex = createIndex({ ...WORKSPACE, 'glossary/dita.dita': withoutAcronym });
    expect(
      fallbackIndex.buildDocumentOverlay('topics/usage.dita', 'root.ditamap').keyrefs['gloss_dita']!
        .resolvedText,
    ).toBe('DITA');
  });

  it('re-indexes the glossary summary through cloneWithOverlay without touching the baseline', () => {
    const base = createIndex();
    const clone = base.cloneWithOverlay([
      {
        op: 'edit',
        filePath: 'glossary/dita.dita',
        content: GLOSSENTRY_XML.replace('<glossterm>DITA</glossterm>', '<glossterm>DITA 1.3</glossterm>'),
      },
    ]);

    expect(clone.getGlossaryEntry('glossary/dita.dita')?.term).toBe('DITA 1.3');
    expect(base.getGlossaryEntry('glossary/dita.dita')?.term).toBe('DITA');
    expect(clone.resolveKeyref('gloss_dita', 'root.ditamap').glossary?.term).toBe('DITA 1.3');
  });

  it('drops the glossary summary when a glossentry is deleted or becomes malformed', () => {
    const base = createIndex();
    const deleted = base.cloneWithOverlay([{ op: 'delete', filePath: 'glossary/dita.dita' }]);
    expect(deleted.getGlossaryEntry('glossary/dita.dita')).toBeNull();

    const malformed = base.cloneWithOverlay([
      { op: 'edit', filePath: 'glossary/dita.dita', content: '<glossentry><glossterm>Broken' },
    ]);
    expect(malformed.getGlossaryEntry('glossary/dita.dita')).toBeNull();
  });

  it('indexes <abbreviated-form keyref> as a keyref edge in the reference graph', () => {
    const index = createIndex();
    const edges = index.getReferenceGraph().getFileEdges('topics/usage.dita');

    const abbreviatedEdges = edges.filter(
      (edge) => edge.kind === 'keyref' && edge.sourceTagName === 'abbreviated-form',
    );
    expect(abbreviatedEdges).toHaveLength(1);
    expect(abbreviatedEdges[0]!.attrName).toBe('keyref');
    expect(abbreviatedEdges[0]!.rawValue).toBe('gloss_dita');
    expect(abbreviatedEdges[0]!.targetKeyName).toBe('gloss_dita');
  });
});
