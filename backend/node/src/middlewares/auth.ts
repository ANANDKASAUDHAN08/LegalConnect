import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';

export interface AuthenticatedRequest extends Request {
  userId?: string;
  userRole?: string;
  sessionId?: string;
  userName?: string;
  userEmail?: string;
}

interface JwtClaims extends jwt.JwtPayload {
  role?: string;
  SessionId?: string;
  sessionId?: string;
  name?: string;
  unique_name?: string;
  fullName?: string;
  email?: string;
  [claimUri: string]: unknown;
}

const isJwtClaims = (val: unknown): val is JwtClaims =>
  typeof val === 'object' && val !== null;

const getClaimString = (claims: JwtClaims, ...keys: string[]): string | undefined => {
  for (const key of keys) {
    const val = claims[key];
    if (typeof val === 'string' && val.trim().length > 0) {
      return val.trim();
    }
  }
  return undefined;
};

const populateUserClaims = (req: AuthenticatedRequest, decoded: JwtClaims, userId: string): void => {
  req.userId = String(userId);
  req.userRole = getClaimString(decoded, 'http://schemas.microsoft.com/ws/2008/06/identity/claims/role', 'role');
  req.sessionId = getClaimString(decoded, 'SessionId', 'sessionId');
  const rawName = getClaimString(decoded, 'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/name', 'name', 'unique_name', 'fullName');
  const rawEmail = getClaimString(decoded, 'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress', 'email');
  if (rawName) req.userName = rawName;
  if (rawEmail) req.userEmail = rawEmail;
};

/** Resolves a human-readable editor identity (name/email) from verified auth claims or token. */
export const resolveAuditActor = (req: Request): string => {
  const authReq = req as AuthenticatedRequest;
  let name = authReq.userName;
  let email = authReq.userEmail;

  if (!name && !email) {
    try {
      const token = extractTokenFromRequest(req);
      const claims: unknown = token ? jwt.decode(token) : null;
      if (isJwtClaims(claims)) {
        name = getClaimString(claims, 'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/name', 'name', 'unique_name', 'fullName');
        email = getClaimString(claims, 'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress', 'email');
      }
    } catch {
      // Fall back to userId below
    }
  }

  if (name && email && name !== email) return `${name} (${email})`;
  if (name || email) return String(name || email);
  return authReq.userId ? `Admin #${authReq.userId}` : 'admin';
};

export const extractTokenFromRequest = (req: Request): string | undefined => {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    return authHeader.split(' ')[1];
  } else if (req.headers.cookie) {
    const rawCookies = req.headers.cookie.split(';');
    for (const c of rawCookies) {
      const trimmed = c.trim();
      if (trimmed.startsWith('lc_admin_token=')) {
        return decodeURIComponent(trimmed.substring('lc_admin_token='.length));
      } else if (trimmed.startsWith('lc_token=')) {
        return decodeURIComponent(trimmed.substring('lc_token='.length));
      }
    }
  }
  return undefined;
};

export const requireAuth = (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  const token = extractTokenFromRequest(req);

  if (!token) {
    return res.status(401).json({ success: false, message: 'Authorization token required' });
  }

  const jwtSecret = process.env.JWT_SECRET;
  if (!jwtSecret) {
    console.error('CRITICAL: JWT_SECRET environment variable is not configured.');
    return res.status(500).json({ success: false, message: 'Server authentication configuration error.' });
  }

  try {
    const verified: unknown = jwt.verify(token, jwtSecret);

    if (!isJwtClaims(verified)) {
      return res.status(401).json({ success: false, message: 'Invalid token structure' });
    }

    const userId = getClaimString(
      verified,
      'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/nameidentifier',
      'sub',
      'nameid',
      'id'
    );
    if (!userId) {
      return res.status(401).json({ success: false, message: 'Token is missing user identity claim' });
    }
    populateUserClaims(req, verified, userId);
    next();
  } catch {
    return res.status(401).json({ success: false, message: 'Invalid or expired authorization token' });
  }
};

export const optionalAuth = (req: AuthenticatedRequest, _res: Response, next: NextFunction) => {
  const token = extractTokenFromRequest(req);
  if (!token) {
    return next();
  }

  const jwtSecret = process.env.JWT_SECRET;
  if (!jwtSecret) {
    return next();
  }

  try {
    const verified: unknown = jwt.verify(token, jwtSecret);
    if (isJwtClaims(verified)) {
      const userId = getClaimString(
        verified,
        'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/nameidentifier',
        'sub',
        'nameid',
        'id'
      );
      if (userId) {
        populateUserClaims(req, verified, userId);
      }
    }
  } catch {
    // Gracefully ignore invalid or expired tokens on optional auth endpoints
  }

  next();
};

/**
 * Middleware that enforces strict administrative role authorization.
 * Must be applied after requireAuth to ensure userId and userRole are populated.
 * Strictly restricts access to administrative roles ('admin', 'superadmin'); rejects all others with 403.
 */
export const requireAdmin = (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  const role = (req.userRole || '').trim().toLowerCase();
  const allowedRoles = ['admin', 'superadmin'];

  if (!allowedRoles.includes(role)) {
    return res.status(403).json({
      success: false,
      message: 'Access denied. Administrator privileges are required for this operation.'
    });
  }

  next();
};