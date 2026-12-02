import {
  Inject,
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnApplicationShutdown,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { HttpAdapterHost } from '@nestjs/core';
import { IncomingMessage, Server as HttpServer } from 'http';
import { Duplex } from 'stream';
import WebSocket, { WebSocketServer } from 'ws';
import { WsAuthService } from './ws-auth.service';
import { WsConnectionRegistry } from './ws-connection-registry';
import { WsMessageValidator } from './ws-message-validator';
import { WsMetricsService } from './ws-metrics.service';
import { WS_SECURITY_CONFIG, WsSecurityConfig } from './ws-security.config';

interface ConnectionState {
  ip: string;
  userId?: string;
  isAlive: boolean;
  idleTimer?: NodeJS.Timeout;
}

@Injectable()
/** Acrescenta conexões WSS seguras ao mesmo servidor HTTPS usado pela API Nest. */
export class WssServer
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(WssServer.name);
  private httpServer?: HttpServer;
  private wsServer?: WebSocketServer;
  private heartbeatTimer?: NodeJS.Timeout;
  private upgradeHandler?: (
    request: IncomingMessage,
    socket: Duplex,
    head: Buffer,
  ) => void;
  private shuttingDown = false;
  private readonly connections = new Map<WebSocket, ConnectionState>();

  constructor(
    private readonly config: ConfigService,
    private readonly httpAdapterHost: HttpAdapterHost,
    private readonly auth: WsAuthService,
    private readonly registry: WsConnectionRegistry,
    private readonly validator: WsMessageValidator,
    private readonly metrics: WsMetricsService,
    @Inject(WS_SECURITY_CONFIG) private readonly security: WsSecurityConfig,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    // Testes usam servidores isolados e não devem registrar upgrades WSS.
    if (this.config.get<string>('NODE_ENV') === 'test') return;

    const httpServer =
      this.httpAdapterHost.httpAdapter.getHttpServer() as HttpServer;
    // O modo noServer permite validar caminho, origem, limites e identidade
    // antes de aceitar o upgrade para WebSocket.
    const wsServer = new WebSocketServer({
      noServer: true,
      maxPayload: this.security.maxPayloadBytes,
    });

    const upgradeHandler = (
      request: IncomingMessage,
      socket: Duplex,
      head: Buffer,
    ): void => {
      void this.handleUpgrade(wsServer, request, socket, head);
    };
    httpServer.on('upgrade', upgradeHandler);

    wsServer.on('connection', (client, request) => {
      void this.onConnection(client, request);
    });

    wsServer.on('error', (error) => {
      this.logger.error(`Erro no servidor WebSocket: ${error.message}`);
    });

    // Heartbeat: encerra conexões que não respondem ao ping.
    this.heartbeatTimer = setInterval(
      () => this.runHeartbeat(),
      this.security.heartbeatIntervalMs,
    );
    this.heartbeatTimer.unref?.();

    // O Nest controla o listener HTTPS; este provider só acrescenta e remove o handler WSS.
    this.httpServer = httpServer;
    this.wsServer = wsServer;
    this.upgradeHandler = upgradeHandler;
    this.logger.log('WSS disponível em wss://<host>:<PORT>/ws');
  }

  async onApplicationShutdown(): Promise<void> {
    const { httpServer, upgradeHandler, wsServer } = this;
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = undefined;
    }
    if (!httpServer || !upgradeHandler || !wsServer) return;

    // Para novos upgrades e encerra clientes; o Nest fecha o listener HTTPS.
    this.shuttingDown = true;
    httpServer.off('upgrade', upgradeHandler);
    const closeWebSockets = new Promise<void>((resolveClose, rejectClose) => {
      wsServer.close((error) => {
        if (error) rejectClose(error);
        else resolveClose();
      });
      for (const client of wsServer.clients) {
        client.terminate();
      }
    });
    await closeWebSockets;
  }

  /** Valida a requisição de upgrade e só então cria a conexão WSS. */
  private async handleUpgrade(
    wsServer: WebSocketServer,
    request: IncomingMessage,
    socket: Duplex,
    head: Buffer,
  ): Promise<void> {
    // Recusa novas conexões enquanto o servidor encerra.
    if (this.shuttingDown) {
      this.rejectUpgrade(socket, 503, 'Service Unavailable');
      return;
    }

    // Só o endpoint /ws é aceito; a query string não altera a rota.
    if (request.url?.split('?')[0] !== '/ws') {
      this.rejectUpgrade(socket, 404, 'Not Found');
      return;
    }

    // Origin pode faltar em clientes não-browser; quando exigido, recusa.
    const origin = request.headers.origin;
    if (!this.isOriginAllowed(origin)) {
      this.metrics.upgradeRejected();
      this.logger.warn(
        `Upgrade WSS recusado por origem não permitida: ${origin ?? 'ausente'}`,
      );
      this.rejectUpgrade(socket, 403, 'Forbidden');
      return;
    }

    // Autenticação pelo subprotocolo; o token nunca é registrado em log.
    const protocolHeader = request.headers['sec-websocket-protocol'];
    const authResult = await this.auth.authenticate(
      Array.isArray(protocolHeader) ? protocolHeader.join(',') : protocolHeader,
    );
    if (!authResult.ok) {
      this.metrics.authFailure();
      this.metrics.upgradeRejected();
      this.logger.warn(
        `Upgrade WSS recusado na autenticação (${authResult.reason})`,
      );
      this.rejectUpgrade(socket, 401, 'Unauthorized');
      return;
    }

    // Limites de conexão e taxa por IP (proteção contra DoS).
    const ip = this.resolveIp(request);
    const acquired = this.registry.tryAcquire(ip);
    if (!acquired.ok) {
      this.metrics.upgradeRejected();
      if (acquired.status === 429) this.metrics.recordRateLimited();
      this.logger.warn(
        `Upgrade WSS recusado por limite de conexões (${acquired.reason}) ip=${ip}`,
      );
      this.rejectUpgrade(
        socket,
        acquired.status ?? 503,
        acquired.status === 429 ? 'Too Many Requests' : 'Service Unavailable',
      );
      return;
    }

    wsServer.handleUpgrade(request, socket, head, (client) => {
      this.connections.set(client, {
        ip,
        userId: authResult.user?.id,
        isAlive: true,
      });
      // Somente sockets autenticados entram no canal do usuário.
      this.registry.join(authResult.user?.id, client);
      wsServer.emit('connection', client, request);
    });
  }

  /** Configura os handlers de uma conexão já autenticada e com vaga reservada. */
  private onConnection(client: WebSocket, request: IncomingMessage): void {
    const state = this.connections.get(client);
    const ip = state?.ip ?? this.resolveIp(request);
    this.metrics.connectionOpened();
    this.logger.log(
      `Conexão WSS aberta ip=${ip} user=${state?.userId ?? 'anônimo'}`,
    );

    this.resetIdleTimer(client);
    client.on('pong', () => {
      const current = this.connections.get(client);
      if (current) current.isAlive = true;
      this.resetIdleTimer(client);
    });

    // Ecoa texto ou dados binários pela mesma conexão para demonstrar comunicação
    // bidirecional; em modo estrito valida o envelope JSON antes de responder.
    client.on('message', (data, isBinary) => {
      this.resetIdleTimer(client);
      this.handleMessage(client, data as Buffer, isBinary);
    });

    client.on('close', () => {
      this.metrics.connectionClosed();
      this.releaseConnection(client);
      this.logger.log(`Conexão WSS encerrada ip=${ip}`);
    });

    client.on('error', (error) => {
      this.logger.error(`Erro em conexão WSS ip=${ip}: ${error.message}`);
    });
  }

  private handleMessage(
    client: WebSocket,
    data: Buffer,
    isBinary: boolean,
  ): void {
    if (isBinary) {
      this.metrics.invalidMessage();
      this.logger.warn('Mensagem binária recusada pelo WSS');
      client.close(1003, 'binary messages are not supported');
      return;
    }

    if (!this.security.strictMessages) {
      this.send(client, data, false);
      return;
    }

    const result = this.validator.validate(data.toString());
    if (!result.ok) {
      this.metrics.invalidMessage();
      this.logger.warn(`Mensagem WSS inválida (${result.error})`);
      this.sendJson(client, { type: 'error', error: result.error });
      client.close(1008, 'invalid message');
      return;
    }

    if (result.message.type === 'ping') {
      this.sendJson(client, { type: 'pong' });
      return;
    }
    this.sendJson(client, { type: 'echo', data: result.message.data });
  }

  private runHeartbeat(): void {
    for (const [client, state] of this.connections) {
      if (!state.isAlive) {
        this.metrics.recordHeartbeatTerminated();
        this.logger.warn(
          `Heartbeat expirou; encerrando conexão WSS ip=${state.ip}`,
        );
        client.terminate();
        continue;
      }
      state.isAlive = false;
      if (client.readyState === WebSocket.OPEN) client.ping();
    }
  }

  private resetIdleTimer(client: WebSocket): void {
    const state = this.connections.get(client);
    if (!state) return;
    if (state.idleTimer) clearTimeout(state.idleTimer);
    state.idleTimer = setTimeout(() => {
      this.logger.warn(`Conexão WSS ociosa encerrada ip=${state.ip}`);
      client.terminate();
    }, this.security.idleTimeoutMs);
    state.idleTimer.unref?.();
  }

  private releaseConnection(client: WebSocket): void {
    const state = this.connections.get(client);
    if (state) {
      if (state.idleTimer) clearTimeout(state.idleTimer);
      this.registry.leave(state.userId, client);
      this.registry.release(state.ip);
      this.connections.delete(client);
    }
  }

  private isOriginAllowed(origin: string | undefined): boolean {
    if (!origin) return this.security.allowMissingOrigin;
    return this.security.allowedOrigins.includes(origin);
  }

  private resolveIp(request: IncomingMessage): string {
    return request.socket.remoteAddress ?? 'unknown';
  }

  private send(client: WebSocket, data: Buffer, isBinary: boolean): void {
    if (client.readyState !== WebSocket.OPEN) return;
    client.send(data, { binary: isBinary }, (error) => {
      if (error) {
        this.logger.error(`Falha ao enviar mensagem WSS: ${error.message}`);
      }
    });
  }

  private sendJson(client: WebSocket, payload: unknown): void {
    this.send(client, Buffer.from(JSON.stringify(payload)), false);
  }

  private rejectUpgrade(
    socket: Duplex,
    statusCode: number,
    statusText: string,
  ): void {
    // Responde antes de destruir o socket para que o cliente receba o status do upgrade recusado.
    socket.write(
      `HTTP/1.1 ${statusCode} ${statusText}\r\nConnection: close\r\n\r\n`,
    );
    socket.destroy();
  }
}
