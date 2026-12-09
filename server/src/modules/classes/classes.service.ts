import {
  Injectable,
  NotFoundException,
  ConflictException,
  BadRequestException,
} from '@nestjs/common';
import { assertYearOpen } from '../../common/utils/year-open.guard';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, IsNull, In, Not, type EntityManager } from 'typeorm';
import { Shift } from '../routines/entities/shift.entity';
import { shiftNotFound } from '../../common/filters/known-errors';
import { EnrollmentStatus, TeacherAssignmentType, AuditAction } from '@biddaloy/shared';
import { AcademicYear } from '../academics/entities/academic-year.entity';
import { Class } from '../academics/entities/class.entity';
import { ClassSection } from '../academics/entities/class-section.entity';
import { Teacher } from '../academics/entities/teacher.entity';
import { TeacherClassSection } from '../academics/entities/teacher-class-section.entity';
import { Subject } from '../academics/entities/subject.entity';
import { Student } from '../students/entities/student.entity';
import { Enrollment } from '../students/entities/enrollment.entity';
import {
  CreateClassDto,
  UpdateClassDto,
  QueryClassDto,
  CreateSectionDto,
  UpdateSectionDto,
  AssignTeacherDto,
} from './dto/classes.dto';
import { assertNoLiveDependents } from '../../common/utils/live-dependents';
import { dropClassSubjects } from '../academics/drop-class-subjects';
import { CalendarEventClass } from '../calendar/entities/calendar-event-class.entity';
import { CalendarEvent } from '../calendar/entities/calendar-event.entity';
import { AuditService } from '../audit/audit.service';
import { RequestContext } from '../../common/request-context.util';
import { SchoolSettingsReader } from '../schools/settings/school-settings-reader.service';
import { isUniqueViolationOn } from '../staff-profiles/staff-profiles.service';
import { attentionEvents } from '../attention/attention.constants';
import { emitRecheck } from '../attention/engine/attention-events';
import { assertInVocabulary } from '../schools/settings/organisation-vocabulary.util';

/** [8.11.2] — `SectionService.findAll`'s per-section enrolled count, so the
 * classes list's inline expansion can show it without an extra request per
 * section. Plain TS interface, same convention `AcademicYearStats` (8.11.1)
 * set: `classes.controller.ts` has no `@ApiResponse` decorations, so there
 * is nothing for a DTO class to generate into `schema.d.ts` anyway. */
export type ClassSectionWithCount = ClassSection & { enrolled_count: number };

/** [8.11.2] — `ClassService.findAll`'s per-class section/student totals,
 * computed server-side (two grouped queries, not N+1) so the classes
 * list's Sections/Students columns don't each need a client-side
 * `useClassSections(classId)` per row — that was 10 concurrent
 * `GET /classes/:id/sections` requests just to sum a page's worth of
 * rows. Same plain-TS-interface convention as `ClassSectionWithCount`
 * above. */
export type ClassWithCounts = Class & { section_count: number; student_count: number };

/**
 * Enrollment rows of live students for a class or section. A deleted
 * student's rows are kept (StudentService.remove only sets them INACTIVE),
 * so counting them would block the delete forever (review r1 #8).
 */
function countLiveEnrollments(
  repo: Repository<Enrollment>,
  column: 'class_id' | 'section_id',
  id: string,
  tenantId: string,
): Promise<number> {
  return repo
    .createQueryBuilder('e')
    .innerJoin(
      'students',
      'st',
      'st.id = e.student_id AND st.tenant_id = e.tenant_id AND st.deleted_at IS NULL',
    )
    .where(`e.${column} = :id`, { id })
    .andWhere('e.tenant_id = :tenantId', { tenantId })
    .getCount();
}

// One text for every reason a class delete is refused, no id in it (Rule 23); counts go in details.
const CLASS_IN_USE_MESSAGE =
  'This class is still used by other records. Remove or reassign them first.';

@Injectable()
export class ClassService {
  constructor(
    @InjectRepository(Class)
    private readonly repo: Repository<Class>,
    @InjectRepository(ClassSection)
    private readonly sectionRepo: Repository<ClassSection>,
    @InjectRepository(Student)
    private readonly studentRepo: Repository<Student>,
    @InjectRepository(Enrollment)
    private readonly enrollmentRepo: Repository<Enrollment>,
    private readonly auditService: AuditService,
    private readonly settingsReader: SchoolSettingsReader,
  ) {}

  /** [33.4.1] Read-only vocabulary lookup for the class/section forms and
   * list filters — gated by `ACADEMIC_STRUCTURE_READ` (same permission as
   * `findAll` below), not `SETTINGS_MANAGE`. The settings page's own GET
   * (`SchoolsController`'s `/schools/:id/settings`) is `SETTINGS_MANAGE`-
   * only, which ACCOUNTANT/EXECUTIVE/TEACHER never hold — those roles can
   * still see the classes/students list (`ACADEMIC_STRUCTURE_READ`), so
   * their shift/version filter chips need a route they're actually
   * allowed to call. */
  async organisationVocabulary(tenantId: string) {
    const vocabulary = await this.settingsReader.organisationVocabulary(tenantId);
    // Shift names come from the Shift table (Routines > Setup), not the settings list.
    const shifts = await this.repo.manager.getRepository(Shift).find({
      where: { tenant_id: tenantId, deleted_at: IsNull() },
      order: { sequence: 'ASC' },
    });
    return {
      ...vocabulary,
      shifts: shifts.map((x) => x.name),
      // Ids for the class form's selector, so it works with the Routines module off.
      shift_rows: shifts.map((x) => ({ id: x.id, name: x.name })),
    };
  }

  /** The tenant's own live Shift, or null when no id is sent (null clears). Unknown id is a fixed 400. */
  private async loadShift(
    manager: EntityManager,
    tenantId: string,
    shiftId: string | null | undefined,
  ): Promise<Shift | null> {
    if (!shiftId) return null;
    const shift = await manager
      .getRepository(Shift)
      .findOne({
        where: { id: shiftId, tenant_id: tenantId, deleted_at: IsNull() },
        // Shared lock until the class write commits: a concurrent rename waits (it takes FOR UPDATE).
        lock: { mode: 'pessimistic_read' },
      });
    if (!shift) throw shiftNotFound();
    return shift;
  }

  async create(
    dto: CreateClassDto,
    tenantId: string,
    userId: string | null = null,
    context: RequestContext = { ip: null, userAgent: null },
  ): Promise<Class> {
    return this.repo.manager.transaction(async (manager) => {
      // Inside the transaction, share-locked: a concurrent vocabulary removal waits (#929).
      const organisation = await this.settingsReader.organisationVocabularyLocked(
        tenantId,
        manager,
      );
      assertInVocabulary(dto.version, organisation.versions, 'version');
      // Share-lock the year: AcademicYearService.remove() holds FOR UPDATE and counts classes, so
      // a class cannot slip in under a year that is being deleted. Tenant-scoped, so another
      // school's year id is a 404 too (the FK alone only checks the id exists).
      const year = await manager.getRepository(AcademicYear).findOne({
        where: { id: dto.academic_year_id, tenant_id: tenantId, deleted_at: IsNull() },
        lock: { mode: 'pessimistic_read' },
      });
      if (!year) {
        throw new NotFoundException('Academic year not found');
      }
      await assertYearOpen(manager, tenantId, dto.academic_year_id); // [69.3.05] D4
      const shift = await this.loadShift(manager, tenantId, dto.shift_id);
      const repo = manager.getRepository(Class);
      const entity = repo.create({
        name: dto.name,
        numeric_grade: dto.numeric_grade,
        academic_year_id: dto.academic_year_id,
        shift_id: shift?.id ?? null,
        shift: shift?.name ?? null,
        version: dto.version ?? null,
        tenant_id: tenantId,
      });
      const saved = await repo.save(entity);

      await this.auditService.record(
        {
          action: AuditAction.CREATE,
          entity_type: 'Class',
          entity_id: saved.id,
          tenant_id: tenantId,
          performed_by_user_id: userId,
          ip_address: context.ip,
          user_agent: context.userAgent,
          old_values: null,
          new_values: {
            name: saved.name,
            numeric_grade: saved.numeric_grade,
            academic_year_id: saved.academic_year_id,
            shift_id: saved.shift_id,
            shift: saved.shift,
            version: saved.version,
          },
        },
        manager,
      );

      return saved;
    });
  }

  async findAll(
    query: QueryClassDto,
    tenantId: string,
  ): Promise<{
    data: ClassWithCounts[];
    total: number;
    page: number;
    limit: number;
    totalPages: number;
  }> {
    const page = query.page || 1;
    const limit = query.limit || 10;
    const skip = (page - 1) * limit;

    const where: any = { tenant_id: tenantId, deleted_at: IsNull() };
    if (query.academic_year_id) {
      where.academic_year_id = query.academic_year_id;
    }
    // [33.3.1] Plain equality filters, like `academic_year_id` above — an
    // unknown/nonexistent value just matches nothing (empty page), never a
    // 500.
    if (query.shift) {
      where.shift = query.shift;
    }
    if (query.version) {
      where.version = query.version;
    }

    const [data, total] = await this.repo.findAndCount({
      where,
      order: { name: 'ASC' },
      skip,
      take: limit,
    });

    // Two grouped queries for this page's worth of classes, not N+1 per
    // class (and not one client-side request per row either — the list
    // page used to mount `useClassSections(classId)` per row just to sum
    // `enrolled_count`, which was 10 concurrent
    // `GET /classes/:id/sections` requests on a full page). Same
    // reasoning as `SectionService.findAll`'s own grouped count.
    const classIds = data.map((cls) => cls.id);
    const sectionCounts =
      classIds.length === 0
        ? []
        : await this.sectionRepo
            .createQueryBuilder('section')
            .select('section.class_id', 'class_id')
            .addSelect('COUNT(*)', 'count')
            .where('section.class_id IN (:...classIds)', { classIds })
            .andWhere('section.tenant_id = :tenantId', { tenantId })
            .andWhere('section.deleted_at IS NULL')
            .groupBy('section.class_id')
            .getRawMany<{ class_id: string; count: string }>();
    const studentCounts =
      classIds.length === 0
        ? []
        : await this.studentRepo
            .createQueryBuilder('student')
            .innerJoin('student.class_section', 'class_section')
            .select('class_section.class_id', 'class_id')
            .addSelect('COUNT(*)', 'count')
            .where('class_section.class_id IN (:...classIds)', { classIds })
            .andWhere('student.tenant_id = :tenantId', { tenantId })
            .andWhere('student.deleted_at IS NULL')
            .andWhere('student.enrollment_status = :status', { status: EnrollmentStatus.ACTIVE })
            .groupBy('class_section.class_id')
            .getRawMany<{ class_id: string; count: string }>();

    const sectionCountByClass = new Map(
      sectionCounts.map((row) => [row.class_id, Number(row.count)]),
    );
    const studentCountByClass = new Map(
      studentCounts.map((row) => [row.class_id, Number(row.count)]),
    );

    const dataWithCounts: ClassWithCounts[] = data.map((cls) => ({
      ...cls,
      section_count: sectionCountByClass.get(cls.id) ?? 0,
      student_count: studentCountByClass.get(cls.id) ?? 0,
    }));

    return { data: dataWithCounts, total, page, limit, totalPages: Math.ceil(total / limit) };
  }

  async findOne(id: string, tenantId: string): Promise<Class> {
    const entity = await this.repo.findOne({
      where: { id, tenant_id: tenantId, deleted_at: IsNull() },
      relations: ['sections', 'academic_year'],
    });
    if (!entity) {
      throw new NotFoundException('Class not found');
    }
    return entity;
  }

  async update(
    id: string,
    dto: UpdateClassDto,
    tenantId: string,
    userId: string | null = null,
    context: RequestContext = { ip: null, userAgent: null },
  ): Promise<Class> {
    const existing = await this.findOne(id, tenantId);

    // `dto.shift !== undefined`, not `'shift' in dto` — class-validator's
    // `plainToInstance` sets every declared property key on the instance
    // (`useDefineForClassFields`), so an unsent field is still present as
    // `undefined` rather than absent, and `in` would always be true here.
    const changedKeys = Object.keys(dto);
    if (changedKeys.length > 0) {
      await this.repo.manager.transaction(async (manager) => {
        if (dto.version !== undefined) {
          // Inside the transaction, share-locked: a concurrent vocabulary removal waits (#929).
          const organisation = await this.settingsReader.organisationVocabularyLocked(
            tenantId,
            manager,
          );
          assertInVocabulary(dto.version, organisation.versions, 'version');
        }
        await assertYearOpen(manager, tenantId, existing.academic_year_id); // [69.3.05] D4
        const repo = manager.getRepository(Class);
        const { shift_id: _shiftId, ...rest } = dto;
        const patch: Record<string, unknown> = { ...rest };
        if (dto.shift_id !== undefined) {
          const shift = await this.loadShift(manager, tenantId, dto.shift_id);
          patch.shift_id = shift?.id ?? null;
          patch.shift = shift?.name ?? null;
        }
        // Diffed against exactly the fields this request changed — see the
        // identical reasoning on FeeStructureService.update.
        const oldValues = Object.fromEntries(
          Object.keys(patch).map((key) => [key, (existing as any)[key]]),
        );

        await repo.update({ id, tenant_id: tenantId }, patch);

        await this.auditService.record(
          {
            action: AuditAction.UPDATE,
            entity_type: 'Class',
            entity_id: id,
            tenant_id: tenantId,
            performed_by_user_id: userId,
            ip_address: context.ip,
            user_agent: context.userAgent,
            old_values: oldValues,
            new_values: patch,
          },
          manager,
        );
      });
    }

    return this.findOne(id, tenantId);
  }

  async remove(
    id: string,
    tenantId: string,
    userId: string | null = null,
    context: RequestContext = { ip: null, userAgent: null },
  ): Promise<void> {
    await this.repo.manager.transaction(async (manager) => {
      // Lock the parent first so a concurrent child insert (FOR KEY SHARE) must finish
      // before the guard counts. ponytail: orders a delete after an in-flight child insert;
      // a creator that reads the parent without a share lock can still insert after commit.
      // Upgrade: share-lock the parent in the creator, as ClassService.create does.
      const existing = await manager
        .createQueryBuilder(Class, 'p')
        .setLock('pessimistic_write')
        .where('p.id = :id AND p.tenant_id = :tenantId AND p.deleted_at IS NULL', { id, tenantId })
        .getOne();
      if (!existing) {
        throw new NotFoundException('Class not found');
      }
      await assertYearOpen(manager, tenantId, existing.academic_year_id); // [69.3.05] D4

      // [68.2.12] Any student or enrollment row of any status blocks the delete:
      // students who left or graduated still point at the class, and deleting it
      // strands their history. Students (via their section) and enrollments are
      // both counted because `POST /students` writes only a Student row while
      // `POST /enrollments` writes an Enrollment row.
      const studentCount = await manager
        .createQueryBuilder(Student, 'student')
        .innerJoin('student.class_section', 'class_section')
        .where('class_section.class_id = :classId', { classId: id })
        .andWhere('student.tenant_id = :tenantId', { tenantId })
        .andWhere('student.deleted_at IS NULL')
        .getCount();
      const enrollmentCount = await countLiveEnrollments(
        manager.getRepository(Enrollment),
        'class_id',
        id,
        tenantId,
      );
      const inUse = studentCount + enrollmentCount;
      if (inUse > 0) {
        throw new ConflictException({
          message: CLASS_IN_USE_MESSAGE,
          details: {
            code: 'CLASS_IN_USE',
            count: inUse,
            students_count: studentCount,
            enrollments_count: enrollmentCount,
          },
        });
      }

      // Check for child sections
      const childSectionCount = await manager.count(ClassSection, {
        where: { class_id: id, tenant_id: tenantId, deleted_at: IsNull() },
      });
      if (childSectionCount > 0) {
        throw new ConflictException({
          message: CLASS_IN_USE_MESSAGE,
          details: { code: 'CLASS_IN_USE', sections_count: childSectionCount },
        });
      }

      const repo = manager.getRepository(Class);
      // [2676] Exams, fee structures, homework etc. that point at the class block the delete.
      // Subject offerings and calendar class links are config: hidden with it.
      await assertNoLiveDependents(manager, Class, id, {
        code: 'CLASS_IN_USE',
        message: CLASS_IN_USE_MESSAGE,
        exclude: [
          'ClassSection.class',
          'Enrollment.class',
          'ClassSubject.class',
          'CalendarEventClass.class',
        ],
      });
      await dropClassSubjects(manager, tenantId, { class_id: id });
      // [2703 M1] An event with no class links is school-wide, so an event linked
      // only to this class is soft-deleted with it; shared events just lose this link.
      const linked = await manager.find(CalendarEventClass, {
        where: { class_id: id, tenant_id: tenantId },
      });
      const eventIds = linked.map((l) => l.event_id);
      if (eventIds.length > 0) {
        const shared = await manager.find(CalendarEventClass, {
          where: { event_id: In(eventIds), class_id: Not(id), tenant_id: tenantId },
        });
        const keep = new Set(shared.map((l) => l.event_id));
        const onlyThisClass = eventIds.filter((e) => !keep.has(e));
        if (onlyThisClass.length > 0) {
          await manager.softDelete(CalendarEvent, { id: In(onlyThisClass), tenant_id: tenantId });
        }
      }
      await manager.delete(CalendarEventClass, { class_id: id, tenant_id: tenantId });
      await repo.softDelete({ id, tenant_id: tenantId });

      await this.auditService.record(
        {
          action: AuditAction.DELETE,
          entity_type: 'Class',
          entity_id: id,
          tenant_id: tenantId,
          performed_by_user_id: userId,
          ip_address: context.ip,
          user_agent: context.userAgent,
          old_values: { name: existing.name, numeric_grade: existing.numeric_grade },
          new_values: null,
        },
        manager,
      );
    });
  }
}

/** [29.0] One row of `SectionService.listSectionTeachers` /
 * `UserService.getTeacherAssignments` — a section's class-teacher or
 * subject-teacher assignment, shaped for display (Staff detail tab,
 * section teacher list). `assignment_type` says which role the row is. */
export interface SectionTeacherAssignment {
  id: string;
  teacher_id: string;
  employee_id: string;
  full_name: string;
  section_id: string;
  section_name: string;
  subject_id: string | null;
  subject_name: string | null;
  assignment_type: TeacherAssignmentType;
}

/** Sort key: CLASS, then ASSISTANT, then SUBJECT rows. */
export const ASSIGNMENT_TYPE_ORDER_SQL = `CASE tcs.assignment_type WHEN 'CLASS_TEACHER' THEN 0 WHEN 'ASSISTANT_CLASS_TEACHER' THEN 1 ELSE 2 END`;

@Injectable()
export class SectionService {
  constructor(
    @InjectRepository(ClassSection)
    private readonly repo: Repository<ClassSection>,
    @InjectRepository(Class)
    private classRepo: Repository<Class>,
    @InjectRepository(Student)
    private readonly studentRepo: Repository<Student>,
    @InjectRepository(Enrollment)
    private readonly enrollmentRepo: Repository<Enrollment>,
    @InjectRepository(Teacher)
    private readonly teacherRepo: Repository<Teacher>,
    @InjectRepository(TeacherClassSection)
    private readonly teacherClassSectionRepo: Repository<TeacherClassSection>,
    @InjectRepository(Subject)
    private readonly subjectRepo: Repository<Subject>,
    private readonly auditService: AuditService,
    private readonly settingsReader: SchoolSettingsReader,
  ) {}

  async create(
    classId: string,
    dto: CreateSectionDto,
    tenantId: string,
    userId: string | null = null,
    context: RequestContext = { ip: null, userAgent: null },
  ): Promise<ClassSection> {
    // Verify class belongs to tenant
    const cls = await this.classRepo.findOne({
      where: { id: classId, tenant_id: tenantId, deleted_at: IsNull() },
    });
    if (!cls) {
      throw new NotFoundException('Class not found');
    }

    return this.repo.manager.transaction(async (manager) => {
      const organisation = await this.settingsReader.organisationVocabularyLocked(
        tenantId,
        manager,
      );
      assertInVocabulary(dto.group_name, organisation.groups, 'group');
      const repo = manager.getRepository(ClassSection);
      const entity = repo.create({
        class_id: classId,
        section_name: dto.section_name,
        capacity: dto.capacity ?? null,
        group_name: dto.group_name ?? null,
        tenant_id: tenantId,
      });
      const saved = await repo.save(entity);

      await this.auditService.record(
        {
          action: AuditAction.CREATE,
          entity_type: 'ClassSection',
          entity_id: saved.id,
          tenant_id: tenantId,
          performed_by_user_id: userId,
          ip_address: context.ip,
          user_agent: context.userAgent,
          old_values: null,
          new_values: {
            class_id: saved.class_id,
            section_name: saved.section_name,
            capacity: saved.capacity,
            group_name: saved.group_name,
          },
        },
        manager,
      );

      return saved;
    });
  }

  async findAll(classId: string, tenantId: string): Promise<ClassSectionWithCount[]> {
    // Verify class belongs to tenant
    const cls = await this.classRepo.findOne({
      where: { id: classId, tenant_id: tenantId, deleted_at: IsNull() },
    });
    if (!cls) {
      throw new NotFoundException('Class not found');
    }

    const sections = await this.repo.find({
      where: { class_id: classId, tenant_id: tenantId, deleted_at: IsNull() },
      order: { section_name: 'ASC' },
      // `class` isn't eager, but the entity declares it non-optional and
      // callers (the routine builder grid) read `section.class.shift_id`
      // straight off the response.
      relations: { class: true },
    });

    // One grouped query for every section's enrolled count, not N+1 per
    // section. `Student` (not `Enrollment`) is authoritative here — see
    // the comment on `ClassService.remove` above for why: `POST /students`
    // never writes an `Enrollment` row, so an `Enrollment`-based count
    // would always read 0 for students created the normal way.
    const counts =
      sections.length === 0
        ? []
        : await this.studentRepo
            .createQueryBuilder('student')
            .innerJoin('student.class_section', 'class_section')
            .select('student.class_section_id', 'section_id')
            .addSelect('COUNT(*)', 'count')
            .where('class_section.class_id = :classId', { classId })
            .andWhere('student.tenant_id = :tenantId', { tenantId })
            .andWhere('student.deleted_at IS NULL')
            .andWhere('student.enrollment_status = :status', { status: EnrollmentStatus.ACTIVE })
            .groupBy('student.class_section_id')
            .getRawMany<{ section_id: string; count: string }>();
    const countBySection = new Map(counts.map((row) => [row.section_id, Number(row.count)]));

    return sections.map((section) => ({
      ...section,
      enrolled_count: countBySection.get(section.id) ?? 0,
    }));
  }

  async update(
    classId: string,
    sectionId: string,
    dto: UpdateSectionDto,
    tenantId: string,
    userId: string | null = null,
    context: RequestContext = { ip: null, userAgent: null },
  ): Promise<ClassSection> {
    const section = await this.repo.findOne({
      where: { id: sectionId, class_id: classId, tenant_id: tenantId, deleted_at: IsNull() },
    });
    if (!section) {
      throw new NotFoundException('Section not found in this class');
    }

    // `dto.group_name !== undefined`, not `'group_name' in dto` — same
    // reasoning as `ClassService.update` above.
    const changedKeys = Object.keys(dto);
    if (changedKeys.length > 0) {
      await this.repo.manager.transaction(async (manager) => {
        if (dto.group_name !== undefined) {
          const organisation = await this.settingsReader.organisationVocabularyLocked(
            tenantId,
            manager,
          );
          assertInVocabulary(dto.group_name, organisation.groups, 'group');
        }
        const repo = manager.getRepository(ClassSection);
        const oldValues = Object.fromEntries(
          changedKeys.map((key) => [key, (section as any)[key]]),
        );

        await repo.update({ id: sectionId, class_id: classId, tenant_id: tenantId }, dto);

        await this.auditService.record(
          {
            action: AuditAction.UPDATE,
            entity_type: 'ClassSection',
            entity_id: sectionId,
            tenant_id: tenantId,
            performed_by_user_id: userId,
            ip_address: context.ip,
            user_agent: context.userAgent,
            old_values: oldValues,
            new_values: { ...dto },
          },
          manager,
        );
      });
    }

    return this.repo.findOne({
      where: { id: sectionId, class_id: classId, tenant_id: tenantId, deleted_at: IsNull() },
    }) as Promise<ClassSection>;
  }

  async remove(
    classId: string,
    sectionId: string,
    tenantId: string,
    userId: string | null = null,
    context: RequestContext = { ip: null, userAgent: null },
  ): Promise<void> {
    await this.repo.manager.transaction(async (manager) => {
      // Lock the parent first so a concurrent child insert (FOR KEY SHARE) must finish
      // before the guard counts. ponytail: orders a delete after an in-flight child insert;
      // a creator that reads the parent without a share lock can still insert after commit.
      // Upgrade: share-lock the parent in the creator, as ClassService.create does.
      const section = await manager
        .createQueryBuilder(ClassSection, 'p')
        .setLock('pessimistic_write')
        .where(
          'p.id = :sectionId AND p.class_id = :classId AND p.tenant_id = :tenantId AND p.deleted_at IS NULL',
          { sectionId, classId, tenantId },
        )
        .getOne();
      if (!section) {
        throw new NotFoundException('Section not found in this class');
      }

      // [68.2.12] Any status counts, not only ACTIVE: students who left still
      // point at this section, and deleting it strands them.
      const studentCount = await manager.count(Student, {
        where: { class_section_id: sectionId, tenant_id: tenantId, deleted_at: IsNull() },
      });
      const enrollmentCount = await countLiveEnrollments(
        manager.getRepository(Enrollment),
        'section_id',
        sectionId,
        tenantId,
      );
      const inUse = studentCount + enrollmentCount;
      if (inUse > 0) {
        throw new ConflictException({
          message:
            'This section still has student records (including students who left). It cannot be deleted.',
          details: { code: 'SECTION_IN_USE', count: inUse },
        });
      }

      const repo = manager.getRepository(ClassSection);
      // [2677] Attendance, marks, routines etc. that point at the section block the delete.
      // Teacher assignments are config: removed with it.
      await assertNoLiveDependents(manager, ClassSection, sectionId, {
        code: 'SECTION_IN_USE',
        message: 'This section is still used by other records. Remove or reassign them first.',
        exclude: ['Student.class_section', 'Enrollment.section', 'TeacherClassSection.section'],
      });
      const removed = await manager.delete(TeacherClassSection, {
        section_id: sectionId,
        tenant_id: tenantId,
      });
      await repo.softDelete({ id: sectionId, class_id: classId, tenant_id: tenantId });

      await this.auditService.record(
        {
          action: AuditAction.DELETE,
          entity_type: 'ClassSection',
          entity_id: sectionId,
          tenant_id: tenantId,
          performed_by_user_id: userId,
          ip_address: context.ip,
          user_agent: context.userAgent,
          old_values: {
            section_name: section.section_name,
            class_id: section.class_id,
            teacher_assignments_removed: removed.affected ?? 0,
          },
          new_values: null,
        },
        manager,
      );
    });
  }

  /** [29.0, 47.0] Assign a teacher to a section as CLASS_TEACHER,
   * ASSISTANT_CLASS_TEACHER or SUBJECT_TEACHER. `assignment_type` omitted is
   * inferred (D20): `subject_id` set -> SUBJECT_TEACHER, else CLASS_TEACHER.
   * D3: a new CLASS_TEACHER replaces the section's existing one (only that
   * role; assistants stay). Promoting a teacher's own assistant row to
   * CLASS_TEACHER deletes the assistant row in the same transaction. Every
   * duplicate is a 409 — explicit pre-checks plus a 23505 catch for races. */
  async assignTeacher(
    classId: string,
    sectionId: string,
    dto: AssignTeacherDto,
    tenantId: string,
    userId: string | null = null,
    context: RequestContext = { ip: null, userAgent: null },
  ): Promise<TeacherClassSection> {
    const subjectId = dto.subject_id ?? null;
    const type =
      dto.assignment_type ??
      (subjectId !== null
        ? TeacherAssignmentType.SUBJECT_TEACHER
        : TeacherAssignmentType.CLASS_TEACHER);
    if (type === TeacherAssignmentType.SUBJECT_TEACHER && subjectId === null) {
      throw new BadRequestException('subject_id is required for a SUBJECT_TEACHER assignment');
    }
    if (type !== TeacherAssignmentType.SUBJECT_TEACHER && subjectId !== null) {
      throw new BadRequestException(`subject_id must not be set for a ${type} assignment`);
    }

    const section = await this.repo.findOne({
      where: { id: sectionId, class_id: classId, tenant_id: tenantId, deleted_at: IsNull() },
    });
    if (!section) {
      throw new NotFoundException('Section not found in this class');
    }

    const teacher = await this.teacherRepo.findOne({
      where: { id: dto.teacher_id, tenant_id: tenantId, deleted_at: IsNull() },
    });
    if (!teacher) {
      throw new NotFoundException('Teacher not found');
    }

    if (subjectId !== null) {
      const subject = await this.subjectRepo.findOne({
        where: { id: subjectId, tenant_id: tenantId, deleted_at: IsNull() },
      });
      if (!subject) {
        throw new NotFoundException('Subject not found');
      }
    }

    const conflict = (message: string, code: string) =>
      new ConflictException({ message, details: { code } });

    try {
      const result = await this.teacherClassSectionRepo.manager.transaction(async (manager) => {
        const repo = manager.getRepository(TeacherClassSection);
        const removeRow = async (row: TeacherClassSection) => {
          await repo.delete({ id: row.id, tenant_id: tenantId });
          await this.auditService.record(
            {
              action: AuditAction.DELETE,
              entity_type: 'TeacherClassSection',
              entity_id: row.id,
              tenant_id: tenantId,
              performed_by_user_id: userId,
              ip_address: context.ip,
              user_agent: context.userAgent,
              old_values: {
                teacher_id: row.teacher_id,
                section_id: row.section_id,
                subject_id: row.subject_id,
                assignment_type: row.assignment_type,
              },
              new_values: null,
            },
            manager,
          );
        };

        if (type === TeacherAssignmentType.CLASS_TEACHER) {
          // D3 — one class-teacher per section; replace only that role.
          const replaced = await repo.findOne({
            where: {
              section_id: sectionId,
              assignment_type: TeacherAssignmentType.CLASS_TEACHER,
              tenant_id: tenantId,
            },
          });
          if (replaced) await removeRow(replaced);
          // Promotion: the same teacher's assistant row goes.
          const ownAssistant = await repo.findOne({
            where: {
              section_id: sectionId,
              teacher_id: dto.teacher_id,
              assignment_type: TeacherAssignmentType.ASSISTANT_CLASS_TEACHER,
              tenant_id: tenantId,
            },
          });
          if (ownAssistant) await removeRow(ownAssistant);
        } else if (type === TeacherAssignmentType.ASSISTANT_CLASS_TEACHER) {
          const homeroom = await repo.findOne({
            where: {
              section_id: sectionId,
              teacher_id: dto.teacher_id,
              assignment_type: In([
                TeacherAssignmentType.CLASS_TEACHER,
                TeacherAssignmentType.ASSISTANT_CLASS_TEACHER,
              ]),
              tenant_id: tenantId,
            },
          });
          if (homeroom) {
            throw conflict(
              'This teacher already holds a class-teacher role in this section',
              'TEACHER_ALREADY_HOMEROOM',
            );
          }
        } else {
          // D8 — explicit conflict check ahead of insert.
          const duplicate = await repo.findOne({
            where: {
              teacher_id: dto.teacher_id,
              section_id: sectionId,
              subject_id: subjectId!,
              tenant_id: tenantId,
            },
          });
          if (duplicate) {
            throw conflict(
              'This teacher is already the subject-teacher for this subject in this section',
              'TEACHER_ALREADY_SUBJECT_TEACHER',
            );
          }
        }

        const saved = await repo.save(
          repo.create({
            teacher_id: dto.teacher_id,
            section_id: sectionId,
            subject_id: subjectId,
            assignment_type: type,
            tenant_id: tenantId,
          }),
        );

        await this.auditService.record(
          {
            action: AuditAction.CREATE,
            entity_type: 'TeacherClassSection',
            entity_id: saved.id,
            tenant_id: tenantId,
            performed_by_user_id: userId,
            ip_address: context.ip,
            user_agent: context.userAgent,
            old_values: null,
            new_values: {
              teacher_id: saved.teacher_id,
              section_id: saved.section_id,
              subject_id: saved.subject_id,
              assignment_type: saved.assignment_type,
            },
          },
          manager,
        );

        return saved;
      });
      emitRecheck(attentionEvents, {
        tenantId,
        ruleKey: 'section.no_class_teacher',
        actorUserId: userId ?? undefined,
      });
      return result;
    } catch (error) {
      // A concurrent request won the race past the pre-checks.
      if (
        isUniqueViolationOn(error, 'UQ_tcs_section_class_teacher') ||
        isUniqueViolationOn(error, 'UQ_tcs_teacher_section_homeroom') ||
        isUniqueViolationOn(error, 'IDX_tcs_teacher_section_subject')
      ) {
        throw conflict(
          'This teacher assignment conflicts with an existing one in this section',
          'TEACHER_ASSIGNMENT_CONFLICT',
        );
      }
      throw error;
    }
  }

  /** [29.0] Removes one class-teacher or subject-teacher assignment. */
  async unassignTeacher(
    classId: string,
    sectionId: string,
    assignmentId: string,
    tenantId: string,
    userId: string | null = null,
    context: RequestContext = { ip: null, userAgent: null },
  ): Promise<void> {
    const section = await this.repo.findOne({
      where: { id: sectionId, class_id: classId, tenant_id: tenantId, deleted_at: IsNull() },
    });
    if (!section) {
      throw new NotFoundException('Section not found in this class');
    }

    const assignment = await this.teacherClassSectionRepo.findOne({
      where: { id: assignmentId, section_id: sectionId, tenant_id: tenantId },
    });
    if (!assignment) {
      throw new NotFoundException('Assignment not found');
    }

    await this.teacherClassSectionRepo.manager.transaction(async (manager) => {
      const repo = manager.getRepository(TeacherClassSection);
      await repo.delete({ id: assignmentId, section_id: sectionId, tenant_id: tenantId });

      await this.auditService.record(
        {
          action: AuditAction.DELETE,
          entity_type: 'TeacherClassSection',
          entity_id: assignmentId,
          tenant_id: tenantId,
          performed_by_user_id: userId,
          ip_address: context.ip,
          user_agent: context.userAgent,
          old_values: {
            teacher_id: assignment.teacher_id,
            section_id: assignment.section_id,
            subject_id: assignment.subject_id,
            assignment_type: assignment.assignment_type,
          },
          new_values: null,
        },
        manager,
      );
    });
    emitRecheck(attentionEvents, {
      tenantId,
      ruleKey: 'section.no_class_teacher',
      actorUserId: userId ?? undefined,
    });
  }

  /** [29.0] Lists a section's teacher assignments (class-teacher and
   * subject-teachers), for the class detail page. */
  async listSectionTeachers(
    classId: string,
    sectionId: string,
    tenantId: string,
  ): Promise<SectionTeacherAssignment[]> {
    const section = await this.repo.findOne({
      where: { id: sectionId, class_id: classId, tenant_id: tenantId, deleted_at: IsNull() },
    });
    if (!section) {
      throw new NotFoundException('Section not found in this class');
    }

    const rows = await this.teacherClassSectionRepo
      .createQueryBuilder('tcs')
      .innerJoinAndSelect('tcs.teacher', 'teacher')
      .innerJoinAndSelect('teacher.user', 'user')
      .innerJoinAndSelect('tcs.section', 'section')
      .leftJoinAndSelect('tcs.subject', 'subject')
      .where('tcs.section_id = :sectionId', { sectionId })
      .andWhere('tcs.tenant_id = :tenantId', { tenantId })
      .orderBy(ASSIGNMENT_TYPE_ORDER_SQL, 'ASC')
      .addOrderBy('user.full_name', 'ASC')
      .getMany();

    return rows.map((row) => ({
      id: row.id,
      teacher_id: row.teacher_id,
      employee_id: row.teacher.employee_id,
      full_name: row.teacher.user.full_name,
      section_id: row.section_id,
      section_name: row.section.section_name,
      subject_id: row.subject_id,
      subject_name: row.subject?.name_en ?? null,
      assignment_type: row.assignment_type,
    }));
  }
}
