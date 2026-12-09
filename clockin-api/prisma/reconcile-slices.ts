/**
 * One-time clean-up of ghost approval slices and stuck periods.
 * Uses the same rules as the API (src/timesheets/reconcile-period.ts).
 *
 * Dry run (default — prints what would change, writes nothing):
 *   npx ts-node --compiler-options {"module":"CommonJS"} prisma/reconcile-slices.ts
 * Apply:
 *   npx ts-node --compiler-options {"module":"CommonJS"} prisma/reconcile-slices.ts --apply
 *
 * Remote databases require typing the host (or CONFIRM_REMOTE_DB=<host>).
 */
import { PrismaClient } from '@prisma/client';
import { confirmRemoteDatabase } from '../src/common/database-guard';
import {
  reconcileChanged,
  reconcilePeriod,
  type ReconcileReport,
} from '../src/timesheets/reconcile-period';

const prisma = new PrismaClient();
const apply = process.argv.includes('--apply');

class DryRunRollback extends Error {}

async function main() {
  await confirmRemoteDatabase('reconcile-slices');
  console.log(apply ? 'Mode: APPLY (changes will be written)' : 'Mode: dry run (no writes)');

  const periods = await prisma.timesheetPeriod.findMany({
    where: { status: { not: 'locked' }, slices: { some: {} } },
    select: {
      id: true,
      organisationId: true,
      periodStart: true,
      periodEnd: true,
      user: { select: { email: true } },
    },
    orderBy: { periodStart: 'asc' },
  });
  console.log(`Checking ${periods.length} period(s) with approval slices…`);

  const changed: Array<ReconcileReport & { label: string }> = [];
  for (const period of periods) {
    const result: { report?: ReconcileReport } = {};
    try {
      await prisma.$transaction(
        async (tx) => {
          result.report = await reconcilePeriod(
            tx,
            period.organisationId,
            period.id,
          );
          if (!apply) throw new DryRunRollback();
        },
        { timeout: 20000 },
      );
    } catch (error) {
      if (!(error instanceof DryRunRollback)) throw error;
    }
    if (result.report && reconcileChanged(result.report)) {
      const start = period.periodStart?.toISOString().slice(0, 10) ?? '?';
      const end = period.periodEnd?.toISOString().slice(0, 10) ?? '?';
      changed.push({
        ...result.report,
        label: `${period.user.email} ${start}${start === end ? '' : ` → ${end}`}`,
      });
    }
  }

  for (const row of changed) {
    console.log(`\n${row.label} (period ${row.periodId})`);
    for (const id of row.deletedSliceIds) {
      console.log(`  delete empty slice ${id}`);
    }
    for (const s of row.updatedSlices) {
      console.log(`  slice ${s.id}: ${s.from} → ${s.to}`);
    }
    if (row.period) {
      console.log(`  period: ${row.period.from} → ${row.period.to}`);
    }
  }

  const deleted = changed.reduce((n, r) => n + r.deletedSliceIds.length, 0);
  const updated = changed.reduce((n, r) => n + r.updatedSlices.length, 0);
  const periodFixes = changed.filter((r) => r.period).length;
  console.log(
    `\n${apply ? 'Applied' : 'Would apply'}: ${deleted} slice delete(s), ${updated} slice status change(s), ${periodFixes} period status change(s).`,
  );
  if (!apply && changed.length > 0) {
    console.log('Re-run with --apply to write these changes.');
  }
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
