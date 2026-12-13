import { describe, expect, it } from 'vitest';
import { compileLocal } from '../src/local/compilation/compiler';
import { createHeadingAnchors } from '../src/local/parsing/heading-anchors';
import { createHeadingLookup } from '../src/react/rendering/document/heading-lookup';

function index(source: string, namespace = 'test') {
  const result = compileLocal(source);
  if (!result.ok) throw Error(result.diagnostics.map(d => d.message).join('; '));
  return createHeadingAnchors(result.document, namespace);
}

describe('heading target reuse across document revisions', () => {
  it('keeps the lookup across renumbering and level changes, retaining older render trees', () => {
    const lookup = createHeadingLookup();
    const before = index('# Title\n\n## 说明\n\n# Title');
    const view = lookup(before);
    const after = index('Prelude\n\n### **Title**\n\n# 说明\n\n## Title');
    expect(lookup(after)).toBe(view);
    for (const [node, id] of [...before.ids, ...after.ids]) expect(view.ids.get(node)).toBe(id);
    expect(view.resolve('#%E8%AF%B4%E6%98%8E')).toBe('#test-说明');
    expect(view.targetId('title-1')).toBe('test-title-1');
    expect(view.referenceId('title')).toBe('test-title');
  });

  it('invalidates when a retained duplicate is assigned a different slug, including undo', () => {
    const lookup = createHeadingLookup();
    const first = index('# A\n\n## A');
    const [one, two] = [...first.ids.keys()];
    const prior = lookup(first);
    const reversed = { ...first, ids: new Map([[two, 'test-a'], [one, 'test-a-1']]) };
    const next = lookup(reversed);
    expect(next).not.toBe(prior);
    expect(prior.ids.get(one)).toBe('test-a');
    expect(next.ids.get(one)).toBe('test-a-1');
    expect(lookup(first)).not.toBe(next);
    expect(next.ids.get(two)).toBe('test-a');
  });

  it('resets on insert, delete, order, namespace, explicit anchors or changed initial values', () => {
    const lookup = createHeadingLookup();
    const cases = [
      index('# A'), index('# A\n\n# B'), index('# B\n\n# A'), index('# A'), index('# A', 'other'),
      index('# A\n\n<anchor id="extra">'), index('# A\n\n<anchor id="replacement">'),
      index('<number bind="n" label="N" initial="2">\n\n# Value {{ n }}'),
      index('<number bind="n" label="N" initial="3">\n\n# Value {{ n }}'),
    ];
    expect(cases[5].anchorIds.size).toBe(1);
    for (let i = 1; i < cases.length; i++) {
      const previous = lookup(cases[i - 1]);
      const next = lookup(cases[i]);
      expect(next).not.toBe(previous);
      for (const [node, id] of cases[i].ids) expect(next.ids.get(node)).toBe(id);
    }
  });

  it('never aliases explicit HTML id maps or anchors during a rapid edit stream', () => {
    const lookup = createHeadingLookup();
    const plain = index('# A');
    const node = [...plain.ids.keys()][0];
    const html = { ...plain, htmlIds: new Map([[node, 'test-extra']]) };
    expect(lookup(html)).toBe(html);
    const original = lookup(plain);
    for (let i = 0; i < 50; i++) {
      const input = index('Edit ' + i + '\n\n# A');
      expect(lookup(input)).toBe(original);
      expect(original.ids.get([...input.ids.keys()][0])).toBe('test-a');
    }
    expect(original.ids.get(node)).toBe('test-a');
  });
});
