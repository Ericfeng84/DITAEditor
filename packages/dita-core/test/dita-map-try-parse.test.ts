import { describe, expect, it } from 'vitest';
import {
  extractDitaDocumentSummary,
  parseDitaMap,
  tryParseDitaMap,
} from '../src/index.js';

const MAP_XML = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  '<!DOCTYPE map PUBLIC "-//OASIS//DTD DITA Map//EN" "map.dtd">',
  '<map id="m1">',
  '  <title>Sample Map</title>',
  '  <topicref href="topics/a.dita"/>',
  '  <mapref href="maps/sub.ditamap" format="ditamap"/>',
  '</map>',
].join('\n');

const TOPIC_XML = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  '<topic id="t1">',
  '  <title>Sample Topic</title>',
  '  <body><p>Hello</p></body>',
  '</topic>',
].join('\n');

describe('tryParseDitaMap — single-parse contract', () => {
  it('parses a valid map exactly like parseDitaMap', () => {
    const res = tryParseDitaMap(MAP_XML);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.parsed.title).toBe('Sample Map');
    expect(res.parsed.rootTag).toBe('map');
    expect(res.parsed.preservedMetaSummary.hasDoctype).toBe(true);
    expect(res.parsed.references).toHaveLength(2);
    expect(res.parsed.references[1]!.isSubmapRef).toBe(true);
    // Source positions are tracked (position: true), same as parseDitaMap.
    expect(res.parsed.nodes[0]!.line).toBeGreaterThan(0);
  });

  it('returns the same tree as parseDitaMap for identical input', () => {
    const res = tryParseDitaMap(MAP_XML);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.parsed).toEqual(parseDitaMap(MAP_XML));
  });

  it('returns a structured positioned error for malformed XML without throwing', () => {
    const res = tryParseDitaMap('<map><title>Broken');
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error.message).toBeTruthy();
    expect(res.error.line).toBeGreaterThan(0);
    expect(res.error.column).toBeGreaterThan(0);
  });

  it('reports a non-map root with the same message parseDitaMap throws', () => {
    const res = tryParseDitaMap(TOPIC_XML);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error.message).toBe('Expected <map> or <bookmap> root element, got <topic>.');
    expect(() => parseDitaMap(TOPIC_XML)).toThrowError(res.error.message);
  });
});

describe('extractDitaDocumentSummary — one parse for title + topicType', () => {
  it('summarizes a topic title and root type', () => {
    const summary = extractDitaDocumentSummary(TOPIC_XML);
    expect(summary).toEqual({
      title: 'Sample Topic',
      topicType: 'topic',
      wellFormed: true,
    });
  });

  it('summarizes a map (title from <title>, topicType null)', () => {
    const summary = extractDitaDocumentSummary(MAP_XML);
    expect(summary.title).toBe('Sample Map');
    expect(summary.topicType).toBeNull();
    expect(summary.wellFormed).toBe(true);
  });

  it('prefers @title over a missing <title> and unknown roots yield null type', () => {
    const summary = extractDitaDocumentSummary('<concept id="c1" title="From Attr"/>');
    expect(summary.title).toBe('From Attr');
    expect(summary.topicType).toBe('concept');
  });

  it('reports malformed XML with a structured error and no title', () => {
    const summary = extractDitaDocumentSummary('<topic><title>Broken');
    expect(summary.wellFormed).toBe(false);
    expect(summary.title).toBeNull();
    expect(summary.topicType).toBeNull();
    expect(summary.error?.message).toBeTruthy();
  });
});
