// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { detectTopicTypeFromXml } from '../src/store/editor-store/internals.js';
import {
  TopicAuthoringGuide,
  TopicGuideChip,
} from '../src/components/TopicAuthoringGuide.js';
import { en } from '../src/i18n/messages/en.js';
import { zhCN } from '../src/i18n/messages/zh-CN.js';

/**
 * Phase 25 Stage 1 follow-up — `<troubleshooting>` and `<glossentry>` must be recognised as
 * first-class topic types. They previously collapsed to `'topic'`, so the breadcrumb chip and the
 * authoring guide rendered the generic topic copy.
 */

const TROUBLESHOOTING_XML = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE troubleshooting PUBLIC "-//OASIS//DTD DITA Troubleshooting//EN" "troubleshooting.dtd">
<troubleshooting id="ts1"><title>Printer jams</title><troublebody><condition>Paper tray is empty</condition></troublebody></troubleshooting>`;

const GLOSSENTRY_XML = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE glossentry PUBLIC "-//OASIS//DTD DITA Glossary Entry//EN" "glossentry.dtd">
<glossentry id="g1"><glossterm>Widget</glossterm><glossdef>A small thing.</glossdef></glossentry>`;

afterEach(() => cleanup());

describe('detectTopicTypeFromXml', () => {
  it('detects troubleshooting and glossentry roots instead of falling back to topic', () => {
    expect(detectTopicTypeFromXml(TROUBLESHOOTING_XML, 'topic')).toBe('troubleshooting');
    expect(detectTopicTypeFromXml(GLOSSENTRY_XML, 'topic')).toBe('glossentry');
  });

  it('still detects the four original topic types', () => {
    expect(detectTopicTypeFromXml('<concept id="c"><title>C</title></concept>', 'topic')).toBe(
      'concept',
    );
    expect(detectTopicTypeFromXml('<task id="t"><title>T</title></task>', 'topic')).toBe('task');
    expect(detectTopicTypeFromXml('<reference id="r"><title>R</title></reference>', 'topic')).toBe(
      'reference',
    );
    expect(detectTopicTypeFromXml('<topic id="x"><title>X</title></topic>', 'topic')).toBe('topic');
  });

  it('reports bookmap as its own docType and keeps the file-kind shortcuts', () => {
    // Phase 25 Stage 3: `<bookmap>` is a first-class root, so a tab opens as `bookmap` instead of
    // collapsing into the plain `map` docType.
    expect(detectTopicTypeFromXml('<bookmap id="b"><title>B</title></bookmap>', 'topic')).toBe(
      'bookmap',
    );
    expect(detectTopicTypeFromXml('<map id="m"/>', 'ditamap')).toBe('map');
    expect(detectTopicTypeFromXml('<val/>', 'ditaval')).toBe('ditaval');
  });

  it('falls back to topic for an unknown root', () => {
    expect(detectTopicTypeFromXml('<mySpecialization id="s"/>', 'topic')).toBe('topic');
  });
});

describe('topic guide rendering for the new topic types', () => {
  it('renders the dedicated chip for troubleshooting and glossentry, not the generic topic one', () => {
    for (const type of ['troubleshooting', 'glossentry'] as const) {
      const { container, unmount } = render(
        React.createElement(TopicGuideChip, {
          docType: type,
          expanded: false,
          onToggle: () => {},
        }),
      );
      const chip = container.querySelector('[data-topic-guide-type]');
      expect(chip?.getAttribute('data-topic-guide-type')).toBe(type);
      expect(chip?.textContent).toContain(zhCN[`guide.${type}.badge`]);
      expect(chip?.textContent).not.toContain(zhCN['guide.topic.badge']);
      unmount();
    }
  });

  it('renders the dedicated authoring guide body', () => {
    for (const type of ['troubleshooting', 'glossentry'] as const) {
      const { container, unmount } = render(
        React.createElement(TopicAuthoringGuide, { docType: type }),
      );
      const guide = container.querySelector('[data-topic-guide-type]');
      expect(guide?.getAttribute('data-topic-guide-type')).toBe(type);
      expect(guide?.textContent).toContain(zhCN[`guide.${type}.purpose`]);
      expect(guide?.textContent).not.toContain(zhCN['guide.topic.purpose']);
      unmount();
    }
  });

  it('ships bilingual guide copy for both new types', () => {
    for (const type of ['troubleshooting', 'glossentry'] as const) {
      for (const key of [`guide.${type}.badge`, `guide.${type}.summary`, `guide.${type}.purpose`]) {
        const k = key as keyof typeof zhCN;
        expect(zhCN[k].trim().length).toBeGreaterThan(0);
        expect(en[k].trim().length).toBeGreaterThan(0);
      }
    }
  });
});
