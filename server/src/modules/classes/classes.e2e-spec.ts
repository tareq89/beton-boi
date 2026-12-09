import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import supertest = require('supertest');
import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { AppModule } from '../../app.module';
import { configureApiVersioning } from '@test/helpers/e2e-app.helper';
import { buildValidationPipeOptions } from '../../validation-pipe';
import { DataSource } from 'typeorm';
import { UserRole, EnrollmentStatus, TeacherDesignation } from '@biddaloy/shared';
import { Student } from '../students/entities/student.entity';
import { Enrollment } from '../students/entities/enrollment.entity';
import { Teacher } from '../academics/entities/teacher.entity';
import { TeacherClassSection } from '../academics/entities/teacher-class-section.entity';
import { User } from '../users/entities/user.entity';
import {
  SEED_TENANT_ID,
  SEED_ADMIN_EMAIL,
  SEED_ADMIN_USER_ID,
  SEED_ACADEMIC_YEAR_ID,
  SEED_ADMIN_PASSWORD,
} from '@test/constants';

/**
 * E2E tests for Class & Section endpoints.
 *
 * Tests nested CRUD operations: classes under an academic year,
 * sections under a class, with tenant isolation and RBAC.
 */

describe('Classes & Sections E2E', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let adminToken: string;

  const TENANT_ID = SEED_TENANT_ID;

  beforeAll(async () => {
    console.log('[classes.e2e] beforeAll called');
    process.env.DATABASE_URL =
      process.env.DATABASE_URL || 'postgres://postgres:***@localhost:5432/biddaloy';
    process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret-do-not-use-in-production';
    process.env.NODE_ENV = 'test';

    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    configureApiVersioning(app);
    app.useGlobalPipes(new ValidationPipe(buildValidationPipeOptions()));
    await app.init();

    dataSource = app.get(DataSource);

    const loginRes = await supertest(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email: SEED_ADMIN_EMAIL, password: 'password123' })
      .expect(200);
    adminToken = loginRes.body.access_token;
  }, 60000);

  afterAll(async () => {
    await app.close();
  });

  describe('POST /classes', () => {
    it('should create a class under an academic year (ADMIN role)', async () => {
      const res = await supertest(app.getHttpServer())
        .post('/api/v1/classes')
        .set('Authorization', `Bearer ${adminToken}`)
        .set('X-Tenant-ID', TENANT_ID)
        .send({ name: 'Class One', academic_year_id: SEED_ACADEMIC_YEAR_ID })
        .expect(201);

      expect(res.body.id).toBeDefined();
      expect(res.body.name).toBe('Class One');
      expect(res.body.tenant_id).toBe(TENANT_ID);
    });

    it('should return 401 without X-Tenant-ID header', async () => {
      const res = await supertest(app.getHttpServer())
        .post('/api/v1/classes')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ name: 'No Tenant', academic_year_id: SEED_ACADEMIC_YEAR_ID })
        .expect(401);

      expect(res.body.message).toBe('X-Tenant-ID header is required');
    });

    it('should return 403 for STUDENT role', async () => {
      // Insert STUDENT role for the user
      await dataSource.query(
        `INSERT INTO user_tenants (user_id, tenant_id, role, created_at, updated_at)
         VALUES ('${SEED_ADMIN_USER_ID}', '${TENANT_ID}', '${UserRole.STUDENT}', NOW(), NOW())
         ON CONFLICT DO NOTHING`,
      );

      // Get a new token with the STUDENT role included
      const loginRes = await supertest(app.getHttpServer())
        .post('/api/v1/auth/login')
        .send({ email: SEED_ADMIN_EMAIL, password: SEED_ADMIN_PASSWORD })
        .expect(200);
      const studentToken = loginRes.body.access_token;

      const res = await supertest(app.getHttpServer())
        .post('/api/v1/classes')
        .set('Authorization', `Bearer ${studentToken}`)
        .set('X-Tenant-ID', TENANT_ID)
        .set('X-Role', UserRole.STUDENT)
        .send({ name: 'Role Check', academic_year_id: SEED_ACADEMIC_YEAR_ID })
        .expect(403);

      expect(res.body.message).toContain('Requires permission(s)');
    });

    it('should return 400 for invalid DTO (missing required fields)', async () => {
      const res = await supertest(app.getHttpServer())
        .post('/api/v1/classes')
        .set('Authorization', `Bearer ${adminToken}`)
        .set('X-Tenant-ID', TENANT_ID)
        .send({})
        .expect(400);
    });
  });

  describe('GET /classes', () => {
    it('should list classes (filter by academic_year_id)', async () => {
      const res = await supertest(app.getHttpServer())
        .get('/api/v1/classes')
        .set('Authorization', `Bearer ${adminToken}`)
        .set('X-Tenant-ID', TENANT_ID)
        .query({ academic_year_id: SEED_ACADEMIC_YEAR_ID })
        .expect(200);

      expect(res.body.data).toBeDefined();
      expect(Array.isArray(res.body.data)).toBe(true);
      expect(res.body.total).toBeDefined();
    });
  });

  describe('GET /classes/:id', () => {
    it('should return a class by ID', async () => {
      const createRes = await supertest(app.getHttpServer())
        .post('/api/v1/classes')
        .set('Authorization', `Bearer ${adminToken}`)
        .set('X-Tenant-ID', TENANT_ID)
        .send({ name: 'Find Class', academic_year_id: SEED_ACADEMIC_YEAR_ID })
        .expect(201);

      const res = await supertest(app.getHttpServer())
        .get(`/api/v1/classes/${createRes.body.id}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .set('X-Tenant-ID', TENANT_ID)
        .expect(200);

      expect(res.body.id).toBe(createRes.body.id);
      expect(res.body.name).toBe('Find Class');
    });

    it('should return 404 for a non-existent class', async () => {
      const res = await supertest(app.getHttpServer())
        .get('/api/v1/classes/00000000-0000-4000-8000-000000000000')
        .set('Authorization', `Bearer ${adminToken}`)
        .set('X-Tenant-ID', TENANT_ID)
        .expect(404);
    });
  });

  describe('PATCH /classes/:id', () => {
    it('should update a class', async () => {
      const createRes = await supertest(app.getHttpServer())
        .post('/api/v1/classes')
        .set('Authorization', `Bearer ${adminToken}`)
        .set('X-Tenant-ID', TENANT_ID)
        .send({ name: 'Original', academic_year_id: SEED_ACADEMIC_YEAR_ID })
        .expect(201);

      const res = await supertest(app.getHttpServer())
        .patch(`/api/v1/classes/${createRes.body.id}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .set('X-Tenant-ID', TENANT_ID)
        .send({ name: 'Updated Class' })
        .expect(200);

      expect(res.body.name).toBe('Updated Class');
    });
  });

  describe('shift_id on POST/PATCH /classes', () => {
    const shiftBody = {
      name: 'E2E Morning',
      day_starts_at: '08:00',
      day_ends_at: '13:00',
      sequence: 1,
    };

    it('writes shift_id, derives the shift name, and clears it with null', async () => {
      const shift = await supertest(app.getHttpServer())
        .post('/api/v1/routines/shifts')
        .set('Authorization', `Bearer ${adminToken}`)
        .set('X-Tenant-ID', TENANT_ID)
        .send(shiftBody)
        .expect(201);

      const created = await supertest(app.getHttpServer())
        .post('/api/v1/classes')
        .set('Authorization', `Bearer ${adminToken}`)
        .set('X-Tenant-ID', TENANT_ID)
        .send({
          name: 'With Shift',
          academic_year_id: SEED_ACADEMIC_YEAR_ID,
          shift_id: shift.body.id,
        })
        .expect(201);
      expect(created.body).toMatchObject({ shift_id: shift.body.id, shift: 'E2E Morning' });

      const cleared = await supertest(app.getHttpServer())
        .patch(`/api/v1/classes/${created.body.id}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .set('X-Tenant-ID', TENANT_ID)
        .send({ shift_id: null })
        .expect(200);
      expect(cleared.body).toMatchObject({ shift_id: null, shift: null });
    });

    it('rejects a shift_id that is not a UUID, and the old free-text shift field', async () => {
      for (const extra of [{ shift_id: 'not-a-uuid' }, { shift: 'Morning' }]) {
        await supertest(app.getHttpServer())
          .post('/api/v1/classes')
          .set('Authorization', `Bearer ${adminToken}`)
          .set('X-Tenant-ID', TENANT_ID)
          .send({ name: 'Bad Shift', academic_year_id: SEED_ACADEMIC_YEAR_ID, ...extra })
          .expect(400);
      }
    });

    it('answers an unknown shift id with a fixed 400 that does not echo it', async () => {
      const unknown = '33333333-3333-4333-8333-333333333333';
      const res = await supertest(app.getHttpServer())
        .post('/api/v1/classes')
        .set('Authorization', `Bearer ${adminToken}`)
        .set('X-Tenant-ID', TENANT_ID)
        .send({ name: 'Unknown Shift', academic_year_id: SEED_ACADEMIC_YEAR_ID, shift_id: unknown })
        .expect(400);
      expect(JSON.stringify(res.body)).not.toContain(unknown);
    });

    it('needs a valid X-Tenant-ID on both routes: missing and malformed are both 401', async () => {
      const missing = await supertest(app.getHttpServer())
        .post('/api/v1/classes')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ name: 'No Tenant', academic_year_id: SEED_ACADEMIC_YEAR_ID })
        .expect(401);
      expect(missing.body.message).toBe('X-Tenant-ID header is required');
      await supertest(app.getHttpServer())
        .patch('/api/v1/classes/00000000-0000-4000-8000-000000000123')
        .set('Authorization', `Bearer ${adminToken}`)
        .set('X-Tenant-ID', 'not-a-uuid')
        .send({ shift_id: null })
        .expect(401);
    });
  });

  describe('DELETE /classes/:id', () => {
    it('should delete a class', async () => {
      const createRes = await supertest(app.getHttpServer())
        .post('/api/v1/classes')
        .set('Authorization', `Bearer ${adminToken}`)
        .set('X-Tenant-ID', TENANT_ID)
        .send({ name: 'Delete Class', academic_year_id: SEED_ACADEMIC_YEAR_ID })
        .expect(201);

      await supertest(app.getHttpServer())
        .delete(`/api/v1/classes/${createRes.body.id}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .set('X-Tenant-ID', TENANT_ID)
        .expect(200);

      // Verify not found
      await supertest(app.getHttpServer())
        .get(`/api/v1/classes/${createRes.body.id}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .set('X-Tenant-ID', TENANT_ID)
        .expect(404);
    });
  });

  describe('POST /classes/:classId/sections', () => {
    it('should create a section under a class', async () => {
      const classRes = await supertest(app.getHttpServer())
        .post('/api/v1/classes')
        .set('Authorization', `Bearer ${adminToken}`)
        .set('X-Tenant-ID', TENANT_ID)
        .send({ name: 'Section Parent', academic_year_id: SEED_ACADEMIC_YEAR_ID })
        .expect(201);

      const res = await supertest(app.getHttpServer())
        .post(`/api/v1/classes/${classRes.body.id}/sections`)
        .set('Authorization', `Bearer ${adminToken}`)
        .set('X-Tenant-ID', TENANT_ID)
        .send({ section_name: 'A', capacity: 30 })
        .expect(201);

      expect(res.body.id).toBeDefined();
      expect(res.body.section_name).toBe('A');
      expect(res.body.capacity).toBe(30);
      expect(res.body.tenant_id).toBe(TENANT_ID);
    });

    it('should return 400 for invalid DTO (missing section_name)', async () => {
      const classRes = await supertest(app.getHttpServer())
        .post('/api/v1/classes')
        .set('Authorization', `Bearer ${adminToken}`)
        .set('X-Tenant-ID', TENANT_ID)
        .send({ name: 'Section DTO Test', academic_year_id: SEED_ACADEMIC_YEAR_ID })
        .expect(201);

      const res = await supertest(app.getHttpServer())
        .post(`/api/v1/classes/${classRes.body.id}/sections`)
        .set('Authorization', `Bearer ${adminToken}`)
        .set('X-Tenant-ID', TENANT_ID)
        .send({})
        .expect(400);
    });
  });

  describe('GET /classes/:classId/sections', () => {
    it('should list sections of a class', async () => {
      const classRes = await supertest(app.getHttpServer())
        .post('/api/v1/classes')
        .set('Authorization', `Bearer ${adminToken}`)
        .set('X-Tenant-ID', TENANT_ID)
        .send({ name: 'List Sections', academic_year_id: SEED_ACADEMIC_YEAR_ID })
        .expect(201);

      // Create a section first
      await supertest(app.getHttpServer())
        .post(`/api/v1/classes/${classRes.body.id}/sections`)
        .set('Authorization', `Bearer ${adminToken}`)
        .set('X-Tenant-ID', TENANT_ID)
        .send({ section_name: 'B', capacity: 25 })
        .expect(201);

      const res = await supertest(app.getHttpServer())
        .get(`/api/v1/classes/${classRes.body.id}/sections`)
        .set('Authorization', `Bearer ${adminToken}`)
        .set('X-Tenant-ID', TENANT_ID)
        .expect(200);

      expect(Array.isArray(res.body)).toBe(true);
      expect(res.body.length).toBeGreaterThanOrEqual(1);
    });
  });

  describe('PATCH /classes/:classId/sections/:sectionId', () => {
    it('should update a section', async () => {
      const classRes = await supertest(app.getHttpServer())
        .post('/api/v1/classes')
        .set('Authorization', `Bearer ${adminToken}`)
        .set('X-Tenant-ID', TENANT_ID)
        .send({ name: 'Update Section', academic_year_id: SEED_ACADEMIC_YEAR_ID })
        .expect(201);

      const sectionRes = await supertest(app.getHttpServer())
        .post(`/api/v1/classes/${classRes.body.id}/sections`)
        .set('Authorization', `Bearer ${adminToken}`)
        .set('X-Tenant-ID', TENANT_ID)
        .send({ section_name: 'C', capacity: 20 })
        .expect(201);

      const res = await supertest(app.getHttpServer())
        .patch(`/api/v1/classes/${classRes.body.id}/sections/${sectionRes.body.id}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .set('X-Tenant-ID', TENANT_ID)
        .send({ section_name: 'C-Updated', capacity: 35 })
        .expect(200);

      expect(res.body.section_name).toBe('C-Updated');
      expect(res.body.capacity).toBe(35);
    });
  });

  describe('DELETE /classes/:classId/sections/:sectionId', () => {
    it('should delete a section', async () => {
      const classRes = await supertest(app.getHttpServer())
        .post('/api/v1/classes')
        .set('Authorization', `Bearer ${adminToken}`)
        .set('X-Tenant-ID', TENANT_ID)
        .send({ name: 'Delete Section', academic_year_id: SEED_ACADEMIC_YEAR_ID })
        .expect(201);

      const sectionRes = await supertest(app.getHttpServer())
        .post(`/api/v1/classes/${classRes.body.id}/sections`)
        .set('Authorization', `Bearer ${adminToken}`)
        .set('X-Tenant-ID', TENANT_ID)
        .send({ section_name: 'D' })
        .expect(201);

      await supertest(app.getHttpServer())
        .delete(`/api/v1/classes/${classRes.body.id}/sections/${sectionRes.body.id}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .set('X-Tenant-ID', TENANT_ID)
        .expect(200);

      // Verify section is gone
      const listRes = await supertest(app.getHttpServer())
        .get(`/api/v1/classes/${classRes.body.id}/sections`)
        .set('Authorization', `Bearer ${adminToken}`)
        .set('X-Tenant-ID', TENANT_ID)
        .expect(200);

      expect(listRes.body.find((s: any) => s.id === sectionRes.body.id)).toBeUndefined();
    });
  });

  describe('DELETE /classes/:id — enrolled students blocked (409)', () => {
    it('returns 409 naming the enrolled-student count, not a generic failure', async () => {
      const classRes = await supertest(app.getHttpServer())
        .post('/api/v1/classes')
        .set('Authorization', `Bearer ${adminToken}`)
        .set('X-Tenant-ID', TENANT_ID)
        .send({ name: 'Class With Enrolled Student', academic_year_id: SEED_ACADEMIC_YEAR_ID })
        .expect(201);

      const sectionRes = await supertest(app.getHttpServer())
        .post(`/api/v1/classes/${classRes.body.id}/sections`)
        .set('Authorization', `Bearer ${adminToken}`)
        .set('X-Tenant-ID', TENANT_ID)
        .send({ section_name: 'E', capacity: 30 })
        .expect(201);

      // `Student` (joined through `class_section`) is what the service's
      // delete guard counts — `POST /students` never writes an
      // `Enrollment` row, so the guard cannot rely on that table. An
      // `Enrollment` row is seeded alongside it anyway, matching
      // `classes.service.integration.spec.ts`'s `createStudentEnrolledIn`,
      // to prove the guard fires on the `Student` row alone.
      const studentRepo = dataSource.getRepository(Student);
      const enrollmentRepo = dataSource.getRepository(Enrollment);
      const student = await studentRepo.save({
        full_name: 'Enrolled Student',
        registration_number: `REG-E2E-${Math.random().toString(36).slice(2, 10)}`,
        roll_number: 901,
        class_section_id: sectionRes.body.id,
        tenant_id: TENANT_ID,
        enrollment_status: EnrollmentStatus.ACTIVE,
      });
      await enrollmentRepo.save({
        student_id: student.id,
        class_id: classRes.body.id,
        section_id: sectionRes.body.id,
        academic_year_id: SEED_ACADEMIC_YEAR_ID,
        tenant_id: TENANT_ID,
        enrollment_status: EnrollmentStatus.ACTIVE,
      });

      const res = await supertest(app.getHttpServer())
        .delete(`/api/v1/classes/${classRes.body.id}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .set('X-Tenant-ID', TENANT_ID)
        .expect(409);

      // [2703 m1] One fixed text with no id; the dialog translates the code, counts are in details.
      expect(res.body.details?.code).toBe('CLASS_IN_USE');
      expect(res.body.details?.students_count).toBe(1);
      expect(res.body.message).not.toContain(classRes.body.id);

      // Cleanup so it doesn't linger for later tests in this file.
      await enrollmentRepo.delete({ student_id: student.id });
      await studentRepo.delete({ id: student.id });
    });
  });

  describe('DELETE /classes/:classId/sections/:sectionId — in use [68.2.12]', () => {
    it('returns 409 SECTION_IN_USE for a section holding an INACTIVE (left) student', async () => {
      const classRes = await supertest(app.getHttpServer())
        .post('/api/v1/classes')
        .set('Authorization', `Bearer ${adminToken}`)
        .set('X-Tenant-ID', TENANT_ID)
        .send({ name: 'Section In Use', academic_year_id: SEED_ACADEMIC_YEAR_ID })
        .expect(201);
      const sectionRes = await supertest(app.getHttpServer())
        .post(`/api/v1/classes/${classRes.body.id}/sections`)
        .set('Authorization', `Bearer ${adminToken}`)
        .set('X-Tenant-ID', TENANT_ID)
        .send({ section_name: 'L' })
        .expect(201);
      const studentRepo = dataSource.getRepository(Student);
      const student = await studentRepo.save({
        full_name: 'Left Student',
        registration_number: `REG-E2E-${Math.random().toString(36).slice(2, 10)}`,
        roll_number: 902,
        class_section_id: sectionRes.body.id,
        tenant_id: TENANT_ID,
        enrollment_status: EnrollmentStatus.INACTIVE,
      });

      const res = await supertest(app.getHttpServer())
        .delete(`/api/v1/classes/${classRes.body.id}/sections/${sectionRes.body.id}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .set('X-Tenant-ID', TENANT_ID)
        .expect(409);

      expect(res.body.details?.code).toBe('SECTION_IN_USE');
      await studentRepo.delete({ id: student.id });
    });

    it("404s when deleting another tenant's section", async () => {
      const OTHER_TENANT_ID = '00000000-0000-4000-8000-000000000099';
      await dataSource.query(
        `INSERT INTO schools (id, name, slug, created_at, updated_at)
         VALUES ('${OTHER_TENANT_ID}', 'Other School', 'other-school', NOW(), NOW())
         ON CONFLICT DO NOTHING`,
      );
      const yearId = '00000000-0000-4000-8000-0000000000a1';
      const classId = '00000000-0000-4000-8000-0000000000a2';
      const sectionId = '00000000-0000-4000-8000-0000000000a3';
      await dataSource.query(
        `INSERT INTO academic_years (id, name, start_date, end_date, tenant_id, created_at, updated_at)
         VALUES ('${yearId}', 'B Year', '2026-01-01', '2026-12-31', '${OTHER_TENANT_ID}', NOW(), NOW())
         ON CONFLICT DO NOTHING`,
      );
      await dataSource.query(
        `INSERT INTO classes (id, name, academic_year_id, tenant_id, created_at, updated_at)
         VALUES ('${classId}', 'B Class', '${yearId}', '${OTHER_TENANT_ID}', NOW(), NOW())
         ON CONFLICT DO NOTHING`,
      );
      await dataSource.query(
        `INSERT INTO class_sections (id, class_id, section_name, tenant_id, created_at, updated_at)
         VALUES ('${sectionId}', '${classId}', 'A', '${OTHER_TENANT_ID}', NOW(), NOW())
         ON CONFLICT DO NOTHING`,
      );

      await supertest(app.getHttpServer())
        .delete(`/api/v1/classes/${classId}/sections/${sectionId}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .set('X-Tenant-ID', TENANT_ID)
        .expect(404);
    });
  });

  describe('GET /classes/:classId/teachers (removed in 47.2.1)', () => {
    it('returns 404', async () => {
      await supertest(app.getHttpServer())
        .get('/api/v1/classes/00000000-0000-4000-8000-000000000000/teachers')
        .set('Authorization', `Bearer ${adminToken}`)
        .set('X-Tenant-ID', TENANT_ID)
        .expect(404);
    });
  });

  describe('Section teacher assignments [29.0]', () => {
    async function seedClassSectionTeacher() {
      const classRes = await supertest(app.getHttpServer())
        .post('/api/v1/classes')
        .set('Authorization', `Bearer ${adminToken}`)
        .set('X-Tenant-ID', TENANT_ID)
        .send({
          name: `Assignment Class ${Math.random().toString(36).slice(2, 10)}`,
          academic_year_id: SEED_ACADEMIC_YEAR_ID,
        })
        .expect(201);
      const sectionRes = await supertest(app.getHttpServer())
        .post(`/api/v1/classes/${classRes.body.id}/sections`)
        .set('Authorization', `Bearer ${adminToken}`)
        .set('X-Tenant-ID', TENANT_ID)
        .send({ section_name: 'G', capacity: 30 })
        .expect(201);

      const userRepo = dataSource.getRepository(User);
      const teacherRepo = dataSource.getRepository(Teacher);
      const user = await userRepo.save({
        full_name: 'Assignment Teacher',
        email: `assignment-teacher-${Math.random().toString(36).slice(2, 10)}@test.com`,
      });
      const teacher = await teacherRepo.save({
        user_id: user.id,
        employee_id: `EMP-ASN-${Math.random().toString(36).slice(2, 8)}`,
        designations: [TeacherDesignation.CLASS_TEACHER],
        tenant_id: TENANT_ID,
      });

      return {
        classId: classRes.body.id,
        sectionId: sectionRes.body.id,
        teacherId: teacher.id,
        cleanup: async () => {
          await teacherRepo.delete({ id: teacher.id });
          await userRepo.delete({ id: user.id });
        },
      };
    }

    it('full round trip: POST assigns, GET lists, DELETE removes', async () => {
      const { classId, sectionId, teacherId, cleanup } = await seedClassSectionTeacher();

      const assignRes = await supertest(app.getHttpServer())
        .post(`/api/v1/classes/${classId}/sections/${sectionId}/teachers`)
        .set('Authorization', `Bearer ${adminToken}`)
        .set('X-Tenant-ID', TENANT_ID)
        .send({ teacher_id: teacherId })
        .expect(201);
      expect(assignRes.body.teacher_id).toBe(teacherId);
      expect(assignRes.body.subject_id).toBeNull();

      const listRes = await supertest(app.getHttpServer())
        .get(`/api/v1/classes/${classId}/sections/${sectionId}/teachers`)
        .set('Authorization', `Bearer ${adminToken}`)
        .set('X-Tenant-ID', TENANT_ID)
        .expect(200);
      expect(listRes.body.some((row: any) => row.id === assignRes.body.id)).toBe(true);

      await supertest(app.getHttpServer())
        .delete(`/api/v1/classes/${classId}/sections/${sectionId}/teachers/${assignRes.body.id}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .set('X-Tenant-ID', TENANT_ID)
        .expect(200);

      const listAfterDelete = await supertest(app.getHttpServer())
        .get(`/api/v1/classes/${classId}/sections/${sectionId}/teachers`)
        .set('Authorization', `Bearer ${adminToken}`)
        .set('X-Tenant-ID', TENANT_ID)
        .expect(200);
      expect(listAfterDelete.body.some((row: any) => row.id === assignRes.body.id)).toBe(false);

      await cleanup();
    });

    it('[47.2.1] POST with assignment_type; list returns it; invalid combos are 400', async () => {
      const { classId, sectionId, teacherId, cleanup } = await seedClassSectionTeacher();
      const url = `/api/v1/classes/${classId}/sections/${sectionId}/teachers`;
      const send = (body: object) =>
        supertest(app.getHttpServer())
          .post(url)
          .set('Authorization', `Bearer ${adminToken}`)
          .set('X-Tenant-ID', TENANT_ID)
          .send(body);

      await send({ teacher_id: teacherId, assignment_type: 'SUBJECT_TEACHER' }).expect(400);
      await send({ teacher_id: teacherId, assignment_type: 'NOPE' }).expect(400);
      const res = await send({
        teacher_id: teacherId,
        assignment_type: 'ASSISTANT_CLASS_TEACHER',
      }).expect(201);
      expect(res.body.assignment_type).toBe('ASSISTANT_CLASS_TEACHER');
      await send({
        teacher_id: teacherId,
        assignment_type: 'ASSISTANT_CLASS_TEACHER',
      }).expect(409);

      const list = await supertest(app.getHttpServer())
        .get(url)
        .set('Authorization', `Bearer ${adminToken}`)
        .set('X-Tenant-ID', TENANT_ID)
        .expect(200);
      expect(list.body.find((r: any) => r.id === res.body.id).assignment_type).toBe(
        'ASSISTANT_CLASS_TEACHER',
      );
      await cleanup();
    });

    it('returns 403 for a non-ADMIN role (permission-denied)', async () => {
      const { classId, sectionId, teacherId, cleanup } = await seedClassSectionTeacher();

      const inserted = await dataSource.query(
        `INSERT INTO user_tenants (user_id, tenant_id, role, created_at, updated_at)
         VALUES ($1, $2, $3, NOW(), NOW())
         ON CONFLICT DO NOTHING RETURNING id`,
        [SEED_ADMIN_USER_ID, TENANT_ID, UserRole.TEACHER],
      );

      try {
        const loginRes = await supertest(app.getHttpServer())
          .post('/api/v1/auth/login')
          .send({ email: SEED_ADMIN_EMAIL, password: SEED_ADMIN_PASSWORD })
          .expect(200);
        const teacherRoleToken = loginRes.body.access_token;

        const res = await supertest(app.getHttpServer())
          .post(`/api/v1/classes/${classId}/sections/${sectionId}/teachers`)
          .set('Authorization', `Bearer ${teacherRoleToken}`)
          .set('X-Tenant-ID', TENANT_ID)
          .set('X-Role', UserRole.TEACHER)
          .send({ teacher_id: teacherId })
          .expect(403);
        expect(res.body.message).toContain('Requires permission(s)');
      } finally {
        // [pr-fix #1035] `ON CONFLICT DO NOTHING` means `inserted` is empty
        // when the seed admin already had a TEACHER membership — only
        // delete the row this test itself created.
        if (inserted[0]) {
          await dataSource.query(`DELETE FROM user_tenants WHERE id = $1`, [inserted[0].id]);
        }
      }

      await cleanup();
    });

    it('[migration] DB rejects two different teachers both class-teacher for the same section', async () => {
      const { sectionId, teacherId, cleanup } = await seedClassSectionTeacher();

      const userRepo = dataSource.getRepository(User);
      const teacherRepo = dataSource.getRepository(Teacher);
      const secondUser = await userRepo.save({
        full_name: 'Second Class Teacher',
        email: `second-teacher-${Math.random().toString(36).slice(2, 10)}@test.com`,
      });
      const secondTeacher = await teacherRepo.save({
        user_id: secondUser.id,
        employee_id: `EMP-2ND-${Math.random().toString(36).slice(2, 8)}`,
        designations: [TeacherDesignation.CLASS_TEACHER],
        tenant_id: TENANT_ID,
      });

      // First teacher takes the class-teacher slot for this section.
      await dataSource.query(
        `INSERT INTO teacher_class_sections (teacher_id, section_id, tenant_id) VALUES ($1, $2, $3)`,
        [teacherId, sectionId, TENANT_ID],
      );

      // A *different* teacher for the same section, still `subject_id IS
      // NULL` — the pre-existing `UQ_tcs_teacher_section_no_subject` index
      // (keyed on `(teacher_id, section_id)`) does not stop this; only
      // `UQ_tcs_section_class_teacher` (keyed on
      // `section_id` alone) does. Bypasses `SectionService.assignTeacher`'s
      // D3 auto-replace on purpose — this asserts the DB constraint itself,
      // the actual enforcement backstop, independent of the service guard.
      await expect(
        dataSource.query(
          `INSERT INTO teacher_class_sections (teacher_id, section_id, tenant_id) VALUES ($1, $2, $3)`,
          [secondTeacher.id, sectionId, TENANT_ID],
        ),
      ).rejects.toThrow(
        /duplicate key value violates unique constraint "UQ_tcs_section_class_teacher"/,
      );

      await dataSource.query(`DELETE FROM teacher_class_sections WHERE section_id = $1`, [
        sectionId,
      ]);
      await teacherRepo.delete({ id: secondTeacher.id });
      await userRepo.delete({ id: secondUser.id });
      await cleanup();
    });
  });
});
