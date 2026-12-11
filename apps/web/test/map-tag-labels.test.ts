import { describe, expect, it } from 'vitest';
import {
  INSERTABLE_MAP_CHILD_TAGS,
  localizedMapTagLabel,
  mapTagLabelKey,
} from '../src/map-tree/map-tag-labels';
import { translate } from '../src/i18n/index.js';

/** The component-level `t` signature `localizedMapTagLabel()` expects (active-locale resolver). */
const t = (key: Parameters<typeof translate>[1]): string => translate('zh-CN', key);

/**
 * Bookmap tag vocabulary: OASIS spells the element `abbrevlist` (not `abbreviatedlist`), and
 * `<appendices>` / `<booklist>` are part of the guided insert menu — so labels, pills and the
 * insertable-tag set must all agree with the DITA 1.3 element names.
 */
describe('bookmap tag labels', () => {
  it('uses the OASIS element name abbrevlist everywhere', () => {
    expect(mapTagLabelKey('abbreviatedlist')).toBeUndefined();
    expect(mapTagLabelKey('abbrevlist')).toBe('mapTag.abbrevlist');
    expect(INSERTABLE_MAP_CHILD_TAGS.has('abbrevlist')).toBe(true);
    expect(INSERTABLE_MAP_CHILD_TAGS.has('abbreviatedlist')).toBe(false);
    expect(localizedMapTagLabel(t, 'abbrevlist')).toBe(translate('zh-CN', 'mapTag.abbrevlist'));
  });

  it('labels and inserts <appendices> and <booklist>', () => {
    for (const tag of ['appendices', 'booklist']) {
      expect(mapTagLabelKey(tag), tag).toBeTruthy();
      expect(INSERTABLE_MAP_CHILD_TAGS.has(tag), tag).toBe(true);
      expect(localizedMapTagLabel(t, tag), tag).not.toBe(tag);
    }
  });

  it('falls back to the raw tag for an unknown / specialized element', () => {
    expect(localizedMapTagLabel(t, 'custom-topicref')).toBe('custom-topicref');
  });
});
