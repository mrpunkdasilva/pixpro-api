import { Injectable } from '@nestjs/common';

export type WsClientMessage = { type: 'ping' } | { type: 'echo'; data: string };

export type ValidationResult =
  { ok: true; message: WsClientMessage } | { ok: false; error: string };

export const MAX_ECHO_LENGTH = 10000;

/**
 * Valida o envelope JSON trocado com os clientes. Rejeita payloads que não
 * sejam objetos JSON com um `type` conhecido, evitando propagar dados
 * arbitrários pela conexão.
 */
@Injectable()
export class WsMessageValidator {
  validate(raw: string): ValidationResult {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return { ok: false, error: 'invalid_json' };
    }

    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      Array.isArray(parsed)
    ) {
      return { ok: false, error: 'invalid_envelope' };
    }

    const type = (parsed as { type?: unknown }).type;
    if (type === 'ping') {
      return { ok: true, message: { type: 'ping' } };
    }

    if (type === 'echo') {
      const data = (parsed as { data?: unknown }).data;
      if (typeof data !== 'string') {
        return { ok: false, error: 'invalid_echo_data' };
      }
      if (data.length > MAX_ECHO_LENGTH) {
        return { ok: false, error: 'echo_data_too_large' };
      }
      return { ok: true, message: { type: 'echo', data } };
    }

    return { ok: false, error: 'unknown_message_type' };
  }
}
