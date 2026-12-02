"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import {
  DisplaySectionActivityBodySchema,
  FeedbackActivityBodySchema,
  type FeedbackActivityGroupSettings,
  LessonActivitiesSchema,
  LessonActivitySchema,
  LessonJobResponseSchema,
  McqActivityBodySchema,
  ReviewOthersWorkActivityBodySchema,
  ShareMyWorkActivityBodySchema,
  ShortTextActivityBodySchema,
} from "@/types";
import { query, withDbClient } from "@/lib/db";
import {
  assertScAllowedForActivity,
  type Queryable,
  UnitCurriculumMismatchError,
} from "@/lib/curriculum/unit-curriculum-guard";
import {
  recalculateActivityMaxMarks,
  recalculateGroupItemsMaxMarks,
  recalculateMatcherMaxMarks,
  rescaleStoredMarks,
} from "@/lib/scoring/derive-max-marks";
import { withTelemetry } from "@/lib/telemetry";
import {
  isLegacyActivityType,
  isPracticalAssessmentType,
  isQuestionMarkedActivityType,
  isScorableActivityType,
  legacyActivityTypeMessage,
  normalizeActivityType,
} from "@/dino.config";
import {
  defaultPracticalBody,
  practicalBodyProblem,
} from "@/lib/powerpoint-assessment/evidence-spec";
import { applyUploadSlotChange } from "@/lib/powerpoint-assessment/slot-changes";
import type { PracticalAssessmentType } from "@/lib/practical-assessment/types";
import { enqueueLessonMutationJob } from "@/lib/lesson-job-runner";
import { requireRole } from "@/lib/auth";

/** Set by the paper file upload and the fold, never by a body save. */
// Set by their own paths, never by a body save: the paper files (their upload),
// the fold marker (the fold) and a database assessment's rule marking mode
// (setRuleMarkingMode, which checks every question has rules).
const PAPER_OWNED_BODY_KEYS = ["questionPaperPath", "markSchemePath", "foldedFromAssessmentIds", "ruleMarking"] as const;

/**
 * An assessment paper's or practical assessment's body as a body save leaves
 * it: the stored body with the given one over it, the paper-owned keys as
 * stored (set or absent), and (a practical assessment) a setting sent as
 * null cleared.
 */
function mergeQuestionMarkedBody(type: string, storedBody: unknown, given: Record<string, unknown>) {
  const stored = (storedBody && typeof storedBody === "object" ? storedBody : {}) as Record<string, unknown>;
  const next: Record<string, unknown> = { ...stored, ...given };
  for (const key of PAPER_OWNED_BODY_KEYS) {
    if (stored[key] !== undefined) next[key] = stored[key];
    else delete next[key];
  }
  if (isPracticalAssessmentType(type)) {
    for (const [key, value] of Object.entries(next)) {
      if (value === null) delete next[key];
    }
  }
  return next;
}

const ActivityByIdReturnValue = z.object({
  data: z
    .object({
      activity_id: z.string(),
      lesson_id: z.string(),
      active: z.boolean().nullable(),
    })
    .nullable(),
  error: z.string().nullable(),
});

export async function readActivityByIdAction(activityId: string) {
  try {
    const { rows } = await query<{
      activity_id: string;
      lesson_id: string;
      active: boolean | null;
    }>(
      `
        select activity_id, lesson_id, active
        from activities
        where activity_id = $1
        limit 1
      `,
      [activityId],
    );

    return ActivityByIdReturnValue.parse({
      data: rows[0] ?? null,
      error: null,
    });
  } catch (error) {
    console.error("[v0] Failed to read activity by id:", error);
    const message = error instanceof Error
      ? error.message
      : "Unable to read activity.";
    return ActivityByIdReturnValue.parse({
      data: null,
      error: message,
    });
  }
}

const LessonActivitiesReturnValue = z.object({
  data: LessonActivitiesSchema.nullable(),
  error: z.string().nullable(),
});

const CreateActivityInputSchema = z.object({
  title: z.string().optional(),
  type: z.string().min(1),
  bodyData: z.unknown().nullable().optional(),
  isSummative: z.boolean().optional(),
  successCriteriaIds: z.array(z.string().min(1)).optional(),
  maxMarks: z.number().int().min(1).optional(),
  /**
   * Place the new activity next to an existing one instead of at the end.
   * Given as a neighbour rather than a number so the slot is resolved inside
   * the transaction: a position computed on the client goes stale the moment
   * anything else is inserted or reordered.
   */
  insertRelativeTo: z
    .object({
      activityId: z.string().min(1),
      placement: z.enum(["above", "below"]),
    })
    .optional(),
});

const UpdateActivityInputSchema = z.object({
  title: z.string().optional(),
  type: z.string().min(1).optional(),
  bodyData: z.unknown().nullable().optional(),
  isSummative: z.boolean().optional(),
  successCriteriaIds: z.array(z.string().min(1)).optional(),
  maxMarks: z.number().int().min(1).optional(),
});

const ReorderActivityInputSchema = z
  .array(
    z.object({
      activityId: z.string(),
      orderBy: z.number(),
    }),
  )
  .max(200);

export async function listLessonActivitiesAction(
  lessonId: string,
  options?: { authEndTime?: number | null; routeTag?: string },
) {
  const routeTag = options?.routeTag ?? "/lessons:activities";

  return withTelemetry(
    {
      routeTag,
      functionName: "listLessonActivitiesAction",
      params: { lessonId },
      authEndTime: options?.authEndTime ?? null,
    },
    async () => {
      let data: Array<Record<string, unknown>> = [];
      try {
        const { rows } = await query(
          `
            select *
            from activities
            where lesson_id = $1
              and active = true
            order by order_by asc nulls first, title asc
          `,
          [lessonId],
        );
        data = rows ?? [];
      } catch (error) {
        console.error("[v0] Failed to list lesson activities:", error);
        const message = error instanceof Error
          ? error.message
          : "Unable to list activities.";
        return LessonActivitiesReturnValue.parse({
          data: null,
          error: message,
        });
      }

      const sorted = (data ?? []).sort((a, b) => {
        const aOrder = typeof a.order_by === "number"
          ? a.order_by
          : Number.MAX_SAFE_INTEGER;
        const bOrder = typeof b.order_by === "number"
          ? b.order_by
          : Number.MAX_SAFE_INTEGER;
        if (aOrder !== bOrder) {
          return aOrder - bOrder;
        }
        const aTitle = typeof a.title === "string" ? a.title : "";
        const bTitle = typeof b.title === "string" ? b.title : "";
        return aTitle.localeCompare(bTitle);
      });

      const { data: enriched, error: scError } =
        await enrichActivitiesWithSuccessCriteria(sorted);

      if (scError) {
        console.error(
          "[v0] Failed to read activity success criteria:",
          scError,
        );
        return LessonActivitiesReturnValue.parse({
          data: null,
          error: scError,
        });
      }

      const sanitizedActivities = (enriched ?? []).map((activity) => {
        const activityType = typeof activity.type === "string"
          ? activity.type
          : null;
        return isScorableActivityType(activityType)
          ? activity
          : { ...activity, is_summative: false };
      });

      return LessonActivitiesReturnValue.parse({
        data: sanitizedActivities,
        error: null,
      });
    },
  );
}

export async function createLessonActivityAction(
  unitId: string,
  lessonId: string,
  input: z.infer<typeof CreateActivityInputSchema>,
) {
  await requireRole("teacher");
  const payload = CreateActivityInputSchema.parse(input);

  if (isLegacyActivityType(payload.type)) {
    return { success: false, error: legacyActivityTypeMessage(payload.type), data: null };
  }

  const normalizedBody = isPracticalAssessmentType(payload.type) && payload.bodyData == null
    ? { success: true as const, bodyData: {} as unknown }
    : normalizeActivityBody(payload.type, payload.bodyData);

  if (!normalizedBody.success) {
    return { success: false, error: normalizedBody.error, data: null };
  }

  // A practical assessment cannot exist without its upload slots: one that
  // arrives without any starts with its type's default slots (a PowerPoint
  // assessment the presentation alone). Its paper files are set by their
  // upload, never by a body.
  if (isPracticalAssessmentType(payload.type)) {
    const practicalType = normalizeActivityType(payload.type) as PracticalAssessmentType;
    const given = normalizedBody.bodyData && typeof normalizedBody.bodyData === "object" &&
        !Array.isArray(normalizedBody.bodyData)
      ? { ...(normalizedBody.bodyData as Record<string, unknown>) }
      : {};
    for (const key of PAPER_OWNED_BODY_KEYS) delete given[key];
    if (given.uploadSlots === undefined) {
      given.uploadSlots = defaultPracticalBody(practicalType).uploadSlots;
    }
    const problem = practicalBodyProblem(given, practicalType);
    if (problem) return { success: false, error: problem, data: null };
    normalizedBody.bodyData = given;
  }

  const successCriteriaIds = normalizeSuccessCriteriaIds(
    payload.successCriteriaIds,
  );

  // An assessment paper starts empty: its criteria and max_marks follow the
  // questions, which are added once the activity exists.
  if (isQuestionMarkedActivityType(payload.type) && successCriteriaIds.length > 0) {
    return {
      success: false,
      error: "An assessment paper's success criteria come from its questions. Create it first, then add questions.",
      data: null,
    };
  }

  const isSummativeAllowed = isScorableActivityType(payload.type);
  const isSummativeRequested = payload.isSummative ?? isSummativeAllowed;

  if (isSummativeRequested && !isSummativeAllowed) {
    return {
      success: false,
      error: "Only scorable activity types can be marked as assessments.",
      data: null,
    };
  }

  let createdActivity: Record<string, unknown> | null = null;

  try {
    await withDbClient(async (client) => {
      let nextOrder: number;

      if (payload.insertRelativeTo) {
        const { rows: neighbourRows } = await client.query(
          `select order_by from activities where activity_id = $1 and lesson_id = $2`,
          [payload.insertRelativeTo.activityId, lessonId],
        );
        const neighbourOrder = neighbourRows[0]?.order_by;
        if (typeof neighbourOrder !== "number") {
          throw new Error("Could not find the activity to insert next to.");
        }

        // "above" takes the neighbour's own slot; "below" takes the one after.
        nextOrder = payload.insertRelativeTo.placement === "above"
          ? neighbourOrder
          : neighbourOrder + 1;

        // Free the slot by pushing everything from it down. order_by has no
        // unique constraint, so this is one statement and needs no ordering
        // dance; the gap it leaves behind above is harmless because nothing
        // reads order_by as a dense sequence.
        await client.query(
          `update activities set order_by = order_by + 1
            where lesson_id = $1 and order_by >= $2`,
          [lessonId, nextOrder],
        );
      } else {
        const { rows: maxOrderRows } = await client.query(
          `
            select order_by
            from activities
            where lesson_id = $1
            order by order_by desc nulls last
            limit 1
          `,
          [lessonId],
        );

        const maxOrder = maxOrderRows[0]?.order_by;
        nextOrder = typeof maxOrder === "number" ? maxOrder + 1 : 0;
      }

      const defaultMaxMarks = payload.type === "short-text-question" ? 3 : 1;
      const maxMarks = isQuestionMarkedActivityType(payload.type)
        ? 1
        : payload.maxMarks ?? defaultMaxMarks;

      const { rows } = await client.query(
        `
          insert into activities (
            lesson_id, title, type, body_data, is_summative, order_by, max_marks, active
          )
          values ($1, $2, $3, $4, $5, $6, $7, true)
          returning *
        `,
        [
          lessonId,
          payload.title,
          payload.type,
          normalizedBody.bodyData,
          isSummativeAllowed ? isSummativeRequested : false,
          nextOrder,
          maxMarks,
        ],
      );

      createdActivity = rows[0] ?? null;

      if (!createdActivity) {
        throw new Error("Unable to create lesson activity.");
      }

      if (successCriteriaIds.length > 0) {
        const newActivityId = createdActivity.activity_id as string;
        for (const scId of successCriteriaIds) {
          await assertScAllowedForActivity(client, newActivityId, scId);
        }
        await client.query(
          `
            insert into activity_success_criteria (activity_id, success_criteria_id)
            select $1, unnest($2::text[])
          `,
          [createdActivity.activity_id, successCriteriaIds],
        );
        await recalculateActivityMaxMarks(client, newActivityId);
        await recalculateMatcherMaxMarks(client, newActivityId);
        await recalculateGroupItemsMaxMarks(client, newActivityId);
        const { rows: refreshed } = await client.query(
          "select * from activities where activity_id = $1",
          [newActivityId],
        );
        createdActivity = refreshed[0] ?? createdActivity;
      }
    });
  } catch (error) {
    if (error instanceof UnitCurriculumMismatchError) {
      return { success: false, error: error.message, data: null };
    }
    console.error("[v0] Failed to create lesson activity:", error);
    const message = error instanceof Error
      ? error.message
      : "Unable to create lesson activity.";
    return { success: false, error: message, data: null };
  }

  const { data: hydratedRows, error: hydrationError } =
    await enrichActivitiesWithSuccessCriteria(
      createdActivity ? [createdActivity] : [],
    );

  if (hydrationError) {
    console.error(
      "[v0] Failed to hydrate created activity success criteria:",
      hydrationError,
    );
    return { success: false, error: hydrationError, data: null };
  }

  const hydratedActivity = (hydratedRows[0] ?? createdActivity) as
    | Record<string, unknown>
    | null;
  if (!hydratedActivity) {
    return {
      success: false,
      error: "Unable to load created activity.",
      data: null,
    };
  }

  const normalizedActivity: Record<string, unknown> = {
    ...hydratedActivity,
    success_criteria_ids:
      Array.isArray(
          (hydratedActivity as Record<string, unknown>)?.success_criteria_ids,
        )
        ? (hydratedActivity as Record<string, unknown>).success_criteria_ids
        : successCriteriaIds,
    success_criteria:
      (hydratedActivity as Record<string, unknown>)?.success_criteria ?? [],
  };

  queueMicrotask(() => {
    revalidatePath(`/units/${unitId}`);
  });

  return {
    success: true,
    data: LessonActivitySchema.parse(normalizedActivity),
  };
}

export async function updateLessonActivityAction(
  unitId: string,
  lessonId: string,
  activityId: string,
  input: z.infer<typeof UpdateActivityInputSchema>,
) {
  await requireRole("teacher");
  const payload = UpdateActivityInputSchema.parse(input);
  const updates: Record<string, unknown> = {};

  const nextSuccessCriteriaIds = payload.successCriteriaIds !== undefined
    ? normalizeSuccessCriteriaIds(payload.successCriteriaIds)
    : null;

  let existing: any = null;
  try {
    const { rows } = await query(
      `
        select *
        from activities
        where activity_id = $1 and lesson_id = $2
        limit 1
      `,
      [activityId, lessonId],
    );
    existing = rows[0] ?? null;
    if (!existing) {
      return { success: false, error: "Activity not found.", data: null };
    }
  } catch (error) {
    console.error("[v0] Failed to load activity for update:", error);
    const message = error instanceof Error
      ? error.message
      : "Unable to load activity.";
    return { success: false, error: message, data: null };
  }

  const finalType = typeof payload.type === "string"
    ? payload.type
    : existing.type;
  const isSummativeAllowed = isScorableActivityType(finalType);
  const requestedSummative = payload.isSummative;

  if (requestedSummative === true && !isSummativeAllowed) {
    return {
      success: false,
      error: "Only scorable activity types can be marked as assessments.",
      data: null,
    };
  }

  const normalizedBody = (() => {
    if (payload.bodyData !== undefined) {
      return normalizeActivityBody(finalType, payload.bodyData);
    }

    if (payload.type !== undefined) {
      return normalizeActivityBody(finalType, existing.body_data, {
        allowFallback: true,
      });
    }

    return { success: true as const, bodyData: existing.body_data };
  })();

  if (!normalizedBody.success) {
    return { success: false, error: normalizedBody.error, data: null };
  }

  // Questions, pupils' files and question marks belong to the activity; neither
  // side of a type change could keep them coherent, nor could a change between
  // an assessment paper and a PowerPoint assessment.
  if (
    finalType !== existing.type &&
    (isQuestionMarkedActivityType(finalType) || isQuestionMarkedActivityType(existing.type))
  ) {
    return {
      success: false,
      error: "An activity cannot be changed to or from an assessment paper or PowerPoint assessment. Create a new activity instead.",
      data: null,
    };
  }

  let givenQuestionMarkedBody: Record<string, unknown> | null = null;
  if (isQuestionMarkedActivityType(finalType)) {
    // An assessment paper or PowerPoint assessment is out of the sum of its questions.
    if (payload.maxMarks !== undefined && payload.maxMarks !== existing.max_marks) {
      return {
        success: false,
        error: "This activity's marks are the sum of its questions. Change the questions instead.",
        data: null,
      };
    }
    // The sheet saves only what it sends (the instructions); the paper's other
    // settings are saved from the editor and kept. The paper files and the
    // fold marker are saved by their own paths. A body saved from the editor,
    // possibly opened before an upload, neither drops nor sets them: the
    // stored values always win. A practical assessment's editor clears a
    // setting (the evidence template, the starting database) by sending it as
    // null. Merged here to
    // check it, and again from the locked row when it is written, so an upload
    // landing in between is kept.
    if (normalizedBody.bodyData && typeof normalizedBody.bodyData === "object") {
      givenQuestionMarkedBody = normalizedBody.bodyData as Record<string, unknown>;
      normalizedBody.bodyData = mergeQuestionMarkedBody(finalType, existing.body_data, givenQuestionMarkedBody);
    }
  }

  if (isPracticalAssessmentType(finalType) && payload.bodyData !== undefined) {
    const problem = practicalBodyProblem(
      normalizedBody.bodyData,
      normalizeActivityType(finalType) as PracticalAssessmentType,
    );
    if (problem) return { success: false, error: problem, data: null };
  }

  if (payload.title !== undefined) {
    updates.title = payload.title;
  }
  if (payload.type !== undefined) {
    updates.type = payload.type;
  }
  if (payload.bodyData !== undefined || payload.type !== undefined) {
    updates.body_data = normalizedBody.bodyData;
  }
  if (!isSummativeAllowed) {
    updates.is_summative = false;
  } else if (requestedSummative !== undefined) {
    updates.is_summative = requestedSummative ?? false;
  }
  if (payload.maxMarks !== undefined) {
    updates.max_marks = payload.maxMarks;
  }

  if (Object.keys(updates).length === 0) {
    if (nextSuccessCriteriaIds === null) {
      return { success: true, data: null };
    }
  }

  let updatedActivityRow = existing;

  if (Object.keys(updates).length > 0) {
    const setFragments: string[] = [];
    const values: unknown[] = [];
    let idx = 1;
    let bodyIndex = -1;
    for (const [key, value] of Object.entries(updates)) {
      if (key === "body_data") bodyIndex = values.length;
      setFragments.push(`${key} = $${idx++}`);
      values.push(value);
    }
    values.push(activityId);
    values.push(lessonId);

    const updateSql = `
      update activities
      set ${setFragments.join(", ")}
      where activity_id = $${idx} and lesson_id = $${idx + 1}
      returning *
    `;
    try {
      if (givenQuestionMarkedBody && bodyIndex >= 0) {
        // Written from the row as it is now, locked: a paper or mark scheme
        // uploaded since it was read above is kept. On a PowerPoint
        // (or database) assessment the questions' evidence names the upload slots: a slot
        // it reads cannot go or change kind, and a rename is carried into the
        // evidence and the pupils' files, all with the save.
        const given = givenQuestionMarkedBody;
        const slotProblem = await withDbClient(async (client) => {
          await client.query("begin");
          try {
            const { rows: locked } = await client.query<{ body_data: unknown }>(
              "select body_data from activities where activity_id = $1 and lesson_id = $2 for update",
              [activityId, lessonId],
            );
            const lockedBody = locked[0] ? locked[0].body_data : existing.body_data;
            const body = mergeQuestionMarkedBody(finalType, lockedBody, given);
            values[bodyIndex] = body;
            if (isPracticalAssessmentType(finalType)) {
              const { errors } = await applyUploadSlotChange(client, activityId, lockedBody, body, {
                rename: true,
                type: normalizeActivityType(finalType) as PracticalAssessmentType,
              });
              if (errors.length > 0) {
                await client.query("rollback");
                return `These upload slots no longer fit the questions' evidence: ${errors.join(" ")} Change those questions' evidence first.`;
              }
            }
            const { rows } = await client.query(updateSql, values);
            updatedActivityRow = rows[0] ?? updatedActivityRow;
            await client.query("commit");
            return null;
          } catch (error) {
            await client.query("rollback");
            throw error;
          }
        });
        if (slotProblem) return { success: false, error: slotProblem, data: null };
      } else {
        const { rows } = await query(updateSql, values);
        updatedActivityRow = rows[0] ?? updatedActivityRow;
      }
    } catch (error) {
      console.error("[v0] Failed to update lesson activity:", error);
      const message = error instanceof Error
        ? error.message
        : "Unable to update activity.";
      return { success: false, error: message, data: null };
    }

    // A matcher is worth one mark per pair, so editing the pairs changes what
    // it is out of.
    if (updates.body_data !== undefined) {
      try {
        if (updatedActivityRow.type === "matcher") {
          await recalculateMatcherMaxMarks({ query } as Queryable, activityId);
        } else if (updatedActivityRow.type === "group-items") {
          await recalculateGroupItemsMaxMarks({ query } as Queryable, activityId);
        }
      } catch (error) {
        console.error("[v0] Failed to recalculate max_marks:", error);
      }
    }

    // A hand-set max_marks moves the denominator under marks that are already
    // stored, so the marks have to move with it or a pupil on full marks drops
    // to a fraction of them. For an activity WITH criteria the recalculate
    // below does this; this covers the ones without, where it is a no-op.
    if (updates.max_marks !== undefined) {
      try {
        await rescaleStoredMarks(
          { query } as Queryable,
          activityId,
          typeof existing.max_marks === "number" ? existing.max_marks : null,
          typeof updatedActivityRow.max_marks === "number"
            ? updatedActivityRow.max_marks
            : null,
        );
      } catch (error) {
        console.error("[v0] Failed to rescale stored marks:", error);
      }
    }
  }

  if (nextSuccessCriteriaIds !== null) {
    try {
      const { rows: existingLinksRows } = await query<
        { success_criteria_id: string }
      >(
        "select success_criteria_id from activity_success_criteria where activity_id = $1",
        [activityId],
      );

      const existingIds = Array.from(
        new Set(
          (existingLinksRows ?? [])
            .map((row) => row?.success_criteria_id)
            .filter((id): id is string =>
              typeof id === "string" && id.trim().length > 0
            ),
        ),
      );

      const toInsert = nextSuccessCriteriaIds.filter((id) =>
        !existingIds.includes(id)
      );
      const toDelete = existingIds.filter((id) =>
        !nextSuccessCriteriaIds.includes(id)
      );

      // An assessment paper's criteria follow its questions
      // (setAssessmentQuestions); sending back the same set is harmless.
      if (
        isQuestionMarkedActivityType(updatedActivityRow.type) &&
        (toInsert.length > 0 || toDelete.length > 0)
      ) {
        return {
          success: false,
          error: "An assessment paper's success criteria come from its questions. Change the questions' criteria instead.",
          data: null,
        };
      }

      if (toDelete.length > 0) {
        await query(
          `
            delete from activity_success_criteria
            where activity_id = $1 and success_criteria_id = any($2::text[])
          `,
          [activityId, toDelete],
        );
      }

      if (toInsert.length > 0) {
        const dbHandle = { query } as unknown as Queryable;
        for (const scId of toInsert) {
          await assertScAllowedForActivity(dbHandle, activityId, scId);
        }
        await query(
          `
            insert into activity_success_criteria (activity_id, success_criteria_id)
            select $1, unnest($2::text[])
          `,
          [activityId, toInsert],
        );
      }

      if (toInsert.length > 0 || toDelete.length > 0) {
        await recalculateActivityMaxMarks({ query } as Queryable, activityId);
      }
    } catch (error) {
      if (error instanceof UnitCurriculumMismatchError) {
        return { success: false, error: error.message, data: null };
      }
      console.error(
        "[v0] Failed to update activity success criteria links:",
        error,
      );
      const message = error instanceof Error
        ? error.message
        : "Unable to update activity links.";
      return { success: false, error: message, data: null };
    }
  }

  const { data: hydratedRows, error: hydrationError } =
    await enrichActivitiesWithSuccessCriteria(
      [updatedActivityRow],
    );

  if (hydrationError) {
    console.error(
      "[v0] Failed to hydrate updated activity success criteria:",
      hydrationError,
    );
    return { success: false, error: hydrationError, data: null };
  }

  const hydratedActivity = hydratedRows[0] ?? {
    ...updatedActivityRow,
    success_criteria_ids: nextSuccessCriteriaIds ?? [],
    success_criteria: [],
  };

  queueMicrotask(() => {
    revalidatePath(`/units/${unitId}`);
    revalidatePath(`/lessons/${lessonId}`);
  });

  return { success: true, data: LessonActivitySchema.parse(hydratedActivity) };
}

export async function reorderLessonActivitiesAction(
  unitId: string,
  lessonId: string,
  input: z.infer<typeof ReorderActivityInputSchema>,
) {
  await requireRole("teacher");
  const payload = ReorderActivityInputSchema.parse(input);

  if (payload.length === 0) {
    return LessonJobResponseSchema.parse({
      status: "queued",
      jobId: null,
      message: "No activity changes detected.",
    });
  }

  const activityIds = payload.map((entry) => entry.activityId);
  try {
    const { rows: existing } = await query<{ activity_id: string }>(
      `
        select activity_id
        from activities
        where lesson_id = $1 and activity_id = any($2::text[])
      `,
      [lessonId, activityIds],
    );

    if ((existing ?? []).length !== activityIds.length) {
      return LessonJobResponseSchema.parse({
        status: "error",
        jobId: null,
        message: "Some activities were not found for this lesson.",
      });
    }
  } catch (error) {
    console.error(
      "[v0] Failed to verify lesson activities for reorder:",
      error,
    );
    return LessonJobResponseSchema.parse({
      status: "error",
      jobId: null,
      message: error instanceof Error
        ? error.message
        : "Unable to verify activities.",
    });
  }

  return enqueueLessonMutationJob({
    lessonId,
    unitId,
    type: "lesson.activities.reorder",
    message: "Activity reorder queued.",
    executor: async () => {
      await applyLessonActivitiesReorder(lessonId, payload);
      queueMicrotask(() => {
        revalidatePath(`/units/${unitId}`);
      });
    },
  });
}

async function applyLessonActivitiesReorder(
  lessonId: string,
  activities: Array<{ activityId: string; orderBy: number }>,
) {
  await withDbClient(async (client) => {
    for (const entry of activities) {
      await client.query(
        "update activities set order_by = $1 where activity_id = $2 and lesson_id = $3",
        [entry.orderBy, entry.activityId, lessonId],
      );
    }
  });
}

export async function deleteLessonActivityAction(
  unitId: string,
  lessonId: string,
  activityId: string,
) {
  await requireRole("teacher");
  try {
    await withDbClient(async (client) => {
      await client.query(
        "delete from activity_success_criteria where activity_id = $1",
        [activityId],
      );
      await client.query(
        "delete from activities where activity_id = $1 and lesson_id = $2",
        [activityId, lessonId],
      );
    });
  } catch (error) {
    console.error("[v0] Failed to delete lesson activity:", error);
    const message = error instanceof Error
      ? error.message
      : "Unable to delete lesson activity.";
    return { success: false, error: message };
  }

  queueMicrotask(() => {
    revalidatePath(`/units/${unitId}`);
  });

  return { success: true };
}

export async function uploadActivitiesFromMarkdownAction(
  unitId: string,
  lessonId: string,
  activities: Array<{
    title: string
    type: "multiple-choice-question" | "short-text-question"
    bodyData: unknown
    successCriteriaIds: string[]
  }>,
): Promise<{ success: boolean; error?: string | null; data?: { count: number } }> {
  await requireRole("teacher");

  for (const activity of activities) {
    if (activity.type === "multiple-choice-question") {
      const parsed = McqActivityBodySchema.safeParse(activity.bodyData);
      if (!parsed.success) {
        return {
          success: false,
          error: `Activity "${activity.title}" has an invalid multiple-choice body.`,
        };
      }
    } else if (activity.type === "short-text-question") {
      const parsed = ShortTextActivityBodySchema.safeParse(activity.bodyData);
      if (!parsed.success) {
        return {
          success: false,
          error: `Activity "${activity.title}" has an invalid short text body.`,
        };
      }
    } else {
      return {
        success: false,
        error: `Activity "${activity.title}" has an unsupported type "${activity.type}".`,
      };
    }
  }

  try {
    await withDbClient(async (client) => {
      await client.query("BEGIN");

      try {
        const { rows: maxOrderRows } = await client.query(
          `
            select order_by
            from activities
            where lesson_id = $1
            order by order_by desc nulls last
            limit 1
          `,
          [lessonId],
        );

        const maxOrder = maxOrderRows[0]?.order_by;
        let nextOrder = typeof maxOrder === "number" ? maxOrder + 1 : 0;

        for (const activity of activities) {
          const isSummative = isScorableActivityType(activity.type);

          const { rows } = await client.query(
            `
              insert into activities (
                lesson_id, title, type, body_data, is_summative, order_by, active
              )
              values ($1, $2, $3, $4, $5, $6, true)
              returning activity_id
            `,
            [
              lessonId,
              activity.title,
              activity.type,
              JSON.stringify(activity.bodyData),
              isSummative,
              nextOrder,
            ],
          );

          const createdId = rows[0]?.activity_id;
          if (!createdId) {
            throw new Error(`Failed to insert activity "${activity.title}".`);
          }

          if (activity.successCriteriaIds.length > 0) {
            for (const scId of activity.successCriteriaIds) {
              await assertScAllowedForActivity(client, createdId, scId);
            }
            await client.query(
              `
                insert into activity_success_criteria (activity_id, success_criteria_id)
                select $1, unnest($2::text[])
              `,
              [createdId, activity.successCriteriaIds],
            );
            await recalculateActivityMaxMarks(client, createdId);
            await recalculateMatcherMaxMarks(client, createdId);
            await recalculateGroupItemsMaxMarks(client, createdId);
          }

          nextOrder++;
        }

        await client.query("COMMIT");
      } catch (innerError) {
        await client.query("ROLLBACK");
        throw innerError;
      }
    });
  } catch (error) {
    console.error("[v0] Failed to upload activities from markdown:", error);
    const message = error instanceof Error
      ? error.message
      : "Upload failed: database error. No activities were created.";
    return { success: false, error: message };
  }

  queueMicrotask(() => {
    revalidatePath(`/units/${unitId}`);
  });

  return { success: true, data: { count: activities.length } };
}

function normalizeSuccessCriteriaIds(
  value: readonly string[] | undefined,
): string[] {
  if (!Array.isArray(value)) {
    return [];
  }

  const deduped: string[] = [];
  value.forEach((raw) => {
    if (typeof raw !== "string") {
      return;
    }
    const trimmed = raw.trim();
    if (trimmed.length === 0) {
      return;
    }
    if (!deduped.includes(trimmed)) {
      deduped.push(trimmed);
    }
  });
  return deduped;
}

async function enrichActivitiesWithSuccessCriteria(
  activities: Array<Record<string, unknown>>,
): Promise<{ data: Array<Record<string, unknown>>; error: string | null }> {
  if (activities.length === 0) {
    return {
      data: activities.map((activity) => ({
        ...activity,
        success_criteria_ids: [],
        success_criteria: [],
      })),
      error: null,
    };
  }

  const activityIds = Array.from(
    new Set(
      activities
        .map((activity) => activity.activity_id)
        .filter((id): id is string =>
          typeof id === "string" && id.trim().length > 0
        ),
    ),
  );

  if (activityIds.length === 0) {
    return {
      data: activities.map((activity) => ({
        ...activity,
        success_criteria_ids: [],
        success_criteria: [],
      })),
      error: null,
    };
  }

  try {
    const { rows: links } = await query<
      { activity_id: string; success_criteria_id: string }
    >(
      `
        select activity_id, success_criteria_id
        from activity_success_criteria
        where activity_id = any($1::text[])
      `,
      [activityIds],
    );

    const successCriteriaIds = Array.from(
      new Set(
        (links ?? [])
          .map((row) => row?.success_criteria_id)
          .filter((id): id is string =>
            typeof id === "string" && id.trim().length > 0
          ),
      ),
    );

    let successCriteriaDetails: Array<{
      success_criteria_id: string;
      learning_objective_id: string | null;
      description: string | null;
      level: number | null;
    }> = [];

    if (successCriteriaIds.length > 0) {
      const { rows: criteriaRows } = await query<{
        success_criteria_id: string;
        learning_objective_id: string | null;
        description: string | null;
        level: number | null;
      }>(
        `
          select success_criteria_id, learning_objective_id, description, level
          from success_criteria
          where success_criteria_id = any($1::text[])
        `,
        [successCriteriaIds],
      );
      successCriteriaDetails = criteriaRows ?? [];
    }

    const detailMap = new Map<
      string,
      {
        description: string | null;
        level: number | null;
        learning_objective_id: string | null;
      }
    >();
    for (const row of successCriteriaDetails ?? []) {
      if (!row?.success_criteria_id) continue;
      detailMap.set(row.success_criteria_id, {
        description: typeof row.description === "string"
          ? row.description
          : null,
        level: typeof row.level === "number" ? row.level : null,
        learning_objective_id: typeof row.learning_objective_id === "string"
          ? row.learning_objective_id
          : null,
      });
    }

    const payload = activities.map((activity) => {
      const linkedIds = (links ?? [])
        .filter((link) => link.activity_id === activity.activity_id)
        .map((link) => link.success_criteria_id);

      return {
        ...activity,
        success_criteria_ids: linkedIds,
        success_criteria: linkedIds.map((id) => {
          const details = detailMap.get(id) ?? {
            description: null,
            level: null,
            learning_objective_id: null,
          };

          const title =
            (details.description && details.description.trim().length > 0
              ? details.description.trim()
              : null) ??
              "Success criterion";

          return {
            success_criteria_id: id,
            learning_objective_id: details.learning_objective_id,
            description: details.description,
            level: details.level,
            title,
          };
        }),
      };
    });

    return { data: payload, error: null };
  } catch (error) {
    console.error(
      "[v0] Failed to load activity success criteria links/details:",
      error,
    );
    const message = error instanceof Error
      ? error.message
      : "Unable to load activity success criteria.";
    return { data: [], error: message };
  }
}

function normalizeActivityBody(
  type: string,
  bodyData: unknown,
  options?: { allowFallback?: boolean },
): { success: true; bodyData: unknown } | { success: false; error: string } {
  if (!type) {
    return { success: false, error: "Activity type is required." };
  }

  const trimmed = typeof type === "string" ? type.trim() : "";
  if (!trimmed) {
    return { success: false, error: "Activity type is required." };
  }

  switch (trimmed) {
    case "mcq": {
      const parsed = McqActivityBodySchema.safeParse(bodyData);
      if (!parsed.success) {
        return {
          success: false,
          error: "Invalid multiple-choice activity body.",
        };
      }
      return { success: true, bodyData: parsed.data };
    }
    case "short-text-question": {
      const parsed = ShortTextActivityBodySchema.safeParse(bodyData);
      if (!parsed.success) {
        return { success: false, error: "Invalid short text activity body." };
      }
      return { success: true, bodyData: parsed.data };
    }
    case "feedback": {
      const parsed = FeedbackActivityBodySchema.safeParse(bodyData);
      if (!parsed.success) {
        return { success: false, error: "Invalid feedback activity body." };
      }
      const data = parsed.data ?? null;
      return { success: true, bodyData: data };
    }
    case "share-my-work": {
      const parsed = ShareMyWorkActivityBodySchema.safeParse(bodyData);
      if (!parsed.success) {
        return {
          success: false,
          error: "Invalid share-my-work activity body.",
        };
      }
      return { success: true, bodyData: parsed.data };
    }
    case "review-others-work": {
      const parsed = ReviewOthersWorkActivityBodySchema.safeParse(bodyData);
      if (!parsed.success) {
        return {
          success: false,
          error: "Invalid review-others-work activity body.",
        };
      }
      return { success: true, bodyData: parsed.data };
    }
    case "display-section": {
      const parsed = DisplaySectionActivityBodySchema.safeParse(bodyData);
      if (!parsed.success) {
        return {
          success: false,
          error: "Invalid display-section activity body.",
        };
      }
      return { success: true, bodyData: parsed.data };
    }
    default: {
      if (options?.allowFallback && typeof bodyData !== "undefined") {
        return { success: true, bodyData };
      }
      if (bodyData === null) {
        return { success: true, bodyData: null };
      }
      if (typeof bodyData === "object" || typeof bodyData === "string") {
        return { success: true, bodyData };
      }
      return { success: false, error: "Unsupported activity body format." };
    }
  }
}

function normalizeSuccessCriteria(
  successCriteriaIds: string[],
  details: Map<string, unknown>,
) {
  const entries = successCriteriaIds.map((id) => {
    const detail = details.get(id) as any;
    const title =
      detail?.description && typeof detail.description === "string" &&
        detail.description.trim().length > 0
        ? detail.description.trim()
        : "Success criterion";

    return {
      success_criteria_id: id,
      learning_objective_id: detail?.learning_objective_id ?? null,
      description: detail?.description ?? null,
      level: detail?.level ?? null,
      title,
    };
  });

  return entries;
}
const deferRevalidate = (path: string) => {
  if (path.includes("/lessons/")) {
    return;
  }
  queueMicrotask(() => revalidatePath(path));
};
