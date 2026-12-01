import { BadRequestException, Body, Controller, Get, Post, Headers, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { PrismaService } from '../prisma.service';
import * as bcrypt from 'bcrypt';
import { JwtService } from '@nestjs/jwt';
import { createHash } from 'crypto';
import { OAuth2Client } from 'google-auth-library';
import { createNotifications } from '../notification-preferences';
import { getJwtSecret, requireCredentials } from '../security';

@Controller()
export class AuthController {
  private jwt = new JwtService({ secret: getJwtSecret() });
  private google = new OAuth2Client();
  constructor(private prisma: PrismaService) {}

  private issueToken(user: { id: string; name: string; email: string; role: 'STUDENT' | 'FACULTY' | 'ADMIN' }) {
    return {
      accessToken: this.jwt.sign({ sub: user.id, role: user.role, email: user.email }, { expiresIn: '8h' }),
      user: { id: user.id, name: user.name, email: user.email, role: user.role },
    };
  }

  @Get('health')
  health() {
    return { status: 'ok', service: 'Student Project Allocation API' };
  }

  @Post('auth/admin/login')
  async adminLogin(@Body() body: { email: string; password: string }) {
    const credentials = requireCredentials(body);
    const user = await this.prisma.user.findUnique({ where: { email: credentials.email } });
    if (!user?.active || !user.passwordHash || !(await bcrypt.compare(credentials.password, user.passwordHash))) {
      throw new UnauthorizedException('Invalid credentials');
    }
    if (user.role !== 'ADMIN') throw new UnauthorizedException('Admin access required');
    return this.issueToken(user);
  }

  @Post('auth/faculty/login')
  async facultyLogin(@Body() body: { email: string; password: string }) {
    const credentials = requireCredentials(body);
    const user = await this.prisma.user.findUnique({ where: { email: credentials.email }, include: { faculty: true } });
    if (!user?.active || !user.passwordHash || !(await bcrypt.compare(credentials.password, user.passwordHash))) {
      throw new UnauthorizedException('Invalid credentials');
    }
    if (user.role !== 'FACULTY' || !user.faculty?.active) throw new UnauthorizedException('Faculty access required');
    return this.issueToken(user);
  }

  @Post('auth/faculty/accept-invitation')
  async acceptFacultyInvitation(@Body() body: { token: string; password: string }) {
    if (typeof body?.token !== 'string' || body.token.length < 32 || typeof body.password !== 'string' || body.password.length < 12 || body.password.length > 128) {
      throw new BadRequestException('Invitation token and a 12–128 character password are required');
    }
    const tokenHash = createHash('sha256').update(body.token).digest('hex');
    const passwordHash = await bcrypt.hash(body.password, 12);
    const user = await this.prisma.$transaction(async (tx) => {
      const invitation = await tx.invitation.findUnique({ where: { tokenHash } });
      if (!invitation || invitation.role !== 'FACULTY' || invitation.status !== 'PENDING' || invitation.expiresAt <= new Date()) {
        throw new UnauthorizedException('This faculty invitation is invalid, expired or already used');
      }
      const account = await tx.user.findUnique({ where: { email: invitation.email }, include: { faculty: true } });
      if (!account || account.role !== 'FACULTY' || !account.faculty) {
        throw new UnauthorizedException('The invited faculty account is no longer available');
      }
      await tx.user.update({ where: { id: account.id }, data: { passwordHash, active: true } });
      await tx.faculty.update({ where: { id: account.faculty.id }, data: { active: true } });
      await tx.invitation.update({ where: { id: invitation.id }, data: { status: 'ACCEPTED' } });
      await tx.auditLog.create({
        data: { actorId: account.id, action: 'ACCEPT_FACULTY_INVITATION', entityType: 'Invitation', entityId: invitation.id },
      });
      return { id: account.id, email: account.email, name: account.name, role: account.role as 'FACULTY' };
    });
    return this.issueToken(user);
  }

  @Post('auth/student/login')
  async studentLogin(@Body() body: { email: string; password: string }) {
    if (process.env.NODE_ENV === 'production') {
      throw new UnauthorizedException('Use university Google sign-in');
    }
    const credentials = requireCredentials(body);
    const user = await this.prisma.user.findUnique({ where: { email: credentials.email }, include: { student: true } });
    if (!user?.active || !user.passwordHash || !(await bcrypt.compare(credentials.password, user.passwordHash))) {
      throw new UnauthorizedException('Invalid credentials');
    }
    if (user.role !== 'STUDENT' || !user.student || user.student.verificationStatus !== 'VERIFIED') {
      throw new UnauthorizedException('Verified student access required');
    }
    return this.issueToken(user);
  }

  @Post('auth/student/google')
  async googleStudentLogin(@Body() body: { credential: string; rollNumber: string }) {
    const clientId = process.env.GOOGLE_CLIENT_ID?.trim();
    if (!clientId) throw new ServiceUnavailableException('Google student sign-in is not configured');
    if (typeof body?.credential !== 'string' || !body.credential || typeof body.rollNumber !== 'string' || !body.rollNumber.trim()) {
      throw new BadRequestException('Google credential and student roll number are required');
    }
    const rollNumber = body.rollNumber.trim().toUpperCase();

    let claims;
    try {
      const ticket = await this.google.verifyIdToken({ idToken: body.credential, audience: clientId });
      claims = ticket.getPayload();
    } catch {
      throw new UnauthorizedException('Google identity could not be verified');
    }
    const email = claims?.email?.trim().toLowerCase();
    const googleSub = claims?.sub;
    const allowedDomain = (process.env.GOOGLE_ALLOWED_DOMAIN || 'tezu.ac.in').trim().toLowerCase();
    if (!email || claims?.email_verified !== true || !googleSub || email.split('@').pop() !== allowedDomain) {
      throw new UnauthorizedException('Use a verified official university Google account');
    }

    const existingGoogleAccount = await this.prisma.user.findUnique({
      where: { googleSub },
      include: { student: true },
    });
    if (existingGoogleAccount) {
      if (existingGoogleAccount.role !== 'STUDENT' || existingGoogleAccount.student?.rollNumber !== rollNumber) {
        throw new UnauthorizedException('This Google account is not linked to the supplied student roll number');
      }
      if (!existingGoogleAccount.active || existingGoogleAccount.student.verificationStatus !== 'VERIFIED') {
        throw new UnauthorizedException('Student account is not active or verified');
      }
      return this.issueToken(existingGoogleAccount);
    }

    const student = await this.prisma.student.findUnique({
      where: { rollNumber },
      include: { user: true },
    });
    if (student && student.user.email.toLowerCase() === email && student.user.role === 'STUDENT' && student.verificationStatus === 'VERIFIED') {
      const linked = await this.prisma.user.update({
        where: { id: student.userId },
        data: { googleSub, active: true },
      });
      return this.issueToken(linked);
    }

    const request = await this.prisma.$transaction(async (tx) => {
      const current = await tx.studentVerificationRequest.findUnique({ where: { googleSub } });
      if (current?.status === 'REJECTED') {
        return current;
      }
      if (current) {
        return tx.studentVerificationRequest.update({
          where: { id: current.id },
          data: { email, name: claims?.name || email, rollNumber },
        });
      }
      const created = await tx.studentVerificationRequest.create({
        data: { googleSub, email, name: claims?.name || email, rollNumber },
      });
      await createNotifications(tx, 'studentVerification', (await tx.user.findMany({ where: { role: 'ADMIN', active: true }, select: { id: true } })).map((admin) => ({
          userId: admin.id,
          title: 'Student verification required',
          message: `Review the Google sign-in request for ${email} and roll number ${rollNumber}.`,
          type: 'STUDENT_VERIFICATION',
      })));
      await tx.auditLog.create({
        data: {
          action: 'STUDENT_VERIFICATION_REQUEST',
          entityType: 'StudentVerificationRequest',
          entityId: created.id,
          details: { email, rollNumber },
        },
      });
      return created;
    });
    return {
      verificationRequired: true,
      status: request.status,
      message: request.status === 'REJECTED'
        ? 'This verification request was rejected. Contact your department administrator.'
        : 'Your identity did not exactly match the verified student roster. An administrator must review your account before access is activated.',
    };
  }

  @Get('auth/me')
  async me(@Headers('authorization') authorization?: string) {
    if (!authorization?.startsWith('Bearer ')) throw new UnauthorizedException();
    try {
      const payload = this.jwt.verify(authorization.slice(7));
      const user = await this.prisma.user.findUnique({
        where: { id: payload.sub },
        select: {
          id: true,
          name: true,
          email: true,
          role: true,
          active: true,
          student: true,
          faculty: true,
        },
      });
      if (!user || !user.active || user.role !== payload.role) throw new UnauthorizedException();
      return { id: user.id, name: user.name, email: user.email, role: user.role, student: user.student, faculty: user.faculty };
    } catch {
      throw new UnauthorizedException();
    }
  }
}
