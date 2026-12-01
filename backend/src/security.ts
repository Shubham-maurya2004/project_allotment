import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import type { Role } from '@prisma/client';
import { PrismaService } from './prisma.service';

export type JwtActor = {
  sub: string;
  role: Role;
  email?: string;
};

const roles = new Set<Role>(['STUDENT', 'FACULTY', 'ADMIN']);

export function getJwtSecret() {
  const secret = process.env.JWT_SECRET?.trim();
  if (process.env.NODE_ENV === 'production' && (!secret || secret.length < 32)) {
    throw new Error('JWT_SECRET must be configured with at least 32 characters in production');
  }
  return secret || 'development-only-secret';
}

export function isJwtActor(payload: unknown): payload is JwtActor {
  if (!payload || typeof payload !== 'object') return false;
  const actor = payload as { sub?: unknown; role?: unknown; email?: unknown };
  return typeof actor.sub === 'string'
    && roles.has(actor.role as Role)
    && (actor.email === undefined || typeof actor.email === 'string');
}

export function assertActiveActor(payload: unknown, user: { active: boolean; role: string } | null): JwtActor {
  if (!isJwtActor(payload) || !user?.active || user.role !== payload.role) {
    throw new UnauthorizedException();
  }
  return payload;
}

export function requireCredentials(body: unknown): { email: string; password: string } {
  if (!body || typeof body !== 'object') throw new UnauthorizedException('Invalid credentials');
  const credentials = body as { email?: unknown; password?: unknown };
  if (typeof credentials.email !== 'string' || !credentials.email.trim()
    || typeof credentials.password !== 'string' || !credentials.password) {
    throw new UnauthorizedException('Invalid credentials');
  }
  return { email: credentials.email.trim().toLowerCase(), password: credentials.password };
}

@Injectable()
export class ActiveSessionGuard implements CanActivate {
  private readonly jwt = new JwtService({ secret: getJwtSecret() });

  constructor(private readonly prisma: PrismaService) {}

  async canActivate(context: ExecutionContext) {
    const request = context.switchToHttp().getRequest<{ headers: { authorization?: string } }>();
    const authorization = request.headers.authorization;
    if (!authorization) return true;
    if (!authorization.startsWith('Bearer ')) throw new UnauthorizedException();

    let payload: unknown;
    try {
      payload = this.jwt.verify(authorization.slice(7));
    } catch {
      throw new UnauthorizedException();
    }
    if (!isJwtActor(payload)) throw new UnauthorizedException();

    const user = await this.prisma.user.findUnique({
      where: { id: payload.sub },
      select: { active: true, role: true },
    });
    assertActiveActor(payload, user);
    return true;
  }
}
