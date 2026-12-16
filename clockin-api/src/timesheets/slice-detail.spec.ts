import { NotFoundException } from '@nestjs/common';
import {
  loadSliceDetail,
  sliceMinutesKey,
  sumSliceMinutes,
} from './slice-detail';

describe('sliceMinutesKey', () => {
  it('includes null project as the string null', () => {
    const start = new Date('2026-01-01T00:00:00.000Z');
    const end = new Date('2026-01-07T00:00:00.000Z');
    expect(sliceMinutesKey('u1', null, start, end)).toBe(
      `u1|null|${start.toISOString()}|${end.toISOString()}`,
    );
  });
});

describe('sumSliceMinutes', () => {
  it('sums non-draft lines matching user, project and period', async () => {
    const start = new Date('2026-01-01T00:00:00.000Z');
    const end = new Date('2026-01-01T00:00:00.000Z');
    const prisma = {
      timeLine: {
        findMany: jest.fn().mockResolvedValue([
          {
            projectId: 'p1',
            durationMinutes: 60,
            timeEntry: { userId: 'u1', entryDate: start },
          },
          {
            projectId: 'p1',
            durationMinutes: 30,
            timeEntry: { userId: 'u1', entryDate: start },
          },
          {
            projectId: 'p2',
            durationMinutes: 90,
            timeEntry: { userId: 'u1', entryDate: start },
          },
        ]),
      },
      timesheetPeriodSlice: { findFirst: jest.fn() },
      approval: { findMany: jest.fn() },
    };

    const map = await sumSliceMinutes(prisma, 'org1', [
      {
        projectId: 'p1',
        timesheetPeriod: {
          userId: 'u1',
          periodStart: start,
          periodEnd: end,
        },
      },
    ]);

    expect(map.get(sliceMinutesKey('u1', 'p1', start, end))).toBe(90);
  });

  it('returns empty map when slices have no dates', async () => {
    const prisma = {
      timeLine: { findMany: jest.fn() },
      timesheetPeriodSlice: { findFirst: jest.fn() },
      approval: { findMany: jest.fn() },
    };
    const map = await sumSliceMinutes(prisma, 'org1', [
      {
        projectId: 'p1',
        timesheetPeriod: {
          userId: 'u1',
          periodStart: null,
          periodEnd: null,
        },
      },
    ]);
    expect(map.size).toBe(0);
    expect(prisma.timeLine.findMany).not.toHaveBeenCalled();
  });
});

describe('loadSliceDetail', () => {
  it('throws NotFound when the slice is missing', async () => {
    const prisma = {
      timeLine: { findMany: jest.fn() },
      timesheetPeriodSlice: { findFirst: jest.fn().mockResolvedValue(null) },
      approval: { findMany: jest.fn() },
    };
    await expect(
      loadSliceDetail(prisma, 'org1', 'missing'),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('returns lines and history newest-first', async () => {
    const start = new Date('2026-01-01T00:00:00.000Z');
    const end = new Date('2026-01-01T00:00:00.000Z');
    const prisma = {
      timesheetPeriodSlice: {
        findFirst: jest.fn().mockResolvedValue({
          id: 's1',
          projectId: 'p1',
          status: 'approved',
          project: {
            id: 'p1',
            name: 'Alpha',
            client: { id: 'c1', name: 'Acme' },
          },
          timesheetPeriod: {
            id: 'per1',
            userId: 'u1',
            periodStart: start,
            periodEnd: end,
            user: { id: 'u1', name: 'Sam', email: 'sam@ex.com' },
          },
        }),
      },
      timeLine: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'l1',
            description: 'Work',
            durationMinutes: 45,
            status: 'approved',
            task: { name: 'Task A' },
            ticket: null,
            timeEntry: { entryDate: start },
          },
        ]),
      },
      approval: {
        findMany: jest.fn().mockResolvedValue([
          {
            decision: 'approved',
            reason: null,
            decidedAt: new Date('2026-01-03T00:00:00.000Z'),
            approver: { user: { name: 'Boss', email: 'boss@ex.com' } },
          },
          {
            decision: 'rejected',
            reason: 'fix first',
            decidedAt: new Date('2026-01-02T00:00:00.000Z'),
            approver: { user: { name: 'Boss', email: 'boss@ex.com' } },
          },
        ]),
      },
    };

    const detail = await loadSliceDetail(prisma, 'org1', 's1');
    expect(detail.clientName).toBe('Acme');
    expect(detail.lines).toHaveLength(1);
    expect(detail.lines[0]!.minutes).toBe(45);
    expect(detail.history.map((h) => h.decision)).toEqual([
      'approved',
      'rejected',
    ]);
    expect(detail.history[1]!.reason).toBe('fix first');
  });
});
