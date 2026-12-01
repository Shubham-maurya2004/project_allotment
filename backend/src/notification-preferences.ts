import type { Prisma } from '@prisma/client';

export type NotificationCategory =
  | 'studentVerification'
  | 'groupRegistration'
  | 'facultyAllocation'
  | 'milestoneUpdates'
  | 'meetingUpdates';

export async function createNotifications(
  tx: Prisma.TransactionClient,
  category: NotificationCategory,
  data: Prisma.NotificationCreateManyInput[],
) {
  const setting = await tx.systemSetting.findUnique({
    where: { key: 'notificationPreferences' },
    select: { value: true },
  });
  const preferences = setting?.value && typeof setting.value === 'object' && !Array.isArray(setting.value)
    ? setting.value as Prisma.JsonObject
    : undefined;
  if (preferences?.[category] === false) return;
  await tx.notification.createMany({ data });
}
