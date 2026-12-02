import { Inject, Injectable } from '@nestjs/common';
import WebSocket from 'ws';
import { WS_SECURITY_CONFIG, WsSecurityConfig } from './ws-security.config';

export interface AcquireResult {
  ok: boolean;
  status?: number;
  reason?: string;
}

export interface RegistrySnapshot {
  activeConnections: number;
  activeByIp: Record<string, number>;
}

/**
 * Controla conexões ativas e a taxa de tentativas de upgrade, aplicando
 * proteção contra esgotamento de recursos e ataques de negação de serviço.
 */
@Injectable()
export class WsConnectionRegistry {
  private total = 0;
  private readonly activeByIp = new Map<string, number>();
  private readonly attemptsByIp = new Map<string, number[]>();
  private readonly rooms = new Map<string, Set<WebSocket>>();

  constructor(
    @Inject(WS_SECURITY_CONFIG) private readonly config: WsSecurityConfig,
  ) {}

  /**
   * Registra a tentativa de conexão e reserva uma vaga quando há capacidade.
   * Retorna 429 quando a taxa ou o limite por IP é excedido e 503 quando o
   * limite global é atingido.
   */
  tryAcquire(ip: string): AcquireResult {
    if (!this.consumeAttempt(ip)) {
      return { ok: false, status: 429, reason: 'connection_rate_limited' };
    }
    if (this.total >= this.config.maxConnections) {
      return { ok: false, status: 503, reason: 'max_connections_reached' };
    }
    if ((this.activeByIp.get(ip) ?? 0) >= this.config.maxConnectionsPerIp) {
      return { ok: false, status: 429, reason: 'max_connections_per_ip' };
    }

    this.total += 1;
    this.activeByIp.set(ip, (this.activeByIp.get(ip) ?? 0) + 1);
    return { ok: true };
  }

  /** Libera a vaga reservada quando a conexão é encerrada. */
  release(ip: string): void {
    const current = this.activeByIp.get(ip) ?? 0;
    if (current <= 1) this.activeByIp.delete(ip);
    else this.activeByIp.set(ip, current - 1);
    if (this.total > 0) this.total -= 1;
  }

  /** Associa um socket autenticado ao canal exclusivo do usuário. */
  join(userId: string | undefined, client: WebSocket): void {
    if (!userId) return;
    const room = this.rooms.get(userId) ?? new Set<WebSocket>();
    room.add(client);
    this.rooms.set(userId, room);
  }

  /** Remove o socket do canal ao encerrar a conexão. */
  leave(userId: string | undefined, client: WebSocket): void {
    if (!userId) return;
    const room = this.rooms.get(userId);
    if (!room) return;
    room.delete(client);
    if (room.size === 0) this.rooms.delete(userId);
  }

  /** Envia um frame apenas para as conexões autenticadas do destinatário. */
  sendToUser(userId: string, frame: unknown): number {
    const room = this.rooms.get(userId);
    if (!room) return 0;
    const payload = JSON.stringify(frame);
    let delivered = 0;
    for (const client of room) {
      if (client.readyState !== WebSocket.OPEN) continue;
      client.send(payload);
      delivered += 1;
    }
    return delivered;
  }

  snapshot(): RegistrySnapshot {
    return {
      activeConnections: this.total,
      activeByIp: Object.fromEntries(this.activeByIp),
    };
  }

  reset(): void {
    this.total = 0;
    this.activeByIp.clear();
    this.attemptsByIp.clear();
    this.rooms.clear();
  }

  // Janela deslizante: descarta tentativas antigas antes de contar as atuais.
  private consumeAttempt(ip: string): boolean {
    const now = Date.now();
    const windowStart = now - this.config.connectionRateWindowMs;
    const history = (this.attemptsByIp.get(ip) ?? []).filter(
      (timestamp) => timestamp > windowStart,
    );

    if (history.length >= this.config.connectionRateLimit) {
      this.attemptsByIp.set(ip, history);
      return false;
    }

    history.push(now);
    this.attemptsByIp.set(ip, history);
    return true;
  }
}
