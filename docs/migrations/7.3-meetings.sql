begin;
create extension if not exists pg_trgm;
CREATE TABLE "meeting_action_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"meeting_id" uuid NOT NULL,
	"summary_id" uuid,
	"source" text NOT NULL,
	"text" text NOT NULL,
	"detail" text,
	"owner_user_id" uuid,
	"owner_name" text,
	"due_date" date,
	"due_text" text,
	"source_segment_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"status" text DEFAULT 'proposed' NOT NULL,
	"task_target_id" uuid,
	"task_row_id" uuid,
	"sent_by" uuid,
	"sent_at" timestamp with time zone,
	"send_error" text,
	"position" text NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "meeting_action_items_text" CHECK (char_length("meeting_action_items"."text") between 1 and 300)
);
CREATE TABLE "meeting_attendees" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"meeting_id" uuid NOT NULL,
	"user_id" uuid,
	"display_name" text NOT NULL,
	"email" text,
	"is_external" boolean DEFAULT false NOT NULL,
	"speaker_label" text,
	"added_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "meeting_attendees_external" CHECK (not "meeting_attendees"."is_external" or "meeting_attendees"."user_id" is null),
	CONSTRAINT "meeting_attendees_name" CHECK (char_length("meeting_attendees"."display_name") between 1 and 80)
);
CREATE TABLE "meeting_jobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"dedupe_key" text,
	"status" text DEFAULT 'queued' NOT NULL,
	"run_at" timestamp with time zone DEFAULT now() NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	"locked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE TABLE "meeting_notes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"meeting_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"content" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"plain_text" text DEFAULT '' NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"enhance_status" text DEFAULT 'none' NOT NULL,
	"enhanced_content" jsonb,
	"enhanced_from_version" integer,
	"enhanced_at" timestamp with time zone,
	"enhance_error" text,
	"view_mode" text DEFAULT 'enhanced' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE TABLE "meeting_share_scopes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"meeting_id" uuid NOT NULL,
	"share_id" uuid NOT NULL,
	"include_action_items" boolean DEFAULT true NOT NULL,
	"include_notes" boolean DEFAULT false NOT NULL,
	"include_transcript" boolean DEFAULT true NOT NULL,
	"include_audio" boolean DEFAULT false NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "meeting_share_scopes_share_id_unique" UNIQUE("share_id")
);
CREATE TABLE "meeting_summaries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"meeting_id" uuid NOT NULL,
	"version_no" integer NOT NULL,
	"is_current" boolean DEFAULT false NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"trigger" text NOT NULL,
	"model" text NOT NULL,
	"prompt_version" text NOT NULL,
	"language" text NOT NULL,
	"overview" text,
	"key_points" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"decisions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"input_hash" text NOT NULL,
	"edited" boolean DEFAULT false NOT NULL,
	"edited_by" uuid,
	"edited_at" timestamp with time zone,
	"input_tokens" integer,
	"output_tokens" integer,
	"cached_tokens" integer,
	"attempt" smallint DEFAULT 0 NOT NULL,
	"error" text,
	"requested_by" uuid,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE TABLE "meeting_task_targets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"name" text NOT NULL,
	"table_id" uuid NOT NULL,
	"field_map" jsonb NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone
);
CREATE TABLE "meeting_templates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"icon_emoji" text,
	"sections" jsonb NOT NULL,
	"summary_instructions" text,
	"title_pattern" text DEFAULT '{template}, {date}' NOT NULL,
	"default_mode" text,
	"default_language" text,
	"default_attendee_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"default_task_target_id" uuid,
	"position" text NOT NULL,
	"use_count" integer DEFAULT 0 NOT NULL,
	"last_used_at" timestamp with time zone,
	"created_by" uuid NOT NULL,
	"updated_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "meeting_templates_name_len" CHECK (char_length("meeting_templates"."name") between 1 and 60)
);
CREATE TABLE "meetings" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"template_id" uuid,
	"template_snapshot" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"mode" text NOT NULL,
	"language" text NOT NULL,
	"status" text DEFAULT 'recording' NOT NULL,
	"stopped_reason" text,
	"owner_user_id" uuid NOT NULL,
	"linked_page_id" uuid,
	"held_at" timestamp with time zone NOT NULL,
	"started_at" timestamp with time zone,
	"ended_at" timestamp with time zone,
	"recorded_ms" bigint DEFAULT 0 NOT NULL,
	"last_heartbeat_at" timestamp with time zone,
	"consent_ack_by" uuid NOT NULL,
	"consent_ack_at" timestamp with time zone NOT NULL,
	"consent_version" integer NOT NULL,
	"consent_text" text NOT NULL,
	"summary_status" text DEFAULT 'none' NOT NULL,
	"transcript_edited_since_summary" boolean DEFAULT false NOT NULL,
	"action_items_total" smallint DEFAULT 0 NOT NULL,
	"action_items_sent" smallint DEFAULT 0 NOT NULL,
	"calendar_event_id" uuid,
	"phone_number" text,
	"failure_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "meetings_mode" CHECK ("meetings"."mode" in ('in_person', 'online', 'upload', 'phone_call', 'notes_only')),
	CONSTRAINT "meetings_language" CHECK ("meetings"."language" in ('en', 'hi', 'hinglish')),
	CONSTRAINT "meetings_status_v" CHECK ("meetings"."status" in ('recording', 'paused', 'processing', 'ready', 'failed')),
	CONSTRAINT "meetings_summary_status" CHECK ("meetings"."summary_status" in ('none', 'queued', 'running', 'ready', 'failed'))
);
CREATE TABLE "recording_chunks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"recording_id" uuid NOT NULL,
	"channel" text NOT NULL,
	"seq" integer NOT NULL,
	"start_ms" bigint NOT NULL,
	"duration_ms" integer NOT NULL,
	"mime" text NOT NULL,
	"size_bytes" integer NOT NULL,
	"sha256" text NOT NULL,
	"storage_key" text NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "recording_chunks_size" CHECK ("recording_chunks"."size_bytes" <= 67108864)
);
CREATE TABLE "recording_gaps" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"recording_id" uuid NOT NULL,
	"channel" text NOT NULL,
	"start_ms" bigint NOT NULL,
	"end_ms" bigint NOT NULL,
	"reason" text NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"repaired_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "recording_gaps_range" CHECK ("recording_gaps"."end_ms" > "recording_gaps"."start_ms")
);
CREATE TABLE "recordings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"meeting_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"channels" text[] NOT NULL,
	"pauses" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"duration_ms" bigint,
	"final_files" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"total_bytes" bigint DEFAULT 0 NOT NULL,
	"source_name" text,
	"declared_bytes" bigint,
	"client_info" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"delete_after" date,
	"delete_status" text DEFAULT 'kept' NOT NULL,
	"last_reminded_at" timestamp with time zone,
	"deletion_confirmed_by" uuid,
	"audio_deleted_at" timestamp with time zone,
	"delete_error" text,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE TABLE "transcript_segments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"transcript_id" uuid NOT NULL,
	"recording_id" uuid NOT NULL,
	"channel" text NOT NULL,
	"speaker_label" text NOT NULL,
	"start_ms" bigint NOT NULL,
	"end_ms" bigint NOT NULL,
	"text" text NOT NULL,
	"original_text" text,
	"detected_language" text,
	"confidence" real,
	"source" text DEFAULT 'live' NOT NULL,
	"is_suppressed" boolean DEFAULT false NOT NULL,
	"edited_by" uuid,
	"edited_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "transcript_segments_range" CHECK ("transcript_segments"."end_ms" >= "transcript_segments"."start_ms"),
	CONSTRAINT "transcript_segments_len" CHECK (char_length("transcript_segments"."text") <= 4000)
);
CREATE TABLE "transcripts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"meeting_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"provider_model" text,
	"language" text NOT NULL,
	"status" text DEFAULT 'live' NOT NULL,
	"segment_count" integer DEFAULT 0 NOT NULL,
	"word_count" integer DEFAULT 0 NOT NULL,
	"edited_segment_count" integer DEFAULT 0 NOT NULL,
	"metrics" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"error" text,
	"finalized_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "transcripts_meeting_id_unique" UNIQUE("meeting_id")
);
CREATE TABLE "voice_profiles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"embedding" text,
	"model_version" text,
	"sample_key" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"error" text,
	"consented_at" timestamp with time zone NOT NULL,
	"consent_text" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "voice_profiles_user_id_unique" UNIQUE("user_id")
);
ALTER TABLE "meeting_action_items" ADD CONSTRAINT "meeting_action_items_meeting_id_meetings_id_fk" FOREIGN KEY ("meeting_id") REFERENCES "public"."meetings"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "meeting_action_items" ADD CONSTRAINT "meeting_action_items_summary_id_meeting_summaries_id_fk" FOREIGN KEY ("summary_id") REFERENCES "public"."meeting_summaries"("id") ON DELETE set null ON UPDATE no action;
ALTER TABLE "meeting_action_items" ADD CONSTRAINT "meeting_action_items_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "meeting_action_items" ADD CONSTRAINT "meeting_action_items_task_target_id_meeting_task_targets_id_fk" FOREIGN KEY ("task_target_id") REFERENCES "public"."meeting_task_targets"("id") ON DELETE set null ON UPDATE no action;
ALTER TABLE "meeting_action_items" ADD CONSTRAINT "meeting_action_items_task_row_id_pages_id_fk" FOREIGN KEY ("task_row_id") REFERENCES "public"."pages"("id") ON DELETE set null ON UPDATE no action;
ALTER TABLE "meeting_action_items" ADD CONSTRAINT "meeting_action_items_sent_by_users_id_fk" FOREIGN KEY ("sent_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "meeting_action_items" ADD CONSTRAINT "meeting_action_items_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "meeting_attendees" ADD CONSTRAINT "meeting_attendees_meeting_id_meetings_id_fk" FOREIGN KEY ("meeting_id") REFERENCES "public"."meetings"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "meeting_attendees" ADD CONSTRAINT "meeting_attendees_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "meeting_attendees" ADD CONSTRAINT "meeting_attendees_added_by_users_id_fk" FOREIGN KEY ("added_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "meeting_notes" ADD CONSTRAINT "meeting_notes_meeting_id_meetings_id_fk" FOREIGN KEY ("meeting_id") REFERENCES "public"."meetings"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "meeting_notes" ADD CONSTRAINT "meeting_notes_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "meeting_share_scopes" ADD CONSTRAINT "meeting_share_scopes_meeting_id_meetings_id_fk" FOREIGN KEY ("meeting_id") REFERENCES "public"."meetings"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "meeting_share_scopes" ADD CONSTRAINT "meeting_share_scopes_share_id_page_shares_id_fk" FOREIGN KEY ("share_id") REFERENCES "public"."page_shares"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "meeting_share_scopes" ADD CONSTRAINT "meeting_share_scopes_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "meeting_summaries" ADD CONSTRAINT "meeting_summaries_meeting_id_meetings_id_fk" FOREIGN KEY ("meeting_id") REFERENCES "public"."meetings"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "meeting_summaries" ADD CONSTRAINT "meeting_summaries_edited_by_users_id_fk" FOREIGN KEY ("edited_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "meeting_summaries" ADD CONSTRAINT "meeting_summaries_requested_by_users_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "meeting_task_targets" ADD CONSTRAINT "meeting_task_targets_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "meeting_task_targets" ADD CONSTRAINT "meeting_task_targets_table_id_pages_id_fk" FOREIGN KEY ("table_id") REFERENCES "public"."pages"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "meeting_task_targets" ADD CONSTRAINT "meeting_task_targets_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "meeting_templates" ADD CONSTRAINT "meeting_templates_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "meeting_templates" ADD CONSTRAINT "meeting_templates_default_task_target_id_meeting_task_targets_id_fk" FOREIGN KEY ("default_task_target_id") REFERENCES "public"."meeting_task_targets"("id") ON DELETE set null ON UPDATE no action;
ALTER TABLE "meeting_templates" ADD CONSTRAINT "meeting_templates_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "meeting_templates" ADD CONSTRAINT "meeting_templates_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "meetings" ADD CONSTRAINT "meetings_id_pages_id_fk" FOREIGN KEY ("id") REFERENCES "public"."pages"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "meetings" ADD CONSTRAINT "meetings_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "meetings" ADD CONSTRAINT "meetings_template_id_meeting_templates_id_fk" FOREIGN KEY ("template_id") REFERENCES "public"."meeting_templates"("id") ON DELETE set null ON UPDATE no action;
ALTER TABLE "meetings" ADD CONSTRAINT "meetings_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "meetings" ADD CONSTRAINT "meetings_linked_page_id_pages_id_fk" FOREIGN KEY ("linked_page_id") REFERENCES "public"."pages"("id") ON DELETE set null ON UPDATE no action;
ALTER TABLE "meetings" ADD CONSTRAINT "meetings_consent_ack_by_users_id_fk" FOREIGN KEY ("consent_ack_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "recording_chunks" ADD CONSTRAINT "recording_chunks_recording_id_recordings_id_fk" FOREIGN KEY ("recording_id") REFERENCES "public"."recordings"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "recording_gaps" ADD CONSTRAINT "recording_gaps_recording_id_recordings_id_fk" FOREIGN KEY ("recording_id") REFERENCES "public"."recordings"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "recordings" ADD CONSTRAINT "recordings_meeting_id_meetings_id_fk" FOREIGN KEY ("meeting_id") REFERENCES "public"."meetings"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "recordings" ADD CONSTRAINT "recordings_deletion_confirmed_by_users_id_fk" FOREIGN KEY ("deletion_confirmed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "transcript_segments" ADD CONSTRAINT "transcript_segments_transcript_id_transcripts_id_fk" FOREIGN KEY ("transcript_id") REFERENCES "public"."transcripts"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "transcript_segments" ADD CONSTRAINT "transcript_segments_recording_id_recordings_id_fk" FOREIGN KEY ("recording_id") REFERENCES "public"."recordings"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "transcript_segments" ADD CONSTRAINT "transcript_segments_edited_by_users_id_fk" FOREIGN KEY ("edited_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "transcripts" ADD CONSTRAINT "transcripts_meeting_id_meetings_id_fk" FOREIGN KEY ("meeting_id") REFERENCES "public"."meetings"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "voice_profiles" ADD CONSTRAINT "voice_profiles_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "voice_profiles" ADD CONSTRAINT "voice_profiles_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
CREATE INDEX "meeting_action_items_meeting" ON "meeting_action_items" USING btree ("meeting_id","status");
CREATE UNIQUE INDEX "meeting_attendees_user" ON "meeting_attendees" USING btree ("meeting_id","user_id") WHERE "meeting_attendees"."user_id" is not null;
CREATE UNIQUE INDEX "meeting_attendees_speaker" ON "meeting_attendees" USING btree ("meeting_id","speaker_label") WHERE "meeting_attendees"."speaker_label" is not null;
CREATE INDEX "meeting_jobs_due" ON "meeting_jobs" USING btree ("status","run_at");
CREATE UNIQUE INDEX "meeting_jobs_dedupe" ON "meeting_jobs" USING btree ("dedupe_key") WHERE "meeting_jobs"."status" in ('queued', 'running');
CREATE UNIQUE INDEX "meeting_notes_user" ON "meeting_notes" USING btree ("meeting_id","user_id");
CREATE UNIQUE INDEX "meeting_summaries_version" ON "meeting_summaries" USING btree ("meeting_id","version_no");
CREATE UNIQUE INDEX "meeting_summaries_current" ON "meeting_summaries" USING btree ("meeting_id") WHERE "meeting_summaries"."is_current";
CREATE UNIQUE INDEX "meeting_task_targets_name" ON "meeting_task_targets" USING btree ("workspace_id",lower("name")) WHERE "meeting_task_targets"."deleted_at" is null;
CREATE UNIQUE INDEX "meeting_task_targets_default" ON "meeting_task_targets" USING btree ("workspace_id") WHERE "meeting_task_targets"."is_default" and "meeting_task_targets"."deleted_at" is null;
CREATE UNIQUE INDEX "meeting_templates_name" ON "meeting_templates" USING btree ("workspace_id",lower("name")) WHERE "meeting_templates"."deleted_at" is null;
CREATE INDEX "meeting_templates_order" ON "meeting_templates" USING btree ("workspace_id","position") WHERE "meeting_templates"."deleted_at" is null;
CREATE INDEX "meetings_list" ON "meetings" USING btree ("workspace_id","held_at","id");
CREATE INDEX "meetings_status" ON "meetings" USING btree ("workspace_id","status");
CREATE INDEX "meetings_linked" ON "meetings" USING btree ("linked_page_id","held_at");
CREATE INDEX "meetings_heartbeat" ON "meetings" USING btree ("status","last_heartbeat_at") WHERE "meetings"."status" in ('recording', 'paused');
CREATE UNIQUE INDEX "recording_chunks_seq" ON "recording_chunks" USING btree ("recording_id","channel","seq");
CREATE INDEX "recording_gaps_status" ON "recording_gaps" USING btree ("recording_id","status");
CREATE INDEX "recordings_meeting" ON "recordings" USING btree ("meeting_id");
CREATE INDEX "recordings_delete" ON "recordings" USING btree ("delete_status","delete_after");
CREATE INDEX "transcript_segments_order" ON "transcript_segments" USING btree ("transcript_id","start_ms","id");
CREATE UNIQUE INDEX "transcript_segments_once" ON "transcript_segments" USING btree ("recording_id","channel","start_ms");
CREATE INDEX "transcript_segments_trgm" ON "transcript_segments" USING gin ("text" gin_trgm_ops);
commit;
