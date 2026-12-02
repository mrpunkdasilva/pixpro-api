import type { Request } from 'express';
import { metricRoute } from './metric-route';

function request(route?: string | string[], baseUrl = ''): Request {
  return {
    route: route === undefined ? undefined : { path: route },
    baseUrl,
  } as unknown as Request;
}

describe('metricRoute', () => {
  it('usa o template da rota sem valores dinâmicos', () => {
    expect(metricRoute(request('/projects/:projectId/batches'))).toBe(
      '/projects/:projectId/batches',
    );
  });

  it('inclui o baseUrl quando presente', () => {
    expect(metricRoute(request('/:id', '/api/images'))).toBe('/api/images/:id');
  });

  it('usa a primeira rota quando o path é um array', () => {
    expect(metricRoute(request(['/first', '/second']))).toBe('/first');
  });

  it('usa unmatched para requisições sem rota', () => {
    expect(metricRoute(request())).toBe('/unmatched');
  });

  it('limita o tamanho do label', () => {
    expect(metricRoute(request(`/${'a'.repeat(200)}`))).toHaveLength(128);
  });
});
