import {describe,it,expect} from 'vitest';
import {createLocalCompileSession} from '../src/compiler/frontends/javascript/compile-session';
import {compileLocal} from '../src/local/compilation/compiler';
import {compileLocalRecoveringTracked} from '../src/compiler/core/session/streaming';
import { applyLocalResultPatch, encodeLocalResultPatch } from '../src/compiler/transport/compile-patch';
import type {LocalCompileResult,LocalNode} from '../src/local/types';

/** Incremental blocks carry renamed node ids; compare everything else exactly. */
function canonical(result:LocalCompileResult):unknown {
  const ids=new Map<string,string>();
  const visit=(nodes:readonly LocalNode[]|undefined)=>{for(const node of nodes??[]){ids.set(node.id,`node-${ids.size}`);visit(node.children);}};
  if(result.ok)visit(result.document.nodes);
  return JSON.parse(JSON.stringify(result),(_key,value)=>{
    if(typeof value==='string')return ids.get(value)??value;
    if(value&&typeof value==='object'&&!Array.isArray(value))return Object.fromEntries(Object.entries(value).map(([k,v])=>[ids.get(k)??k,v]));
    return value;
  });
}

describe('persistent editing sessions',()=>{
  it.each([true, false])('keeps exact patch results across successive keystrokes with strict=%s', strict => {
    const options = { strict };
    const session = createLocalCompileSession();
    const source = (text: string) => `<slider bind="n" label="N" initial="2">\n\nBefore.\n\nA **bold** ${text} with {{ n * 2 }}.\n\nAfter.`;
    const full = (text: string) => strict ? compileLocal(text, options)
      : compileLocalRecoveringTracked(text, options, undefined, false).result;
    try {
      let previous = session.compileShared(source('phrase'), options);
      for (const text of ['phrases', 'phrase', 'word', '文字', '文本']) {
        const next = session.compileShared(source(text), options);
        expect(canonical(next)).toEqual(canonical(full(source(text))));
        if (strict) {
          expect(session.stats.mode).toBe('incremental');
          expect(session.stats.reusedBlocks).toBeGreaterThan(0);
        }
        if (!previous.ok || !next.ok) throw new Error('Expected valid revisions');
        if (strict) {
          expect(next.document.nodes[1]).toBe(previous.document.nodes[1]);
          expect(next.document.dependencies).toBe(previous.document.dependencies);
        }
        expect(next.document.nodes[2].id).toBe(previous.document.nodes[2].id);
        expect(previous.document.source).not.toBe(next.document.source);
        const patch = encodeLocalResultPatch(previous, next);
        if (!patch) throw new Error('Expected a Worker patch');
        if (strict) expect(patch.document.records).toBeUndefined();
        expect(applyLocalResultPatch(previous, structuredClone(patch))).toEqual(next);
        previous = next;
      }

      for (const text of ['{{ missing }}', 'phrase\n\nNew paragraph', 'repaired']) {
        expect(canonical(session.compileShared(source(text), options)))
          .toEqual(canonical(full(source(text))));
      }
    } finally {
      session.dispose();
    }
  });

  it('rechecks the document when a word edit creates new Markdown syntax', () => {
    const session = createLocalCompileSession();
    try {
      for (const line of ['wwx.example.com', 'www.example.com', 'Ordinary prose', '1. Ordinary prose', 'Ordinary prose']) {
        const source = `Before.\n\n${line}\n\nAfter.`;
        expect(canonical(session.compileShared(source))).toEqual(canonical(compileLocal(source)));
      }
    } finally {
      session.dispose();
    }
  });

  it('keeps the document-wide parser work limit across small revisions', () => {
    const session = createLocalCompileSession();
    const source = 'alpha\n\nbeta\n\ngamma\n\ndelta\n\nepsilon';
    const options = { limits: { maxParseWork: source.length } };
    try {
      expect(session.compile(source, options).ok).toBe(true);
      const next = source.replace('gamma', 'gamma longer');
      const result = session.compile(next, options);
      expect(result.ok).toBe(false);
      expect(result).toEqual(compileLocal(next, options));
    } finally {
      session.dispose();
    }
  });

  it('checks conditional adjacency across edited Markdown between unchanged blocks', () => {
    const session = createLocalCompileSession();
    const before = '<if when="{{ true }}">First.</if>\n\n\n\n<else>Second.</else>\n\nParagraph one.\n\nParagraph two.';
    const unrelatedEdit = before.replace('Paragraph two.', 'Updated paragraph two.');
    const separated = unrelatedEdit.replace('\n\n\n\n', '\n\nSeparator paragraph.\n\n');
    try {
      expect(session.compile(before).ok).toBe(true);
      expect(canonical(session.compile(unrelatedEdit))).toEqual(canonical(compileLocal(unrelatedEdit)));
      expect(compileLocal(separated).diagnostics).toContainEqual(expect.objectContaining({ code: 'local.else' }));
      expect(canonical(session.compile(separated))).toEqual(canonical(compileLocal(separated)));
      expect(canonical(session.compile(before))).toEqual(canonical(compileLocal(before)));
    } finally {
      session.dispose();
    }
  });

  const source=(n:number)=>`<slider bind="n" label="N" initial="${n}">\n\nFirst paragraph\n\nValue {{ n * 2 }}\n\nLast paragraph`;
  it('reuses checkpoint IR for a safe prose edit and gives public callers independent copies', () => {
    const session = createLocalCompileSession();
    const before = source(2);
    const after = before.replace('Last paragraph', 'Edited final paragraph');
    try {
      const firstShared = session.compileShared(before);
      const nextShared = session.compileShared(after);
      expect(nextShared).toEqual(compileLocal(after));
      expect(session.stats.mode).toBe('incremental');
      expect(session.stats.reusedBlocks).toBeGreaterThan(0);
      if (!firstShared.ok || !nextShared.ok) throw new Error('Expected compiled documents');
      expect(nextShared.document.nodes[1]).toBe(firstShared.document.nodes[1]);
      expect(nextShared.document.dependencies).toBe(firstShared.document.dependencies);

      const first = session.compile(after);
      const second = session.compile(after);
      expect(session.stats.mode).toBe('cached');
      expect(second).toEqual(first);
      if (!first.ok || !second.ok) throw new Error('Expected compiled documents');
      expect(Object.getPrototypeOf(second.document.dependencies)).toBe(Object.prototype);
      expect(Object.isFrozen(second.document.dependencies)).toBe(true);
      first.document.nodes[1].children![0].value = 'corrupted';
      expect(second.document.nodes[1].children![0].value).toBe('First paragraph');
      expect(session.compileShared(after)).toBe(nextShared);
      expect(nextShared.document.nodes[1]).not.toBe(second.document.nodes[1]);
    } finally {
      session.dispose();
    }
  });

  it('publishes its checkpoints synchronously and resets them on clear', () => {
    const session = createLocalCompileSession();
    try {
      const before = source(2);
      const first = session.compileShared(before);
      const { totalBlocks } = session.stats;
      expect(totalBlocks).toBeGreaterThan(0);
      expect(session.compileShared(before)).toBe(first);
      expect(session.stats).toMatchObject({ mode: 'cached', totalBlocks, reusedBlocks: totalBlocks });

      session.compileShared('# Streaming', undefined, 'streaming');
      expect(session.compileShared(before)).toBe(first);
      expect(session.stats).toMatchObject({ mode: 'cached', totalBlocks, reusedBlocks: totalBlocks });
      expect(session.compileShared(before, { limits: { maxSyntaxNodes: 1 } }).ok).toBe(false);

      session.clear();
      const fresh = session.compileShared(before);
      expect(fresh).not.toBe(first);
      expect(fresh).toEqual(first);
      expect(session.stats).toMatchObject({ mode: 'full', reusedBlocks: 0 });
    } finally {
      session.dispose();
    }
  });

  it('matches a full compile when list lazy continuation crosses Markdown block boundaries',()=>{
    const session=createLocalCompileSession();
    const before='p\n\n* one\n  * x',after='p\n\n* one\n  *\n x';
    expect(canonical(session.compile(before))).toEqual(canonical(compileLocal(before)));
    expect(canonical(session.compile(after))).toEqual(canonical(compileLocal(after)));
    const edited=after.replace('p','q');
    expect(canonical(session.compile(edited))).toEqual(canonical(compileLocal(edited)));
    session.dispose();
  });
  it('matches a full compile when a lone carriage return separates lines',()=>{
    const session=createLocalCompileSession();
    const before='a\n\nb\n\nc',after='a\n\nb\r\n\r=\nc';
    expect(canonical(session.compile(before))).toEqual(canonical(compileLocal(before)));
    expect(canonical(session.compile(after))).toEqual(canonical(compileLocal(after)));
    const edited=after.replace('a','z');
    expect(canonical(session.compile(edited))).toEqual(canonical(compileLocal(edited)));
    session.dispose();
  });
  it('matches a full compile when a table line becomes a lazy continuation of a list item',()=>{
    const session=createLocalCompileSession();
    const before='* one\n  x\n\n中文 😀\n\n* one\n  * x\n\np\n* q\n\n| a | b |\n| --- | --- |\n| 1 | 2 |',after=before.replace('q\n\n|','q\n|');
    expect(canonical(session.compile(before))).toEqual(canonical(compileLocal(before)));
    expect(canonical(session.compile(after))).toEqual(canonical(compileLocal(after)));
    const edited=after.replace('中文','中文段落');
    expect(canonical(session.compile(edited))).toEqual(canonical(compileLocal(edited)));
    session.dispose();
  });
  it('matches a full compile when a component line runs into the following Markdown',()=>{
    const session=createLocalCompileSession();
    const before='<slider bind="n" label="N" initial="2">\n1. first\n* one\n\n    indented\npara one\n\n---\n\n## Heading';
    const after=before.replace('indented','inden{{ n * 2 }}ted');
    expect(canonical(session.compile(before))).toEqual(canonical(compileLocal(before)));
    expect(canonical(session.compile(after))).toEqual(canonical(compileLocal(after)));
    session.dispose();
  });
});
