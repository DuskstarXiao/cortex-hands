import { describe, expect, it } from 'vitest';
import {
  applyWorkBuddyStreamLine,
  createInitialStreamState,
} from '../src/adapters/workbuddy.js';

describe('WorkBuddy stream-json NDJSON parser', () => {
  it('parses init, assistant, tool_use, and successful result events', () => {
    const state = createInitialStreamState();

    const initEvt = applyWorkBuddyStreamLine(
      JSON.stringify({
        type: 'system',
        subtype: 'init',
        session_id: 'sess-001',
        model: 'auto',
      }),
      state,
    );
    expect(initEvt?.type).toBe('init');
    expect(state.sessionId).toBe('sess-001');
    expect(state.model).toBe('auto');

    // Non-JSON telemetry noise is safely ignored
    expect(applyWorkBuddyStreamLine('AxiosError: telemetry timeout', state)).toBeNull();

    const toolEvt = applyWorkBuddyStreamLine(
      JSON.stringify({
        type: 'assistant',
        session_id: 'sess-001',
        message: { content: [{ type: 'tool_use', name: 'Edit' }] },
      }),
      state,
    );
    expect(toolEvt?.type).toBe('tool');
    expect(toolEvt?.message).toContain('Edit');

    const textEvt = applyWorkBuddyStreamLine(
      JSON.stringify({
        type: 'assistant',
        session_id: 'sess-001',
        message: { content: [{ type: 'text', text: 'Implemented feature and verified tests.' }] },
      }),
      state,
    );
    expect(textEvt?.type).toBe('assistant');
    expect(state.assistantTexts).toEqual(['Implemented feature and verified tests.']);

    const resEvt = applyWorkBuddyStreamLine(
      JSON.stringify({
        type: 'result',
        subtype: 'success',
        is_error: false,
        session_id: 'sess-001',
        duration_ms: 1420,
        num_turns: 4,
        total_cost_usd: 0.002,
        usage: {
          input_tokens: 2400,
          output_tokens: 600,
          cache_read_input_tokens: 800,
        },
      }),
      state,
    );
    expect(resEvt?.type).toBe('result');
    expect(state.isErrorResult).toBe(false);
    expect(state.usage).toMatchObject({
      inputTokens: 2400,
      outputTokens: 600,
      cacheReadTokens: 800,
      numTurns: 4,
      durationMs: 1420,
    });
  });

  it('detects headless authentication errors accurately', () => {
    const state = createInitialStreamState();
    applyWorkBuddyStreamLine(
      JSON.stringify({
        type: 'result',
        subtype: 'error_during_execution',
        is_error: true,
        session_id: 'sess-auth',
        errors: ['Authentication required. Please use /login command to sign in to your account'],
      }),
      state,
    );

    expect(state.isErrorResult).toBe(true);
    expect(state.authRequired).toBe(true);
    expect(state.errors[0]).toContain('Authentication required');
  });
});
