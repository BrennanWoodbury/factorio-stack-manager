import type { RequestHandler } from 'express';

/** Mounted before login and body parsing, so the same rule covers multipart and JSON writes. */
export const requireSameOriginWrite: RequestHandler = (req, res, next) => {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();

  const site = req.get('sec-fetch-site');
  const origin = req.get('origin');
  // Fetch Metadata describes the browser-facing origin, even behind a TLS terminator.
  if (site === 'same-origin' && origin !== 'null') return next();
  if (site === undefined) {
    // HTTP LAN deployments may lack Fetch Metadata. Compare the complete origin,
    // including scheme and port. Forwarding headers can come from any client.
    if (origin === `${req.protocol}://${req.get('host')}`) return next();

    // Browsers cannot add either header cross-origin without a successful preflight.
    // The manager only serves the dashboard and API on the same origin.
    if (!origin && !req.get('referer') &&
      (req.get('x-fsm-request') === '1' || /^Bearer\s+\S+$/i.test(req.get('authorization') ?? ''))) {
      return next();
    }
  }
  res.status(403).json({ error: { code: 'FORBIDDEN', message: 'A same-origin API request is required' } });
};
