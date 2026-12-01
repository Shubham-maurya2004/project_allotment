import { Controller, Get, Headers, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { PrismaService } from '../prisma.service';
import { getJwtSecret, isJwtActor } from '../security';

@Controller('dashboard')
export class DashboardController {
  private jwt = new JwtService({ secret: getJwtSecret() });
  constructor(private prisma: PrismaService) {}

  @Get()
  async summary(@Headers('authorization') authorization?: string) {
    if (!authorization?.startsWith('Bearer ')) throw new UnauthorizedException();
    let payload;
    try {
      payload = this.jwt.verify(authorization.slice(7));
    } catch {
      throw new UnauthorizedException();
    }
    if (!isJwtActor(payload)) throw new UnauthorizedException();

    const [students, faculty, groups, allocations, submitted, programmeRows] = await Promise.all([
      this.prisma.student.count(),
      this.prisma.faculty.count({ where: { active: true } }),
      this.prisma.projectGroup.count(),
      this.prisma.allocation.count({ where: { status: 'ACTIVE' } }),
      this.prisma.projectGroup.count({ where: { status: 'SUBMITTED' } }),
      this.prisma.programme.findMany({ select: { id: true, name: true }, orderBy: { code: 'asc' } }),
    ]);
    const programmes = await Promise.all(programmeRows.map(async (programme) => ({
      name: programme.name,
      groups: await this.prisma.projectGroup.count({ where: { cycle: { programmeId: programme.id } } }),
    })));
    return {
      role: payload.role,
      stats: { students, faculty, groups, allocatedGroups: allocations, pendingRegistrations: submitted },
      programmes,
      recentNotifications: [],
    };
  }
}
