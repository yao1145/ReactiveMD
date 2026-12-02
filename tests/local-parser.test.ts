import { describe, expect, it } from 'vitest';
import { parseLocal } from '../src/local/parsing/parser';
import { compileLocal } from '../src/local/compilation/compiler';
import type { LocalNode } from '../src/local/types';
const flat = (nodes: LocalNode[]): LocalNode[] => nodes.flatMap(n => [n, ...flat(n.children ?? [])]);

describe('emphasis around interpolations', () => {
  it.each([
    ['当前按**{{ annual ? \'年\' : \'月\' }}**计费。', 'strong'],
    ['今天你有**{{amount}}**元。', 'strong'],
    ['**{{ amount }}**元', 'strong'],
    ['金额**{{ amount }}**', 'strong'],
    ['金额**{{ amount }}元**整', 'strong'],
    ['金额**人民币{{ amount }}**整', 'strong'],
    ['金额**{{ amount }}{{ amount }}**整', 'strong'],
    ['今天你有*{{ amount }}*元。', 'emphasis'],
    ['今天你有***{{ amount }}***元。', 'strong'],
    ['[今天你有**{{ amount }}**元。](/safe)', 'strong'],
    ['<card>\n    今天你有**{{ amount }}**元。\n</card>', 'strong'],
    ['| 金额 |\n| --- |\n| 今天你有**{{ amount }}**元。 |', 'strong'],
  ])('keeps interpolation inside %s', (source, type) => {
    const parsed = parseLocal(source);
    expect(parsed.diagnostics).toEqual([]);
    const all = flat(parsed.nodes);
    const emphasis = all.find(node => node.type === type);
    expect(emphasis).toBeDefined();
    expect(source.slice(emphasis!.range.start, emphasis!.range.end)).toMatch(/^\*.*\*$/);
    const interpolation = flat(emphasis?.children ?? []).find(node => node.type === 'interpolation');
    expect(interpolation).toBeDefined();
    expect(source.slice(interpolation!.range.start, interpolation!.range.end)).toMatch(/^\{\{.*\}\}$/);
    expect(all.filter(node => node.type === 'text').map(node => node.value).join('')).not.toMatch(/[\uE000-\uE002*]/);
  });

  it('keeps ordinary brace text under CommonMark delimiter rules', () => {
    const parsed = parseLocal('今天你有**{}**元。');
    expect(flat(parsed.nodes).some(node => node.type === 'strong')).toBe(false);
    expect(flat(parsed.nodes).find(node => node.type === 'text')?.value).toBe('今天你有**{}**元。');
  });

  it('removes only generated guards and preserves literal guards and decoded entities', () => {
    const source = '\uE002&#57346;&amp;金额**{{ amount }}**元&#57346;\uE002';
    const parsed = parseLocal(source);
    expect(parsed.diagnostics).toEqual([]);
    const texts = flat(parsed.nodes).filter(node => node.type === 'text');
    expect(texts.map(node => node.value)).toEqual(['\uE002\uE002&金额', '元\uE002\uE002']);
    expect(texts.map(node => source.slice(node.range.start, node.range.end))).toEqual([
      '\uE002&#57346;&amp;金额', '元&#57346;\uE002',
    ]);
  });
});

it('parses nested containers, Markdown, inline tags and quoted greater-than characters', () => {
  const source = '<panel\n title="a > b">\n# 标题\n\n**当前** {{ people }} <badge>状态</badge>\n\n<slider bind="people" label="人数">\n</panel>';
  const parsed = parseLocal(source);
  expect(parsed.diagnostics).toEqual([]);
  const all = flat(parsed.nodes);
  expect(all.find(n => n.name === 'panel')?.attrs?.title).toBe('a > b');
  expect(all.some(n => n.type === 'heading')).toBe(true);
  expect(all.find(n => n.type === 'interpolation')?.value).toBe('people');
  expect(all.find(n => n.name === 'slider')?.range.start).toBe(source.indexOf('<slider'));
});

it('shields fenced and inline code, comments, escaped interpolation and LaTeX', () => {
  const parsed = parseLocal('`<counter label="code"> {{ absent }}`\n\n<!-- {{ absent }} -->\n\n\\{{ absent }}\n\n```md\n<input bind="code" label="code">\n{{ absent }}\n```\n\n$$ y = x^2 $$');
  expect(parsed.diagnostics).toEqual([]);
  const all = flat(parsed.nodes);
  expect(all.filter(n => n.type === 'interpolation')).toEqual([]);
  expect(all.filter(n => n.type === 'component')).toEqual([]);
  expect(all.find(n => n.type === 'math')?.value?.trim()).toBe('y = x^2');
});

it('reports tag mismatch and duplicate attributes with source positions', () => {
  const parsed = parseLocal('<card title="one" title="two">\n</panel>');
  expect(parsed.diagnostics.map(d => d.code)).toContain('local.attribute.duplicate');
  expect(parsed.diagnostics.map(d => d.code)).toContain('local.tag.mismatch');
  expect(parsed.diagnostics.every(d => d.line > 0 && d.column > 0)).toBe(true);
});

it('dedents container content while keeping source offsets', () => {
  const source = '<card>\n    ## 标题\n\n    正文 **{{ a }}**\n\n    <slider bind="a" label="A">\n</card>';
  const parsed = parseLocal(source);
  expect(parsed.diagnostics).toEqual([]);
  const card = parsed.nodes[0];
  expect(card.name).toBe('card');
  const all = flat(card.children ?? []);
  expect(all.find(n => n.type === 'heading')?.depth).toBe(2);
  expect(all.find(n => n.type === 'strong')).toBeTruthy();
  const interpolation = all.find(n => n.type === 'interpolation');
  expect(interpolation?.value).toBe('a');
  expect(all.find(n => n.name === 'slider')?.range.start).toBe(source.indexOf('<slider'));
});

it('shields fenced code inside indented containers', () => {
  const source = '<card>\n    ```md\n    <slider bind="a" label="A">\n    {{ a }}\n    ```\n</card>';
  const parsed = parseLocal(source);
  expect(parsed.diagnostics).toEqual([]);
  const all = flat(parsed.nodes);
  expect(all.find(n => n.type === 'code')?.lang).toBe('md');
  expect(all.filter(n => n.type === 'component').map(n => n.name)).toEqual(['card']);
  expect(all.some(n => n.type === 'interpolation')).toBe(false);
});

it('parses nested containers with independent dedenting', () => {
  const source = '<panel>\n  <card title="x">\n    正文 {{ a }}\n  </card>\n</panel>';
  const parsed = parseLocal(source);
  expect(parsed.diagnostics).toEqual([]);
  const panel = parsed.nodes[0];
  expect(panel.name).toBe('panel');
  const card = panel.children?.[0];
  expect(card?.name).toBe('card');
  expect(card?.attrs?.title).toBe('x');
  expect(card?.range.start).toBe(source.indexOf('<card'));
  const body = card?.children?.[0];
  expect(body?.type).toBe('paragraph');
  expect(flat(card?.children ?? []).find(n => n.type === 'interpolation')?.value).toBe('a');
});

it('recognizes inline badges and tooltips with decoded attributes', () => {
  const source = '点击 <badge tone="success">已 **完成**</badge>，按住 <tooltip text="说明 &quot;引号&quot; 与 > 符号">提示</tooltip>。';
  const parsed = parseLocal(source);
  expect(parsed.diagnostics).toEqual([]);
  const all = flat(parsed.nodes);
  const badge = all.find(n => n.name === 'badge');
  expect(badge?.attrs?.tone).toBe('success');
  expect(badge?.children?.some(n => n.type === 'strong')).toBe(true);
  expect(all.find(n => n.name === 'tooltip')?.attrs?.text).toBe('说明 "引号" 与 > 符号');
});

it('keeps Markdown escapes literal for tags and interpolation', () => {
  const parsed = parseLocal('示例 \\<slider> 与 \\{{ x }}');
  expect(parsed.diagnostics).toEqual([]);
  const all = flat(parsed.nodes);
  expect(all.some(n => n.type === 'component')).toBe(false);
  expect(all.some(n => n.type === 'interpolation')).toBe(false);
  const text = all.filter(n => n.type === 'text').map(n => n.value).join('');
  expect(text).toContain('<slider>');
  expect(text).toContain('{{ x }}');

  const money = parseLocal('价格 \\$5');
  expect(money.diagnostics).toEqual([]);
  expect(flat(money.nodes).some(n => n.type === 'inlineMath')).toBe(false);
});

it('decodes escaped table pipes before expressions reach the evaluator', () => {
  const source = '| 条件 | 结果 |\n| --- | --- |\n| 或 | {{ a \\|\\| b }} |\n| 文本 | a \\| b |';
  const parsed = parseLocal(source);
  expect(parsed.diagnostics).toEqual([]);
  const table = flat(parsed.nodes).find(n => n.type === 'table');
  expect(table).toBeTruthy();
  const cells = flat(table?.children ?? []).filter(n => n.type === 'tableCell');
  expect(cells).toHaveLength(6);
  expect(flat(table?.children ?? []).find(n => n.type === 'interpolation')?.value).toBe('a || b');
  const text = flat(table?.children ?? []).filter(n => n.type === 'text').map(n => n.value).join('');
  expect(text).toContain('a | b');
});

it('decodes escaped table pipes on the fast Markdown path too', () => {
  // 单元格里只有插值、没有普通文本的 `\|` 时，表格走快速路径而不是 remark。
  const source = '| 条件 | 结果 |\n| --- | --- |\n| 或 | {{ a \\|\\| b }} |';
  const parsed = parseLocal(source);
  expect(parsed.diagnostics).toEqual([]);
  const table = flat(parsed.nodes).find(n => n.type === 'table');
  expect(flat(table?.children ?? []).find(n => n.type === 'interpolation')?.value).toBe('a || b');
  const compiled = compileLocal(`<toggle bind="a" label="a">\n<toggle bind="b" label="b">\n\n${source}`);
  expect(compiled.diagnostics).toEqual([]);
  expect(compiled.ok).toBe(true);
});

it('parses display and inline math without touching interpolations', () => {
  const parsed = parseLocal('值 $x^2$，以及 $$y = {a \\over b}$$');
  expect(parsed.diagnostics).toEqual([]);
  const all = flat(parsed.nodes);
  expect(all.find(n => n.type === 'inlineMath')?.value).toBe('x^2');
  expect(all.find(n => n.type === 'math')?.value).toBe('y = {a \\over b}');
  expect(all.some(n => n.type === 'interpolation')).toBe(false);
});

it('reports malformed names, closing attributes and unclosed containers', () => {
  const parsed = parseLocal('<panel title="ok">\n  <card>\n  </panel>\n<Card>');
  const codes = parsed.diagnostics.map(d => d.code);
  expect(codes).toContain('local.tag.mismatch');
  expect(codes).toContain('local.tag.unclosed');
  expect(codes).toContain('local.tag.name');
  const card = parsed.diagnostics.find(d => d.code === 'local.tag.unclosed' && d.message.includes('card'));
  expect(card?.line).toBe(2);
  expect(card?.column).toBe(3);

  const closing = parseLocal('<card>\n</card foo>');
  expect(closing.diagnostics.map(d => d.code)).toContain('local.tag.closing');

  const attribute = parseLocal('<slider onClick="x">');
  expect(attribute.diagnostics.map(d => d.code)).toContain('local.attribute.name');
});

it('assigns deterministic unique identifiers', () => {
  const source = '<panel><badge>a</badge><slider bind="a" label="A"></panel>';
  const first = flat(parseLocal(source).nodes).map(n => n.id);
  const second = flat(parseLocal(source).nodes).map(n => n.id);
  expect(first).toEqual(second);
  expect(new Set(first).size).toBe(first.length);
});

describe('ordinary Markdown compatibility', () => {
  it.each(['Array<T>', 'Array<t>', 'Map<string, number>', '比较 x<y 成立', '价格 $5', '价格 $5、$10', '价格 $5 and $10'])(
    'keeps prose literal without diagnostics: %s',
    source => {
      const parsed = parseLocal(source);
      expect(parsed.diagnostics).toEqual([]);
      const all = flat(parsed.nodes);
      expect(all.some(n => n.type === 'inlineMath' || n.type === 'component' || n.type === 'fallback')).toBe(false);
      expect(all.filter(n => n.type === 'text').map(n => n.value ?? '').join('')).toBe(source);
    },
  );

  it('shields indented code inside a container exactly like at the root', () => {
    // 容器内容先按共同缩进去缩进，再按 Markdown 解析；缩进代码块保持原文。
    for (const body of ['{{ zz }}', '<toggle bind="q" label="q">']) {
      const root = parseLocal(`text\n\n    ${body}\n`);
      const container = parseLocal(`<card title="t">\ntext\n\n    ${body}\n\n</card>`);
      const indented = parseLocal(`<card title="t">\n  text\n\n      ${body}\n\n</card>`);
      for (const parsed of [root, container, indented]) {
        expect(parsed.diagnostics).toEqual([]);
        const all = flat(parsed.nodes);
        expect(all.filter(n => n.type === 'code').map(n => n.value)).toEqual([body]);
        expect(all.some(n => n.type === 'interpolation' || n.name === 'toggle')).toBe(false);
      }
    }
    // 容器内引用块里的围栏代码同样被屏蔽。
    const quoted = parseLocal('<card>\n> ```\n> {{ zz }}\n> ```\n</card>');
    expect(flat(quoted.nodes).filter(n => n.type === 'code').map(n => n.value)).toEqual(['{{ zz }}']);
  });

  it('keeps image alt text free of internal placeholder markers', () => {
    const alts = (source: string) => flat(parseLocal(source).nodes)
      .filter(n => n.type === 'image' || n.type === 'imageReference').map(n => n.alt);
    // alt 与普通 remark 一致：保留原文，行内代码只取内容。
    expect(alts('![alt {{ zz }}](https://e.com/a.png)')).toEqual(['alt {{ zz }}']);
    expect(alts('![$x$ and `c`](u.png)')).toEqual(['$x$ and c']);
    expect(alts('![*a* and `c`](u.png)')).toEqual(['a and c']);
    expect(alts('![**{{ zz }}**](u.png)')).toEqual(['{{ zz }}']);
    expect(alts('![ref {{ zz }}][r]\n\n[r]: u.png')).toEqual(['ref {{ zz }}']);
    expect(alts('<card>\n![in {{ zz }}](u.png)\n</card>')).toEqual(['in {{ zz }}']);
    for (const alt of [
      ...alts('![alt {{ zz }}](u.png)'), ...alts('![$x$](u.png)'), ...alts('![**{{ zz }}**](u.png)'),
    ]) expect(alt).not.toMatch(/[-]/);
  });

  it('keeps valid inline and display math working', () => {
    const parsed = parseLocal('$5$ 与 $x^2$，以及 $$ y = x $$');
    expect(parsed.diagnostics).toEqual([]);
    const all = flat(parsed.nodes);
    expect(all.filter(n => n.type === 'inlineMath').map(n => n.value)).toEqual(['5', 'x^2']);
    expect(all.find(n => n.type === 'math')?.value?.trim()).toBe('y = x');
  });
});

describe('basic inline HTML', () => {
  it('maps the six accepted names to ordinary nodes and keeps nesting', () => {
    const source = '<b>粗体 <i>斜体</i></b> <u>下划线</u> <s>删除线</s> <mark>高亮</mark><br>第二行';
    const parsed = parseLocal(source);
    expect(parsed.diagnostics).toEqual([]);
    const all = flat(parsed.nodes);
    const strong = all.find(n => n.type === 'strong')!;
    expect(strong).toBeTruthy();
    expect(flat(strong.children ?? []).some(n => n.type === 'emphasis')).toBe(true);
    expect(all.some(n => n.type === 'underline')).toBe(true);
    expect(all.some(n => n.type === 'delete')).toBe(true);
    expect(all.some(n => n.type === 'mark')).toBe(true);
    expect(all.filter(n => n.type === 'break')).toHaveLength(1);

    const upper = flat(parseLocal('<B>大写</B>').nodes);
    expect(upper.some(n => n.type === 'strong')).toBe(true);
  });

  it('accepts every br spelling and works inside containers, lists and tables', () => {
    const parsed = parseLocal('a<br>b<br/>c<br />d');
    expect(parsed.diagnostics).toEqual([]);
    expect(flat(parsed.nodes).filter(n => n.type === 'break')).toHaveLength(3);

    const card = parseLocal('<card>\n**粗**与<b>斜</b>\n\n| 列 |\n| --- |\n| <u>值</u> |\n</card>');
    expect(card.diagnostics).toEqual([]);
    const cardNodes = flat(card.nodes);
    expect(cardNodes.find(n => n.name === 'card')?.children).toBeTruthy();
    expect(cardNodes.some(n => n.type === 'strong')).toBe(true);
    expect(cardNodes.some(n => n.type === 'underline')).toBe(true);
  });

  it('never turns attributes or unknown raw HTML into executable elements', () => {
    const attributed = parseLocal('<b class="x">粗</b>');
    expect(attributed.diagnostics.map(d => d.code)).toContain('local.html.fallback');
    expect(attributed.diagnostics.every(d => d.severity === 'warning')).toBe(true);
    expect(flat(attributed.nodes).some(n => n.type === 'strong')).toBe(false);

    const raw = parseLocal('<div onclick="alert(1)">x</div>');
    expect(flat(raw.nodes).some(n => n.type === 'fallback')).toBe(true);
    expect(flat(raw.nodes).some(n => n.type === 'component')).toBe(false);
  });
});

describe('footnote AST', () => {
  it('stores normalized identifiers, original labels and definition children', () => {
    const source = '正文[^Note]后文\n\n[^note]: **加粗**与<i>斜体</i>\n\n    第二段[^second]\n\n    - 列表项\n\n[^second]: 另一个';
    const parsed = parseLocal(source);
    expect(parsed.diagnostics).toEqual([]);
    const all = flat(parsed.nodes);
    const references = all.filter(n => n.type === 'footnoteReference');
    expect(references.map(n => n.identifier)).toEqual(['note', 'second']);
    expect(references[0].label).toBe('Note');
    expect(references[0].children).toBeUndefined();
    expect(references[0].range.start).toBe(source.indexOf('[^Note]'));

    const definitions = all.filter(n => n.type === 'footnoteDefinition');
    expect(definitions.map(n => n.identifier)).toEqual(['note', 'second']);
    expect(definitions[0].label).toBe('note');
    expect(source.slice(definitions[0].range.start, definitions[0].range.end)).toBe('[^note]: **加粗**与<i>斜体</i>\n\n    第二段[^second]\n\n    - 列表项');
    const noteChildren = flat(definitions[0].children ?? []);
    expect(noteChildren.some(n => n.type === 'strong')).toBe(true);
    expect(noteChildren.some(n => n.type === 'emphasis')).toBe(true);
    expect(noteChildren.some(n => n.type === 'list')).toBe(true);
    expect(JSON.stringify(JSON.parse(JSON.stringify(parsed.nodes)))).toBe(JSON.stringify(parsed.nodes));
  });

  it('keeps undefined references as text and merges case-insensitively', () => {
    const missing = parseLocal('这里[^missing]没有定义');
    expect(missing.diagnostics).toEqual([]);
    expect(flat(missing.nodes).some(n => n.type === 'footnoteReference')).toBe(false);
    expect(flat(missing.nodes).filter(n => n.type === 'text').map(n => n.value).join('')).toContain('[^missing]');

    const defined = parseLocal('[^A] 与 [^a]\n\n[^a]: 定义');
    expect(defined.diagnostics).toEqual([]);
    expect(flat(defined.nodes).filter(n => n.type === 'footnoteReference')).toHaveLength(2);
  });

  it('keeps controls and interpolation inside definitions inert', () => {
    const parsed = parseLocal('[^bad]: <slider onClick="x"> 与 {{ 1 + }} <b>安全</b>');
    expect(parsed.diagnostics).toEqual([]);
    const all = flat(parsed.nodes);
    const definition = all.find(n => n.type === 'footnoteDefinition')!;
    expect(all.some(n => n.type === 'component' || n.type === 'interpolation')).toBe(false);
    expect(flat(definition.children ?? []).some(n => n.type === 'strong')).toBe(true);
  });

  it('charges definition content to the syntax-node budget', () => {
    const parsed = parseLocal('[^a]: **一** **二** **三**', { limits: { maxSyntaxNodes: 3 } });
    expect(parsed.nodes).toEqual([]);
    expect(parsed.diagnostics.some(d => d.code === 'local.budget')).toBe(true);
  });

  it('does not treat footnote syntax inside code as references or definitions', () => {
    const parsed = parseLocal('`[^a]`\n\n```md\n[^a]\n[^a]: 代码\n```');
    expect(parsed.diagnostics).toEqual([]);
    expect(flat(parsed.nodes).some(n => n.type === 'footnoteReference' || n.type === 'footnoteDefinition')).toBe(false);
  });
});

describe('quotes inside attribute interpolations', () => {
  it('parses expressions that reuse the attribute quote style', () => {
    const source = '<const name="a" value="{{["yaozi"]}}">';
    expect(compileLocal(source).diagnostics).toEqual([]);
    const parsed = parseLocal(source);
    const declaration = flat(parsed.nodes).find(n => n.type === 'component' && n.name === 'const')!;
    expect(declaration.attrs).toMatchObject({ name: 'a', value: '{{["yaozi"]}}' });
  });

  it('keeps following attributes after an interpolated value with quotes', () => {
    const source = '<number label="{{ "cost" }}" min="1" max="9">';
    const parsed = parseLocal(source);
    expect(parsed.diagnostics).toEqual([]);
    const number = flat(parsed.nodes).find(n => n.type === 'component' && n.name === 'number')!;
    expect(number.attrs).toMatchObject({ label: '{{ "cost" }}', min: '1', max: '9' });
  });

  it('skips interpolations in mixed text and odd quote counts', () => {
    const source = `<number label="say {{ '"' }} and {{ "cost" }}" min="1">`;
    const parsed = parseLocal(source);
    expect(parsed.diagnostics).toEqual([]);
    const number = flat(parsed.nodes).find(n => n.type === 'component' && n.name === 'number')!;
    expect(number.attrs).toMatchObject({ label: `say {{ '"' }} and {{ "cost" }}`, min: '1' });
  });

  it('accepts the other quote style and entities without diagnostics', () => {
    for (const value of ["{{ ['hello', 'now'] }}", '{{ [&quot;hello&quot;, &quot;now&quot;] }}']) {
      expect(compileLocal(`<computed name="costs" value="${value}">`).diagnostics).toEqual([]);
    }
    expect(compileLocal('{{ ["hello", "now"][0] }}').diagnostics).toEqual([]);
  });
});
