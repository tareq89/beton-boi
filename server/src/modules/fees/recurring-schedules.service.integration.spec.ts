import { describe, it, expect, beforeAll, afterAll, afterEach, vi, onTestFinished } from 'vitest';
import { DataSource } from 'typeorm';
import { BadRequestException } from '@nestjs/common';
import { RecurringSchedulesService } from './recurring-schedules.service';
import { AuditService } from '../audit/audit.service';
import { Enrollment } from '../students/entities/enrollment.entity';
import { createTestModule } from '@test/helpers/module.helper';
import { ALL_ENTITIES } from '@test/all-entities';
import {
  SEED_TENANT_ID,
  SEED_CLASS_1_ID,
  SEED_SECTION_1_ID,
  SEED_SECTION_2_ID,
  SEED_ACADEMIC_YEAR_ID,
  SEED_ADMIN_USER_ID,
} from '@test/constants';

/**
 * Integration tests for RecurringSchedulesService (16.7.1). Runs against a
 * real PostgreSQL database.
 */
describe('RecurringSchedulesService (integration)', () => {
  let dataSource: DataSource;
  let service: RecurringSchedulesService;

  const OTHER_TENANT_ID = '00000000-0000-4000-8000-000000006750';
  let studentSeq = 0;

  async function createStudent(
    overrides: {
      class_section_id?: string;
      enrollment_status?: string;
      tenant_id?: string;
    } = {},
  ): Promise<string> {
    studentSeq += 1;
    const res = await dataSource.query(
      `INSERT INTO students (id, full_name, registration_number, roll_number, class_section_id, tenant_id, date_of_birth, preferred_communication, enrollment_status, created_at, updated_at)
       VALUES (DEFAULT, $1, $2, $3, $4, $5, $6, $7, $8, NOW(), NOW())
       RETURNING id`,
      [
        `Schedule Student ${studentSeq}`,
        `REG-SCHED-${String(studentSeq).padStart(4, '0')}`,
        studentSeq,
        overrides.class_section_id === undefined ? SEED_SECTION_1_ID : overrides.class_section_id,
        overrides.tenant_id ?? SEED_TENANT_ID,
        '2015-01-01',
        'SMS',
        overrides.enrollment_status ?? 'ACTIVE',
      ],
    );
    return res[0].id as string;
  }

  async function createFeeStructure(
    overrides: {
      name?: string;
      fee_type?: string;
      academic_year_id?: string;
      tenant_id?: string;
    } = {},
  ): Promise<string> {
    const res = await dataSource.query(
      `INSERT INTO fee_structures (id, fee_type, name, amount, academic_year_id, tenant_id, created_at, updated_at)
       VALUES (DEFAULT, $1, $2, 1000, $3, $4, NOW(), NOW())
       RETURNING id`,
      [
        overrides.fee_type ?? 'MONTHLY_TUITION',
        overrides.name ?? 'Tuition',
        overrides.academic_year_id ?? SEED_ACADEMIC_YEAR_ID,
        overrides.tenant_id ?? SEED_TENANT_ID,
      ],
    );
    return res[0].id as string;
  }

  beforeAll(async () => {
    const moduleRef = await createTestModule(ALL_ENTITIES, [
      RecurringSchedulesService,
      AuditService,
    ]);
    dataSource = moduleRef.get(DataSource);
    service = moduleRef.get(RecurringSchedulesService);

    await dataSource.query(
      `INSERT INTO schools (id, name, slug, created_at, updated_at)
       VALUES ($1, 'Recurring Schedules Test School B', 'recurring-schedules-test-school-b', NOW(), NOW())
       ON CONFLICT DO NOTHING`,
      [OTHER_TENANT_ID],
    );
  }, 60000);

  afterAll(async () => {
    await dataSource.destroy();
  });

  describe('audience resolution', () => {
    it('honours class/section, active status, and exclusions', async () => {
      const structureId = await createFeeStructure({ name: `Tuition ${Date.now()}` });
      const matchingStudent = await createStudent({ class_section_id: SEED_SECTION_1_ID });
      const excludedStudent = await createStudent({ class_section_id: SEED_SECTION_1_ID });
      const inactiveStudent = await createStudent({
        class_section_id: SEED_SECTION_1_ID,
        enrollment_status: 'INACTIVE',
      });
      // A different section — should never match this schedule's audience.
      await createStudent({ class_section_id: SEED_SECTION_2_ID });

      const schedule = await service.create(
        {
          academic_year_id: SEED_ACADEMIC_YEAR_ID,
          name: 'Section A Monthly Tuition',
          audience: { section_id: SEED_SECTION_1_ID, enrollment_status: 'ACTIVE' },
          rule: { kind: 'MONTHLY', day_of_month: 1 },
          fee_structure_ids: [structureId],
          starts_on: '2026-01-01',
        } as any,
        SEED_TENANT_ID,
        SEED_ADMIN_USER_ID,
      );

      await service.addExclusion(
        schedule.id,
        { student_id: excludedStudent, reason: 'Sponsored' },
        SEED_TENANT_ID,
        SEED_ADMIN_USER_ID,
      );

      const preview = await service.preview(schedule.id, SEED_TENANT_ID);
      const ids = preview.students.map((s) => s.id);

      expect(ids).toContain(matchingStudent);
      expect(ids).not.toContain(excludedStudent);
      expect(ids).not.toContain(inactiveStudent);
    });
  });

  describe('ends_on validation', () => {
    it('rejects an ends_on beyond the academic year end date with 400', async () => {
      const structureId = await createFeeStructure({ name: `Tuition ${Date.now()}` });

      await expect(
        service.create(
          {
            academic_year_id: SEED_ACADEMIC_YEAR_ID,
            name: 'Past-year-end schedule',
            audience: { enrollment_status: 'ACTIVE' },
            rule: { kind: 'MONTHLY', day_of_month: 1 },
            fee_structure_ids: [structureId],
            starts_on: '2026-01-01',
            ends_on: '2027-01-31',
          } as any,
          SEED_TENANT_ID,
          SEED_ADMIN_USER_ID,
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('rejects a class that does not belong to the tenant/academic year with 400', async () => {
      const structureId = await createFeeStructure({ name: `Tuition ${Date.now()}` });

      await expect(
        service.create(
          {
            academic_year_id: SEED_ACADEMIC_YEAR_ID,
            name: 'Bad class schedule',
            audience: {
              class_id: '00000000-0000-4000-8000-000000000999',
              enrollment_status: 'ACTIVE',
            },
            rule: { kind: 'MONTHLY', day_of_month: 1 },
            fee_structure_ids: [structureId],
            starts_on: '2026-01-01',
          } as any,
          SEED_TENANT_ID,
          SEED_ADMIN_USER_ID,
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('rejects duplicate fee_structure_ids with a clean 400, not an unhandled unique-constraint error', async () => {
      const structureId = await createFeeStructure({ name: `Dup Tuition ${Date.now()}` });

      await expect(
        service.create(
          {
            academic_year_id: SEED_ACADEMIC_YEAR_ID,
            name: 'Duplicate structure ids schedule',
            audience: { enrollment_status: 'ACTIVE' },
            rule: { kind: 'MONTHLY', day_of_month: 1 },
            fee_structure_ids: [structureId, structureId],
            starts_on: '2026-01-01',
          } as any,
          SEED_TENANT_ID,
          SEED_ADMIN_USER_ID,
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('rejects a starts_on after ends_on with 400 on create', async () => {
      const structureId = await createFeeStructure({ name: `Tuition ${Date.now()}` });

      await expect(
        service.create(
          {
            academic_year_id: SEED_ACADEMIC_YEAR_ID,
            name: 'Backwards date range schedule',
            audience: { enrollment_status: 'ACTIVE' },
            rule: { kind: 'MONTHLY', day_of_month: 1 },
            fee_structure_ids: [structureId],
            starts_on: '2026-06-01',
            ends_on: '2026-01-01',
          } as any,
          SEED_TENANT_ID,
          SEED_ADMIN_USER_ID,
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('rejects a starts_on after ends_on with 400 on update', async () => {
      const structureId = await createFeeStructure({ name: `Tuition ${Date.now()}` });
      const created = await service.create(
        {
          academic_year_id: SEED_ACADEMIC_YEAR_ID,
          name: 'Schedule to push backwards',
          audience: { enrollment_status: 'ACTIVE' },
          rule: { kind: 'MONTHLY', day_of_month: 1 },
          fee_structure_ids: [structureId],
          starts_on: '2026-01-01',
          ends_on: '2026-06-01',
        } as any,
        SEED_TENANT_ID,
        SEED_ADMIN_USER_ID,
      );

      await expect(
        service.update(
          created.id,
          { starts_on: '2026-12-01' } as any,
          SEED_TENANT_ID,
          SEED_ADMIN_USER_ID,
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('rejects a starts_on before the academic year start date with 400 on create', async () => {
      const structureId = await createFeeStructure({ name: `Tuition ${Date.now()}` });
      const [{ start_date }] = await dataSource.query(
        `SELECT start_date::text FROM academic_years WHERE id = $1`,
        [SEED_ACADEMIC_YEAR_ID],
      );
      const beforeYearStart = new Date(start_date);
      beforeYearStart.setUTCDate(beforeYearStart.getUTCDate() - 1);

      await expect(
        service.create(
          {
            academic_year_id: SEED_ACADEMIC_YEAR_ID,
            name: 'Pre-year-start schedule',
            audience: { enrollment_status: 'ACTIVE' },
            rule: { kind: 'MONTHLY', day_of_month: 1 },
            fee_structure_ids: [structureId],
            starts_on: beforeYearStart.toISOString().slice(0, 10),
          } as any,
          SEED_TENANT_ID,
          SEED_ADMIN_USER_ID,
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('rejects a starts_on before the academic year start date with 400 on update', async () => {
      const structureId = await createFeeStructure({ name: `Tuition ${Date.now()}` });
      const [{ start_date }] = await dataSource.query(
        `SELECT start_date::text FROM academic_years WHERE id = $1`,
        [SEED_ACADEMIC_YEAR_ID],
      );
      const beforeYearStart = new Date(start_date);
      beforeYearStart.setUTCDate(beforeYearStart.getUTCDate() - 1);

      const created = await service.create(
        {
          academic_year_id: SEED_ACADEMIC_YEAR_ID,
          name: 'Schedule to push before year start',
          audience: { enrollment_status: 'ACTIVE' },
          rule: { kind: 'MONTHLY', day_of_month: 1 },
          fee_structure_ids: [structureId],
          starts_on: new Date(start_date).toISOString().slice(0, 10),
          ends_on: '2026-12-31',
        } as any,
        SEED_TENANT_ID,
        SEED_ADMIN_USER_ID,
      );

      await expect(
        service.update(
          created.id,
          { starts_on: beforeYearStart.toISOString().slice(0, 10) } as any,
          SEED_TENANT_ID,
          SEED_ADMIN_USER_ID,
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  describe('clone', () => {
    it('maps structures by (name, fee_type) and reports unmatched ones', async () => {
      const matchedName = `Clone Tuition ${Date.now()}`;
      const unmatchedName = `Clone Transport ${Date.now()}`;
      const sourceMatched = await createFeeStructure({
        name: matchedName,
        fee_type: 'MONTHLY_TUITION',
      });
      const sourceUnmatched = await createFeeStructure({
        name: unmatchedName,
        fee_type: 'TRANSPORT_FEE',
      });

      // Target academic year, with only the matching structure re-created.
      const targetYearId = '00000000-0000-4000-8000-000000006751';
      await dataSource.query(
        `INSERT INTO academic_years (id, name, start_date, end_date, is_current, tenant_id, created_at, updated_at)
         VALUES ($1, '2027-2028', '2027-01-01', '2027-12-31', false, $2, NOW(), NOW())
         ON CONFLICT DO NOTHING`,
        [targetYearId, SEED_TENANT_ID],
      );
      await createFeeStructure({
        name: matchedName,
        fee_type: 'MONTHLY_TUITION',
        academic_year_id: targetYearId,
      });

      const source = await service.create(
        {
          academic_year_id: SEED_ACADEMIC_YEAR_ID,
          name: 'Clone source schedule',
          audience: { enrollment_status: 'ACTIVE' },
          rule: { kind: 'MONTHLY', day_of_month: 5 },
          fee_structure_ids: [sourceMatched, sourceUnmatched],
          starts_on: '2026-01-01',
        } as any,
        SEED_TENANT_ID,
        SEED_ADMIN_USER_ID,
      );

      const result = await service.clone(
        source.id,
        { academic_year_id: targetYearId } as any,
        SEED_TENANT_ID,
        SEED_ADMIN_USER_ID,
      );

      expect(result.unmatched_structure_names).toEqual([unmatchedName]);
      expect(result.schedule.fee_structure_ids).toHaveLength(1);
      expect(result.schedule.academic_year_id).toBe(targetYearId);
      expect(result.schedule.starts_on).toBe('2027-01-01');
    });

    it('copies exclusions to the clone', async () => {
      const structureId = await createFeeStructure({ name: `Clone Excl Tuition ${Date.now()}` });
      const excludedStudent = await createStudent();

      const targetYearId = '00000000-0000-4000-8000-000000006752';
      await dataSource.query(
        `INSERT INTO academic_years (id, name, start_date, end_date, is_current, tenant_id, created_at, updated_at)
         VALUES ($1, '2027-2028b', '2027-01-01', '2027-12-31', false, $2, NOW(), NOW())
         ON CONFLICT DO NOTHING`,
        [targetYearId, SEED_TENANT_ID],
      );

      const source = await service.create(
        {
          academic_year_id: SEED_ACADEMIC_YEAR_ID,
          name: 'Clone-with-exclusion source',
          audience: { enrollment_status: 'ACTIVE' },
          rule: { kind: 'MONTHLY', day_of_month: 5 },
          fee_structure_ids: [structureId],
          starts_on: '2026-01-01',
        } as any,
        SEED_TENANT_ID,
        SEED_ADMIN_USER_ID,
      );
      await service.addExclusion(
        source.id,
        { student_id: excludedStudent, reason: 'Sponsored' },
        SEED_TENANT_ID,
        SEED_ADMIN_USER_ID,
      );

      const result = await service.clone(
        source.id,
        { academic_year_id: targetYearId } as any,
        SEED_TENANT_ID,
        SEED_ADMIN_USER_ID,
      );

      // findForStudent's date-window filter would hide a next-year clone
      // before its window opens, so verify the copied row directly rather
      // than through that read path.
      const [row] = await dataSource.query(
        `SELECT student_id, reason FROM recurring_schedule_exclusions WHERE schedule_id = $1`,
        [result.schedule.id],
      );
      expect(row.student_id).toBe(excludedStudent);
      expect(row.reason).toBe('Sponsored');
    });

    it('rejects cloning a schedule into its own academic year', async () => {
      const structureId = await createFeeStructure({ name: `Same-year Tuition ${Date.now()}` });
      const source = await service.create(
        {
          academic_year_id: SEED_ACADEMIC_YEAR_ID,
          name: 'Same-year clone source',
          audience: { enrollment_status: 'ACTIVE' },
          rule: { kind: 'MONTHLY', day_of_month: 5 },
          fee_structure_ids: [structureId],
          starts_on: '2026-01-01',
        } as any,
        SEED_TENANT_ID,
        SEED_ADMIN_USER_ID,
      );

      await expect(
        service.clone(
          source.id,
          { academic_year_id: SEED_ACADEMIC_YEAR_ID } as any,
          SEED_TENANT_ID,
          SEED_ADMIN_USER_ID,
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('remaps a class/section audience by name into the target year, reporting a miss instead of guessing', async () => {
      const structureId = await createFeeStructure({
        name: `Class-scoped clone Tuition ${Date.now()}`,
      });
      const targetYearId = '00000000-0000-4000-8000-000000006753';
      await dataSource.query(
        `INSERT INTO academic_years (id, name, start_date, end_date, is_current, tenant_id, created_at, updated_at)
         VALUES ($1, '2027-2028c', '2027-01-01', '2027-12-31', false, $2, NOW(), NOW())
         ON CONFLICT DO NOTHING`,
        [targetYearId, SEED_TENANT_ID],
      );
      // No same-named class exists in targetYearId, so the section can't
      // be remapped by name — clone() should report it, not throw or
      // silently keep the source year's (now meaningless) section id.

      const source = await service.create(
        {
          academic_year_id: SEED_ACADEMIC_YEAR_ID,
          name: 'Class-scoped clone source',
          audience: { section_id: SEED_SECTION_1_ID, enrollment_status: 'ACTIVE' },
          rule: { kind: 'MONTHLY', day_of_month: 5 },
          fee_structure_ids: [structureId],
          starts_on: '2026-01-01',
        } as any,
        SEED_TENANT_ID,
        SEED_ADMIN_USER_ID,
      );

      const result = await service.clone(
        source.id,
        { academic_year_id: targetYearId } as any,
        SEED_TENANT_ID,
        SEED_ADMIN_USER_ID,
      );

      expect(result.unmatched_audience_label).not.toBeNull();
      expect(result.schedule.audience).toEqual({ enrollment_status: 'ACTIVE' });
      // A failed remap must not silently widen to a school-wide, active
      // schedule — that would bill every student instead of the source's
      // narrow section. Land it inactive; unmatched_audience_label tells
      // the caller/UI why, so a human can fix the audience and flip it on.
      expect(result.schedule.is_active).toBe(false);
    });

    it('remaps a class/section audience by name when a same-named class exists in the target year', async () => {
      const structureId = await createFeeStructure({
        name: `Class-remap clone Tuition ${Date.now()}`,
      });
      const targetYearId = '00000000-0000-4000-8000-000000006754';
      await dataSource.query(
        `INSERT INTO academic_years (id, name, start_date, end_date, is_current, tenant_id, created_at, updated_at)
         VALUES ($1, '2027-2028d', '2027-01-01', '2027-12-31', false, $2, NOW(), NOW())
         ON CONFLICT DO NOTHING`,
        [targetYearId, SEED_TENANT_ID],
      );
      const [sourceSection] = await dataSource.query(
        `SELECT cs.section_name, c.id AS class_id, c.name AS class_name
         FROM class_sections cs JOIN classes c ON c.id = cs.class_id
         WHERE cs.id = $1`,
        [SEED_SECTION_1_ID],
      );
      const [targetClass] = await dataSource.query(
        `INSERT INTO classes (id, name, academic_year_id, tenant_id, created_at, updated_at)
         VALUES (DEFAULT, $1, $2, $3, NOW(), NOW())
         RETURNING id`,
        [sourceSection.class_name, targetYearId, SEED_TENANT_ID],
      );
      const [targetSection] = await dataSource.query(
        `INSERT INTO class_sections (id, class_id, section_name, tenant_id, created_at, updated_at)
         VALUES (DEFAULT, $1, $2, $3, NOW(), NOW())
         RETURNING id`,
        [targetClass.id, sourceSection.section_name, SEED_TENANT_ID],
      );

      const source = await service.create(
        {
          academic_year_id: SEED_ACADEMIC_YEAR_ID,
          name: 'Class-remap clone source',
          audience: { section_id: SEED_SECTION_1_ID, enrollment_status: 'ACTIVE' },
          rule: { kind: 'MONTHLY', day_of_month: 5 },
          fee_structure_ids: [structureId],
          starts_on: '2026-01-01',
        } as any,
        SEED_TENANT_ID,
        SEED_ADMIN_USER_ID,
      );

      const result = await service.clone(
        source.id,
        { academic_year_id: targetYearId } as any,
        SEED_TENANT_ID,
        SEED_ADMIN_USER_ID,
      );

      expect(result.unmatched_audience_label).toBeNull();
      expect(result.schedule.audience).toEqual({
        class_id: targetClass.id,
        section_id: targetSection.id,
        enrollment_status: 'ACTIVE',
      });
    });
  });

  describe('findForStudent', () => {
    it("returns schedules matching the student's audience and flags excluded ones", async () => {
      const structureId = await createFeeStructure({ name: `Student Read Tuition ${Date.now()}` });
      const matchingStudent = await createStudent({ class_section_id: SEED_SECTION_1_ID });

      const schedule = await service.create(
        {
          academic_year_id: SEED_ACADEMIC_YEAR_ID,
          name: 'Student-read schedule',
          audience: { section_id: SEED_SECTION_1_ID, enrollment_status: 'ACTIVE' },
          rule: { kind: 'MONTHLY', day_of_month: 5 },
          fee_structure_ids: [structureId],
          starts_on: '2026-01-01',
        } as any,
        SEED_TENANT_ID,
        SEED_ADMIN_USER_ID,
      );

      const results = await service.findForStudent(matchingStudent, SEED_TENANT_ID);
      const entry = results.find((s) => s.id === schedule.id);
      expect(entry).toBeDefined();
      expect(entry?.excluded).toBe(false);

      await service.addExclusion(
        schedule.id,
        { student_id: matchingStudent, reason: 'Sponsored' },
        SEED_TENANT_ID,
        SEED_ADMIN_USER_ID,
      );
      const afterExclusion = await service.findForStudent(matchingStudent, SEED_TENANT_ID);
      expect(afterExclusion.find((s) => s.id === schedule.id)?.excluded).toBe(true);
    });

    it('excludes schedules whose window has already ended', async () => {
      const structureId = await createFeeStructure({ name: `Expired Tuition ${Date.now()}` });
      const student = await createStudent({ class_section_id: SEED_SECTION_1_ID });

      const schedule = await service.create(
        {
          academic_year_id: SEED_ACADEMIC_YEAR_ID,
          name: 'Expired schedule',
          audience: { section_id: SEED_SECTION_1_ID, enrollment_status: 'ACTIVE' },
          rule: { kind: 'MONTHLY', day_of_month: 5 },
          fee_structure_ids: [structureId],
          starts_on: '2026-01-01',
          ends_on: '2026-03-01',
        } as any,
        SEED_TENANT_ID,
        SEED_ADMIN_USER_ID,
      );

      const results = await service.findForStudent(student, SEED_TENANT_ID);
      expect(results.find((s) => s.id === schedule.id)).toBeUndefined();
    });
  });

  describe('[#2714] promoted student, old-year ACTIVE enrollment', () => {
    it('preview and findForStudent include the student the scheduler bills', async () => {
      const structureId = await createFeeStructure({ name: `Promoted Tuition ${Date.now()}` });
      const student = await createStudent({ class_section_id: SEED_SECTION_1_ID });
      await dataSource.getRepository(Enrollment).save({
        student_id: student,
        class_id: SEED_CLASS_1_ID,
        section_id: SEED_SECTION_1_ID,
        academic_year_id: SEED_ACADEMIC_YEAR_ID,
        tenant_id: SEED_TENANT_ID,
        enrollment_status: 'ACTIVE',
      } as any);
      const schedule = await service.create(
        {
          academic_year_id: SEED_ACADEMIC_YEAR_ID,
          name: 'Old-year class schedule',
          audience: { section_id: SEED_SECTION_1_ID, enrollment_status: 'ACTIVE' },
          rule: { kind: 'MONTHLY', day_of_month: 5 },
          fee_structure_ids: [structureId],
          starts_on: '2026-01-01',
        } as any,
        SEED_TENANT_ID,
        SEED_ADMIN_USER_ID,
      );
      // Promotion moves only students.class_section_id.
      await dataSource.query(`UPDATE students SET class_section_id = $1 WHERE id = $2`, [
        SEED_SECTION_2_ID,
        student,
      ]);

      const preview = await service.preview(schedule.id, SEED_TENANT_ID);
      expect(preview.students.map((s) => s.id)).toContain(student);
      const list = await service.findForStudent(student, SEED_TENANT_ID);
      expect(list.find((s) => s.id === schedule.id)).toBeDefined();
    });
  });

  describe('[16.8.2] findForStudentFamily', () => {
    it('returns the allow-listed shape with the billed fees and a next period', async () => {
      // The seed academic year is fixed, so the clock is too: past its end there is no next period.
      vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-06-15T06:00:00Z') });
      onTestFinished(() => void vi.useRealTimers());
      const structureId = await createFeeStructure({
        name: `Family-view Tuition ${Date.now()}`,
      });
      const student = await createStudent({ class_section_id: SEED_SECTION_1_ID });

      const schedule = await service.create(
        {
          academic_year_id: SEED_ACADEMIC_YEAR_ID,
          name: `Family-view schedule ${Date.now()}`,
          audience: { section_id: SEED_SECTION_1_ID, enrollment_status: 'ACTIVE' },
          rule: { kind: 'MONTHLY', day_of_month: 5 },
          fee_structure_ids: [structureId],
          starts_on: '2026-01-01',
        } as any,
        SEED_TENANT_ID,
        SEED_ADMIN_USER_ID,
      );

      const results = await service.findForStudentFamily(student, SEED_TENANT_ID);
      const entry = results.find((s) => s.name === schedule.name);

      expect(entry).toBeDefined();
      expect(Object.keys(entry!).sort()).toEqual(
        ['name', 'fees', 'rule_label', 'next_period'].sort(),
      );
      expect(entry!.fees).toEqual([
        { name: expect.stringContaining('Family-view Tuition'), amount: 1000 },
      ]);
      expect(entry!.rule_label).toBe('Monthly on day 5');
      // A MONTHLY rule always fires within the next 31 days, and the window
      // here is wide open, so a next period must always resolve.
      expect(entry!.next_period).toMatch(/^\d{4}-\d{2}-01$/);
    });

    it('drops a schedule this student is excluded from, rather than flagging it', async () => {
      const structureId = await createFeeStructure({ name: `Excluded Tuition ${Date.now()}` });
      const student = await createStudent({ class_section_id: SEED_SECTION_1_ID });

      const schedule = await service.create(
        {
          academic_year_id: SEED_ACADEMIC_YEAR_ID,
          name: `Family-excluded schedule ${Date.now()}`,
          audience: { section_id: SEED_SECTION_1_ID, enrollment_status: 'ACTIVE' },
          rule: { kind: 'MONTHLY', day_of_month: 5 },
          fee_structure_ids: [structureId],
          starts_on: '2026-01-01',
        } as any,
        SEED_TENANT_ID,
        SEED_ADMIN_USER_ID,
      );
      await service.addExclusion(
        schedule.id,
        { student_id: student, reason: 'Sponsored' },
        SEED_TENANT_ID,
        SEED_ADMIN_USER_ID,
      );

      // Staff still see it, flagged. The family must not: "the school
      // carved your child out of this fee" is a staff-side decision, and
      // the exclusion `reason` is staff free text.
      const staffView = await service.findForStudent(student, SEED_TENANT_ID);
      expect(staffView.find((s) => s.id === schedule.id)?.excluded).toBe(true);

      const familyView = await service.findForStudentFamily(student, SEED_TENANT_ID);
      expect(familyView.find((s) => s.name === schedule.name)).toBeUndefined();
      expect(JSON.stringify(familyView)).not.toContain('Sponsored');
    });
  });

  describe('findOne / update — exclusions read-back', () => {
    it('includes the exclusion list on findOne, but not on findAll list rows', async () => {
      const structureId = await createFeeStructure({ name: `Tuition ${Date.now()}` });
      const student = await createStudent({ class_section_id: SEED_SECTION_1_ID });

      const schedule = await service.create(
        {
          academic_year_id: SEED_ACADEMIC_YEAR_ID,
          name: `Exclusion read-back schedule ${Date.now()}`,
          audience: { section_id: SEED_SECTION_1_ID, enrollment_status: 'ACTIVE' },
          rule: { kind: 'MONTHLY', day_of_month: 1 },
          fee_structure_ids: [structureId],
          starts_on: '2026-01-01',
        } as any,
        SEED_TENANT_ID,
        SEED_ADMIN_USER_ID,
      );

      await service.addExclusion(
        schedule.id,
        { student_id: student, reason: 'Sibling discount' },
        SEED_TENANT_ID,
        SEED_ADMIN_USER_ID,
      );

      const detail = await service.findOne(schedule.id, SEED_TENANT_ID);
      expect(detail.exclusions).toEqual([
        expect.objectContaining({
          student_id: student,
          reason: 'Sibling discount',
        }),
      ]);
      expect(detail.exclusions?.[0].student_name).toBeTruthy();

      const list = await service.findAll({}, SEED_TENANT_ID);
      const listRow = list.find((s) => s.id === schedule.id);
      expect(listRow?.exclusions).toBeUndefined();
    });

    it('still includes the exclusion list after an update, via the same findOne path', async () => {
      const structureId = await createFeeStructure({ name: `Tuition ${Date.now()}` });
      const student = await createStudent({ class_section_id: SEED_SECTION_1_ID });

      const schedule = await service.create(
        {
          academic_year_id: SEED_ACADEMIC_YEAR_ID,
          name: `Update read-back schedule ${Date.now()}`,
          audience: { section_id: SEED_SECTION_1_ID, enrollment_status: 'ACTIVE' },
          rule: { kind: 'MONTHLY', day_of_month: 1 },
          fee_structure_ids: [structureId],
          starts_on: '2026-01-01',
        } as any,
        SEED_TENANT_ID,
        SEED_ADMIN_USER_ID,
      );
      await service.addExclusion(
        schedule.id,
        { student_id: student, reason: 'Sibling discount' },
        SEED_TENANT_ID,
        SEED_ADMIN_USER_ID,
      );

      const updated = await service.update(
        schedule.id,
        { name: 'Renamed schedule' } as any,
        SEED_TENANT_ID,
        SEED_ADMIN_USER_ID,
      );

      expect(updated.exclusions).toHaveLength(1);
    });
  });

  describe('closed year [69.3.03]', () => {
    const closedCode = { response: { details: { code: 'ACADEMIC_YEAR_CLOSED' } } };
    const countSchedules = async (): Promise<number> =>
      Number((await dataSource.query(`SELECT count(*) FROM recurring_schedules`))[0].count);

    it('create, update, remove, addExclusion, removeExclusion and clone refuse (409) and change nothing', async () => {
      const structureId = await createFeeStructure({ name: `Closed Tuition ${Date.now()}` });
      const studentId = await createStudent();
      const body = {
        academic_year_id: SEED_ACADEMIC_YEAR_ID,
        name: 'Closed-year schedule',
        audience: { enrollment_status: 'ACTIVE' },
        rule: { kind: 'MONTHLY', day_of_month: 5 },
        fee_structure_ids: [structureId],
        starts_on: '2026-01-01',
      } as any;
      const schedule = await service.create(body, SEED_TENANT_ID, SEED_ADMIN_USER_ID);
      const closedTargetId = '00000000-0000-4000-8000-000000006761';
      await dataSource.query(
        `INSERT INTO academic_years (id, name, start_date, end_date, is_current, closed_at, tenant_id, created_at, updated_at)
         VALUES ($1, '2035-2036c', '2035-01-01', '2035-12-31', false, now(), $2, NOW(), NOW())
         ON CONFLICT DO NOTHING`,
        [closedTargetId, SEED_TENANT_ID],
      );
      await dataSource.query(
        `UPDATE academic_years SET closed_at = now(), is_current = false WHERE id = $1`,
        [SEED_ACADEMIC_YEAR_ID],
      );
      const before = await countSchedules();
      try {
        await expect(
          service.create({ ...body, name: 'Another' }, SEED_TENANT_ID, SEED_ADMIN_USER_ID),
        ).rejects.toMatchObject(closedCode);
        await expect(
          service.update(
            schedule.id,
            { name: 'Renamed' } as any,
            SEED_TENANT_ID,
            SEED_ADMIN_USER_ID,
          ),
        ).rejects.toMatchObject(closedCode);
        await expect(
          service.addExclusion(
            schedule.id,
            { student_id: studentId, reason: 'x' } as any,
            SEED_TENANT_ID,
            SEED_ADMIN_USER_ID,
          ),
        ).rejects.toMatchObject(closedCode);
        await expect(
          service.removeExclusion(schedule.id, studentId, SEED_TENANT_ID, SEED_ADMIN_USER_ID),
        ).rejects.toMatchObject(closedCode);
        await expect(
          service.clone(
            schedule.id,
            { academic_year_id: closedTargetId } as any,
            SEED_TENANT_ID,
            SEED_ADMIN_USER_ID,
          ),
        ).rejects.toMatchObject(closedCode);
        await expect(
          service.remove(schedule.id, SEED_TENANT_ID, SEED_ADMIN_USER_ID),
        ).rejects.toMatchObject(closedCode);
      } finally {
        await dataSource.query(`UPDATE academic_years SET closed_at = NULL`);
      }
      expect(await countSchedules()).toBe(before);
      const [row] = await dataSource.query(
        `SELECT name, deleted_at FROM recurring_schedules WHERE id = $1`,
        [schedule.id],
      );
      expect(row.name).toBe('Closed-year schedule');
      expect(row.deleted_at).toBeNull();
    });
  });

  describe('remove', () => {
    it('soft-deletes a schedule so it no longer resolves via findOne', async () => {
      const structureId = await createFeeStructure({ name: `Removable Tuition ${Date.now()}` });
      const schedule = await service.create(
        {
          academic_year_id: SEED_ACADEMIC_YEAR_ID,
          name: 'Removable schedule',
          audience: { enrollment_status: 'ACTIVE' },
          rule: { kind: 'MONTHLY', day_of_month: 5 },
          fee_structure_ids: [structureId],
          starts_on: '2026-01-01',
        } as any,
        SEED_TENANT_ID,
        SEED_ADMIN_USER_ID,
      );

      await service.remove(schedule.id, SEED_TENANT_ID, SEED_ADMIN_USER_ID);

      await expect(service.findOne(schedule.id, SEED_TENANT_ID)).rejects.toThrow();

      const [row] = await dataSource.query(
        `SELECT deleted_at FROM recurring_schedules WHERE id = $1`,
        [schedule.id],
      );
      expect(row.deleted_at).not.toBeNull();
    });
  });

  describe('tenant isolation', () => {
    it("does not let one tenant read another tenant's schedule", async () => {
      const structureId = await createFeeStructure({ name: `Tuition ${Date.now()}` });
      const schedule = await service.create(
        {
          academic_year_id: SEED_ACADEMIC_YEAR_ID,
          name: 'Tenant A schedule',
          audience: { enrollment_status: 'ACTIVE' },
          rule: { kind: 'MONTHLY', day_of_month: 1 },
          fee_structure_ids: [structureId],
          starts_on: '2026-01-01',
        } as any,
        SEED_TENANT_ID,
        SEED_ADMIN_USER_ID,
      );

      await expect(service.findOne(schedule.id, OTHER_TENANT_ID)).rejects.toThrow();
    });
  });

  // [8.10.7.3.08] "Fee generation status" widget: when does the next schedule fire?
  describe('[F-145] cadence change', () => {
    afterEach(() => vi.useRealTimers());

    // [#2713] `billed` = the fee_generations rows the schedule really produced;
    // `lastRunPeriod` = the marker the scheduler also writes for skipped periods.
    type Billed = { start: string; type: 'MONTH' | 'WEEK' };
    async function monthlySchedule(billed: Billed | null, lastRunPeriod?: string | null) {
      const structureId = await createFeeStructure({
        name: `Tuition ${Date.now()}-${Math.random()}`,
      });
      const created = await service.create(
        {
          academic_year_id: SEED_ACADEMIC_YEAR_ID,
          name: 'Cadence change',
          audience: { enrollment_status: 'ACTIVE' },
          rule: { kind: 'MONTHLY', day_of_month: 1 },
          fee_structure_ids: [structureId],
          starts_on: '2026-01-01',
        } as any,
        SEED_TENANT_ID,
        SEED_ADMIN_USER_ID,
      );
      if (billed) {
        await dataSource.query(
          `INSERT INTO fee_generations (id, tenant_id, academic_year_id, period_start, period_type, due_date, source, duplicate_strategy, notify_families, structures, student_count, generated_count, skipped_count, removed_count, recurring_schedule_id, created_at)
           VALUES (DEFAULT, $1, $2, $3, $4, $3, 'SCHEDULE', 'SKIP', false, '[]', 1, 1, 0, 0, $5, NOW())`,
          [SEED_TENANT_ID, SEED_ACADEMIC_YEAR_ID, billed.start, billed.type, created.id],
        );
      }
      await dataSource.query(`UPDATE recurring_schedules SET last_run_period = $1 WHERE id = $2`, [
        lastRunPeriod === undefined ? (billed?.start ?? null) : lastRunPeriod,
        created.id,
      ]);
      return created.id;
    }
    const lastRun = async (id: string) =>
      (
        await dataSource.query(
          `SELECT last_run_period::text AS p FROM recurring_schedules WHERE id = $1`,
          [id],
        )
      )[0].p;

    const lastRunAfterSwitch = async (
      from: 'MONTHLY' | 'WEEKLY',
      billed: Billed | null,
      lastRunPeriod?: string | null,
    ) => {
      const id = await monthlySchedule(billed, lastRunPeriod);
      if (from === 'WEEKLY') {
        await dataSource.query(`UPDATE recurring_schedules SET rule = $1 WHERE id = $2`, [
          JSON.stringify({ kind: 'WEEKLY', weekdays: [1] }),
          id,
        ]);
      }
      await service.update(
        id,
        {
          rule:
            from === 'MONTHLY'
              ? { kind: 'WEEKLY', weekdays: [1] }
              : { kind: 'MONTHLY', day_of_month: 1 },
        } as any,
        SEED_TENANT_ID,
        SEED_ADMIN_USER_ID,
      );
      return lastRun(id);
    };

    it('monthly -> weekly: covers every week that starts in the last billed month', async () => {
      // March 2026 ends on a Tuesday; its last Monday is 03-30.
      expect(await lastRunAfterSwitch('MONTHLY', { start: '2026-03-01', type: 'MONTH' })).toBe(
        '2026-03-30',
      );
    });

    it('weekly -> monthly: covers the month the last billed week starts in', async () => {
      expect(await lastRunAfterSwitch('WEEKLY', { start: '2026-03-02', type: 'WEEK' })).toBe(
        '2026-03-01',
      );
      // The week of 03-30 starts in March, so April still bills.
      expect(await lastRunAfterSwitch('WEEKLY', { start: '2026-03-30', type: 'WEEK' })).toBe(
        '2026-03-01',
      );
    });

    it('a skipped period (marker only, nothing billed) does not count as covered', async () => {
      // January skipped (outside the year) and recorded; nothing was ever billed.
      expect(await lastRunAfterSwitch('MONTHLY', null, '2026-01-01')).toBeNull();
    });

    it('double switch: weekly billed week 03-02, now monthly, switched back to weekly', async () => {
      // The monthly spell billed nothing and left a MONTH marker; coverage still comes from the WEEK row.
      const id = await monthlySchedule({ start: '2026-03-02', type: 'WEEK' }, '2026-03-01');
      await service.update(
        id,
        { rule: { kind: 'WEEKLY', weekdays: [1] } } as any,
        SEED_TENANT_ID,
        SEED_ADMIN_USER_ID,
      );
      expect(await lastRun(id)).toBe('2026-03-02');
    });

    it('leaves a never-run schedule alone', async () => {
      const id = await monthlySchedule(null);
      await service.update(
        id,
        { rule: { kind: 'WEEKLY', weekdays: [1] } } as any,
        SEED_TENANT_ID,
        SEED_ADMIN_USER_ID,
      );
      expect(await lastRun(id)).toBeNull();
    });
  });

  describe('nextScheduledRun', () => {
    async function insertSchedule(o: {
      tenant?: string;
      day?: number;
      endsOn?: string;
      startsOn?: string;
      active?: boolean;
      deleted?: boolean;
      lastRunPeriod?: string | null;
    }) {
      await dataSource.query(
        `INSERT INTO recurring_schedules (id, tenant_id, academic_year_id, name, audience, rule, period_type, due_days_after_period_start, starts_on, ends_on, notify_families, is_active, last_run_period, deleted_at, created_at, updated_at)
         VALUES (DEFAULT, $1, $2, 'next-run', '{"enrollment_status":"ACTIVE"}', $3, 'MONTH', 9, $4, $5, true, $6, $7, $8, NOW(), NOW())`,
        [
          o.tenant ?? SEED_TENANT_ID,
          SEED_ACADEMIC_YEAR_ID,
          JSON.stringify({ kind: 'MONTHLY', day_of_month: o.day ?? 1 }),
          o.startsOn ?? '2026-01-01',
          o.endsOn ?? '2027-12-31',
          o.active ?? true,
          o.lastRunPeriod ?? null,
          o.deleted ? new Date() : null,
        ],
      );
    }
    const clear = () => dataSource.query('DELETE FROM recurring_schedules');
    const TODAY = '2026-10-20';

    it('returns the earliest next run of active, non-deleted schedules', async () => {
      await clear();
      await insertSchedule({ day: 1 }); // 1 Nov
      await insertSchedule({ day: 15 }); // 15 Nov
      await insertSchedule({ day: 25, active: false }); // inactive: 25 Oct would win
      await insertSchedule({ day: 22, deleted: true }); // deleted: 22 Oct would win
      expect(await service.nextScheduledRun(SEED_TENANT_ID, TODAY)).toBe('2026-11-01');
      await clear();
    });

    it('skips a period that already ran, and a run that falls after ends_on', async () => {
      await clear();
      // day 25: would fire 25 Oct, but October already ran -> 25 Nov
      await insertSchedule({ day: 25, lastRunPeriod: '2026-10-01' });
      // day 1 ends 31 Oct: next run 1 Nov is after the window
      await insertSchedule({ day: 1, endsOn: '2026-10-31' });
      expect(await service.nextScheduledRun(SEED_TENANT_ID, TODAY)).toBe('2026-11-25');
      await clear();
    });

    it('a schedule that has not started yet fires no earlier than starts_on', async () => {
      await clear();
      await insertSchedule({ day: 1, startsOn: '2026-12-10' });
      expect(await service.nextScheduledRun(SEED_TENANT_ID, TODAY)).toBe('2027-01-01');
      await clear();
    });

    it('is null with no schedules, and ignores another tenant', async () => {
      await clear();
      expect(await service.nextScheduledRun(SEED_TENANT_ID, TODAY)).toBeNull();
      await insertSchedule({ tenant: OTHER_TENANT_ID, day: 21 });
      expect(await service.nextScheduledRun(SEED_TENANT_ID, TODAY)).toBeNull();
      await clear();
    });
  });
});
