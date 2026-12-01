import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AuditService } from '../audit/audit.service';
import type { AuthMembership } from '../auth/auth.types';
import { highestRoleName } from '../auth/permissions';
import { mapPrismaError } from '../common/prisma-errors';
import { PrismaService } from '../prisma/prisma.service';
import { UpdateOrganisationDto } from './dto/update-organisation.dto';

const ENTITY_TYPE = 'organisation';

@Injectable()
export class OrganisationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async get(organisationId: string) {
    const org = await this.prisma.organisation.findUnique({
      where: { id: organisationId },
      select: {
        id: true,
        name: true,
        code: true,
        currency: true,
        managersCanSeeMargin: true,
        timersEnabled: true,
        dailyHoursCapEnabled: true,
        timesheetLockBefore: true,
      },
    });
    if (!org) {
      throw new NotFoundException('Organisation not found');
    }
    return {
      ...org,
      timesheetLockBefore: org.timesheetLockBefore
        ? org.timesheetLockBefore.toISOString().slice(0, 10)
        : null,
    };
  }

  /**
   * FIX 3 — owner/admin set organisation default currency (Settings).
   */
  async update(
    organisationId: string,
    membership: AuthMembership,
    dto: UpdateOrganisationDto,
  ) {
    const role = highestRoleName(membership.roles.map((r) => r.name));
    if (role !== 'owner' && role !== 'admin') {
      throw new ForbiddenException(
        'Only owners and admins can change organisation settings',
      );
    }

    const existing = await this.get(organisationId);

    try {
      const updated = await this.prisma.organisation.update({
        where: { id: organisationId },
        data: {
          ...(dto.currency !== undefined
            ? { currency: dto.currency.toUpperCase() }
            : {}),
          ...(dto.managersCanSeeMargin !== undefined
            ? { managersCanSeeMargin: dto.managersCanSeeMargin }
            : {}),
          ...(dto.timersEnabled !== undefined
            ? { timersEnabled: dto.timersEnabled }
            : {}),
          ...(dto.dailyHoursCapEnabled !== undefined
            ? { dailyHoursCapEnabled: dto.dailyHoursCapEnabled }
            : {}),
          ...(dto.timesheetLockBefore !== undefined
            ? {
                timesheetLockBefore:
                  dto.timesheetLockBefore === null ||
                  dto.timesheetLockBefore === ''
                    ? null
                    : new Date(`${dto.timesheetLockBefore.slice(0, 10)}T00:00:00.000Z`),
              }
            : {}),
        },
        select: {
          id: true,
          name: true,
          code: true,
          currency: true,
          managersCanSeeMargin: true,
          timersEnabled: true,
          dailyHoursCapEnabled: true,
          timesheetLockBefore: true,
        },
      });

      const response = {
        ...updated,
        timesheetLockBefore: updated.timesheetLockBefore
          ? updated.timesheetLockBefore.toISOString().slice(0, 10)
          : null,
      };

      await this.audit.writeAudit({
        organisationId,
        actorMembershipId: membership.id,
        entityType: ENTITY_TYPE,
        entityId: organisationId,
        action: 'update',
        oldValue: existing,
        newValue: response,
      });

      return response;
    } catch (error) {
      mapPrismaError(error);
    }
  }
}
