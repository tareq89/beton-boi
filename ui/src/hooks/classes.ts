import {
  keepPreviousData,
  queryOptions,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';

import { apiClient } from '../api/client';
import { offlineCachedQueryFn } from '../api/offline-cache';
import type { components } from '../api/schema';

import { myClassKeys } from './my-class';
import { createEntityKeys, fetchAllPages } from './query-keys';
import { shouldRetryQuery } from './retry';
import { teacherKeys } from './teachers';

export type Class = components['schemas']['Class'];
export type ClassSection = components['schemas']['ClassSection'];
export type CreateClassInput = components['schemas']['CreateClassDto'];
export type UpdateClassInput = components['schemas']['UpdateClassDto'];
export type CreateSectionInput = components['schemas']['CreateSectionDto'];
export type UpdateSectionInput = components['schemas']['UpdateSectionDto'];

/** [8.11.2] — `SectionService.findAll`'s per-section `enrolled_count`,
 * mirroring `classes.service.ts`'s own hand-typed `ClassSectionWithCount`
 * (same "no `@ApiResponse` decoration, so nothing for `schema.d.ts` to
 * generate" gap `AcademicYearStats` (8.11.1) documents). The classes
 * list's inline expansion panel reads this to show each section's
 * enrolled count without an extra request per section. */
export type ClassSectionWithCount = ClassSection & { enrolled_count: number };

/** [8.11.2] — `ClassService.findAll`'s per-class `section_count`/
 * `student_count`, mirroring `classes.service.ts`'s own hand-typed
 * `ClassWithCounts`. Computed server-side (two grouped queries) so the
 * classes list's Sections/Students columns render straight off the list
 * payload — no more per-row `useClassSections(classId)` mount just to sum
 * `enrolled_count` client-side. Note `sections` itself is *not* loaded on
 * this endpoint (unlike `GET /classes/:id`) — use `section_count`/
 * `student_count` instead of `sections.length`. */
export type ClassWithCounts = Class & { section_count: number; student_count: number };

/** `GET /api/v1/classes`'s 200 body untyped in `schema.d.ts` — same gap
 * `students.ts`'s `PaginatedStudents` documents for the sibling endpoint —
 * so hand-typed against the `{ data, total, page, limit, totalPages }`
 * envelope every list endpoint actually returns. */
export interface PaginatedClasses {
  data: ClassWithCounts[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

export interface ClassListFilters {
  academic_year_id?: string;
  /** [33.4.1] Organisation-vocabulary filters (`QueryClassDto.shift`/
   * `.version`) — unknown/nonexistent value is an empty page, never a
   * 500, same contract as `academic_year_id`. */
  shift?: string;
  version?: string;
  page?: number;
  limit?: number;
}

/** [33.4.1] `GET /classes/vocabulary` — the tenant's own
 * `organisation.{shifts,versions,groups}`, gated by
 * `ACADEMIC_STRUCTURE_READ` (same permission as `useClasses` below), not
 * `SETTINGS_MANAGE`. Not in `schema.d.ts` (no `@ApiResponse` on that
 * route, same hand-typed gap `SchoolSummary` documents elsewhere), so
 * hand-typed here against `OrganisationSettingsDto`'s own shape. */
export interface OrganisationVocabulary {
  shifts: string[];
  shift_rows: { id: string; name: string }[];
  versions: string[];
  groups: string[];
}

export function organisationVocabularyQueryOptions() {
  return queryOptions({
    queryKey: [...classKeys.all, 'organisation-vocabulary'] as const,
    queryFn: async () => (await apiClient.get<OrganisationVocabulary>('/classes/vocabulary')).data,
    retry: shouldRetryQuery,
  });
}

/** Every list/form that needs shift/version/group options reads this one
 * hook — a single request the query cache shares across the class form
 * dialog, the section form dialog, and both list filter bars, rather
 * than each mounting its own. */
export function useOrganisationVocabulary() {
  return useQuery(organisationVocabularyQueryOptions());
}

export const classKeys = createEntityKeys<ClassListFilters>('classes');

/** Bare `useClasses()` (a filter dropdown's "All classes" list, e.g.
 * `dues.tsx`, `students/index.tsx`) never sets `page`/`limit`, so it gets
 * every class: page 1 at this size, plus any further pages, joined into one
 * list. A picker capped at the first 100 silently hides the rest (the nightly
 * e2e DB passed 100 and keyboard specs could not find their new class).
 * `academic_year_id`-scoped callers (the Academic Year detail page's
 * Classes tab) pass their own `page`/`limit` and get just that page. */
const CLASS_FILTER_LIMIT = 100;

export function classesQueryOptions(filters: ClassListFilters = {}) {
  const params = { limit: CLASS_FILTER_LIMIT, ...filters };
  const queryKey = classKeys.list(params);
  const wantsAll = filters.page === undefined && filters.limit === undefined;
  return queryOptions({
    queryKey,
    // [8.12.3] offline read cache — see `studentsQueryOptions`.
    queryFn: offlineCachedQueryFn<PaginatedClasses>({
      entity: 'classes',
      queryKey,
      fetch: async (signal) => {
        const first = await apiClient.get<PaginatedClasses>('/classes', { params, signal });
        if (!wantsAll || first.data.totalPages <= 1) return first;
        const rest = await Promise.all(
          Array.from({ length: first.data.totalPages - 1 }, (_, i) =>
            apiClient.get<PaginatedClasses>('/classes', {
              params: { ...params, page: i + 2 },
              signal,
            }),
          ),
        );
        const data = [first.data.data, ...rest.map((res) => res.data.data)].flat();
        return { ...first, data: { ...first.data, data, page: 1, totalPages: 1 } };
      },
    }),
    retry: shouldRetryQuery,
    // [8.14.6] Filter/page/sort changes keep the previous page's rows on
    // screen (and `isFetching` true) instead of the whole table collapsing
    // to one "Loading…" row height. v5 dropped `keepPreviousData: true`;
    // this is its replacement.
    placeholderData: keepPreviousData,
  });
}

export function useClasses(filters: ClassListFilters = {}, options: { enabled?: boolean } = {}) {
  return useQuery({ ...classesQueryOptions(filters), ...options });
}

/** [pr-fix #1035] `CLASS_FILTER_LIMIT`'s "whole list fits one page"
 * assumption breaks for a large school — this fetches every page instead
 * of relying on a single 100-row request. For a filter picker that
 * genuinely needs every class (the People bulk teaching-assignments view),
 * not a paged list screen; skips the offline cache `classesQueryOptions`
 * uses, since these all-pages callers only work online anyway. */
export function allClassesQueryOptions(filters: { academic_year_id?: string } = {}) {
  return queryOptions({
    queryKey: [...classKeys.lists(), 'all-pages', filters] as const,
    queryFn: ({ signal }) =>
      fetchAllPages((page) =>
        apiClient
          .get<PaginatedClasses>('/classes', {
            params: { ...filters, limit: CLASS_FILTER_LIMIT, page },
            signal,
          })
          .then((res) => res.data),
      ),
    retry: shouldRetryQuery,
  });
}

export function useAllClasses(options: { enabled?: boolean; academicYearId?: string } = {}) {
  const { academicYearId, ...rest } = options;
  return useQuery({
    ...allClassesQueryOptions(academicYearId ? { academic_year_id: academicYearId } : {}),
    ...rest,
  });
}

export function classQueryOptions(id: string) {
  return queryOptions({
    queryKey: classKeys.detail(id),
    queryFn: async () => {
      const res = await apiClient.get<Class>(`/classes/${id}`);
      return res.data;
    },
    retry: shouldRetryQuery,
  });
}

export function useClass(id: string | undefined) {
  return useQuery({ ...classQueryOptions(id ?? ''), enabled: id !== undefined });
}

/** Own key branch (`[...classKeys.all, 'sections', classId]`), not
 * `classKeys.detail(classId)` — a class's sections are a nested
 * collection with their own CRUD lifecycle, not a field of the class
 * itself, so they need to be invalidatable independently of the class
 * detail query. Exported (not just used internally) so section mutations
 * below can target the same key without re-deriving it. */
export function classSectionsKey(classId: string | undefined) {
  return [...classKeys.all, 'sections', classId] as const;
}

/** `GET /classes/:classId/sections` returns a plain array, not the
 * `{ data, total, ... }` list envelope — see `classes.controller.ts`'s
 * `SectionService.findAllByClass`, which has no pagination of its own
 * because a class's section count is always small (a handful of letters,
 * never hundreds of rows). Response now carries `enrolled_count` per
 * section (see `ClassSectionWithCount` above) — `SectionService.findAll`
 * already returns it, so this is a type-only change, not a new request. */
export function classSectionsQueryOptions(classId: string | undefined) {
  const queryKey = classSectionsKey(classId);
  return queryOptions({
    queryKey,
    // [8.12.3] offline read cache — see `studentsQueryOptions`.
    queryFn: offlineCachedQueryFn<ClassSectionWithCount[]>({
      entity: 'class-sections',
      queryKey,
      fetch: (signal) =>
        apiClient.get<ClassSectionWithCount[]>(`/classes/${classId}/sections`, { signal }),
    }),
    enabled: classId !== undefined,
    retry: shouldRetryQuery,
  });
}

export function useClassSections(classId: string | undefined) {
  return useQuery(classSectionsQueryOptions(classId));
}

/** [29.0] `SectionService.listSectionTeachers`'s response shape, mirrored
 * from `classes.service.ts`'s own `SectionTeacherAssignment` — same
 * "no `@ApiResponse` decoration" gap `ClassTeacher` above documents.
 * `subject_id`/`subject_name` are `null` for a class-teacher row. */
export interface SectionTeacherAssignment {
  id: string;
  teacher_id: string;
  employee_id: string;
  full_name: string;
  section_id: string;
  section_name: string;
  subject_id: string | null;
  subject_name: string | null;
  assignment_type: 'CLASS_TEACHER' | 'ASSISTANT_CLASS_TEACHER' | 'SUBJECT_TEACHER';
}

export type AssignTeacherInput = components['schemas']['AssignTeacherDto'];

/** [29.0] Own key branch, same reasoning as `classSectionsKey` — a
 * section's teacher assignments are invalidated independently of (but
 * alongside) other teacher caches. */
function sectionTeachersKey(classId: string, sectionId: string) {
  return [...classKeys.all, 'section-teachers', classId, sectionId] as const;
}

export function sectionTeachersQueryOptions(classId: string, sectionId: string) {
  return queryOptions({
    queryKey: sectionTeachersKey(classId, sectionId),
    queryFn: async ({ signal }) => {
      const res = await apiClient.get<SectionTeacherAssignment[]>(
        `/classes/${classId}/sections/${sectionId}/teachers`,
        { signal },
      );
      return res.data;
    },
    retry: shouldRetryQuery,
  });
}

export function useSectionTeachers(classId: string, sectionId: string) {
  return useQuery(sectionTeachersQueryOptions(classId, sectionId));
}

/** [29.0] Assign a teacher to a section (class-teacher or subject-teacher,
 * per `AssignTeacherDto.subject_id`'s presence). Invalidates the
 * section-scoped list, and the teacher-assignments
 * prefix (`teacherAssignmentsQueryOptions`, `teachers.ts`) — a broad-prefix
 * invalidation rather than one exact teacher_id, since D3's auto-replace
 * can also silently drop a *different* teacher's class-teacher row, whose
 * Staff-detail cache would otherwise go stale too. */
export function useAssignTeacher(classId: string, sectionId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: AssignTeacherInput) => {
      const res = await apiClient.post<SectionTeacherAssignment>(
        `/classes/${classId}/sections/${sectionId}/teachers`,
        input,
      );
      return res.data;
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: sectionTeachersKey(classId, sectionId) });
      void queryClient.invalidateQueries({ queryKey: [...teacherKeys.all, 'assignments'] });
      void queryClient.invalidateQueries({ queryKey: myClassKeys.all });
    },
  });
}

export function useUnassignTeacher(classId: string, sectionId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (assignmentId: string) => {
      await apiClient.delete(`/classes/${classId}/sections/${sectionId}/teachers/${assignmentId}`);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: sectionTeachersKey(classId, sectionId) });
      void queryClient.invalidateQueries({ queryKey: [...teacherKeys.all, 'assignments'] });
      void queryClient.invalidateQueries({ queryKey: myClassKeys.all });
    },
  });
}

/** [#1026 gap fix] Unbound counterparts of `useAssignTeacher`/
 * `useUnassignTeacher` above — those take `classId`/`sectionId` at hook
 * construction, fine for a section-scoped screen, but unusable from the
 * Staff detail tab where a teacher's assignments span multiple
 * classes/sections. Same endpoints, `classId`/`sectionId` per call
 * instead. Invalidates the section/class lists above *and* the teacher's
 * own assignments list (`teacherAssignmentsQueryOptions`, `teachers.ts`) —
 * the only caller that reads all three. Broad-prefix invalidation, not one
 * exact `teacher_id`, matching `useAssignTeacher`'s same reasoning: D3's
 * auto-replace can silently drop a *different* teacher's class-teacher
 * row, whose Staff-detail cache would otherwise go stale too. */
export function useAssignTeacherAssignment() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: {
      classId: string;
      sectionId: string;
      teacher_id: string;
      subject_id?: string;
      assignment_type?: AssignTeacherInput['assignment_type'];
    }) => {
      const { classId, sectionId, ...body } = input;
      const res = await apiClient.post<SectionTeacherAssignment>(
        `/classes/${classId}/sections/${sectionId}/teachers`,
        body,
      );
      return res.data;
    },
    onSuccess: (_data, { classId, sectionId }) => {
      void queryClient.invalidateQueries({ queryKey: sectionTeachersKey(classId, sectionId) });
      void queryClient.invalidateQueries({ queryKey: [...teacherKeys.all, 'assignments'] });
      void queryClient.invalidateQueries({ queryKey: myClassKeys.all });
    },
  });
}

export function useUnassignTeacherAssignment() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: { classId: string; sectionId: string; assignmentId: string }) => {
      await apiClient.delete(
        `/classes/${input.classId}/sections/${input.sectionId}/teachers/${input.assignmentId}`,
      );
    },
    onSuccess: (_data, { classId, sectionId }) => {
      void queryClient.invalidateQueries({ queryKey: sectionTeachersKey(classId, sectionId) });
      // No teacher_id on unassign's input — invalidate broadly by matching
      // key prefix instead of one exact teacher.
      void queryClient.invalidateQueries({ queryKey: [...teacherKeys.all, 'assignments'] });
      void queryClient.invalidateQueries({ queryKey: myClassKeys.all });
    },
  });
}

export function useCreateClass() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: CreateClassInput) => {
      const res = await apiClient.post<Class>('/classes', input);
      return res.data;
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: classKeys.lists() });
    },
  });
}

export function useUpdateClass(id: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: UpdateClassInput) => {
      const res = await apiClient.patch<Class>(`/classes/${id}`, input);
      return res.data;
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: classKeys.detail(id) });
      void queryClient.invalidateQueries({ queryKey: classKeys.lists() });
    },
  });
}

export function useDeleteClass() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => {
      await apiClient.delete(`/classes/${id}`);
    },
    onSuccess: (_data, id) => {
      void queryClient.invalidateQueries({ queryKey: classKeys.lists() });
      queryClient.removeQueries({ queryKey: classKeys.detail(id) });
    },
  });
}

/** Every section mutation invalidates both this class's sections list
 * *and* `classKeys.lists()` — the classes list's own row shows a section
 * count (see `classes/index.tsx`), so a section create/delete has to
 * refresh that row too, not just the expanded panel that triggered it. */
export function useCreateSection(classId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: CreateSectionInput) => {
      const res = await apiClient.post<ClassSection>(`/classes/${classId}/sections`, input);
      return res.data;
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: classSectionsKey(classId) });
      void queryClient.invalidateQueries({ queryKey: classKeys.lists() });
    },
  });
}

export function useUpdateSection(classId: string, sectionId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: UpdateSectionInput) => {
      const res = await apiClient.patch<ClassSection>(
        `/classes/${classId}/sections/${sectionId}`,
        input,
      );
      return res.data;
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: classSectionsKey(classId) });
      void queryClient.invalidateQueries({ queryKey: classKeys.lists() });
    },
  });
}

export function useDeleteSection(classId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (sectionId: string) => {
      await apiClient.delete(`/classes/${classId}/sections/${sectionId}`);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: classSectionsKey(classId) });
      void queryClient.invalidateQueries({ queryKey: classKeys.lists() });
    },
  });
}
