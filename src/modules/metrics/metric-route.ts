import type { Request } from 'express';

const MAX_ROUTE_LENGTH = 128;

export function metricRoute(req: Request): string {
  const routePath = req.route?.path;
  const template =
    typeof routePath === 'string'
      ? routePath
      : Array.isArray(routePath)
        ? routePath.find((item): item is string => typeof item === 'string')
        : undefined;
  const base =
    typeof req.baseUrl === 'string' && req.baseUrl !== '/' ? req.baseUrl : '';
  const route = `${base}${template ?? 'unmatched'}`;
  const normalized = route.startsWith('/') ? route : `/${route}`;
  return normalized.slice(0, MAX_ROUTE_LENGTH);
}
