import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';

const JWT_SECRET = process.env.JWT_SECRET || 'flashlink_x_jwt_secret_key_2026';

export interface AuthRequest extends Request {
  userId?: string;
  deviceId?: string;
}

export function authMiddleware(req: AuthRequest, res: Response, next: NextFunction) {
  const authHeader = req.headers.authorization;
  if (!authHeader) {
    res.status(401).json({ error: 'Access denied: No token provided' });
    return;
  }

  const token = authHeader.split(' ')[1];
  try {
    const decoded = jwt.verify(token, JWT_SECRET) as { userId: string; deviceId: string };
    req.userId = decoded.userId;
    req.deviceId = decoded.deviceId;
    next();
  } catch (err) {
    res.status(401).json({ error: 'Invalid authentication token' });
  }
}
