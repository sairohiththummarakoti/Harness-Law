import { index, integer, primaryKey, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';

export const cases=sqliteTable('cases',{
  ownerId:text('owner_id').primaryKey(),
  caseId:text('case_id').notNull(),
  revision:integer('revision').notNull().default(0),
  stateJson:text('state_json').notNull(),
  updatedAt:text('updated_at').notNull(),
});

export const accountIntakeEntries=sqliteTable('account_intake_entries',{
  ownerId:text('owner_id').primaryKey(),
  firstSeenAt:text('first_seen_at').notNull(),
  firstShownAt:text('first_shown_at'),
  flowVersion:integer('flow_version').notNull().default(1),
  coreCompletedAt:text('core_completed_at'),
  evidenceCompletedAt:text('evidence_completed_at'),
});

export const accountStorageConsents=sqliteTable('account_storage_consents',{
  ownerId:text('owner_id').primaryKey(),
  policyVersion:text('policy_version').notNull(),
  acceptedAt:text('accepted_at'),
  recordedAt:text('recorded_at').notNull(),
  revokedAt:text('revoked_at'),
  source:text('source').notNull(),
});

export const evidenceObjects=sqliteTable('evidence_objects',{
  id:text('id').primaryKey(),
  ownerId:text('owner_id').notNull(),
  caseId:text('case_id').notNull(),
  objectKey:text('object_key').notNull(),
  metadataJson:text('metadata_json').notNull(),
  createdAt:text('created_at').notNull(),
  deletedAt:text('deleted_at'),
});

export const evidenceDeletions=sqliteTable('evidence_deletions',{
  id:text('id').primaryKey(),
  ownerId:text('owner_id').notNull(),
  caseId:text('case_id').notNull(),
  targetKind:text('target_kind').notNull(),
  targetId:text('target_id').notNull(),
  expectedRevision:integer('expected_revision').notNull(),
  objectKeysJson:text('object_keys_json').notNull(),
  deletedFiles:integer('deleted_files').notNull(),
  deletedFolders:integer('deleted_folders').notNull(),
  createdAt:text('created_at').notNull(),
  completedAt:text('completed_at'),
},table=>[index('evidence_deletions_pending').on(table.ownerId,table.completedAt)]);

export const integrationCases=sqliteTable('integration_cases',{
  caseId:text('case_id').primaryKey(),
  ownerId:text('owner_id').notNull().unique(),
  revision:integer('revision').notNull().default(0),
  commitToken:text('commit_token').notNull(),
  nextJobAt:text('next_job_at'),
  updatedAt:text('updated_at').notNull(),
},table=>[index('integration_cases_next_job').on(table.nextJobAt)]);

export const integrationCaseChunks=sqliteTable('integration_case_chunks',{
  caseId:text('case_id').notNull().references(()=>integrationCases.caseId),
  revision:integer('revision').notNull(),
  chunkIndex:integer('chunk_index').notNull(),
  payload:text('payload').notNull(),
},table=>[primaryKey({columns:[table.caseId,table.revision,table.chunkIndex]})]);

export const authChallenges=sqliteTable('auth_challenges',{
  nonceHash:text('nonce_hash').primaryKey(),
  expiresAt:integer('expires_at').notNull(),
},table=>[index('auth_challenges_expiry').on(table.expiresAt)]);

export const authSessions=sqliteTable('auth_sessions',{
  tokenHash:text('token_hash').primaryKey(),
  userId:text('user_id').notNull(),
  email:text('email').notNull(),
  fullName:text('full_name'),
  expiresAt:integer('expires_at').notNull(),
},table=>[index('auth_sessions_expiry').on(table.expiresAt)]);

export const passwordAccounts=sqliteTable('password_accounts',{
  userId:text('user_id').primaryKey(),
  name:text('name').notNull(),
  email:text('email').notNull().unique(),
  pendingEmail:text('pending_email'),
  passwordHash:text('password_hash').notNull(),
  verifiedAt:integer('verified_at'),
  termsAcceptedAt:integer('terms_accepted_at').notNull(),
  termsVersion:text('terms_version').notNull().default('unspecified'),
  privacyVersion:text('privacy_version').notNull().default('unspecified'),
  createdAt:integer('created_at').notNull(),
},table=>[uniqueIndex('password_accounts_pending_email_unique').on(table.pendingEmail)]);
export const emailChallenges=sqliteTable('email_challenges',{
  tokenHash:text('token_hash').primaryKey(),
  userId:text('user_id').notNull(),
  purpose:text('purpose').notNull(),
  expiresAt:integer('expires_at').notNull(),
  createdAt:integer('created_at').notNull(),
});
export const passwordSessions=sqliteTable('password_sessions',{
  tokenHash:text('token_hash').primaryKey(),
  userId:text('user_id').notNull(),
  expiresAt:integer('expires_at').notNull(),
});
export const authRateLimits=sqliteTable('auth_rate_limits',{
  bucket:text('bucket').primaryKey(),
  windowStartedAt:integer('window_started_at').notNull(),
  attempts:integer('attempts').notNull(),
});

export const adminOwner=sqliteTable('admin_owner',{
  id:text('id').primaryKey(),
  userId:text('user_id').notNull(),
  provider:text('provider').notNull(),
  email:text('email').notNull(),
  displayName:text('display_name').notNull(),
  createdAt:integer('created_at').notNull(),
});

export const adminMembers=sqliteTable('admin_members',{
  userId:text('user_id').primaryKey(),
  provider:text('provider').notNull(),
  email:text('email').notNull(),
  displayName:text('display_name').notNull(),
  createdAt:integer('created_at').notNull(),
  createdBy:text('created_by').notNull(),
});

export const adminAudit=sqliteTable('admin_audit',{
  id:text('id').primaryKey(),
  action:text('action').notNull(),
  actorId:text('actor_id').notNull(),
  actorEmail:text('actor_email').notNull(),
  targetId:text('target_id').notNull(),
  targetEmail:text('target_email').notNull(),
  createdAt:integer('created_at').notNull(),
},table=>[index('admin_audit_created').on(table.createdAt)]);

export const analyticsUsers=sqliteTable('analytics_users',{
  userId:text('user_id').primaryKey(),
  provider:text('provider').notNull(),
  email:text('email').notNull(),
  displayName:text('display_name').notNull(),
  firstSeen:integer('first_seen').notNull(),
  lastSeen:integer('last_seen').notNull(),
  lastCountry:text('last_country'),
  lastRegion:text('last_region'),
  lastCity:text('last_city'),
},table=>[index('analytics_users_last_seen').on(table.lastSeen),index('analytics_users_first_seen').on(table.firstSeen)]);

export const analyticsEvents=sqliteTable('analytics_events',{
  id:text('id').primaryKey(),
  userId:text('user_id'),
  kind:text('kind').notNull(),
  page:text('page').notNull(),
  country:text('country'),
  region:text('region'),
  city:text('city'),
  device:text('device').notNull(),
  browser:text('browser').notNull(),
  referrer:text('referrer').notNull(),
  createdAt:integer('created_at').notNull(),
},table=>[index('analytics_events_created').on(table.createdAt),index('analytics_events_user_created').on(table.userId,table.createdAt),index('analytics_events_kind_created').on(table.kind,table.createdAt)]);

export const analyticsMeta=sqliteTable('analytics_meta',{
  key:text('key').primaryKey(),
  value:text('value').notNull(),
});

export const uscisSourceSnapshots=sqliteTable('uscis_source_snapshots',{
  sourceId:text('source_id').primaryKey(),
  snapshotJson:text('snapshot_json').notNull(),
  checkedAt:integer('checked_at').notNull().default(0),
  leaseUntil:integer('lease_until').notNull().default(0),
});

export const cloudDriveConnections = sqliteTable('cloud_drive_connections', {
  id: text('id').primaryKey(),
  ownerId: text('owner_id').notNull(),
  provider: text('provider').notNull(),
  displayName: text('display_name').notNull().default(''),
  scope: text('scope').notNull().default('whole_drive'),
  rootId: text('root_id').notNull(),
  rootName: text('root_name').notNull(),
  driveId: text('drive_id'),
  accountId: text('account_id').notNull(),
  accountLabel: text('account_label').notNull(),
  tokenCiphertext: text('token_ciphertext').notNull(),
  tokenExpiresAt: integer('token_expires_at').notNull(),
  status: text('status').notNull(),
  caseId: text('case_id'),
  evidenceFolderId: text('evidence_folder_id'),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
}, table => [index('cloud_drive_owner_status').on(table.ownerId, table.status)]);

export const cloudDriveAuthorizations = sqliteTable('cloud_drive_authorizations', {
  stateHash: text('state_hash').primaryKey(),
  ownerId: text('owner_id').notNull(),
  provider: text('provider').notNull(),
  browserHash: text('browser_hash').notNull(),
  verifierCiphertext: text('verifier_ciphertext').notNull(),
  returnTo: text('return_to').notNull(),
  expiresAt: integer('expires_at').notNull(),
}, table => [index('cloud_drive_authorization_expiry').on(table.expiresAt)]);

export const attorneys = sqliteTable('attorneys', {
  id: text('id').primaryKey(),
  userId: text('user_id'),
  name: text('name').notNull(),
  email: text('email').notNull(),
  status: text('status').notNull(),
  invitedBy: text('invited_by').notNull(),
  createdAt: integer('created_at').notNull(),
  activatedAt: integer('activated_at'),
  updatedAt: integer('updated_at').notNull(),
}, table => [uniqueIndex('attorneys_email_unique').on(table.email), uniqueIndex('attorneys_user_id_unique').on(table.userId)]);

export const attorneyInvites = sqliteTable('attorney_invites', {
  tokenHash: text('token_hash').primaryKey(),
  attorneyId: text('attorney_id').notNull(),
  email: text('email').notNull(),
  expiresAt: integer('expires_at').notNull(),
  consumedAt: integer('consumed_at'),
  createdAt: integer('created_at').notNull(),
}, table => [index('attorney_invites_attorney').on(table.attorneyId)]);

export const caseAssignments = sqliteTable('case_assignments', {
  id: text('id').primaryKey(),
  caseId: text('case_id').notNull(),
  ownerId: text('owner_id').notNull(),
  attorneyId: text('attorney_id').notNull(),
  assignedBy: text('assigned_by').notNull(),
  status: text('status').notNull(),
  adminNote: text('admin_note'),
  assignedAt: integer('assigned_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
}, table => [index('case_assignments_attorney_status').on(table.attorneyId, table.status), index('case_assignments_case_status').on(table.caseId, table.status)]);

export const attorneyReviews = sqliteTable('attorney_reviews', {
  id: text('id').primaryKey(),
  caseId: text('case_id').notNull(),
  attorneyId: text('attorney_id').notNull(),
  targetType: text('target_type').notNull(),
  targetId: text('target_id').notNull(),
  status: text('status').notNull(),
  note: text('note').notNull(),
  createdAt: integer('created_at').notNull(),
}, table => [index('attorney_reviews_case').on(table.caseId, table.createdAt)]);

export const attorneyTasks = sqliteTable('attorney_tasks', {
  id: text('id').primaryKey(),
  attorneyId: text('attorney_id').notNull(),
  caseId: text('case_id'),
  title: text('title').notNull(),
  category: text('category').notNull(),
  dueAt: text('due_at'),
  priority: text('priority').notNull(),
  status: text('status').notNull(),
  assignedTo: text('assigned_to').notNull().default(''),
  relatedObjectId: text('related_object_id'),
  commentsJson: text('comments_json').notNull().default('[]'),
  createdAt: integer('created_at').notNull(),
}, table => [index('attorney_tasks_attorney_status').on(table.attorneyId, table.status)]);

export const clientMessages = sqliteTable('client_messages', {
  id: text('id').primaryKey(),
  caseId: text('case_id').notNull(),
  ownerId: text('owner_id').notNull(),
  senderRole: text('sender_role').notNull(),
  senderId: text('sender_id').notNull(),
  senderName: text('sender_name').notNull(),
  body: text('body').notNull(),
  createdAt: integer('created_at').notNull(),
}, table => [index('client_messages_case_created').on(table.caseId, table.createdAt)]);

export const evidenceReviews = sqliteTable('evidence_reviews', {
  id: text('id').primaryKey(),
  caseId: text('case_id').notNull(),
  objectId: text('object_id').notNull(),
  attorneyId: text('attorney_id').notNull(),
  reviewStatus: text('review_status').notNull(),
  roleTier: text('role_tier').notNull(),
  associatedCriteriaJson: text('associated_criteria_json').notNull(),
  aiSuggestionStatus: text('ai_suggestion_status').notNull(),
  extractedVerified: integer('extracted_verified').notNull(),
  weaknesses: text('weaknesses').notNull(),
  missingProof: text('missing_proof').notNull(),
  updatedAt: integer('updated_at').notNull(),
}, table => [uniqueIndex('evidence_reviews_case_object').on(table.caseId, table.objectId)]);

export const evidenceAnnotations = sqliteTable('evidence_annotations', {
  id: text('id').primaryKey(),
  caseId: text('case_id').notNull(),
  objectId: text('object_id').notNull(),
  attorneyId: text('attorney_id').notNull(),
  page: integer('page').notNull(),
  color: text('color').notNull(),
  kind: text('kind').notNull(),
  quote: text('quote').notNull(),
  comment: text('comment').notNull(),
  createdAt: integer('created_at').notNull(),
}, table => [index('evidence_annotations_case_object').on(table.caseId, table.objectId, table.createdAt)]);

export const criterionAssessments = sqliteTable('criterion_assessments', {
  id: text('id').primaryKey(),
  caseId: text('case_id').notNull(),
  attorneyId: text('attorney_id').notNull(),
  criterion: text('criterion').notNull(),
  reviewStatus: text('review_status').notNull(),
  assessmentNotes: text('assessment_notes').notNull(),
  strengths: text('strengths').notNull(),
  weaknesses: text('weaknesses').notNull(),
  missingEvidence: text('missing_evidence').notNull(),
  legalAuthorities: text('legal_authorities').notNull(),
  checklistJson: text('checklist_json').notNull(),
  updatedAt: integer('updated_at').notNull(),
}, table => [uniqueIndex('criterion_assessments_case_criterion').on(table.caseId, table.criterion)]);

export const finalMeritsAssessments = sqliteTable('final_merits_assessments', {
  id: text('id').primaryKey(),
  caseId: text('case_id').notNull(),
  attorneyId: text('attorney_id').notNull(),
  determinationStatus: text('determination_status').notNull(),
  sustainedAcclaim: text('sustained_acclaim').notNull(),
  overallImpact: text('overall_impact').notNull(),
  totalityAssessment: text('totality_assessment').notNull(),
  topOfFieldConclusion: text('top_of_field_conclusion').notNull(),
  updatedAt: integer('updated_at').notNull(),
}, table => [uniqueIndex('final_merits_case').on(table.caseId)]);

export const petitionDrafts = sqliteTable('petition_drafts', {
  id: text('id').primaryKey(),
  caseId: text('case_id').notNull(),
  attorneyId: text('attorney_id').notNull(),
  docKind: text('doc_kind').notNull(),
  title: text('title').notNull(),
  version: integer('version').notNull(),
  approvalStatus: text('approval_status').notNull(),
  sectionsJson: text('sections_json').notNull(),
  metadataJson: text('metadata_json').notNull(),
  createdAt: integer('created_at').notNull(),
}, table => [index('petition_drafts_case_kind_version').on(table.caseId, table.docKind, table.createdAt)]);
