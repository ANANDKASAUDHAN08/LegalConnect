import { Router, Request, Response } from 'express';
import { asyncHandler } from '../../utils/asyncHandler';
import { incrRateLimitKey } from '../../services/statsService';
import {
  getAuthoritativeMapConfig,
  getCuratedVectorStyle,
  getLocalPlacesForCoordinate,
  handleClientFailureReport
} from '../../services/mapConfigService';

const router = Router();

function getClientRefererHint(req: Request): string | undefined {
  const origin = req.headers.origin;
  if (typeof origin === 'string' && origin.trim()) return origin.trim();
  const referer = req.headers.referer;
  if (typeof referer === 'string' && referer.trim()) return referer.trim();
  return undefined;
}

// GET /api/legal/maps/config
router.get(
  '/maps/config',
  asyncHandler(async (req: Request, res: Response) => {
    const config = await getAuthoritativeMapConfig(getClientRefererHint(req));
    res.set('Cache-Control', 'public, max-age=120');
    return res.json({ success: true, data: config });
  })
);

// POST /api/legal/maps/report-failure
router.post(
  '/maps/report-failure',
  asyncHandler(async (req: Request, res: Response) => {
    const ip = String(req.headers['x-forwarded-for'] || req.ip || 'anon').split(',')[0].trim();
    const { count } = await incrRateLimitKey(`rate:maps:report:${ip}`, 60);
    if (count > 10) {
      return res.status(429).json({ success: false, message: 'Too many failure reports.' });
    }
    const config = await handleClientFailureReport(getClientRefererHint(req));
    return res.json({ success: true, data: config });
  })
);

// GET /api/legal/maps/style?theme=light|dark
router.get(
  '/maps/style',
  asyncHandler(async (req: Request, res: Response) => {
    const theme = String(req.query.theme || 'light').toLowerCase() === 'dark' ? 'dark' : 'light';
    const { style, etag, source } = await getCuratedVectorStyle(theme);

    res.set('ETag', etag);
    res.set('X-Style-Source', source);
    res.set('Cache-Control', 'public, max-age=3600, stale-while-revalidate=86400');

    if (req.headers['if-none-match'] === etag) {
      return res.status(304).end();
    }

    return res.json(style);
  })
);

// GET /api/legal/maps/local-places?lat=...&lng=...
router.get(
  '/maps/local-places',
  asyncHandler(async (req: Request, res: Response) => {
    const lat = Number(req.query.lat);
    const lng = Number(req.query.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
      return res.status(400).json({ success: false, message: 'Valid lat and lng query parameters are required.' });
    }

    const places = await getLocalPlacesForCoordinate(lat, lng);
    res.set('Cache-Control', 'public, max-age=86400, stale-while-revalidate=604800');
    return res.json({ success: true, count: places.length, data: places });
  })
);

export default router;