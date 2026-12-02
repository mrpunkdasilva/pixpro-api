import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { Counter, Gauge, Histogram, Registry } from 'prom-client';
import { HealthService } from '../health/health.service';
import { Image, ImageDocument } from '../images/schemas/image.schema';

const GAUGE_TTL_MS = 5000;
const GAUGE_QUERY_TIMEOUT_MS = 1000;

@Injectable()
export class MetricsService {
  private readonly logger = new Logger(MetricsService.name);
  private readonly registry = new Registry();
  private readonly httpRequests = new Counter({
    name: 'http_requests_total',
    help: 'Total HTTP requests by method, normalized route and status.',
    labelNames: ['method', 'route', 'status'],
    registers: [this.registry],
  });
  private readonly httpDuration = new Histogram({
    name: 'http_request_duration_seconds',
    help: 'HTTP request duration by normalized route.',
    labelNames: ['route'],
    registers: [this.registry],
  });
  private readonly httpErrors = new Counter({
    name: 'http_request_errors_total',
    help: 'HTTP responses with status 400 or above by normalized route.',
    labelNames: ['route'],
    registers: [this.registry],
  });
  private readonly jobDuration = new Histogram({
    name: 'processing_job_duration_seconds',
    help: 'Processing job duration by model.',
    labelNames: ['model'],
    registers: [this.registry],
  });
  private readonly jobFailures = new Counter({
    name: 'processing_job_failures_total',
    help: 'Failed processing jobs by model.',
    labelNames: ['model'],
    registers: [this.registry],
  });
  private readonly uploadBytes = new Counter({
    name: 'upload_bytes_total',
    help: 'Total bytes accepted on image uploads.',
    registers: [this.registry],
  });
  private readonly uploadFiles = new Counter({
    name: 'upload_files_total',
    help: 'Total files accepted on image uploads.',
    registers: [this.registry],
  });
  private readonly storageUsed = new Gauge({
    name: 'storage_used_bytes',
    help: 'Storage bytes currently used by non-deleted images.',
    registers: [this.registry],
  });
  private readonly wsConnections = new Gauge({
    name: 'ws_connections_active',
    help: 'Active WebSocket connections.',
    registers: [this.registry],
  });
  private readonly dependencyUp = new Gauge({
    name: 'health_dependency_up',
    help: 'Dependency health status (1 up, 0 down).',
    labelNames: ['dependency'],
    registers: [this.registry],
  });

  private gaugeRefresh: Promise<void> | undefined;
  private gaugeRefreshedAt = 0;

  constructor(
    @InjectModel(Image.name) private readonly imageModel: Model<ImageDocument>,
    private readonly healthService: HealthService,
  ) {}

  observeHttp(
    method: string,
    route: string,
    status: number,
    durationSeconds: number,
  ): void {
    this.httpRequests.inc({ method, route, status: String(status) });
    this.httpDuration.observe({ route }, durationSeconds);
    if (status >= 400) this.httpErrors.inc({ route });
  }

  observeProcessing(
    model: string,
    durationSeconds: number,
    failed: boolean,
  ): void {
    this.jobDuration.observe({ model }, durationSeconds);
    if (failed) this.jobFailures.inc({ model });
  }

  observeUpload(bytes: number, files: number): void {
    this.uploadBytes.inc(bytes);
    this.uploadFiles.inc(files);
  }

  setWsConnections(value: number): void {
    this.wsConnections.set(value);
  }

  async render(): Promise<string> {
    await this.refreshGauges();
    return Registry.merge([
      this.registry,
      this.healthService.metrics,
    ]).metrics();
  }

  private async refreshGauges(): Promise<void> {
    if (
      Date.now() - this.gaugeRefreshedAt < GAUGE_TTL_MS &&
      this.gaugeRefreshedAt > 0
    ) {
      return;
    }
    if (this.gaugeRefresh) {
      await this.gaugeRefresh;
      return;
    }

    this.gaugeRefresh = this.loadGauges()
      .catch((error: unknown) => {
        this.logger.warn(
          { error: error instanceof Error ? error.message : String(error) },
          'Falha ao atualizar gauges de métricas',
        );
      })
      .finally(() => {
        this.gaugeRefreshedAt = Date.now();
        this.gaugeRefresh = undefined;
      });
    await this.gaugeRefresh;
  }

  private async loadGauges(): Promise<void> {
    const report = await this.healthService.ready();
    for (const [dependency, status] of Object.entries(report.checks)) {
      this.dependencyUp.set({ dependency }, status === 'up' ? 1 : 0);
    }

    const [usage] = await this.withTimeout(
      this.imageModel.aggregate<{ bytes: number }>([
        { $match: { deleted: { $ne: true } } },
        { $group: { _id: null, bytes: { $sum: '$sizeBytes' } } },
      ]),
      GAUGE_QUERY_TIMEOUT_MS,
    );
    this.storageUsed.set(usage?.bytes ?? 0);
  }

  private async withTimeout<T>(
    promise: Promise<T>,
    timeoutMs: number,
  ): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        promise,
        new Promise<T>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error('Timeout ao consultar storage')),
            timeoutMs,
          );
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}
