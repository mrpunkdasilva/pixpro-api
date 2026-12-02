import { connect } from 'node:net';
import { TimeoutError } from './with-timeout';

export interface Endpoint {
  host: string;
  port: number;
}

// Abre uma conexão TCP e, opcionalmente, envia uma requisição e valida a resposta.
// O socket é sempre destruído, inclusive quando o timeout dispara.
export function tcpProbe(
  { host, port }: Endpoint,
  options: {
    send?: string;
    accept?: (reply: string) => boolean;
    timeoutMs: number;
  },
): Promise<void> {
  return new Promise((resolve, reject) => {
    const socket = connect({ host, port });
    const finish = (error?: Error) => {
      socket.destroy();
      if (error) reject(error);
      else resolve();
    };

    socket.setTimeout(options.timeoutMs, () =>
      finish(new TimeoutError(options.timeoutMs)),
    );
    socket.once('error', finish);
    socket.once('connect', () => {
      if (!options.send) return finish();
      socket.write(options.send);
    });
    socket.once('data', (data) => {
      const reply = data.toString('utf8');
      if (options.accept?.(reply) ?? true) finish();
      else finish(new Error('unexpected reply'));
    });
  });
}
