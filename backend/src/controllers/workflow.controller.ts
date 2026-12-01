import { BadRequestException, Body, Controller, Delete, ForbiddenException, Get, Headers, Logger, Param, Post, Put, Res, UploadedFile, UseInterceptors, UnauthorizedException } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcrypt';
import { randomUUID } from 'crypto';
import { basename, extname } from 'path';
import type { Response } from 'express';
import { createNotifications } from '../notification-preferences';
import { PrismaService } from '../prisma.service';
import { getJwtSecret } from '../security';
import { StorageService } from '../storage.service';

@Controller()
export class WorkflowController {
  private jwt = new JwtService({ secret: getJwtSecret() });
  private readonly logger = new Logger(WorkflowController.name);
  constructor(private prisma: PrismaService, private storage: StorageService) {}

  private actor(authorization?: string) {
    if (!authorization?.startsWith('Bearer ')) throw new UnauthorizedException();
    try { return this.jwt.verify(authorization.slice(7)); } catch { throw new UnauthorizedException(); }
  }

  private requireRole(payload: any, roles: string[]) {
    if (!roles.includes(payload.role)) throw new ForbiddenException('Role not authorized');
  }

  private audit(actorId: string, action: string, entityType: string, entityId?: string, details?: any) {
    return this.prisma.auditLog.create({ data: { actorId, action, entityType, entityId, details } });
  }

  private rethrowConflict(error: unknown, message: string): never {
    if (error instanceof Error && 'code' in error && ['P2002', 'P2034'].includes(String(error.code))) {
      throw new BadRequestException(message);
    }
    throw error;
  }

  @Post('groups/:id/members')
  async addMember(@Headers('authorization') authorization: string | undefined, @Param('id') id: string, @Body() body: { rollNumber: string }) {
    const payload = this.actor(authorization);
    this.requireRole(payload, ['STUDENT', 'ADMIN']);
    if (typeof body.rollNumber !== 'string' || !body.rollNumber.trim()) throw new BadRequestException('Student roll number is required');
    const rollNumber = body.rollNumber.trim().toUpperCase();
    try {
      return await this.prisma.$transaction(async (tx) => {
        const group = await tx.projectGroup.findUnique({ where: { id }, include: { cycle: { include: { config: true } } } });
        if (!group || ['SUBMITTED', 'LOCKED', 'ALLOCATED', 'CANCELLED'].includes(group.status)) {
          throw new BadRequestException('Group membership is locked or unavailable');
        }
        if (payload.role === 'STUDENT') {
          const leader = await tx.student.findUnique({ where: { userId: payload.sub }, select: { id: true } });
          if (!leader || group.leaderId !== leader.id) throw new ForbiddenException('Only the group leader can add members');
          const now = new Date();
          const lateRegistrationClosed = now > group.cycle.registrationClose &&
            (!group.cycle.config?.allowLateRegistration || now >= group.cycle.allocationOpen);
          if (!group.cycle.active || now < group.cycle.registrationOpen || lateRegistrationClosed) throw new BadRequestException('Group registration is closed');
        }
        const [memberCount, student] = await Promise.all([
          tx.groupMembership.count({ where: { groupId: id, active: true } }),
          tx.student.findUnique({
            where: { rollNumber },
            include: { user: { select: { id: true, name: true, email: true, active: true } } },
          }),
        ]);
        if (memberCount >= group.cycle.maxGroupSize) throw new BadRequestException('Maximum group size reached');
        if (!student) throw new BadRequestException('Roll number not found');
        if (!student.user.active || student.verificationStatus !== 'VERIFIED') throw new BadRequestException('Student is not verified and active');
        if (student.programmeId !== group.cycle.programmeId || student.batchId !== group.cycle.batchId || student.semester !== group.cycle.semester) {
          throw new BadRequestException('Student is not eligible for this allocation cycle');
        }
        const existing = await tx.groupMembership.findFirst({
          where: { studentId: student.id, active: true, group: { cycleId: group.cycleId, status: { not: 'CANCELLED' } } },
        });
        if (existing) throw new BadRequestException('Student already belongs to an active group in this cycle');
        await tx.groupMembership.create({ data: { groupId: id, studentId: student.id } });
        await createNotifications(tx, 'groupRegistration', [{
            userId: student.user.id,
            title: 'Added to project group',
            message: `You were added to project group ${group.name || id}. Report it if this was unauthorized.`,
            type: 'MEMBERSHIP',
        }]);
        await tx.auditLog.create({
          data: { actorId: payload.sub, action: 'ADD_MEMBER', entityType: 'ProjectGroup', entityId: id, details: { studentId: student.id, rollNumber } },
        });
        return tx.projectGroup.findUnique({
          where: { id },
          include: {
            members: {
              where: { active: true },
              include: { student: { include: { user: { select: { id: true, name: true, email: true } } } } },
            },
          },
        });
      }, { isolationLevel: 'Serializable' });
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'P2034') {
        throw new BadRequestException('A concurrent membership change occurred. Reload the group and try again.');
      }
      throw error;
    }
  }

  @Post('groups/:id/disputes')
  async disputeMembership(@Headers('authorization') authorization: string | undefined, @Param('id') id: string, @Body() body: { studentId: string; reason: string }) {
    const payload = this.actor(authorization);
    this.requireRole(payload, ['STUDENT', 'ADMIN']);
    if (!body.studentId || !body.reason?.trim() || body.reason.trim().length > 1000) throw new BadRequestException('A group member and dispute reason of at most 1,000 characters are required');
    return this.prisma.$transaction(async (tx) => {
      const membership = await tx.groupMembership.findFirst({
        where: { groupId: id, studentId: body.studentId, active: true },
        include: { group: true, student: { include: { user: true } } },
      });
      if (!membership) throw new BadRequestException('The disputed student is not an active member of this group');
      if (payload.role === 'STUDENT' && !await tx.groupMembership.findFirst({
        where: { groupId: id, active: true, student: { userId: payload.sub } },
        select: { id: true },
      })) throw new ForbiddenException('Only a current group member can report a membership dispute');
      const openDispute = await tx.groupMembershipDispute.findFirst({
        where: { groupId: id, studentId: body.studentId, resolved: false },
      });
      if (openDispute) throw new BadRequestException('An unresolved dispute already exists for this membership');
      const result = await tx.groupMembershipDispute.create({ data: { groupId: id, studentId: body.studentId, reason: body.reason.trim() } });
      await createNotifications(tx, 'groupRegistration', (await tx.user.findMany({ where: { role: 'ADMIN', active: true }, select: { id: true } })).map((user) => ({
          userId: user.id,
          title: 'Membership dispute',
          message: `A membership dispute was reported for group ${membership.group.name || id}.`,
          type: 'DISPUTE',
      })));
      await tx.auditLog.create({
        data: { actorId: payload.sub, action: 'REPORT_MEMBER_DISPUTE', entityType: 'ProjectGroup', entityId: id, details: { disputeId: result.id, studentId: body.studentId } },
      });
      return result;
    });
  }

  @Post('groups/:id/submit')
  async submitGroup(@Headers('authorization') authorization: string | undefined, @Param('id') id: string) {
    const payload = this.actor(authorization);
    this.requireRole(payload, ['STUDENT', 'ADMIN']);
    return this.prisma.$transaction(async (tx) => {
      const group = await tx.projectGroup.findUnique({ where: { id }, include: { cycle: { include: { config: true } } } });
      if (!group) throw new BadRequestException('Group not found');
      if (group.status !== 'DRAFT' && group.status !== 'INCOMPLETE') throw new BadRequestException('Group is already submitted or locked');
      const now = new Date();
      const lateRegistrationClosed = now > group.cycle.registrationClose &&
        (!group.cycle.config?.allowLateRegistration || now >= group.cycle.allocationOpen);
      if (!group.cycle.active || now < group.cycle.registrationOpen || lateRegistrationClosed) throw new BadRequestException('Group registration is closed');
      if (payload.role === 'STUDENT') {
        const leader = await tx.student.findUnique({ where: { userId: payload.sub }, select: { id: true } });
        if (!leader || group.leaderId !== leader.id) throw new ForbiddenException('Only the group leader can submit the group');
      }
      const members = await tx.groupMembership.findMany({ where: { groupId: id, active: true }, include: { student: { include: { user: true } } } });
      if (members.length < group.cycle.minGroupSize || members.length > group.cycle.maxGroupSize) {
        throw new BadRequestException(`Group must contain ${group.cycle.minGroupSize}-${group.cycle.maxGroupSize} active members`);
      }
      if (members.some((member) => !member.student.user.active || member.student.verificationStatus !== 'VERIFIED')) {
        throw new BadRequestException('Every group member must have an active verified student account');
      }
      const result = await tx.projectGroup.update({ where: { id }, data: { status: 'SUBMITTED', submittedAt: now } });
      await createNotifications(tx, 'groupRegistration', members.map((member) => ({
          userId: member.student.userId,
          title: 'Project group submitted',
          message: `Group ${group.name || id} has been submitted and its membership is locked.`,
          type: 'GROUP',
      })));
      await tx.auditLog.create({
        data: { actorId: payload.sub, action: 'SUBMIT_GROUP', entityType: 'ProjectGroup', entityId: id, details: { memberCount: members.length } },
      });
      return result;
    });
  }

  @Post('groups/:id/reopen')
  async reopenGroup(@Headers('authorization') authorization: string | undefined, @Param('id') id: string) {
    const payload = this.actor(authorization);
    this.requireRole(payload, ['ADMIN']);
    return this.prisma.$transaction(async (tx) => {
      const group = await tx.projectGroup.findUnique({ where: { id }, include: { allocations: { where: { status: 'ACTIVE' } }, members: { where: { active: true }, include: { student: true } } } });
      if (!group || group.status === 'CANCELLED' || group.allocations.length) throw new BadRequestException('Only an unallocated group can be reopened');
      const result = await tx.projectGroup.update({ where: { id }, data: { status: 'INCOMPLETE', submittedAt: null } });
      await createNotifications(tx, 'groupRegistration', group.members.map((member) => ({
          userId: member.student.userId,
          title: 'Project group reopened',
          message: 'Your group registration has been reopened for membership changes.',
          type: 'GROUP',
      })));
      await tx.auditLog.create({ data: { actorId: payload.sub, action: 'REOPEN_GROUP', entityType: 'ProjectGroup', entityId: id } });
      return result;
    });
  }

  @Get('groups/:id/preferences')
  async getPreferences(@Headers('authorization') authorization: string | undefined, @Param('id') id: string) {
    const payload = this.actor(authorization);
    this.requireRole(payload, ['STUDENT', 'FACULTY', 'ADMIN']);
    const group = await this.prisma.projectGroup.findUnique({ where: { id } });
    if (!group) throw new BadRequestException('Group not found');
    if (payload.role === 'STUDENT') {
      const membership = await this.prisma.groupMembership.findFirst({ where: { groupId: id, active: true, student: { userId: payload.sub } } });
      if (!membership) throw new ForbiddenException('You are not a member of this group');
      return this.prisma.preferenceVersion.findMany({ where: { groupId: id }, include: { preferences: { select: { rank: true, facultyId: true } } }, orderBy: { version: 'desc' } });
    }
    if (payload.role === 'FACULTY') throw new ForbiddenException('Faculty preferences are confidential');
    return this.prisma.preferenceVersion.findMany({ where: { groupId: id }, include: { preferences: true }, orderBy: { version: 'desc' } });
  }

  @Get('groups/:id/eligible-faculty')
  async eligibleFaculty(@Headers('authorization') authorization: string | undefined, @Param('id') id: string) {
    const payload = this.actor(authorization);
    this.requireRole(payload, ['STUDENT']);
    const group = await this.prisma.projectGroup.findUnique({
      where: { id },
      include: { cycle: { include: { cycleFaculty: { include: { faculty: { include: { user: { select: { active: true } } } } } } } } },
    });
    if (!group) throw new BadRequestException('Group not found');
    const membership = await this.prisma.groupMembership.findFirst({ where: { groupId: id, active: true, student: { userId: payload.sub } } });
    if (!membership) throw new ForbiddenException('You are not a member of this group');
    return group.cycle.cycleFaculty
      .filter((entry) => entry.eligible && entry.faculty.active && entry.faculty.user.active)
      .map((entry) => ({ id: entry.facultyId, name: entry.faculty.name }));
  }

  @Post('groups/:id/preferences')
  async submitPreferences(@Headers('authorization') authorization: string | undefined, @Param('id') id: string, @Body() body: { facultyIds: string[] }) {
    const payload = this.actor(authorization);
    this.requireRole(payload, ['STUDENT', 'ADMIN']);
    if (!Array.isArray(body.facultyIds) || body.facultyIds.length === 0) throw new BadRequestException('At least one faculty preference is required');
    if (new Set(body.facultyIds).size !== body.facultyIds.length) throw new BadRequestException('Duplicate faculty preferences are not allowed');
    const group = await this.prisma.projectGroup.findUnique({
      where: { id },
      include: {
        allocations: { where: { status: 'ACTIVE' }, select: { id: true, status: true } },
        cycle: {
          include: {
            cycleFaculty: {
              include: { faculty: { include: { user: { select: { active: true } } } } },
            },
            config: true,
          },
        },
      },
    });
    if (!group) throw new BadRequestException('Group not found');
    if (payload.role === 'STUDENT') {
      const student = await this.prisma.student.findUnique({ where: { userId: payload.sub }, select: { id: true } });
      if (!student || group.leaderId !== student.id) throw new ForbiddenException('Only the group leader can submit group preferences');
    }
    if (group.status !== 'SUBMITTED') throw new BadRequestException('Submit the group registration before submitting preferences');
    if (group.allocations?.some((allocation) => allocation.status === 'ACTIVE')) throw new BadRequestException('Preferences are locked after allocation');
    const now = new Date();
    const lateRegistrationClosed = now > group.cycle.registrationClose &&
      (!group.cycle.config?.allowLateRegistration || now >= group.cycle.allocationOpen);
    if (!group.cycle.active || lateRegistrationClosed) throw new BadRequestException('The faculty preference deadline has passed');
    if (body.facultyIds.length > group.cycle.preferenceCount) throw new BadRequestException(`Maximum ${group.cycle.preferenceCount} preferences allowed`);
    const eligible = group.cycle.cycleFaculty
      .filter((item) => item.eligible && item.faculty.active && item.faculty.user.active)
      .map((item) => item.facultyId);
    if (body.facultyIds.some((facultyId) => !eligible.includes(facultyId))) throw new BadRequestException('A selected faculty member is not eligible');
    try {
      return await this.prisma.$transaction(async (tx) => {
        const latest = await tx.preferenceVersion.findFirst({ where: { groupId: id }, orderBy: { version: 'desc' } });
        if (latest?.submittedAt) throw new BadRequestException('Preferences are locked. Ask an administrator to reopen them.');
        const version = latest
          ? await tx.preferenceVersion.update({ where: { id: latest.id }, data: { submittedAt: new Date() } })
          : await tx.preferenceVersion.create({ data: { groupId: id, version: 1, submittedAt: new Date() } });
        await tx.guidePreference.createMany({
          data: body.facultyIds.map((facultyId, index) => ({ groupId: id, versionId: version.id, facultyId, rank: index + 1 })),
        });
        await tx.auditLog.create({
          data: { actorId: payload.sub, action: 'SUBMIT_PREFERENCES', entityType: 'ProjectGroup', entityId: id, details: { version: version.version, count: body.facultyIds.length } },
        });
        return tx.preferenceVersion.findUnique({ where: { id: version.id }, include: { preferences: true } });
      }, { isolationLevel: 'Serializable' });
    } catch (error) {
      this.rethrowConflict(error, 'Preferences changed concurrently. Reload the group and try again.');
    }
  }

  @Post('groups/:id/reopen-preferences')
  async reopenPreferences(@Headers('authorization') authorization: string | undefined, @Param('id') id: string) {
    const payload = this.actor(authorization);
    this.requireRole(payload, ['ADMIN']);
    try {
      return await this.prisma.$transaction(async (tx) => {
      const group = await tx.projectGroup.findUnique({
        where: { id },
        include: { cycle: { include: { config: true } }, members: { where: { active: true }, include: { student: true } }, allocations: { where: { status: 'ACTIVE' } } },
      });
      if (!group || group.status !== 'SUBMITTED' || group.allocations.length) {
        throw new BadRequestException('Only a submitted, unallocated group can reopen preferences');
      }
      const now = new Date();
      const lateRegistrationClosed = now > group.cycle.registrationClose &&
        (!group.cycle.config?.allowLateRegistration || now >= group.cycle.allocationOpen);
      if (!group.cycle.active || lateRegistrationClosed || now >= group.cycle.allocationOpen) {
        throw new BadRequestException('Preferences can no longer be reopened for this cycle');
      }
      const latest = await tx.preferenceVersion.findFirst({ where: { groupId: id }, orderBy: { version: 'desc' } });
      if (!latest?.submittedAt) throw new BadRequestException('There are no submitted preferences to reopen');
      const draft = await tx.preferenceVersion.create({ data: { groupId: id, version: latest.version + 1 } });
      await createNotifications(tx, 'facultyAllocation', group.members.map((member) => ({
          userId: member.student.userId,
          title: 'Faculty preferences reopened',
          message: `Submit revised faculty preferences for group ${group.name || id} before the registration deadline.`,
          type: 'PREFERENCE',
      })));
      await tx.auditLog.create({
        data: { actorId: payload.sub, action: 'REOPEN_PREFERENCES', entityType: 'ProjectGroup', entityId: id, details: { version: draft.version } },
      });
      return { reopened: true, version: draft.version };
      }, { isolationLevel: 'Serializable' });
    } catch (error) {
      this.rethrowConflict(error, 'Preferences changed concurrently. Reload the group and try again.');
    }
  }

  @Post('allocation/groups/:id')
  async allocateGroup(@Headers('authorization') authorization: string | undefined, @Param('id') id: string, @Body() body: { facultyId: string }) {
    const payload = this.actor(authorization);
    this.requireRole(payload, ['ADMIN']);
    if (!body.facultyId) throw new BadRequestException('Faculty is required');
    try {
      return await this.prisma.$transaction(async (tx) => {
        const group = await tx.projectGroup.findUnique({
          where: { id },
          include: { cycle: true, members: { where: { active: true }, include: { student: true } } },
        });
        if (!group || group.status !== 'SUBMITTED') throw new BadRequestException('Only submitted groups can be allocated');
        const now = new Date();
        if (!group.cycle.active || group.cycle.allocationOpen > now || group.cycle.allocationClose < now) throw new BadRequestException('Allocation period is not open');
        if (group.members.length < group.cycle.minGroupSize || group.members.length > group.cycle.maxGroupSize) {
          throw new BadRequestException('Group membership does not satisfy this cycle configuration');
        }
        const existing = await tx.allocation.findFirst({ where: { groupId: id, cycleId: group.cycleId, status: 'ACTIVE' } });
        if (existing) throw new BadRequestException('Group is already allocated');
        const latestPreferences = await tx.preferenceVersion.findFirst({
          where: { groupId: id, submittedAt: { not: null } },
          orderBy: { version: 'desc' },
          include: { preferences: true },
        });
        if (!latestPreferences?.preferences.some((preference) => preference.facultyId === body.facultyId)) {
          throw new BadRequestException('Only faculty in the group’s latest submitted preference list can be selected');
        }
        const cycleFaculty = await tx.cycleFaculty.findUnique({
          where: { cycleId_facultyId: { cycleId: group.cycleId, facultyId: body.facultyId } },
          include: { faculty: { include: { user: { select: { id: true, active: true } } } } },
        });
        if (!cycleFaculty?.eligible || !cycleFaculty.faculty.active || !cycleFaculty.faculty.user.active) {
          throw new BadRequestException('Faculty is not eligible and active for this cycle');
        }
        const allocated = await tx.allocation.count({ where: { facultyId: body.facultyId, cycleId: group.cycleId, status: 'ACTIVE' } });
        if (allocated >= cycleFaculty.maxGroups) throw new BadRequestException('Faculty capacity has been reached');
        const allocation = await tx.allocation.create({
          data: { groupId: id, facultyId: body.facultyId, cycleId: group.cycleId, allocatedBy: payload.sub },
        });
        await tx.projectGroup.update({ where: { id }, data: { status: 'ALLOCATED' } });
        const project = await tx.project.upsert({
          where: { groupId: id },
          update: { status: 'ACTIVE' },
          create: { groupId: id, status: 'ACTIVE' },
        });
        const milestones = await tx.milestone.findMany({ where: { cycleId: group.cycleId, active: true }, orderBy: { sequence: 'asc' } });
        await tx.groupMilestone.createMany({
          data: milestones.map((milestone) => ({ projectId: project.id, milestoneId: milestone.id, originalDeadline: milestone.deadline })),
          skipDuplicates: true,
        });
        await createNotifications(tx, 'facultyAllocation', [
            ...group.members.map((member) => ({
              userId: member.student.userId,
              title: 'Faculty allocated',
              message: `Your group ${group.name || id} has been allocated to ${cycleFaculty.faculty.name}.`,
              type: 'ALLOCATION',
            })),
            {
              userId: cycleFaculty.faculty.user.id,
              title: 'Project group assigned',
              message: `You have been assigned to group ${group.name || id}.`,
              type: 'ALLOCATION',
            },
        ]);
        await tx.auditLog.create({
          data: {
            actorId: payload.sub,
            action: 'ALLOCATE_GROUP',
            entityType: 'ProjectGroup',
            entityId: id,
            details: { facultyId: body.facultyId, preferenceVersion: latestPreferences.version },
          },
        });
        return allocation;
      }, { isolationLevel: 'Serializable' });
    } catch (error) {
      this.rethrowConflict(error, 'Allocation or faculty capacity changed concurrently. Refresh the allocation list and retry.');
    }
  }

  @Get('allocation/groups')
  async allocationGroups(@Headers('authorization') authorization?: string) {
    const payload = this.actor(authorization);
    this.requireRole(payload, ['ADMIN']);
    return this.prisma.projectGroup.findMany({
      include: {
        cycle: { include: { session: true, programme: true, batch: true, cycleFaculty: { include: { faculty: { include: { user: { select: { active: true } } } } } } } },
        members: { include: { student: { include: { user: { select: { id: true, name: true, email: true } } } } } },
        preferenceVersions: { include: { preferences: { include: { faculty: true } } }, orderBy: { version: 'desc' } },
        allocations: { include: { faculty: true } },
      },
      orderBy: { submittedAt: 'desc' },
    });
  }

  @Post('milestones')
  async createMilestone(@Headers('authorization') authorization: string | undefined, @Body() body: { cycleId: string; title: string; description?: string; sequence: number; deadline: string; programmeId?: string }) {
    const payload = this.actor(authorization);
    this.requireRole(payload, ['ADMIN']);
    const title = body.title?.trim();
    const sequence = Number(body.sequence);
    const deadline = new Date(body.deadline);
    if (!body.cycleId || !title || title.length > 160 || !Number.isInteger(sequence) || sequence < 1 || !Number.isFinite(deadline.getTime())) {
      throw new BadRequestException('Cycle, title, positive sequence and valid deadline are required');
    }
    return this.prisma.$transaction(async (tx) => {
      const cycle = await tx.allocationCycle.findUnique({ where: { id: body.cycleId } });
      if (!cycle) throw new BadRequestException('Allocation cycle not found');
      const milestone = await tx.milestone.create({
        data: { cycleId: body.cycleId, title, description: body.description?.trim(), sequence, deadline, programmeId: body.programmeId },
      });
      const projects = await tx.project.findMany({ where: { group: { cycleId: cycle.id } }, select: { id: true } });
      if (projects.length) {
        await tx.groupMilestone.createMany({
          data: projects.map((project) => ({ projectId: project.id, milestoneId: milestone.id, originalDeadline: deadline })),
          skipDuplicates: true,
        });
      }
      await tx.auditLog.create({ data: { actorId: payload.sub, action: 'CREATE_MILESTONE', entityType: 'Milestone', entityId: milestone.id } });
      return milestone;
    });
  }

  @Put('milestones/:id')
  async updateMilestone(@Headers('authorization') authorization: string | undefined, @Param('id') id: string, @Body() body: {
    title?: string; description?: string; sequence?: number; deadline?: string; active?: boolean;
  }) {
    const payload = this.actor(authorization);
    this.requireRole(payload, ['ADMIN']);
    return this.prisma.$transaction(async (tx) => {
      const milestone = await tx.milestone.findUnique({ where: { id } });
      if (!milestone) throw new BadRequestException('Milestone not found');
      const title = body.title === undefined ? milestone.title : body.title.trim();
      const sequence = body.sequence === undefined ? milestone.sequence : Number(body.sequence);
      const deadline = body.deadline === undefined ? milestone.deadline : new Date(body.deadline);
      if (!title || title.length > 160 || !Number.isInteger(sequence) || sequence < 1 || !Number.isFinite(deadline.getTime()) ||
        (body.description !== undefined && body.description.length > 2000)) {
        throw new BadRequestException('Milestone title, sequence, deadline or description is invalid');
      }
      const updated = await tx.milestone.update({
        where: { id },
        data: {
          title,
          description: body.description === undefined ? milestone.description : body.description.trim(),
          sequence,
          deadline,
          ...(typeof body.active === 'boolean' ? { active: body.active } : {}),
        },
      });
      await tx.groupMilestone.updateMany({
        where: { milestoneId: id, revisedDeadline: null, status: 'NOT_STARTED' },
        data: { originalDeadline: deadline },
      });
      await tx.auditLog.create({
        data: { actorId: payload.sub, action: 'UPDATE_MILESTONE', entityType: 'Milestone', entityId: id, details: { title, sequence, deadline, active: updated.active } },
      });
      return updated;
    }).catch((error) => {
      if (error instanceof Error && 'code' in error && error.code === 'P2002') throw new BadRequestException('This milestone sequence is already used in the cycle');
      throw error;
    });
  }

  @Delete('milestones/:id')
  async deleteMilestone(@Headers('authorization') authorization: string | undefined, @Param('id') id: string) {
    const payload = this.actor(authorization);
    this.requireRole(payload, ['ADMIN']);
    return this.prisma.$transaction(async (tx) => {
      const milestone = await tx.milestone.findUnique({ where: { id }, include: { _count: { select: { groupMilestones: true } } } });
      if (!milestone) throw new BadRequestException('Milestone not found');
      if (milestone._count.groupMilestones) {
        const updated = await tx.milestone.update({ where: { id }, data: { active: false } });
        await tx.auditLog.create({
          data: { actorId: payload.sub, action: 'DEACTIVATE_MILESTONE', entityType: 'Milestone', entityId: id, details: { linkedGroupMilestones: milestone._count.groupMilestones } },
        });
        return { deleted: false, deactivated: true, milestone: updated };
      }
      await tx.milestone.delete({ where: { id } });
      await tx.auditLog.create({ data: { actorId: payload.sub, action: 'DELETE_MILESTONE', entityType: 'Milestone', entityId: id } });
      return { deleted: true, deactivated: false };
    });
  }

  @Put('group-milestones/:id/deadline')
  async changeDeadline(@Headers('authorization') authorization: string | undefined, @Param('id') id: string, @Body() body: { revisedDeadline: string; reason: string }) {
    const payload = this.actor(authorization);
    this.requireRole(payload, ['ADMIN']);
    if (!body.reason?.trim()) throw new BadRequestException('Modification reason is required');
    const revisedDeadline = new Date(body.revisedDeadline);
    if (!Number.isFinite(revisedDeadline.getTime())) throw new BadRequestException('A valid revised deadline is required');
    return this.prisma.$transaction(async (tx) => {
      const milestone = await tx.groupMilestone.findUnique({
        where: { id },
        include: { project: { include: { group: { include: { members: { where: { active: true }, include: { student: true } } } } } } },
      });
      if (!milestone) throw new BadRequestException('Project milestone not found');
      const result = await tx.groupMilestone.update({
        where: { id },
        data: { revisedDeadline, deadlineReason: body.reason.trim(), deadlineModifiedBy: payload.sub, deadlineModifiedAt: new Date() },
      });
      await createNotifications(tx, 'milestoneUpdates', milestone.project.group.members.map((member) => ({
          userId: member.student.userId,
          title: 'Milestone deadline updated',
          message: `${milestone.milestoneId} deadline changed to ${revisedDeadline.toISOString()}. Reason: ${body.reason.trim()}`,
          type: 'MILESTONE',
      })));
      await tx.auditLog.create({
        data: { actorId: payload.sub, action: 'MODIFY_DEADLINE', entityType: 'GroupMilestone', entityId: id, details: { revisedDeadline: revisedDeadline.toISOString(), reason: body.reason.trim() } },
      });
      return result;
    });
  }

  @Post('submissions')
  @UseInterceptors(FileInterceptor('file', {
    limits: { fileSize: 20 * 1024 * 1024 },
    fileFilter: (_request, file, callback) => {
      const allowedTypes = new Set(['application/pdf', 'application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document']);
      if (!allowedTypes.has(file.mimetype)) {
        callback(new BadRequestException('Upload a PDF or Word document'), false);
        return;
      }
      callback(null, true);
    },
  }))
  async submitWork(
    @Headers('authorization') authorization: string | undefined,
    @Body() body: Partial<{ projectId: string; groupMilestoneId: string; title: string; description?: string }> | null = {},
    @UploadedFile() file?: { originalname: string; mimetype: string; buffer: Buffer; size: number },
  ) {
    const payload = this.actor(authorization);
    this.requireRole(payload, ['STUDENT']);
    const projectId = typeof body?.projectId === 'string' ? body.projectId.trim() : '';
    const groupMilestoneId = typeof body?.groupMilestoneId === 'string' ? body.groupMilestoneId.trim() : '';
    const title = typeof body?.title === 'string' ? body.title.trim() : '';
    if (!file || !projectId || !groupMilestoneId || !title || title.length > 160 ||
      (body?.description !== undefined && (typeof body.description !== 'string' || body.description.length > 5000))) {
      throw new BadRequestException('A report file, title and description of at most 5,000 characters are required');
    }
    const extension = extname(file.originalname).toLowerCase();
    const signatureIsValid =
      (file.mimetype === 'application/pdf' && extension === '.pdf' && file.buffer.subarray(0, 5).toString() === '%PDF-') ||
      (file.mimetype === 'application/msword' && extension === '.doc' && file.buffer.subarray(0, 4).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0]))) ||
      (file.mimetype === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' &&
        extension === '.docx' && file.buffer.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04])));
    if (!signatureIsValid) throw new BadRequestException('The report file contents do not match a supported PDF or Word document');
    const originalName = basename(file.originalname).replace(/[^\w.() -]/g, '_').slice(0, 180);
    if (!originalName) throw new BadRequestException('The report filename is invalid');
    const [milestone, student] = await Promise.all([
      this.prisma.groupMilestone.findUnique({
        where: { id: groupMilestoneId },
        include: {
          milestone: true,
          project: {
            include: {
              group: {
                include: {
                  cycle: { include: { config: true } },
                  members: { where: { active: true } },
                  allocations: { where: { status: 'ACTIVE' }, include: { faculty: { include: { user: { select: { id: true } } } } } },
                },
              },
            },
          },
        },
      }),
      this.prisma.student.findUnique({ where: { userId: payload.sub }, include: { user: { select: { active: true } } } }),
    ]);
    if (!milestone || milestone.projectId !== projectId) throw new BadRequestException('Invalid project milestone');
    if (!student || !student.user.active || student.verificationStatus !== 'VERIFIED' ||
      !milestone.project.group.members.some((member) => member.studentId === student.id)) {
      throw new ForbiddenException('You are not a member of this project group');
    }
    if (!milestone.milestone.active || milestone.project.group.status !== 'ALLOCATED') {
      throw new BadRequestException('This project milestone is not active');
    }
    if (milestone.project.group.cycle.config?.monitoringEnabled === false) {
      throw new BadRequestException('Project monitoring is disabled for this allocation cycle');
    }
    if (!milestone.project.group.allocations.length) throw new BadRequestException('This project has no active faculty allocation');
    const effectiveDeadline = milestone.revisedDeadline || milestone.originalDeadline;
    if (new Date() > effectiveDeadline) throw new BadRequestException('The milestone deadline has passed');
    if (milestone.status === 'APPROVED') throw new BadRequestException('This milestone has already been approved');
    const latest = await this.prisma.submission.findFirst({ where: { groupMilestoneId: milestone.id }, orderBy: { attempt: 'desc' } });
    if (latest && latest.status !== 'REJECTED') throw new BadRequestException('A submission is already awaiting review or has been approved');

    const storageKey = `${randomUUID()}${extension}`;
    await this.storage.putObject(storageKey, file.buffer, file.mimetype);
    try {
      return await this.prisma.$transaction(async (tx) => {
        const currentMilestone = await tx.groupMilestone.findUnique({
          where: { id: milestone.id },
          include: {
            milestone: true,
            project: {
              include: {
                group: {
                  include: {
                    allocations: { where: { status: 'ACTIVE' }, include: { faculty: { include: { user: true } } } },
                    members: { where: { active: true }, include: { student: true } },
                    cycle: { include: { config: true } },
                  },
                },
              },
            },
          },
        });
        if (!currentMilestone || !currentMilestone.milestone.active || currentMilestone.project.group.status !== 'ALLOCATED' ||
          !currentMilestone.project.group.allocations.length ||
          currentMilestone.project.group.cycle.config?.monitoringEnabled === false ||
          !currentMilestone.project.group.members.some((member) => member.studentId === student.id) ||
          currentMilestone.status === 'APPROVED' ||
          new Date() > (currentMilestone.revisedDeadline || currentMilestone.originalDeadline)) {
          throw new BadRequestException('The milestone is no longer accepting submissions');
        }
        const previous = await tx.submission.findFirst({ where: { groupMilestoneId: milestone.id }, orderBy: { attempt: 'desc' } });
        if (previous && previous.status !== 'REJECTED') throw new BadRequestException('A submission is already awaiting review or has been approved');
        const submission = await tx.submission.create({
          data: {
            projectId,
            groupMilestoneId: milestone.id,
            attempt: (previous?.attempt || 0) + 1,
            title,
            description: body?.description?.trim(),
            submittedBy: payload.sub,
            status: 'SUBMITTED',
            files: { create: { storageKey, originalName, mimeType: file.mimetype, sizeBytes: file.size, uploadedBy: payload.sub } },
          },
        });
        await tx.groupMilestone.update({ where: { id: milestone.id }, data: { status: 'SUBMITTED' } });
        await createNotifications(tx, 'milestoneUpdates', currentMilestone.project.group.allocations.map((allocation) => ({
            userId: allocation.faculty.user.id,
            title: 'Project report submitted',
            message: `${currentMilestone.project.group.name || 'A project group'} submitted "${title}" for review.`,
            type: 'SUBMISSION',
        })));
        await tx.auditLog.create({
          data: { actorId: payload.sub, action: 'SUBMIT_WORK', entityType: 'Submission', entityId: submission.id, details: { attempt: submission.attempt, fileName: originalName } },
        });
        return submission;
      }, { isolationLevel: 'Serializable' });
    } catch (error) {
      try {
        await this.storage.removeObject(storageKey);
      } catch (cleanupError) {
        this.logger.error('Failed to clean up an uncommitted report upload', cleanupError instanceof Error ? cleanupError.stack : undefined);
      }
      this.rethrowConflict(error, 'A report was submitted concurrently. Reload the milestone and try again.');
    }
  }

  @Post('submissions/:id/review')
  async reviewSubmission(@Headers('authorization') authorization: string | undefined, @Param('id') id: string, @Body() body: { status: 'APPROVED' | 'REJECTED'; feedback: string }) {
    const payload = this.actor(authorization);
    this.requireRole(payload, ['FACULTY']);
    if (!['APPROVED', 'REJECTED'].includes(body.status)) throw new BadRequestException('Invalid review status');
    if (body.status === 'REJECTED' && !body.feedback?.trim()) throw new BadRequestException('Feedback is mandatory when rejecting');
    if (body.feedback && body.feedback.trim().length > 5000) throw new BadRequestException('Feedback must be at most 5,000 characters');
    const faculty = await this.prisma.faculty.findUnique({ where: { userId: payload.sub } });
    if (!faculty?.active) throw new ForbiddenException('Active faculty profile required');
    try {
      return await this.prisma.$transaction(async (tx) => {
        const submission = await tx.submission.findUnique({
          where: { id },
          include: {
            project: {
              include: {
                group: {
                  include: {
                    members: { where: { active: true }, include: { student: true } },
                    allocations: true,
                    cycle: { include: { config: true } },
                  },
                },
              },
            },
          },
        });
        if (!submission) throw new BadRequestException('Submission not found');
        if (submission.project.group.cycle.config?.monitoringEnabled === false) {
          throw new BadRequestException('Project monitoring is disabled for this allocation cycle');
        }
        if (!submission.project.group.allocations.some((item) => item.facultyId === faculty.id && item.status === 'ACTIVE')) {
          throw new ForbiddenException('This group is not assigned to you');
        }
        const latest = await tx.submission.findFirst({
          where: { groupMilestoneId: submission.groupMilestoneId },
          orderBy: { attempt: 'desc' },
        });
        if (latest?.id !== submission.id || submission.status !== 'SUBMITTED') {
          throw new BadRequestException('Only the latest pending submission can be reviewed');
        }
        const reviewed = await tx.submission.update({ where: { id }, data: { status: body.status } });
        await tx.groupMilestone.update({
          where: { id: submission.groupMilestoneId },
          data: { status: body.status === 'APPROVED' ? 'APPROVED' : 'REJECTED' },
        });
        if (body.feedback?.trim()) {
          await tx.feedback.create({ data: { submissionId: id, facultyId: faculty.id, message: body.feedback.trim() } });
        }
        await createNotifications(tx, 'milestoneUpdates', submission.project.group.members.map((member) => ({
            userId: member.student.userId,
            title: body.status === 'APPROVED' ? 'Project report approved' : 'Project report needs changes',
            message: body.feedback?.trim() || `Your report "${submission.title}" has been ${body.status.toLowerCase()}.`,
            type: 'SUBMISSION',
        })));
        await tx.auditLog.create({
          data: { actorId: payload.sub, action: 'REVIEW_SUBMISSION', entityType: 'Submission', entityId: id, details: { status: body.status } },
        });
        return reviewed;
      }, { isolationLevel: 'Serializable' });
    } catch (error) {
      this.rethrowConflict(error, 'This submission was reviewed concurrently. Reload and verify its current status.');
    }
  }

  @Post('meetings')
  async scheduleMeeting(@Headers('authorization') authorization: string | undefined, @Body() body: { title: string; groupId: string; startsAt: string; mode: string; locationOrLink?: string; agenda?: string }) {
    const payload = this.actor(authorization);
    this.requireRole(payload, ['FACULTY', 'ADMIN']);
    const faculty = payload.role === 'FACULTY' ? await this.prisma.faculty.findUnique({ where: { userId: payload.sub } }) : null;
    if (payload.role === 'FACULTY' && !faculty?.active) throw new ForbiddenException('Active faculty profile required');
    const title = body.title?.trim();
    const startsAt = new Date(body.startsAt);
    if (!title || title.length > 120 || !Number.isFinite(startsAt.getTime()) || startsAt <= new Date() ||
      !['ONLINE', 'IN_PERSON'].includes(body.mode) || (body.agenda && body.agenda.length > 1000) ||
      (body.locationOrLink && body.locationOrLink.length > 500)) {
      throw new BadRequestException('Enter a valid future meeting time, title, mode, agenda and location');
    }
    const group = await this.prisma.projectGroup.findUnique({
      where: { id: body.groupId },
      include: { allocations: { where: { status: 'ACTIVE' } }, members: { where: { active: true }, include: { student: true } }, project: true },
    });
    if (!group) throw new BadRequestException('Group not found');
    if (payload.role === 'FACULTY' && !group.allocations.some((item) => item.facultyId === faculty!.id)) throw new ForbiddenException('This group is not assigned to you');
    const facultyId = faculty?.id || group.allocations.find((item) => item.status === 'ACTIVE')?.facultyId;
    if (!facultyId) throw new BadRequestException('No active faculty allocation');
    return this.prisma.$transaction(async (tx) => {
      const meeting = await tx.meeting.create({
        data: {
          title,
          groupId: group.id,
          facultyId,
          projectId: group.project?.id,
          startsAt,
          mode: body.mode,
          locationOrLink: body.locationOrLink?.trim() || null,
          agenda: body.agenda?.trim() || null,
        },
      });
      await createNotifications(tx, 'meetingUpdates', group.members.map((member) => ({
          userId: member.student.userId,
          title: 'Project meeting scheduled',
          message: `${title} is scheduled for ${startsAt.toISOString()}.`,
          type: 'MEETING',
      })));
      await tx.auditLog.create({ data: { actorId: payload.sub, action: 'SCHEDULE_MEETING', entityType: 'Meeting', entityId: meeting.id } });
      return meeting;
    });
  }

  @Put('meetings/:id')
  async updateMeeting(@Headers('authorization') authorization: string | undefined, @Param('id') id: string, @Body() body: { title?: string; startsAt?: string; mode?: string; locationOrLink?: string; agenda?: string }) {
    const payload = this.actor(authorization);
    this.requireRole(payload, ['FACULTY', 'ADMIN']);
    const faculty = payload.role === 'FACULTY' ? await this.prisma.faculty.findUnique({ where: { userId: payload.sub } }) : null;
    if (payload.role === 'FACULTY' && !faculty?.active) throw new ForbiddenException('Active faculty profile required');
    const data: { title?: string; startsAt?: Date; mode?: string; locationOrLink?: string | null; agenda?: string | null } = {};
    if (body.title !== undefined) {
      if (!body.title.trim() || body.title.trim().length > 120) throw new BadRequestException('Meeting title must be between 1 and 120 characters');
      data.title = body.title.trim();
    }
    if (body.startsAt !== undefined) {
      const startsAt = new Date(body.startsAt);
      if (!Number.isFinite(startsAt.getTime()) || startsAt <= new Date()) throw new BadRequestException('Meeting time must be in the future');
      data.startsAt = startsAt;
    }
    if (body.mode !== undefined) {
      if (!['ONLINE', 'IN_PERSON'].includes(body.mode)) throw new BadRequestException('Select a valid meeting mode');
      data.mode = body.mode;
    }
    if (body.locationOrLink !== undefined) {
      if (body.locationOrLink.length > 500) throw new BadRequestException('Location or link must be at most 500 characters');
      data.locationOrLink = body.locationOrLink.trim() || null;
    }
    if (body.agenda !== undefined) {
      if (body.agenda.length > 1000) throw new BadRequestException('Agenda must be at most 1,000 characters');
      data.agenda = body.agenda.trim() || null;
    }
    if (!Object.keys(data).length) throw new BadRequestException('No meeting changes were provided');
    return this.prisma.$transaction(async (tx) => {
      const meeting = await tx.meeting.findUnique({
        where: { id },
        include: { group: { include: { members: { where: { active: true }, include: { student: true } } } } },
      });
      if (!meeting) throw new BadRequestException('Meeting not found');
      if (meeting.status !== 'SCHEDULED') throw new BadRequestException('Only scheduled meetings can be edited');
      if (faculty && meeting.facultyId !== faculty.id) throw new ForbiddenException('This meeting is not assigned to you');
      const result = await tx.meeting.update({ where: { id }, data });
      const startsAt = data.startsAt || meeting.startsAt;
      await createNotifications(tx, 'meetingUpdates', meeting.group.members.map((member) => ({
          userId: member.student.userId,
          title: 'Project meeting updated',
          message: `${result.title} is now scheduled for ${startsAt.toISOString()}.`,
          type: 'MEETING',
      })));
      await tx.auditLog.create({ data: { actorId: payload.sub, action: 'UPDATE_MEETING', entityType: 'Meeting', entityId: id } });
      return result;
    });
  }

  @Post('meetings/:id/cancel')
  async cancelMeeting(@Headers('authorization') authorization: string | undefined, @Param('id') id: string, @Body() body: { reason?: string }) {
    const payload = this.actor(authorization);
    this.requireRole(payload, ['FACULTY', 'ADMIN']);
    const faculty = payload.role === 'FACULTY' ? await this.prisma.faculty.findUnique({ where: { userId: payload.sub } }) : null;
    if (payload.role === 'FACULTY' && !faculty) throw new ForbiddenException('Faculty profile not found');
    if (body.reason && body.reason.trim().length > 500) throw new BadRequestException('Cancellation reason must be at most 500 characters');
    return this.prisma.$transaction(async (tx) => {
      const meeting = await tx.meeting.findUnique({
        where: { id },
        include: { group: { include: { members: { where: { active: true }, include: { student: true } } } } },
      });
      if (!meeting) throw new BadRequestException('Meeting not found');
      if (meeting.status !== 'SCHEDULED') throw new BadRequestException('Only scheduled meetings can be cancelled');
      if (faculty && meeting.facultyId !== faculty.id) throw new ForbiddenException('This meeting is not assigned to you');
      const result = await tx.meeting.update({ where: { id }, data: { status: 'CANCELLED' } });
      await createNotifications(tx, 'meetingUpdates', meeting.group.members.map((member) => ({
          userId: member.student.userId,
          title: 'Project meeting cancelled',
          message: `${meeting.title} scheduled for ${meeting.startsAt.toISOString()} has been cancelled.${body.reason?.trim() ? ` Reason: ${body.reason.trim()}` : ''}`,
          type: 'MEETING',
      })));
      await tx.auditLog.create({ data: { actorId: payload.sub, action: 'CANCEL_MEETING', entityType: 'Meeting', entityId: id, details: { reason: body.reason?.trim() || null } } });
      return result;
    });
  }

  @Post('meetings/:id/complete')
  async completeMeeting(@Headers('authorization') authorization: string | undefined, @Param('id') id: string, @Body() body: { notes: string }) {
    const payload = this.actor(authorization);
    this.requireRole(payload, ['FACULTY', 'ADMIN']);
    const faculty = payload.role === 'FACULTY' ? await this.prisma.faculty.findUnique({ where: { userId: payload.sub } }) : null;
    if (payload.role === 'FACULTY' && !faculty) throw new ForbiddenException('Faculty profile not found');
    if (!body.notes?.trim() || body.notes.trim().length > 5000) throw new BadRequestException('Meeting outcome is required and must be at most 5,000 characters');
    return this.prisma.$transaction(async (tx) => {
      const meeting = await tx.meeting.findUnique({ where: { id } });
      if (!meeting) throw new BadRequestException('Meeting not found');
      if (meeting.status !== 'SCHEDULED') throw new BadRequestException('Only scheduled meetings can be completed');
      if (meeting.startsAt > new Date()) throw new BadRequestException('A meeting cannot be completed before its scheduled start time');
      if (faculty && meeting.facultyId !== faculty.id) throw new ForbiddenException('This meeting is not assigned to you');
      const result = await tx.meeting.update({ where: { id }, data: { status: 'COMPLETED', notes: body.notes.trim() } });
      await tx.auditLog.create({ data: { actorId: payload.sub, action: 'COMPLETE_MEETING', entityType: 'Meeting', entityId: id } });
      return result;
    });
  }

  @Post('meetings/:id/attendance')
  async recordAttendance(
    @Headers('authorization') authorization: string | undefined,
    @Param('id') id: string,
    @Body() body: { attendance: { studentId: string; present: boolean }[] },
  ) {
    const payload = this.actor(authorization);
    this.requireRole(payload, ['FACULTY', 'ADMIN']);
    const faculty = payload.role === 'FACULTY' ? await this.prisma.faculty.findUnique({ where: { userId: payload.sub } }) : null;
    if (payload.role === 'FACULTY' && !faculty?.active) throw new ForbiddenException('Active faculty profile required');
    if (!Array.isArray(body.attendance) || !body.attendance.length || body.attendance.some((entry) => typeof entry.studentId !== 'string' || typeof entry.present !== 'boolean') ||
      new Set(body.attendance.map((entry) => entry.studentId)).size !== body.attendance.length) {
      throw new BadRequestException('Provide unique student attendance entries');
    }
    return this.prisma.$transaction(async (tx) => {
      const meeting = await tx.meeting.findUnique({
        where: { id },
        include: { group: { include: { members: { where: { active: true } } } } },
      });
      if (!meeting) throw new BadRequestException('Meeting not found');
      if (meeting.status !== 'COMPLETED') throw new BadRequestException('Complete the meeting before recording attendance');
      if (faculty && meeting.facultyId !== faculty.id) throw new ForbiddenException('This meeting is not assigned to you');
      const memberIds = new Set(meeting.group.members.map((member) => member.studentId));
      if (body.attendance.some((entry) => !memberIds.has(entry.studentId))) {
        throw new BadRequestException('Attendance can only be recorded for active group members');
      }
      for (const entry of body.attendance) {
        await tx.meetingAttendance.upsert({
          where: { meetingId_studentId: { meetingId: id, studentId: entry.studentId } },
          create: { meetingId: id, studentId: entry.studentId, present: entry.present },
          update: { present: entry.present },
        });
      }
      await tx.auditLog.create({ data: { actorId: payload.sub, action: 'RECORD_MEETING_ATTENDANCE', entityType: 'Meeting', entityId: id, details: { count: body.attendance.length } } });
      return tx.meetingAttendance.findMany({ where: { meetingId: id } });
    });
  }

  @Get('meetings')
  async meetings(@Headers('authorization') authorization?: string) {
    const payload = this.actor(authorization);
    if (payload.role === 'ADMIN') {
      return this.prisma.meeting.findMany({
        include: {
          group: { include: { members: { where: { active: true }, include: { student: { include: { user: { select: { name: true } } } } } } } },
          faculty: true,
          attendance: true,
        },
        orderBy: { startsAt: 'desc' },
      });
    }
    if (payload.role === 'FACULTY') {
      const faculty = await this.prisma.faculty.findUnique({ where: { userId: payload.sub } });
      if (!faculty?.active) throw new ForbiddenException('Active faculty profile required');
      return this.prisma.meeting.findMany({
        where: { facultyId: faculty.id },
        include: {
          group: { include: { members: { where: { active: true }, include: { student: { include: { user: { select: { name: true } } } } } } } },
          attendance: true,
        },
        orderBy: { startsAt: 'desc' },
      });
    }
    if (payload.role === 'STUDENT') {
      const student = await this.prisma.student.findUnique({ where: { userId: payload.sub } });
      if (!student) throw new ForbiddenException('Student profile not found');
      return this.prisma.meeting.findMany({
        where: { group: { members: { some: { studentId: student.id, active: true } } } },
        include: {
          group: { include: { members: { where: { active: true }, include: { student: { include: { user: { select: { name: true } } } } } } } },
          faculty: true,
          attendance: { where: { studentId: student.id } },
        },
        orderBy: { startsAt: 'desc' },
      });
    }
    throw new ForbiddenException('Role not authorized');
  }

  @Get('submissions')
  async submissions(@Headers('authorization') authorization?: string) {
    const payload = this.actor(authorization);
    const scope: any = {};
    if (payload.role === 'FACULTY') {
      const faculty = await this.prisma.faculty.findUnique({ where: { userId: payload.sub } });
      if (!faculty?.active) throw new ForbiddenException('Active faculty profile required');
      scope.project = { group: { allocations: { some: { facultyId: faculty.id, status: 'ACTIVE' } } } };
    } else if (payload.role === 'STUDENT') {
      const student = await this.prisma.student.findUnique({ where: { userId: payload.sub } });
      if (!student) throw new ForbiddenException('Student profile not found');
      scope.project = { group: { members: { some: { studentId: student.id, active: true } } } };
    } else if (payload.role !== 'ADMIN') {
      throw new ForbiddenException('Role not authorized');
    }
    return this.prisma.submission.findMany({
      where: scope,
      include: {
        project: { include: { group: true } },
        groupMilestone: { include: { milestone: true } },
        feedback: true,
        files: { select: { id: true, originalName: true, mimeType: true, sizeBytes: true, createdAt: true } },
      },
      orderBy: { submittedAt: 'desc' },
    });
  }

  @Get('files/:id/download')
  async downloadSubmissionFile(
    @Headers('authorization') authorization: string | undefined,
    @Param('id') id: string,
    @Res() response: Response,
  ) {
    const payload = this.actor(authorization);
    this.requireRole(payload, ['STUDENT', 'FACULTY', 'ADMIN']);
    const file = await this.prisma.fileMetadata.findUnique({
      where: { id },
      include: {
        submission: {
          include: {
            project: {
              include: {
                group: {
                  include: {
                    members: { where: { active: true } },
                    allocations: { where: { status: 'ACTIVE' } },
                  },
                },
              },
            },
          },
        },
      },
    });
    if (!file?.submission) throw new BadRequestException('Submission file not found');
    const group = file.submission.project.group;
    if (payload.role === 'STUDENT') {
      const student = await this.prisma.student.findUnique({ where: { userId: payload.sub }, select: { id: true } });
      if (!student || !group.members.some((member) => member.studentId === student.id)) {
        throw new ForbiddenException('You cannot access this project file');
      }
    } else if (payload.role === 'FACULTY') {
      const faculty = await this.prisma.faculty.findUnique({ where: { userId: payload.sub }, select: { id: true } });
      if (!faculty || !group.allocations.some((allocation) => allocation.facultyId === faculty.id)) {
        throw new ForbiddenException('You cannot access this project file');
      }
    }

    const stream = await this.storage.getObject(file.storageKey);
    response.setHeader('Content-Type', file.mimeType);
    response.setHeader('Content-Length', file.sizeBytes);
    response.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(file.originalName)}`);
    stream.on('error', (error: NodeJS.ErrnoException) => {
      this.logger.error('Failed to stream a project report', error.stack);
      if (!response.headersSent) {
        response.status(error.code === 'NoSuchKey' ? 404 : 503).json({
          statusCode: error.code === 'NoSuchKey' ? 404 : 503,
          message: error.code === 'NoSuchKey' ? 'Submission file not found' : 'File storage is unavailable',
        });
      } else {
        response.destroy(error);
      }
    });
    stream.pipe(response);
  }

  @Get('profile')
  async profile(@Headers('authorization') authorization?: string) {
    const payload = this.actor(authorization);
    const user = await this.prisma.user.findUnique({
      where: { id: payload.sub },
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        active: true,
        phone: true,
        profilePicture: true,
        student: {
          include: {
            programme: true,
            batch: true,
            memberships: {
              where: { active: true },
              take: 1,
              orderBy: { joinedAt: 'desc' },
              include: {
                group: {
                  include: {
                    cycle: { include: { programme: true, batch: true } },
                    members: { include: { student: { include: { user: { select: { name: true, email: true } } } } } },
                    allocations: { where: { status: 'ACTIVE' }, include: { faculty: true } },
                    project: true,
                  },
                },
              },
            },
          },
        },
        faculty: true,
      },
    });
    if (!user || !user.active || user.role !== payload.role) throw new UnauthorizedException();
    return user;
  }

  @Put('profile')
  async updateProfile(
    @Headers('authorization') authorization: string | undefined,
    @Body() body: { name?: string; phone?: string | null; profilePicture?: string | null },
  ) {
    const payload = this.actor(authorization);
    this.requireRole(payload, ['STUDENT', 'FACULTY', 'ADMIN']);
    const allowed = new Set(['name', 'phone', 'profilePicture']);
    if (Object.keys(body).some((key) => !allowed.has(key))) {
      throw new BadRequestException('Only name, phone and profile picture can be changed here');
    }

    const data: { name?: string; phone?: string | null; profilePicture?: string | null } = {};
    if (body.name !== undefined) {
      if (typeof body.name !== 'string' || body.name.trim().length < 2 || body.name.trim().length > 100) {
        throw new BadRequestException('Name must be between 2 and 100 characters');
      }
      data.name = body.name.trim();
    }
    if (body.phone !== undefined) {
      if (body.phone !== null && (typeof body.phone !== 'string' || (body.phone.trim() && !/^\+?[0-9 ()-]{7,20}$/.test(body.phone.trim())))) {
        throw new BadRequestException('Enter a valid phone number');
      }
      data.phone = typeof body.phone === 'string' && body.phone.trim() ? body.phone.trim() : null;
    }
    if (body.profilePicture !== undefined) {
      if (body.profilePicture !== null) {
        const match = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(body.profilePicture);
        if (!match) throw new BadRequestException('Profile picture must be a PNG, JPEG or WebP image');
        const image = Buffer.from(match[2], 'base64');
        if (!image.length || image.length > 2 * 1024 * 1024) throw new BadRequestException('Profile picture must be 2 MB or smaller');
        const isPng = match[1] === 'png' && image.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
        const isJpeg = match[1] === 'jpeg' && image[0] === 0xff && image[1] === 0xd8 && image[2] === 0xff;
        const isWebp = match[1] === 'webp' && image.toString('ascii', 0, 4) === 'RIFF' && image.toString('ascii', 8, 12) === 'WEBP';
        if (!isPng && !isJpeg && !isWebp) throw new BadRequestException('The uploaded image data is invalid');
      }
      data.profilePicture = body.profilePicture;
    }
    if (!Object.keys(data).length) throw new BadRequestException('No profile changes were provided');

    const current = await this.prisma.user.findUnique({ where: { id: payload.sub }, select: { id: true, role: true, active: true } });
    if (!current || !current.active || current.role !== payload.role) throw new UnauthorizedException();
    await this.prisma.$transaction(async (tx) => {
      await tx.user.update({ where: { id: payload.sub }, data });
      if (data.name && current.role === 'FACULTY') {
        await tx.faculty.updateMany({ where: { userId: payload.sub }, data: { name: data.name } });
      }
      await tx.auditLog.create({
        data: { actorId: payload.sub, action: 'UPDATE_PROFILE', entityType: 'User', entityId: payload.sub, details: { fields: Object.keys(data) } },
      });
    });
    return this.profile(authorization);
  }

  @Put('profile/password')
  async changePassword(
    @Headers('authorization') authorization: string | undefined,
    @Body() body: { currentPassword: string; newPassword: string },
  ) {
    const payload = this.actor(authorization);
    this.requireRole(payload, ['STUDENT', 'FACULTY', 'ADMIN']);
    if (typeof body.currentPassword !== 'string' || typeof body.newPassword !== 'string' || body.newPassword.length < 8 || body.newPassword.length > 128) {
      throw new BadRequestException('Enter your current password and a new password of 8 to 128 characters');
    }
    const user = await this.prisma.user.findUnique({ where: { id: payload.sub }, select: { id: true, role: true, active: true, passwordHash: true } });
    if (!user || !user.active || user.role !== payload.role) throw new UnauthorizedException();
    if (!user.passwordHash) throw new BadRequestException('Password changes are unavailable for this sign-in method');
    if (!(await bcrypt.compare(body.currentPassword, user.passwordHash))) throw new BadRequestException('Current password is incorrect');
    const passwordHash = await bcrypt.hash(body.newPassword, 12);
    await this.prisma.$transaction([
      this.prisma.user.update({ where: { id: payload.sub }, data: { passwordHash } }),
      this.prisma.auditLog.create({ data: { actorId: payload.sub, action: 'CHANGE_PASSWORD', entityType: 'User', entityId: payload.sub } }),
    ]);
    return { changed: true };
  }

  @Get('notifications')
  async notifications(@Headers('authorization') authorization?: string) {
    const payload = this.actor(authorization);
    return this.prisma.notification.findMany({ where: { userId: payload.sub }, orderBy: { createdAt: 'desc' }, take: 200 });
  }

  @Put('notifications/:id/read')
  async markNotificationRead(@Headers('authorization') authorization: string | undefined, @Param('id') id: string) {
    const payload = this.actor(authorization);
    const notification = await this.prisma.notification.findUnique({ where: { id } });
    if (!notification || notification.userId !== payload.sub) throw new ForbiddenException('Notification is not accessible');
    return this.prisma.notification.update({ where: { id }, data: { read: true } });
  }

  @Get('monitoring/groups')
  async monitoring(@Headers('authorization') authorization?: string) {
    const payload = this.actor(authorization);
    this.requireRole(payload, ['ADMIN', 'FACULTY']);
    if (payload.role === 'ADMIN') {
      return this.prisma.project.findMany({ include: { group: { include: { cycle: { include: { programme: true } }, members: { include: { student: true } }, allocations: { include: { faculty: true } } } }, groupMilestones: { include: { milestone: true, submissions: { orderBy: { attempt: 'desc' } } } } } });
    }
    const faculty = await this.prisma.faculty.findUnique({ where: { userId: payload.sub } });
    if (!faculty) throw new ForbiddenException('Faculty profile not found');
    return this.prisma.project.findMany({
      where: { group: { allocations: { some: { facultyId: faculty.id, status: 'ACTIVE' } } } },
      include: {
        group: {
          include: {
            members: { include: { student: true } },
            cycle: { include: { programme: true } },
            allocations: { where: { facultyId: faculty.id, status: 'ACTIVE' }, include: { faculty: true } },
          },
        },
        groupMilestones: { include: { milestone: true, submissions: { orderBy: { attempt: 'desc' } } } },
      },
    });
  }
}
