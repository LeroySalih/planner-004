import { z } from "zod";
import { MARK_STATUSES } from "@/dino.config";
export const MarkStatusSchema = z.enum(MARK_STATUSES);

export const GroupSchema = z.object({
    group_id: z.string(),
    subject: z.string().min(1).max(255),
    join_code: z.string(),
    active: z.boolean().default(true),
    member_count: z.union([z.string(), z.number()]).transform((val) =>
        Number(val)
    ).optional(),
    /** Names of members flagged as teachers. Empty when nobody is assigned. */
    teachers: z.array(z.string()).optional(),
});

export const GroupsSchema = z.array(GroupSchema);

export type Group = z.infer<typeof GroupSchema>;
export type Groups = z.infer<typeof GroupsSchema>;
export type AssignmentChangeEvent =
    | "create"
    | "edit"
    | "delete"
    | "unit-title-click";

export const SubjectSchema = z.object({
    subject: z.string().min(1).max(255),
    active: z.boolean().default(true),
});

export const SubjectsSchema = z.array(SubjectSchema);

export type Subject = z.infer<typeof SubjectSchema>;
export type Subjects = z.infer<typeof SubjectsSchema>;

export const MarkingGuidanceSchema = z.object({
    id: z.string(),
    subject: z.string().min(1).max(255),
    title: z.string().min(1),
    content: z.string().min(1),
    active: z.boolean().default(true),
    createdAt: z.string().optional(),
});

export const MarkingGuidancesSchema = z.array(MarkingGuidanceSchema);

export type MarkingGuidance = z.infer<typeof MarkingGuidanceSchema>;
export type MarkingGuidances = z.infer<typeof MarkingGuidancesSchema>;

export const FastUiJobStatusSchema = z.enum(["queued", "completed", "error"]);

export const FastUiRealtimePayloadSchema = z.object({
    job_id: z.string(),
    status: FastUiJobStatusSchema,
    counter_value: z.number().int(),
    message: z.string().nullable().default(null),
});

export type FastUiJobStatus = z.infer<typeof FastUiJobStatusSchema>;
export type FastUiRealtimePayload = z.infer<typeof FastUiRealtimePayloadSchema>;

export const FastUiActionStateSchema = z.object({
    status: z.enum(["idle", "queued", "error"]),
    jobId: z.string().nullable(),
    message: z.string().nullable(),
});

export type FastUiActionState = z.infer<typeof FastUiActionStateSchema>;

export const UnitJobOperationSchema = z.enum(["update", "deactivate", "activate"]);

export const UnitJobStatusSchema = z.enum(["queued", "completed", "error"]);

export type UnitJobOperation = z.infer<typeof UnitJobOperationSchema>;
export type UnitJobStatus = z.infer<typeof UnitJobStatusSchema>;

export const GroupMembershipSchema = z.object({
    group_id: z.string(),
    user_id: z.string(),
    role: z.string().min(1),
    profile: z
        .object({
            user_id: z.string(),
            first_name: z.string().nullable().optional(),
            last_name: z.string().nullable().optional(),
            is_teacher: z.boolean().default(false).optional(),
            email: z.string().email().nullable().optional(),
        })
        .optional(),
});

export const GroupMembershipsSchema = z.array(GroupMembershipSchema);

export type GroupMembership = z.infer<typeof GroupMembershipSchema>;
export type GroupMemberships = z.infer<typeof GroupMembershipsSchema>;

export const GroupMembershipWithGroupSchema = GroupMembershipSchema.extend({
    group: GroupSchema.optional(),
});

export const GroupMembershipsWithGroupSchema = z.array(
    GroupMembershipWithGroupSchema,
);

export type GroupMembershipWithGroup = z.infer<
    typeof GroupMembershipWithGroupSchema
>;
export type GroupMembershipsWithGroup = z.infer<
    typeof GroupMembershipsWithGroupSchema
>;

export const ReportsPupilGroupSchema = z.object({
    group_id: z.string(),
    group_name: z.string().nullable(),
});

export const ReportsPupilListingSchema = z.object({
    pupilId: z.string(),
    pupilName: z.string(),
    pupilEmail: z.string().email().nullable().optional(),
    isTeacher: z.boolean().default(false),
    groups: z.array(ReportsPupilGroupSchema),
    fatherEmail: z.string().email().nullable().optional(),
    motherEmail: z.string().email().nullable().optional(),
});

export const ReportsPupilListingsSchema = z.array(ReportsPupilListingSchema);

export type ReportsPupilGroup = z.infer<typeof ReportsPupilGroupSchema>;
export type ReportsPupilListing = z.infer<typeof ReportsPupilListingSchema>;
export type ReportsPupilListings = z.infer<typeof ReportsPupilListingsSchema>;

export const ProfileSchema = z.object({
    user_id: z.string(),
    email: z.string().email().nullable().optional(),
    first_name: z.string().nullable(),
    last_name: z.string().nullable(),
    is_teacher: z.boolean().default(false), // Deprecated
    roles: z.array(z.string()).default(["pupil"]),
    show_experimental_activities: z.boolean().default(false),
    password_hash: z.string().optional(),
});

export const ProfilesSchema = z.array(ProfileSchema);

/** How a pupil lesson is laid out: the article ("page") or one activity per screen ("slides"). */
export const LessonViewModeSchema = z.enum(["page", "slides"]);

export const CurrentProfileSchema = ProfileSchema.extend({
    email: z.string().email().nullable(),
});

export type Profile = z.infer<typeof ProfileSchema>;
export type Profiles = z.infer<typeof ProfilesSchema>;
export type LessonViewMode = z.infer<typeof LessonViewModeSchema>;
export type CurrentProfile = z.infer<typeof CurrentProfileSchema>;

export const PupilSignInHistorySchema = z.object({
    pupil_sign_in_history_id: z.string(),
    pupil_id: z.string(),
    url: z.string().min(1),
    signed_in_at: z
        .union([z.string(), z.date()])
        .transform((
            value,
        ) => (value instanceof Date ? value.toISOString() : value)),
});

export const PupilSignInHistoriesSchema = z.array(PupilSignInHistorySchema);

export type PupilSignInHistory = z.infer<typeof PupilSignInHistorySchema>;
export type PupilSignInHistories = z.infer<typeof PupilSignInHistoriesSchema>;

export const SubmissionStatusSchema = z.enum([
    "inprogress",
    "submitted",
    "completed",
    "rejected",
]);
export type SubmissionStatus = z.infer<typeof SubmissionStatusSchema>;

export const FeedbackSchema = z.object({
    id: z.number().int(),
    user_id: z.string(),
    lesson_id: z.string(),
    success_criteria_id: z.string(),
    rating: z.number().int(),
});

export const FeedbacksSchema = z.array(FeedbackSchema);

export type Feedback = z.infer<typeof FeedbackSchema>;
export type Feedbacks = z.infer<typeof FeedbacksSchema>;

export const SubmissionSchema = z.object({
    submission_id: z.string(),
    activity_id: z.string(),
    user_id: z.string(),
    attempt_number: z.number().int().min(1),
    submitted_at: z
        .union([z.string(), z.date()])
        .transform((
            value,
        ) => (value instanceof Date ? value.toISOString() : value)),
    body: z.unknown().nullable().default(null),
    is_flagged: z.boolean().default(false),
    resubmit_requested: z.boolean().default(false),
    resubmit_note: z.string().nullable().optional(),
    mark_status: MarkStatusSchema.nullable().optional(),
    mark_error: z.string().nullable().optional(),
});

export const SubmissionsSchema = z.array(SubmissionSchema);

export type Submission = z.infer<typeof SubmissionSchema>;
export type Submissions = z.infer<typeof SubmissionsSchema>;

export const SubmissionResubmitRequestSchema = z.object({
    activity_id: z.string(),
    user_id: z.string(),
    requested: z.boolean(),
    note: z.string().nullable().optional(),
    requested_at: z
        .union([z.string(), z.date()])
        .transform((
            value,
        ) => (value instanceof Date ? value.toISOString() : value)),
    requested_by: z.string().nullable().optional(),
});

export type SubmissionResubmitRequest = z.infer<
    typeof SubmissionResubmitRequestSchema
>;

export const GroupWithMembershipSchema = GroupSchema.extend({
    members: GroupMembershipsSchema.default([]),
});

export type GroupWithMembership = z.infer<typeof GroupWithMembershipSchema>;

export const UnitSchema = z.object({
    unit_id: z.string(),
    title: z.string().min(1).max(255),
    subject: z.string().min(1).max(255),
    description: z.string().nullable(),
    year: z.number().int().min(1).max(13).nullable(),
    active: z.boolean().optional(),
});

export const UnitsSchema = z.array(UnitSchema);

export type Unit = z.infer<typeof UnitSchema>;
export type Units = z.infer<typeof UnitsSchema>;

export const UnitJobPayloadSchema = z.object({
    job_id: z.string(),
    unit_id: z.string(),
    status: UnitJobStatusSchema,
    operation: UnitJobOperationSchema,
    message: z.string().nullable().default(null),
    unit: UnitSchema.nullable().optional(),
});

export type UnitJobPayload = z.infer<typeof UnitJobPayloadSchema>;

export const UnitMutationStateSchema = z.object({
    status: z.enum(["idle", "queued", "error"]),
    jobId: z.string().nullable(),
    message: z.string().nullable(),
});

export type UnitMutationState = z.infer<typeof UnitMutationStateSchema>;

export const CurriculumSchema = z.object({
    curriculum_id: z.string(),
    subject: z.string().nullable(),
    title: z.string().min(1).max(255),
    description: z.string().nullable(),
    active: z.boolean().default(true),
});

export const CurriculaSchema = z.array(CurriculumSchema);

export type Curriculum = z.infer<typeof CurriculumSchema>;
export type Curricula = z.infer<typeof CurriculaSchema>;

export const AssessmentObjectiveSchema = z.object({
    assessment_objective_id: z.string(),
    curriculum_id: z.string().nullable(),
    unit_id: z.string().nullable(),
    code: z.string().min(1).max(10),
    title: z.string().min(1).max(255),
    order_index: z
        .union([z.number(), z.null(), z.undefined()])
        .transform((
            val,
        ) => (typeof val === "number" && Number.isFinite(val) ? val : 0)),
});

export const AssessmentObjectivesSchema = z.array(AssessmentObjectiveSchema);

export type AssessmentObjective = z.infer<typeof AssessmentObjectiveSchema>;
export type AssessmentObjectives = z.infer<typeof AssessmentObjectivesSchema>;

export const SuccessCriterionSchema = z.object({
    success_criteria_id: z.string(),
    learning_objective_id: z.string(),
    level: z.number().min(0).max(9).default(0),
    description: z.string().min(1),
    order_index: z
        .union([z.number(), z.null(), z.undefined()])
        .transform((
            val,
        ) => (typeof val === "number" && Number.isFinite(val) ? val : 0)),
    active: z.boolean().default(true),
    units: z.array(z.string()).default([]),
    sc_type: z.enum(["binary", "levelled"]).default("binary"),
    /** Ascending descriptors, lowest first. Empty for binary criteria. */
    descriptors: z.array(z.string()).default([]),
});

export const SuccessCriteriaSchema = z.array(SuccessCriterionSchema);

export type SuccessCriterion = z.infer<typeof SuccessCriterionSchema>;
export type SuccessCriteria = z.infer<typeof SuccessCriteriaSchema>;

export const SuccessCriterionUnitSchema = z.object({
    success_criteria_id: z.string(),
    unit_id: z.string(),
});

export const SuccessCriteriaUnitsSchema = z.array(SuccessCriterionUnitSchema);

export type SuccessCriterionUnit = z.infer<typeof SuccessCriterionUnitSchema>;
export type SuccessCriteriaUnits = z.infer<typeof SuccessCriteriaUnitsSchema>;

export const LessonSuccessCriterionSchema = z.object({
    lesson_id: z.string(),
    success_criteria_id: z.string(),
    title: z.string().min(1),
    description: z.string().nullable().optional(),
    level: z.number().nullable().optional(),
    learning_objective_id: z.string().nullable().optional(),
    activity_id: z.string().nullable().optional(),
    is_summative: z.boolean().nullable().optional(),
});

export const LessonSuccessCriteriaSchema = z.array(
    LessonSuccessCriterionSchema,
);

export type LessonSuccessCriterion = z.infer<
    typeof LessonSuccessCriterionSchema
>;
export type LessonSuccessCriteria = z.infer<typeof LessonSuccessCriteriaSchema>;

/**
 * A criterion is binary (0 or 1) or levelled (0..n over n ascending
 * descriptors). Intrinsic to the criterion, so it is the same everywhere the
 * criterion appears.
 */
export const ScTypeSchema = z.enum(["binary", "levelled"]);
export type ScType = z.infer<typeof ScTypeSchema>;

/** One rung of a levelled criterion. level_index runs 1..n, lowest first. */
export const SuccessCriterionDescriptorSchema = z.object({
    level_index: z.number().int().min(1),
    descriptor: z.string().min(1),
});
export type SuccessCriterionDescriptor = z.infer<
    typeof SuccessCriterionDescriptorSchema
>;

/**
 * One criterion's marks on a submission. provenance distinguishes real AI
 * assessment from teacher overrides and from pre-cutover migrated uniform fill.
 */
export const SubmissionScMarkSchema = z.object({
    success_criteria_id: z.string(),
    awarded: z.number().int().min(0),
    available: z.number().int().min(1),
    feedback: z.string().nullable().default(null),
    provenance: z.enum(["ai", "teacher", "legacy"]),
});
export type SubmissionScMark = z.infer<typeof SubmissionScMarkSchema>;

export const SubmissionScMarksSchema = z.array(SubmissionScMarkSchema);

export const ActivitySuccessCriterionSchema = z.object({
    success_criteria_id: z.string(),
    learning_objective_id: z.string().nullable().optional(),
    title: z.string().min(1),
    description: z.string().nullable().optional(),
    // NOTE: `level` is the criterion's own attainment level (the [L3] notation
    // from the curriculum builder), NOT the descriptor count. See sc_type.
    level: z.number().nullable().optional(),
    active: z.boolean().nullable().optional(),
    sc_type: ScTypeSchema.default("binary"),
    descriptors: z.array(SuccessCriterionDescriptorSchema).default([]),
});

export const ActivitySuccessCriteriaSchema = z.array(
    ActivitySuccessCriterionSchema,
);

export type ActivitySuccessCriterion = z.infer<
    typeof ActivitySuccessCriterionSchema
>;
export type ActivitySuccessCriteria = z.infer<
    typeof ActivitySuccessCriteriaSchema
>;

export const LearningObjectiveSchema = z.object({
    learning_objective_id: z.string(),
    assessment_objective_id: z.string(),
    title: z.string().min(1).max(255),
    order_index: z.number().default(0),
    active: z.boolean().default(true),
    spec_ref: z.string().nullable().optional(),
    assessment_objective_code: z.string().nullable().optional(),
    assessment_objective_title: z.string().nullable().optional(),
    assessment_objective_order_index: z.number().nullable().optional(),
    assessment_objective_curriculum_id: z.string().nullable().optional(),
    assessment_objective_unit_id: z.string().nullable().optional(),
    assessment_objective: z
        .object({
            assessment_objective_id: z.string().optional(),
            code: z.string().nullable().optional(),
            title: z.string().nullable().optional(),
            order_index: z.number().nullable().optional(),
            curriculum_id: z.string().nullable().optional(),
            unit_id: z.string().nullable().optional(),
        })
        .nullable()
        .optional(),
});

export const LearningObjectivesSchema = z.array(LearningObjectiveSchema);

export type LearningObjective = z.infer<typeof LearningObjectiveSchema>;
export type LearningObjectives = z.infer<typeof LearningObjectivesSchema>;

export const SuccessCriterionWithUnitsSchema = SuccessCriterionSchema.extend({
    success_criteria_units: SuccessCriteriaUnitsSchema.optional(),
});

export const LearningObjectiveWithCriteriaSchema = LearningObjectiveSchema
    .extend({
        success_criteria: SuccessCriteriaSchema.default([]),
    });

export const AssessmentObjectiveDetailSchema = AssessmentObjectiveSchema.extend(
    {
        learning_objectives: z.array(LearningObjectiveWithCriteriaSchema)
            .default([]),
    },
);

export const CurriculumDetailSchema = CurriculumSchema.extend({
    assessment_objectives: z.array(AssessmentObjectiveDetailSchema).default([]),
});

export type SuccessCriterionWithUnits = z.infer<
    typeof SuccessCriterionWithUnitsSchema
>;
export type LearningObjectiveWithCriteria = z.infer<
    typeof LearningObjectiveWithCriteriaSchema
>;
export type AssessmentObjectiveDetail = z.infer<
    typeof AssessmentObjectiveDetailSchema
>;
export type CurriculumDetail = z.infer<typeof CurriculumDetailSchema>;

export const LessonSchema = z.object({
    lesson_id: z.string(),
    unit_id: z.string(),
    title: z.string().min(1).max(255),
    // One short sentence for pupils on what they will achieve (migration 124).
    description: z.string().nullable().optional(),
    order_by: z.number().default(0),
    active: z.boolean().default(true),
    is_public: z.boolean().default(false),
    // 'intervention' = written for one pupil (migration 108).
    kind: z.enum(["standard", "intervention"]).optional(),
    // The sub unit it is grouped under, or null (migration 126). Planning only.
    sub_unit_id: z.string().nullable().optional(),
});

// A group of lessons within a unit (migration 126). Structure only: never
// read by reports or progress.
export const SubUnitSchema = z.object({
    sub_unit_id: z.string(),
    unit_id: z.string(),
    title: z.string().min(1).max(255),
    description: z.string().nullable(),
    active: z.boolean(),
});

export type SubUnit = z.infer<typeof SubUnitSchema>;

export const LessonsSchema = z.array(LessonSchema);

export type Lesson = z.infer<typeof LessonSchema>;
export type Lessons = z.infer<typeof LessonsSchema>;

export const LessonAssignmentSchema = z.object({
    group_id: z.string(),
    lesson_id: z.string(),
    start_date: z.string().refine((date) => !isNaN(Date.parse(date)), {
        message: "Invalid date format",
    }),
    hidden: z.boolean().nullable().optional().default(false),
    locked: z.boolean().nullable().optional().default(false),
    feedback_visible: z.boolean().nullable().optional().default(false),
});

export const LessonAssignmentsSchema = z.array(LessonAssignmentSchema);

export type LessonAssignment = z.infer<typeof LessonAssignmentSchema>;
export type LessonAssignments = z.infer<typeof LessonAssignmentsSchema>;

export const LessonFeedbackSummarySchema = z.object({
    group_id: z.string(),
    lesson_id: z.string(),
    total_pupils: z.number().int().min(0),
    positive_count: z.number().int().min(0),
    negative_count: z.number().int().min(0),
    unmarked_count: z.number().int().min(0),
});

export const LessonFeedbackSummariesSchema = z.array(
    LessonFeedbackSummarySchema,
);

export type LessonFeedbackSummary = z.infer<typeof LessonFeedbackSummarySchema>;
export type LessonFeedbackSummaries = z.infer<
    typeof LessonFeedbackSummariesSchema
>;

export const LessonAssignmentScoreSummarySchema = z.object({
    group_id: z.string(),
    lesson_id: z.string(),
    activities_average: z.number().min(0).max(1).nullable(),
});

export const LessonAssignmentScoreSummariesSchema = z.array(
    LessonAssignmentScoreSummarySchema,
);

export type LessonAssignmentScoreSummary = z.infer<
    typeof LessonAssignmentScoreSummarySchema
>;
export type LessonAssignmentScoreSummaries = z.infer<
    typeof LessonAssignmentScoreSummariesSchema
>;

export const LessonLearningObjectiveSchema = z.object({
    learning_objective_id: z.string(),
    lesson_id: z.string(),
    order_by: z.number().default(0),
    title: z.string().min(1),
    active: z.boolean().default(true),
    learning_objective: LearningObjectiveSchema.extend({
        success_criteria: SuccessCriteriaSchema.optional(),
    }).optional(),
});

export const LessonLearningObjectivesSchema = z.array(
    LessonLearningObjectiveSchema,
);

export type LessonLearningObjective = z.infer<
    typeof LessonLearningObjectiveSchema
>;
export type LessonLearningObjectives = z.infer<
    typeof LessonLearningObjectivesSchema
>;

export const LessonLinkSchema = z.object({
    lesson_link_id: z.string(),
    lesson_id: z.string(),
    url: z.string().url(),
    description: z.string().nullable(),
});

export const LessonLinksSchema = z.array(LessonLinkSchema);

export type LessonLink = z.infer<typeof LessonLinkSchema>;
export type LessonLinks = z.infer<typeof LessonLinksSchema>;

export const McqOptionSchema = z.object({
    id: z.string().min(1),
    text: z.string().max(500),
    imageUrl: z.string().nullable().optional(),
});

export const McqActivityBodySchema = z
    .object({
        question: z.string().min(1),
        imageFile: z.string().min(1).nullable().optional(),
        imageUrl: z.string().nullable().optional(),
        imageAlt: z.string().nullable().optional(),
        options: z.array(McqOptionSchema).min(2).max(4),
        correctOptionId: z.string().min(1),
    })
    .refine(
        (value) =>
            value.options.some((option) => option.id === value.correctOptionId),
        {
            message: "Correct option must match one of the provided options.",
            path: ["correctOptionId"],
        },
    );

export const LegacyMcqSubmissionBodySchema = z.object({
    optionId: z.string().min(1),
});

export const McqSubmissionBodySchema = z
    .object({
        answer_chosen: z.string().min(1),
        is_correct: z.boolean(),
        teacher_override_score: z.number().min(0).max(1).nullable().optional(),
        teacher_feedback: z.string().nullable().optional(),
        success_criteria_scores: z
            .record(z.string(), z.number().min(0).max(1).nullable())
            .default({}),
        marks: z.number().int().min(0).nullable().optional(),
        auto_marks: z.number().int().min(0).nullable().optional(),
        marks_override: z.number().int().min(0).nullable().optional(),
    })
    .passthrough();

export type McqOption = z.infer<typeof McqOptionSchema>;
export type McqActivityBody = z.infer<typeof McqActivityBodySchema>;
export type LegacyMcqSubmissionBody = z.infer<
    typeof LegacyMcqSubmissionBodySchema
>;
export type McqSubmissionBody = z.infer<typeof McqSubmissionBodySchema>;

export const ShortTextActivityBodySchema = z
    .object({
        question: z.string().min(1),
        modelAnswer: z.string().min(1),
    })
    .passthrough();

export const ShortTextSubmissionBodySchema = z
    .object({
        answer: z.string().default(""),
        ai_model_score: z.number().min(0).max(1).nullable().optional(),
        ai_model_feedback: z.string().nullable().optional(),
        teacher_override_score: z.number().min(0).max(1).nullable().optional(),
        is_correct: z.boolean().default(false),
        teacher_feedback: z.string().nullable().optional(),
        success_criteria_scores: z
            .record(z.string(), z.number().min(0).max(1).nullable())
            .default({}),
        marks: z.number().int().min(0).nullable().optional(),
        auto_marks: z.number().int().min(0).nullable().optional(),
        ai_marks: z.number().int().min(0).nullable().optional(),
        teacher_ai_marks: z.number().int().min(0).nullable().optional(),
        marks_override: z.number().int().min(0).nullable().optional(),
    })
    .passthrough();

export type ShortTextActivityBody = z.infer<typeof ShortTextActivityBodySchema>;
export type ShortTextSubmissionBody = z.infer<
    typeof ShortTextSubmissionBodySchema
>;

/**
 * UploadCode: a programming task the pupil answers with source code pasted
 * into the activity. `language` drives both the syntax highlighter and the
 * marking prompt; it is not hard-coded to Python.
 */
export const UploadCodeActivityBodySchema = z
    .object({
        task: z.string().min(1),
        markingGuidance: z.string().min(1),
        language: z.string().min(1).default("python"),
        /** Optional starter shown in the editor before the pupil types. */
        starterCode: z.string().default(""),
    })
    .passthrough();

export const UploadCodeSubmissionBodySchema = z
    .object({
        /** The pupil's source, stored verbatim. */
        code: z.string().default(""),
        ai_model_score: z.number().min(0).max(1).nullable().optional(),
        ai_model_feedback: z.string().nullable().optional(),
        teacher_override_score: z.number().min(0).max(1).nullable().optional(),
        is_correct: z.boolean().default(false),
        teacher_feedback: z.string().nullable().optional(),
        success_criteria_scores: z
            .record(z.string(), z.number().min(0).max(1).nullable())
            .default({}),
    })
    .passthrough();

export type UploadCodeActivityBody = z.infer<typeof UploadCodeActivityBodySchema>;
export type UploadCodeSubmissionBody = z.infer<
    typeof UploadCodeSubmissionBodySchema
>;

export const UploadSpreadsheetActivityBodySchema = z
    .object({
        task: z.string().min(1),
        markingGuidance: z.string().min(1),
    })
    .passthrough();

export const UploadSpreadsheetSubmissionBodySchema = z
    .object({
        filePath: z.string().min(1),
        fileName: z.string().min(1),
        ai_model_score: z.number().min(0).max(1).nullable().optional(),
        ai_model_feedback: z.string().nullable().optional(),
        teacher_override_score: z.number().min(0).max(1).nullable().optional(),
        is_correct: z.boolean().default(false),
        teacher_feedback: z.string().nullable().optional(),
        success_criteria_scores: z
            .record(z.string(), z.number().min(0).max(1).nullable())
            .default({}),
    })
    .passthrough();

export type UploadSpreadsheetActivityBody = z.infer<
    typeof UploadSpreadsheetActivityBodySchema
>;
export type UploadSpreadsheetSubmissionBody = z.infer<
    typeof UploadSpreadsheetSubmissionBodySchema
>;

export const UploadWorksheetActivityBodySchema = z
    .object({
        task: z.string().min(1),
        markingGuidance: z.string().optional().default(""),
        markingGuidanceId: z.string().optional(),
    })
    .passthrough()
    .refine(
        (body) => body.markingGuidance.trim().length > 0 || !!body.markingGuidanceId,
        { message: "Provide marking guidance text or select a marking guidance template.", path: ["markingGuidance"] },
    );

export const WorksheetImageSchema = z.object({
  filePath: z.string().min(1),
  fileName: z.string().min(1),
});
export type WorksheetImage = z.infer<typeof WorksheetImageSchema>;

export const UploadWorksheetSubmissionBodySchema = z
  .object({
    images: z.array(WorksheetImageSchema).default([]),
    extractedText: z.string().nullable().default(null),
    // Legacy single-file fields — kept optional so old attempts still parse.
    filePath: z.string().optional(),
    fileName: z.string().optional(),
    // Marking fields (written by applyAiMarkToSubmission — unchanged).
    ai_model_score: z.number().min(0).max(1).nullable().optional(),
    ai_model_feedback: z.string().nullable().optional(),
    teacher_override_score: z.number().min(0).max(1).nullable().optional(),
    is_correct: z.boolean().default(false),
    teacher_feedback: z.string().nullable().optional(),
    success_criteria_scores: z
      .record(z.string(), z.number().min(0).max(1).nullable())
      .default({}),
    ai_marks: z.number().int().min(0).nullable().optional(),
    teacher_ai_marks: z.number().int().min(0).nullable().optional(),
    marks_override: z.number().int().min(0).nullable().optional(),
  })
  .passthrough();

export type UploadWorksheetActivityBody = z.infer<
    typeof UploadWorksheetActivityBodySchema
>;
export type UploadWorksheetSubmissionBody = z.infer<
    typeof UploadWorksheetSubmissionBodySchema
>;

// Mark Worksheet — teacher uploads worksheet + answer-sheet images and marking
// guidance; pupil images are AI-marked directly (no OCR). The pupil submission
// reuses UploadWorksheetSubmissionBodySchema (images[] + marking fields).
export const MarkWorksheetActivityBodySchema = z
    .object({
        worksheetImages: z.array(WorksheetImageSchema).default([]),
        answerImages: z.array(WorksheetImageSchema).default([]),
        markingGuidance: z.string().optional().default(""),
        markingGuidanceId: z.string().optional(),
    })
    .passthrough();

export type MarkWorksheetActivityBody = z.infer<
    typeof MarkWorksheetActivityBodySchema
>;

// Assessment paper — marked question by question. The questions and their
// criteria live in activity_questions / activity_question_criteria, not here.
// The question paper's page 1 is the blank front sheet, the only place a
// pupil writes their name; a script's page 1 is checked against it and never
// sent to a model (src/lib/assessment-paper/front-sheet.ts).
export const AssessmentPaperActivityBodySchema = z
    .object({
        questionPaperPath: z.string().min(1).optional(),
        markSchemePath: z.string().min(1).optional(),
        instructions: z.string().optional(),
        /** Whether the pupil's feedback PDF includes each question's mark scheme. Absent means yes. */
        showMarkSchemeToPupils: z.boolean().optional(),
    })
    .passthrough();

export type AssessmentPaperActivityBody = z.infer<
    typeof AssessmentPaperActivityBodySchema
>;

// PowerPoint assessment — marked question by question like an assessment
// paper, but a pupil hands in named files, one per upload slot, instead of a
// scanned script. Exactly one slot is the presentation ('pptx', required);
// 'pdf' slots take printouts and 'docx' slots evidence documents. Each
// question's `evidence` (activity_questions.evidence,
// src/lib/powerpoint-assessment/evidence-spec.ts) names the slots it is
// marked from.
export const POWERPOINT_UPLOAD_SLOT_KINDS = ["pptx", "pdf", "docx"] as const;
export type PowerPointUploadSlotKind = (typeof POWERPOINT_UPLOAD_SLOT_KINDS)[number];

// Database assessment — a practical assessment like the PowerPoint one, but
// the main file is a Microsoft Access database ('accdb', required), read by
// src/lib/accdb. Its evidence document ('docx') and any printouts ('pdf') are
// read as for a PowerPoint assessment.
export const DATABASE_UPLOAD_SLOT_KINDS = ["accdb", "pdf", "docx"] as const;
export type DatabaseUploadSlotKind = (typeof DATABASE_UPLOAD_SLOT_KINDS)[number];

/** Every slot kind any practical assessment type accepts. */
export const PRACTICAL_UPLOAD_SLOT_KINDS = ["pptx", "pdf", "docx", "accdb"] as const;
export type PracticalUploadSlotKind = (typeof PRACTICAL_UPLOAD_SLOT_KINDS)[number];

/** An upload slot of a practical assessment whose kind is one of `kinds`. */
export function uploadSlotSchema<const K extends readonly [string, ...string[]]>(kinds: K) {
    return z
        .object({
            key: z
                .string()
                .regex(/^[a-z0-9-]+$/, "a slot key uses only lower-case letters, digits and hyphens"),
            label: z.string().trim().min(1, "every upload slot needs a label"),
            kind: z.enum(kinds),
            required: z.boolean(),
            hint: z.string().optional(),
        })
        .strict();
}

export const PowerPointUploadSlotSchema = uploadSlotSchema(POWERPOINT_UPLOAD_SLOT_KINDS);

export type PowerPointUploadSlot = z.infer<typeof PowerPointUploadSlotSchema>;

export const DatabaseUploadSlotSchema = uploadSlotSchema(DATABASE_UPLOAD_SLOT_KINDS);

export type DatabaseUploadSlot = z.infer<typeof DatabaseUploadSlotSchema>;

/** Any practical assessment's upload slot, for code that handles every type's slots. */
export interface PracticalUploadSlot {
    key: string;
    label: string;
    kind: PracticalUploadSlotKind;
    required: boolean;
    hint?: string;
}

/**
 * Checks a practical assessment's slots: unique keys, and exactly one slot of
 * `main.kind`, which is required. `main.activityName` and `main.slotName` word
 * the messages, e.g. "a PowerPoint assessment" and "the presentation".
 */
function checkPracticalUploadSlots(
    slots: readonly { key: string; kind: string; required: boolean }[],
    ctx: z.RefinementCtx,
    main: { kind: string; activityName: string; slotName: string },
): void {
    const seen = new Set<string>();
    slots.forEach((slot, index) => {
        if (seen.has(slot.key)) {
            ctx.addIssue({
                code: "custom",
                path: [index, "key"],
                message: `the slot key "${slot.key}" is used twice; slot keys must be unique`,
            });
        }
        seen.add(slot.key);
    });
    const mains = slots.filter((slot) => slot.kind === main.kind);
    if (mains.length !== 1) {
        ctx.addIssue({
            code: "custom",
            message: `${main.activityName} needs exactly one ${main.kind} slot (${main.slotName}), not ${mains.length}`,
        });
    } else if (!mains[0].required) {
        ctx.addIssue({
            code: "custom",
            path: [slots.indexOf(mains[0]), "required"],
            message: `the ${main.kind} slot (${main.slotName}) must be required`,
        });
    }
}

export const PowerPointAssessmentActivityBodySchema = z
    .object({
        instructions: z.string().optional(),
        uploadSlots: z
            .array(PowerPointUploadSlotSchema)
            .min(1, "a PowerPoint assessment needs at least one upload slot")
            .max(8, "a PowerPoint assessment has at most 8 upload slots")
            .superRefine((slots, ctx) =>
                checkPracticalUploadSlots(slots, ctx, {
                    kind: "pptx",
                    activityName: "a PowerPoint assessment",
                    slotName: "the presentation",
                }),
            ),
        /** The name of an ordinary activity file: the blank evidence document, whose paragraphs are not the pupil's. */
        evidenceTemplateFile: z.string().min(1).optional(),
        questionPaperPath: z.string().min(1).optional(),
        markSchemePath: z.string().min(1).optional(),
        /** Whether the pupil's feedback includes each question's mark scheme. Absent means yes. */
        showMarkSchemeToPupils: z.boolean().optional(),
    })
    .passthrough();

export type PowerPointAssessmentActivityBody = z.infer<
    typeof PowerPointAssessmentActivityBodySchema
>;

export const DatabaseAssessmentActivityBodySchema = z
    .object({
        instructions: z.string().optional(),
        uploadSlots: z
            .array(DatabaseUploadSlotSchema)
            .min(1, "a database assessment needs at least one upload slot")
            .max(8, "a database assessment has at most 8 upload slots")
            .superRefine((slots, ctx) =>
                checkPracticalUploadSlots(slots, ctx, {
                    kind: "accdb",
                    activityName: "a database assessment",
                    slotName: "the database",
                }),
            ),
        /** The name of an ordinary activity file: the blank evidence document, whose paragraphs are not the pupil's. */
        evidenceTemplateFile: z.string().min(1).optional(),
        /**
         * The name of an ordinary activity file: the starting database pupils
         * download, which a pupil's database is compared with.
         */
        startingDatabaseFile: z
            .string()
            .min(1)
            .refine((name) => !/[\\/]/.test(name), "the starting database is an activity file name, with no folders")
            .refine((name) => /\.accdb$/i.test(name), "the starting database must be an .accdb file")
            .optional(),
        /**
         * Rule marking (migration 154): "off" (or absent), "shadow" (the
         * questions' rules run beside the AI marker and are recorded) or "on"
         * (a question whose rules decide every point is marked by them). Set
         * only by setRuleMarkingMode, never by a body save.
         */
        ruleMarking: z.enum(["off", "shadow", "on"]).optional(),
        questionPaperPath: z.string().min(1).optional(),
        markSchemePath: z.string().min(1).optional(),
        /** Whether the pupil's feedback includes each question's mark scheme. Absent means yes. */
        showMarkSchemeToPupils: z.boolean().optional(),
    })
    .passthrough();

export type DatabaseAssessmentActivityBody = z.infer<
    typeof DatabaseAssessmentActivityBodySchema
>;

export const LongTextActivityBodySchema = z
    .object({
        question: z.string().min(1),
    })
    .passthrough();

export const LongTextSubmissionBodySchema = z
    .object({
        answer: z.string().default(""),
        teacher_feedback: z.string().nullable().optional(),
        success_criteria_scores: z
            .record(z.string(), z.number().min(0).max(1).nullable())
            .default({}),
    })
    .passthrough();

export type LongTextActivityBody = z.infer<typeof LongTextActivityBodySchema>;
export type LongTextSubmissionBody = z.infer<
    typeof LongTextSubmissionBodySchema
>;

/**
 * UploadFile: pupils upload one or more files. Teacher-marked unless
 * `aiMarking` is on, when each success criterion is marked by a model from the
 * pupil's current files against `markingGuidance` (the editor's "Marking
 * prompt"; src/lib/upload-file/ai-marking.ts). Both are optional so older
 * activities still parse; the editor and MCP refuse aiMarking without a
 * marking prompt (uploadFileAiMarkingError).
 */
export const UploadFileActivityBodySchema = z
    .object({
        instructions: z.string().nullable().optional(),
        aiMarking: z.boolean().optional(),
        markingGuidance: z.string().optional(),
    })
    .passthrough();

export type UploadFileActivityBody = z.infer<typeof UploadFileActivityBodySchema>;

export const UploadUrlActivityBodySchema = z
    .object({
        question: z.string().min(1),
    })
    .passthrough();

export const UploadUrlSubmissionBodySchema = z
    .object({
        url: z.string().url(),
        teacher_feedback: z.string().nullable().optional(),
        success_criteria_scores: z
            .record(z.string(), z.number().min(0).max(1).nullable())
            .default({}),
    })
    .passthrough();

export type UploadUrlActivityBody = z.infer<typeof UploadUrlActivityBodySchema>;
export type UploadUrlSubmissionBody = z.infer<
    typeof UploadUrlSubmissionBodySchema
>;

export const FeedbackSourceSchema = z.enum(["teacher", "auto", "ai"]);
export type FeedbackSource = z.infer<typeof FeedbackSourceSchema>;

export const SketchRenderActivityBodySchema = z
    .object({
        instructions: z.string().nullable().optional(),
    })
    .passthrough();

export const SketchRenderSubmissionBodySchema = z
    .object({
        prompt: z.string().default(""),
        original_file_path: z.string().nullable().optional(),
        rendered_file_path: z.string().nullable().optional(),
        ai_model_score: z.number().min(0).max(1).nullable().optional(),
        ai_model_feedback: z.string().nullable().optional(),
        teacher_override_score: z.number().min(0).max(1).nullable().optional(),
        is_correct: z.boolean().default(false),
        teacher_feedback: z.string().nullable().optional(),
        is_safety_violation: z.boolean().optional(),
        success_criteria_scores: z
            .record(z.string(), z.number().min(0).max(1).nullable())
            .default({}),
    })
    .passthrough();

export type SketchRenderActivityBody = z.infer<
    typeof SketchRenderActivityBodySchema
>;
export type SketchRenderSubmissionBody = z.infer<
    typeof SketchRenderSubmissionBodySchema
>;

export const MatcherPairSchema = z.object({
    id: z.string().min(1),
    term: z.string().min(1).max(500),
    definition: z.string().min(1).max(1000),
});

export const MatcherActivityBodySchema = z
    .object({
        pairs: z.array(MatcherPairSchema).min(2).max(8),
    })
    .passthrough();

export const MatcherLayoutEntrySchema = z.object({
    pairId: z.string().min(1),
    promptSide: z.enum(["term", "definition"]),
});

export const MatcherSubmissionBodySchema = z
    .object({
        layout: z.array(MatcherLayoutEntrySchema).default([]),
        answers: z.record(z.string(), z.string().nullable()).default({}),
        is_correct: z.boolean().default(false),
        teacher_override_score: z.number().min(0).max(1).nullable().optional(),
        teacher_feedback: z.string().nullable().optional(),
        success_criteria_scores: z
            .record(z.string(), z.number().min(0).max(1).nullable())
            .default({}),
        marks: z.number().int().min(0).nullable().optional(),
        score: z.number().min(0).max(1).nullable().optional(),
    })
    .passthrough();

export type MatcherPair = z.infer<typeof MatcherPairSchema>;
export type MatcherActivityBody = z.infer<typeof MatcherActivityBodySchema>;
export type MatcherLayoutEntry = z.infer<typeof MatcherLayoutEntrySchema>;
export type MatcherSubmissionBody = z.infer<typeof MatcherSubmissionBodySchema>;

export const MatcherPairResultSchema = z.object({
    id: z.string(),
    term: z.string(),
    definition: z.string(),
    isCorrect: z.boolean(),
    pupilMatchedText: z.string().nullable(),
});

export type MatcherPairResult = z.infer<typeof MatcherPairResultSchema>;

export const GroupItemsResultSchema = z.object({
    id: z.string(),
    text: z.string(),
    correctGroupName: z.string(),
    pupilGroupName: z.string().nullable(),
    isCorrect: z.boolean(),
});

export type GroupItemsResult = z.infer<typeof GroupItemsResultSchema>;

export const GroupItemsGroupSchema = z.object({
    id: z.string().min(1),
    name: z.string().min(1).max(100),
});

export const GroupItemsItemSchema = z.object({
    id: z.string().min(1),
    text: z.string().min(1).max(200),
    imageUrl: z.string().nullable().optional(),
    groupId: z.string().min(1),
});

export const GroupItemsActivityBodySchema = z
    .object({
        groups: z.array(GroupItemsGroupSchema).min(2).max(4),
        items: z.array(GroupItemsItemSchema).min(2).max(12),
    })
    .passthrough();

export const GroupItemsSubmissionBodySchema = z
    .object({
        itemOrder: z.array(z.string()).default([]),
        placements: z.record(z.string(), z.string().nullable()).default({}),
        score: z.number().min(0).max(1).nullable().default(null),
        is_correct: z.boolean().default(false),
        teacher_override_score: z.number().min(0).max(1).nullable().optional(),
        teacher_feedback: z.string().nullable().optional(),
        success_criteria_scores: z
            .record(z.string(), z.number().min(0).max(1).nullable())
            .default({}),
        marks: z.number().int().min(0).nullable().optional(),
        auto_marks: z.number().int().min(0).nullable().optional(),
        marks_override: z.number().int().min(0).nullable().optional(),
    })
    .passthrough();

export type GroupItemsGroup = z.infer<typeof GroupItemsGroupSchema>;
export type GroupItemsItem = z.infer<typeof GroupItemsItemSchema>;
export type GroupItemsActivityBody = z.infer<typeof GroupItemsActivityBodySchema>;
export type GroupItemsSubmissionBody = z.infer<typeof GroupItemsSubmissionBodySchema>;

// ── Sequence activity ──────────────────────────────────────────────────────
export const SequenceTermSchema = z.object({
    id: z.string().min(1),
    text: z.string().min(1).max(200),
});

// Terms are stored in their CORRECT order; the array index is the position.
export const SequenceActivityBodySchema = z
    .object({
        terms: z.array(SequenceTermSchema).min(2).max(12),
    })
    .passthrough();

export const SequenceSubmissionBodySchema = z
    .object({
        order: z.array(z.string()).default([]), // pupil's arrangement (term ids)
        correctIds: z.array(z.string()).default([]), // ids forming the longest correct run
        score: z.number().min(0).max(1).nullable().default(null),
        is_correct: z.boolean().default(false),
        attempts: z.number().int().min(0).default(0),
        marks: z.number().int().min(0).nullable().optional(),
        auto_marks: z.number().int().min(0).nullable().optional(),
        marks_override: z.number().int().min(0).nullable().optional(),
        teacher_override_score: z.number().min(0).max(1).nullable().optional(),
        teacher_feedback: z.string().nullable().optional(),
        success_criteria_scores: z
            .record(z.string(), z.number().min(0).max(1).nullable())
            .default({}),
    })
    .passthrough();

export type SequenceTerm = z.infer<typeof SequenceTermSchema>;
export type SequenceActivityBody = z.infer<typeof SequenceActivityBodySchema>;
export type SequenceSubmissionBody = z.infer<typeof SequenceSubmissionBodySchema>;

export const PupilActivityFeedbackRowSchema = z.object({
    feedback_id: z.string(),
    activity_id: z.string(),
    pupil_id: z.string(),
    submission_id: z.string().nullable(),
    source: FeedbackSourceSchema,
    score: z
        .union([z.number(), z.string(), z.null()])
        .transform((val) => {
            if (val === null) return null;
            if (typeof val === "string") return parseFloat(val);
            return val;
        })
        .pipe(z.number().min(0).max(1).nullable()),
    feedback_text: z.string().nullable(),
    created_at: z
        .union([z.string(), z.date()])
        .transform((val) => (val instanceof Date ? val.toISOString() : val)),
    created_by: z.string().nullable().optional(),
});

export type PupilActivityFeedbackRow = z.infer<
    typeof PupilActivityFeedbackRowSchema
>;

export const ShortTextFeedbackRequestSchema = z
    .object({
        assignment_id: z.string().min(1),
        lesson_id: z.string().optional().nullable(),
        activity_id: z.string().min(1),
        submission_id: z.string().optional().nullable(),
        pupil_id: z.string().min(1),
        activity_question: z.string().optional().nullable(),
        activity_model_answer: z.string().optional().nullable(),
        pupil_answer: z.string().optional().nullable(),
        request_context: z.unknown().optional().nullable(),
    })
    .passthrough();

export const ShortTextFeedbackEventSchema = z
    .object({
        feedback_event_id: z.string(),
        assignment_id: z.string().nullable().optional(),
        lesson_id: z.string().nullable().optional(),
        activity_id: z.string(),
        submission_id: z.string().nullable().optional(),
        pupil_id: z.string(),
        activity_question: z.string().nullable().optional(),
        activity_model_answer: z.string().nullable().optional(),
        pupil_answer: z.string().nullable().optional(),
        ai_score: z.number().nullable().optional(),
        ai_feedback: z.string().nullable().optional(),
        request_context: z.unknown().optional().nullable(),
        created_at: z.string(),
        updated_at: z.string(),
    })
    .passthrough();

export const ShortTextFeedbackResultSchema = z.object({
    assignment_id: z.string(),
    pupil_id: z.string(),
    activity_id: z.string(),
    activity_question: z.string(),
    activity_model_answer: z.string(),
    pupil_answer: z.string(),
    score: z.number().min(0).max(1).nullable(),
    feedback: z.string(),
    populated_from_submission: z.boolean(),
    marks: z.number().int().min(0).nullable().optional(),
});

export type ShortTextFeedbackRequest = z.infer<
    typeof ShortTextFeedbackRequestSchema
>;
export type ShortTextFeedbackEvent = z.infer<
    typeof ShortTextFeedbackEventSchema
>;
export type ShortTextFeedbackResult = z.infer<
    typeof ShortTextFeedbackResultSchema
>;

export interface LessonSubmissionScore {
    userId: string;
    score: number | null;
    isCorrect?: boolean;
    successCriteriaScores?: Record<string, number | null>;
    marksAwarded?: number | null;
    maxMarks?: number;
}

export interface LessonSubmissionSummary {
    activityId: string;
    activityTitle: string;
    activityType: string;
    successCriteriaIds: string[];
    totalSubmissions: number;
    averageScore: number | null;
    correctCount: number | null;
    scores: LessonSubmissionScore[];
    correctAnswer: string | null;
    isSummative: boolean;
}

export const FeedbackActivityGroupSettingsSchema = z
    .object({
        isEnabled: z.boolean().default(false),
        showScore: z.boolean().default(false),
        showCorrectAnswers: z.boolean().default(false),
    })
    .passthrough();

export const FeedbackActivityBodySchema = z
    .object({
        groups: z
            .record(z.string().min(1), FeedbackActivityGroupSettingsSchema)
            .default({}),
    })
    .passthrough();

export type FeedbackActivityGroupSettings = z.infer<
    typeof FeedbackActivityGroupSettingsSchema
>;
export type FeedbackActivityBody = z.infer<typeof FeedbackActivityBodySchema>;

export const LessonWithObjectivesSchema = LessonSchema.extend({
    lesson_objectives: LessonLearningObjectivesSchema.default([]),
    lesson_links: LessonLinksSchema.default([]),
    lesson_success_criteria: LessonSuccessCriteriaSchema.default([]),
});

export const LessonsWithObjectivesSchema = z.array(LessonWithObjectivesSchema);

export type LessonWithObjectives = z.infer<typeof LessonWithObjectivesSchema>;

export const LessonJobStatusSchema = z.enum(["queued", "completed", "error"]);

export const LessonJobPayloadSchema = z.object({
    job_id: z.string(),
    unit_id: z.string(),
    lesson_id: z.string().nullable(),
    status: LessonJobStatusSchema,
    message: z.string().nullable().default(null),
    lesson: LessonWithObjectivesSchema.nullable().optional(),
});

export type LessonJobStatus = z.infer<typeof LessonJobStatusSchema>;
export type LessonJobPayload = z.infer<typeof LessonJobPayloadSchema>;

export const LessonMutationStateSchema = z.object({
    status: z.enum(["idle", "queued", "error"]),
    jobId: z.string().nullable(),
    message: z.string().nullable(),
});

export type LessonMutationState = z.infer<typeof LessonMutationStateSchema>;

export const LessonJobResponseSchema = z.object({
    status: z.enum(["queued", "error"]),
    jobId: z.string().nullable(),
    message: z.string().nullable(),
});

export type LessonJobResponse = z.infer<typeof LessonJobResponseSchema>;

export const LessonActivitySchema = z.object({
    activity_id: z.string(),
    lesson_id: z.string().nullish().transform((value) => value ?? ""),
    title: z.string().nullish().transform((value) => value ?? ""),
    type: z.string().nullish().transform((value) => value ?? ""),
    body_data: z.unknown().nullish().transform((value) => value ?? null),
    is_summative: z.boolean().nullish().transform((value) => value ?? false),
    notes: z.string().nullish().transform((value) => value ?? ""),
    order_by: z.number().nullish().transform((
        value,
    ) => (typeof value === "number" ? value : null)),
    active: z.boolean().nullish().transform((value) => value ?? true),
    success_criteria_ids: z.array(z.string()).default([]),
    success_criteria: ActivitySuccessCriteriaSchema.default([]),
    max_marks: z.number().int().min(1).default(1),
});

export const LessonActivitiesSchema = z.array(LessonActivitySchema);

export type LessonActivity = z.infer<typeof LessonActivitySchema>;
export type LessonActivities = z.infer<typeof LessonActivitiesSchema>;

export const UploadSubmissionFileSchema = z.object({
    submissionId: z.string().nullable(),
    pupilId: z.string(),
    activityId: z.string(),
    lessonId: z.string().nullable().optional(),
    groupId: z.string().nullable().optional(),
    groupName: z.string().nullable().optional(),
    pupilName: z.string().nullable().optional(),
    fileName: z.string().nullable(),
    filePath: z.string().nullable(),
    status: SubmissionStatusSchema.default("inprogress"),
    submittedAt: z.string().nullable(),
    size: z.number().optional(),
    lessonTitle: z.string().nullable().optional(),
    unitTitle: z.string().nullable().optional(),
    activityTitle: z.string().nullable().optional(),
    instructions: z.string().nullable().optional(),
});

export const UploadSubmissionFilesSchema = z.array(UploadSubmissionFileSchema);

export type UploadSubmissionFile = z.infer<typeof UploadSubmissionFileSchema>;
export type UploadSubmissionFiles = z.infer<typeof UploadSubmissionFilesSchema>;

export const AssignmentSchema = z.object({
    group_id: z.string(),
    unit_id: z.string(),
    start_date: z.string().refine((date) => !isNaN(Date.parse(date)), {
        message: "Invalid date format",
    }),
    end_date: z.string().refine((date) => !isNaN(Date.parse(date)), {
        message: "Invalid date format",
    }),
    active: z.boolean().optional(),
});

export const AssignmentsSchema = z.array(AssignmentSchema);

export type Assignment = z.infer<typeof AssignmentSchema>;
export type Assignments = z.infer<typeof AssignmentsSchema>;

export const AssignmentsBootstrapPayloadSchema = z.object({
    groups: GroupsSchema.default([]),
    subjects: SubjectsSchema.default([]),
    assignments: AssignmentsSchema.default([]),
    units: UnitsSchema.default([]),
    lessons: LessonsSchema.default([]),
    lessonAssignments: LessonAssignmentsSchema.default([]),
});

export type AssignmentsBootstrapPayload = z.infer<
    typeof AssignmentsBootstrapPayloadSchema
>;

export const AssignmentWithUnitSchema = AssignmentSchema.extend({
    unit: UnitSchema.optional().nullable(),
});

export const AssignmentsWithUnitSchema = z.array(AssignmentWithUnitSchema);

export type AssignmentWithUnit = z.infer<typeof AssignmentWithUnitSchema>;
export type AssignmentsWithUnit = z.infer<typeof AssignmentsWithUnitSchema>;

export const AssignmentResultPupilSchema = z.object({
    userId: z.string(),
    displayName: z.string(),
    firstName: z.string().nullable().optional(),
    lastName: z.string().nullable().optional(),
    email: z.string().email().nullable().optional(),
});

export const AssignmentResultActivitySuccessCriterionSchema = z.object({
    successCriteriaId: z.string(),
    title: z.string().nullable().optional(),
    description: z.string().nullable().optional(),
    level: z.number().nullable().optional(),
});

export const AssignmentResultCriterionScoresSchema = z.record(
    z.string(),
    z.number().min(0).max(1).nullable(),
);

export const AssignmentResultActivitySchema = z.object({
    activityId: z.string(),
    title: z.string().default(""),
    type: z.string().default(""),
    orderIndex: z.number().nullable().optional(),
    isSummative: z.boolean().nullish().transform((value) => value ?? false),
    successCriteria: z.array(AssignmentResultActivitySuccessCriterionSchema)
        .default([]),
    markingGuidance: z.string().nullable().optional(),
    subjectGuidance: z.string().nullable().optional(),
    markingGuidanceId: z.string().nullable().optional(),
    // Whether a model marks it: true for every AI-marked type, and for an
    // upload-file only when its "Mark with AI" switch is on (isAiMarkedActivity).
    aiMarked: z.boolean().default(false),
    maxMarks: z.number().int().min(1).default(1),
    // False for an activity without success criteria: it stays a column in the
    // results grid but is left out of every average (see countsForProgress).
    countsForProgress: z.boolean().default(true),
});

export const AssignmentResultCellSchema = z.object({
    activityId: z.string(),
    pupilId: z.string(),
    submissionId: z.string().nullable(),
    score: z.number().min(0).max(1).nullable(),
    marksAwarded: z.number().int().min(0).nullable().optional(),
    maxMarks: z.number().int().min(1).optional(),
    autoScore: z.number().min(0).max(1).nullable(),
    overrideScore: z.number().min(0).max(1).nullable(),
    status: z.enum(["missing", "auto", "override"]).default("missing"),
    submittedAt: z.string().nullable(),
    feedback: z.string().nullable(),
    feedbackSource: FeedbackSourceSchema.nullable().optional(),
    feedbackUpdatedAt: z.string().nullable().optional(),
    autoFeedback: z.string().nullable().optional(),
    autoFeedbackSource: FeedbackSourceSchema.nullable().optional(),
    autoFeedbackUpdatedAt: z.string().nullable().optional(),
    successCriteriaScores: AssignmentResultCriterionScoresSchema,
    autoSuccessCriteriaScores: AssignmentResultCriterionScoresSchema.optional(),
    overrideSuccessCriteriaScores: AssignmentResultCriterionScoresSchema
        .optional(),
    question: z.string().nullable().optional(),
    correctAnswer: z.string().nullable().optional(),
    pupilAnswer: z.string().nullable().optional(),
    matcherPairs: z.array(MatcherPairResultSchema).nullable().optional(),
    groupItemsResults: z.array(GroupItemsResultSchema).nullable().optional(),
    needsMarking: z.boolean().default(false),
    isFlagged: z.boolean().default(false),
    resubmitRequested: z.boolean().default(false),
    resubmitNote: z.string().nullable().optional(),
});

export const AssignmentResultRowSchema = z.object({
    pupil: AssignmentResultPupilSchema,
    cells: z.array(AssignmentResultCellSchema),
    averageScore: z.number().min(0).max(1).nullable(),
});

export const AssignmentResultActivitySummarySchema = z.object({
    activityId: z.string(),
    average: z.number().min(0).max(1).nullable(),
    submittedCount: z.number().int().min(0),
});

export const AssignmentResultSuccessCriterionSummarySchema = z.object({
    successCriteriaId: z.string(),
    title: z.string().nullable().optional(),
    description: z.string().nullable().optional(),
    average: z.number().min(0).max(1).nullable(),
    submittedCount: z.number().int().min(0),
    activityCount: z.number().int().min(0),
});

export const AssignmentResultOverallAveragesSchema = z.object({
    average: z.number().min(0).max(1).nullable(),
});

export const AssignmentResultMatrixSchema = z.object({
    assignmentId: z.string(),
    group: z
        .object({
            groupId: z.string(),
            subject: z.string().nullable(),
        })
        .nullable(),
    lesson: z
        .object({
            lessonId: z.string(),
            title: z.string().default(""),
            unitId: z.string().nullable(),
            unitTitle: z.string().nullable().default(null),
        })
        .nullable(),
    assignment: z
        .object({
            groupId: z.string(),
            lessonId: z.string(),
            startDate: z.string().nullable(),
            feedbackVisible: z.boolean().default(false),
        })
        .nullable(),
    pupils: z.array(AssignmentResultPupilSchema),
    activities: z.array(AssignmentResultActivitySchema),
    rows: z.array(AssignmentResultRowSchema),
    activitySummaries: z.array(AssignmentResultActivitySummarySchema)
        .optional(),
    successCriteriaSummaries: z.array(
        AssignmentResultSuccessCriterionSummarySchema,
    ).optional(),
    overallAverages: AssignmentResultOverallAveragesSchema.optional(),
});

export type AssignmentResultPupil = z.infer<typeof AssignmentResultPupilSchema>;
export type AssignmentResultActivitySuccessCriterion = z.infer<
    typeof AssignmentResultActivitySuccessCriterionSchema
>;
export type AssignmentResultCriterionScores = z.infer<
    typeof AssignmentResultCriterionScoresSchema
>;
export type AssignmentResultActivity = z.infer<
    typeof AssignmentResultActivitySchema
>;
export type AssignmentResultCell = z.infer<typeof AssignmentResultCellSchema>;
export type AssignmentResultRow = z.infer<typeof AssignmentResultRowSchema>;
export type AssignmentResultActivitySummary = z.infer<
    typeof AssignmentResultActivitySummarySchema
>;
export type AssignmentResultSuccessCriterionSummary = z.infer<
    typeof AssignmentResultSuccessCriterionSummarySchema
>;
export type AssignmentResultMatrix = z.infer<
    typeof AssignmentResultMatrixSchema
>;
export type AssignmentResultOverallAverages = z.infer<
    typeof AssignmentResultOverallAveragesSchema
>;

export const UnitScoreSummarySchema = z.object({
    unitId: z.string(),
    lessonCount: z.number().int().min(0),
    activityCount: z.number().int().min(0),
    average: z.number().min(0).max(1).nullable(),
});

export type UnitScoreSummary = z.infer<typeof UnitScoreSummarySchema>;

export const SafetyLogSchema = z.object({
    safety_log_id: z.string(),
    user_id: z.string(),
    activity_id: z.string().nullable().optional(),
    lesson_id: z.string().nullable().optional(),
    prompt: z.string().nullable().optional(),
    ai_model_feedback: z.string().nullable().optional(),
    request_body: z.any().nullable().optional(),
    created_at: z.string(),
});

export type SafetyLog = z.infer<typeof SafetyLogSchema>;

export const SafetyLogEntrySchema = z.object({
    safety_log_id: z.string(),
    created_at: z
        .union([z.string(), z.date()])
        .transform((val) => (val instanceof Date ? val.toISOString() : val)),
    ai_model_feedback: z.string().nullable(),
    prompt: z.string().nullable(),
    activity_id: z.string().nullable(),
    activity_title: z.string().nullable(),
    pupil_id: z.string(),
    pupil_first_name: z.string().nullable(),
    pupil_last_name: z.string().nullable(),
    pupil_email: z.string().nullable(),
});

export type SafetyLogEntry = z.infer<typeof SafetyLogEntrySchema>;

export const DateCommentSchema = z.object({
    date_comment_id: z.string(),
    comment_date: z.string(),
    comment: z.string().min(1),
    created_by: z.string(),
    created_at: z
        .union([z.string(), z.date()])
        .transform((val) => (val instanceof Date ? val.toISOString() : val)),
});

export const DateCommentsSchema = z.array(DateCommentSchema);

export type DateComment = z.infer<typeof DateCommentSchema>;
export type DateComments = z.infer<typeof DateCommentsSchema>;

export const ShareMyWorkActivityBodySchema = z.object({
    name: z.string().min(1),
});

export type ShareMyWorkActivityBody = z.infer<typeof ShareMyWorkActivityBodySchema>;

export const ShareMyWorkSubmissionFileSchema = z.object({
    fileId: z.string().min(1),
    fileName: z.string().min(1),
    mimeType: z.string().min(1),
    order: z.number().int().min(0),
});

export const ShareMyWorkSubmissionBodySchema = z.object({
    files: z.array(ShareMyWorkSubmissionFileSchema).default([]),
});

export type ShareMyWorkSubmissionFile = z.infer<typeof ShareMyWorkSubmissionFileSchema>;
export type ShareMyWorkSubmissionBody = z.infer<typeof ShareMyWorkSubmissionBodySchema>;

export const ReviewOthersWorkActivityBodySchema = z.object({
    shareActivityId: z.string().min(1),
});

export type ReviewOthersWorkActivityBody = z.infer<typeof ReviewOthersWorkActivityBodySchema>;

export const DisplaySectionActivityBodySchema = z.object({
    description: z.string().default(""),
});

export type DisplaySectionActivityBody = z.infer<typeof DisplaySectionActivityBodySchema>;

export const PeerReviewCommentSchema = z.object({
    comment_id: z.string(),
    review_activity_id: z.string(),
    author_user_id: z.string(),
    target_user_id: z.string(),
    comment_text: z.string(),
    is_flagged: z.boolean().default(false),
    flagged_at: z
        .union([z.string(), z.date(), z.null()])
        .transform((val) =>
            val instanceof Date ? val.toISOString() : val
        )
        .nullable()
        .default(null),
    created_at: z
        .union([z.string(), z.date()])
        .transform((val) => (val instanceof Date ? val.toISOString() : val)),
});

export const PeerReviewCommentsSchema = z.array(PeerReviewCommentSchema);

export type PeerReviewComment = z.infer<typeof PeerReviewCommentSchema>;

// ─── Weekly Planner ───────────────────────────────────────────────────────────

export const WeeklyPlanNoteSchema = z.object({
  id: z.string(),
  group_id: z.string(),
  week_start_date: z.string(),
  content: z.string(),
  created_by: z.string(),
  created_at: z.string(),
});
export type WeeklyPlanNote = z.infer<typeof WeeklyPlanNoteSchema>;

export const WeeklyPlanQuestionSchema = z.object({
  id: z.string(),
  lesson_id: z.string(),
  activity_id: z.string().nullable(),
  user_id: z.string(),
  display_name: z.string(),
  content: z.string(),
  created_at: z.string(),
});
export type WeeklyPlanQuestion = z.infer<typeof WeeklyPlanQuestionSchema>;

export const WeeklyPlanReplySchema = z.object({
  id: z.string(),
  question_id: z.string(),
  user_id: z.string(),
  display_name: z.string(),
  content: z.string(),
  created_at: z.string(),
});
export type WeeklyPlanReply = z.infer<typeof WeeklyPlanReplySchema>;

export const WeeklyPlanActivitySchema = z.object({
  activity_id: z.string(),
  title: z.string(),
  activity_type: z.string(),
  order_by: z.number(),
  question_count: z.number().default(0),
  questions: z.array(WeeklyPlanQuestionSchema).default([]),
  replies: z.array(WeeklyPlanReplySchema).default([]),
});
export type WeeklyPlanActivity = z.infer<typeof WeeklyPlanActivitySchema>;

export const WeeklyPlanLessonSchema = z.object({
  lesson_id: z.string(),
  title: z.string(),
  unit_title: z.string().nullable().default(null),
  start_date: z.string(),
  question_count: z.number().default(0),
  questions: z.array(WeeklyPlanQuestionSchema).default([]),
  replies: z.array(WeeklyPlanReplySchema).default([]),
  activities: z.array(WeeklyPlanActivitySchema).default([]),
  lesson_score: z.number().nullable().default(null),
  lesson_max_score: z.number().nullable().default(null),
  lesson_has_submission: z.boolean().default(false),
  lesson_has_score: z.boolean().default(false),
});
export type WeeklyPlanLesson = z.infer<typeof WeeklyPlanLessonSchema>;

export const WeeklyPlanGroupSchema = z.object({
  group_id: z.string(),
  group_name: z.string(),
  note: WeeklyPlanNoteSchema.nullable(),
  lessons: z.array(WeeklyPlanLessonSchema).default([]),
});
export type WeeklyPlanGroup = z.infer<typeof WeeklyPlanGroupSchema>;

export const WeeklyPlanWeekSchema = z.object({
  week_start: z.string(),
  groups: z.array(WeeklyPlanGroupSchema).default([]),
});
export type WeeklyPlanWeek = z.infer<typeof WeeklyPlanWeekSchema>;
export type PeerReviewComments = z.infer<typeof PeerReviewCommentsSchema>;

export const PlannerAssignmentSchema = z.object({
  id:               z.string().uuid(),
  group_id:         z.string(),
  lesson_id:        z.string(),
  week_start_date:  z.string(),
  day:              z.string(),
  period:           z.number().int(),
  feedback_visible: z.boolean(),
  /** Read-only for pupils. Kept the same on every row for a class + lesson. */
  locked:           z.boolean().default(false),
  issue_flag:       z.boolean(),
  issue_note:       z.string(),
  notes:            z.string(),
  created_by:       z.string().nullable(),
  created_at:       z.string(),
  updated_at:       z.string(),
});
export type PlannerAssignment = z.infer<typeof PlannerAssignmentSchema>;

export const PlannerAssignmentWithUnitSchema = PlannerAssignmentSchema.extend({
  unit_id: z.string(),
  lesson_title: z.string(),
  /** The lesson's position in its unit, so a slot lists its lessons in unit order. */
  lesson_order: z.number().nullable().default(null),
  /** Withheld from pupils. A property of the lesson, so it holds for every class. */
  hidden_from_pupils: z.boolean().default(false),
});
export type PlannerAssignmentWithUnit = z.infer<typeof PlannerAssignmentWithUnitSchema>;

export const TimetableSlotGroupSchema = z.object({
  teacher_id: z.string(),
  day:        z.string(),
  period:     z.number().int(),
  group_id:   z.string().nullable(),
});
export type TimetableSlotGroup = z.infer<typeof TimetableSlotGroupSchema>;

export const HalfTermSchema = z.object({
  id: z.string(),
  year: z.number(),
  name: z.enum(['H1', 'H2', 'H3', 'H4', 'H5', 'H6']),
  start_date: z.string(), // ISO date string YYYY-MM-DD
  end_date: z.string(),
});
export type HalfTerm = z.infer<typeof HalfTermSchema>;

export const SowLessonPlanSchema = z.object({
  id: z.string(),
  group_id: z.string(),
  lesson_id: z.string(),
  unit_id: z.string(),
  week_start_date: z.string(),
  created_at: z.string(),
});
export type SowLessonPlan = z.infer<typeof SowLessonPlanSchema>;

export const SowHalfTermUnitSchema = z.object({
  group_id: z.string(),
  half_term_id: z.string(),
  unit_id: z.string(),
  unit_name: z.string().optional(), // joined from units table
  position: z.number(),
});
export type SowHalfTermUnit = z.infer<typeof SowHalfTermUnitSchema>;

export const TeacherGroupSchema = z.object({
  group_id: z.string(),
  subject: z.string(),
  /** Lessons placed in the weekly planner for this class, across all weeks. */
  lessons_total: z.number().int().default(0),
  /** Of those, the ones in the week that is running now. */
  lessons_this_week: z.number().int().default(0),
});
export type TeacherGroup = z.infer<typeof TeacherGroupSchema>;

export const SchoolYearSchema = z.object({
  year: z.number().int(),
  label: z.string(),
  active: z.boolean(),
  /** The app-wide default year. At most one row is true. */
  is_current: z.boolean().default(false),
});
export type SchoolYear = z.infer<typeof SchoolYearSchema>;

export const LessonMetaSchema = z.object({
  lesson_id: z.string(),
  title: z.string(),
  unit_id: z.string().optional(),
  unit_title: z.string().optional(),
  los: z.array(z.string()).optional(),
});
export type LessonMeta = z.infer<typeof LessonMetaSchema>;

export const HALF_TERM_NAMES = ["H1", "H2", "H3", "H4", "H5", "H6"] as const;
export const HalfTermNameSchema = z.enum(HALF_TERM_NAMES);
export type HalfTermName = z.infer<typeof HalfTermNameSchema>;

/** Mirrors public.sow_unit_placements (092-sow-unit-placements.sql). */
export const SowUnitPlacementSchema = z.object({
  placement_id: z.string(),
  group_id: z.string(),
  year: z.number().int(),
  half_term_name: HalfTermNameSchema,
  unit_id: z.string(),
  unit_name: z.string().nullable(),
  position: z.number().int(),
});
export type SowUnitPlacement = z.infer<typeof SowUnitPlacementSchema>;

/**
 * Mirrors public.sow_shared_units: the scheme of work for a subject and year
 * group, shared by every class that teaches it. A class's own additions are
 * SowUnitPlacement rows.
 */
export const SharedSowUnitSchema = z.object({
  shared_unit_id: z.string(),
  academic_year: z.number().int(),
  subject: z.string(),
  year_group: z.number().int(),
  half_term_name: HalfTermNameSchema,
  unit_id: z.string(),
  unit_name: z.string().nullable(),
  position: z.number().int(),
});
export type SharedSowUnit = z.infer<typeof SharedSowUnitSchema>;

/** Mirrors public.sow_unit_notes. Keyed on the cell, not on a placement. */
export const SowUnitNoteSchema = z.object({
  group_id: z.string(),
  year: z.number().int(),
  half_term_name: HalfTermNameSchema,
  unit_id: z.string(),
  note: z.string(),
});
export type SowUnitNote = z.infer<typeof SowUnitNoteSchema>;

export const AI_PROVIDERS = ["google", "anthropic"] as const;
export const AiProviderSchema = z.enum(AI_PROVIDERS);
export type AiProvider = z.infer<typeof AiProviderSchema>;

/** Reasoning depth. Anthropic-only — google models have no equivalent. */
export const AI_EFFORT_LEVELS = ["low", "medium", "high", "xhigh", "max"] as const;
export const AiEffortSchema = z.enum(AI_EFFORT_LEVELS);
export type AiEffort = z.infer<typeof AiEffortSchema>;

/** Mirrors public.ai_model_routes (088-ai-model-routes.sql). */
export const AiModelRouteSchema = z.object({
  route_id: z.string(),
  activity_type: z.string(),
  /** null = the default for every criterion of this activity type. */
  sc_type: z.enum(["binary", "levelled"]).nullable(),
  provider: AiProviderSchema,
  model: z.string(),
  effort: AiEffortSchema.nullable(),
  active: z.boolean(),
  /** Send by Message Batch (migration 152); has effect only on BATCH_ROUTE_KEYS rows with provider anthropic. */
  use_batch: z.boolean().default(true),
  updated_at: z.string().nullable(),
  updated_by: z.string().nullable(),
});
export type AiModelRoute = z.infer<typeof AiModelRouteSchema>;

// ── MCP OAuth (105-mcp-oauth.sql) ──────────────────────────────────────────

/** RFC 7591 registration request — only the fields DINO acts on. */
export const OAuthClientRegistrationSchema = z.object({
  redirect_uris: z.array(z.string().min(1).max(2000)).min(1).max(10),
  client_name: z.string().trim().min(1).max(200).optional(),
});
export type OAuthClientRegistration = z.infer<typeof OAuthClientRegistrationSchema>;

/** The query of GET /oauth/authorize, also posted back by the consent form. */
export const OAuthAuthorizeParamsSchema = z.object({
  response_type: z.string().optional(),
  client_id: z.string().optional(),
  redirect_uri: z.string().optional(),
  code_challenge: z.string().optional(),
  code_challenge_method: z.string().optional(),
  state: z.string().max(2000).optional(),
  resource: z.string().optional(),
  // Space separated; first-party clients only (MCP clients are granted none).
  scope: z.string().max(200).optional(),
});
export type OAuthAuthorizeParams = z.infer<typeof OAuthAuthorizeParamsSchema>;

/** One live oauth_tokens row, as a teacher sees it under Connected apps. */
export const ConnectedAppSchema = z.object({
  id: z.string(),
  client_name: z.string(),
  created_at: z.string(),
  last_used_at: z.string().nullable(),
});
export type ConnectedApp = z.infer<typeof ConnectedAppSchema>;

/**
 * Assessment papers (104-assessments.sql): written papers marked outside a
 * lesson. Unrelated to the curriculum's assessment objectives. Totals are
 * always summed from mark rows, never stored.
 */
export const AssessmentMarkProvenanceSchema = z.enum(["ai", "teacher"]);
export type AssessmentMarkProvenance = z.infer<typeof AssessmentMarkProvenanceSchema>;

export const AssessmentPaperSummarySchema = z.object({
  assessment_id: z.string(),
  title: z.string(),
  assessed_on: z.string(),
  curriculum_id: z.string(),
  curriculum_title: z.string(),
  group_ids: z.array(z.string()),
  objective_count: z.number().int(),
  unlinked_objective_count: z.number().int(),
  question_count: z.number().int(),
  total_marks: z.number().int(),
  pupils_with_results: z.number().int(),
  feedback_visible: z.boolean(),
});
export type AssessmentPaperSummary = z.infer<typeof AssessmentPaperSummarySchema>;

export const AssessmentPaperObjectiveSchema = z.object({
  code: z.string(),
  position: z.number().int(),
  title: z.string(),
  learning_objective_id: z.string().nullable(),
  learning_objective_title: z.string().nullable(),
});
export type AssessmentPaperObjective = z.infer<typeof AssessmentPaperObjectiveSchema>;

export const AssessmentPaperQuestionSchema = z.object({
  label: z.string(),
  position: z.number().int(),
  max_marks: z.number().int(),
  objective_code: z.string(),
  correct_answer: z.string().nullable(),
});
export type AssessmentPaperQuestion = z.infer<typeof AssessmentPaperQuestionSchema>;

export const AssessmentObjectiveSubtotalSchema = z.object({
  code: z.string(),
  awarded: z.number().int(),
  available: z.number().int(),
});
export type AssessmentObjectiveSubtotal = z.infer<typeof AssessmentObjectiveSubtotalSchema>;

export const AssessmentPupilTotalsSchema = z.object({
  pupil_id: z.string(),
  first_name: z.string().nullable(),
  last_name: z.string().nullable(),
  total_awarded: z.number().int(),
  total_available: z.number().int(),
  percent: z.number().int(),
  /** Totals cover only marked questions; these say how much of the paper that is. */
  marked_questions: z.number().int(),
  question_count: z.number().int(),
  objectives: z.array(AssessmentObjectiveSubtotalSchema),
});
export type AssessmentPupilTotals = z.infer<typeof AssessmentPupilTotalsSchema>;

export const AssessmentPaperHeaderSchema = z.object({
  assessment_id: z.string(),
  title: z.string(),
  assessed_on: z.string(),
  curriculum_id: z.string(),
  curriculum_title: z.string(),
  group_ids: z.array(z.string()),
  feedback_visible: z.boolean(),
});
export type AssessmentPaperHeader = z.infer<typeof AssessmentPaperHeaderSchema>;

export const AssessmentPaperSchema = AssessmentPaperHeaderSchema.extend({
  objectives: z.array(AssessmentPaperObjectiveSchema),
  questions: z.array(AssessmentPaperQuestionSchema),
  total_marks: z.number().int(),
  pupils: z.array(AssessmentPupilTotalsSchema),
});
export type AssessmentPaper = z.infer<typeof AssessmentPaperSchema>;

export const AssessmentPupilQuestionResultSchema = z.object({
  label: z.string(),
  objective_code: z.string(),
  max_marks: z.number().int(),
  correct_answer: z.string().nullable(),
  awarded: z.number().int().nullable(),
  why_not_awarded: z.string().nullable(),
  how_to_improve: z.string().nullable(),
  provenance: AssessmentMarkProvenanceSchema.nullable(),
});
export type AssessmentPupilQuestionResult = z.infer<typeof AssessmentPupilQuestionResultSchema>;

export const AssessmentPupilResultSchema = AssessmentPupilTotalsSchema.extend({
  assessment: AssessmentPaperHeaderSchema,
  questions: z.array(AssessmentPupilQuestionResultSchema),
  went_well: z.array(z.string()),
  targets: z.array(z.string()),
});
export type AssessmentPupilResult = z.infer<typeof AssessmentPupilResultSchema>;

export const RecordAssessmentResultSchema = z.object({
  written: z.number().int(),
  skipped_teacher_edited: z.array(z.string()),
  feedback_skipped_teacher_edited: z.boolean(),
  missing_labels: z.array(z.string()),
  result: AssessmentPupilResultSchema,
});
export type RecordAssessmentResult = z.infer<typeof RecordAssessmentResultSchema>;

/** A released paper on the signed-in pupil's own list, with their totals. */
export const PupilAssessmentListItemSchema = z.object({
  assessment_id: z.string(),
  title: z.string(),
  assessed_on: z.string(),
  total_awarded: z.number().int(),
  total_available: z.number().int(),
  percent: z.number().int(),
  marked_questions: z.number().int(),
  question_count: z.number().int(),
});
export type PupilAssessmentListItem = z.infer<typeof PupilAssessmentListItemSchema>;

/**
 * What a pupil's own feedback page renders, and nothing more: parsing the
 * teacher-shaped result through these strips provenance, group and
 * curriculum ids and learning-objective ids.
 */
export const PupilAssessmentObjectiveSchema = AssessmentPaperObjectiveSchema.pick({
  code: true,
  title: true,
  learning_objective_title: true,
});
export type PupilAssessmentObjective = z.infer<typeof PupilAssessmentObjectiveSchema>;

export const PupilAssessmentQuestionSchema = AssessmentPupilQuestionResultSchema.omit({ provenance: true });
export type PupilAssessmentQuestion = z.infer<typeof PupilAssessmentQuestionSchema>;

export const PupilAssessmentResultSchema = AssessmentPupilResultSchema.extend({
  assessment: AssessmentPaperHeaderSchema.pick({ assessment_id: true, title: true, assessed_on: true }),
  questions: z.array(PupilAssessmentQuestionSchema),
});
export type PupilAssessmentResult = z.infer<typeof PupilAssessmentResultSchema>;

export const GroupPupilSchema = z.object({
  pupil_id: z.string(),
  first_name: z.string().nullable(),
  last_name: z.string().nullable(),
  email: z.string().nullable(),
});
export type GroupPupil = z.infer<typeof GroupPupilSchema>;

export const AssessmentFileSchema = z.object({
  assessment_id: z.string(),
  file_name: z.string(),
  size_bytes: z.number().int(),
  path: z.string(),
  /** The pupil whose script this is; they can open it once feedback is released. */
  pupil_id: z.string().nullable().default(null),
});
export type AssessmentFile = z.infer<typeof AssessmentFileSchema>;

/** A scan of the pupil's own script, as the pupil may see it. */
export const PupilAssessmentScriptSchema = z.object({
  file_name: z.string(),
  path: z.string(),
});
export type PupilAssessmentScript = z.infer<typeof PupilAssessmentScriptSchema>;

export const AssessmentGridMarkSchema = z.object({
  awarded: z.number().int(),
  provenance: AssessmentMarkProvenanceSchema,
});
export type AssessmentGridMark = z.infer<typeof AssessmentGridMarkSchema>;

/**
 * One row of the teacher's results grid. Roster pupils without a single mark
 * are included (has_result false) so a missing script is visible; pupils with
 * marks who have since left the groups are kept too (on_roster false).
 */
export const AssessmentGridPupilSchema = AssessmentPupilTotalsSchema.extend({
  has_result: z.boolean(),
  on_roster: z.boolean(),
  marks: z.record(z.string(), AssessmentGridMarkSchema),
});
export type AssessmentGridPupil = z.infer<typeof AssessmentGridPupilSchema>;

export const AssessmentGridSchema = AssessmentPaperSchema.extend({
  pupils: z.array(AssessmentGridPupilSchema),
});
export type AssessmentGrid = z.infer<typeof AssessmentGridSchema>;

export const AssessmentPupilListItemSchema = z.object({
  pupil_id: z.string(),
  first_name: z.string().nullable(),
  last_name: z.string().nullable(),
  has_result: z.boolean(),
  on_roster: z.boolean(),
});
export type AssessmentPupilListItem = z.infer<typeof AssessmentPupilListItemSchema>;

/** A curriculum learning objective offered by the paper-objective link picker. */
export const AssessmentLinkableObjectiveSchema = z.object({
  learning_objective_id: z.string(),
  title: z.string(),
  spec_ref: z.string().nullable(),
  assessment_objective_code: z.string(),
});
export type AssessmentLinkableObjective = z.infer<typeof AssessmentLinkableObjectiveSchema>;
