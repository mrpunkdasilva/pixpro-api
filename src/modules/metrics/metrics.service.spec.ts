import { Model } from 'mongoose';
import { Registry } from 'prom-client';
import { HealthService } from '../health/health.service';
import { ImageDocument } from '../images/schemas/image.schema';
import { MetricsService } from './metrics.service';

describe('MetricsService', () => {
  let service: MetricsService;
  let imageModel: { aggregate: jest.Mock };
  let healthService: { ready: jest.Mock; metrics: Registry };

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  beforeEach(() => {
    imageModel = {
      aggregate: jest.fn().mockResolvedValue([{ bytes: 4096 }]),
    };
    healthService = {
      metrics: new Registry(),
      ready: jest.fn().mockResolvedValue({
        checks: { api: 'up', mongo: 'down' },
      }),
    };
    service = new MetricsService(
      imageModel as unknown as Model<ImageDocument>,
      healthService as unknown as HealthService,
    );
  });

  it('exposes counters, histograms and gauges without raw labels', async () => {
    service.observeHttp('GET', '/users', 200, 0.1);
    service.observeHttp('GET', '/users', 500, 0.2);
    service.observeProcessing('model-1', 0.5, true);
    service.observeUpload(1024, 2);
    service.setWsConnections(3);

    const text = await service.render();

    expect(text).toContain(
      'http_requests_total{method="GET",route="/users",status="200"} 1',
    );
    expect(text).toContain('http_request_errors_total{route="/users"} 1');
    expect(text).toContain('processing_job_failures_total{model="model-1"} 1');
    expect(text).toContain(
      'processing_job_duration_seconds_sum{model="model-1"} 0.5',
    );
    expect(text).toContain('upload_bytes_total 1024');
    expect(text).toContain('upload_files_total 2');
    expect(imageModel.aggregate).toHaveBeenCalledWith([
      { $match: { deleted: { $ne: true } } },
      { $group: { _id: null, bytes: { $sum: '$sizeBytes' } } },
    ]);
    expect(text).toContain('storage_used_bytes 4096');
    expect(text).toContain('ws_connections_active 3');
    expect(text).toContain('health_dependency_up{dependency="mongo"} 0');
    expect(text).not.toContain('user_id=');
    expect(text).not.toContain('email=');
  });

  it('reports zero storage when there are no images', async () => {
    imageModel.aggregate.mockResolvedValueOnce([]);

    expect(await service.render()).toContain('storage_used_bytes 0');
  });

  it('caches gauge refresh within the TTL', async () => {
    await service.render();
    await service.render();

    expect(imageModel.aggregate).toHaveBeenCalledTimes(1);
    expect(healthService.ready).toHaveBeenCalledTimes(1);
  });

  it('keeps the last storage value when a refresh fails', async () => {
    await service.render();
    jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 6000);
    imageModel.aggregate.mockRejectedValueOnce(new Error('mongo indisponível'));

    const text = await service.render();

    expect(text).toContain('storage_used_bytes 4096');
  });

  it('bounds the storage query with a timeout', async () => {
    jest.useFakeTimers();
    imageModel.aggregate.mockReturnValueOnce(new Promise(() => undefined));

    const rendering = service.render();
    await jest.advanceTimersByTimeAsync(1001);

    await expect(rendering).resolves.toContain('storage_used_bytes 0');
  });
});
