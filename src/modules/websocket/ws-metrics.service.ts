import { Injectable } from '@nestjs/common';
import { MetricsService } from '../metrics/metrics.service';

export interface WsMetricsSnapshot {
  connectionsOpened: number;
  connectionsClosed: number;
  activeConnections: number;
  upgradesRejected: number;
  authFailures: number;
  rateLimited: number;
  invalidMessages: number;
  heartbeatTerminated: number;
}

/**
 * Contadores de eventos críticos do WSS, usados no monitoramento e na
 * evidência dos testes de segurança.
 */
@Injectable()
export class WsMetricsService {
  constructor(private readonly metricsService: MetricsService) {}

  private connectionsOpened = 0;
  private connectionsClosed = 0;
  private activeConnections = 0;
  private upgradesRejected = 0;
  private authFailures = 0;
  private rateLimited = 0;
  private invalidMessages = 0;
  private heartbeatTerminated = 0;

  connectionOpened(): void {
    this.connectionsOpened += 1;
    this.activeConnections += 1;
    this.metricsService.setWsConnections(this.activeConnections);
  }

  connectionClosed(): void {
    this.connectionsClosed += 1;
    if (this.activeConnections > 0) this.activeConnections -= 1;
    this.metricsService.setWsConnections(this.activeConnections);
  }

  upgradeRejected(): void {
    this.upgradesRejected += 1;
  }

  authFailure(): void {
    this.authFailures += 1;
  }

  recordRateLimited(): void {
    this.rateLimited += 1;
  }

  invalidMessage(): void {
    this.invalidMessages += 1;
  }

  recordHeartbeatTerminated(): void {
    this.heartbeatTerminated += 1;
  }

  snapshot(): WsMetricsSnapshot {
    return {
      connectionsOpened: this.connectionsOpened,
      connectionsClosed: this.connectionsClosed,
      activeConnections: this.activeConnections,
      upgradesRejected: this.upgradesRejected,
      authFailures: this.authFailures,
      rateLimited: this.rateLimited,
      invalidMessages: this.invalidMessages,
      heartbeatTerminated: this.heartbeatTerminated,
    };
  }
}
