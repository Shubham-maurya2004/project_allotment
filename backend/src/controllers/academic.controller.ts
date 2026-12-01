import { BadRequestException, Body, Controller, Delete, ForbiddenException, Get, Headers, Param, Post, Put, Query, Res, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import type { Prisma } from '@prisma/client';
import * as bcrypt from 'bcrypt';
import { createHash, randomBytes } from 'crypto';
import type { Response } from 'express';
import { createNotifications } from '../notification-preferences';
import { PrismaService } from '../prisma.service';
import { getJwtSecret } from '../security';

@Controller('admin')
export class AcademicController {
  private jwt = new JwtService({ secret: getJwtSecret() });
  constructor(private prisma: PrismaService) {}

  private admin(authorization?: string) {
    if (!authorization?.startsWith('Bearer ')) throw new UnauthorizedException();
    let payload: any;
    try { payload = this.jwt.verify(authorization.slice(7)); } catch { throw new UnauthorizedException(); }
    if (payload.role !== 'ADMIN') throw new ForbiddenException('Administrator access required');
    return payload;
  }

  private audit(actorId: string, action: string, entityType: string, entityId?: string, details?: any) {
    return this.prisma.auditLog.create({ data: { actorId, action, entityType, entityId, details } });
  }

  private normalizeDate(value: string | Date, label: string, endOfDay = false) {
    const date = new Date(value);
    if (!Number.isFinite(date.getTime())) throw new BadRequestException(`${label} must be a valid date`);
    if (endOfDay && typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) date.setHours(23, 59, 59, 999);
    return date;
  }

  private csvResponse(response: Response, filename: string, rows: unknown[][]) {
    const escapeCell = (value: unknown) => {
      const raw = String(value ?? '');
      const safe = /^[\t\r ]*[=+\-@]/.test(raw) ? `'${raw}` : raw;
      return `"${safe.replace(/"/g, '""')}"`;
    };
    const csv = rows.map((row) => row.map(escapeCell).join(',')).join('\r\n');
    response.setHeader('Content-Type', 'text/csv; charset=utf-8');
    response.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    response.send(`\uFEFF${csv}`);
  }

  private async prepareStudentImport(input: unknown) {
    if (!Array.isArray(input) || input.length === 0 || input.length > 2000) {
      throw new BadRequestException('Student import must contain between 1 and 2,000 records');
    }
    const domain = (process.env.GOOGLE_ALLOWED_DOMAIN || 'tezu.ac.in').trim().toLowerCase();
    const submitted = input.map((value, index) => {
      const row = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
      const text = (key: string) => String(row[key] ?? '').trim();
      const email = text('email').toLowerCase();
      const rollNumber = text('rollNumber').toUpperCase();
      const programmeCode = text('programmeCode').toUpperCase();
      const batchName = text('batch');
      const semester = Number(row.semester);
      const cgpa = Number(row.cgpa);
      const admissionYear = Number(row.admissionYear);
      return {
        row: index + 2,
        name: text('name'),
        email,
        rollNumber,
        programmeCode,
        batchName,
        semester,
        cgpa,
        admissionYear,
        errors: [] as string[],
      };
    });
    const rollCounts = new Map<string, number>();
    const emailCounts = new Map<string, number>();
    for (const record of submitted) {
      if (record.rollNumber) rollCounts.set(record.rollNumber, (rollCounts.get(record.rollNumber) || 0) + 1);
      if (record.email) emailCounts.set(record.email, (emailCounts.get(record.email) || 0) + 1);
    }
    const [existingStudents, programmes] = await Promise.all([
      this.prisma.student.findMany({
        where: { OR: [
          { rollNumber: { in: [...rollCounts.keys()] } },
          { user: { is: { email: { in: [...emailCounts.keys()] } } } },
        ] },
        select: { rollNumber: true, user: { select: { email: true } } },
      }),
      this.prisma.programme.findMany({ include: { batches: { select: { name: true, programmeId: true } } } }),
    ]);
    const existingRolls = new Set(existingStudents.map((student) => student.rollNumber.toUpperCase()));
    const existingEmails = new Set(existingStudents.map((student) => student.user.email.toLowerCase()));
    const programmeMap = new Map(programmes.map((programme) => [programme.code.toUpperCase(), programme]));
    return submitted.map((record) => {
      if (!record.name || record.name.length > 100) record.errors.push('Name is required and must be at most 100 characters');
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(record.email) || record.email.split('@').pop() !== domain) {
        record.errors.push(`Email must be a valid ${domain} address`);
      }
      if (!record.rollNumber || record.rollNumber.length > 40) record.errors.push('Roll number is required and must be at most 40 characters');
      if (existingRolls.has(record.rollNumber)) record.errors.push('Roll number already exists');
      if (existingEmails.has(record.email)) record.errors.push('Email already exists');
      if ((rollCounts.get(record.rollNumber) || 0) > 1) record.errors.push('Roll number is duplicated in this file');
      if ((emailCounts.get(record.email) || 0) > 1) record.errors.push('Email is duplicated in this file');
      const programme = programmeMap.get(record.programmeCode);
      if (!programme) record.errors.push('Programme code was not found');
      else if (!programme.batches.some((batch) => batch.name.toLowerCase() === record.batchName.toLowerCase())) {
        record.errors.push('Batch was not found for this programme');
      }
      if (!Number.isInteger(record.semester) || record.semester < 1 || record.semester > 12) record.errors.push('Semester must be between 1 and 12');
      if (!Number.isFinite(record.cgpa) || record.cgpa < 0 || record.cgpa > 10) record.errors.push('CGPA must be between 0 and 10');
      if (!Number.isInteger(record.admissionYear) || record.admissionYear < 1950 || record.admissionYear > 2100) record.errors.push('Admission year must be between 1950 and 2100');
      return { ...record, valid: record.errors.length === 0 };
    });
  }

  @Get('programmes')
  async programmes(@Headers('authorization') authorization?: string) {
    this.admin(authorization);
    return this.prisma.programme.findMany({ include: { batches: true }, orderBy: { code: 'asc' } });
  }

  @Post('programmes')
  async createProgramme(@Headers('authorization') authorization: string | undefined, @Body() body: { code: string; name: string }) {
    const actor = this.admin(authorization);
    const code = body.code?.trim().toUpperCase();
    const name = body.name?.trim();
    if (!code || !/^[A-Z0-9_-]{2,20}$/.test(code) || !name || name.length > 100) throw new BadRequestException('Enter a valid programme code and name');
    try {
      return await this.prisma.$transaction(async (tx) => {
        const result = await tx.programme.create({ data: { code, name } });
        await tx.auditLog.create({ data: { actorId: actor.sub, action: 'CREATE_PROGRAMME', entityType: 'Programme', entityId: result.id, details: { code } } });
        return result;
      });
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'P2002') throw new BadRequestException('Programme code already exists');
      throw error;
    }
  }

  @Put('programmes/:id')
  async updateProgramme(@Headers('authorization') authorization: string | undefined, @Param('id') id: string, @Body() body: { code: string; name: string }) {
    const actor = this.admin(authorization);
    const code = body.code?.trim().toUpperCase();
    const name = body.name?.trim();
    if (!code || !/^[A-Z0-9_-]{2,20}$/.test(code) || !name || name.length > 100) throw new BadRequestException('Enter a valid programme code and name');
    try {
      return await this.prisma.$transaction(async (tx) => {
        const result = await tx.programme.update({ where: { id }, data: { code, name } });
        await tx.auditLog.create({ data: { actorId: actor.sub, action: 'UPDATE_PROGRAMME', entityType: 'Programme', entityId: id, details: { code, name } } });
        return result;
      });
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'P2002') throw new BadRequestException('Programme code already exists');
      if (error instanceof Error && 'code' in error && error.code === 'P2025') throw new BadRequestException('Programme not found');
      throw error;
    }
  }

  @Post('batches')
  async createBatch(@Headers('authorization') authorization: string | undefined, @Body() body: { programmeId: string; name: string; admissionYear: number }) {
    const actor = this.admin(authorization);
    const name = body.name?.trim();
    const admissionYear = Number(body.admissionYear);
    if (!body.programmeId || !name || name.length > 40 || !Number.isInteger(admissionYear) || admissionYear < 1950 || admissionYear > 2100) {
      throw new BadRequestException('Programme, batch name and valid admission year are required');
    }
    try {
      return await this.prisma.$transaction(async (tx) => {
        const batch = await tx.academicBatch.create({ data: { programmeId: body.programmeId, name, admissionYear } });
        await tx.auditLog.create({ data: { actorId: actor.sub, action: 'CREATE_BATCH', entityType: 'AcademicBatch', entityId: batch.id } });
        return batch;
      });
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'P2002') throw new BadRequestException('This batch already exists for the selected programme');
      if (error instanceof Error && 'code' in error && error.code === 'P2003') throw new BadRequestException('Programme not found');
      throw error;
    }
  }

  @Put('batches/:id')
  async updateBatch(@Headers('authorization') authorization: string | undefined, @Param('id') id: string, @Body() body: { name: string; admissionYear: number }) {
    const actor = this.admin(authorization);
    const name = body.name?.trim();
    const admissionYear = Number(body.admissionYear);
    if (!name || name.length > 40 || !Number.isInteger(admissionYear) || admissionYear < 1950 || admissionYear > 2100) {
      throw new BadRequestException('Batch name and admission year are invalid');
    }
    try {
      return await this.prisma.$transaction(async (tx) => {
        const batch = await tx.academicBatch.update({ where: { id }, data: { name, admissionYear } });
        await tx.auditLog.create({ data: { actorId: actor.sub, action: 'UPDATE_BATCH', entityType: 'AcademicBatch', entityId: id } });
        return batch;
      });
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'P2002') throw new BadRequestException('This batch already exists for the selected programme');
      if (error instanceof Error && 'code' in error && error.code === 'P2025') throw new BadRequestException('Batch not found');
      throw error;
    }
  }

  @Get('sessions')
  async sessions(@Headers('authorization') authorization?: string) {
    this.admin(authorization);
    return this.prisma.academicSession.findMany({ include: { cycles: true }, orderBy: { startDate: 'desc' } });
  }

  @Post('sessions')
  async createSession(@Headers('authorization') authorization: string | undefined, @Body() body: { name: string; startDate: string; endDate: string }) {
    const actor = this.admin(authorization);
    const name = body.name?.trim();
    const startDate = this.normalizeDate(body.startDate, 'Start date');
    const endDate = this.normalizeDate(body.endDate, 'End date', true);
    if (!name || name.length > 80 || startDate >= endDate) throw new BadRequestException('Enter a unique session name and a valid start/end date range');
    try {
      return await this.prisma.$transaction(async (tx) => {
        const session = await tx.academicSession.create({ data: { name, startDate, endDate } });
        await tx.auditLog.create({ data: { actorId: actor.sub, action: 'CREATE_SESSION', entityType: 'AcademicSession', entityId: session.id } });
        return session;
      });
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'P2002') throw new BadRequestException('An academic session with this name already exists');
      throw error;
    }
  }

  @Put('sessions/:id')
  async updateSession(@Headers('authorization') authorization: string | undefined, @Param('id') id: string, @Body() body: {
    name?: string; startDate?: string; endDate?: string; active?: boolean;
  }) {
    const actor = this.admin(authorization);
    return this.prisma.$transaction(async (tx) => {
      const current = await tx.academicSession.findUnique({ where: { id } });
      if (!current) throw new BadRequestException('Academic session not found');
      const name = body.name === undefined ? current.name : body.name.trim();
      const startDate = body.startDate === undefined ? current.startDate : this.normalizeDate(body.startDate, 'Start date');
      const endDate = body.endDate === undefined ? current.endDate : this.normalizeDate(body.endDate, 'End date', true);
      if (!name || name.length > 80 || startDate >= endDate) throw new BadRequestException('Session name and date range are invalid');
      const cycles = await tx.allocationCycle.findMany({ where: { sessionId: id } });
      if (cycles.some((cycle) => cycle.registrationOpen < startDate || cycle.allocationClose > endDate)) {
        throw new BadRequestException('Session dates must contain the date range of every configured allocation cycle');
      }
      const session = await tx.academicSession.update({
        where: { id },
        data: { name, startDate, endDate, ...(typeof body.active === 'boolean' ? { active: body.active } : {}) },
      });
      await tx.auditLog.create({
        data: { actorId: actor.sub, action: 'UPDATE_SESSION', entityType: 'AcademicSession', entityId: id, details: { active: session.active } },
      });
      return session;
    }).catch((error) => {
      if (error instanceof Error && 'code' in error && error.code === 'P2002') throw new BadRequestException('An academic session with this name already exists');
      throw error;
    });
  }

  @Post('cycles')
  async createCycle(@Headers('authorization') authorization: string | undefined, @Body() body: any) {
    const actor = this.admin(authorization);
    const configuration = this.validateCycle(body);
    try {
      return await this.prisma.$transaction(async (tx) => {
        const [session, batch] = await Promise.all([
          tx.academicSession.findUnique({ where: { id: configuration.sessionId } }),
          tx.academicBatch.findUnique({ where: { id: configuration.batchId } }),
        ]);
        if (!session?.active || !batch || batch.programmeId !== configuration.programmeId) {
          throw new BadRequestException('Select an active academic session and a batch belonging to the selected programme');
        }
        if (configuration.registrationOpen < session.startDate || configuration.allocationClose > session.endDate) {
          throw new BadRequestException('Cycle dates must fall within the academic session');
        }
        const duplicate = await tx.allocationCycle.findFirst({
          where: { sessionId: configuration.sessionId, programmeId: configuration.programmeId, batchId: configuration.batchId, semester: configuration.semester },
        });
        if (duplicate) throw new BadRequestException('A cycle already exists for this session, programme, batch and semester');
        const cycle = await tx.allocationCycle.create({
          data: {
            ...configuration,
            name: configuration.name,
            config: { create: { allowLateRegistration: body.allowLateRegistration === true, monitoringEnabled: body.monitoringEnabled !== false } },
          },
        });
        await tx.auditLog.create({ data: { actorId: actor.sub, action: 'CREATE_CYCLE', entityType: 'AllocationCycle', entityId: cycle.id } });
        return cycle;
      });
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'P2002') throw new BadRequestException('A matching allocation cycle already exists');
      throw error;
    }
  }

  private validateCycle(body: any) {
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    const semester = Number(body.semester);
    const minGroupSize = Number(body.minGroupSize ?? 2);
    const maxGroupSize = Number(body.maxGroupSize ?? 3);
    const preferenceCount = Number(body.preferenceCount ?? 5);
    const registrationOpen = this.normalizeDate(body.registrationOpen, 'Registration start');
    const registrationClose = this.normalizeDate(body.registrationClose, 'Registration end');
    const allocationOpen = this.normalizeDate(body.allocationOpen, 'Allocation start');
    const allocationClose = this.normalizeDate(body.allocationClose, 'Allocation end');
    if (!name || name.length > 100 || !body.sessionId || !body.programmeId || !body.batchId ||
      !Number.isInteger(semester) || semester < 1 || semester > 12 ||
      !Number.isInteger(minGroupSize) || minGroupSize < 2 || !Number.isInteger(maxGroupSize) || maxGroupSize < minGroupSize || maxGroupSize > 20 ||
      !Number.isInteger(preferenceCount) || preferenceCount < 1 || preferenceCount > 20 ||
      registrationOpen >= registrationClose || registrationClose >= allocationOpen || allocationOpen >= allocationClose) {
      throw new BadRequestException('Cycle name, programme, batch, semester, group limits, preference count and ordered date windows must be valid');
    }
    return {
      name, sessionId: body.sessionId, programmeId: body.programmeId, batchId: body.batchId, semester,
      minGroupSize, maxGroupSize, preferenceCount, registrationOpen, registrationClose, allocationOpen, allocationClose,
    };
  }

  @Put('cycles/:id')
  async updateCycle(@Headers('authorization') authorization: string | undefined, @Param('id') id: string, @Body() body: any) {
    const actor = this.admin(authorization);
    return this.prisma.$transaction(async (tx) => {
      const current = await tx.allocationCycle.findUnique({ where: { id }, include: { config: true } });
      if (!current) throw new BadRequestException('Allocation cycle not found');
      const configuration = this.validateCycle({
        ...current,
        ...body,
        registrationOpen: body.registrationOpen ?? current.registrationOpen.toISOString(),
        registrationClose: body.registrationClose ?? current.registrationClose.toISOString(),
        allocationOpen: body.allocationOpen ?? current.allocationOpen.toISOString(),
        allocationClose: body.allocationClose ?? current.allocationClose.toISOString(),
      });
      const [session, batch] = await Promise.all([
        tx.academicSession.findUnique({ where: { id: configuration.sessionId } }),
        tx.academicBatch.findUnique({ where: { id: configuration.batchId } }),
      ]);
      if (!session || !batch || batch.programmeId !== configuration.programmeId) throw new BadRequestException('Cycle session, programme and batch are inconsistent');
      if (configuration.registrationOpen < session.startDate || configuration.allocationClose > session.endDate) throw new BadRequestException('Cycle dates must fall within the academic session');
      const existingGroups = await tx.projectGroup.count({ where: { cycleId: id } });
      if (existingGroups && (configuration.sessionId !== current.sessionId || configuration.programmeId !== current.programmeId ||
        configuration.batchId !== current.batchId || configuration.semester !== current.semester)) {
        throw new BadRequestException('Session, programme, batch and semester cannot change after groups have been registered');
      }
      const cycle = await tx.allocationCycle.update({
        where: { id },
        data: {
          ...configuration,
          ...(typeof body.active === 'boolean' ? { active: body.active } : {}),
          config: { upsert: {
            create: { allowLateRegistration: body.allowLateRegistration === true, monitoringEnabled: body.monitoringEnabled !== false },
            update: {
              allowLateRegistration: body.allowLateRegistration ?? current.config?.allowLateRegistration ?? false,
              monitoringEnabled: body.monitoringEnabled ?? current.config?.monitoringEnabled ?? true,
            },
          } },
        },
      });
      await tx.auditLog.create({
        data: { actorId: actor.sub, action: 'UPDATE_CYCLE', entityType: 'AllocationCycle', entityId: id, details: { active: cycle.active } },
      });
      return cycle;
    });
  }

  @Get('cycles')
  async cycles(@Headers('authorization') authorization?: string) {
    this.admin(authorization);
    return this.prisma.allocationCycle.findMany({
      include: { session: true, programme: true, batch: true, config: true, cycleFaculty: { include: { faculty: { include: { user: { select: { active: true } } } } } } },
      orderBy: { allocationOpen: 'desc' },
    });
  }

  @Put('cycles/:id/configure-faculty')
  async configureFaculty(@Headers('authorization') authorization: string | undefined, @Param('id') id: string, @Body() body: { facultyId: string; maxGroups: number; eligible?: boolean }) {
    const actor = this.admin(authorization);
    const maxGroups = Number(body.maxGroups);
    if (!body.facultyId || !Number.isInteger(maxGroups) || maxGroups < 0 || maxGroups > 100) {
      throw new BadRequestException('Select faculty and enter a capacity between 0 and 100');
    }
    return this.prisma.$transaction(async (tx) => {
      const [cycle, faculty, existing] = await Promise.all([
        tx.allocationCycle.findUnique({ where: { id } }),
        tx.faculty.findUnique({ where: { id: body.facultyId }, include: { user: { select: { active: true } } } }),
        tx.cycleFaculty.findUnique({ where: { cycleId_facultyId: { cycleId: id, facultyId: body.facultyId } } }),
      ]);
      if (!cycle || !faculty || !faculty.active || !faculty.user.active) throw new BadRequestException('Select an active cycle and active faculty account');
      const allocationCount = await tx.allocation.count({ where: { cycleId: id, facultyId: body.facultyId, status: 'ACTIVE' } });
      if (maxGroups < allocationCount) throw new BadRequestException(`Capacity cannot be lower than the ${allocationCount} currently active allocation(s)`);
      const result = await tx.cycleFaculty.upsert({
        where: { cycleId_facultyId: { cycleId: id, facultyId: body.facultyId } },
        update: { maxGroups, eligible: body.eligible !== false },
        create: { cycleId: id, facultyId: body.facultyId, maxGroups, eligible: body.eligible !== false },
      });
      await tx.auditLog.create({
        data: { actorId: actor.sub, action: 'CONFIGURE_FACULTY_CAPACITY', entityType: 'CycleFaculty', entityId: result.id, details: { cycleId: id, facultyId: body.facultyId, maxGroups, eligible: result.eligible } },
      });
      return result;
    });
  }

  @Post('students/import')
  async importStudents(@Headers('authorization') authorization: string | undefined, @Body() body: { students: any[] }) {
    const actor = this.admin(authorization);
    const records = await this.prepareStudentImport(body.students);
    const results: { row: number; rollNumber: string; email: string; status: 'IMPORTED' | 'FAILED'; reason?: string }[] = [];
    for (const record of records) {
      if (!record.valid) {
        results.push({ row: record.row, rollNumber: record.rollNumber, email: record.email, status: 'FAILED', reason: record.errors.join('; ') });
        continue;
      }
      try {
        const result = await this.prisma.$transaction(async (tx) => {
          const programme = await tx.programme.findUniqueOrThrow({ where: { code: record.programmeCode } });
          const batch = await tx.academicBatch.findFirstOrThrow({ where: { programmeId: programme.id, name: record.batchName } });
          const user = await tx.user.create({
            data: { email: record.email, name: record.name, role: 'STUDENT', active: false },
          });
          const student = await tx.student.create({
            data: {
              userId: user.id,
              rollNumber: record.rollNumber,
              programmeId: programme.id,
              batchId: batch.id,
              semester: record.semester,
              cgpa: record.cgpa,
              admissionYear: record.admissionYear,
              verificationStatus: 'PENDING',
            },
          });
          await tx.auditLog.create({
            data: { actorId: actor.sub, action: 'IMPORT_STUDENT', entityType: 'Student', entityId: student.id, details: { row: record.row, rollNumber: record.rollNumber } },
          });
          return student;
        });
        results.push({ row: record.row, rollNumber: result.rollNumber, email: record.email, status: 'IMPORTED' });
      } catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 'P2002') {
          results.push({ row: record.row, rollNumber: record.rollNumber, email: record.email, status: 'FAILED', reason: 'Email or roll number was added by another request; refresh the preview' });
        } else {
          throw error;
        }
      }
    }
    return {
      requested: records.length,
      imported: results.filter((result) => result.status === 'IMPORTED').length,
      failed: results.filter((result) => result.status === 'FAILED').length,
      records: results,
    };
  }

  @Post('students/import/preview')
  async previewStudentImport(@Headers('authorization') authorization: string | undefined, @Body() body: { students: unknown[] }) {
    this.admin(authorization);
    const records = await this.prepareStudentImport(body.students);
    return {
      requested: records.length,
      valid: records.filter((row) => row.valid).length,
      invalid: records.filter((row) => !row.valid).length,
      records,
    };
  }

  @Post('students')
  async createStudent(@Headers('authorization') authorization: string | undefined, @Body() body: {
    name: string; email: string; rollNumber: string; programmeId: string; batchId: string;
    semester: number; cgpa: number; admissionYear: number;
  }) {
    const actor = this.admin(authorization);
    const name = body.name?.trim();
    const email = body.email?.trim().toLowerCase();
    const rollNumber = body.rollNumber?.trim().toUpperCase();
    const semester = Number(body.semester);
    const cgpa = Number(body.cgpa);
    const admissionYear = Number(body.admissionYear);
    const domain = (process.env.GOOGLE_ALLOWED_DOMAIN || 'tezu.ac.in').trim().toLowerCase();
    if (!name || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email || '') || email?.split('@').pop() !== domain ||
      !rollNumber || !body.programmeId || !body.batchId || !Number.isInteger(semester) || semester < 1 || semester > 12 ||
      !Number.isFinite(cgpa) || cgpa < 0 || cgpa > 10 || !Number.isInteger(admissionYear) || admissionYear < 1950 || admissionYear > 2100) {
      throw new BadRequestException('Enter a valid name, official email, roll number, programme, batch, semester, CGPA and admission year');
    }
    try {
      return await this.prisma.$transaction(async (tx) => {
        const batch = await tx.academicBatch.findUnique({ where: { id: body.batchId } });
        if (!batch || batch.programmeId !== body.programmeId) throw new BadRequestException('The selected batch does not belong to this programme');
        const user = await tx.user.create({ data: { name, email, role: 'STUDENT', active: false } });
        const student = await tx.student.create({
          data: { userId: user.id, rollNumber, programmeId: body.programmeId, batchId: body.batchId, semester, cgpa, admissionYear, verificationStatus: 'PENDING' },
        });
        await tx.auditLog.create({ data: { actorId: actor.sub, action: 'CREATE_STUDENT', entityType: 'Student', entityId: student.id } });
        return { ...student, user: { id: user.id, name: user.name, email: user.email, active: user.active } };
      });
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'P2002') throw new BadRequestException('This email or roll number already exists');
      throw error;
    }
  }

  @Put('students/:id')
  async updateStudent(@Headers('authorization') authorization: string | undefined, @Param('id') id: string, @Body() body: {
    name?: string; programmeId?: string; batchId?: string; semester?: number; cgpa?: number; admissionYear?: number;
  }) {
    const actor = this.admin(authorization);
    return this.prisma.$transaction(async (tx) => {
      const student = await tx.student.findUnique({ where: { id } });
      if (!student) throw new BadRequestException('Student not found');
      const programmeId = body.programmeId ?? student.programmeId;
      const batchId = body.batchId ?? student.batchId;
      const batch = await tx.academicBatch.findUnique({ where: { id: batchId } });
      if (!batch || batch.programmeId !== programmeId) throw new BadRequestException('The selected batch does not belong to this programme');
      const semester = body.semester === undefined ? student.semester : Number(body.semester);
      const cgpa = body.cgpa === undefined ? Number(student.cgpa) : Number(body.cgpa);
      const admissionYear = body.admissionYear === undefined ? student.admissionYear : Number(body.admissionYear);
      const name = body.name === undefined ? undefined : body.name.trim();
      if (name !== undefined && !name) throw new BadRequestException('Student name cannot be empty');
      if (!Number.isInteger(semester) || semester < 1 || semester > 12 || !Number.isFinite(cgpa) || cgpa < 0 || cgpa > 10 ||
        !Number.isInteger(admissionYear) || admissionYear < 1950 || admissionYear > 2100) {
        throw new BadRequestException('Semester, CGPA or admission year is invalid');
      }
      if (name) await tx.user.update({ where: { id: student.userId }, data: { name } });
      const updated = await tx.student.update({ where: { id }, data: { programmeId, batchId, semester, cgpa, admissionYear } });
      await tx.auditLog.create({
        data: { actorId: actor.sub, action: 'UPDATE_STUDENT', entityType: 'Student', entityId: id, details: { programmeId, batchId, semester, cgpa, admissionYear } },
      });
      return updated;
    });
  }

  @Get('student-verification-requests')
  async studentVerificationRequests(@Headers('authorization') authorization?: string) {
    this.admin(authorization);
    return this.prisma.studentVerificationRequest.findMany({
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
  }

  @Put('student-verification-requests/:id/review')
  async reviewStudentVerificationRequest(
    @Headers('authorization') authorization: string | undefined,
    @Param('id') id: string,
    @Body() body: { status: 'APPROVED' | 'REJECTED'; rollNumber?: string; resolution: string },
  ) {
    const actor = this.admin(authorization);
    if (!['APPROVED', 'REJECTED'].includes(body.status) || !body.resolution?.trim()) {
      throw new BadRequestException('A valid decision and resolution are required');
    }
    if (body.status === 'APPROVED' && !body.rollNumber?.trim()) {
      throw new BadRequestException('Choose the matching roster roll number before approving');
    }
    return this.prisma.$transaction(async (tx) => {
      const request = await tx.studentVerificationRequest.findUnique({ where: { id } });
      if (!request || request.status !== 'PENDING') throw new BadRequestException('Pending verification request not found');
      let student: { id: string; userId: string } | null = null;
      if (body.status === 'APPROVED') {
        student = await tx.student.findUnique({
          where: { rollNumber: body.rollNumber!.trim().toUpperCase() },
          select: { id: true, userId: true },
        });
        if (!student) throw new BadRequestException('Roll number is not present in the imported roster');
        const linkedAccount = await tx.user.findUnique({ where: { googleSub: request.googleSub }, select: { id: true } });
        if (linkedAccount && linkedAccount.id !== student.userId) throw new BadRequestException('Google account is already linked to another student');
        await tx.user.update({ where: { id: student.userId }, data: { googleSub: request.googleSub, active: true } });
        await tx.student.update({ where: { id: student.id }, data: { verificationStatus: 'VERIFIED' } });
        await createNotifications(tx, 'studentVerification', [{
            userId: student.userId,
            title: 'Student account verified',
            message: 'Your university Google account has been linked to the verified student roster.',
            type: 'STUDENT_VERIFICATION',
        }]);
      }
      const reviewed = await tx.studentVerificationRequest.update({
        where: { id },
        data: {
          status: body.status,
          matchedStudentId: student?.id,
          resolution: body.resolution.trim(),
          reviewedBy: actor.sub,
          reviewedAt: new Date(),
        },
      });
      await tx.auditLog.create({
        data: {
          actorId: actor.sub,
          action: `STUDENT_VERIFICATION_${body.status}`,
          entityType: 'StudentVerificationRequest',
          entityId: id,
          details: { rollNumber: body.rollNumber?.trim().toUpperCase(), resolution: body.resolution.trim() },
        },
      });
      return reviewed;
    });
  }

  @Put('students/:id/verification')
  async verifyStudent(@Headers('authorization') authorization: string | undefined, @Param('id') id: string, @Body() body: { status: 'VERIFIED' | 'REJECTED' }) {
    const actor = this.admin(authorization);
    if (!['VERIFIED', 'REJECTED'].includes(body.status)) throw new BadRequestException('Invalid verification status');
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.student.findUnique({ where: { id }, include: { user: true } });
      if (!existing) throw new BadRequestException('Student not found');
      if (existing.verificationStatus === body.status) return existing;
      const student = await tx.student.update({ where: { id }, data: { verificationStatus: body.status } });
      await tx.user.update({ where: { id: existing.userId }, data: { active: body.status === 'VERIFIED' } });
      await createNotifications(tx, 'studentVerification', [{
          userId: existing.userId,
          title: body.status === 'VERIFIED' ? 'Student account verified' : 'Student verification rejected',
          message: body.status === 'VERIFIED'
            ? 'Your student roster record has been verified. You can now sign in.'
            : 'Your student roster record was not verified. Contact your department administrator.',
          type: 'STUDENT_VERIFICATION',
      }]);
      await tx.auditLog.create({
        data: { actorId: actor.sub, action: 'VERIFY', entityType: 'Student', entityId: id, details: { status: body.status } },
      });
      return student;
    });
  }

  @Post('faculty')
  async createFaculty(@Headers('authorization') authorization: string | undefined, @Body() body: { name: string; email: string; facultyId: string; designation: string; department?: string; initialPassword?: string }) {
    const actor = this.admin(authorization);
    const email = body.email?.trim().toLowerCase();
    const name = body.name?.trim();
    const facultyId = body.facultyId?.trim();
    const designation = body.designation?.trim();
    const department = body.department?.trim() || 'Computer Science and Engineering';
    const password = body.initialPassword?.trim();
    if (!name || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email || '') || !facultyId || !designation ||
      department.length > 120 || facultyId.length > 40 || name.length > 100 || designation.length > 100 ||
      (password !== undefined && password.length < 8)) {
      throw new BadRequestException('Enter a valid name, official email, faculty ID, designation and optional password of at least 8 characters');
    }
    const passwordHash = password ? await bcrypt.hash(password, 12) : null;
    try {
      return await this.prisma.$transaction(async (tx) => {
        const user = await tx.user.create({ data: { email, name, role: 'FACULTY', passwordHash, active: Boolean(password) } });
        const faculty = await tx.faculty.create({
          data: { userId: user.id, facultyId, name, designation, department, active: Boolean(password) },
        });
        await tx.auditLog.create({
          data: { actorId: actor.sub, action: 'CREATE_FACULTY', entityType: 'Faculty', entityId: faculty.id, details: { active: faculty.active } },
        });
        return { ...faculty, user: { id: user.id, email: user.email, name: user.name, active: user.active } };
      });
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'P2002') {
        throw new BadRequestException('This faculty email or faculty ID already exists');
      }
      throw error;
    }
  }

  @Put('faculty/:id')
  async updateFaculty(@Headers('authorization') authorization: string | undefined, @Param('id') id: string, @Body() body: {
    name?: string; email?: string; facultyId?: string; designation?: string; department?: string;
  }) {
    const actor = this.admin(authorization);
    const name = body.name?.trim();
    const email = body.email?.trim().toLowerCase();
    const facultyId = body.facultyId?.trim();
    const designation = body.designation?.trim();
    const department = body.department?.trim();
    if ((name !== undefined && !name) || (email !== undefined && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) ||
      (facultyId !== undefined && !facultyId) || (designation !== undefined && !designation) ||
      (department !== undefined && !department)) throw new BadRequestException('Faculty details cannot be empty and email must be valid');
    try {
      return await this.prisma.$transaction(async (tx) => {
        const faculty = await tx.faculty.findUnique({ where: { id }, include: { user: true } });
        if (!faculty) throw new BadRequestException('Faculty member not found');
        const updated = await tx.faculty.update({
          where: { id },
          data: {
            ...(facultyId !== undefined ? { facultyId } : {}),
            ...(name !== undefined ? { name } : {}),
            ...(designation !== undefined ? { designation } : {}),
            ...(department !== undefined ? { department } : {}),
          },
        });
        const user = await tx.user.update({
          where: { id: faculty.userId },
          data: {
            ...(name !== undefined ? { name } : {}),
            ...(email !== undefined ? { email } : {}),
          },
        });
        await tx.auditLog.create({
          data: { actorId: actor.sub, action: 'UPDATE_FACULTY', entityType: 'Faculty', entityId: id, details: { fields: Object.keys(body) } },
        });
        return { ...updated, user: { id: user.id, email: user.email, name: user.name, active: user.active } };
      });
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'P2002') throw new BadRequestException('Faculty email or ID is already assigned');
      throw error;
    }
  }

  @Put('faculty/:id/activation')
  async setFacultyActivation(@Headers('authorization') authorization: string | undefined, @Param('id') id: string, @Body() body: { active: boolean }) {
    const actor = this.admin(authorization);
    if (typeof body.active !== 'boolean') throw new BadRequestException('Choose an active or inactive state');
    return this.prisma.$transaction(async (tx) => {
      const faculty = await tx.faculty.findUnique({ where: { id }, include: { user: true } });
      if (!faculty) throw new BadRequestException('Faculty member not found');
      if (body.active && !faculty.user.passwordHash) throw new BadRequestException('The faculty member must accept an invitation or receive a password before activation');
      if (!body.active) {
        const activeAllocations = await tx.allocation.count({ where: { facultyId: id, status: 'ACTIVE' } });
        if (activeAllocations) throw new BadRequestException(`Reassign ${activeAllocations} active allocation(s) before deactivating this faculty member`);
      }
      const updated = await tx.faculty.update({ where: { id }, data: { active: body.active } });
      await tx.user.update({ where: { id: faculty.userId }, data: { active: body.active } });
      await tx.auditLog.create({
        data: { actorId: actor.sub, action: body.active ? 'ACTIVATE_FACULTY' : 'DEACTIVATE_FACULTY', entityType: 'Faculty', entityId: id },
      });
      return updated;
    });
  }

  private async createFacultyInvitation(actorId: string, facultyId: string) {
    const rawToken = randomBytes(32).toString('base64url');
    const tokenHash = createHash('sha256').update(rawToken).digest('hex');
    return this.prisma.$transaction(async (tx) => {
      const faculty = await tx.faculty.findUnique({ where: { id: facultyId }, include: { user: true } });
      if (!faculty) throw new BadRequestException('Faculty member not found');
      if (faculty.active && faculty.user.passwordHash) throw new BadRequestException('This faculty account is already active');
      await tx.invitation.updateMany({
        where: { email: faculty.user.email, role: 'FACULTY', status: 'PENDING' },
        data: { status: 'CANCELLED' },
      });
      const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
      const invitation = await tx.invitation.create({
        data: { email: faculty.user.email, role: 'FACULTY', tokenHash, expiresAt, createdBy: actorId },
      });
      await tx.auditLog.create({
        data: { actorId, action: 'SEND_FACULTY_INVITATION', entityType: 'Invitation', entityId: invitation.id, details: { email: invitation.email, expiresAt } },
      });
      return {
        id: invitation.id,
        email: invitation.email,
        status: invitation.status,
        expiresAt: invitation.expiresAt,
        inviteUrl: `${(process.env.APP_BASE_URL || 'http://localhost:5173').replace(/\/$/, '')}/accept-invitation?token=${encodeURIComponent(rawToken)}`,
      };
    });
  }

  @Post('faculty/:id/invitations')
  async inviteFaculty(@Headers('authorization') authorization: string | undefined, @Param('id') id: string) {
    const actor = this.admin(authorization);
    return this.createFacultyInvitation(actor.sub, id);
  }

  @Post('invitations/:id/resend')
  async resendFacultyInvitation(@Headers('authorization') authorization: string | undefined, @Param('id') id: string) {
    const actor = this.admin(authorization);
    const invitation = await this.prisma.invitation.findUnique({ where: { id } });
    if (!invitation || invitation.role !== 'FACULTY') throw new BadRequestException('Faculty invitation not found');
    const faculty = await this.prisma.faculty.findFirst({ where: { user: { email: invitation.email } }, select: { id: true } });
    if (!faculty) throw new BadRequestException('Invited faculty account no longer exists');
    return this.createFacultyInvitation(actor.sub, faculty.id);
  }

  @Get('invitations')
  async invitations(@Headers('authorization') authorization?: string) {
    this.admin(authorization);
    const invitations = await this.prisma.invitation.findMany({ where: { role: 'FACULTY' }, orderBy: { createdAt: 'desc' }, take: 500 });
    const now = new Date();
    return invitations.map(({ tokenHash: _tokenHash, ...invitation }) => ({
      ...invitation,
      status: invitation.status === 'PENDING' && invitation.expiresAt <= now ? 'EXPIRED' : invitation.status,
    }));
  }

  @Get('students')
  async students(
    @Headers('authorization') authorization?: string,
    @Query('search') search?: string,
    @Query('status') status?: string,
    @Query('programmeId') programmeId?: string,
    @Query('batchId') batchId?: string,
  ) {
    this.admin(authorization);
    const where: Prisma.StudentWhereInput = {};
    if (search?.trim()) where.OR = [
      { rollNumber: { contains: search.trim(), mode: 'insensitive' } },
      { user: { is: { name: { contains: search.trim(), mode: 'insensitive' } } } },
      { user: { is: { email: { contains: search.trim(), mode: 'insensitive' } } } },
    ];
    if (programmeId) where.programmeId = programmeId;
    if (batchId) where.batchId = batchId;
    if (['PENDING', 'VERIFIED', 'REJECTED'].includes(status || '')) where.verificationStatus = status as any;
    if (status === 'ACTIVE' || status === 'INACTIVE') where.user = { is: { active: status === 'ACTIVE' } };
    return this.prisma.student.findMany({
      where,
      include: { user: { select: { id: true, name: true, email: true, role: true, active: true } }, programme: true, batch: true },
      orderBy: { rollNumber: 'asc' },
    });
  }

  @Get('students/export')
  async exportStudents(
    @Headers('authorization') authorization: string | undefined,
    @Query('status') status: string | undefined,
    @Query('programmeId') programmeId: string | undefined,
    @Query('batchId') batchId: string | undefined,
    @Res() response: Response,
  ) {
    this.admin(authorization);
    const students = await this.prisma.student.findMany({
      where: {
        ...(status && ['PENDING', 'VERIFIED', 'REJECTED'].includes(status) ? { verificationStatus: status as any } : {}),
        ...(programmeId ? { programmeId } : {}),
        ...(batchId ? { batchId } : {}),
      },
      include: { user: true, programme: true, batch: true },
      orderBy: { rollNumber: 'asc' },
    });
    this.csvResponse(response, 'students.csv', [
      ['Roll number', 'Name', 'Official email', 'Programme', 'Batch', 'Semester', 'CGPA', 'Admission year', 'Verification', 'Account active'],
      ...students.map((student) => [
        student.rollNumber, student.user.name, student.user.email, student.programme.name, student.batch.name,
        String(student.semester), String(student.cgpa), String(student.admissionYear), student.verificationStatus, String(student.user.active),
      ]),
    ]);
  }

  @Get('faculty')
  async faculty(@Headers('authorization') authorization?: string, @Query('search') search?: string, @Query('status') status?: string) {
    this.admin(authorization);
    return this.prisma.faculty.findMany({
      where: {
        ...(status === 'ACTIVE' ? { active: true } : status === 'INACTIVE' ? { active: false } : {}),
        ...(search?.trim() ? {
          OR: [
            { facultyId: { contains: search.trim(), mode: 'insensitive' } },
            { name: { contains: search.trim(), mode: 'insensitive' } },
            { designation: { contains: search.trim(), mode: 'insensitive' } },
            { user: { is: { email: { contains: search.trim(), mode: 'insensitive' } } } },
          ],
        } : {}),
      },
      include: { user: { select: { id: true, name: true, email: true, role: true, active: true } }, cycleFaculty: true },
      orderBy: { facultyId: 'asc' },
    });
  }

  @Get('audit-logs')
  async auditLogs(
    @Headers('authorization') authorization?: string,
    @Query('search') search?: string,
    @Query('entityType') entityType?: string,
    @Query('actorId') actorId?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    this.admin(authorization);
    const createdAt: Prisma.DateTimeFilter = {};
    if (from) createdAt.gte = this.normalizeDate(from, 'Start date');
    if (to) createdAt.lte = this.normalizeDate(to, 'End date', true);
    if (createdAt.gte && createdAt.lte && createdAt.gte > createdAt.lte) throw new BadRequestException('Start date must be before end date');
    return this.prisma.auditLog.findMany({
      where: {
        ...(entityType ? { entityType: { contains: entityType.trim(), mode: 'insensitive' } } : {}),
        ...(actorId ? { actorId } : {}),
        ...(Object.keys(createdAt).length ? { createdAt } : {}),
        ...(search?.trim() ? { OR: [
          { action: { contains: search.trim(), mode: 'insensitive' } },
          { entityType: { contains: search.trim(), mode: 'insensitive' } },
          { entityId: { contains: search.trim(), mode: 'insensitive' } },
        ] } : {}),
      },
      include: { actor: { select: { name: true, email: true, role: true } } },
      orderBy: { createdAt: 'desc' },
      take: 500,
    });
  }

  @Get('milestones')
  async milestones(@Headers('authorization') authorization?: string) {
    this.admin(authorization);
    return this.prisma.milestone.findMany({
      include: { cycle: { include: { programme: true, session: true } }, _count: { select: { groupMilestones: true } } },
      orderBy: [{ cycleId: 'asc' }, { sequence: 'asc' }],
    });
  }

  @Get('disputes')
  async disputes(@Headers('authorization') authorization?: string) {
    this.admin(authorization);
    return this.prisma.groupMembershipDispute.findMany({
      include: { group: true, student: { include: { user: { select: { id: true, name: true, email: true } } } } },
      orderBy: { createdAt: 'desc' },
    });
  }

  @Put('disputes/:id/resolve')
  async resolveDispute(@Headers('authorization') authorization: string | undefined, @Param('id') id: string, @Body() body: {
    decision: 'APPROVE_REMOVAL' | 'REJECT'; resolution: string;
  }) {
    const actor = this.admin(authorization);
    if (!['APPROVE_REMOVAL', 'REJECT'].includes(body.decision) || !body.resolution?.trim() || body.resolution.trim().length > 1000) {
      throw new BadRequestException('Choose an approve/reject decision and provide a resolution of at most 1,000 characters');
    }
    return this.prisma.$transaction(async (tx) => {
      const dispute = await tx.groupMembershipDispute.findUnique({
        where: { id },
        include: { group: { include: { allocations: { where: { status: 'ACTIVE' } }, members: { where: { active: true } } } } },
      });
      if (!dispute || dispute.resolved) throw new BadRequestException('Unresolved membership dispute not found');
      if (body.decision === 'APPROVE_REMOVAL') {
        if (dispute.group.allocations.length || !['DRAFT', 'INCOMPLETE'].includes(dispute.group.status)) {
          throw new BadRequestException('Reopen the unallocated group before changing its membership');
        }
        const membership = dispute.group.members.find((member) => member.studentId === dispute.studentId);
        if (!membership) throw new BadRequestException('The disputed student is no longer an active group member');
        const replacementLeader = dispute.group.leaderId === dispute.studentId
          ? dispute.group.members.find((member) => member.studentId !== dispute.studentId)
          : undefined;
        if (dispute.group.leaderId === dispute.studentId && !replacementLeader) {
          throw new BadRequestException('A group must retain at least one member and a leader');
        }
        await tx.groupMembership.update({ where: { id: membership.id }, data: { active: false } });
        if (replacementLeader) {
          await tx.projectGroup.update({ where: { id: dispute.groupId }, data: { leaderId: replacementLeader.studentId } });
        }
      }
      const result = await tx.groupMembershipDispute.update({
        where: { id },
        data: { resolved: true, decision: body.decision, resolution: body.resolution.trim() },
      });
      const affected = dispute.group.members.map((member) => member.studentId);
      const students = await tx.student.findMany({ where: { id: { in: affected } }, select: { userId: true } });
      await createNotifications(tx, 'groupRegistration', students.map((student) => ({
          userId: student.userId,
          title: 'Membership dispute reviewed',
          message: `An administrator ${body.decision === 'APPROVE_REMOVAL' ? 'approved the membership change' : 'rejected the membership change'} for group ${dispute.group.name || dispute.groupId}.`,
          type: 'DISPUTE',
      })));
      await tx.auditLog.create({
        data: { actorId: actor.sub, action: `RESOLVE_DISPUTE_${body.decision}`, entityType: 'GroupMembershipDispute', entityId: id, details: { resolution: body.resolution.trim() } },
      });
      return result;
    });
  }

  @Get('groups/:id/history')
  async groupHistory(@Headers('authorization') authorization: string | undefined, @Param('id') id: string) {
    this.admin(authorization);
    const group = await this.prisma.projectGroup.findUnique({
      where: { id },
      include: {
        cycle: { include: { session: true, programme: true, batch: true } },
        members: { include: { student: { include: { user: { select: { name: true, email: true } } } } }, orderBy: { joinedAt: 'asc' } },
        preferenceVersions: { include: { preferences: { include: { faculty: true } } }, orderBy: { version: 'desc' } },
        allocations: { include: { faculty: true }, orderBy: { allocatedAt: 'desc' } },
        disputes: { orderBy: { createdAt: 'desc' } },
      },
    });
    if (!group) throw new BadRequestException('Project group not found');
    const [leader, auditLogs] = await Promise.all([
      this.prisma.student.findUnique({ where: { id: group.leaderId }, include: { user: { select: { name: true, email: true } } } }),
      this.prisma.auditLog.findMany({ where: { entityType: 'ProjectGroup', entityId: id }, include: { actor: { select: { name: true, email: true } } }, orderBy: { createdAt: 'desc' } }),
    ]);
    return { ...group, leader, auditLogs };
  }

  @Get('allocations/history')
  async allocationHistory(
    @Headers('authorization') authorization: string | undefined,
    @Query('cycleId') cycleId?: string,
    @Query('programmeId') programmeId?: string,
  ) {
    this.admin(authorization);
    return this.prisma.allocation.findMany({
      where: {
        ...(cycleId ? { cycleId } : {}),
        ...(programmeId ? { cycle: { programmeId } } : {}),
      },
      include: {
        group: { include: { cycle: { include: { programme: true, batch: true } } } },
        faculty: true,
        cycle: { select: { name: true } },
      },
      orderBy: { allocatedAt: 'desc' },
      take: 1000,
    });
  }

  @Get('reports')
  async reports(@Headers('authorization') authorization?: string) {
    this.admin(authorization);
    const now = new Date();
    const overdueWhere: Prisma.GroupMilestoneWhereInput = {
      status: { in: ['NOT_STARTED', 'IN_PROGRESS', 'REJECTED', 'OVERDUE'] },
      OR: [
        { revisedDeadline: { lt: now } },
        { revisedDeadline: null, originalDeadline: { lt: now } },
      ],
    };
    const [students, faculty, groups, activeAllocations, submissions, overdue, groupStatuses, milestoneStatuses, capacityRows, allocationCounts, overdueMilestones] = await Promise.all([
      this.prisma.student.count(),
      this.prisma.faculty.count({ where: { active: true } }),
      this.prisma.projectGroup.count(),
      this.prisma.allocation.count({ where: { status: 'ACTIVE' } }),
      this.prisma.submission.count(),
      this.prisma.groupMilestone.count({ where: overdueWhere }),
      this.prisma.projectGroup.groupBy({ by: ['status'], _count: { _all: true } }),
      this.prisma.groupMilestone.groupBy({ by: ['status'], _count: { _all: true } }),
      this.prisma.cycleFaculty.findMany({
        include: {
          cycle: { select: { id: true, name: true } },
          faculty: { include: { user: { select: { active: true } } } },
        },
        orderBy: [{ cycleId: 'asc' }, { facultyId: 'asc' }],
      }),
      this.prisma.allocation.groupBy({
        by: ['cycleId', 'facultyId'],
        where: { status: 'ACTIVE' },
        _count: { _all: true },
      }),
      this.prisma.groupMilestone.findMany({
        where: overdueWhere,
        include: {
          milestone: true,
          project: {
            include: {
              group: {
                include: {
                  cycle: { include: { programme: true, batch: true } },
                  allocations: { where: { status: 'ACTIVE' }, include: { faculty: true } },
                },
              },
            },
          },
        },
        orderBy: [{ revisedDeadline: 'asc' }, { originalDeadline: 'asc' }],
        take: 200,
      }),
    ]);
    const programmeRows = await this.prisma.programme.findMany({ include: { cycles: { select: { id: true } } }, orderBy: { code: 'asc' } });
    const programmes = await Promise.all(programmeRows.map(async (programme) => ({
      programme: programme.name,
      groups: await this.prisma.projectGroup.count({ where: { cycleId: { in: programme.cycles.map((cycle) => cycle.id) } } }),
    })));
    return {
      summary: { students, faculty, groups, activeAllocations, submissions, overdue },
      registrations: groupStatuses.map((row) => ({ status: row.status, count: row._count._all })),
      milestoneProgress: milestoneStatuses.map((row) => ({ status: row.status, count: row._count._all })),
      facultyCapacity: capacityRows.map((entry) => {
        const allocated = allocationCounts.find((row) => row.cycleId === entry.cycleId && row.facultyId === entry.facultyId)?._count._all || 0;
        return {
          cycleId: entry.cycleId,
          cycle: entry.cycle.name,
          facultyId: entry.facultyId,
          faculty: entry.faculty.name,
          eligible: entry.eligible && entry.faculty.active && entry.faculty.user.active,
          capacity: entry.maxGroups,
          allocated,
          remaining: Math.max(0, entry.maxGroups - allocated),
        };
      }),
      overdueMilestones,
      programmes,
    };
  }

  @Get('settings')
  async settings(@Headers('authorization') authorization?: string) {
    this.admin(authorization);
    const records = await this.prisma.systemSetting.findMany({
      where: { key: { in: ['academicDefaults', 'notificationPreferences'] } },
    });
    const values = new Map(records.map((record) => [record.key, record.value]));
    return {
      academicDefaults: values.get('academicDefaults') || { semester: 6, minGroupSize: 2, maxGroupSize: 3, preferenceCount: 5 },
      notificationPreferences: values.get('notificationPreferences') || {
        studentVerification: true,
        groupRegistration: true,
        facultyAllocation: true,
        milestoneUpdates: true,
        meetingUpdates: true,
      },
    };
  }

  @Put('settings')
  async updateSettings(@Headers('authorization') authorization: string | undefined, @Body() body: {
    academicDefaults?: { semester?: number; minGroupSize?: number; maxGroupSize?: number; preferenceCount?: number };
    notificationPreferences?: Record<string, boolean>;
  }) {
    const actor = this.admin(authorization);
    const current = await this.settings(authorization);
    const academicDefaults = { ...current.academicDefaults as Record<string, number>, ...body.academicDefaults };
    const semester = Number(academicDefaults.semester);
    const minGroupSize = Number(academicDefaults.minGroupSize);
    const maxGroupSize = Number(academicDefaults.maxGroupSize);
    const preferenceCount = Number(academicDefaults.preferenceCount);
    if (!Number.isInteger(semester) || semester < 1 || semester > 12 || !Number.isInteger(minGroupSize) ||
      minGroupSize < 2 || !Number.isInteger(maxGroupSize) || maxGroupSize < minGroupSize || maxGroupSize > 20 ||
      !Number.isInteger(preferenceCount) || preferenceCount < 1 || preferenceCount > 20) {
      throw new BadRequestException('Academic defaults contain invalid semester, group size or preference count values');
    }
    const allowedNotificationKeys = ['studentVerification', 'groupRegistration', 'facultyAllocation', 'milestoneUpdates', 'meetingUpdates'];
    const notificationPreferences = { ...current.notificationPreferences as Record<string, boolean>, ...body.notificationPreferences };
    if (Object.entries(body.notificationPreferences || {}).some(([key, value]) => !allowedNotificationKeys.includes(key) || typeof value !== 'boolean')) {
      throw new BadRequestException('Only supported notification categories may be enabled or disabled');
    }
    return this.prisma.$transaction(async (tx) => {
      const settings = { academicDefaults: { semester, minGroupSize, maxGroupSize, preferenceCount }, notificationPreferences };
      for (const [key, value] of Object.entries(settings)) {
        await tx.systemSetting.upsert({
          where: { key },
          create: { key, value, updatedBy: actor.sub },
          update: { value, updatedBy: actor.sub },
        });
      }
      await tx.auditLog.create({
        data: { actorId: actor.sub, action: 'UPDATE_SYSTEM_SETTINGS', entityType: 'SystemSetting', details: settings },
      });
      return settings;
    });
  }

  private async buildReport(type: string, programmeId?: string, from?: string, to?: string) {
    const createdAt: Prisma.DateTimeFilter = {};
    if (from) createdAt.gte = this.normalizeDate(from, 'From date');
    if (to) createdAt.lte = this.normalizeDate(to, 'To date', true);
    if (createdAt.gte && createdAt.lte && createdAt.gte > createdAt.lte) throw new BadRequestException('From date must be before To date');
    const selectedTypes = ['students', 'faculty', 'allocations', 'milestones', 'overdue'];
    if (!selectedTypes.includes(type)) throw new BadRequestException(`Report type must be one of: ${selectedTypes.join(', ')}`);
    const dateWindow = Object.keys(createdAt).length ? createdAt : undefined;
    if (type === 'students') {
      const rows = await this.prisma.student.findMany({
        where: {
          ...(programmeId ? { programmeId } : {}),
          ...(dateWindow ? { user: { is: { createdAt: dateWindow } } } : {}),
        },
        include: { user: true, programme: true, batch: true },
        orderBy: { rollNumber: 'asc' },
      });
      return {
        title: 'Student roster',
        headers: ['Roll number', 'Student', 'Official email', 'Programme', 'Batch', 'Semester', 'CGPA', 'Verification status', 'Active'],
        rows: rows.map((row) => [row.rollNumber, row.user.name, row.user.email, row.programme.name, row.batch.name, String(row.semester), String(row.cgpa), row.verificationStatus, String(row.user.active)]),
      };
    }
    if (type === 'faculty') {
      const rows = await this.prisma.faculty.findMany({
        where: { ...(dateWindow ? { user: { is: { createdAt: dateWindow } } } : {}) },
        include: { user: true, cycleFaculty: { include: { cycle: { include: { programme: true } } } }, allocations: { where: { status: 'ACTIVE' } } },
        orderBy: { facultyId: 'asc' },
      });
      const filtered = rows.filter((faculty) => !programmeId || faculty.cycleFaculty.some((entry) => entry.cycle.programmeId === programmeId));
      return {
        title: 'Faculty capacity and allocations',
        headers: ['Faculty ID', 'Faculty', 'Official email', 'Designation', 'Status', 'Cycle', 'Programme', 'Capacity', 'Allocated'],
        rows: filtered.flatMap((faculty) => faculty.cycleFaculty.length
          ? faculty.cycleFaculty.filter((entry) => !programmeId || entry.cycle.programmeId === programmeId).map((entry) => [
            faculty.facultyId, faculty.name, faculty.user.email, faculty.designation,
            faculty.active && faculty.user.active ? 'ACTIVE' : 'INACTIVE', entry.cycle.name, entry.cycle.programme.name,
            String(entry.maxGroups), String(faculty.allocations.filter((allocation) => allocation.cycleId === entry.cycleId).length),
          ])
          : [[faculty.facultyId, faculty.name, faculty.user.email, faculty.designation, faculty.active ? 'ACTIVE' : 'INACTIVE', '', '', '0', '0']]),
      };
    }
    if (type === 'allocations') {
      const rows = await this.prisma.allocation.findMany({
        where: {
          ...(programmeId ? { cycle: { programmeId } } : {}),
          ...(dateWindow ? { allocatedAt: dateWindow } : {}),
        },
        include: { group: { include: { members: { where: { active: true }, include: { student: true } } } }, faculty: true, cycle: { include: { programme: true, batch: true, session: true } } },
        orderBy: { allocatedAt: 'desc' },
      });
      return {
        title: 'Group allocation history',
        headers: ['Group', 'Cycle', 'Programme', 'Batch', 'Semester', 'Members', 'Faculty', 'Status', 'Allocated at'],
        rows: rows.map((row) => [
          row.group.name || row.groupId, row.cycle.name, row.cycle.programme.name, row.cycle.batch.name, String(row.cycle.semester),
          row.group.members.map((member) => member.student.rollNumber).join(' '), row.faculty.name, row.status, row.allocatedAt.toISOString(),
        ]),
      };
    }
    const deadlineFilter: Prisma.GroupMilestoneWhereInput = dateWindow
      ? { OR: [{ revisedDeadline: dateWindow }, { revisedDeadline: null, originalDeadline: dateWindow }] }
      : {};
    const overdueFilter: Prisma.GroupMilestoneWhereInput = type === 'overdue'
      ? { status: { in: ['NOT_STARTED', 'IN_PROGRESS', 'REJECTED', 'OVERDUE'] }, OR: [
        { revisedDeadline: { lt: new Date() } },
        { revisedDeadline: null, originalDeadline: { lt: new Date() } },
      ] }
      : deadlineFilter;
    const rows = await this.prisma.groupMilestone.findMany({
      where: {
        ...overdueFilter,
        ...(programmeId ? { project: { group: { cycle: { programmeId } } } } : {}),
      },
      include: {
        milestone: true,
        project: {
          include: {
            group: {
              include: {
                cycle: { include: { programme: true, batch: true } },
                allocations: { where: { status: 'ACTIVE' }, include: { faculty: true } },
              },
            },
          },
        },
      },
      orderBy: [{ revisedDeadline: 'asc' }, { originalDeadline: 'asc' }],
    });
    return {
      title: type === 'overdue' ? 'Overdue milestone report' : 'Milestone progress report',
      headers: ['Group', 'Milestone', 'Programme', 'Batch', 'Deadline', 'Status', 'Faculty', 'Reason'],
      rows: rows.map((row) => [
        row.project.group.name || row.project.groupId, row.milestone.title, row.project.group.cycle.programme.name,
        row.project.group.cycle.batch.name, (row.revisedDeadline || row.originalDeadline).toISOString(), row.status,
        row.project.group.allocations[0]?.faculty.name || 'Unallocated', row.deadlineReason || '',
      ]),
    };
  }

  private pdfBuffer(title: string, headers: string[], rows: string[][]) {
    const printable = (value: string) => value.replace(/[^\x20-\x7E]/g, '?').replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
    const lines = [title, `Generated ${new Date().toISOString()}`, headers.join(' | '), ...rows.map((row) => row.join(' | '))]
      .flatMap((line) => {
        const ascii = line.replace(/[^\x20-\x7E]/g, '?');
        const parts: string[] = [];
        for (let offset = 0; offset < ascii.length; offset += 110) parts.push(ascii.slice(offset, offset + 110));
        return parts.length ? parts : [''];
      });
    const pages: string[][] = [];
    for (let offset = 0; offset < lines.length; offset += 55) pages.push(lines.slice(offset, offset + 55));
    const objects: string[] = [];
    const pageIds = pages.map((_page, index) => 4 + index * 2);
    objects[1] = '<< /Type /Catalog /Pages 2 0 R >>';
    objects[2] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pages.length} >>`;
    objects[3] = '<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>';
    pages.forEach((page, index) => {
      const pageId = pageIds[index];
      const streamId = pageId + 1;
      const content = `BT /F1 9 Tf 45 755 Td 12 TL ${page.map((line) => `(${printable(line)}) Tj T*`).join(' ')} ET`;
      objects[pageId] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${streamId} 0 R >>`;
      objects[streamId] = `<< /Length ${Buffer.byteLength(content, 'ascii')} >>\nstream\n${content}\nendstream`;
    });
    let output = '%PDF-1.4\n';
    const offsets = [0];
    for (let id = 1; id < objects.length; id += 1) {
      offsets[id] = Buffer.byteLength(output, 'ascii');
      output += `${id} 0 obj\n${objects[id]}\nendobj\n`;
    }
    const xrefOffset = Buffer.byteLength(output, 'ascii');
    output += `xref\n0 ${objects.length}\n0000000000 65535 f \n`;
    for (let id = 1; id < objects.length; id += 1) output += `${String(offsets[id]).padStart(10, '0')} 00000 n \n`;
    output += `trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`;
    return Buffer.from(output, 'ascii');
  }

  @Get('reports/export')
  async exportReport(
    @Headers('authorization') authorization: string | undefined,
    @Query('type') type: string,
    @Query('format') format: string,
    @Query('programmeId') programmeId: string | undefined,
    @Query('from') from: string | undefined,
    @Query('to') to: string | undefined,
    @Res() response: Response,
  ) {
    this.admin(authorization);
    if (!['csv', 'pdf'].includes(format)) throw new BadRequestException('Report format must be csv or pdf');
    const report = await this.buildReport(type, programmeId, from, to);
    const filename = `admin-${type}-${new Date().toISOString().slice(0, 10)}.${format}`;
    if (format === 'csv') return this.csvResponse(response, filename, [report.headers, ...report.rows]);
    response.setHeader('Content-Type', 'application/pdf');
    response.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    response.send(this.pdfBuffer(report.title, report.headers, report.rows));
  }

  @Delete('cycles/:id')
  async deactivateCycle(@Headers('authorization') authorization: string | undefined, @Param('id') id: string) {
    const actor = this.admin(authorization);
    return this.prisma.$transaction(async (tx) => {
      const cycle = await tx.allocationCycle.findUnique({ where: { id } });
      if (!cycle) throw new BadRequestException('Allocation cycle not found');
      const updated = await tx.allocationCycle.update({ where: { id }, data: { active: false } });
      await tx.auditLog.create({ data: { actorId: actor.sub, action: 'DEACTIVATE_CYCLE', entityType: 'AllocationCycle', entityId: id } });
      return updated;
    });
  }
}
