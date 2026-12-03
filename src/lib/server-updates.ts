export {
  addGroupMemberAction,
  createGroupAction,
  deactivateGroupsAction,
  type DeactivateGroupsResult,
  deleteGroupAction,
  type GroupActionResult,
  importGroupMembersAction,
  joinGroupByCodeAction,
  type JoinGroupResult,
  leaveGroupAction,
  type LeaveGroupResult,
  listPupilsWithGroupsAction,
  type ProfileGroupsResult,
  promoteGroupsAction,
  type PromoteGroupsResult,
  readGroupAction,
  readGroupsAction,
  readProfileGroupsForCurrentUserAction,
  removeGroupMemberAction,
  resetPupilPasswordAction,
  updateGroupAction,
  updateGroupMemberRoleAction,
  updatePupilParentEmailAction,
} from "./server-actions/groups";

export {
  createUnitAction,
  deleteUnitAction,
  duplicateUnitAction,
  readUnitAction,
  readUnitsAction,
  triggerUnitActivateJobAction,
  triggerUnitDeactivateJobAction,
  triggerUnitUpdateJobAction,
  updateUnitAction,
} from "./server-actions/units";

export {
  createLearningObjectiveAction,
  deleteLearningObjectiveAction,
  type LearningObjectiveWithCriteria,
  readAllLearningObjectivesAction,
  readLearningObjectivesByUnitAction,
  reorderLearningObjectivesAction,
  type SuccessCriteriaInput,
  updateLearningObjectiveAction,
} from "./server-actions/learning-objectives";

export {
  createLessonAction,
  createLessonLearningObjectiveAction,
  createLessonLearningObjectiveFormAction,
  createLessonSuccessCriterionAction,
  createLessonSuccessCriterionFormAction,
  deactivateLessonAction,
  type LessonHeaderUpdateState,
  readActivitiesByUnitAction,
  readFileDownloadActivitiesByUnitAction,
  readFlashcardActivitiesByIdsAction,
  readLessonAction,
  readLessonDetailBootstrapAction,
  readLessonReferenceDataAction,
  readLessonsAction,
  readLessonsByUnitAction,
  reorderLessonsAction,
  setLessonSuccessCriteriaAction,
  toggleLessonActiveAction,
  triggerLessonCreateJobAction,
  updateLessonAction,
  updateLessonHeaderAction,
  updateLessonHeaderMutation,
} from "./server-actions/lessons";

export type {
  LessonSuccessCriterion,
  LessonWithObjectives,
  SuccessCriterion,
} from "@/types";

export {
  createAssignmentAction,
  deleteAssignmentAction,
  readAssignmentAction,
  readAssignmentsAction,
  readAssignmentsForGroupAction,
  updateAssignmentAction,
} from "./server-actions/assignments";
export { readAssignmentsBootstrapAction, readAssignmentsBootstrapForGroupsAction } from "./server-actions/assignments-bootstrap";

export {
  bulkOverrideAssignmentScoresAction,
  clearAssignmentSubmissionsAction,
  clearActivityAiMarksAction,
  overrideAssignmentScoreAction,
  readActivityMarkingGuidanceAction,
  readAssignmentResultsAction,
  resetAssignmentScoreAction,
  updateActivityMarkingGuidanceAction,
  updateAssignmentFeedbackVisibilityAction,
} from "./server-actions/assignment-results";
export { requestResubmissionAction } from "./server-actions/resubmit";
export { readPupilTasksAction } from "./server-actions/tasks";
export type { PupilTask, PupilTaskGroup } from "./server-actions/tasks";

export {
  checkLessonAccessForPupilAction,
  readLessonAssignmentsAction,
  readLessonAssignmentsForLessonAction,
} from "./server-actions/lesson-assignments";

export { readLessonAssignmentScoreSummariesAction } from "./server-actions/lesson-assignment-scores";

export {
  readSubjectsAction,
  readAllSubjectsAction,
  createSubjectAction,
  setSubjectActiveAction,
} from "./server-actions/subjects";

export {
  readMarkingGuidancesAction,
  readActiveMarkingGuidancesForSubjectAction,
  readMarkingGuidanceByIdAction,
  createMarkingGuidanceAction,
  updateMarkingGuidanceAction,
  setMarkingGuidanceActiveAction,
} from "./server-actions/marking-guidance";

export {
  readTeacherSubjectsAction,
  readAllTeacherSubjectsAction,
  updateTeacherSubjectsAction,
} from "./server-actions/teacher-subjects";

export {
  deleteUnitFileAction,
  getUnitFileDownloadUrlAction,
  listUnitFilesAction,
  uploadUnitFileAction,
} from "./server-actions/unit-files";

export {
  deleteLessonFileAction,
  getLessonFileDownloadUrlAction,
  listLessonFilesAction,
  uploadLessonFileAction,
} from "./server-actions/lesson-files";

export {
  deleteActivityFileAction,
  deletePupilActivitySubmissionAction,
  getActivityFileDownloadUrlAction,
  getPupilActivitySubmissionUrlAction,
  listActivityFilesAction,
  type LessonSubmissionFile,
  listLessonSubmissionFilesAction,
  listPupilActivitySubmissionsAction,
  updatePupilSubmissionInstructionsAction,
  updatePupilSubmissionStatusAction,
  uploadActivityFileAction,
  uploadPupilActivitySubmissionAction,
} from "./server-actions/lesson-activity-files";

export {
  createLessonLinkAction,
  deleteLessonLinkAction,
  listLessonLinksAction,
  updateLessonLinkAction,
} from "./server-actions/lesson-links";

export {
  createDateCommentAction,
  deleteDateCommentAction,
  listDateCommentsAction,
  updateDateCommentAction,
} from "./server-actions/date-comments";

export {
  createLessonActivityAction,
  deleteLessonActivityAction,
  listLessonActivitiesAction,
  readActivityByIdAction,
  reorderLessonActivitiesAction,
  updateLessonActivityAction,
  uploadActivitiesFromMarkdownAction,
} from "./server-actions/lesson-activities";

export {
  importSlidesAction,
  type ImportSlidesResult,
} from "./server-actions/slides-import";

export {
  uploadWorksheetTeacherFileAction,
  type UploadWorksheetTeacherFileResult,
} from "./server-actions/worksheet-assets";

export { resendWorksheetForMarkingAction } from "./server-actions/worksheet-remark";

export {
  linkLessonSuccessCriterionAction,
  listLessonsSuccessCriteriaAction,
  listLessonSuccessCriteriaAction,
  unlinkLessonSuccessCriterionAction,
} from "./server-actions/lesson-success-criteria";

export { listLessonsLearningObjectivesAction } from "./server-actions/lesson-learning-objectives";

export {
  editWorksheetTextAction,
  getLatestSubmissionForActivityAction,
  readLessonSubmissionSummariesAction,
  readSubmissionByIdAction,
  upsertGroupItemsSubmissionAction,
  upsertMatcherSubmissionAction,
  upsertSequenceSubmissionAction,
  upsertMcqSubmissionAction,
} from "./server-actions/submissions";

export { readSubmissionAttemptsAction } from "./server-actions/submission-attempts";

export {
  listShortTextSubmissionsAction,
  overrideShortTextSubmissionScoreAction,
  saveShortTextAnswerAction,
  toggleSubmissionFlagAction,
  triggerBulkAiMarkingAction,
  triggerManualAiMarkingAction,
} from "./server-actions/short-text";
export { saveUploadUrlAnswerAction } from "./server-actions/upload-url";
export { saveLongTextAnswerAction } from "./server-actions/long-text";

export {
  getQueueFileDownloadUrlAction,
  readQueueAllItemsAction,
  readQueueFiltersAction,
  readQueueItemsAction,
  updateUploadSubmissionStatusAction,
} from "./server-actions/upload-queue";

export { fetchLessonLinkMetadataAction } from "./server-actions/link-metadata";

export {
  batchCreateLosAndScsAction,
  checkSuccessCriteriaUsageAction,
  countActivitiesUsingCriterionAction,
  createCurriculumAction,
  moveLearningObjectiveAction,
  readCurriculaWithAOsAction,
  createCurriculumAssessmentObjectiveAction,
  createCurriculumLearningObjectiveAction,
  createCurriculumSuccessCriterionAction,
  deleteCurriculumAssessmentObjectiveAction,
  deleteCurriculumLearningObjectiveAction,
  deleteCurriculumSuccessCriterionAction,
  readAssessmentObjectivesAction,
  readCurriculaAction,
  readCurriculumDetailAction,
  readCurriculumSuccessCriteriaUsageAction,
  reorderCurriculumAssessmentObjectivesAction,
  reorderCurriculumLearningObjectivesAction,
  reorderCurriculumSuccessCriteriaAction,
  setSuccessCriterionDescriptorsAction,
  unassignSuccessCriteriaFromActivitiesAction,
  updateCurriculumAction,
  updateCurriculumAssessmentObjectiveAction,
  updateCurriculumLearningObjectiveAction,
  updateCurriculumSuccessCriterionAction,
  updateSuccessCriterionTypeAction,
} from "./server-actions/curricula";

export {
  readFeedbackForLessonAction,
  upsertFeedbackAction,
} from "./server-actions/feedback";

export { readPupilReportAction } from "./server-actions/pupils";
export {
  type PupilLessonsDetailBootstrap,
  type PupilLessonsSummaryBootstrap,
  readPupilLessonsDetailBootstrapAction,
  readPupilLessonsSummaryBootstrapAction,
} from "./server-actions/pupil-lessons";

export { readPupilUnitsBootstrapAction } from "./server-actions/pupil-units";

export {
  completeFlashcardSessionAction,
  readFlashcardDeckAction,
  readFlashcardsBootstrapAction,
  recordFlashcardAttemptAction,
  startFlashcardSessionAction,
} from "./server-actions/flashcards";

export {
  readClassFlashcardActivityAction,
  readFlashcardMonitorGroupsAction,
  readFlashcardSessionDetailAction,
  readLiveFlashcardMonitorAction,
  readStudyTrackerAction,
} from "./server-actions/flashcard-monitor";

export {
  readUnitFlashcardActivitiesAction,
  upsertDoFlashcardsSubmissionAction,
} from "./server-actions/do-flashcards";

export {
  readCurrentProfileAction,
  type ReadCurrentProfileResult,
  readProfileDetailAction,
  type ReadProfileDetailResult,
  setLessonViewModeAction,
  type SetLessonViewModeResult,
  toggleUserTeacherStatusAction,
  updateCurrentProfileAction,
  type UpdateCurrentProfileInput,
  type UpdateCurrentProfileResult,
  updateProfileDetailAction,
  type UpdateProfileDetailInput,
  type UpdateProfileDetailResult,
  updateProfilePasswordAction,
  type UpdateProfilePasswordResult,
  readTeachersAction,
} from "./server-actions/profile";

export { triggerFastUiUpdateAction } from "./server-actions/prototypes/fast-ui";

export {
  FAST_UI_INITIAL_STATE,
  FAST_UI_MAX_COUNTER,
  type FastUiActionState,
} from "./prototypes/fast-ui";
export {
  UNIT_MUTATION_INITIAL_STATE,
  type UnitMutationState,
} from "./prototypes/unit-mutations";
export {
  LESSON_MUTATION_INITIAL_STATE,
  type LessonMutationState,
} from "./prototypes/lesson-mutations";

export {
  clearSigninThrottleForPupilAction,
  getSessionProfileAction,
  issueSigninCsrfTokenAction,
  readPupilSigninLockStatusAction,
  signinAction,
  signoutAction,
  signupAction,
} from "./server-actions/auth";

export {
  createPeerReviewCommentAction,
  flagPeerReviewCommentAction,
  readAllPeerReviewCommentsForLessonAction,
  readFlaggedCommentsAction,
  readPeerReviewFilterOptionsAction,
  readPeerReviewCommentsAction,
  readReceivedCommentsAction,
  readShareActivitySubmissionsAction,
  removeShareMyWorkImageAction,
  reorderShareMyWorkImagesAction,
  uploadShareMyWorkImageAction,
} from "./server-actions/peer-review";

export {
  readAllGroupsAction,
  readWeeklyPlannerPupilAction,
  readWeeklyPlannerTeacherAction,
  createWeeklyPlanNoteAction,
  deleteWeeklyPlanNoteAction,
  createWeeklyPlanQuestionAction,
  createWeeklyPlanReplyAction,
} from "./server-actions/weekly-planner"

export {
  readMarkingQueueAction,
  readFlaggedSubmissionsAction,
  readMentionsAction,
  readRecentSubmissionsAction,
  markAllUnmarkedForLessonAction,
  readDashboardProgressAction,
  type DashboardProgressItem,
  type MarkingQueueItem,
  type FlaggedItem,
  type MentionItem,
  type RecentSubmissionsItem,
} from "./server-actions/dashboard"

export {
  addSubmissionCommentAction,
} from "./server-actions/submission-comments"

export {
  deletePlannerAssignmentAction,
  readGroupSowLessonsAction,
  readPlannerAssignmentsForWeekAction,
  readPlannerUnitOverviewAction,
  readPlannerWeekNoteAction,
  upsertPlannerWeekNoteAction,
  updatePlannerAssignmentExtrasAction,
  setPlannerLessonLockedAction,
  upsertPlannerAssignmentAction,
} from './server-actions/planner-assignments'
export type { SowWeekLesson } from './server-actions/planner-assignments'

export {
  readTimetableSlotGroupsAction,
  upsertTimetableSlotGroupAction,
} from './server-actions/timetable-slot-groups'

export {
  readPlannerPeriodFlagsForWeekAction,
  upsertPlannerPeriodFlagAction,
} from './server-actions/planner-period-flags'

export {
  readPublicLessonsAction,
  readPublicLessonActivitiesAction,
  toggleLessonPublicAction,
  setLessonHiddenFromPupilsAction,
} from "./server-actions/lessons"

export {
  readSchoolYearsAction,
  setCurrentSchoolYearAction,
  readActiveSchoolYearsAction,
  upsertSchoolYearAction,
  setSchoolYearActiveAction,
} from './server-actions/school-years'

export {
  readAiModelRoutesAction,
  upsertAiModelRouteAction,
  setAiModelRouteBatchAction,
  deleteAiModelRouteAction,
  readProviderKeyStatusAction,
} from './server-actions/ai-model-routes'

export {
  readHalfTermsAction,
  upsertHalfTermAction,
  readSowHalfTermUnitsAction,
  readTeacherGroupsForSowAction,
  readSowUnitPlacementsAction,
  addSowUnitPlacementAction,
  reorderSowUnitsAction,
  removeSowUnitPlacementAction,
  readSowUnitNotesAction,
  upsertSowUnitNoteAction,
  readSowImportSourcesAction,
  importSowUnitsFromGroupAction,
  readPlannerSowUnitsAction,
  readGroupSowScopeAction,
  readSharedSowUnitsAction,
  readSharedSowForGroupAction,
  addSharedSowUnitAction,
  removeSharedSowUnitAction,
  reorderSharedSowUnitsAction,
  readSharedSowScopesAction,
  readSharedSowDetailAction,
} from './server-actions/sow'

export {
  approveOAuthAuthorizationAction,
  denyOAuthAuthorizationAction,
  revokeConnectedAppAction,
} from "./server-actions/oauth"

export {
  readAssessmentsAction,
  readAssessmentAction,
  readAssessmentPupilAction,
  updateAssessmentMarkAction,
  updateAssessmentPupilFeedbackAction,
  setAssessmentFeedbackVisibleAction,
  mapAssessmentObjectiveAction,
  readMyAssessmentsAction,
  readMyAssessmentAction,
  deleteAssessmentAction,
  linkAssessmentFileAction,
  listAssessmentFilesAction,
  matchAssessmentFilesAction,
  removeAssessmentFileAction,
  renameAssessmentAction,
} from './server-actions/assessments'

export {
  readAssessmentPaperSetupAction,
  saveAssessmentQuestionsAction,
  sendHeldAssessmentQuestionsAction,
  sendUnmarkedAssessmentScriptsAction,
  splitAssessmentMarkSchemeAction,
  uploadAssessmentPaperFileAction,
} from './server-actions/assessment-paper-activity'

export {
  clearAssessmentQuestionFlagAction,
  setAssessmentQuestionFlagAction,
} from './server-actions/assessment-paper-results'

export {
  handInPowerPointAssessmentAction,
  reopenPowerPointAssessmentAction,
  readMyPowerPointAssessmentViewAction,
  readPowerPointAssessmentSlotsAction,
  removePracticalFileAction,
  removeSuppliedImageAction,
  uploadSuppliedImageAction,
} from './server-actions/powerpoint-assessment'

export type { PracticalSlotState, PracticalSlotsState, SuppliedImage } from './powerpoint-assessment/files'
export type { PupilPowerPointView } from './powerpoint-assessment/pupil-view'

export {
  checkEvidenceTemplateAction,
  checkStartingDatabaseAction,
  listSuppliedImagesAction,
  renameSuppliedImageAction,
} from './server-actions/powerpoint-assessment-editor'

export type { EvidenceTemplateCheck, StartingDatabaseCheck } from './powerpoint-assessment/editor'

export type { AssessmentPaperSetup, AssessmentPaperSetupQuestion } from './assessment-paper/setup'
export type { MarkSchemeProposal, MarkSchemeSplit } from './assessment-paper/mark-scheme-split'

export {
  readOAuthAdminStateAction,
  createApiKeyAction,
  rotateApiKeyAction,
  revokeApiKeyAction,
  updateApiKeyAction,
  createOAuthClientAction,
  updateOAuthClientAction,
  setOAuthClientEnabledAction,
  rotateOAuthClientSecretAction,
} from './server-actions/oauth-admin'

export { readYearGroupLevelsAction, saveYearGroupLevelsAction } from './server-actions/year-group-levels'

export { readUnitAuditAction } from './server-actions/unit-audits'
export { readLessonUnderstandingAction, recordLessonUnderstandingAction } from './server-actions/lesson-understanding'

export { readBackupRequestsAction, requestBackupAction } from './server-actions/backups'
export type { BackupRequest, BackupFile, BackupRequestStatus } from './backups/store'

export { sendTestEmailAction } from './server-actions/email'
export { requestPasswordResetAction, resetPasswordAction } from './server-actions/password-reset'
export type { ForgotPasswordState, ResetPasswordState } from './server-actions/password-reset'

export {
  mergePupilAccountsAction,
  readLikelyDuplicatePupilsAction,
  readPupilMergePreviewAction,
  searchPupilsForMergeAction,
} from './server-actions/pupil-merge'
export type { PupilMergePreview } from './server-actions/pupil-merge'
export type { MergeAccountSummary, MergeResult } from './pupil-merge/store'
