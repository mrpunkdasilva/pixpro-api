import { MAX_ECHO_LENGTH, WsMessageValidator } from './ws-message-validator';

describe('WsMessageValidator', () => {
  const validator = new WsMessageValidator();

  it('accepts a ping envelope', () => {
    expect(validator.validate(JSON.stringify({ type: 'ping' }))).toEqual({
      ok: true,
      message: { type: 'ping' },
    });
  });

  it('accepts an echo envelope', () => {
    expect(
      validator.validate(JSON.stringify({ type: 'echo', data: 'hi' })),
    ).toEqual({ ok: true, message: { type: 'echo', data: 'hi' } });
  });

  it('rejects malformed JSON', () => {
    expect(validator.validate('not-json')).toEqual({
      ok: false,
      error: 'invalid_json',
    });
  });

  it('rejects non-object payloads', () => {
    expect(validator.validate('42')).toEqual({
      ok: false,
      error: 'invalid_envelope',
    });
  });

  it('rejects unknown message types', () => {
    expect(validator.validate(JSON.stringify({ type: 'drop' }))).toEqual({
      ok: false,
      error: 'unknown_message_type',
    });
  });

  it('rejects echo without string data', () => {
    expect(validator.validate(JSON.stringify({ type: 'echo' }))).toEqual({
      ok: false,
      error: 'invalid_echo_data',
    });
  });

  it('rejects oversized echo data', () => {
    const data = 'a'.repeat(MAX_ECHO_LENGTH + 1);
    expect(validator.validate(JSON.stringify({ type: 'echo', data }))).toEqual({
      ok: false,
      error: 'echo_data_too_large',
    });
  });
});
