import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { prisma } from '../config/db';

const JWT_SECRET = process.env.JWT_SECRET || 'flashlink_x_jwt_secret_key_2026';

export interface AuthRequest extends Request {
  userId?: string;
  deviceId?: string;
}

export async function authMiddleware(req: AuthRequest, res: Response, next: NextFunction) {
  const authHeader = req.headers.authorization;
  if (!authHeader) {
    res.status(401).json({ error: 'Access denied: No token provided' });
    return;
  }

  const token = authHeader.split(' ')[1];
  try {
    const decoded = jwt.verify(token, JWT_SECRET) as { userId: string; deviceId?: string };
    const user = await prisma.user.findUnique({ where: { id: decoded.userId } });
    if (!user) {
      res.status(401).json({ error: 'Account not found' });
      return;
    }

    if (decoded.deviceId) {
      const device = await prisma.device.findFirst({
        where: { id: decoded.deviceId, userId: decoded.userId },
      });
      if (!device) {
        res.status(401).json({ error: 'This device session has been signed out or revoked.' });
        return;
      }
    }

    req.userId = decoded.userId;
    req.deviceId = decoded.deviceId;
    next();
  } catch {
    res.status(401).json({ error: 'Invalid authentication token' });
  }
}
