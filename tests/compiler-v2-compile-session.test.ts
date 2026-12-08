import { describe, expect, it } from 'vitest';
import { createLocalCompileSession } from '../src/local/compilation/session/incremental';
import { createCompilerV2CompileSession } from '../src/local/compiler-v2/compile-session';
import {
  applyLocalResultPatch,
  diffSourceEdit,
  LOCAL_RESULT_PATCH_PROTOCOL,
} from '../src/local/transport/compile-patch';
import type { LocalCompileOptions, LocalCompileResult, LocalSourcePhase } from '../src/local/types';
import {
  startLocalCompileWorker,
  type LocalCompileWorkerResponse,
  type LocalCompileWorkerScope,
} from '../src/local/transport/worker';

function v1Result(source: string, options?: LocalCompileOptions, phase?: LocalSourcePhase): LocalCompileResult {
  const session = createLocalCompileSession();
  try {
    return session.compileShared(source, options, phase);
  } finally {
    session.dispose();
  }
}

const source = [
  '<slider bind="people" label="People" initial="2" min="0" max="10">',
  '',
  '## Headcount',
  '',
  'Current headcount: {{ people }}.',
  '',
  '- one',
  '- two',
].join('\n');

const edited = source.replace('Current headcount: {{ people }}.', 'The current headcount is {{ people }}.');

describe('compiler V2 worker session', () => {
  it('matches the V1 session for legacy and explicit-final compiles', () => {
    const session = createCompilerV2CompileSession();
    try {
      expect(session.compileShared!(source)).toStrictEqual(v1Result(source));
      expect(session.compileShared!(source, undefined, 'final')).toStrictEqual(v1Result(source, undefined, 'final'));
    } finally {
      session.dispose();
    }
  });

  it('reuses blocks across edits and still matches a fresh V1 compile', () => {
    const session = createCompilerV2CompileSession();
    try {
      session.compileShared!(source);
      expect(session.stats.mode).toBe('full');
      session.compileShared!(source);
      expect(session.stats.mode).toBe('cached');
      expect(session.compileShared!(edited)).toStrictEqual(v1Result(edited));
      expect(session.stats.mode).toBe('incremental');
      expect(session.stats.reusedBlocks).toBeGreaterThan(0);
    } finally {
      session.dispose();
    }
  });

  it('falls back to V1 for unmigrated syntax and picks V2 up again afterwards', () => {
    const session = createCompilerV2CompileSession();
    const unsupported = 'First line\n<badge>Ready</badge>';
    try {
      expect(session.compileShared!(unsupported)).toStrictEqual(v1Result(unsupported));
      expect(session.compileShared!(source)).toStrictEqual(v1Result(source));
    } finally {
      session.dispose();
    }
  });

  it('leaves streaming snapshots to the V1 session', () => {
    const session = createCompilerV2CompileSession();
    try {
      expect(session.compileShared!(source, undefined, 'streaming'))
        .toStrictEqual(v1Result(source, undefined, 'streaming'));
    } finally {
      session.dispose();
    }
  });

  it('rejects compiles after dispose', () => {
    const session = createCompilerV2CompileSession();
    session.dispose();
    expect(() => session.compileShared!(source)).toThrow(/disposed/);
  });
});

interface FakeScope extends LocalCompileWorkerScope {
  responses: LocalCompileWorkerResponse[];
}

function createScope(): FakeScope {
  const scope: FakeScope = {
    onmessage: null,
    responses: [],
    postMessage(message: LocalCompileWorkerResponse): void {
      scope.responses.push(message);
    },
  };
  return scope;
}

function requestEvent(data: unknown): MessageEvent {
  return { data } as unknown as MessageEvent;
}

describe('compile worker driven by the V2 session', () => {
  it('answers full requests and patch edits with the same results as V1', () => {
    const scope = createScope();
    const control = startLocalCompileWorker(scope, { createSession: createCompilerV2CompileSession });
    try {
      scope.onmessage!(requestEvent({ id: 1, source, protocol: LOCAL_RESULT_PATCH_PROTOCOL }));
      const first = scope.responses[0];
      expect(first.ok).toBe(true);
      if (!first.ok) return;
      const firstResponse = first as { result: LocalCompileResult; revision?: number };
      expect(firstResponse.result).toStrictEqual(v1Result(source));

      scope.onmessage!(requestEvent({
        id: 2,
        protocol: LOCAL_RESULT_PATCH_PROTOCOL,
        baseRevision: firstResponse.revision,
        revision: (firstResponse.revision ?? 0) + 1,
        edit: diffSourceEdit(source, edited),
      }));
      const second = scope.responses[1];
      expect(second.ok).toBe(true);
      if (!second.ok) return;
      const secondResponse = second as { result?: LocalCompileResult; patch?: Parameters<typeof applyLocalResultPatch>[1] };
      if (secondResponse.patch) {
        expect(applyLocalResultPatch(firstResponse.result, secondResponse.patch)).toStrictEqual(v1Result(edited));
      } else if (secondResponse.result) {
        expect(secondResponse.result).toStrictEqual(v1Result(edited));
      } else {
        throw new Error('The patch response carried neither a patch nor a result');
      }
    } finally {
      control.dispose();
    }
  });
});
