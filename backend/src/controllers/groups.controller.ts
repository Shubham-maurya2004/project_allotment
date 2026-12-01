import { Controller, Get, Post, Body, Headers, UnauthorizedException, BadRequestException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { PrismaService } from '../prisma.service';
import { getJwtSecret } from '../security';

@Controller('groups')
export class GroupsController {
  private jwt = new JwtService({ secret: getJwtSecret() });
  constructor(private prisma: PrismaService) {}

  private async actor(authorization?: string) {
    if (!authorization?.startsWith('Bearer ')) throw new UnauthorizedException();
    let payload: any;
    try { payload = this.jwt.verify(authorization.slice(7)); } catch { throw new UnauthorizedException(); }
    const user = await this.prisma.user.findUnique({ where: { id: payload.sub }, select: { role: true, active: true } });
    if (!user?.active || user.role !== payload.role) throw new UnauthorizedException();
    return payload;
  }

  @Get('student/cycles')
  async studentCycles(@Headers('authorization') authorization?: string) {
    const payload = await this.actor(authorization);
    if (payload.role !== 'STUDENT') throw new BadRequestException('Student access required');
    const user = await this.prisma.user.findUnique({ where: { id: payload.sub }, include: { student: true } });
    if (!user?.student || user.student.verificationStatus !== 'VERIFIED') {
      throw new BadRequestException('Verified student profile required');
    }
    const now = new Date();
    return this.prisma.allocationCycle.findMany({
      where: {
        active: true,
        programmeId: user.student.programmeId,
        batchId: user.student.batchId,
        semester: user.student.semester,
        registrationOpen: { lte: now },
        registrationClose: { gte: now },
      },
      include: { session: true, programme: true, batch: true },
      orderBy: { registrationClose: 'asc' },
    });
  }

  @Get()
  async list(@Headers('authorization') authorization?: string) {
    const payload = await this.actor(authorization);
    if (payload.role === 'STUDENT') {
      return this.prisma.projectGroup.findMany({
        where: { members: { some: { student: { userId: payload.sub }, active: true } } },
        include: {
          cycle: { include: { session: true, programme: true, batch: true } },
          members: {
            include: {
              student: { include: { user: { select: { id: true, name: true, email: true } } } },
            },
          },
          allocations: { include: { faculty: true } },
          project: { include: { groupMilestones: { include: { milestone: true, submissions: true } } } },
        },
        orderBy: { id: 'desc' },
      });
    }
    if (payload.role === 'FACULTY') {
      const faculty = await this.prisma.faculty.findUnique({ where: { userId: payload.sub } });
      if (!faculty?.active) throw new BadRequestException('Active faculty profile required');
      return this.prisma.projectGroup.findMany({
        where: { allocations: { some: { facultyId: faculty.id, status: 'ACTIVE' } } },
        include: {
          cycle: { include: { session: true, programme: true, batch: true } },
          members: { where: { active: true }, include: { student: { include: { user: { select: { id: true, name: true, email: true } } } } } },
          allocations: { include: { faculty: true } },
          project: { include: { groupMilestones: { include: { milestone: true, submissions: true } } } },
        },
        orderBy: { id: 'desc' },
      });
    }
    if (payload.role !== 'ADMIN') throw new BadRequestException('Role not authorized');
    return this.prisma.projectGroup.findMany({
      include: {
        cycle: { include: { session: true, programme: true, batch: true } },
        members: {
          include: {
            student: { include: { user: { select: { id: true, name: true, email: true } } } },
          },
        },
        allocations: { include: { faculty: true } },
        project: { include: { groupMilestones: { include: { milestone: true, submissions: true } } } },
      },
      orderBy: { id: 'desc' },
    });
  }

  @Post()
  async create(@Headers('authorization') authorization: string | undefined, @Body() body: { cycleId: string; name?: string }) {
    const payload = await this.actor(authorization);
    if (payload.role !== 'STUDENT') throw new BadRequestException('Only verified students can create groups');
    if (typeof body.cycleId !== 'string' || !body.cycleId.trim()) throw new BadRequestException('Allocation cycle is required');
    const user = await this.prisma.user.findUnique({ where: { id: payload.sub }, include: { student: true } });
    if (!user?.active || !user.student || user.student.verificationStatus !== 'VERIFIED') {
      throw new BadRequestException('Student verification is required');
    }
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (name.length > 100) throw new BadRequestException('Group name must be 100 characters or fewer');
    try {
      return await this.prisma.$transaction(async (tx) => {
        const cycle = await tx.allocationCycle.findUnique({ where: { id: body.cycleId }, include: { config: true } });
        if (!cycle || !cycle.active) throw new BadRequestException('Allocation cycle is not active');
        const now = new Date();
        const lateRegistrationClosed = now > cycle.registrationClose &&
          (!cycle.config?.allowLateRegistration || now >= cycle.allocationOpen);
        if (now < cycle.registrationOpen || lateRegistrationClosed) throw new BadRequestException('Registration is closed');
        if (user.student!.programmeId !== cycle.programmeId || user.student!.batchId !== cycle.batchId || user.student!.semester !== cycle.semester) {
          throw new BadRequestException('You are not eligible for this allocation cycle');
        }
        const existingMembership = await tx.groupMembership.findFirst({
          where: {
            studentId: user.student!.id,
            active: true,
            group: { cycleId: cycle.id, status: { not: 'CANCELLED' } },
          },
        });
        if (existingMembership) throw new BadRequestException('You already belong to an active group in this cycle');
        const created = await tx.projectGroup.create({
          data: {
            name: name || undefined,
            cycleId: cycle.id,
            leaderId: user.student!.id,
            members: { create: { studentId: user.student!.id } },
          },
          include: { members: true },
        });
        await tx.auditLog.create({
          data: { actorId: payload.sub, action: 'CREATE_GROUP', entityType: 'ProjectGroup', entityId: created.id },
        });
        return created;
      }, { isolationLevel: 'Serializable' });
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'P2034') {
        throw new BadRequestException('Another group action completed at the same time. Reload and try again.');
      }
      throw error;
    }
  }
}
