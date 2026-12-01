import { PrismaClient, Role, VerificationStatus } from '@prisma/client';
import bcrypt from 'bcrypt';

const prisma = new PrismaClient();

async function main() {
  const passwordHash = await bcrypt.hash('Admin@123', 12);
  const admin = await prisma.user.upsert({
    where: { email: 'admin@tezu.ac.in' },
    update: {},
    create: { email: 'admin@tezu.ac.in', name: 'Department Administrator', role: Role.ADMIN, passwordHash, active: true },
  });
  await prisma.programme.createMany({
    skipDuplicates: true,
    data: [
      { code: 'BTECH', name: 'B.Tech' },
      { code: 'MTECH', name: 'M.Tech' },
      { code: 'MCA', name: 'MCA' },
    ],
  });

  const programmes = await prisma.programme.findMany();
  for (const programme of programmes) {
    await prisma.academicBatch.upsert({
      where: { programmeId_name: { programmeId: programme.id, name: '2023' } },
      update: {},
      create: { programmeId: programme.id, name: '2023', admissionYear: 2023 },
    });
  }

  const btech = programmes.find((item) => item.code === 'BTECH');
  const mtech = programmes.find((item) => item.code === 'MTECH');
  const mca = programmes.find((item) => item.code === 'MCA');
  const session = await prisma.academicSession.upsert({
    where: { name: '2026–2027' },
    update: {},
    create: { name: '2026–2027', startDate: new Date('2026-07-01'), endDate: new Date('2027-06-30') },
  });

  for (const programme of [btech, mtech, mca].filter((item): item is NonNullable<typeof item> => Boolean(item))) {
    const batch = await prisma.academicBatch.findUnique({ where: { programmeId_name: { programmeId: programme.id, name: '2023' } } });
    if (!batch) continue;
    await prisma.allocationCycle.upsert({
      where: { id: `${programme.code.toLowerCase()}-2026-cycle` },
      update: {},
      create: {
        id: `${programme.code.toLowerCase()}-2026-cycle`,
        name: `${programme.name} 2026 Allocation`,
        sessionId: session.id,
        programmeId: programme.id,
        batchId: batch.id,
        semester: programme.code === 'BTECH' ? 6 : 2,
        registrationOpen: new Date('2026-08-01'),
        registrationClose: new Date('2026-12-31'),
        allocationOpen: new Date('2026-11-01'),
        allocationClose: new Date('2027-02-28'),
      },
    });
  }

  const facultyPasswordHash = await bcrypt.hash('Faculty@123', 12);
  for (const [index, name] of ['A. Sharma', 'P. Baruah', 'R. Kalita'].entries()) {
    const email = `faculty${index + 1}@tezu.ac.in`;
    const user = await prisma.user.upsert({ where: { email }, update: { name, role: Role.FACULTY, passwordHash: facultyPasswordHash }, create: { email, name, role: Role.FACULTY, passwordHash: facultyPasswordHash } });
    await prisma.faculty.upsert({
      where: { facultyId: `TU-F-${String(index + 1).padStart(3, '0')}` },
      update: { name, active: true },
      create: { userId: user.id, facultyId: `TU-F-${String(index + 1).padStart(3, '0')}`, name, designation: 'Assistant Professor' },
    });
  }

  const facultyMembers = await prisma.faculty.findMany();
  const cycles = await prisma.allocationCycle.findMany();
  for (const cycle of cycles) {
    for (const faculty of facultyMembers) {
      await prisma.cycleFaculty.upsert({
        where: { cycleId_facultyId: { cycleId: cycle.id, facultyId: faculty.id } },
        update: { maxGroups: 8, eligible: true },
        create: { cycleId: cycle.id, facultyId: faculty.id, maxGroups: 8, eligible: true },
      });
    }

    const defaultMilestones = [
      ['Project Topic Submission', 'Submit the proposed project topic.', '2026-12-10'],
      ['Topic Approval', 'Faculty review and approval of the topic.', '2026-12-17'],
      ['Problem Statement Submission', 'Submit the project problem statement.', '2027-01-08'],
      ['Project Proposal Submission', 'Submit the project proposal.', '2027-01-25'],
      ['Proposal Evaluation', 'Faculty evaluation of the proposal.', '2027-02-05'],
      ['Midterm Progress Review', 'Present the midterm project progress.', '2027-03-05'],
      ['Implementation Progress', 'Submit implementation progress evidence.', '2027-04-02'],
      ['Final Report Submission', 'Submit the final project report.', '2027-05-01'],
      ['Final Evaluation', 'Complete the final project evaluation.', '2027-05-20'],
      ['Project Completion', 'Complete all project activities.', '2027-05-31'],
    ] as const;
    for (const [index, [title, description, deadline]] of defaultMilestones.entries()) {
      await prisma.milestone.upsert({
        where: { cycleId_sequence: { cycleId: cycle.id, sequence: index + 1 } },
        update: {},
        create: { cycleId: cycle.id, title, description, sequence: index + 1, deadline: new Date(deadline) },
      });
    }
  }

  const studentPasswordHash = await bcrypt.hash('Student@123', 12);
  const studentEmail = 'student@tezu.ac.in';
  const studentUser = await prisma.user.upsert({
    where: { email: studentEmail },
    update: { name: 'Shubham Maurya', passwordHash: studentPasswordHash, role: Role.STUDENT },
    create: { email: studentEmail, name: 'Shubham Maurya', passwordHash: studentPasswordHash, role: Role.STUDENT },
  });
  const studentProgramme = btech;
  const studentBatch = studentProgramme
    ? await prisma.academicBatch.findUnique({ where: { programmeId_name: { programmeId: studentProgramme.id, name: '2023' } } })
    : null;
  if (studentProgramme && studentBatch) {
    await prisma.student.upsert({
      where: { rollNumber: 'CSB23066' },
      update: { userId: studentUser.id, programmeId: studentProgramme.id, batchId: studentBatch.id, semester: 6, cgpa: 8.5, admissionYear: 2023, verificationStatus: VerificationStatus.VERIFIED },
      create: { userId: studentUser.id, rollNumber: 'CSB23066', programmeId: studentProgramme.id, batchId: studentBatch.id, semester: 6, cgpa: 8.5, admissionYear: 2023, verificationStatus: VerificationStatus.VERIFIED },
    });
  }
  console.log(`Seed complete. Admin: ${admin.email} / Admin@123; student: ${studentEmail} / Student@123`);
}

main().finally(() => prisma.$disconnect());
