export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  public: {
    Tables: {
      account_inactivity_warnings: {
        Row: {
          claimed_at: string
          deletion_due_at: string | null
          sent_at: string | null
          user_id: string
        }
        Insert: {
          claimed_at?: string
          deletion_due_at?: string | null
          sent_at?: string | null
          user_id: string
        }
        Update: {
          claimed_at?: string
          deletion_due_at?: string | null
          sent_at?: string | null
          user_id?: string
        }
        Relationships: []
      }
      account_visits: {
        Row: {
          last_visit_on: string
          user_id: string
        }
        Insert: {
          last_visit_on: string
          user_id: string
        }
        Update: {
          last_visit_on?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "account_visits_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: true
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      admin_actions: {
        Row: {
          action: string
          actor_user_id: string
          created_at: string
          id: number
          result: string
          subject_user_id: string | null
          target: string | null
        }
        Insert: {
          action: string
          actor_user_id: string
          created_at?: string
          id?: never
          result: string
          subject_user_id?: string | null
          target?: string | null
        }
        Update: {
          action?: string
          actor_user_id?: string
          created_at?: string
          id?: never
          result?: string
          subject_user_id?: string | null
          target?: string | null
        }
        Relationships: []
      }
      alert_events: {
        Row: {
          created_at: string
          entity_id: string
          env: string
          event_type: string
          id: number
          message: string | null
          rule_id: string
          severity: string | null
          value: number | null
        }
        Insert: {
          created_at?: string
          entity_id?: string
          env: string
          event_type: string
          id?: never
          message?: string | null
          rule_id: string
          severity?: string | null
          value?: number | null
        }
        Update: {
          created_at?: string
          entity_id?: string
          env?: string
          event_type?: string
          id?: never
          message?: string | null
          rule_id?: string
          severity?: string | null
          value?: number | null
        }
        Relationships: []
      }
      alert_locks: {
        Row: {
          expires_at: string
          locked_at: string
          locked_by: string | null
          name: string
        }
        Insert: {
          expires_at: string
          locked_at?: string
          locked_by?: string | null
          name: string
        }
        Update: {
          expires_at?: string
          locked_at?: string
          locked_by?: string | null
          name?: string
        }
        Relationships: []
      }
      alert_notification_config: {
        Row: {
          discord_channel_id: string | null
          discord_severity: string
          discord_target: string
          env: string
          telegram_chat_id: string | null
          telegram_severity: string
          updated_at: string
          updated_by: string | null
        }
        Insert: {
          discord_channel_id?: string | null
          discord_severity?: string
          discord_target?: string
          env: string
          telegram_chat_id?: string | null
          telegram_severity?: string
          updated_at?: string
          updated_by?: string | null
        }
        Update: {
          discord_channel_id?: string | null
          discord_severity?: string
          discord_target?: string
          env?: string
          telegram_chat_id?: string | null
          telegram_severity?: string
          updated_at?: string
          updated_by?: string | null
        }
        Relationships: []
      }
      alert_rule_config: {
        Row: {
          crit: number | null
          enabled: boolean
          envs: string[] | null
          for_ticks: number | null
          rule_id: string
          updated_at: string
          updated_by: string | null
          warn: number | null
        }
        Insert: {
          crit?: number | null
          enabled?: boolean
          envs?: string[] | null
          for_ticks?: number | null
          rule_id: string
          updated_at?: string
          updated_by?: string | null
          warn?: number | null
        }
        Update: {
          crit?: number | null
          enabled?: boolean
          envs?: string[] | null
          for_ticks?: number | null
          rule_id?: string
          updated_at?: string
          updated_by?: string | null
          warn?: number | null
        }
        Relationships: []
      }
      alert_state: {
        Row: {
          consecutive_breaches: number
          entity_id: string
          env: string
          first_fired_at: string | null
          id: string
          last_notified_at: string | null
          last_value: number | null
          message: string | null
          notify_failed: boolean
          rule_id: string
          severity: string | null
          silenced_until: string | null
          status: string
          updated_at: string
        }
        Insert: {
          consecutive_breaches?: number
          entity_id?: string
          env: string
          first_fired_at?: string | null
          id?: string
          last_notified_at?: string | null
          last_value?: number | null
          message?: string | null
          notify_failed?: boolean
          rule_id: string
          severity?: string | null
          silenced_until?: string | null
          status?: string
          updated_at?: string
        }
        Update: {
          consecutive_breaches?: number
          entity_id?: string
          env?: string
          first_fired_at?: string | null
          id?: string
          last_notified_at?: string | null
          last_value?: number | null
          message?: string | null
          notify_failed?: boolean
          rule_id?: string
          severity?: string | null
          silenced_until?: string | null
          status?: string
          updated_at?: string
        }
        Relationships: []
      }
      analytics_opt_outs: {
        Row: {
          created_at: string
          user_id: string
        }
        Insert: {
          created_at?: string
          user_id: string
        }
        Update: {
          created_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "analytics_opt_outs_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: true
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      backup_events: {
        Row: {
          dedupe_key: string
          event_type: string
          fields: Json
          guests: Json | null
          id: string
          job_id: string | null
          matched: boolean
          message: string
          occurred_at: string
          received_at: string
          severity: string
          source: string
          title: string
        }
        Insert: {
          dedupe_key: string
          event_type: string
          fields?: Json
          guests?: Json | null
          id?: string
          job_id?: string | null
          matched?: boolean
          message?: string
          occurred_at: string
          received_at?: string
          severity: string
          source: string
          title: string
        }
        Update: {
          dedupe_key?: string
          event_type?: string
          fields?: Json
          guests?: Json | null
          id?: string
          job_id?: string | null
          matched?: boolean
          message?: string
          occurred_at?: string
          received_at?: string
          severity?: string
          source?: string
          title?: string
        }
        Relationships: []
      }
      backup_poll_state: {
        Row: {
          claimed_at: string | null
          claimed_by: string | null
          data: Json
          id: string
          polled_at: string | null
          updated_at: string
        }
        Insert: {
          claimed_at?: string | null
          claimed_by?: string | null
          data?: Json
          id: string
          polled_at?: string | null
          updated_at?: string
        }
        Update: {
          claimed_at?: string | null
          claimed_by?: string | null
          data?: Json
          id?: string
          polled_at?: string | null
          updated_at?: string
        }
        Relationships: []
      }
      banned_accounts: {
        Row: {
          banned_at: string
          discord_user_id: string | null
          id: string
          purge_due_at: string
          reason: string
          twitch_user_id: string | null
          user_id: string | null
        }
        Insert: {
          banned_at?: string
          discord_user_id?: string | null
          id?: string
          purge_due_at?: string
          reason: string
          twitch_user_id?: string | null
          user_id?: string | null
        }
        Update: {
          banned_at?: string
          discord_user_id?: string | null
          id?: string
          purge_due_at?: string
          reason?: string
          twitch_user_id?: string | null
          user_id?: string | null
        }
        Relationships: []
      }
      banned_identities: {
        Row: {
          ban_id: string
          created_at: string
          provider: string
          provider_id: string
        }
        Insert: {
          ban_id: string
          created_at?: string
          provider: string
          provider_id: string
        }
        Update: {
          ban_id?: string
          created_at?: string
          provider?: string
          provider_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "banned_identities_ban_id_fkey"
            columns: ["ban_id"]
            isOneToOne: false
            referencedRelation: "banned_accounts"
            referencedColumns: ["id"]
          },
        ]
      }
      broadcaster_live_status: {
        Row: {
          broadcaster_id: string
          broadcaster_name: string
          category_id: string | null
          category_name: string | null
          created_at: string
          id: string
          is_live: boolean
          pending_online_at: string | null
          pending_online_event: Json | null
          stream_ended_at: string | null
          stream_id: string | null
          stream_started_at: string | null
          title: string | null
          updated_at: string
        }
        Insert: {
          broadcaster_id: string
          broadcaster_name: string
          category_id?: string | null
          category_name?: string | null
          created_at?: string
          id?: string
          is_live?: boolean
          pending_online_at?: string | null
          pending_online_event?: Json | null
          stream_ended_at?: string | null
          stream_id?: string | null
          stream_started_at?: string | null
          title?: string | null
          updated_at?: string
        }
        Update: {
          broadcaster_id?: string
          broadcaster_name?: string
          category_id?: string | null
          category_name?: string | null
          created_at?: string
          id?: string
          is_live?: boolean
          pending_online_at?: string | null
          pending_online_event?: Json | null
          stream_ended_at?: string | null
          stream_id?: string | null
          stream_started_at?: string | null
          title?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "broadcaster_live_status_broadcaster_id_fkey"
            columns: ["broadcaster_id"]
            isOneToOne: true
            referencedRelation: "integrations_twitch"
            referencedColumns: ["twitch_user_id"]
          },
        ]
      }
      chat_command_names: {
        Row: {
          command_id: string
          name: string
          user_id: string
        }
        Insert: {
          command_id: string
          name: string
          user_id: string
        }
        Update: {
          command_id?: string
          name?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "chat_command_names_command_id_fkey"
            columns: ["command_id"]
            isOneToOne: false
            referencedRelation: "chat_commands"
            referencedColumns: ["id"]
          },
        ]
      }
      chat_commands: {
        Row: {
          active_when: string
          answer: string | null
          builtin: string | null
          cooldown: Json
          created_at: string
          description: string
          discord_who: Json
          enabled: boolean
          id: string
          names: string[]
          on_discord: boolean
          on_twitch: boolean
          starts_workflow: boolean
          twitch_who: Json
          updated_at: string
          user_id: string
          workflow_id: string | null
        }
        Insert: {
          active_when?: string
          answer?: string | null
          builtin?: string | null
          cooldown?: Json
          created_at?: string
          description?: string
          discord_who?: Json
          enabled?: boolean
          id?: string
          names: string[]
          on_discord?: boolean
          on_twitch?: boolean
          starts_workflow?: boolean
          twitch_who?: Json
          updated_at?: string
          user_id: string
          workflow_id?: string | null
        }
        Update: {
          active_when?: string
          answer?: string | null
          builtin?: string | null
          cooldown?: Json
          created_at?: string
          description?: string
          discord_who?: Json
          enabled?: boolean
          id?: string
          names?: string[]
          on_discord?: boolean
          on_twitch?: boolean
          starts_workflow?: boolean
          twitch_who?: Json
          updated_at?: string
          user_id?: string
          workflow_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "chat_commands_workflow_fkey"
            columns: ["workflow_id", "user_id"]
            isOneToOne: false
            referencedRelation: "workflows"
            referencedColumns: ["id", "user_id"]
          },
        ]
      }
      chat_timers: {
        Row: {
          created_at: string
          enabled: boolean
          enabled_at: string
          every_minutes: number
          highlight: boolean
          id: string
          last_posted_at: string | null
          messages: string[]
          messages_missing: number | null
          min_chat_messages: number
          name: string
          posts: number
          problem: string | null
          updated_at: string
          user_id: string
        }
        Insert: {
          created_at?: string
          enabled?: boolean
          enabled_at?: string
          every_minutes?: number
          highlight?: boolean
          id?: string
          last_posted_at?: string | null
          messages: string[]
          messages_missing?: number | null
          min_chat_messages?: number
          name: string
          posts?: number
          problem?: string | null
          updated_at?: string
          user_id: string
        }
        Update: {
          created_at?: string
          enabled?: boolean
          enabled_at?: string
          every_minutes?: number
          highlight?: boolean
          id?: string
          last_posted_at?: string | null
          messages?: string[]
          messages_missing?: number | null
          min_chat_messages?: number
          name?: string
          posts?: number
          problem?: string | null
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      clip_folder_junction: {
        Row: {
          clip_id: string
          created_at: string | null
          folder_id: string | null
          id: string
          user_id: string | null
        }
        Insert: {
          clip_id: string
          created_at?: string | null
          folder_id?: string | null
          id?: string
          user_id?: string | null
        }
        Update: {
          clip_id?: string
          created_at?: string | null
          folder_id?: string | null
          id?: string
          user_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "clip_folder_junction_folder_id_fkey"
            columns: ["folder_id"]
            isOneToOne: false
            referencedRelation: "clip_folders"
            referencedColumns: ["id"]
          },
        ]
      }
      clip_folders: {
        Row: {
          created_at: string | null
          href: string
          id: string
          name: string
          parent_folder_id: string | null
          updated_at: string | null
          user_id: string
        }
        Insert: {
          created_at?: string | null
          href: string
          id?: string
          name: string
          parent_folder_id?: string | null
          updated_at?: string | null
          user_id: string
        }
        Update: {
          created_at?: string | null
          href?: string
          id?: string
          name?: string
          parent_folder_id?: string | null
          updated_at?: string | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "clip_folders_parent_folder_id_user_id_fkey"
            columns: ["parent_folder_id", "user_id"]
            isOneToOne: false
            referencedRelation: "clip_folders"
            referencedColumns: ["id", "user_id"]
          },
        ]
      }
      clips: {
        Row: {
          broadcaster_id: string
          broadcaster_name: string
          created_at: string
          created_at_twitch: string
          creator_id: string
          creator_name: string
          duration: number | null
          embed_url: string | null
          game_id: string | null
          game_name: string | null
          gone_from_twitch: boolean
          id: string
          is_featured: boolean
          language: string | null
          thumbnail_url: string | null
          title: string
          twitch_checked_at: string
          twitch_clip_id: string
          url: string
          user_id: string | null
          video_id: string | null
          view_count: number | null
          vod_offset: number | null
        }
        Insert: {
          broadcaster_id: string
          broadcaster_name: string
          created_at?: string
          created_at_twitch: string
          creator_id: string
          creator_name: string
          duration?: number | null
          embed_url?: string | null
          game_id?: string | null
          game_name?: string | null
          gone_from_twitch?: boolean
          id?: string
          is_featured?: boolean
          language?: string | null
          thumbnail_url?: string | null
          title: string
          twitch_checked_at?: string
          twitch_clip_id: string
          url: string
          user_id?: string | null
          video_id?: string | null
          view_count?: number | null
          vod_offset?: number | null
        }
        Update: {
          broadcaster_id?: string
          broadcaster_name?: string
          created_at?: string
          created_at_twitch?: string
          creator_id?: string
          creator_name?: string
          duration?: number | null
          embed_url?: string | null
          game_id?: string | null
          game_name?: string | null
          gone_from_twitch?: boolean
          id?: string
          is_featured?: boolean
          language?: string | null
          thumbnail_url?: string | null
          title?: string
          twitch_checked_at?: string
          twitch_clip_id?: string
          url?: string
          user_id?: string | null
          video_id?: string | null
          view_count?: number | null
          vod_offset?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "clips_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "clips_video_id_fkey"
            columns: ["video_id"]
            isOneToOne: false
            referencedRelation: "vods"
            referencedColumns: ["video_id"]
          },
        ]
      }
      cms_agent_keys: {
        Row: {
          created_at: string
          expires_at: string
          id: string
          key_hash: string
          last_used_at: string | null
          name: string
          public_id: string
          revoked_at: string | null
          user_id: string
        }
        Insert: {
          created_at?: string
          expires_at: string
          id?: string
          key_hash: string
          last_used_at?: string | null
          name: string
          public_id: string
          revoked_at?: string | null
          user_id: string
        }
        Update: {
          created_at?: string
          expires_at?: string
          id?: string
          key_hash?: string
          last_used_at?: string | null
          name?: string
          public_id?: string
          revoked_at?: string | null
          user_id?: string
        }
        Relationships: []
      }
      cms_agent_writes: {
        Row: {
          agent_key_id: string
          id: number
          written_at: string
        }
        Insert: {
          agent_key_id: string
          id?: never
          written_at: string
        }
        Update: {
          agent_key_id?: string
          id?: never
          written_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "cms_agent_writes_agent_key_id_fkey"
            columns: ["agent_key_id"]
            isOneToOne: false
            referencedRelation: "cms_agent_keys"
            referencedColumns: ["id"]
          },
        ]
      }
      cms_assets: {
        Row: {
          alt: string
          created_at: string
          created_by: string | null
          fingerprint: string | null
          focus_x: number
          focus_y: number
          height: number | null
          id: string
          is_decorative: boolean
          key: string
          mime_type: string
          original_name: string | null
          size_bytes: number
          status: string
          updated_at: string
          width: number | null
        }
        Insert: {
          alt?: string
          created_at?: string
          created_by?: string | null
          fingerprint?: string | null
          focus_x?: number
          focus_y?: number
          height?: number | null
          id?: string
          is_decorative?: boolean
          key: string
          mime_type: string
          original_name?: string | null
          size_bytes: number
          status?: string
          updated_at?: string
          width?: number | null
        }
        Update: {
          alt?: string
          created_at?: string
          created_by?: string | null
          fingerprint?: string | null
          focus_x?: number
          focus_y?: number
          height?: number | null
          id?: string
          is_decorative?: boolean
          key?: string
          mime_type?: string
          original_name?: string | null
          size_bytes?: number
          status?: string
          updated_at?: string
          width?: number | null
        }
        Relationships: []
      }
      cms_authors: {
        Row: {
          avatar_asset_id: string | null
          bio: string | null
          created_at: string
          deleted_at: string | null
          id: string
          name: string
          role_title: string | null
          slug: string
          social_links: Json
          updated_at: string
          user_id: string | null
        }
        Insert: {
          avatar_asset_id?: string | null
          bio?: string | null
          created_at?: string
          deleted_at?: string | null
          id?: string
          name: string
          role_title?: string | null
          slug: string
          social_links?: Json
          updated_at?: string
          user_id?: string | null
        }
        Update: {
          avatar_asset_id?: string | null
          bio?: string | null
          created_at?: string
          deleted_at?: string | null
          id?: string
          name?: string
          role_title?: string | null
          slug?: string
          social_links?: Json
          updated_at?: string
          user_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "cms_authors_avatar_asset_id_fkey"
            columns: ["avatar_asset_id"]
            isOneToOne: false
            referencedRelation: "cms_assets"
            referencedColumns: ["id"]
          },
        ]
      }
      cms_categories: {
        Row: {
          created_at: string
          description: string | null
          id: string
          name: string
          position: number
          slug: string
          updated_at: string
        }
        Insert: {
          created_at?: string
          description?: string | null
          id?: string
          name: string
          position?: number
          slug: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          description?: string | null
          id?: string
          name?: string
          position?: number
          slug?: string
          updated_at?: string
        }
        Relationships: []
      }
      cms_comments: {
        Row: {
          anchor: string | null
          body: string
          content_id: string
          created_at: string
          created_by: string | null
          deleted_at: string | null
          id: string
          parent_id: string | null
          quote: string | null
          quote_place: Json | null
          resolved_at: string | null
          resolved_by: string | null
          section_id: string | null
        }
        Insert: {
          anchor?: string | null
          body: string
          content_id: string
          created_at?: string
          created_by?: string | null
          deleted_at?: string | null
          id?: string
          parent_id?: string | null
          quote?: string | null
          quote_place?: Json | null
          resolved_at?: string | null
          resolved_by?: string | null
          section_id?: string | null
        }
        Update: {
          anchor?: string | null
          body?: string
          content_id?: string
          created_at?: string
          created_by?: string | null
          deleted_at?: string | null
          id?: string
          parent_id?: string | null
          quote?: string | null
          quote_place?: Json | null
          resolved_at?: string | null
          resolved_by?: string | null
          section_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "cms_comments_content_id_fkey"
            columns: ["content_id"]
            isOneToOne: false
            referencedRelation: "cms_content"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "cms_comments_parent_id_fkey"
            columns: ["parent_id", "content_id"]
            isOneToOne: false
            referencedRelation: "cms_comments"
            referencedColumns: ["id", "content_id"]
          },
          {
            foreignKeyName: "cms_comments_section_id_fkey"
            columns: ["section_id"]
            isOneToOne: false
            referencedRelation: "cms_guide_sections"
            referencedColumns: ["id"]
          },
        ]
      }
      cms_content: {
        Row: {
          body: Json
          body_asset_ids: string[]
          body_text: string
          canonical_url: string | null
          challenge: Json | null
          comments_enabled: boolean
          content_updated_at: string | null
          content_version: number
          cover_asset_id: string | null
          created_at: string
          created_by: string | null
          deleted_at: string | null
          difficulty: string | null
          draft_saved_at: string | null
          draft_saved_by: string | null
          estimated_minutes: number | null
          excerpt: string | null
          first_published_at: string | null
          id: string
          is_featured: boolean
          last_save_editor: string | null
          last_save_number: number | null
          lock_version: number
          noindex: boolean
          og_asset_id: string | null
          pinned_rank: number | null
          planned_revision_id: string | null
          prerequisites: Json
          primary_category_id: string | null
          publish_at: string | null
          reading_time_minutes: number
          review_state: string
          reviewed_at: string | null
          reviewed_by: string | null
          schedule_error: string | null
          scheduled_by: string | null
          seo_description: string | null
          seo_title: string | null
          slug: string
          status: string
          summary: string | null
          title: string
          toc: Json
          type: string
          updated_at: string
          updated_by: string | null
          word_count: number
        }
        Insert: {
          body?: Json
          body_asset_ids?: string[]
          body_text?: string
          canonical_url?: string | null
          challenge?: Json | null
          comments_enabled?: boolean
          content_updated_at?: string | null
          content_version?: number
          cover_asset_id?: string | null
          created_at?: string
          created_by?: string | null
          deleted_at?: string | null
          difficulty?: string | null
          draft_saved_at?: string | null
          draft_saved_by?: string | null
          estimated_minutes?: number | null
          excerpt?: string | null
          first_published_at?: string | null
          id?: string
          is_featured?: boolean
          last_save_editor?: string | null
          last_save_number?: number | null
          lock_version?: number
          noindex?: boolean
          og_asset_id?: string | null
          pinned_rank?: number | null
          planned_revision_id?: string | null
          prerequisites?: Json
          primary_category_id?: string | null
          publish_at?: string | null
          reading_time_minutes?: number
          review_state?: string
          reviewed_at?: string | null
          reviewed_by?: string | null
          schedule_error?: string | null
          scheduled_by?: string | null
          seo_description?: string | null
          seo_title?: string | null
          slug: string
          status?: string
          summary?: string | null
          title?: string
          toc?: Json
          type: string
          updated_at?: string
          updated_by?: string | null
          word_count?: number
        }
        Update: {
          body?: Json
          body_asset_ids?: string[]
          body_text?: string
          canonical_url?: string | null
          challenge?: Json | null
          comments_enabled?: boolean
          content_updated_at?: string | null
          content_version?: number
          cover_asset_id?: string | null
          created_at?: string
          created_by?: string | null
          deleted_at?: string | null
          difficulty?: string | null
          draft_saved_at?: string | null
          draft_saved_by?: string | null
          estimated_minutes?: number | null
          excerpt?: string | null
          first_published_at?: string | null
          id?: string
          is_featured?: boolean
          last_save_editor?: string | null
          last_save_number?: number | null
          lock_version?: number
          noindex?: boolean
          og_asset_id?: string | null
          pinned_rank?: number | null
          planned_revision_id?: string | null
          prerequisites?: Json
          primary_category_id?: string | null
          publish_at?: string | null
          reading_time_minutes?: number
          review_state?: string
          reviewed_at?: string | null
          reviewed_by?: string | null
          schedule_error?: string | null
          scheduled_by?: string | null
          seo_description?: string | null
          seo_title?: string | null
          slug?: string
          status?: string
          summary?: string | null
          title?: string
          toc?: Json
          type?: string
          updated_at?: string
          updated_by?: string | null
          word_count?: number
        }
        Relationships: [
          {
            foreignKeyName: "cms_content_cover_asset_id_fkey"
            columns: ["cover_asset_id"]
            isOneToOne: false
            referencedRelation: "cms_assets"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "cms_content_og_asset_id_fkey"
            columns: ["og_asset_id"]
            isOneToOne: false
            referencedRelation: "cms_assets"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "cms_content_planned_revision_id_fkey"
            columns: ["planned_revision_id"]
            isOneToOne: false
            referencedRelation: "cms_revisions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "cms_content_primary_category_id_fkey"
            columns: ["primary_category_id"]
            isOneToOne: false
            referencedRelation: "cms_categories"
            referencedColumns: ["id"]
          },
        ]
      }
      cms_content_authors: {
        Row: {
          author_id: string
          content_id: string
          position: number
        }
        Insert: {
          author_id: string
          content_id: string
          position?: number
        }
        Update: {
          author_id?: string
          content_id?: string
          position?: number
        }
        Relationships: [
          {
            foreignKeyName: "cms_content_authors_author_id_fkey"
            columns: ["author_id"]
            isOneToOne: false
            referencedRelation: "cms_authors"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "cms_content_authors_content_id_fkey"
            columns: ["content_id"]
            isOneToOne: false
            referencedRelation: "cms_content"
            referencedColumns: ["id"]
          },
        ]
      }
      cms_content_categories: {
        Row: {
          category_id: string
          content_id: string
        }
        Insert: {
          category_id: string
          content_id: string
        }
        Update: {
          category_id?: string
          content_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "cms_content_categories_category_id_fkey"
            columns: ["category_id"]
            isOneToOne: false
            referencedRelation: "cms_categories"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "cms_content_categories_content_id_fkey"
            columns: ["content_id"]
            isOneToOne: false
            referencedRelation: "cms_content"
            referencedColumns: ["id"]
          },
        ]
      }
      cms_content_published: {
        Row: {
          assets: Json
          author_ids: string[]
          body: Json
          body_text: string
          canonical_url: string | null
          category_ids: string[]
          challenge: Json | null
          comments_enabled: boolean
          content_id: string
          content_updated_at: string
          cover: Json | null
          difficulty: string | null
          estimated_minutes: number | null
          excerpt: string | null
          first_published_at: string
          is_featured: boolean
          noindex: boolean
          og_image: Json | null
          pinned_rank: number | null
          prerequisites: Json
          primary_category_id: string | null
          reading_time_minutes: number
          related_ids: string[]
          search: unknown
          sections: Json
          seo_description: string | null
          seo_title: string | null
          slug: string
          snapshot_at: string
          summary: string | null
          tag_ids: string[]
          title: string
          toc: Json
          type: string
          word_count: number
        }
        Insert: {
          assets?: Json
          author_ids?: string[]
          body: Json
          body_text?: string
          canonical_url?: string | null
          category_ids?: string[]
          challenge?: Json | null
          comments_enabled: boolean
          content_id: string
          content_updated_at: string
          cover?: Json | null
          difficulty?: string | null
          estimated_minutes?: number | null
          excerpt?: string | null
          first_published_at: string
          is_featured: boolean
          noindex: boolean
          og_image?: Json | null
          pinned_rank?: number | null
          prerequisites?: Json
          primary_category_id?: string | null
          reading_time_minutes: number
          related_ids?: string[]
          search?: unknown
          sections?: Json
          seo_description?: string | null
          seo_title?: string | null
          slug: string
          snapshot_at?: string
          summary?: string | null
          tag_ids?: string[]
          title: string
          toc?: Json
          type: string
          word_count: number
        }
        Update: {
          assets?: Json
          author_ids?: string[]
          body?: Json
          body_text?: string
          canonical_url?: string | null
          category_ids?: string[]
          challenge?: Json | null
          comments_enabled?: boolean
          content_id?: string
          content_updated_at?: string
          cover?: Json | null
          difficulty?: string | null
          estimated_minutes?: number | null
          excerpt?: string | null
          first_published_at?: string
          is_featured?: boolean
          noindex?: boolean
          og_image?: Json | null
          pinned_rank?: number | null
          prerequisites?: Json
          primary_category_id?: string | null
          reading_time_minutes?: number
          related_ids?: string[]
          search?: unknown
          sections?: Json
          seo_description?: string | null
          seo_title?: string | null
          slug?: string
          snapshot_at?: string
          summary?: string | null
          tag_ids?: string[]
          title?: string
          toc?: Json
          type?: string
          word_count?: number
        }
        Relationships: [
          {
            foreignKeyName: "cms_content_published_content_id_fkey"
            columns: ["content_id"]
            isOneToOne: true
            referencedRelation: "cms_content"
            referencedColumns: ["id"]
          },
        ]
      }
      cms_content_stats: {
        Row: {
          content_id: string
          finished: number
          measured_at: string
          read_seconds: number | null
          readers: number
          top_links: Json
          views: number
        }
        Insert: {
          content_id: string
          finished: number
          measured_at: string
          read_seconds?: number | null
          readers: number
          top_links?: Json
          views: number
        }
        Update: {
          content_id?: string
          finished?: number
          measured_at?: string
          read_seconds?: number | null
          readers?: number
          top_links?: Json
          views?: number
        }
        Relationships: [
          {
            foreignKeyName: "cms_content_stats_content_id_fkey"
            columns: ["content_id"]
            isOneToOne: true
            referencedRelation: "cms_content"
            referencedColumns: ["id"]
          },
        ]
      }
      cms_content_tags: {
        Row: {
          content_id: string
          tag_id: string
        }
        Insert: {
          content_id: string
          tag_id: string
        }
        Update: {
          content_id?: string
          tag_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "cms_content_tags_content_id_fkey"
            columns: ["content_id"]
            isOneToOne: false
            referencedRelation: "cms_content"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "cms_content_tags_tag_id_fkey"
            columns: ["tag_id"]
            isOneToOne: false
            referencedRelation: "cms_tags"
            referencedColumns: ["id"]
          },
        ]
      }
      cms_guide_sections: {
        Row: {
          anchor: string
          body: Json
          body_asset_ids: string[]
          body_text: string
          content_id: string
          created_at: string
          id: string
          position: number
          title: string
          updated_at: string
        }
        Insert: {
          anchor: string
          body?: Json
          body_asset_ids?: string[]
          body_text?: string
          content_id: string
          created_at?: string
          id?: string
          position: number
          title?: string
          updated_at?: string
        }
        Update: {
          anchor?: string
          body?: Json
          body_asset_ids?: string[]
          body_text?: string
          content_id?: string
          created_at?: string
          id?: string
          position?: number
          title?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "cms_guide_sections_content_id_fkey"
            columns: ["content_id"]
            isOneToOne: false
            referencedRelation: "cms_content"
            referencedColumns: ["id"]
          },
        ]
      }
      cms_merged_tags: {
        Row: {
          created_at: string
          old_id: string
          tag_id: string
        }
        Insert: {
          created_at?: string
          old_id: string
          tag_id: string
        }
        Update: {
          created_at?: string
          old_id?: string
          tag_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "cms_merged_tags_tag_id_fkey"
            columns: ["tag_id"]
            isOneToOne: false
            referencedRelation: "cms_tags"
            referencedColumns: ["id"]
          },
        ]
      }
      cms_old_posts_reports: {
        Row: {
          month: string
          sent_at: string
        }
        Insert: {
          month: string
          sent_at?: string
        }
        Update: {
          month?: string
          sent_at?: string
        }
        Relationships: []
      }
      cms_page_redirects: {
        Row: {
          author_id: string | null
          category_id: string | null
          created_at: string
          old_slug: string
          type: string
        }
        Insert: {
          author_id?: string | null
          category_id?: string | null
          created_at?: string
          old_slug: string
          type: string
        }
        Update: {
          author_id?: string | null
          category_id?: string | null
          created_at?: string
          old_slug?: string
          type?: string
        }
        Relationships: [
          {
            foreignKeyName: "cms_page_redirects_author_id_fkey"
            columns: ["author_id"]
            isOneToOne: false
            referencedRelation: "cms_authors"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "cms_page_redirects_category_id_fkey"
            columns: ["category_id"]
            isOneToOne: false
            referencedRelation: "cms_categories"
            referencedColumns: ["id"]
          },
        ]
      }
      cms_preview_tokens: {
        Row: {
          content_id: string
          created_at: string
          created_by: string | null
          expires_at: string
          id: string
          label: string | null
          last_opened_at: string | null
          purpose: string
          revoked_at: string | null
          token_hash: string
        }
        Insert: {
          content_id: string
          created_at?: string
          created_by?: string | null
          expires_at: string
          id?: string
          label?: string | null
          last_opened_at?: string | null
          purpose?: string
          revoked_at?: string | null
          token_hash: string
        }
        Update: {
          content_id?: string
          created_at?: string
          created_by?: string | null
          expires_at?: string
          id?: string
          label?: string | null
          last_opened_at?: string | null
          purpose?: string
          revoked_at?: string | null
          token_hash?: string
        }
        Relationships: [
          {
            foreignKeyName: "cms_preview_tokens_content_id_fkey"
            columns: ["content_id"]
            isOneToOne: false
            referencedRelation: "cms_content"
            referencedColumns: ["id"]
          },
        ]
      }
      cms_proposals: {
        Row: {
          agent_key_id: string | null
          agent_name: string
          base: Json
          base_version: number
          content_id: string
          created_at: string
          created_by: string | null
          decided_at: string | null
          decided_by: string | null
          id: string
          note: string | null
          proposed: Json
          status: string
        }
        Insert: {
          agent_key_id?: string | null
          agent_name: string
          base: Json
          base_version: number
          content_id: string
          created_at?: string
          created_by?: string | null
          decided_at?: string | null
          decided_by?: string | null
          id?: string
          note?: string | null
          proposed: Json
          status?: string
        }
        Update: {
          agent_key_id?: string | null
          agent_name?: string
          base?: Json
          base_version?: number
          content_id?: string
          created_at?: string
          created_by?: string | null
          decided_at?: string | null
          decided_by?: string | null
          id?: string
          note?: string | null
          proposed?: Json
          status?: string
        }
        Relationships: [
          {
            foreignKeyName: "cms_proposals_agent_key_id_fkey"
            columns: ["agent_key_id"]
            isOneToOne: false
            referencedRelation: "cms_agent_keys"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "cms_proposals_content_id_fkey"
            columns: ["content_id"]
            isOneToOne: false
            referencedRelation: "cms_content"
            referencedColumns: ["id"]
          },
        ]
      }
      cms_related_content: {
        Row: {
          content_id: string
          position: number
          related_id: string
        }
        Insert: {
          content_id: string
          position?: number
          related_id: string
        }
        Update: {
          content_id?: string
          position?: number
          related_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "cms_related_content_content_id_fkey"
            columns: ["content_id"]
            isOneToOne: false
            referencedRelation: "cms_content"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "cms_related_content_related_id_fkey"
            columns: ["related_id"]
            isOneToOne: false
            referencedRelation: "cms_content"
            referencedColumns: ["id"]
          },
        ]
      }
      cms_replaced_files: {
        Row: {
          asset_id: string
          key: string
          replaced_at: string
          upload_id: string
        }
        Insert: {
          asset_id: string
          key: string
          replaced_at?: string
          upload_id: string
        }
        Update: {
          asset_id?: string
          key?: string
          replaced_at?: string
          upload_id?: string
        }
        Relationships: []
      }
      cms_revalidate_queue: {
        Row: {
          after: Json | null
          attempts: number
          before: Json | null
          created_at: string
          id: number
          index_now_paths: string[]
          last_error: string | null
          mode: string
          next_attempt_at: string
          tags: string[]
        }
        Insert: {
          after?: Json | null
          attempts?: number
          before?: Json | null
          created_at?: string
          id?: never
          index_now_paths?: string[]
          last_error?: string | null
          mode?: string
          next_attempt_at?: string
          tags?: string[]
        }
        Update: {
          after?: Json | null
          attempts?: number
          before?: Json | null
          created_at?: string
          id?: never
          index_now_paths?: string[]
          last_error?: string | null
          mode?: string
          next_attempt_at?: string
          tags?: string[]
        }
        Relationships: []
      }
      cms_revisions: {
        Row: {
          agent_key_id: string | null
          agent_name: string | null
          asset_ids: string[]
          content_id: string
          created_at: string
          created_by: string | null
          id: string
          kind: string
          snapshot: Json
        }
        Insert: {
          agent_key_id?: string | null
          agent_name?: string | null
          asset_ids?: string[]
          content_id: string
          created_at?: string
          created_by?: string | null
          id?: string
          kind: string
          snapshot: Json
        }
        Update: {
          agent_key_id?: string | null
          agent_name?: string | null
          asset_ids?: string[]
          content_id?: string
          created_at?: string
          created_by?: string | null
          id?: string
          kind?: string
          snapshot?: Json
        }
        Relationships: [
          {
            foreignKeyName: "cms_revisions_agent_key_id_fkey"
            columns: ["agent_key_id"]
            isOneToOne: false
            referencedRelation: "cms_agent_keys"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "cms_revisions_content_id_fkey"
            columns: ["content_id"]
            isOneToOne: false
            referencedRelation: "cms_content"
            referencedColumns: ["id"]
          },
        ]
      }
      cms_schedule_failures: {
        Row: {
          attempts: number
          code: string
          content_id: string
          failed_at: string
          problems: string[]
          publish_at: string
          retry_at: string | null
        }
        Insert: {
          attempts?: number
          code: string
          content_id: string
          failed_at?: string
          problems?: string[]
          publish_at: string
          retry_at?: string | null
        }
        Update: {
          attempts?: number
          code?: string
          content_id?: string
          failed_at?: string
          problems?: string[]
          publish_at?: string
          retry_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "cms_schedule_failures_content_id_fkey"
            columns: ["content_id"]
            isOneToOne: true
            referencedRelation: "cms_content"
            referencedColumns: ["id"]
          },
        ]
      }
      cms_slug_redirects: {
        Row: {
          content_id: string
          created_at: string
          old_slug: string
          type: string
        }
        Insert: {
          content_id: string
          created_at?: string
          old_slug: string
          type: string
        }
        Update: {
          content_id?: string
          created_at?: string
          old_slug?: string
          type?: string
        }
        Relationships: [
          {
            foreignKeyName: "cms_slug_redirects_content_id_fkey"
            columns: ["content_id"]
            isOneToOne: false
            referencedRelation: "cms_content"
            referencedColumns: ["id"]
          },
        ]
      }
      cms_tags: {
        Row: {
          created_at: string
          id: string
          name: string
          slug: string
          updated_at: string
        }
        Insert: {
          created_at?: string
          id?: string
          name: string
          slug: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          id?: string
          name?: string
          slug?: string
          updated_at?: string
        }
        Relationships: []
      }
      commands: {
        Row: {
          channel_id: string
          created_at: string
          custom_command_id: string | null
          default_command_id: string | null
          enabled: boolean
          id: string
        }
        Insert: {
          channel_id: string
          created_at?: string
          custom_command_id?: string | null
          default_command_id?: string | null
          enabled?: boolean
          id?: string
        }
        Update: {
          channel_id?: string
          created_at?: string
          custom_command_id?: string | null
          default_command_id?: string | null
          enabled?: boolean
          id?: string
        }
        Relationships: [
          {
            foreignKeyName: "commands_channel_id_fkey"
            columns: ["channel_id"]
            isOneToOne: false
            referencedRelation: "integrations_twitch"
            referencedColumns: ["twitch_user_id"]
          },
          {
            foreignKeyName: "commands_custom_command_id_fkey"
            columns: ["custom_command_id"]
            isOneToOne: false
            referencedRelation: "custom_commands"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "commands_default_command_id_fkey"
            columns: ["default_command_id"]
            isOneToOne: false
            referencedRelation: "default_chat_commands"
            referencedColumns: ["id"]
          },
        ]
      }
      custom_commands: {
        Row: {
          action: string | null
          command: string
          context: Json | null
          created_at: string
          id: string
          message: string | null
        }
        Insert: {
          action?: string | null
          command: string
          context?: Json | null
          created_at?: string
          id?: string
          message?: string | null
        }
        Update: {
          action?: string | null
          command?: string
          context?: Json | null
          created_at?: string
          id?: string
          message?: string | null
        }
        Relationships: []
      }
      default_chat_commands: {
        Row: {
          action: string | null
          command: string
          context: Json | null
          created_at: string
          id: string
          message: string
        }
        Insert: {
          action?: string | null
          command: string
          context?: Json | null
          created_at?: string
          id?: string
          message: string
        }
        Update: {
          action?: string | null
          command?: string
          context?: Json | null
          created_at?: string
          id?: string
          message?: string
        }
        Relationships: []
      }
      discord_activity_ignored_channels: {
        Row: {
          channel_id: string
          created_at: string
          guild_id: string
          id: string
        }
        Insert: {
          channel_id: string
          created_at?: string
          guild_id: string
          id?: string
        }
        Update: {
          channel_id?: string
          created_at?: string
          guild_id?: string
          id?: string
        }
        Relationships: []
      }
      discord_activity_opt_outs: {
        Row: {
          created_at: string
          guild_id: string
          user_id: string
        }
        Insert: {
          created_at?: string
          guild_id: string
          user_id: string
        }
        Update: {
          created_at?: string
          guild_id?: string
          user_id?: string
        }
        Relationships: []
      }
      discord_activity_settings: {
        Row: {
          created_at: string
          guild_id: string
          id: string
          track_messages: boolean
          track_reactions: boolean
          track_voice: boolean
          tracking_enabled: boolean
          updated_at: string
          voice_ignore_afk: boolean
          voice_require_others: boolean
        }
        Insert: {
          created_at?: string
          guild_id: string
          id?: string
          track_messages?: boolean
          track_reactions?: boolean
          track_voice?: boolean
          tracking_enabled?: boolean
          updated_at?: string
          voice_ignore_afk?: boolean
          voice_require_others?: boolean
        }
        Update: {
          created_at?: string
          guild_id?: string
          id?: string
          track_messages?: boolean
          track_reactions?: boolean
          track_voice?: boolean
          tracking_enabled?: boolean
          updated_at?: string
          voice_ignore_afk?: boolean
          voice_require_others?: boolean
        }
        Relationships: []
      }
      discord_alert_posts: {
        Row: {
          attempts: number
          broadcaster_id: string
          category: string | null
          channel_id: string
          claimed_at: string | null
          created_at: string
          ended_at: string | null
          first_tried_at: string
          guild_id: string
          id: string
          message_id: string | null
          next_attempt_at: string
          on_end: string
          started_at: string
          state: string
          stream_id: string
          target_id: string | null
          title: string | null
          updated_at: string
        }
        Insert: {
          attempts?: number
          broadcaster_id: string
          category?: string | null
          channel_id: string
          claimed_at?: string | null
          created_at?: string
          ended_at?: string | null
          first_tried_at?: string
          guild_id: string
          id?: string
          message_id?: string | null
          next_attempt_at?: string
          on_end: string
          started_at: string
          state?: string
          stream_id: string
          target_id?: string | null
          title?: string | null
          updated_at?: string
        }
        Update: {
          attempts?: number
          broadcaster_id?: string
          category?: string | null
          channel_id?: string
          claimed_at?: string | null
          created_at?: string
          ended_at?: string | null
          first_tried_at?: string
          guild_id?: string
          id?: string
          message_id?: string | null
          next_attempt_at?: string
          on_end?: string
          started_at?: string
          state?: string
          stream_id?: string
          target_id?: string | null
          title?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "discord_alert_posts_guild_id_fkey"
            columns: ["guild_id"]
            isOneToOne: false
            referencedRelation: "discord_servers"
            referencedColumns: ["guild_id"]
          },
          {
            foreignKeyName: "discord_alert_posts_target_id_fkey"
            columns: ["target_id"]
            isOneToOne: false
            referencedRelation: "discord_alert_targets"
            referencedColumns: ["id"]
          },
        ]
      }
      discord_alert_targets: {
        Row: {
          avatar_url: string | null
          broadcaster_id: string
          broadcaster_login: string
          broadcaster_name: string
          channel_id: string
          created_at: string
          enabled: boolean
          guild_id: string
          id: string
          is_own: boolean
          on_end: string
          ping: string | null
          post_from: string
          send_to_followers: boolean
          text: string
          updated_at: string
        }
        Insert: {
          avatar_url?: string | null
          broadcaster_id: string
          broadcaster_login: string
          broadcaster_name: string
          channel_id: string
          created_at?: string
          enabled?: boolean
          guild_id: string
          id?: string
          is_own?: boolean
          on_end?: string
          ping?: string | null
          post_from?: string
          send_to_followers?: boolean
          text?: string
          updated_at?: string
        }
        Update: {
          avatar_url?: string | null
          broadcaster_id?: string
          broadcaster_login?: string
          broadcaster_name?: string
          channel_id?: string
          created_at?: string
          enabled?: boolean
          guild_id?: string
          id?: string
          is_own?: boolean
          on_end?: string
          ping?: string | null
          post_from?: string
          send_to_followers?: boolean
          text?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "discord_alert_targets_guild_id_fkey"
            columns: ["guild_id"]
            isOneToOne: false
            referencedRelation: "discord_servers"
            referencedColumns: ["guild_id"]
          },
        ]
      }
      discord_analytics_batches: {
        Row: {
          created_at: string
          id: string
        }
        Insert: {
          created_at?: string
          id: string
        }
        Update: {
          created_at?: string
          id?: string
        }
        Relationships: []
      }
      discord_analytics_channel_days: {
        Row: {
          channel_id: string
          day: string
          guild_id: string
          messages: number
          reactions: number
          voice_seconds: number
        }
        Insert: {
          channel_id: string
          day: string
          guild_id: string
          messages?: number
          reactions?: number
          voice_seconds?: number
        }
        Update: {
          channel_id?: string
          day?: string
          guild_id?: string
          messages?: number
          reactions?: number
          voice_seconds?: number
        }
        Relationships: [
          {
            foreignKeyName: "discord_analytics_channel_days_guild_id_fkey"
            columns: ["guild_id"]
            isOneToOne: false
            referencedRelation: "discord_servers"
            referencedColumns: ["guild_id"]
          },
        ]
      }
      discord_analytics_channels: {
        Row: {
          channel_id: string
          counted: boolean
          guild_id: string
          updated_at: string
        }
        Insert: {
          channel_id: string
          counted: boolean
          guild_id: string
          updated_at?: string
        }
        Update: {
          channel_id?: string
          counted?: boolean
          guild_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "discord_analytics_channels_guild_id_fkey"
            columns: ["guild_id"]
            isOneToOne: false
            referencedRelation: "discord_servers"
            referencedColumns: ["guild_id"]
          },
        ]
      }
      discord_analytics_days: {
        Row: {
          active_members: number | null
          boosts: number | null
          counted_seconds: number
          day: string
          files: number
          guild_id: string
          joins: number
          leaves: number
          left_early: number
          live_messages: number
          live_read_seconds: number
          live_seconds: number
          live_voice_seconds: number
          members: number | null
          messages: number
          reactions: number
          read_seconds: number
          replies: number
          thread_messages: number
          voice_peak: number
          voice_seconds: number
        }
        Insert: {
          active_members?: number | null
          boosts?: number | null
          counted_seconds?: number
          day: string
          files?: number
          guild_id: string
          joins?: number
          leaves?: number
          left_early?: number
          live_messages?: number
          live_read_seconds?: number
          live_seconds?: number
          live_voice_seconds?: number
          members?: number | null
          messages?: number
          reactions?: number
          read_seconds?: number
          replies?: number
          thread_messages?: number
          voice_peak?: number
          voice_seconds?: number
        }
        Update: {
          active_members?: number | null
          boosts?: number | null
          counted_seconds?: number
          day?: string
          files?: number
          guild_id?: string
          joins?: number
          leaves?: number
          left_early?: number
          live_messages?: number
          live_read_seconds?: number
          live_seconds?: number
          live_voice_seconds?: number
          members?: number | null
          messages?: number
          reactions?: number
          read_seconds?: number
          replies?: number
          thread_messages?: number
          voice_peak?: number
          voice_seconds?: number
        }
        Relationships: [
          {
            foreignKeyName: "discord_analytics_days_guild_id_fkey"
            columns: ["guild_id"]
            isOneToOne: false
            referencedRelation: "discord_servers"
            referencedColumns: ["guild_id"]
          },
        ]
      }
      discord_analytics_emoji_days: {
        Row: {
          day: string
          emoji: string
          guild_id: string
          times: number
        }
        Insert: {
          day: string
          emoji: string
          guild_id: string
          times?: number
        }
        Update: {
          day?: string
          emoji?: string
          guild_id?: string
          times?: number
        }
        Relationships: [
          {
            foreignKeyName: "discord_analytics_emoji_days_guild_id_fkey"
            columns: ["guild_id"]
            isOneToOne: false
            referencedRelation: "discord_servers"
            referencedColumns: ["guild_id"]
          },
        ]
      }
      discord_analytics_history: {
        Row: {
          channels_total: number | null
          done_channels: string[]
          finished_at: string | null
          from_at: string
          guild_id: string
          until_at: string
        }
        Insert: {
          channels_total?: number | null
          done_channels?: string[]
          finished_at?: string | null
          from_at: string
          guild_id: string
          until_at: string
        }
        Update: {
          channels_total?: number | null
          done_channels?: string[]
          finished_at?: string | null
          from_at?: string
          guild_id?: string
          until_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "discord_analytics_history_guild_id_fkey"
            columns: ["guild_id"]
            isOneToOne: true
            referencedRelation: "discord_servers"
            referencedColumns: ["guild_id"]
          },
        ]
      }
      discord_analytics_hours: {
        Row: {
          counted_seconds: number
          guild_id: string
          hour_at: string
          messages: number
          read_seconds: number
          voice_seconds: number
        }
        Insert: {
          counted_seconds?: number
          guild_id: string
          hour_at: string
          messages?: number
          read_seconds?: number
          voice_seconds?: number
        }
        Update: {
          counted_seconds?: number
          guild_id?: string
          hour_at?: string
          messages?: number
          read_seconds?: number
          voice_seconds?: number
        }
        Relationships: [
          {
            foreignKeyName: "discord_analytics_hours_guild_id_fkey"
            columns: ["guild_id"]
            isOneToOne: false
            referencedRelation: "discord_servers"
            referencedColumns: ["guild_id"]
          },
        ]
      }
      discord_analytics_streams: {
        Row: {
          ended_at: string
          guild_id: string
          joins: number
          messages: number
          started_at: string
          stream_id: string
          title: string | null
          voice_seconds: number
        }
        Insert: {
          ended_at: string
          guild_id: string
          joins?: number
          messages?: number
          started_at: string
          stream_id: string
          title?: string | null
          voice_seconds?: number
        }
        Update: {
          ended_at?: string
          guild_id?: string
          joins?: number
          messages?: number
          started_at?: string
          stream_id?: string
          title?: string | null
          voice_seconds?: number
        }
        Relationships: [
          {
            foreignKeyName: "discord_analytics_streams_guild_id_fkey"
            columns: ["guild_id"]
            isOneToOne: false
            referencedRelation: "discord_servers"
            referencedColumns: ["guild_id"]
          },
        ]
      }
      discord_announcements: {
        Row: {
          channel_id: string | null
          claimed_at: string | null
          created_at: string
          created_by: string | null
          draft: Json
          guild_id: string
          id: string
          last_error: string | null
          message_id: string | null
          posted: Json | null
          posted_at: string | null
          scheduled_for: string | null
          status: string
          updated_at: string
        }
        Insert: {
          channel_id?: string | null
          claimed_at?: string | null
          created_at?: string
          created_by?: string | null
          draft: Json
          guild_id: string
          id?: string
          last_error?: string | null
          message_id?: string | null
          posted?: Json | null
          posted_at?: string | null
          scheduled_for?: string | null
          status?: string
          updated_at?: string
        }
        Update: {
          channel_id?: string | null
          claimed_at?: string | null
          created_at?: string
          created_by?: string | null
          draft?: Json
          guild_id?: string
          id?: string
          last_error?: string | null
          message_id?: string | null
          posted?: Json | null
          posted_at?: string | null
          scheduled_for?: string | null
          status?: string
          updated_at?: string
        }
        Relationships: []
      }
      discord_blocked_servers: {
        Row: {
          blocked_by: string | null
          created_at: string
          guild_id: string
          reason: string
        }
        Insert: {
          blocked_by?: string | null
          created_at?: string
          guild_id: string
          reason: string
        }
        Update: {
          blocked_by?: string | null
          created_at?: string
          guild_id?: string
          reason?: string
        }
        Relationships: []
      }
      discord_built_messages: {
        Row: {
          channel_id: string | null
          created_at: string
          draft: Json
          draft_channel_id: string | null
          draft_create_channel: boolean
          guild_id: string
          id: string
          message_ids: string[]
          name: string
          published: Json | null
          published_at: string | null
          send_to_followers: boolean
          updated_at: string
        }
        Insert: {
          channel_id?: string | null
          created_at?: string
          draft: Json
          draft_channel_id?: string | null
          draft_create_channel?: boolean
          guild_id: string
          id?: string
          message_ids?: string[]
          name: string
          published?: Json | null
          published_at?: string | null
          send_to_followers?: boolean
          updated_at?: string
        }
        Update: {
          channel_id?: string | null
          created_at?: string
          draft?: Json
          draft_channel_id?: string | null
          draft_create_channel?: boolean
          guild_id?: string
          id?: string
          message_ids?: string[]
          name?: string
          published?: Json | null
          published_at?: string | null
          send_to_followers?: boolean
          updated_at?: string
        }
        Relationships: []
      }
      discord_clip_posts: {
        Row: {
          attempts: number
          channel_id: string
          claimed_at: string | null
          created_at: string
          first_tried_at: string
          guild_id: string
          message_id: string | null
          next_attempt_at: string
          rule_id: string
          state: string
          twitch_clip_id: string
          updated_at: string
        }
        Insert: {
          attempts?: number
          channel_id: string
          claimed_at?: string | null
          created_at?: string
          first_tried_at?: string
          guild_id: string
          message_id?: string | null
          next_attempt_at?: string
          rule_id: string
          state?: string
          twitch_clip_id: string
          updated_at?: string
        }
        Update: {
          attempts?: number
          channel_id?: string
          claimed_at?: string | null
          created_at?: string
          first_tried_at?: string
          guild_id?: string
          message_id?: string | null
          next_attempt_at?: string
          rule_id?: string
          state?: string
          twitch_clip_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "discord_clip_posts_guild_id_fkey"
            columns: ["guild_id"]
            isOneToOne: false
            referencedRelation: "discord_servers"
            referencedColumns: ["guild_id"]
          },
          {
            foreignKeyName: "discord_clip_posts_rule_id_fkey"
            columns: ["rule_id"]
            isOneToOne: false
            referencedRelation: "discord_clip_rules"
            referencedColumns: ["id"]
          },
        ]
      }
      discord_clip_rules: {
        Row: {
          channel_id: string
          created_at: string
          enabled: boolean
          folder_id: string | null
          guild_id: string
          id: string
          min_views: number
          post_from: string
          scope: string
          send_to_followers: boolean
          text: string
          updated_at: string
        }
        Insert: {
          channel_id: string
          created_at?: string
          enabled?: boolean
          folder_id?: string | null
          guild_id: string
          id?: string
          min_views?: number
          post_from?: string
          scope?: string
          send_to_followers?: boolean
          text?: string
          updated_at?: string
        }
        Update: {
          channel_id?: string
          created_at?: string
          enabled?: boolean
          folder_id?: string | null
          guild_id?: string
          id?: string
          min_views?: number
          post_from?: string
          scope?: string
          send_to_followers?: boolean
          text?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "discord_clip_rules_folder_id_fkey"
            columns: ["folder_id"]
            isOneToOne: false
            referencedRelation: "clip_folders"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "discord_clip_rules_guild_id_fkey"
            columns: ["guild_id"]
            isOneToOne: false
            referencedRelation: "discord_servers"
            referencedColumns: ["guild_id"]
          },
        ]
      }
      discord_command_permissions: {
        Row: {
          command_name: string
          created_at: string
          guild_id: string
          id: string
          role_id: string
        }
        Insert: {
          command_name: string
          created_at?: string
          guild_id: string
          id?: string
          role_id: string
        }
        Update: {
          command_name?: string
          created_at?: string
          guild_id?: string
          id?: string
          role_id?: string
        }
        Relationships: []
      }
      discord_daily_activity: {
        Row: {
          activity_date: string
          guild_id: string
          id: string
          messages_sent: number
          reactions_added: number
          reactions_received: number
          user_id: string
          voice_seconds: number
        }
        Insert: {
          activity_date: string
          guild_id: string
          id?: string
          messages_sent?: number
          reactions_added?: number
          reactions_received?: number
          user_id: string
          voice_seconds?: number
        }
        Update: {
          activity_date?: string
          guild_id?: string
          id?: string
          messages_sent?: number
          reactions_added?: number
          reactions_received?: number
          user_id?: string
          voice_seconds?: number
        }
        Relationships: []
      }
      discord_guild_members: {
        Row: {
          guild_id: string
          id: string
          join_number: number
          joined_at: string
          user_id: string
        }
        Insert: {
          guild_id: string
          id?: string
          join_number: number
          joined_at?: string
          user_id: string
        }
        Update: {
          guild_id?: string
          id?: string
          join_number?: number
          joined_at?: string
          user_id?: string
        }
        Relationships: []
      }
      discord_guild_settings: {
        Row: {
          created_at: string
          guild_id: string
          id: string
          join_role_id: string | null
          live_channel_id: string | null
          live_enabled: boolean
          live_role_id: string | null
          log_channel_id: string | null
          log_ignored_channel_ids: string[]
          updated_at: string
          verified_role_id: string | null
          welcome_channel_id: string | null
          welcome_enabled: boolean
        }
        Insert: {
          created_at?: string
          guild_id: string
          id?: string
          join_role_id?: string | null
          live_channel_id?: string | null
          live_enabled?: boolean
          live_role_id?: string | null
          log_channel_id?: string | null
          log_ignored_channel_ids?: string[]
          updated_at?: string
          verified_role_id?: string | null
          welcome_channel_id?: string | null
          welcome_enabled?: boolean
        }
        Update: {
          created_at?: string
          guild_id?: string
          id?: string
          join_role_id?: string | null
          live_channel_id?: string | null
          live_enabled?: boolean
          live_role_id?: string | null
          log_channel_id?: string | null
          log_ignored_channel_ids?: string[]
          updated_at?: string
          verified_role_id?: string | null
          welcome_channel_id?: string | null
          welcome_enabled?: boolean
        }
        Relationships: []
      }
      discord_invite_crowds: {
        Row: {
          code: string
          crowd_at: string
          guild_id: string
          people: number
        }
        Insert: {
          code: string
          crowd_at: string
          guild_id: string
          people: number
        }
        Update: {
          code?: string
          crowd_at?: string
          guild_id?: string
          people?: number
        }
        Relationships: [
          {
            foreignKeyName: "discord_invite_crowds_guild_id_fkey"
            columns: ["guild_id"]
            isOneToOne: false
            referencedRelation: "discord_servers"
            referencedColumns: ["guild_id"]
          },
        ]
      }
      discord_invite_extras: {
        Row: {
          code: string
          created_at: string
          guild_id: string
          id: string
          role_id: string | null
          updated_at: string
          welcome_text: string | null
        }
        Insert: {
          code: string
          created_at?: string
          guild_id: string
          id?: string
          role_id?: string | null
          updated_at?: string
          welcome_text?: string | null
        }
        Update: {
          code?: string
          created_at?: string
          guild_id?: string
          id?: string
          role_id?: string | null
          updated_at?: string
          welcome_text?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "discord_invite_extras_guild_id_fkey"
            columns: ["guild_id"]
            isOneToOne: false
            referencedRelation: "discord_servers"
            referencedColumns: ["guild_id"]
          },
          {
            foreignKeyName: "discord_invite_extras_link_fkey"
            columns: ["guild_id", "code"]
            isOneToOne: true
            referencedRelation: "discord_invite_links"
            referencedColumns: ["guild_id", "code"]
          },
        ]
      }
      discord_invite_joins: {
        Row: {
          code: string | null
          crowd_at: string | null
          discord_user_id: string | null
          guild_id: string
          id: number
          joined_at: string
          left_at: string | null
        }
        Insert: {
          code?: string | null
          crowd_at?: string | null
          discord_user_id?: string | null
          guild_id: string
          id?: never
          joined_at?: string
          left_at?: string | null
        }
        Update: {
          code?: string | null
          crowd_at?: string | null
          discord_user_id?: string | null
          guild_id?: string
          id?: never
          joined_at?: string
          left_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "discord_invite_joins_guild_id_fkey"
            columns: ["guild_id"]
            isOneToOne: false
            referencedRelation: "discord_servers"
            referencedColumns: ["guild_id"]
          },
        ]
      }
      discord_invite_links: {
        Row: {
          channel_id: string | null
          code: string
          created_at: string
          expires_at: string | null
          gone_at: string | null
          guild_id: string
          invite_created_at: string | null
          inviter_discord_user_id: string | null
          last_uses: number
          max_uses: number | null
          name: string | null
          source: string
          updated_at: string
        }
        Insert: {
          channel_id?: string | null
          code: string
          created_at?: string
          expires_at?: string | null
          gone_at?: string | null
          guild_id: string
          invite_created_at?: string | null
          inviter_discord_user_id?: string | null
          last_uses?: number
          max_uses?: number | null
          name?: string | null
          source?: string
          updated_at?: string
        }
        Update: {
          channel_id?: string | null
          code?: string
          created_at?: string
          expires_at?: string | null
          gone_at?: string | null
          guild_id?: string
          invite_created_at?: string | null
          inviter_discord_user_id?: string | null
          last_uses?: number
          max_uses?: number | null
          name?: string | null
          source?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "discord_invite_links_guild_id_fkey"
            columns: ["guild_id"]
            isOneToOne: false
            referencedRelation: "discord_servers"
            referencedColumns: ["guild_id"]
          },
        ]
      }
      discord_live_posts: {
        Row: {
          broadcaster_id: string
          channel_id: string
          created_at: string
          ended_at: string | null
          game_name: string | null
          id: string
          message_id: string
          posted_at: string
          started_at: string
          stream_id: string | null
          title: string | null
          user_id: string | null
          user_login: string
          user_name: string
        }
        Insert: {
          broadcaster_id: string
          channel_id: string
          created_at?: string
          ended_at?: string | null
          game_name?: string | null
          id?: string
          message_id: string
          posted_at?: string
          started_at: string
          stream_id?: string | null
          title?: string | null
          user_id?: string | null
          user_login: string
          user_name: string
        }
        Update: {
          broadcaster_id?: string
          channel_id?: string
          created_at?: string
          ended_at?: string | null
          game_name?: string | null
          id?: string
          message_id?: string
          posted_at?: string
          started_at?: string
          stream_id?: string | null
          title?: string | null
          user_id?: string | null
          user_login?: string
          user_name?: string
        }
        Relationships: [
          {
            foreignKeyName: "discord_live_posts_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      discord_live_roles: {
        Row: {
          broadcaster_id: string
          discord_user_id: string
          granted_at: string
          role_id: string
          user_id: string | null
        }
        Insert: {
          broadcaster_id: string
          discord_user_id: string
          granted_at?: string
          role_id: string
          user_id?: string | null
        }
        Update: {
          broadcaster_id?: string
          discord_user_id?: string
          granted_at?: string
          role_id?: string
          user_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "discord_live_roles_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      discord_log_event_settings: {
        Row: {
          channel_id: string | null
          enabled: boolean
          event_type: string
          guild_id: string
          updated_at: string
        }
        Insert: {
          channel_id?: string | null
          enabled: boolean
          event_type: string
          guild_id: string
          updated_at?: string
        }
        Update: {
          channel_id?: string | null
          enabled?: boolean
          event_type?: string
          guild_id?: string
          updated_at?: string
        }
        Relationships: []
      }
      discord_message_schedules: {
        Row: {
          attempts: number
          channel_id: string
          claimed_at: string | null
          created_at: string
          delete_previous: boolean
          enabled: boolean
          every_minutes: number | null
          first_tried_at: string | null
          guild_id: string
          id: string
          last_message_ids: string[]
          last_run_at: string | null
          message_id: string
          next_run_at: string
          timezone: string
          updated_at: string
        }
        Insert: {
          attempts?: number
          channel_id: string
          claimed_at?: string | null
          created_at?: string
          delete_previous?: boolean
          enabled?: boolean
          every_minutes?: number | null
          first_tried_at?: string | null
          guild_id: string
          id?: string
          last_message_ids?: string[]
          last_run_at?: string | null
          message_id: string
          next_run_at: string
          timezone?: string
          updated_at?: string
        }
        Update: {
          attempts?: number
          channel_id?: string
          claimed_at?: string | null
          created_at?: string
          delete_previous?: boolean
          enabled?: boolean
          every_minutes?: number | null
          first_tried_at?: string | null
          guild_id?: string
          id?: string
          last_message_ids?: string[]
          last_run_at?: string | null
          message_id?: string
          next_run_at?: string
          timezone?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "discord_message_schedules_guild_id_fkey"
            columns: ["guild_id"]
            isOneToOne: false
            referencedRelation: "discord_servers"
            referencedColumns: ["guild_id"]
          },
          {
            foreignKeyName: "discord_message_schedules_message_id_fkey"
            columns: ["message_id"]
            isOneToOne: false
            referencedRelation: "discord_built_messages"
            referencedColumns: ["id"]
          },
        ]
      }
      discord_plan_limits: {
        Row: {
          id: string
          max_alert_targets: number
          max_clip_rules: number
          max_commands: number
          max_invite_extras: number
          max_message_schedules: number
          max_messages: number
          max_reward_roles: number
          max_servers: number
          max_stat_channels: number
          max_ticket_panels: number
          max_voice_hubs: number
          plan_id: string | null
          updated_at: string
        }
        Insert: {
          id: string
          max_alert_targets: number
          max_clip_rules: number
          max_commands: number
          max_invite_extras: number
          max_message_schedules: number
          max_messages: number
          max_reward_roles: number
          max_servers: number
          max_stat_channels: number
          max_ticket_panels: number
          max_voice_hubs: number
          plan_id?: string | null
          updated_at?: string
        }
        Update: {
          id?: string
          max_alert_targets?: number
          max_clip_rules?: number
          max_commands?: number
          max_invite_extras?: number
          max_message_schedules?: number
          max_messages?: number
          max_reward_roles?: number
          max_servers?: number
          max_stat_channels?: number
          max_ticket_panels?: number
          max_voice_hubs?: number
          plan_id?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "discord_plan_limits_plan_id_fkey"
            columns: ["plan_id"]
            isOneToOne: true
            referencedRelation: "plans"
            referencedColumns: ["id"]
          },
        ]
      }
      discord_queue_cards: {
        Row: {
          channel_id: string
          created_at: string
          draw_after: string
          guild_id: string
          message_id: string
          shows: string | null
        }
        Insert: {
          channel_id: string
          created_at?: string
          draw_after?: string
          guild_id: string
          message_id: string
          shows?: string | null
        }
        Update: {
          channel_id?: string
          created_at?: string
          draw_after?: string
          guild_id?: string
          message_id?: string
          shows?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "discord_queue_cards_guild_id_fkey"
            columns: ["guild_id"]
            isOneToOne: true
            referencedRelation: "discord_servers"
            referencedColumns: ["guild_id"]
          },
        ]
      }
      discord_recap_posts: {
        Row: {
          attempts: number
          channel_id: string | null
          claimed_at: string | null
          created_at: string
          due_at: string
          first_tried_at: string | null
          guild_id: string
          message_id: string | null
          next_attempt_at: string
          state: string
          stream_id: string
          stream_ids: string[]
          updated_at: string
        }
        Insert: {
          attempts?: number
          channel_id?: string | null
          claimed_at?: string | null
          created_at?: string
          due_at: string
          first_tried_at?: string | null
          guild_id: string
          message_id?: string | null
          next_attempt_at?: string
          state?: string
          stream_id: string
          stream_ids: string[]
          updated_at?: string
        }
        Update: {
          attempts?: number
          channel_id?: string | null
          claimed_at?: string | null
          created_at?: string
          due_at?: string
          first_tried_at?: string | null
          guild_id?: string
          message_id?: string | null
          next_attempt_at?: string
          state?: string
          stream_id?: string
          stream_ids?: string[]
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "discord_recap_posts_guild_id_fkey"
            columns: ["guild_id"]
            isOneToOne: false
            referencedRelation: "discord_servers"
            referencedColumns: ["guild_id"]
          },
        ]
      }
      discord_role_grants: {
        Row: {
          already_had: boolean | null
          attempts: number
          changed_at: string
          claimed_at: string | null
          created_at: string
          discord_user_id: string | null
          expires_at: string | null
          give_before: string | null
          grant_days: number | null
          guild_id: string
          id: string
          next_attempt_at: string
          role_id: string
          rule_id: string | null
          source: string
          source_key: string
          state: string
          twitch_user_id: string | null
          updated_at: string
        }
        Insert: {
          already_had?: boolean | null
          attempts?: number
          changed_at?: string
          claimed_at?: string | null
          created_at?: string
          discord_user_id?: string | null
          expires_at?: string | null
          give_before?: string | null
          grant_days?: number | null
          guild_id: string
          id?: string
          next_attempt_at?: string
          role_id: string
          rule_id?: string | null
          source: string
          source_key: string
          state: string
          twitch_user_id?: string | null
          updated_at?: string
        }
        Update: {
          already_had?: boolean | null
          attempts?: number
          changed_at?: string
          claimed_at?: string | null
          created_at?: string
          discord_user_id?: string | null
          expires_at?: string | null
          give_before?: string | null
          grant_days?: number | null
          guild_id?: string
          id?: string
          next_attempt_at?: string
          role_id?: string
          rule_id?: string | null
          source?: string
          source_key?: string
          state?: string
          twitch_user_id?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "discord_role_grants_guild_id_fkey"
            columns: ["guild_id"]
            isOneToOne: false
            referencedRelation: "discord_servers"
            referencedColumns: ["guild_id"]
          },
          {
            foreignKeyName: "discord_role_grants_rule_id_fkey"
            columns: ["rule_id"]
            isOneToOne: false
            referencedRelation: "discord_role_rules"
            referencedColumns: ["id"]
          },
        ]
      }
      discord_role_marks: {
        Row: {
          changed_at: string
          discord_user_id: string
          guild_id: string
          role_id: string
        }
        Insert: {
          changed_at?: string
          discord_user_id: string
          guild_id: string
          role_id: string
        }
        Update: {
          changed_at?: string
          discord_user_id?: string
          guild_id?: string
          role_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "discord_role_marks_guild_id_fkey"
            columns: ["guild_id"]
            isOneToOne: false
            referencedRelation: "discord_servers"
            referencedColumns: ["guild_id"]
          },
        ]
      }
      discord_role_rules: {
        Row: {
          created_at: string
          grant_days: number | null
          guild_id: string
          id: string
          kind: string
          reward_id: string | null
          reward_title: string | null
          role_id: string
          sub_tier: string | null
          updated_at: string
        }
        Insert: {
          created_at?: string
          grant_days?: number | null
          guild_id: string
          id?: string
          kind: string
          reward_id?: string | null
          reward_title?: string | null
          role_id: string
          sub_tier?: string | null
          updated_at?: string
        }
        Update: {
          created_at?: string
          grant_days?: number | null
          guild_id?: string
          id?: string
          kind?: string
          reward_id?: string | null
          reward_title?: string | null
          role_id?: string
          sub_tier?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "discord_role_rules_guild_id_fkey"
            columns: ["guild_id"]
            isOneToOne: false
            referencedRelation: "discord_servers"
            referencedColumns: ["guild_id"]
          },
        ]
      }
      discord_schedule_events: {
        Row: {
          claimed_at: string | null
          created_at: string
          discord_event_id: string | null
          fingerprint: string | null
          guild_id: string
          starts_at: string
          state: string
          twitch_segment_id: string
          updated_at: string
        }
        Insert: {
          claimed_at?: string | null
          created_at?: string
          discord_event_id?: string | null
          fingerprint?: string | null
          guild_id: string
          starts_at: string
          state?: string
          twitch_segment_id: string
          updated_at?: string
        }
        Update: {
          claimed_at?: string | null
          created_at?: string
          discord_event_id?: string | null
          fingerprint?: string | null
          guild_id?: string
          starts_at?: string
          state?: string
          twitch_segment_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "discord_schedule_events_guild_id_fkey"
            columns: ["guild_id"]
            isOneToOne: false
            referencedRelation: "discord_servers"
            referencedColumns: ["guild_id"]
          },
        ]
      }
      discord_server_problems: {
        Row: {
          code: string
          detail: string | null
          feature: string
          first_seen_at: string
          guild_id: string
          last_seen_at: string
          subject_id: string
        }
        Insert: {
          code: string
          detail?: string | null
          feature: string
          first_seen_at?: string
          guild_id: string
          last_seen_at?: string
          subject_id?: string
        }
        Update: {
          code?: string
          detail?: string | null
          feature?: string
          first_seen_at?: string
          guild_id?: string
          last_seen_at?: string
          subject_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "discord_server_problems_guild_id_fkey"
            columns: ["guild_id"]
            isOneToOne: false
            referencedRelation: "discord_servers"
            referencedColumns: ["guild_id"]
          },
        ]
      }
      discord_server_settings: {
        Row: {
          alerts_enabled: boolean
          analytics_enabled: boolean
          analytics_leaderboard_enabled: boolean
          analytics_members_enabled: boolean
          analytics_time_zone: string
          boost_channel_id: string | null
          boost_enabled: boolean
          boost_message: Json | null
          boost_texts: string[]
          clips_enabled: boolean
          created_at: string
          guild_id: string
          invites_enabled: boolean
          join_role_after_rules: boolean
          join_role_enabled: boolean
          join_role_id: string | null
          leave_channel_id: string | null
          leave_enabled: boolean
          leave_message: Json | null
          leave_texts: string[]
          link_channel_id: string | null
          link_message_id: string | null
          live_role_enabled: boolean
          live_role_id: string | null
          recap_channel_id: string | null
          recap_enabled: boolean
          recap_text: string | null
          rules_button_text: string | null
          rules_message_id: string | null
          schedule_enabled: boolean
          stats_enabled: boolean
          twitch_roles_enabled: boolean
          updated_at: string
          voice_enabled: boolean
          welcome_channel_id: string | null
          welcome_enabled: boolean
          welcome_message: Json | null
          welcome_texts: string[]
        }
        Insert: {
          alerts_enabled?: boolean
          analytics_enabled?: boolean
          analytics_leaderboard_enabled?: boolean
          analytics_members_enabled?: boolean
          analytics_time_zone?: string
          boost_channel_id?: string | null
          boost_enabled?: boolean
          boost_message?: Json | null
          boost_texts?: string[]
          clips_enabled?: boolean
          created_at?: string
          guild_id: string
          invites_enabled?: boolean
          join_role_after_rules?: boolean
          join_role_enabled?: boolean
          join_role_id?: string | null
          leave_channel_id?: string | null
          leave_enabled?: boolean
          leave_message?: Json | null
          leave_texts?: string[]
          link_channel_id?: string | null
          link_message_id?: string | null
          live_role_enabled?: boolean
          live_role_id?: string | null
          recap_channel_id?: string | null
          recap_enabled?: boolean
          recap_text?: string | null
          rules_button_text?: string | null
          rules_message_id?: string | null
          schedule_enabled?: boolean
          stats_enabled?: boolean
          twitch_roles_enabled?: boolean
          updated_at?: string
          voice_enabled?: boolean
          welcome_channel_id?: string | null
          welcome_enabled?: boolean
          welcome_message?: Json | null
          welcome_texts?: string[]
        }
        Update: {
          alerts_enabled?: boolean
          analytics_enabled?: boolean
          analytics_leaderboard_enabled?: boolean
          analytics_members_enabled?: boolean
          analytics_time_zone?: string
          boost_channel_id?: string | null
          boost_enabled?: boolean
          boost_message?: Json | null
          boost_texts?: string[]
          clips_enabled?: boolean
          created_at?: string
          guild_id?: string
          invites_enabled?: boolean
          join_role_after_rules?: boolean
          join_role_enabled?: boolean
          join_role_id?: string | null
          leave_channel_id?: string | null
          leave_enabled?: boolean
          leave_message?: Json | null
          leave_texts?: string[]
          link_channel_id?: string | null
          link_message_id?: string | null
          live_role_enabled?: boolean
          live_role_id?: string | null
          recap_channel_id?: string | null
          recap_enabled?: boolean
          recap_text?: string | null
          rules_button_text?: string | null
          rules_message_id?: string | null
          schedule_enabled?: boolean
          stats_enabled?: boolean
          twitch_roles_enabled?: boolean
          updated_at?: string
          voice_enabled?: boolean
          welcome_channel_id?: string | null
          welcome_enabled?: boolean
          welcome_message?: Json | null
          welcome_texts?: string[]
        }
        Relationships: [
          {
            foreignKeyName: "discord_server_settings_guild_id_fkey"
            columns: ["guild_id"]
            isOneToOne: true
            referencedRelation: "discord_servers"
            referencedColumns: ["guild_id"]
          },
          {
            foreignKeyName: "discord_server_settings_rules_message_id_fkey"
            columns: ["rules_message_id"]
            isOneToOne: false
            referencedRelation: "discord_built_messages"
            referencedColumns: ["id"]
          },
        ]
      }
      discord_server_viewers: {
        Row: {
          claimed_at: string | null
          created_at: string
          discord_user_id: string
          guild_id: string
          next_check_at: string
        }
        Insert: {
          claimed_at?: string | null
          created_at?: string
          discord_user_id: string
          guild_id: string
          next_check_at?: string
        }
        Update: {
          claimed_at?: string | null
          created_at?: string
          discord_user_id?: string
          guild_id?: string
          next_check_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "discord_server_viewers_discord_user_id_fkey"
            columns: ["discord_user_id"]
            isOneToOne: false
            referencedRelation: "discord_viewer_links"
            referencedColumns: ["discord_user_id"]
          },
          {
            foreignKeyName: "discord_server_viewers_guild_id_fkey"
            columns: ["guild_id"]
            isOneToOne: false
            referencedRelation: "discord_servers"
            referencedColumns: ["guild_id"]
          },
        ]
      }
      discord_servers: {
        Row: {
          access_lost_at: string | null
          added_at: string
          added_by_discord_user_id: string | null
          created_at: string
          ended_at: string | null
          guild_id: string
          icon_hash: string | null
          name: string
          removed_at: string | null
          updated_at: string
          user_id: string
        }
        Insert: {
          access_lost_at?: string | null
          added_at?: string
          added_by_discord_user_id?: string | null
          created_at?: string
          ended_at?: string | null
          guild_id: string
          icon_hash?: string | null
          name: string
          removed_at?: string | null
          updated_at?: string
          user_id: string
        }
        Update: {
          access_lost_at?: string | null
          added_at?: string
          added_by_discord_user_id?: string | null
          created_at?: string
          ended_at?: string | null
          guild_id?: string
          icon_hash?: string | null
          name?: string
          removed_at?: string | null
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      discord_settings_audit: {
        Row: {
          action: string
          changed_by: string | null
          changed_by_discord_id: string | null
          created_at: string
          guild_id: string
          id: string
          new_value: Json | null
          old_value: Json | null
          section: string
        }
        Insert: {
          action?: string
          changed_by?: string | null
          changed_by_discord_id?: string | null
          created_at?: string
          guild_id: string
          id?: string
          new_value?: Json | null
          old_value?: Json | null
          section: string
        }
        Update: {
          action?: string
          changed_by?: string | null
          changed_by_discord_id?: string | null
          created_at?: string
          guild_id?: string
          id?: string
          new_value?: Json | null
          old_value?: Json | null
          section?: string
        }
        Relationships: []
      }
      discord_stat_channels: {
        Row: {
          channel_id: string
          created_at: string
          guild_id: string
          id: string
          kind: string
          last_changed_at: string | null
          last_name: string | null
          template: string
          updated_at: string
        }
        Insert: {
          channel_id: string
          created_at?: string
          guild_id: string
          id?: string
          kind: string
          last_changed_at?: string | null
          last_name?: string | null
          template: string
          updated_at?: string
        }
        Update: {
          channel_id?: string
          created_at?: string
          guild_id?: string
          id?: string
          kind?: string
          last_changed_at?: string | null
          last_name?: string | null
          template?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "discord_stat_channels_guild_id_fkey"
            columns: ["guild_id"]
            isOneToOne: false
            referencedRelation: "discord_servers"
            referencedColumns: ["guild_id"]
          },
        ]
      }
      discord_ticket_answers: {
        Row: {
          created_at: string
          field_id: string | null
          id: string
          label: string
          position: number
          ticket_id: string
          value: string
        }
        Insert: {
          created_at?: string
          field_id?: string | null
          id?: string
          label: string
          position?: number
          ticket_id: string
          value?: string
        }
        Update: {
          created_at?: string
          field_id?: string | null
          id?: string
          label?: string
          position?: number
          ticket_id?: string
          value?: string
        }
        Relationships: [
          {
            foreignKeyName: "discord_ticket_answers_field_id_fkey"
            columns: ["field_id"]
            isOneToOne: false
            referencedRelation: "discord_ticket_form_fields"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "discord_ticket_answers_ticket_id_fkey"
            columns: ["ticket_id"]
            isOneToOne: false
            referencedRelation: "discord_tickets"
            referencedColumns: ["id"]
          },
        ]
      }
      discord_ticket_categories: {
        Row: {
          archived_at: string | null
          channel_name_template: string
          claiming_enabled: boolean
          cooldown_seconds: number
          created_at: string
          description: string
          discord_category_id: string | null
          emoji: string | null
          enabled: boolean
          feedback_enabled: boolean
          guild_id: string
          id: string
          member_limit: number | null
          name: string
          opening_message: Json | null
          ping_role_ids: string[]
          position: number
          required_role_ids: string[]
          slowmode_seconds: number
          slug: string
          staff_role_ids: string[]
          total_limit: number | null
          updated_at: string
        }
        Insert: {
          archived_at?: string | null
          channel_name_template?: string
          claiming_enabled?: boolean
          cooldown_seconds?: number
          created_at?: string
          description?: string
          discord_category_id?: string | null
          emoji?: string | null
          enabled?: boolean
          feedback_enabled?: boolean
          guild_id: string
          id?: string
          member_limit?: number | null
          name: string
          opening_message?: Json | null
          ping_role_ids?: string[]
          position?: number
          required_role_ids?: string[]
          slowmode_seconds?: number
          slug: string
          staff_role_ids?: string[]
          total_limit?: number | null
          updated_at?: string
        }
        Update: {
          archived_at?: string | null
          channel_name_template?: string
          claiming_enabled?: boolean
          cooldown_seconds?: number
          created_at?: string
          description?: string
          discord_category_id?: string | null
          emoji?: string | null
          enabled?: boolean
          feedback_enabled?: boolean
          guild_id?: string
          id?: string
          member_limit?: number | null
          name?: string
          opening_message?: Json | null
          ping_role_ids?: string[]
          position?: number
          required_role_ids?: string[]
          slowmode_seconds?: number
          slug?: string
          staff_role_ids?: string[]
          total_limit?: number | null
          updated_at?: string
        }
        Relationships: []
      }
      discord_ticket_events: {
        Row: {
          actor_discord_id: string | null
          actor_name: string | null
          created_at: string
          detail: Json
          id: string
          target_discord_id: string | null
          target_name: string | null
          ticket_id: string
          type: string
        }
        Insert: {
          actor_discord_id?: string | null
          actor_name?: string | null
          created_at?: string
          detail?: Json
          id?: string
          target_discord_id?: string | null
          target_name?: string | null
          ticket_id: string
          type: string
        }
        Update: {
          actor_discord_id?: string | null
          actor_name?: string | null
          created_at?: string
          detail?: Json
          id?: string
          target_discord_id?: string | null
          target_name?: string | null
          ticket_id?: string
          type?: string
        }
        Relationships: [
          {
            foreignKeyName: "discord_ticket_events_ticket_id_fkey"
            columns: ["ticket_id"]
            isOneToOne: false
            referencedRelation: "discord_tickets"
            referencedColumns: ["id"]
          },
        ]
      }
      discord_ticket_form_fields: {
        Row: {
          category_id: string
          created_at: string
          id: string
          kind: string
          label: string
          max_files: number | null
          max_length: number | null
          min_files: number | null
          min_length: number | null
          options: Json
          placeholder: string
          position: number
          required: boolean
          style: string
          updated_at: string
        }
        Insert: {
          category_id: string
          created_at?: string
          id?: string
          kind: string
          label: string
          max_files?: number | null
          max_length?: number | null
          min_files?: number | null
          min_length?: number | null
          options?: Json
          placeholder?: string
          position?: number
          required?: boolean
          style?: string
          updated_at?: string
        }
        Update: {
          category_id?: string
          created_at?: string
          id?: string
          kind?: string
          label?: string
          max_files?: number | null
          max_length?: number | null
          min_files?: number | null
          min_length?: number | null
          options?: Json
          placeholder?: string
          position?: number
          required?: boolean
          style?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "discord_ticket_form_fields_category_id_fkey"
            columns: ["category_id"]
            isOneToOne: false
            referencedRelation: "discord_ticket_categories"
            referencedColumns: ["id"]
          },
        ]
      }
      discord_ticket_members: {
        Row: {
          added_at: string
          added_by_discord_user_id: string | null
          discord_user_id: string
          name: string | null
          ticket_id: string
        }
        Insert: {
          added_at?: string
          added_by_discord_user_id?: string | null
          discord_user_id: string
          name?: string | null
          ticket_id: string
        }
        Update: {
          added_at?: string
          added_by_discord_user_id?: string | null
          discord_user_id?: string
          name?: string | null
          ticket_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "discord_ticket_members_ticket_id_fkey"
            columns: ["ticket_id"]
            isOneToOne: false
            referencedRelation: "discord_tickets"
            referencedColumns: ["id"]
          },
        ]
      }
      discord_ticket_messages: {
        Row: {
          attachments: Json
          author_avatar_url: string | null
          author_discord_id: string | null
          author_is_bot: boolean
          author_name: string
          content: string
          created_at: string
          deleted_at: string | null
          edited_at: string | null
          embeds: Json
          id: string
          message_id: string
          pinned: boolean
          ticket_id: string
        }
        Insert: {
          attachments?: Json
          author_avatar_url?: string | null
          author_discord_id?: string | null
          author_is_bot?: boolean
          author_name: string
          content?: string
          created_at: string
          deleted_at?: string | null
          edited_at?: string | null
          embeds?: Json
          id?: string
          message_id: string
          pinned?: boolean
          ticket_id: string
        }
        Update: {
          attachments?: Json
          author_avatar_url?: string | null
          author_discord_id?: string | null
          author_is_bot?: boolean
          author_name?: string
          content?: string
          created_at?: string
          deleted_at?: string | null
          edited_at?: string | null
          embeds?: Json
          id?: string
          message_id?: string
          pinned?: boolean
          ticket_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "discord_ticket_messages_ticket_id_fkey"
            columns: ["ticket_id"]
            isOneToOne: false
            referencedRelation: "discord_tickets"
            referencedColumns: ["id"]
          },
        ]
      }
      discord_ticket_panels: {
        Row: {
          category_ids: string[]
          channel_id: string | null
          created_at: string
          guild_id: string
          id: string
          message_ids: string[]
          name: string
          panel: Json
          updated_at: string
        }
        Insert: {
          category_ids?: string[]
          channel_id?: string | null
          created_at?: string
          guild_id: string
          id?: string
          message_ids?: string[]
          name: string
          panel: Json
          updated_at?: string
        }
        Update: {
          category_ids?: string[]
          channel_id?: string | null
          created_at?: string
          guild_id?: string
          id?: string
          message_ids?: string[]
          name?: string
          panel?: Json
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "discord_ticket_panels_guild_id_fkey"
            columns: ["guild_id"]
            isOneToOne: false
            referencedRelation: "discord_servers"
            referencedColumns: ["guild_id"]
          },
        ]
      }
      discord_ticket_products: {
        Row: {
          archived_at: string | null
          created_at: string
          description: string
          emoji: string | null
          guild_id: string
          id: string
          label: string
          position: number
          slug: string
          updated_at: string
        }
        Insert: {
          archived_at?: string | null
          created_at?: string
          description?: string
          emoji?: string | null
          guild_id: string
          id?: string
          label: string
          position?: number
          slug: string
          updated_at?: string
        }
        Update: {
          archived_at?: string | null
          created_at?: string
          description?: string
          emoji?: string | null
          guild_id?: string
          id?: string
          label?: string
          position?: number
          slug?: string
          updated_at?: string
        }
        Relationships: []
      }
      discord_ticket_settings: {
        Row: {
          auto_close_after_hours: number | null
          blocked_role_ids: string[]
          category_id: string | null
          claim_hides_from_other_staff: boolean
          close_mode: string
          close_on_member_leave: boolean
          close_request_hours: number
          created_at: string
          defaults_seeded_at: string | null
          dm_on_close: boolean
          dm_open_enabled: boolean
          enabled: boolean
          guild_id: string
          id: string
          max_open_per_user: number | null
          messages: Json
          panel: Json | null
          panel_channel_id: string | null
          panel_message_id: string | null
          panel_message_ids: string[]
          staff_role_id: string | null
          stale_after_hours: number | null
          ticket_counter: number
          updated_at: string
          working_hours: Json
        }
        Insert: {
          auto_close_after_hours?: number | null
          blocked_role_ids?: string[]
          category_id?: string | null
          claim_hides_from_other_staff?: boolean
          close_mode?: string
          close_on_member_leave?: boolean
          close_request_hours?: number
          created_at?: string
          defaults_seeded_at?: string | null
          dm_on_close?: boolean
          dm_open_enabled?: boolean
          enabled?: boolean
          guild_id: string
          id?: string
          max_open_per_user?: number | null
          messages?: Json
          panel?: Json | null
          panel_channel_id?: string | null
          panel_message_id?: string | null
          panel_message_ids?: string[]
          staff_role_id?: string | null
          stale_after_hours?: number | null
          ticket_counter?: number
          updated_at?: string
          working_hours?: Json
        }
        Update: {
          auto_close_after_hours?: number | null
          blocked_role_ids?: string[]
          category_id?: string | null
          claim_hides_from_other_staff?: boolean
          close_mode?: string
          close_on_member_leave?: boolean
          close_request_hours?: number
          created_at?: string
          defaults_seeded_at?: string | null
          dm_on_close?: boolean
          dm_open_enabled?: boolean
          enabled?: boolean
          guild_id?: string
          id?: string
          max_open_per_user?: number | null
          messages?: Json
          panel?: Json | null
          panel_channel_id?: string | null
          panel_message_id?: string | null
          panel_message_ids?: string[]
          staff_role_id?: string | null
          stale_after_hours?: number | null
          ticket_counter?: number
          updated_at?: string
          working_hours?: Json
        }
        Relationships: []
      }
      discord_ticket_tags: {
        Row: {
          auto_reply: boolean
          content: string
          created_at: string
          guild_id: string
          id: string
          name: string
          position: number
          trigger_keywords: string[]
          updated_at: string
        }
        Insert: {
          auto_reply?: boolean
          content: string
          created_at?: string
          guild_id: string
          id?: string
          name: string
          position?: number
          trigger_keywords?: string[]
          updated_at?: string
        }
        Update: {
          auto_reply?: boolean
          content?: string
          created_at?: string
          guild_id?: string
          id?: string
          name?: string
          position?: number
          trigger_keywords?: string[]
          updated_at?: string
        }
        Relationships: []
      }
      discord_tickets: {
        Row: {
          category: string
          channel_id: string
          claimed_at: string | null
          claimed_by_discord_user_id: string | null
          claimed_by_name: string | null
          close_code: string | null
          close_reason: string | null
          close_request_expires_at: string | null
          close_requested_at: string | null
          close_requested_by: string | null
          closed_at: string | null
          closed_by_discord_user_id: string | null
          closed_by_name: string | null
          created_at: string
          created_by_discord_user_id: string | null
          description: string
          feedback_at: string | null
          feedback_comment: string | null
          feedback_rating: number | null
          first_response_at: string | null
          form_discord_user_id: string | null
          form_user_id: string | null
          github_issue_number: number | null
          github_issue_url: string | null
          guild_id: string
          id: string
          last_message_at: string | null
          last_message_by_staff: boolean | null
          opener_discord_user_id: string
          opener_name: string | null
          opener_user_id: string | null
          priority: string | null
          product: string | null
          references_message_url: string | null
          stale_closes_at: string | null
          stale_warned_at: string | null
          status: Database["public"]["Enums"]["discord_ticket_status"]
          subject: string
          ticket_number: number
          transcript_files_purged_at: string | null
          transcript_message_count: number | null
          transcript_purged_at: string | null
          transcript_saved_at: string | null
          updated_at: string
        }
        Insert: {
          category: string
          channel_id: string
          claimed_at?: string | null
          claimed_by_discord_user_id?: string | null
          claimed_by_name?: string | null
          close_code?: string | null
          close_reason?: string | null
          close_request_expires_at?: string | null
          close_requested_at?: string | null
          close_requested_by?: string | null
          closed_at?: string | null
          closed_by_discord_user_id?: string | null
          closed_by_name?: string | null
          created_at?: string
          created_by_discord_user_id?: string | null
          description: string
          feedback_at?: string | null
          feedback_comment?: string | null
          feedback_rating?: number | null
          first_response_at?: string | null
          form_discord_user_id?: string | null
          form_user_id?: string | null
          github_issue_number?: number | null
          github_issue_url?: string | null
          guild_id: string
          id?: string
          last_message_at?: string | null
          last_message_by_staff?: boolean | null
          opener_discord_user_id: string
          opener_name?: string | null
          opener_user_id?: string | null
          priority?: string | null
          product?: string | null
          references_message_url?: string | null
          stale_closes_at?: string | null
          stale_warned_at?: string | null
          status?: Database["public"]["Enums"]["discord_ticket_status"]
          subject: string
          ticket_number: number
          transcript_files_purged_at?: string | null
          transcript_message_count?: number | null
          transcript_purged_at?: string | null
          transcript_saved_at?: string | null
          updated_at?: string
        }
        Update: {
          category?: string
          channel_id?: string
          claimed_at?: string | null
          claimed_by_discord_user_id?: string | null
          claimed_by_name?: string | null
          close_code?: string | null
          close_reason?: string | null
          close_request_expires_at?: string | null
          close_requested_at?: string | null
          close_requested_by?: string | null
          closed_at?: string | null
          closed_by_discord_user_id?: string | null
          closed_by_name?: string | null
          created_at?: string
          created_by_discord_user_id?: string | null
          description?: string
          feedback_at?: string | null
          feedback_comment?: string | null
          feedback_rating?: number | null
          first_response_at?: string | null
          form_discord_user_id?: string | null
          form_user_id?: string | null
          github_issue_number?: number | null
          github_issue_url?: string | null
          guild_id?: string
          id?: string
          last_message_at?: string | null
          last_message_by_staff?: boolean | null
          opener_discord_user_id?: string
          opener_name?: string | null
          opener_user_id?: string | null
          priority?: string | null
          product?: string | null
          references_message_url?: string | null
          stale_closes_at?: string | null
          stale_warned_at?: string | null
          status?: Database["public"]["Enums"]["discord_ticket_status"]
          subject?: string
          ticket_number?: number
          transcript_files_purged_at?: string | null
          transcript_message_count?: number | null
          transcript_purged_at?: string | null
          transcript_saved_at?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "discord_tickets_category_fkey"
            columns: ["guild_id", "category"]
            isOneToOne: false
            referencedRelation: "discord_ticket_categories"
            referencedColumns: ["guild_id", "slug"]
          },
          {
            foreignKeyName: "discord_tickets_form_user_id_fkey"
            columns: ["form_user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "discord_tickets_opener_user_id_fkey"
            columns: ["opener_user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "discord_tickets_product_fkey"
            columns: ["guild_id", "product"]
            isOneToOne: false
            referencedRelation: "discord_ticket_products"
            referencedColumns: ["guild_id", "slug"]
          },
        ]
      }
      discord_viewer_links: {
        Row: {
          discord_user_id: string
          linked_at: string
          twitch_display_name: string
          twitch_login: string
          twitch_user_id: string
          updated_at: string
        }
        Insert: {
          discord_user_id: string
          linked_at?: string
          twitch_display_name: string
          twitch_login: string
          twitch_user_id: string
          updated_at?: string
        }
        Update: {
          discord_user_id?: string
          linked_at?: string
          twitch_display_name?: string
          twitch_login?: string
          twitch_user_id?: string
          updated_at?: string
        }
        Relationships: []
      }
      discord_voice_channels: {
        Row: {
          banned_user_ids: string[]
          channel_id: string
          created_at: string
          guild_id: string
          hidden: boolean
          hub_id: string | null
          locked: boolean
          owner_discord_user_id: string
          updated_at: string
        }
        Insert: {
          banned_user_ids?: string[]
          channel_id: string
          created_at?: string
          guild_id: string
          hidden?: boolean
          hub_id?: string | null
          locked?: boolean
          owner_discord_user_id: string
          updated_at?: string
        }
        Update: {
          banned_user_ids?: string[]
          channel_id?: string
          created_at?: string
          guild_id?: string
          hidden?: boolean
          hub_id?: string | null
          locked?: boolean
          owner_discord_user_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "discord_voice_channels_hub_id_fkey"
            columns: ["hub_id"]
            isOneToOne: false
            referencedRelation: "discord_voice_hubs"
            referencedColumns: ["id"]
          },
        ]
      }
      discord_voice_hubs: {
        Row: {
          category_id: string | null
          created_at: string
          default_user_limit: number
          guild_id: string
          id: string
          lobby_channel_id: string
          name_template: string
          remember_owner_settings: boolean
          staff_role_ids: string[] | null
          updated_at: string
        }
        Insert: {
          category_id?: string | null
          created_at?: string
          default_user_limit?: number
          guild_id: string
          id?: string
          lobby_channel_id: string
          name_template?: string
          remember_owner_settings?: boolean
          staff_role_ids?: string[] | null
          updated_at?: string
        }
        Update: {
          category_id?: string | null
          created_at?: string
          default_user_limit?: number
          guild_id?: string
          id?: string
          lobby_channel_id?: string
          name_template?: string
          remember_owner_settings?: boolean
          staff_role_ids?: string[] | null
          updated_at?: string
        }
        Relationships: []
      }
      discord_voice_owner_prefs: {
        Row: {
          banned_user_ids: string[]
          created_at: string
          discord_user_id: string
          guild_id: string
          hidden: boolean
          hub_id: string
          locked: boolean
          name: string | null
          updated_at: string
          user_limit: number | null
        }
        Insert: {
          banned_user_ids?: string[]
          created_at?: string
          discord_user_id: string
          guild_id: string
          hidden?: boolean
          hub_id: string
          locked?: boolean
          name?: string | null
          updated_at?: string
          user_limit?: number | null
        }
        Update: {
          banned_user_ids?: string[]
          created_at?: string
          discord_user_id?: string
          guild_id?: string
          hidden?: boolean
          hub_id?: string
          locked?: boolean
          name?: string | null
          updated_at?: string
          user_limit?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "discord_voice_owner_prefs_hub_id_fkey"
            columns: ["hub_id"]
            isOneToOne: false
            referencedRelation: "discord_voice_hubs"
            referencedColumns: ["id"]
          },
        ]
      }
      discord_voice_rename_blocks: {
        Row: {
          blocked_by_discord_user_id: string
          blocked_by_username: string
          created_at: string
          discord_user_id: string
          guild_id: string
          reason: string | null
          username: string
        }
        Insert: {
          blocked_by_discord_user_id: string
          blocked_by_username: string
          created_at?: string
          discord_user_id: string
          guild_id: string
          reason?: string | null
          username: string
        }
        Update: {
          blocked_by_discord_user_id?: string
          blocked_by_username?: string
          created_at?: string
          discord_user_id?: string
          guild_id?: string
          reason?: string | null
          username?: string
        }
        Relationships: []
      }
      discord_voice_sessions: {
        Row: {
          channel_id: string
          duration_seconds: number | null
          guild_id: string
          id: string
          joined_at: string
          left_at: string | null
          user_id: string
        }
        Insert: {
          channel_id: string
          duration_seconds?: number | null
          guild_id: string
          id?: string
          joined_at?: string
          left_at?: string | null
          user_id: string
        }
        Update: {
          channel_id?: string
          duration_seconds?: number | null
          guild_id?: string
          id?: string
          joined_at?: string
          left_at?: string | null
          user_id?: string
        }
        Relationships: []
      }
      discord_voice_settings: {
        Row: {
          created_at: string
          guild_id: string
          staff_role_ids: string[]
          updated_at: string
        }
        Insert: {
          created_at?: string
          guild_id: string
          staff_role_ids?: string[]
          updated_at?: string
        }
        Update: {
          created_at?: string
          guild_id?: string
          staff_role_ids?: string[]
          updated_at?: string
        }
        Relationships: []
      }
      discord_workflow_messages: {
        Row: {
          channel_id: string
          created_at: string
          guild_id: string
          message_id: string
          user_id: string
          workflow_id: string
        }
        Insert: {
          channel_id: string
          created_at?: string
          guild_id: string
          message_id: string
          user_id: string
          workflow_id: string
        }
        Update: {
          channel_id?: string
          created_at?: string
          guild_id?: string
          message_id?: string
          user_id?: string
          workflow_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "discord_workflow_messages_guild_id_fkey"
            columns: ["guild_id"]
            isOneToOne: false
            referencedRelation: "discord_servers"
            referencedColumns: ["guild_id"]
          },
          {
            foreignKeyName: "discord_workflow_messages_workflow_id_fkey"
            columns: ["workflow_id"]
            isOneToOne: false
            referencedRelation: "workflows"
            referencedColumns: ["id"]
          },
        ]
      }
      feedback: {
        Row: {
          category: Database["public"]["Enums"]["feedback_category"]
          created_at: string
          description: string
          discord: string | null
          id: string
          priority: Database["public"]["Enums"]["feedback_priority"]
          status: Database["public"]["Enums"]["feedback_status"]
          title: string
          updated_at: string
          user_id: string | null
        }
        Insert: {
          category: Database["public"]["Enums"]["feedback_category"]
          created_at?: string
          description: string
          discord?: string | null
          id?: string
          priority: Database["public"]["Enums"]["feedback_priority"]
          status?: Database["public"]["Enums"]["feedback_status"]
          title: string
          updated_at?: string
          user_id?: string | null
        }
        Update: {
          category?: Database["public"]["Enums"]["feedback_category"]
          created_at?: string
          description?: string
          discord?: string | null
          id?: string
          priority?: Database["public"]["Enums"]["feedback_priority"]
          status?: Database["public"]["Enums"]["feedback_status"]
          title?: string
          updated_at?: string
          user_id?: string | null
        }
        Relationships: []
      }
      ingest_node_api_keys: {
        Row: {
          created_at: string
          id: string
          key_ciphertext: string | null
          key_hash: string
          key_iv: string | null
          key_tag: string | null
          node_id: string
        }
        Insert: {
          created_at?: string
          id?: string
          key_ciphertext?: string | null
          key_hash: string
          key_iv?: string | null
          key_tag?: string | null
          node_id: string
        }
        Update: {
          created_at?: string
          id?: string
          key_ciphertext?: string | null
          key_hash?: string
          key_iv?: string | null
          key_tag?: string | null
          node_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "ingest_node_api_keys_node_id_fkey"
            columns: ["node_id"]
            isOneToOne: false
            referencedRelation: "ingest_nodes"
            referencedColumns: ["id"]
          },
        ]
      }
      ingest_nodes: {
        Row: {
          claim_token_expires_at: string | null
          claim_token_hash: string | null
          control_secret_ciphertext: string | null
          control_secret_iv: string | null
          control_secret_tag: string | null
          cpu_cores: number | null
          created_at: string
          hostname: string | null
          id: string
          ingest_version: string | null
          lan_ip: string | null
          live_port: number | null
          maintenance: boolean
          max_concurrent_sessions: number | null
          name: string
          nic_capacity_mbps: number | null
          plugin_host: string | null
          plugin_port: number | null
          public_hostname: string | null
          public_ip: string | null
          ram_total_mb: number | null
          ready_at: string | null
          region_id: string | null
          status: string
          storage_total_mb: number | null
          tailscale_ip: string | null
          updated_at: string
        }
        Insert: {
          claim_token_expires_at?: string | null
          claim_token_hash?: string | null
          control_secret_ciphertext?: string | null
          control_secret_iv?: string | null
          control_secret_tag?: string | null
          cpu_cores?: number | null
          created_at?: string
          hostname?: string | null
          id?: string
          ingest_version?: string | null
          lan_ip?: string | null
          live_port?: number | null
          maintenance?: boolean
          max_concurrent_sessions?: number | null
          name: string
          nic_capacity_mbps?: number | null
          plugin_host?: string | null
          plugin_port?: number | null
          public_hostname?: string | null
          public_ip?: string | null
          ram_total_mb?: number | null
          ready_at?: string | null
          region_id?: string | null
          status?: string
          storage_total_mb?: number | null
          tailscale_ip?: string | null
          updated_at?: string
        }
        Update: {
          claim_token_expires_at?: string | null
          claim_token_hash?: string | null
          control_secret_ciphertext?: string | null
          control_secret_iv?: string | null
          control_secret_tag?: string | null
          cpu_cores?: number | null
          created_at?: string
          hostname?: string | null
          id?: string
          ingest_version?: string | null
          lan_ip?: string | null
          live_port?: number | null
          maintenance?: boolean
          max_concurrent_sessions?: number | null
          name?: string
          nic_capacity_mbps?: number | null
          plugin_host?: string | null
          plugin_port?: number | null
          public_hostname?: string | null
          public_ip?: string | null
          ram_total_mb?: number | null
          ready_at?: string | null
          region_id?: string | null
          status?: string
          storage_total_mb?: number | null
          tailscale_ip?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "ingest_nodes_region_id_fkey"
            columns: ["region_id"]
            isOneToOne: false
            referencedRelation: "ingest_regions"
            referencedColumns: ["id"]
          },
        ]
      }
      ingest_output_keys: {
        Row: {
          created_at: string
          id: string
          is_active: boolean
          key_id: string
          label: string
          last_used_at: string | null
          output_key: string | null
          output_key_ciphertext: string | null
          output_key_iv: string | null
          output_key_tag: string | null
          user_id: string
        }
        Insert: {
          created_at?: string
          id?: string
          is_active?: boolean
          key_id: string
          label?: string
          last_used_at?: string | null
          output_key?: string | null
          output_key_ciphertext?: string | null
          output_key_iv?: string | null
          output_key_tag?: string | null
          user_id: string
        }
        Update: {
          created_at?: string
          id?: string
          is_active?: boolean
          key_id?: string
          label?: string
          last_used_at?: string | null
          output_key?: string | null
          output_key_ciphertext?: string | null
          output_key_iv?: string | null
          output_key_tag?: string | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "ingest_output_keys_key_id_fkey"
            columns: ["key_id"]
            isOneToOne: false
            referencedRelation: "ingest_stream_keys"
            referencedColumns: ["id"]
          },
        ]
      }
      ingest_regions: {
        Row: {
          active: boolean
          created_at: string
          id: string
          label: string
          sort: number
          updated_at: string
        }
        Insert: {
          active?: boolean
          created_at?: string
          id: string
          label: string
          sort?: number
          updated_at?: string
        }
        Update: {
          active?: boolean
          created_at?: string
          id?: string
          label?: string
          sort?: number
          updated_at?: string
        }
        Relationships: []
      }
      ingest_session_stats: {
        Row: {
          byte_recv_total: number | null
          id: string
          kbps: number | null
          mbps_bandwidth: number | null
          mbps_recv_rate: number | null
          pkt_recv_drop: number | null
          pkt_recv_loss: number | null
          pkt_recv_loss_total: number | null
          pkt_recv_retrans: number | null
          protocol: string
          recorded_at: string
          rtt_ms: number | null
          session_id: string
          user_id: string
        }
        Insert: {
          byte_recv_total?: number | null
          id?: string
          kbps?: number | null
          mbps_bandwidth?: number | null
          mbps_recv_rate?: number | null
          pkt_recv_drop?: number | null
          pkt_recv_loss?: number | null
          pkt_recv_loss_total?: number | null
          pkt_recv_retrans?: number | null
          protocol: string
          recorded_at?: string
          rtt_ms?: number | null
          session_id: string
          user_id: string
        }
        Update: {
          byte_recv_total?: number | null
          id?: string
          kbps?: number | null
          mbps_bandwidth?: number | null
          mbps_recv_rate?: number | null
          pkt_recv_drop?: number | null
          pkt_recv_loss?: number | null
          pkt_recv_loss_total?: number | null
          pkt_recv_retrans?: number | null
          protocol?: string
          recorded_at?: string
          rtt_ms?: number | null
          session_id?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "ingest_session_stats_session_id_fkey"
            columns: ["session_id"]
            isOneToOne: false
            referencedRelation: "ingest_sessions"
            referencedColumns: ["id"]
          },
        ]
      }
      ingest_sessions: {
        Row: {
          ended_at: string | null
          id: string
          key_id: string
          last_bitrate_kbps: number | null
          live_session_id: string | null
          node_id: string | null
          protocol: string
          remote_ip: unknown
          started_at: string
          stream_key_prefix: string | null
          user_id: string
        }
        Insert: {
          ended_at?: string | null
          id?: string
          key_id: string
          last_bitrate_kbps?: number | null
          live_session_id?: string | null
          node_id?: string | null
          protocol: string
          remote_ip?: unknown
          started_at?: string
          stream_key_prefix?: string | null
          user_id: string
        }
        Update: {
          ended_at?: string | null
          id?: string
          key_id?: string
          last_bitrate_kbps?: number | null
          live_session_id?: string | null
          node_id?: string | null
          protocol?: string
          remote_ip?: unknown
          started_at?: string
          stream_key_prefix?: string | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "ingest_sessions_key_id_fkey"
            columns: ["key_id"]
            isOneToOne: false
            referencedRelation: "ingest_stream_keys"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "ingest_sessions_live_session_id_fkey"
            columns: ["live_session_id"]
            isOneToOne: false
            referencedRelation: "live_sessions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "ingest_sessions_node_id_fkey"
            columns: ["node_id"]
            isOneToOne: false
            referencedRelation: "ingest_nodes"
            referencedColumns: ["id"]
          },
        ]
      }
      ingest_stream_keys: {
        Row: {
          created_at: string
          id: string
          is_active: boolean
          label: string
          last_used_at: string | null
          outage_back_ms: number | null
          outage_degraded_ms: number | null
          outage_down_ms: number | null
          srt_passphrase_ciphertext: string | null
          srt_passphrase_iv: string | null
          srt_passphrase_tag: string | null
          stream_key: string | null
          stream_key_hash: string
          stream_key_prefix: string
          user_id: string
        }
        Insert: {
          created_at?: string
          id?: string
          is_active?: boolean
          label?: string
          last_used_at?: string | null
          outage_back_ms?: number | null
          outage_degraded_ms?: number | null
          outage_down_ms?: number | null
          srt_passphrase_ciphertext?: string | null
          srt_passphrase_iv?: string | null
          srt_passphrase_tag?: string | null
          stream_key?: string | null
          stream_key_hash: string
          stream_key_prefix: string
          user_id: string
        }
        Update: {
          created_at?: string
          id?: string
          is_active?: boolean
          label?: string
          last_used_at?: string | null
          outage_back_ms?: number | null
          outage_degraded_ms?: number | null
          outage_down_ms?: number | null
          srt_passphrase_ciphertext?: string | null
          srt_passphrase_iv?: string | null
          srt_passphrase_tag?: string | null
          stream_key?: string | null
          stream_key_hash?: string
          stream_key_prefix?: string
          user_id?: string
        }
        Relationships: []
      }
      integrations: {
        Row: {
          created_at: string
          id: string
          updated_at: string
          user_id: string
        }
        Insert: {
          created_at?: string
          id?: string
          updated_at?: string
          user_id: string
        }
        Update: {
          created_at?: string
          id?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "integrations_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: true
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      integrations_discord: {
        Row: {
          access_token_ciphertext: string | null
          access_token_iv: string | null
          access_token_tag: string | null
          avatar: string | null
          created_at: string
          discord_user_id: string
          discord_username: string
          email: string | null
          id: string
          refresh_token_ciphertext: string | null
          refresh_token_iv: string | null
          refresh_token_tag: string | null
          roles: Json
          server_id: string | null
          token_expires_at: string | null
          updated_at: string
          user_id: string
        }
        Insert: {
          access_token_ciphertext?: string | null
          access_token_iv?: string | null
          access_token_tag?: string | null
          avatar?: string | null
          created_at?: string
          discord_user_id: string
          discord_username: string
          email?: string | null
          id?: string
          refresh_token_ciphertext?: string | null
          refresh_token_iv?: string | null
          refresh_token_tag?: string | null
          roles?: Json
          server_id?: string | null
          token_expires_at?: string | null
          updated_at?: string
          user_id: string
        }
        Update: {
          access_token_ciphertext?: string | null
          access_token_iv?: string | null
          access_token_tag?: string | null
          avatar?: string | null
          created_at?: string
          discord_user_id?: string
          discord_username?: string
          email?: string | null
          id?: string
          refresh_token_ciphertext?: string | null
          refresh_token_iv?: string | null
          refresh_token_tag?: string | null
          roles?: Json
          server_id?: string | null
          token_expires_at?: string | null
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "integrations_discord_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: true
            referencedRelation: "integrations"
            referencedColumns: ["user_id"]
          },
        ]
      }
      integrations_twitch: {
        Row: {
          access_token_ciphertext: string | null
          access_token_iv: string | null
          access_token_tag: string | null
          broadcaster_type: string | null
          created_at: string
          description: string | null
          email: string | null
          id: string
          login_refused_at: string | null
          profile_image_url: string | null
          refresh_token_ciphertext: string | null
          refresh_token_iv: string | null
          refresh_token_tag: string | null
          scopes_synced_at: string | null
          token_expires_at: string | null
          twitch_scopes: string[] | null
          twitch_user_id: string
          twitch_username: string
          updated_at: string
          user_id: string
        }
        Insert: {
          access_token_ciphertext?: string | null
          access_token_iv?: string | null
          access_token_tag?: string | null
          broadcaster_type?: string | null
          created_at?: string
          description?: string | null
          email?: string | null
          id?: string
          login_refused_at?: string | null
          profile_image_url?: string | null
          refresh_token_ciphertext?: string | null
          refresh_token_iv?: string | null
          refresh_token_tag?: string | null
          scopes_synced_at?: string | null
          token_expires_at?: string | null
          twitch_scopes?: string[] | null
          twitch_user_id: string
          twitch_username: string
          updated_at?: string
          user_id: string
        }
        Update: {
          access_token_ciphertext?: string | null
          access_token_iv?: string | null
          access_token_tag?: string | null
          broadcaster_type?: string | null
          created_at?: string
          description?: string | null
          email?: string | null
          id?: string
          login_refused_at?: string | null
          profile_image_url?: string | null
          refresh_token_ciphertext?: string | null
          refresh_token_iv?: string | null
          refresh_token_tag?: string | null
          scopes_synced_at?: string | null
          token_expires_at?: string | null
          twitch_scopes?: string[] | null
          twitch_user_id?: string
          twitch_username?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "integrations_twitch_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: true
            referencedRelation: "integrations"
            referencedColumns: ["user_id"]
          },
        ]
      }
      irl_geo_track: {
        Row: {
          accuracy: number | null
          altitude: number | null
          heading: number | null
          id: string
          inserted_at: string
          latitude: number
          longitude: number
          recorded_at: string
          session_id: string
          speed: number | null
          stream_id: string | null
          user_id: string
        }
        Insert: {
          accuracy?: number | null
          altitude?: number | null
          heading?: number | null
          id?: string
          inserted_at?: string
          latitude: number
          longitude: number
          recorded_at: string
          session_id: string
          speed?: number | null
          stream_id?: string | null
          user_id: string
        }
        Update: {
          accuracy?: number | null
          altitude?: number | null
          heading?: number | null
          id?: string
          inserted_at?: string
          latitude?: number
          longitude?: number
          recorded_at?: string
          session_id?: string
          speed?: number | null
          stream_id?: string | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "irl_geo_track_stream_id_fkey"
            columns: ["stream_id"]
            isOneToOne: false
            referencedRelation: "vods"
            referencedColumns: ["stream_id"]
          },
        ]
      }
      live_diagnostics: {
        Row: {
          android: string
          app_version: string
          created_at: string
          device: string
          expires_at: string
          files: Json
          id: string
          includes_location: boolean
          note: string | null
          ref: string
          size_bytes: number
          user_id: string
        }
        Insert: {
          android: string
          app_version: string
          created_at?: string
          device: string
          expires_at?: string
          files?: Json
          id?: string
          includes_location?: boolean
          note?: string | null
          ref: string
          size_bytes?: number
          user_id: string
        }
        Update: {
          android?: string
          app_version?: string
          created_at?: string
          device?: string
          expires_at?: string
          files?: Json
          id?: string
          includes_location?: boolean
          note?: string | null
          ref?: string
          size_bytes?: number
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "live_diagnostics_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      live_sessions: {
        Row: {
          created_at: string
          created_ip: unknown
          ended_at: string | null
          expires_at: string
          id: string
          key_id: string
          latency_max_ms: number | null
          latency_ms: number | null
          node_id: string | null
          protocol_version: number
          revoked_at: string | null
          secret_ciphertext: string
          secret_iv: string
          secret_tag: string
          stream_id: string | null
          user_id: string
          wire_id: string
        }
        Insert: {
          created_at?: string
          created_ip?: unknown
          ended_at?: string | null
          expires_at?: string
          id?: string
          key_id: string
          latency_max_ms?: number | null
          latency_ms?: number | null
          node_id?: string | null
          protocol_version: number
          revoked_at?: string | null
          secret_ciphertext: string
          secret_iv: string
          secret_tag: string
          stream_id?: string | null
          user_id: string
          wire_id: string
        }
        Update: {
          created_at?: string
          created_ip?: unknown
          ended_at?: string | null
          expires_at?: string
          id?: string
          key_id?: string
          latency_max_ms?: number | null
          latency_ms?: number | null
          node_id?: string | null
          protocol_version?: number
          revoked_at?: string | null
          secret_ciphertext?: string
          secret_iv?: string
          secret_tag?: string
          stream_id?: string | null
          user_id?: string
          wire_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "live_sessions_key_id_fkey"
            columns: ["key_id"]
            isOneToOne: false
            referencedRelation: "ingest_stream_keys"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "live_sessions_node_id_fkey"
            columns: ["node_id"]
            isOneToOne: false
            referencedRelation: "ingest_nodes"
            referencedColumns: ["id"]
          },
        ]
      }
      marketing_consent_events: {
        Row: {
          answered_at: string
          created_at: string
          email_opt_in: boolean
          id: number
          source: string
          user_id: string
          wording_version: string
        }
        Insert: {
          answered_at: string
          created_at?: string
          email_opt_in: boolean
          id?: never
          source: string
          user_id: string
          wording_version: string
        }
        Update: {
          answered_at?: string
          created_at?: string
          email_opt_in?: boolean
          id?: never
          source?: string
          user_id?: string
          wording_version?: string
        }
        Relationships: [
          {
            foreignKeyName: "marketing_consent_events_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      marketing_consents: {
        Row: {
          answered_at: string
          created_at: string
          email_opt_in: boolean
          source: string
          user_id: string
          wording_version: string
        }
        Insert: {
          answered_at?: string
          created_at?: string
          email_opt_in: boolean
          source: string
          user_id: string
          wording_version: string
        }
        Update: {
          answered_at?: string
          created_at?: string
          email_opt_in?: boolean
          source?: string
          user_id?: string
          wording_version?: string
        }
        Relationships: [
          {
            foreignKeyName: "marketing_consents_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: true
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      obs_auto_switcher_configs: {
        Row: {
          advanced_thresholds: Json | null
          auto_stop_enabled: boolean
          auto_stop_minutes: number
          chat_notices_enabled: boolean
          chat_template_degraded: string
          chat_template_offline: string
          chat_template_recovered: string
          created_at: string
          custom_settings: Json | null
          enabled: boolean
          live_scenes: Json
          log_events_enabled: boolean
          mode: string
          override_expires_at: string | null
          override_scene_name: string | null
          override_scene_uuid: string | null
          pinned_stream_key_id: string | null
          pinned_stream_key_label: string | null
          preset: string
          scene_degraded_name: string | null
          scene_degraded_uuid: string | null
          scene_live_name: string | null
          scene_live_uuid: string | null
          scene_model: string
          scene_offline_name: string | null
          scene_offline_uuid: string | null
          sensitivity_preset: string
          updated_at: string
          user_id: string
          warning_source_enabled: boolean
          warning_source_name: string | null
          warning_source_uuid: string | null
        }
        Insert: {
          advanced_thresholds?: Json | null
          auto_stop_enabled?: boolean
          auto_stop_minutes?: number
          chat_notices_enabled?: boolean
          chat_template_degraded?: string
          chat_template_offline?: string
          chat_template_recovered?: string
          created_at?: string
          custom_settings?: Json | null
          enabled?: boolean
          live_scenes?: Json
          log_events_enabled?: boolean
          mode?: string
          override_expires_at?: string | null
          override_scene_name?: string | null
          override_scene_uuid?: string | null
          pinned_stream_key_id?: string | null
          pinned_stream_key_label?: string | null
          preset?: string
          scene_degraded_name?: string | null
          scene_degraded_uuid?: string | null
          scene_live_name?: string | null
          scene_live_uuid?: string | null
          scene_model?: string
          scene_offline_name?: string | null
          scene_offline_uuid?: string | null
          sensitivity_preset?: string
          updated_at?: string
          user_id: string
          warning_source_enabled?: boolean
          warning_source_name?: string | null
          warning_source_uuid?: string | null
        }
        Update: {
          advanced_thresholds?: Json | null
          auto_stop_enabled?: boolean
          auto_stop_minutes?: number
          chat_notices_enabled?: boolean
          chat_template_degraded?: string
          chat_template_offline?: string
          chat_template_recovered?: string
          created_at?: string
          custom_settings?: Json | null
          enabled?: boolean
          live_scenes?: Json
          log_events_enabled?: boolean
          mode?: string
          override_expires_at?: string | null
          override_scene_name?: string | null
          override_scene_uuid?: string | null
          pinned_stream_key_id?: string | null
          pinned_stream_key_label?: string | null
          preset?: string
          scene_degraded_name?: string | null
          scene_degraded_uuid?: string | null
          scene_live_name?: string | null
          scene_live_uuid?: string | null
          scene_model?: string
          scene_offline_name?: string | null
          scene_offline_uuid?: string | null
          sensitivity_preset?: string
          updated_at?: string
          user_id?: string
          warning_source_enabled?: boolean
          warning_source_name?: string | null
          warning_source_uuid?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "obs_auto_switcher_configs_pinned_stream_key_fkey"
            columns: ["pinned_stream_key_id", "user_id"]
            isOneToOne: false
            referencedRelation: "ingest_stream_keys"
            referencedColumns: ["id", "user_id"]
          },
        ]
      }
      obs_auto_switcher_outages: {
        Row: {
          camera: string
          since: string
          updated_at: string
          user_id: string
        }
        Insert: {
          camera: string
          since: string
          updated_at?: string
          user_id: string
        }
        Update: {
          camera?: string
          since?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      obs_beta_feedback: {
        Row: {
          created_at: string
          overall: Json
          responses: Json
          status: string
          submitted_at: string | null
          tester_info: Json
          updated_at: string
          user_id: string
        }
        Insert: {
          created_at?: string
          overall?: Json
          responses?: Json
          status?: string
          submitted_at?: string | null
          tester_info?: Json
          updated_at?: string
          user_id: string
        }
        Update: {
          created_at?: string
          overall?: Json
          responses?: Json
          status?: string
          submitted_at?: string | null
          tester_info?: Json
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      obs_instances: {
        Row: {
          config_template: string | null
          container_id: string | null
          container_name: string
          cpu_quota: number
          created_at: string
          id: string
          memory_mb: number
          node_id: string
          obs_ws_password_ciphertext: string | null
          obs_ws_password_iv: string | null
          obs_ws_password_tag: string | null
          resolution: string
          shm_size: string
          status: string
          storage_quota_mb: number
          subscription_id: string | null
          updated_at: string
          used_storage_bytes: number
          user_id: string
          vnc_password_ciphertext: string | null
          vnc_password_iv: string | null
          vnc_password_tag: string | null
          vram_allocated_mb: number
        }
        Insert: {
          config_template?: string | null
          container_id?: string | null
          container_name: string
          cpu_quota: number
          created_at?: string
          id?: string
          memory_mb: number
          node_id: string
          obs_ws_password_ciphertext?: string | null
          obs_ws_password_iv?: string | null
          obs_ws_password_tag?: string | null
          resolution: string
          shm_size: string
          status?: string
          storage_quota_mb?: number
          subscription_id?: string | null
          updated_at?: string
          used_storage_bytes?: number
          user_id: string
          vnc_password_ciphertext?: string | null
          vnc_password_iv?: string | null
          vnc_password_tag?: string | null
          vram_allocated_mb: number
        }
        Update: {
          config_template?: string | null
          container_id?: string | null
          container_name?: string
          cpu_quota?: number
          created_at?: string
          id?: string
          memory_mb?: number
          node_id?: string
          obs_ws_password_ciphertext?: string | null
          obs_ws_password_iv?: string | null
          obs_ws_password_tag?: string | null
          resolution?: string
          shm_size?: string
          status?: string
          storage_quota_mb?: number
          subscription_id?: string | null
          updated_at?: string
          used_storage_bytes?: number
          user_id?: string
          vnc_password_ciphertext?: string | null
          vnc_password_iv?: string | null
          vnc_password_tag?: string | null
          vram_allocated_mb?: number
        }
        Relationships: [
          {
            foreignKeyName: "obs_instances_node_id_fkey"
            columns: ["node_id"]
            isOneToOne: false
            referencedRelation: "obs_nodes"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "obs_instances_subscription_id_fkey"
            columns: ["subscription_id"]
            isOneToOne: false
            referencedRelation: "user_subscriptions"
            referencedColumns: ["id"]
          },
        ]
      }
      obs_node_api_keys: {
        Row: {
          created_at: string
          id: string
          key_ciphertext: string | null
          key_hash: string
          key_iv: string | null
          key_tag: string | null
          node_id: string
          type: string
        }
        Insert: {
          created_at?: string
          id?: string
          key_ciphertext?: string | null
          key_hash: string
          key_iv?: string | null
          key_tag?: string | null
          node_id: string
          type?: string
        }
        Update: {
          created_at?: string
          id?: string
          key_ciphertext?: string | null
          key_hash?: string
          key_iv?: string | null
          key_tag?: string | null
          node_id?: string
          type?: string
        }
        Relationships: [
          {
            foreignKeyName: "obs_node_api_keys_node_id_fkey"
            columns: ["node_id"]
            isOneToOne: false
            referencedRelation: "obs_nodes"
            referencedColumns: ["id"]
          },
        ]
      }
      obs_nodes: {
        Row: {
          api_url: string | null
          claim_token_expires_at: string | null
          claim_token_hash: string | null
          cpu_cores: number | null
          created_at: string
          gpu_bus_id: string | null
          gpu_model: string | null
          hostname: string | null
          id: string
          maintenance: boolean
          max_encoder_sessions: number | null
          max_instances: number
          name: string
          ram_total_mb: number | null
          status: string
          storage_total_mb: number | null
          tailscale_ip: string | null
          total_vram_mb: number | null
          updated_at: string
        }
        Insert: {
          api_url?: string | null
          claim_token_expires_at?: string | null
          claim_token_hash?: string | null
          cpu_cores?: number | null
          created_at?: string
          gpu_bus_id?: string | null
          gpu_model?: string | null
          hostname?: string | null
          id?: string
          maintenance?: boolean
          max_encoder_sessions?: number | null
          max_instances: number
          name: string
          ram_total_mb?: number | null
          status?: string
          storage_total_mb?: number | null
          tailscale_ip?: string | null
          total_vram_mb?: number | null
          updated_at?: string
        }
        Update: {
          api_url?: string | null
          claim_token_expires_at?: string | null
          claim_token_hash?: string | null
          cpu_cores?: number | null
          created_at?: string
          gpu_bus_id?: string | null
          gpu_model?: string | null
          hostname?: string | null
          id?: string
          maintenance?: boolean
          max_encoder_sessions?: number | null
          max_instances?: number
          name?: string
          ram_total_mb?: number | null
          status?: string
          storage_total_mb?: number | null
          tailscale_ip?: string | null
          total_vram_mb?: number | null
          updated_at?: string
        }
        Relationships: []
      }
      obs_plugin_instances: {
        Row: {
          created_at: string
          id: string
          kind: string
          last_ip: unknown
          last_used_at: string | null
          name: string
          obs_instance_id: string | null
          os: string | null
          plugin_version: string | null
          revoked_at: string | null
          token_hash: string
          user_id: string
        }
        Insert: {
          created_at?: string
          id?: string
          kind: string
          last_ip?: unknown
          last_used_at?: string | null
          name: string
          obs_instance_id?: string | null
          os?: string | null
          plugin_version?: string | null
          revoked_at?: string | null
          token_hash: string
          user_id: string
        }
        Update: {
          created_at?: string
          id?: string
          kind?: string
          last_ip?: unknown
          last_used_at?: string | null
          name?: string
          obs_instance_id?: string | null
          os?: string | null
          plugin_version?: string | null
          revoked_at?: string | null
          token_hash?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "obs_plugin_instances_obs_instance_owner_fkey"
            columns: ["obs_instance_id", "user_id"]
            isOneToOne: false
            referencedRelation: "obs_instances"
            referencedColumns: ["id", "user_id"]
          },
        ]
      }
      overlay_item_groups: {
        Row: {
          created_at: string
          id: string
          label: string
          parent_group_id: string | null
          scene_id: string
        }
        Insert: {
          created_at?: string
          id: string
          label?: string
          parent_group_id?: string | null
          scene_id: string
        }
        Update: {
          created_at?: string
          id?: string
          label?: string
          parent_group_id?: string | null
          scene_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "overlay_item_groups_parent_group_id_scene_id_fkey"
            columns: ["parent_group_id", "scene_id"]
            isOneToOne: false
            referencedRelation: "overlay_item_groups"
            referencedColumns: ["id", "scene_id"]
          },
          {
            foreignKeyName: "overlay_item_groups_scene_id_fkey"
            columns: ["scene_id"]
            isOneToOne: false
            referencedRelation: "overlay_scenes"
            referencedColumns: ["id"]
          },
        ]
      }
      overlay_item_live_states: {
        Row: {
          item_id: string
          recent_change_ids: string[]
          revision: number
          text: string | null
          timer_ms: number | null
          timer_running_since: string | null
          updated_at: string
          user_id: string
          visible: boolean | null
        }
        Insert: {
          item_id: string
          recent_change_ids?: string[]
          revision?: number
          text?: string | null
          timer_ms?: number | null
          timer_running_since?: string | null
          updated_at?: string
          user_id: string
          visible?: boolean | null
        }
        Update: {
          item_id?: string
          recent_change_ids?: string[]
          revision?: number
          text?: string | null
          timer_ms?: number | null
          timer_running_since?: string | null
          updated_at?: string
          user_id?: string
          visible?: boolean | null
        }
        Relationships: [
          {
            foreignKeyName: "overlay_item_live_states_item_id_fkey"
            columns: ["item_id"]
            isOneToOne: true
            referencedRelation: "overlay_items"
            referencedColumns: ["id"]
          },
        ]
      }
      overlay_items: {
        Row: {
          anchor_x: string
          anchor_y: string
          config: Json
          created_at: string
          crop_bottom: number
          crop_left: number
          crop_right: number
          crop_top: number
          design_h: number
          design_w: number
          flip_h: boolean
          flip_v: boolean
          group_id: string | null
          h: number
          id: string
          is_locked: boolean
          is_visible: boolean
          label: string
          opacity: number
          rotation: number
          scene_id: string
          type: string
          updated_at: string
          w: number
          x: number
          y: number
          z_index: number
        }
        Insert: {
          anchor_x?: string
          anchor_y?: string
          config?: Json
          created_at?: string
          crop_bottom?: number
          crop_left?: number
          crop_right?: number
          crop_top?: number
          design_h?: number
          design_w?: number
          flip_h?: boolean
          flip_v?: boolean
          group_id?: string | null
          h?: number
          id?: string
          is_locked?: boolean
          is_visible?: boolean
          label?: string
          opacity?: number
          rotation?: number
          scene_id: string
          type?: string
          updated_at?: string
          w?: number
          x?: number
          y?: number
          z_index?: number
        }
        Update: {
          anchor_x?: string
          anchor_y?: string
          config?: Json
          created_at?: string
          crop_bottom?: number
          crop_left?: number
          crop_right?: number
          crop_top?: number
          design_h?: number
          design_w?: number
          flip_h?: boolean
          flip_v?: boolean
          group_id?: string | null
          h?: number
          id?: string
          is_locked?: boolean
          is_visible?: boolean
          label?: string
          opacity?: number
          rotation?: number
          scene_id?: string
          type?: string
          updated_at?: string
          w?: number
          x?: number
          y?: number
          z_index?: number
        }
        Relationships: [
          {
            foreignKeyName: "overlay_items_group_id_fkey"
            columns: ["group_id", "scene_id"]
            isOneToOne: false
            referencedRelation: "overlay_item_groups"
            referencedColumns: ["id", "scene_id"]
          },
          {
            foreignKeyName: "overlay_items_scene_id_fkey"
            columns: ["scene_id"]
            isOneToOne: false
            referencedRelation: "overlay_scenes"
            referencedColumns: ["id"]
          },
        ]
      }
      overlay_scene_obs_loads: {
        Row: {
          first_loaded_at: string
          last_loaded_at: string
          scene_id: string
        }
        Insert: {
          first_loaded_at?: string
          last_loaded_at?: string
          scene_id: string
        }
        Update: {
          first_loaded_at?: string
          last_loaded_at?: string
          scene_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "overlay_scene_obs_loads_scene_id_fkey"
            columns: ["scene_id"]
            isOneToOne: true
            referencedRelation: "overlay_scenes"
            referencedColumns: ["id"]
          },
        ]
      }
      overlay_scenes: {
        Row: {
          created_at: string
          height: number
          id: string
          is_active: boolean
          is_favourite: boolean
          name: string
          render_mode: string
          slug: string
          subscriber_token: string
          updated_at: string
          user_id: string
          width: number
        }
        Insert: {
          created_at?: string
          height?: number
          id?: string
          is_active?: boolean
          is_favourite?: boolean
          name: string
          render_mode?: string
          slug: string
          subscriber_token?: string
          updated_at?: string
          user_id: string
          width?: number
        }
        Update: {
          created_at?: string
          height?: number
          id?: string
          is_active?: boolean
          is_favourite?: boolean
          name?: string
          render_mode?: string
          slug?: string
          subscriber_token?: string
          updated_at?: string
          user_id?: string
          width?: number
        }
        Relationships: []
      }
      overlay_template_items: {
        Row: {
          config: Json
          created_at: string
          h: number
          id: string
          label: string
          sort_order: number
          template_id: string
          type: string
          updated_at: string
          w: number
          widget_template_id: string | null
          x: number
          y: number
          z_index: number
        }
        Insert: {
          config?: Json
          created_at?: string
          h?: number
          id?: string
          label?: string
          sort_order?: number
          template_id: string
          type: string
          updated_at?: string
          w?: number
          widget_template_id?: string | null
          x?: number
          y?: number
          z_index?: number
        }
        Update: {
          config?: Json
          created_at?: string
          h?: number
          id?: string
          label?: string
          sort_order?: number
          template_id?: string
          type?: string
          updated_at?: string
          w?: number
          widget_template_id?: string | null
          x?: number
          y?: number
          z_index?: number
        }
        Relationships: [
          {
            foreignKeyName: "overlay_template_items_template_id_fkey"
            columns: ["template_id"]
            isOneToOne: false
            referencedRelation: "overlay_templates"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "overlay_template_items_widget_template_id_fkey"
            columns: ["widget_template_id"]
            isOneToOne: false
            referencedRelation: "overlay_widget_templates"
            referencedColumns: ["id"]
          },
        ]
      }
      overlay_templates: {
        Row: {
          created_at: string
          description: string
          height: number
          id: string
          is_published: boolean
          name: string
          render_mode: string
          slug: string
          sort_order: number
          updated_at: string
          width: number
        }
        Insert: {
          created_at?: string
          description?: string
          height?: number
          id?: string
          is_published?: boolean
          name: string
          render_mode?: string
          slug: string
          sort_order?: number
          updated_at?: string
          width?: number
        }
        Update: {
          created_at?: string
          description?: string
          height?: number
          id?: string
          is_published?: boolean
          name?: string
          render_mode?: string
          slug?: string
          sort_order?: number
          updated_at?: string
          width?: number
        }
        Relationships: []
      }
      overlay_widget_instances: {
        Row: {
          created_at: string
          field_values: Json
          id: string
          overlay_item_id: string
          updated_at: string
          user_id: string
          widget_id: string
          widget_state: Json
        }
        Insert: {
          created_at?: string
          field_values?: Json
          id?: string
          overlay_item_id: string
          updated_at?: string
          user_id: string
          widget_id: string
          widget_state?: Json
        }
        Update: {
          created_at?: string
          field_values?: Json
          id?: string
          overlay_item_id?: string
          updated_at?: string
          user_id?: string
          widget_id?: string
          widget_state?: Json
        }
        Relationships: [
          {
            foreignKeyName: "overlay_widget_instances_overlay_item_id_fkey"
            columns: ["overlay_item_id"]
            isOneToOne: true
            referencedRelation: "overlay_items"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "overlay_widget_instances_widget_id_fkey"
            columns: ["widget_id"]
            isOneToOne: false
            referencedRelation: "overlay_widgets"
            referencedColumns: ["id"]
          },
        ]
      }
      overlay_widget_library_entries: {
        Row: {
          created_at: string
          description: string
          id: string
          installs: number
          is_approved: boolean
          likes: number
          review_hash: string
          source: Json | null
          tags: string[]
          title: string
          user_id: string
          widget_id: string
        }
        Insert: {
          created_at?: string
          description?: string
          id?: string
          installs?: number
          is_approved?: boolean
          likes?: number
          review_hash?: string
          source?: Json | null
          tags?: string[]
          title: string
          user_id: string
          widget_id: string
        }
        Update: {
          created_at?: string
          description?: string
          id?: string
          installs?: number
          is_approved?: boolean
          likes?: number
          review_hash?: string
          source?: Json | null
          tags?: string[]
          title?: string
          user_id?: string
          widget_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "overlay_widget_library_entries_widget_id_fkey"
            columns: ["widget_id"]
            isOneToOne: false
            referencedRelation: "overlay_widgets"
            referencedColumns: ["id"]
          },
        ]
      }
      overlay_widget_library_installs: {
        Row: {
          created_at: string
          entry_id: string
          user_id: string
        }
        Insert: {
          created_at?: string
          entry_id: string
          user_id: string
        }
        Update: {
          created_at?: string
          entry_id?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "overlay_widget_library_installs_entry_id_fkey"
            columns: ["entry_id"]
            isOneToOne: false
            referencedRelation: "overlay_widget_library_entries"
            referencedColumns: ["id"]
          },
        ]
      }
      overlay_widget_templates: {
        Row: {
          created_at: string
          description: string
          extra_css: string
          fields: Json
          html: string
          id: string
          is_published: boolean
          js: string
          name: string
          slug: string
          sort_order: number
          tags: string[]
          updated_at: string
        }
        Insert: {
          created_at?: string
          description?: string
          extra_css?: string
          fields?: Json
          html?: string
          id?: string
          is_published?: boolean
          js?: string
          name: string
          slug: string
          sort_order?: number
          tags?: string[]
          updated_at?: string
        }
        Update: {
          created_at?: string
          description?: string
          extra_css?: string
          fields?: Json
          html?: string
          id?: string
          is_published?: boolean
          js?: string
          name?: string
          slug?: string
          sort_order?: number
          tags?: string[]
          updated_at?: string
        }
        Relationships: []
      }
      overlay_widgets: {
        Row: {
          created_at: string
          description: string
          extra_css: string
          fields: Json
          html: string
          id: string
          js: string
          name: string
          preview_url: string | null
          tags: string[]
          updated_at: string
          user_id: string
        }
        Insert: {
          created_at?: string
          description?: string
          extra_css?: string
          fields?: Json
          html?: string
          id?: string
          js?: string
          name: string
          preview_url?: string | null
          tags?: string[]
          updated_at?: string
          user_id: string
        }
        Update: {
          created_at?: string
          description?: string
          extra_css?: string
          fields?: Json
          html?: string
          id?: string
          js?: string
          name?: string
          preview_url?: string | null
          tags?: string[]
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      pending_clips: {
        Row: {
          broadcaster_id: string
          clip_id: string
          created_at: string
          error_message: string | null
          id: string
          last_checked_at: string | null
          max_retries: number
          next_retry_at: string
          retry_count: number
          status: string
        }
        Insert: {
          broadcaster_id: string
          clip_id: string
          created_at?: string
          error_message?: string | null
          id?: string
          last_checked_at?: string | null
          max_retries?: number
          next_retry_at?: string
          retry_count?: number
          status?: string
        }
        Update: {
          broadcaster_id?: string
          clip_id?: string
          created_at?: string
          error_message?: string | null
          id?: string
          last_checked_at?: string | null
          max_retries?: number
          next_retry_at?: string
          retry_count?: number
          status?: string
        }
        Relationships: [
          {
            foreignKeyName: "pending_clips_broadcaster_id_fkey"
            columns: ["broadcaster_id"]
            isOneToOne: false
            referencedRelation: "integrations_twitch"
            referencedColumns: ["twitch_user_id"]
          },
        ]
      }
      plans: {
        Row: {
          created_at: string
          id: string
          is_active: boolean
          limits: Json
          name: string
          product_id: string
          sort_order: number
          stripe_price_id: string | null
        }
        Insert: {
          created_at?: string
          id: string
          is_active?: boolean
          limits?: Json
          name: string
          product_id: string
          sort_order?: number
          stripe_price_id?: string | null
        }
        Update: {
          created_at?: string
          id?: string
          is_active?: boolean
          limits?: Json
          name?: string
          product_id?: string
          sort_order?: number
          stripe_price_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "plans_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
        ]
      }
      platform_events: {
        Row: {
          actor_user_id: string | null
          attempts: number
          created_at: string
          delivered_at: string | null
          discord_message_id: string | null
          event_type: string
          id: number
          last_error: string | null
          locked_until: string | null
          next_attempt_at: string
          payload: Json
          status: string
          subject_user_id: string | null
        }
        Insert: {
          actor_user_id?: string | null
          attempts?: number
          created_at?: string
          delivered_at?: string | null
          discord_message_id?: string | null
          event_type: string
          id?: never
          last_error?: string | null
          locked_until?: string | null
          next_attempt_at?: string
          payload?: Json
          status?: string
          subject_user_id?: string | null
        }
        Update: {
          actor_user_id?: string | null
          attempts?: number
          created_at?: string
          delivered_at?: string | null
          discord_message_id?: string | null
          event_type?: string
          id?: never
          last_error?: string | null
          locked_until?: string | null
          next_attempt_at?: string
          payload?: Json
          status?: string
          subject_user_id?: string | null
        }
        Relationships: []
      }
      plugin_sessions: {
        Row: {
          client_build: string | null
          created_at: string
          created_ip: unknown
          ended_at: string | null
          expires_at: string
          id: string
          instance_id: string
          node_id: string | null
          protocol_version: number
          revoked_at: string | null
          secret_ciphertext: string
          secret_iv: string
          secret_tag: string
          user_id: string
          wire_id: string
        }
        Insert: {
          client_build?: string | null
          created_at?: string
          created_ip?: unknown
          ended_at?: string | null
          expires_at?: string
          id?: string
          instance_id: string
          node_id?: string | null
          protocol_version: number
          revoked_at?: string | null
          secret_ciphertext: string
          secret_iv: string
          secret_tag: string
          user_id: string
          wire_id: string
        }
        Update: {
          client_build?: string | null
          created_at?: string
          created_ip?: unknown
          ended_at?: string | null
          expires_at?: string
          id?: string
          instance_id?: string
          node_id?: string | null
          protocol_version?: number
          revoked_at?: string | null
          secret_ciphertext?: string
          secret_iv?: string
          secret_tag?: string
          user_id?: string
          wire_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "plugin_sessions_instance_id_fkey"
            columns: ["instance_id"]
            isOneToOne: false
            referencedRelation: "obs_plugin_instances"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "plugin_sessions_node_id_fkey"
            columns: ["node_id"]
            isOneToOne: false
            referencedRelation: "ingest_nodes"
            referencedColumns: ["id"]
          },
        ]
      }
      products: {
        Row: {
          created_at: string
          description: string | null
          id: string
          name: string
        }
        Insert: {
          created_at?: string
          description?: string | null
          id: string
          name: string
        }
        Update: {
          created_at?: string
          description?: string | null
          id?: string
          name?: string
        }
        Relationships: []
      }
      proxmox_vm_alert_settings: {
        Row: {
          host: string
          rules: string[]
          updated_at: string
          updated_by: string | null
          vmid: number
        }
        Insert: {
          host: string
          rules?: string[]
          updated_at?: string
          updated_by?: string | null
          vmid: number
        }
        Update: {
          host?: string
          rules?: string[]
          updated_at?: string
          updated_by?: string | null
          vmid?: number
        }
        Relationships: []
      }
      quotes: {
        Row: {
          created_at: string
          game: string
          id: string
          number: number
          quoted_on: string
          text: string
          updated_at: string
          user_id: string
        }
        Insert: {
          created_at?: string
          game?: string
          id?: string
          number?: number
          quoted_on?: string
          text: string
          updated_at?: string
          user_id: string
        }
        Update: {
          created_at?: string
          game?: string
          id?: string
          number?: number
          quoted_on?: string
          text?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      reader_comment_posts: {
        Row: {
          content_id: string
          opened_at: string
          opened_by: string | null
        }
        Insert: {
          content_id: string
          opened_at?: string
          opened_by?: string | null
        }
        Update: {
          content_id?: string
          opened_at?: string
          opened_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "reader_comment_posts_content_id_fkey"
            columns: ["content_id"]
            isOneToOne: true
            referencedRelation: "cms_content"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "reader_comment_posts_opened_by_fkey"
            columns: ["opened_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      reader_comment_reports: {
        Row: {
          comment_id: string
          created_at: string
          handled_at: string | null
          user_id: string
        }
        Insert: {
          comment_id: string
          created_at?: string
          handled_at?: string | null
          user_id: string
        }
        Update: {
          comment_id?: string
          created_at?: string
          handled_at?: string | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "reader_comment_reports_comment_id_fkey"
            columns: ["comment_id"]
            isOneToOne: false
            referencedRelation: "reader_comments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "reader_comment_reports_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "reader_commenters"
            referencedColumns: ["user_id"]
          },
        ]
      }
      reader_commenters: {
        Row: {
          blocked_at: string | null
          blocked_by: string | null
          recent_posts: string[]
          trusted_at: string | null
          user_id: string
        }
        Insert: {
          blocked_at?: string | null
          blocked_by?: string | null
          recent_posts?: string[]
          trusted_at?: string | null
          user_id: string
        }
        Update: {
          blocked_at?: string | null
          blocked_by?: string | null
          recent_posts?: string[]
          trusted_at?: string | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "reader_commenters_blocked_by_fkey"
            columns: ["blocked_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "reader_commenters_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: true
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      reader_comments: {
        Row: {
          body: string
          content_id: string
          created_at: string
          id: string
          moderated_at: string | null
          moderated_by: string | null
          status: string
          user_id: string
        }
        Insert: {
          body: string
          content_id: string
          created_at?: string
          id: string
          moderated_at?: string | null
          moderated_by?: string | null
          status: string
          user_id: string
        }
        Update: {
          body?: string
          content_id?: string
          created_at?: string
          id?: string
          moderated_at?: string | null
          moderated_by?: string | null
          status?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "reader_comments_content_id_fkey"
            columns: ["content_id"]
            isOneToOne: false
            referencedRelation: "cms_content"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "reader_comments_moderated_by_fkey"
            columns: ["moderated_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "reader_comments_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "reader_commenters"
            referencedColumns: ["user_id"]
          },
        ]
      }
      reported_plans: {
        Row: {
          plan_id: string
          product_id: string
          user_id: string
        }
        Insert: {
          plan_id: string
          product_id: string
          user_id: string
        }
        Update: {
          plan_id?: string
          product_id?: string
          user_id?: string
        }
        Relationships: []
      }
      setup_blocker_responses: {
        Row: {
          answer: string | null
          answered_at: string | null
          created_at: string
          details: string | null
          dismiss_count: number
          last_dismissed_at: string | null
          updated_at: string
          user_id: string
        }
        Insert: {
          answer?: string | null
          answered_at?: string | null
          created_at?: string
          details?: string | null
          dismiss_count?: number
          last_dismissed_at?: string | null
          updated_at?: string
          user_id: string
        }
        Update: {
          answer?: string | null
          answered_at?: string | null
          created_at?: string
          details?: string | null
          dismiss_count?: number
          last_dismissed_at?: string | null
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "setup_blocker_responses_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: true
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      shared_workflows: {
        Row: {
          content: Json | null
          created_at: string
          description: string | null
          id: string
          name: string | null
          pending_content: Json | null
          pending_description: string | null
          pending_name: string | null
          pending_version: number | null
          published_at: string | null
          review_note: string | null
          reviewed_at: string | null
          show_maker: boolean
          slug: string | null
          submission_id: string | null
          submitted_at: string | null
          updated_at: string
          user_id: string
          version: number | null
          workflow_id: string
        }
        Insert: {
          content?: Json | null
          created_at?: string
          description?: string | null
          id?: string
          name?: string | null
          pending_content?: Json | null
          pending_description?: string | null
          pending_name?: string | null
          pending_version?: number | null
          published_at?: string | null
          review_note?: string | null
          reviewed_at?: string | null
          show_maker?: boolean
          slug?: string | null
          submission_id?: string | null
          submitted_at?: string | null
          updated_at?: string
          user_id: string
          version?: number | null
          workflow_id: string
        }
        Update: {
          content?: Json | null
          created_at?: string
          description?: string | null
          id?: string
          name?: string | null
          pending_content?: Json | null
          pending_description?: string | null
          pending_name?: string | null
          pending_version?: number | null
          published_at?: string | null
          review_note?: string | null
          reviewed_at?: string | null
          show_maker?: boolean
          slug?: string | null
          submission_id?: string | null
          submitted_at?: string | null
          updated_at?: string
          user_id?: string
          version?: number | null
          workflow_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "shared_workflows_workflow_id_fkey"
            columns: ["workflow_id"]
            isOneToOne: true
            referencedRelation: "workflows"
            referencedColumns: ["id"]
          },
        ]
      }
      social_channel_days: {
        Row: {
          avg_view_duration_seconds: number | null
          channel_id: string
          comments: number | null
          day: string
          followers_gained: number | null
          followers_lost: number | null
          likes: number | null
          platform: string
          shares: number | null
          synced_at: string
          views: number | null
          watch_minutes: number | null
        }
        Insert: {
          avg_view_duration_seconds?: number | null
          channel_id: string
          comments?: number | null
          day: string
          followers_gained?: number | null
          followers_lost?: number | null
          likes?: number | null
          platform: string
          shares?: number | null
          synced_at?: string
          views?: number | null
          watch_minutes?: number | null
        }
        Update: {
          avg_view_duration_seconds?: number | null
          channel_id?: string
          comments?: number | null
          day?: string
          followers_gained?: number | null
          followers_lost?: number | null
          likes?: number | null
          platform?: string
          shares?: number | null
          synced_at?: string
          views?: number | null
          watch_minutes?: number | null
        }
        Relationships: []
      }
      social_channel_snapshots: {
        Row: {
          channel_id: string
          channel_name: string
          day: string
          followers: number | null
          platform: string
          post_count: number | null
          synced_at: string
          total_views: number | null
        }
        Insert: {
          channel_id: string
          channel_name: string
          day: string
          followers?: number | null
          platform: string
          post_count?: number | null
          synced_at?: string
          total_views?: number | null
        }
        Update: {
          channel_id?: string
          channel_name?: string
          day?: string
          followers?: number | null
          platform?: string
          post_count?: number | null
          synced_at?: string
          total_views?: number | null
        }
        Relationships: []
      }
      social_post_snapshots: {
        Row: {
          comments: number | null
          day: string
          likes: number | null
          platform: string
          post_id: string
          shares: number | null
          synced_at: string
          views: number | null
        }
        Insert: {
          comments?: number | null
          day: string
          likes?: number | null
          platform: string
          post_id: string
          shares?: number | null
          synced_at?: string
          views?: number | null
        }
        Update: {
          comments?: number | null
          day?: string
          likes?: number | null
          platform?: string
          post_id?: string
          shares?: number | null
          synced_at?: string
          views?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "social_post_snapshots_post_fkey"
            columns: ["platform", "post_id"]
            isOneToOne: false
            referencedRelation: "social_posts"
            referencedColumns: ["platform", "post_id"]
          },
        ]
      }
      social_posts: {
        Row: {
          channel_id: string
          duration_seconds: number | null
          platform: string
          post_id: string
          published_at: string | null
          synced_at: string
          title: string
          url: string
        }
        Insert: {
          channel_id: string
          duration_seconds?: number | null
          platform: string
          post_id: string
          published_at?: string | null
          synced_at?: string
          title?: string
          url: string
        }
        Update: {
          channel_id?: string
          duration_seconds?: number | null
          platform?: string
          post_id?: string
          published_at?: string | null
          synced_at?: string
          title?: string
          url?: string
        }
        Relationships: []
      }
      social_traffic_days: {
        Row: {
          channel_id: string
          day: string
          platform: string
          source: string
          synced_at: string
          views: number
          watch_minutes: number | null
        }
        Insert: {
          channel_id: string
          day: string
          platform: string
          source: string
          synced_at?: string
          views?: number
          watch_minutes?: number | null
        }
        Update: {
          channel_id?: string
          day?: string
          platform?: string
          source?: string
          synced_at?: string
          views?: number
          watch_minutes?: number | null
        }
        Relationships: []
      }
      stream_events: {
        Row: {
          broadcaster_id: string
          created_at: string
          event_data: Json
          event_type: string
          id: string
          metadata: Json | null
          offset_seconds: number
          provider: string
          status: string
          stream_id: string
          updated_at: string
        }
        Insert: {
          broadcaster_id: string
          created_at?: string
          event_data?: Json
          event_type: string
          id?: string
          metadata?: Json | null
          offset_seconds?: number
          provider: string
          status?: string
          stream_id: string
          updated_at?: string
        }
        Update: {
          broadcaster_id?: string
          created_at?: string
          event_data?: Json
          event_type?: string
          id?: string
          metadata?: Json | null
          offset_seconds?: number
          provider?: string
          status?: string
          stream_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "stream_events_broadcaster_id_fkey"
            columns: ["broadcaster_id"]
            isOneToOne: false
            referencedRelation: "integrations_twitch"
            referencedColumns: ["twitch_user_id"]
          },
          {
            foreignKeyName: "stream_events_stream_id_broadcaster_id_fkey"
            columns: ["stream_id", "broadcaster_id"]
            isOneToOne: false
            referencedRelation: "vods"
            referencedColumns: ["stream_id", "broadcaster_id"]
          },
        ]
      }
      stream_labels: {
        Row: {
          broadcaster_id: string
          latest_cheer: Json | null
          latest_follower: Json | null
          latest_gift: Json | null
          latest_hype_train: Json | null
          latest_new_subscriber: Json | null
          latest_raid: Json | null
          latest_redemption: Json | null
          latest_resubscriber: Json | null
          latest_shoutout: Json | null
          latest_subscriber: Json | null
          updated_at: string
        }
        Insert: {
          broadcaster_id: string
          latest_cheer?: Json | null
          latest_follower?: Json | null
          latest_gift?: Json | null
          latest_hype_train?: Json | null
          latest_new_subscriber?: Json | null
          latest_raid?: Json | null
          latest_redemption?: Json | null
          latest_resubscriber?: Json | null
          latest_shoutout?: Json | null
          latest_subscriber?: Json | null
          updated_at?: string
        }
        Update: {
          broadcaster_id?: string
          latest_cheer?: Json | null
          latest_follower?: Json | null
          latest_gift?: Json | null
          latest_hype_train?: Json | null
          latest_new_subscriber?: Json | null
          latest_raid?: Json | null
          latest_redemption?: Json | null
          latest_resubscriber?: Json | null
          latest_shoutout?: Json | null
          latest_subscriber?: Json | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "stream_labels_broadcaster_id_fkey"
            columns: ["broadcaster_id"]
            isOneToOne: true
            referencedRelation: "integrations_twitch"
            referencedColumns: ["twitch_user_id"]
          },
        ]
      }
      stream_viewer_counts: {
        Row: {
          broadcaster_id: string
          created_at: string
          game_id: string | null
          game_name: string | null
          id: string
          offset_seconds: number
          recorded_at: string
          stream_id: string
          title: string | null
          viewer_count: number
        }
        Insert: {
          broadcaster_id: string
          created_at?: string
          game_id?: string | null
          game_name?: string | null
          id?: string
          offset_seconds: number
          recorded_at?: string
          stream_id: string
          title?: string | null
          viewer_count: number
        }
        Update: {
          broadcaster_id?: string
          created_at?: string
          game_id?: string | null
          game_name?: string | null
          id?: string
          offset_seconds?: number
          recorded_at?: string
          stream_id?: string
          title?: string | null
          viewer_count?: number
        }
        Relationships: [
          {
            foreignKeyName: "stream_viewer_counts_broadcaster_id_fkey"
            columns: ["broadcaster_id"]
            isOneToOne: false
            referencedRelation: "integrations_twitch"
            referencedColumns: ["twitch_user_id"]
          },
          {
            foreignKeyName: "stream_viewer_counts_stream_id_fkey"
            columns: ["stream_id"]
            isOneToOne: false
            referencedRelation: "vods"
            referencedColumns: ["stream_id"]
          },
        ]
      }
      system_events: {
        Row: {
          broadcaster_id: string | null
          created_at: string
          error_message: string | null
          event_data: Json
          event_type: string
          id: string
          metadata: Json | null
          provider: string
          status: string
          updated_at: string
        }
        Insert: {
          broadcaster_id?: string | null
          created_at?: string
          error_message?: string | null
          event_data?: Json
          event_type: string
          id?: string
          metadata?: Json | null
          provider: string
          status?: string
          updated_at?: string
        }
        Update: {
          broadcaster_id?: string | null
          created_at?: string
          error_message?: string | null
          event_data?: Json
          event_type?: string
          id?: string
          metadata?: Json | null
          provider?: string
          status?: string
          updated_at?: string
        }
        Relationships: []
      }
      testimonials: {
        Row: {
          active: boolean
          content: string
          created_at: string
          href: string
          id: string
          profile_img: string
          user_id: string | null
          username: string
        }
        Insert: {
          active?: boolean
          content: string
          created_at?: string
          href: string
          id?: string
          profile_img: string
          user_id?: string | null
          username: string
        }
        Update: {
          active?: boolean
          content?: string
          created_at?: string
          href?: string
          id?: string
          profile_img?: string
          user_id?: string | null
          username?: string
        }
        Relationships: []
      }
      twitch_app_token: {
        Row: {
          access_token_ciphertext: string | null
          access_token_iv: string | null
          access_token_tag: string | null
          created_at: string
          expires_in: number
          id: string
          singleton: string
          updated_at: string
        }
        Insert: {
          access_token_ciphertext?: string | null
          access_token_iv?: string | null
          access_token_tag?: string | null
          created_at?: string
          expires_in: number
          id?: string
          singleton?: string
          updated_at?: string
        }
        Update: {
          access_token_ciphertext?: string | null
          access_token_iv?: string | null
          access_token_tag?: string | null
          created_at?: string
          expires_in?: number
          id?: string
          singleton?: string
          updated_at?: string
        }
        Relationships: []
      }
      twitch_asset_cache: {
        Row: {
          cache_key: string
          expires_at: string
          payload: Json
          updated_at: string
        }
        Insert: {
          cache_key: string
          expires_at: string
          payload: Json
          updated_at?: string
        }
        Update: {
          cache_key?: string
          expires_at?: string
          payload?: Json
          updated_at?: string
        }
        Relationships: []
      }
      twitch_clip_syncs: {
        Row: {
          clip_count: number
          created_at: string | null
          id: string
          last_error: string | null
          last_sync: string
          sync_status: Database["public"]["Enums"]["clip_sync_status"]
          updated_at: string | null
          user_id: string
        }
        Insert: {
          clip_count: number
          created_at?: string | null
          id?: string
          last_error?: string | null
          last_sync: string
          sync_status: Database["public"]["Enums"]["clip_sync_status"]
          updated_at?: string | null
          user_id: string
        }
        Update: {
          clip_count?: number
          created_at?: string | null
          id?: string
          last_error?: string | null
          last_sync?: string
          sync_status?: Database["public"]["Enums"]["clip_sync_status"]
          updated_at?: string | null
          user_id?: string
        }
        Relationships: []
      }
      twitch_disconnects: {
        Row: {
          created_at: string
          deletion_due_at: string | null
          disconnected_at: string
          notified_at: string | null
          user_id: string
        }
        Insert: {
          created_at?: string
          deletion_due_at?: string | null
          disconnected_at: string
          notified_at?: string | null
          user_id: string
        }
        Update: {
          created_at?: string
          deletion_due_at?: string | null
          disconnected_at?: string
          notified_at?: string | null
          user_id?: string
        }
        Relationships: []
      }
      twitch_event_messages: {
        Row: {
          message_id: string
          received_at: string
        }
        Insert: {
          message_id: string
          received_at?: string
        }
        Update: {
          message_id?: string
          received_at?: string
        }
        Relationships: []
      }
      user_asset_folders: {
        Row: {
          created_at: string
          id: string
          name: string
          parent_folder_id: string | null
          user_id: string
        }
        Insert: {
          created_at?: string
          id?: string
          name: string
          parent_folder_id?: string | null
          user_id: string
        }
        Update: {
          created_at?: string
          id?: string
          name?: string
          parent_folder_id?: string | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "user_asset_folders_parent_folder_id_user_id_fkey"
            columns: ["parent_folder_id", "user_id"]
            isOneToOne: false
            referencedRelation: "user_asset_folders"
            referencedColumns: ["id", "user_id"]
          },
        ]
      }
      user_assets: {
        Row: {
          created_at: string
          file_name: string
          folder_id: string | null
          id: string
          key: string
          kind: string
          mime_type: string
          size_bytes: number
          status: string
          user_id: string
        }
        Insert: {
          created_at?: string
          file_name: string
          folder_id?: string | null
          id?: string
          key: string
          kind: string
          mime_type: string
          size_bytes?: number
          status?: string
          user_id: string
        }
        Update: {
          created_at?: string
          file_name?: string
          folder_id?: string | null
          id?: string
          key?: string
          kind?: string
          mime_type?: string
          size_bytes?: number
          status?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "user_assets_folder_id_user_id_fkey"
            columns: ["folder_id", "user_id"]
            isOneToOne: false
            referencedRelation: "user_asset_folders"
            referencedColumns: ["id", "user_id"]
          },
        ]
      }
      user_preferences: {
        Row: {
          created_at: string | null
          discord_live_notifications: boolean
          discord_live_role: boolean
          id: string
          memes_enabled: boolean
          onboarding_completed: boolean
          show_clips_publicly: boolean
          show_stream_stats: boolean
          sync_clips_on_end: boolean
          theme: Database["public"]["Enums"]["theme_type"] | null
          updated_at: string | null
          user_id: string
        }
        Insert: {
          created_at?: string | null
          discord_live_notifications?: boolean
          discord_live_role?: boolean
          id?: string
          memes_enabled?: boolean
          onboarding_completed?: boolean
          show_clips_publicly?: boolean
          show_stream_stats?: boolean
          sync_clips_on_end?: boolean
          theme?: Database["public"]["Enums"]["theme_type"] | null
          updated_at?: string | null
          user_id: string
        }
        Update: {
          created_at?: string | null
          discord_live_notifications?: boolean
          discord_live_role?: boolean
          id?: string
          memes_enabled?: boolean
          onboarding_completed?: boolean
          show_clips_publicly?: boolean
          show_stream_stats?: boolean
          sync_clips_on_end?: boolean
          theme?: Database["public"]["Enums"]["theme_type"] | null
          updated_at?: string | null
          user_id?: string
        }
        Relationships: []
      }
      user_roles: {
        Row: {
          created_at: string
          id: string
          role: string
          user_id: string
        }
        Insert: {
          created_at?: string
          id?: string
          role?: string
          user_id: string
        }
        Update: {
          created_at?: string
          id?: string
          role?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "user_roles_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      user_state_definitions: {
        Row: {
          allow_negative: boolean
          key: string
          reset_grace_seconds: number
          reset_policy: string
          reset_value: Json
          updated_at: string
          user_id: string
        }
        Insert: {
          allow_negative?: boolean
          key: string
          reset_grace_seconds?: number
          reset_policy?: string
          reset_value?: Json
          updated_at?: string
          user_id: string
        }
        Update: {
          allow_negative?: boolean
          key?: string
          reset_grace_seconds?: number
          reset_policy?: string
          reset_value?: Json
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      user_state_op_log: {
        Row: {
          created_at: string
          op_id: string
          user_id: string
        }
        Insert: {
          created_at?: string
          op_id: string
          user_id: string
        }
        Update: {
          created_at?: string
          op_id?: string
          user_id?: string
        }
        Relationships: []
      }
      user_states: {
        Row: {
          key: string
          updated_at: string
          user_id: string
          value: Json
        }
        Insert: {
          key: string
          updated_at?: string
          user_id: string
          value: Json
        }
        Update: {
          key?: string
          updated_at?: string
          user_id?: string
          value?: Json
        }
        Relationships: []
      }
      user_storage_usage: {
        Row: {
          updated_at: string
          used_bytes: number
          user_id: string
        }
        Insert: {
          updated_at?: string
          used_bytes?: number
          user_id: string
        }
        Update: {
          updated_at?: string
          used_bytes?: number
          user_id?: string
        }
        Relationships: []
      }
      user_subscriptions: {
        Row: {
          created_at: string
          current_period_end: string | null
          grant_note: string | null
          granted_by: string | null
          id: string
          plan_id: string
          status: string
          stripe_customer_id: string | null
          stripe_subscription_id: string | null
          updated_at: string
          user_id: string
        }
        Insert: {
          created_at?: string
          current_period_end?: string | null
          grant_note?: string | null
          granted_by?: string | null
          id?: string
          plan_id: string
          status?: string
          stripe_customer_id?: string | null
          stripe_subscription_id?: string | null
          updated_at?: string
          user_id: string
        }
        Update: {
          created_at?: string
          current_period_end?: string | null
          grant_note?: string | null
          granted_by?: string | null
          id?: string
          plan_id?: string
          status?: string
          stripe_customer_id?: string | null
          stripe_subscription_id?: string | null
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "user_subscriptions_plan_id_fkey"
            columns: ["plan_id"]
            isOneToOne: false
            referencedRelation: "plans"
            referencedColumns: ["id"]
          },
        ]
      }
      users: {
        Row: {
          avatar_url: string | null
          created_at: string
          email: string | null
          id: string
          name: string
          role: string
          updated_at: string
        }
        Insert: {
          avatar_url?: string | null
          created_at?: string
          email?: string | null
          id: string
          name: string
          role?: string
          updated_at?: string
        }
        Update: {
          avatar_url?: string | null
          created_at?: string
          email?: string | null
          id?: string
          name?: string
          role?: string
          updated_at?: string
        }
        Relationships: []
      }
      viewer_queue_entries: {
        Row: {
          created_at: string
          discord_told_round: number | null
          discord_user_id: string | null
          game_name: string | null
          games_played: number
          guild_id: string | null
          id: string
          is_subscriber: boolean
          joined_at: string | null
          moved_up_at: string | null
          name: string
          playing_round: number | null
          twitch_user_id: string | null
          user_id: string
        }
        Insert: {
          created_at?: string
          discord_told_round?: number | null
          discord_user_id?: string | null
          game_name?: string | null
          games_played?: number
          guild_id?: string | null
          id?: string
          is_subscriber?: boolean
          joined_at?: string | null
          moved_up_at?: string | null
          name: string
          playing_round?: number | null
          twitch_user_id?: string | null
          user_id: string
        }
        Update: {
          created_at?: string
          discord_told_round?: number | null
          discord_user_id?: string | null
          game_name?: string | null
          games_played?: number
          guild_id?: string | null
          id?: string
          is_subscriber?: boolean
          joined_at?: string | null
          moved_up_at?: string | null
          name?: string
          playing_round?: number | null
          twitch_user_id?: string | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "viewer_queue_entries_guild_id_fkey"
            columns: ["guild_id"]
            isOneToOne: false
            referencedRelation: "discord_servers"
            referencedColumns: ["guild_id"]
          },
          {
            foreignKeyName: "viewer_queue_entries_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "viewer_queues"
            referencedColumns: ["user_id"]
          },
        ]
      }
      viewer_queues: {
        Row: {
          announced_round: number
          ask_game_name: boolean
          created_at: string
          is_open: boolean
          max_waiting: number
          new_first: boolean
          opened_at: string | null
          players_per_game: number
          round: number
          round_at: string | null
          round_key: string | null
          subs_first: boolean
          turn_text: string
          updated_at: string
          user_id: string
        }
        Insert: {
          announced_round?: number
          ask_game_name?: boolean
          created_at?: string
          is_open?: boolean
          max_waiting?: number
          new_first?: boolean
          opened_at?: string | null
          players_per_game?: number
          round?: number
          round_at?: string | null
          round_key?: string | null
          subs_first?: boolean
          turn_text?: string
          updated_at?: string
          user_id: string
        }
        Update: {
          announced_round?: number
          ask_game_name?: boolean
          created_at?: string
          is_open?: boolean
          max_waiting?: number
          new_first?: boolean
          opened_at?: string | null
          players_per_game?: number
          round?: number
          round_at?: string | null
          round_key?: string | null
          subs_first?: boolean
          turn_text?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      viewer_state_definitions: {
        Row: {
          allow_negative: boolean
          created_at: string
          default_value: Json
          key: string
          label: string
          reset_grace_seconds: number
          reset_policy: string
          updated_at: string
          user_id: string
          value_type: string
        }
        Insert: {
          allow_negative?: boolean
          created_at?: string
          default_value?: Json
          key: string
          label?: string
          reset_grace_seconds?: number
          reset_policy?: string
          updated_at?: string
          user_id: string
          value_type?: string
        }
        Update: {
          allow_negative?: boolean
          created_at?: string
          default_value?: Json
          key?: string
          label?: string
          reset_grace_seconds?: number
          reset_policy?: string
          updated_at?: string
          user_id?: string
          value_type?: string
        }
        Relationships: []
      }
      viewer_states: {
        Row: {
          key: string
          num_value: number | null
          updated_at: string
          user_id: string
          value: Json
          viewer_id: string
          viewer_name: string | null
        }
        Insert: {
          key: string
          num_value?: number | null
          updated_at?: string
          user_id: string
          value: Json
          viewer_id: string
          viewer_name?: string | null
        }
        Update: {
          key?: string
          num_value?: number | null
          updated_at?: string
          user_id?: string
          value?: Json
          viewer_id?: string
          viewer_name?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "viewer_states_user_id_key_fkey"
            columns: ["user_id", "key"]
            isOneToOne: false
            referencedRelation: "viewer_state_definitions"
            referencedColumns: ["user_id", "key"]
          },
        ]
      }
      vods: {
        Row: {
          broadcaster_id: string
          created_at: string
          id: string
          started_at: string | null
          stream_id: string | null
          video_id: string | null
        }
        Insert: {
          broadcaster_id: string
          created_at?: string
          id?: string
          started_at?: string | null
          stream_id?: string | null
          video_id?: string | null
        }
        Update: {
          broadcaster_id?: string
          created_at?: string
          id?: string
          started_at?: string | null
          stream_id?: string | null
          video_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "vods_broadcaster_id_fkey"
            columns: ["broadcaster_id"]
            isOneToOne: false
            referencedRelation: "integrations_twitch"
            referencedColumns: ["twitch_user_id"]
          },
        ]
      }
      workflow_plan_limits: {
        Row: {
          allowed_step_types: string[] | null
          history_retention_days: number
          id: string
          max_runs_per_minute: number
          max_steps_per_workflow: number
          max_workflows: number
          plan_id: string | null
          updated_at: string
        }
        Insert: {
          allowed_step_types?: string[] | null
          history_retention_days: number
          id: string
          max_runs_per_minute: number
          max_steps_per_workflow: number
          max_workflows: number
          plan_id?: string | null
          updated_at?: string
        }
        Update: {
          allowed_step_types?: string[] | null
          history_retention_days?: number
          id?: string
          max_runs_per_minute?: number
          max_steps_per_workflow?: number
          max_workflows?: number
          plan_id?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "workflow_plan_limits_plan_id_fkey"
            columns: ["plan_id"]
            isOneToOne: true
            referencedRelation: "plans"
            referencedColumns: ["id"]
          },
        ]
      }
      workflow_resource_refs: {
        Row: {
          kind: string
          ref_id: string
          workflow_id: string
        }
        Insert: {
          kind: string
          ref_id: string
          workflow_id: string
        }
        Update: {
          kind?: string
          ref_id?: string
          workflow_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "workflow_resource_refs_workflow_id_fkey"
            columns: ["workflow_id"]
            isOneToOne: false
            referencedRelation: "workflows"
            referencedColumns: ["id"]
          },
        ]
      }
      workflow_revisions: {
        Row: {
          created_at: string
          definition: Json
          schema_version: number
          version: number
          workflow_id: string
        }
        Insert: {
          created_at?: string
          definition: Json
          schema_version?: number
          version: number
          workflow_id: string
        }
        Update: {
          created_at?: string
          definition?: Json
          schema_version?: number
          version?: number
          workflow_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "workflow_revisions_workflow_id_fkey"
            columns: ["workflow_id"]
            isOneToOne: false
            referencedRelation: "workflows"
            referencedColumns: ["id"]
          },
        ]
      }
      workflow_run_steps: {
        Row: {
          at: string
          detail: Json | null
          id: number
          message: string | null
          node_id: string
          outcome: string
          run_id: string
          seq: number
          step_type: string
        }
        Insert: {
          at?: string
          detail?: Json | null
          id?: never
          message?: string | null
          node_id: string
          outcome: string
          run_id: string
          seq: number
          step_type: string
        }
        Update: {
          at?: string
          detail?: Json | null
          id?: never
          message?: string | null
          node_id?: string
          outcome?: string
          run_id?: string
          seq?: number
          step_type?: string
        }
        Relationships: [
          {
            foreignKeyName: "workflow_run_steps_run_id_fkey"
            columns: ["run_id"]
            isOneToOne: false
            referencedRelation: "workflow_runs"
            referencedColumns: ["id"]
          },
        ]
      }
      workflow_runs: {
        Row: {
          chain_depth: number
          error: string | null
          finished_at: string | null
          id: string
          is_test: boolean
          started_at: string
          status: string
          trigger_event: Json
          user_id: string
          version: number
          workflow_id: string
        }
        Insert: {
          chain_depth?: number
          error?: string | null
          finished_at?: string | null
          id: string
          is_test?: boolean
          started_at?: string
          status?: string
          trigger_event: Json
          user_id: string
          version: number
          workflow_id: string
        }
        Update: {
          chain_depth?: number
          error?: string | null
          finished_at?: string | null
          id?: string
          is_test?: boolean
          started_at?: string
          status?: string
          trigger_event?: Json
          user_id?: string
          version?: number
          workflow_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "workflow_runs_workflow_id_fkey"
            columns: ["workflow_id"]
            isOneToOne: false
            referencedRelation: "workflows"
            referencedColumns: ["id"]
          },
        ]
      }
      workflow_templates: {
        Row: {
          created_at: string
          definition: Json
          description: string
          icon: string
          id: string
          is_public: boolean
          name: string
          slug: string
          sort_order: number
          updated_at: string
        }
        Insert: {
          created_at?: string
          definition: Json
          description?: string
          icon?: string
          id?: string
          is_public?: boolean
          name: string
          slug: string
          sort_order?: number
          updated_at?: string
        }
        Update: {
          created_at?: string
          definition?: Json
          description?: string
          icon?: string
          id?: string
          is_public?: boolean
          name?: string
          slug?: string
          sort_order?: number
          updated_at?: string
        }
        Relationships: []
      }
      workflow_triggers: {
        Row: {
          config: Json
          event_type: string
          listens_to: string[]
          provider: string
          trigger_type: string
          updated_at: string
          user_id: string
          workflow_id: string
        }
        Insert: {
          config?: Json
          event_type: string
          listens_to?: string[]
          provider: string
          trigger_type: string
          updated_at?: string
          user_id: string
          workflow_id: string
        }
        Update: {
          config?: Json
          event_type?: string
          listens_to?: string[]
          provider?: string
          trigger_type?: string
          updated_at?: string
          user_id?: string
          workflow_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "workflow_triggers_workflow_id_fkey"
            columns: ["workflow_id"]
            isOneToOne: true
            referencedRelation: "workflows"
            referencedColumns: ["id"]
          },
        ]
      }
      workflow_waits: {
        Row: {
          consumed_at: string | null
          created_at: string
          expires_at: string
          id: string
          match: Json
          node_id: string
          run_id: string
          topic: string
          user_id: string
        }
        Insert: {
          consumed_at?: string | null
          created_at?: string
          expires_at: string
          id?: string
          match?: Json
          node_id: string
          run_id: string
          topic: string
          user_id: string
        }
        Update: {
          consumed_at?: string | null
          created_at?: string
          expires_at?: string
          id?: string
          match?: Json
          node_id?: string
          run_id?: string
          topic?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "workflow_waits_run_id_fkey"
            columns: ["run_id"]
            isOneToOne: false
            referencedRelation: "workflow_runs"
            referencedColumns: ["id"]
          },
        ]
      }
      workflows: {
        Row: {
          created_at: string
          current_version: number | null
          enabled: boolean
          id: string
          name: string
          off_reason: string | null
          ready_made: string | null
          ready_made_steps: string[] | null
          template_id: string | null
          updated_at: string
          user_id: string
        }
        Insert: {
          created_at?: string
          current_version?: number | null
          enabled?: boolean
          id?: string
          name: string
          off_reason?: string | null
          ready_made?: string | null
          ready_made_steps?: string[] | null
          template_id?: string | null
          updated_at?: string
          user_id: string
        }
        Update: {
          created_at?: string
          current_version?: number | null
          enabled?: boolean
          id?: string
          name?: string
          off_reason?: string | null
          ready_made?: string | null
          ready_made_steps?: string[] | null
          template_id?: string | null
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "workflows_current_revision_fkey"
            columns: ["id", "current_version"]
            isOneToOne: false
            referencedRelation: "workflow_revisions"
            referencedColumns: ["workflow_id", "version"]
          },
          {
            foreignKeyName: "workflows_template_id_fkey"
            columns: ["template_id"]
            isOneToOne: false
            referencedRelation: "workflow_templates"
            referencedColumns: ["id"]
          },
        ]
      }
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      account_has_plan: { Args: { p_user_id: string }; Returns: boolean }
      account_last_activity: { Args: { p_user_id: string }; Returns: string }
      active_discord_servers: {
        Args: { p_feature?: string }
        Returns: {
          access_lost_at: string | null
          added_at: string
          added_by_discord_user_id: string | null
          created_at: string
          ended_at: string | null
          guild_id: string
          icon_hash: string | null
          name: string
          removed_at: string | null
          updated_at: string
          user_id: string
        }[]
        SetofOptions: {
          from: "*"
          to: "discord_servers"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      add_discord_activity: {
        Args: { p_at: string; p_batch_id: string; p_servers: Json }
        Returns: boolean
      }
      add_discord_history: {
        Args: {
          p_channel_id: string
          p_guild_id: string
          p_quarters: Json
          p_under_id: string
        }
        Returns: boolean
      }
      admin_find_users: {
        Args: { p_filter?: string; p_search?: string }
        Returns: {
          avatar_url: string | null
          created_at: string
          email: string | null
          id: string
          name: string
          role: string
          updated_at: string
        }[]
        SetofOptions: {
          from: "*"
          to: "users"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      admin_query_stats: {
        Args: { limit_count?: number }
        Returns: {
          calls: number
          mean_exec_ms: number
          query: string
          rows_returned: number
          total_exec_ms: number
        }[]
      }
      admin_remove_discord_sign_in: {
        Args: { p_user_id: string }
        Returns: string
      }
      admin_revoke_user_sessions: {
        Args: { p_user_id: string }
        Returns: number
      }
      alert_worker_tick_persist: {
        Args: {
          p_events: Json
          p_lock_name: string
          p_owner: string
          p_states: Json
        }
        Returns: undefined
      }
      alert_worker_tick_snapshot: {
        Args: {
          p_env: string
          p_lock_name: string
          p_lock_ttl_seconds: number
          p_owner: string
        }
        Returns: Json
      }
      anonymise_discord_tickets: {
        Args: { p_discord_user_ids: string[] }
        Returns: undefined
      }
      apply_overlay_item_live_op: {
        Args: {
          p_change_id?: string
          p_item_id: string
          p_ms?: number
          p_op: string
          p_text?: string
          p_user_id: string
        }
        Returns: Json
      }
      apply_user_state_op: {
        Args: {
          p_key: string
          p_op: string
          p_op_id?: string
          p_user_id: string
          p_value?: Json
        }
        Returns: Json
      }
      apply_viewer_state_op: {
        Args: {
          p_key: string
          p_op: string
          p_op_id?: string
          p_user_id: string
          p_value?: Json
          p_viewer_id: string
          p_viewer_name?: string
        }
        Returns: Json
      }
      approve_shared_workflow: {
        Args: { p_id: string; p_slug: string; p_submission_id: string }
        Returns: string
      }
      approve_widget_library_entry: {
        Args: { p_entry_id: string; p_review_hash: string }
        Returns: boolean
      }
      archive_ticket_message: {
        Args: {
          p_by_staff: boolean
          p_counts: boolean
          p_message: Json
          p_ticket_id: string
        }
        Returns: undefined
      }
      auto_switcher_legacy_config: {
        Args: {
          p_advanced_thresholds: Json
          p_mode: string
          p_scene_live_name: string
          p_scene_live_uuid: string
          p_sensitivity_preset: string
        }
        Returns: Json
      }
      banned_account_is_due: { Args: { p_user_id: string }; Returns: boolean }
      check_discord_server_cap: {
        Args: { p_guild_id: string; p_user_id: string }
        Returns: undefined
      }
      check_product_access: { Args: { p_product_id: string }; Returns: boolean }
      check_user_role:
        | { Args: { p_role: string }; Returns: boolean }
        | { Args: { p_role: string; p_user_id: string }; Returns: boolean }
      claim_discord_alert_posts: {
        Args: { p_limit?: number }
        Returns: {
          attempts: number
          broadcaster_id: string
          category: string | null
          channel_id: string
          claimed_at: string | null
          created_at: string
          ended_at: string | null
          first_tried_at: string
          guild_id: string
          id: string
          message_id: string | null
          next_attempt_at: string
          on_end: string
          started_at: string
          state: string
          stream_id: string
          target_id: string | null
          title: string | null
          updated_at: string
        }[]
        SetofOptions: {
          from: "*"
          to: "discord_alert_posts"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      claim_discord_clip_posts: {
        Args: { p_limit?: number }
        Returns: {
          attempts: number
          channel_id: string
          claimed_at: string | null
          created_at: string
          first_tried_at: string
          guild_id: string
          message_id: string | null
          next_attempt_at: string
          rule_id: string
          state: string
          twitch_clip_id: string
          updated_at: string
        }[]
        SetofOptions: {
          from: "*"
          to: "discord_clip_posts"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      claim_discord_message_schedules: {
        Args: { p_limit?: number }
        Returns: {
          attempts: number
          channel_id: string
          claimed_at: string | null
          created_at: string
          delete_previous: boolean
          enabled: boolean
          every_minutes: number | null
          first_tried_at: string | null
          guild_id: string
          id: string
          last_message_ids: string[]
          last_run_at: string | null
          message_id: string
          next_run_at: string
          timezone: string
          updated_at: string
        }[]
        SetofOptions: {
          from: "*"
          to: "discord_message_schedules"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      claim_discord_queue_cards: {
        Args: { p_limit?: number }
        Returns: {
          channel_id: string
          guild_id: string
          message_id: string
          user_id: string
        }[]
      }
      claim_discord_queue_turns: {
        Args: never
        Returns: {
          discord_user_id: string
          guild_id: string
          user_id: string
        }[]
      }
      claim_discord_recap_posts: {
        Args: { p_limit?: number }
        Returns: {
          attempts: number
          channel_id: string | null
          claimed_at: string | null
          created_at: string
          due_at: string
          first_tried_at: string | null
          guild_id: string
          message_id: string | null
          next_attempt_at: string
          state: string
          stream_id: string
          stream_ids: string[]
          updated_at: string
        }[]
        SetofOptions: {
          from: "*"
          to: "discord_recap_posts"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      claim_discord_role_grants: {
        Args: { p_limit?: number; p_per_server?: number }
        Returns: {
          already_had: boolean | null
          attempts: number
          changed_at: string
          claimed_at: string | null
          created_at: string
          discord_user_id: string | null
          expires_at: string | null
          give_before: string | null
          grant_days: number | null
          guild_id: string
          id: string
          next_attempt_at: string
          role_id: string
          rule_id: string | null
          source: string
          source_key: string
          state: string
          twitch_user_id: string | null
          updated_at: string
        }[]
        SetofOptions: {
          from: "*"
          to: "discord_role_grants"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      claim_discord_server_viewers: {
        Args: { p_limit?: number; p_per_server?: number }
        Returns: {
          discord_user_id: string
          guild_id: string
          twitch_login: string
          twitch_user_id: string
        }[]
      }
      claim_inactivity_warning: {
        Args: { p_user_id: string }
        Returns: boolean
      }
      claim_platform_events: {
        Args: { p_lease_seconds: number; p_limit: number }
        Returns: {
          actor_user_id: string | null
          attempts: number
          created_at: string
          delivered_at: string | null
          discord_message_id: string | null
          event_type: string
          id: number
          last_error: string | null
          locked_until: string | null
          next_attempt_at: string
          payload: Json
          status: string
          subject_user_id: string | null
        }[]
        SetofOptions: {
          from: "*"
          to: "platform_events"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      clear_stale_inactivity_warnings: { Args: never; Returns: number }
      clips_in_folders: {
        Args: { p_folder_ids: string[]; p_user_id: string }
        Returns: {
          broadcaster_id: string
          broadcaster_name: string
          created_at: string
          created_at_twitch: string
          creator_id: string
          creator_name: string
          duration: number | null
          embed_url: string | null
          game_id: string | null
          game_name: string | null
          gone_from_twitch: boolean
          id: string
          is_featured: boolean
          language: string | null
          thumbnail_url: string | null
          title: string
          twitch_checked_at: string
          twitch_clip_id: string
          url: string
          user_id: string | null
          video_id: string | null
          view_count: number | null
          vod_offset: number | null
        }[]
        SetofOptions: {
          from: "*"
          to: "clips"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      close_left_viewer_queues: { Args: never; Returns: string[] }
      close_stale_ingest_sessions: {
        Args: { p_batch?: number }
        Returns: number
      }
      cms_add_comment: {
        Args: {
          p_anchor?: string
          p_author: string
          p_body: string
          p_content_id: string
          p_id: string
          p_mentions?: string[]
          p_parent_id?: string
          p_quote?: string
          p_quote_place?: Json
          p_section?: string
          p_section_id?: string
        }
        Returns: {
          anchor: string | null
          body: string
          content_id: string
          created_at: string
          created_by: string | null
          deleted_at: string | null
          id: string
          parent_id: string | null
          quote: string | null
          quote_place: Json | null
          resolved_at: string | null
          resolved_by: string | null
          section_id: string | null
        }
        SetofOptions: {
          from: "*"
          to: "cms_comments"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      cms_agent_begin_write: {
        Args: { p_key_id: string }
        Returns: {
          created_at: string
          expires_at: string
          id: string
          key_hash: string
          last_used_at: string | null
          name: string
          public_id: string
          revoked_at: string | null
          user_id: string
        }
        SetofOptions: {
          from: "*"
          to: "cms_agent_keys"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      cms_agent_create_draft: {
        Args: {
          p_fields: Json
          p_key_id: string
          p_sections: Json
          p_type: string
        }
        Returns: string
      }
      cms_agent_insert_draft: {
        Args: {
          p_fields: Json
          p_key_id: string
          p_sections: Json
          p_type: string
        }
        Returns: string
      }
      cms_agent_key_works: {
        Args: { k: Database["public"]["Tables"]["cms_agent_keys"]["Row"] }
        Returns: boolean
      }
      cms_agent_propose: {
        Args: {
          p_base: Json
          p_base_version: number
          p_content_id: string
          p_key_id: string
          p_note: string
          p_proposed: Json
        }
        Returns: string
      }
      cms_assert_publishable: {
        Args: { p_content_id: string }
        Returns: undefined
      }
      cms_assert_version_publishable: {
        Args: {
          p_content_id: string
          p_slug_is_claimed: boolean
          p_version: Json
        }
        Returns: undefined
      }
      cms_asset_id_array: { Args: { p_value: Json }; Returns: string[] }
      cms_asset_places: {
        Args: never
        Returns: {
          asset_id: string
          author_id: string
          content_id: string
          place: string
          section_id: string
        }[]
      }
      cms_asset_usage: {
        Args: { p_asset_ids: string[] }
        Returns: {
          asset_id: string
          deleted: boolean
          places: string[]
          sections: string[]
          status: string
          title: string
          type: string
          used_by: string
          versions: number
        }[]
      }
      cms_claim_due_scheduled: {
        Args: { p_limit?: number }
        Returns: {
          content_id: string
          detail: string
          error: string
          ok: boolean
          result: Json
          retry_at: string
          scheduled_by: string
        }[]
      }
      cms_claim_revalidations: {
        Args: { p_lease_seconds: number; p_limit: number }
        Returns: {
          after: Json | null
          attempts: number
          before: Json | null
          created_at: string
          id: number
          index_now_paths: string[]
          last_error: string | null
          mode: string
          next_attempt_at: string
          tags: string[]
        }[]
        SetofOptions: {
          from: "*"
          to: "cms_revalidate_queue"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      cms_claim_unfinished_uploads: {
        Args: { p_limit: number; p_older_than: string }
        Returns: {
          id: string
          key: string
        }[]
      }
      cms_content_snapshot: { Args: { p_content_id: string }; Returns: Json }
      cms_create_agent_key: {
        Args: {
          p_days: number
          p_key_hash: string
          p_name: string
          p_public_id: string
          p_user_id: string
        }
        Returns: {
          expires_at: string
          id: string
        }[]
      }
      cms_delete_asset_from_versions: {
        Args: { p_asset_id: string }
        Returns: string
      }
      cms_delete_category: {
        Args: { p_cache_tags: string[]; p_id: string }
        Returns: number
      }
      cms_delete_comment: {
        Args: { p_actor: string; p_comment_id: string; p_content_id: string }
        Returns: string
      }
      cms_delete_tag: {
        Args: { p_cache_tags: string[]; p_id: string }
        Returns: number
      }
      cms_discard_changes: {
        Args: {
          p_actor: string
          p_content_id: string
          p_expected_lock_version: number
        }
        Returns: Json
      }
      cms_doc_links: {
        Args: { p_doc: Json }
        Returns: {
          href: string
          post_id: string
        }[]
      }
      cms_due_scheduled: {
        Args: { p_limit: number }
        Returns: {
          content_id: string
          lock_version: number
          revision_id: string
        }[]
      }
      cms_duplicate: {
        Args: {
          p_actor: string
          p_content_id: string
          p_slug: string
          p_title: string
        }
        Returns: string
      }
      cms_emit_content_event: {
        Args: {
          p_actor: string
          p_content_id: string
          p_event_type: string
          p_extra: Json
          p_mentions?: string[]
        }
        Returns: undefined
      }
      cms_find_agent_key: {
        Args: { p_public_id: string }
        Returns: {
          id: string
          key_hash: string
          name: string
          user_id: string
          works: boolean
        }[]
      }
      cms_finish_scheduled: {
        Args: {
          p_content_id: string
          p_lock_version: number
          p_outcome: string
          p_problems?: string[]
          p_revision_id?: string
        }
        Returns: {
          content_id: string
          detail: string
          error: string
          ok: boolean
          result: Json
          retry_at: string
          scheduled_by: string
        }[]
      }
      cms_href_path: {
        Args: { p_href: string; p_site_host: string }
        Returns: string
      }
      cms_is_empty_draft: {
        Args: { p_content_id: string; p_untouched_since: string }
        Returns: boolean
      }
      cms_is_valid_slug: { Args: { p_slug: string }; Returns: boolean }
      cms_jsonb_asset_ids: { Args: { p_value: Json }; Returns: string[] }
      cms_jsonb_uuids: { Args: { p_ids: Json }; Returns: string[] }
      cms_keep_both: {
        Args: {
          p_actor: string
          p_author_ids?: string[]
          p_category_ids?: string[]
          p_content_id: string
          p_expected_content_version: number
          p_fields: Json
          p_related_ids?: string[]
          p_sections?: Json
          p_tag_ids?: string[]
        }
        Returns: undefined
      }
      cms_left_out: {
        Args: { p_found: string[]; p_key: string; p_wanted: string[] }
        Returns: Json
      }
      cms_linked_from: {
        Args: { p_base_paths: Json; p_content_id: string; p_site_host?: string }
        Returns: {
          content_id: string
          draft_link: boolean
          draft_related: boolean
          live_link: boolean
          live_related: boolean
          status: string
          title: string
          type: string
        }[]
      }
      cms_list_comments: {
        Args: { p_content_id: string; p_limit?: number }
        Returns: {
          anchor: string | null
          body: string
          content_id: string
          created_at: string
          created_by: string | null
          deleted_at: string | null
          id: string
          parent_id: string | null
          quote: string | null
          quote_place: Json | null
          resolved_at: string | null
          resolved_by: string | null
          section_id: string | null
        }[]
        SetofOptions: {
          from: "*"
          to: "cms_comments"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      cms_lock_content: {
        Args: { p_content_id: string; p_expected_lock_version: number }
        Returns: {
          body: Json
          body_asset_ids: string[]
          body_text: string
          canonical_url: string | null
          challenge: Json | null
          comments_enabled: boolean
          content_updated_at: string | null
          content_version: number
          cover_asset_id: string | null
          created_at: string
          created_by: string | null
          deleted_at: string | null
          difficulty: string | null
          draft_saved_at: string | null
          draft_saved_by: string | null
          estimated_minutes: number | null
          excerpt: string | null
          first_published_at: string | null
          id: string
          is_featured: boolean
          last_save_editor: string | null
          last_save_number: number | null
          lock_version: number
          noindex: boolean
          og_asset_id: string | null
          pinned_rank: number | null
          planned_revision_id: string | null
          prerequisites: Json
          primary_category_id: string | null
          publish_at: string | null
          reading_time_minutes: number
          review_state: string
          reviewed_at: string | null
          reviewed_by: string | null
          schedule_error: string | null
          scheduled_by: string | null
          seo_description: string | null
          seo_title: string | null
          slug: string
          status: string
          summary: string | null
          title: string
          toc: Json
          type: string
          updated_at: string
          updated_by: string | null
          word_count: number
        }
        SetofOptions: {
          from: "*"
          to: "cms_content"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      cms_merge_tags: {
        Args: {
          p_cache_tags?: string[]
          p_source_id: string
          p_target_id: string
        }
        Returns: Json
      }
      cms_move_planned_update: {
        Args: {
          p_actor: string
          p_content_id: string
          p_expected_lock_version: number
          p_publish_at: string
        }
        Returns: Json
      }
      cms_post_version: { Args: { p_content_id: string }; Returns: number }
      cms_publish: {
        Args: {
          p_actor: string
          p_content_id: string
          p_expected_lock_version: number
          p_minor_edit?: boolean
        }
        Returns: Json
      }
      cms_publish_planned: {
        Args: { c: Database["public"]["Tables"]["cms_content"]["Row"] }
        Returns: Json
      }
      cms_published_footprint: {
        Args: {
          p: Database["public"]["Tables"]["cms_content_published"]["Row"]
        }
        Returns: Json
      }
      cms_put_live: {
        Args: {
          c: Database["public"]["Tables"]["cms_content"]["Row"]
          p_actor: string
          p_minor_edit: boolean
          p_version: Json
          p_version_at: string
        }
        Returns: Json
      }
      cms_queue_cache_tags: {
        Args: { p_cache_tags: string[]; p_mode: string }
        Returns: number
      }
      cms_queue_refresh: {
        Args: { p_after: Json; p_before: Json }
        Returns: number
      }
      cms_referenced_asset_ids: {
        Args: never
        Returns: {
          asset_id: string
        }[]
      }
      cms_replace_asset: {
        Args: { p_asset_id: string; p_upload_id: string }
        Returns: Json
      }
      cms_replaced_files_to_delete: {
        Args: { p_limit: number; p_older_than: string }
        Returns: {
          id: string
          key: string
        }[]
      }
      cms_report_old_posts: { Args: { p_payload: Json }; Returns: boolean }
      cms_restore_revision: {
        Args: {
          p_actor: string
          p_content_id: string
          p_expected_lock_version: number
          p_revision_id: string
          p_settings?: string[]
        }
        Returns: Json
      }
      cms_same_version: { Args: { p_a: Json; p_b: Json }; Returns: boolean }
      cms_save_author: {
        Args: {
          p_avatar_asset_id?: string
          p_bio?: string
          p_cache_tags: string[]
          p_id?: string
          p_name: string
          p_role_title?: string
          p_slug: string
          p_social_links: Json
          p_user_id?: string
        }
        Returns: Json
      }
      cms_save_category: {
        Args: {
          p_cache_tags: string[]
          p_description?: string
          p_id?: string
          p_name: string
          p_position: number
          p_slug: string
        }
        Returns: Json
      }
      cms_save_draft: {
        Args: {
          p_actor: string
          p_author_ids?: string[]
          p_category_ids?: string[]
          p_content_id: string
          p_editor_id?: string
          p_expected_content_version?: number
          p_expected_lock_version: number
          p_fields: Json
          p_related_ids?: string[]
          p_revision?: string
          p_save_number?: number
          p_sections?: Json
          p_tag_ids?: string[]
        }
        Returns: Json
      }
      cms_save_tag: {
        Args: {
          p_cache_tags: string[]
          p_id?: string
          p_name: string
          p_slug: string
        }
        Returns: Json
      }
      cms_schedule: {
        Args: {
          p_actor: string
          p_content_id: string
          p_expected_lock_version: number
          p_publish_at: string
        }
        Returns: Json
      }
      cms_schedule_error_code: {
        Args: { p_message: string; p_sqlstate: string }
        Returns: string
      }
      cms_search_content: {
        Args: {
          p_author_id?: string
          p_category_id?: string
          p_limit?: number
          p_offset?: number
          p_query: string
          p_review_state?: string
          p_sort?: string
          p_status?: string
          p_trash?: boolean
          p_type?: string
        }
        Returns: {
          id: string
          score: number
          section_title: string
          snippet: string
          total: number
        }[]
      }
      cms_set_asset_alt: {
        Args: {
          p_alt: string
          p_cache_tags: string[]
          p_decorative: boolean
          p_id: string
        }
        Returns: number
      }
      cms_set_asset_focus: {
        Args: { p_cache_tags: string[]; p_id: string; p_x: number; p_y: number }
        Returns: Json
      }
      cms_set_author_deleted: {
        Args: { p_cache_tags: string[]; p_deleted: boolean; p_id: string }
        Returns: number
      }
      cms_set_review_state: {
        Args: { p_actor: string; p_content_id: string; p_state: string }
        Returns: boolean
      }
      cms_slug_claims: {
        Args: { p_slug: string; p_type: string }
        Returns: {
          content_id: string
          title: string
        }[]
      }
      cms_snapshot_has_content: { Args: { p_snapshot: Json }; Returns: boolean }
      cms_store_planned_version: {
        Args: {
          c: Database["public"]["Tables"]["cms_content"]["Row"]
          p_actor: string
        }
        Returns: string
      }
      cms_take_proposal: {
        Args: {
          p_actor: string
          p_expected_lock_version: number
          p_fields: Json
          p_proposal_id: string
          p_sections: Json
        }
        Returns: Json
      }
      cms_trash: {
        Args: {
          p_actor: string
          p_content_id: string
          p_expected_lock_version: number
        }
        Returns: Json
      }
      cms_trash_empty_drafts: {
        Args: { p_limit: number; p_untouched: string }
        Returns: string[]
      }
      cms_unpublish: {
        Args: {
          p_actor: string
          p_content_id: string
          p_expected_lock_version: number
          p_to_status: string
        }
        Returns: Json
      }
      cms_unreferenced_assets: {
        Args: { p_older_than: string }
        Returns: {
          id: string
          key: string
        }[]
      }
      cms_unschedule: {
        Args: {
          p_actor: string
          p_content_id: string
          p_expected_lock_version: number
        }
        Returns: Json
      }
      cms_version_without_deleted: { Args: { p_version: Json }; Returns: Json }
      complete_platform_event: {
        Args: {
          p_discord_message_id?: string
          p_error?: string
          p_id: number
          p_max_attempts?: number
          p_status: string
        }
        Returns: undefined
      }
      confirm_inactivity_warning: {
        Args: { p_deletion_due_at: string; p_user_id: string }
        Returns: boolean
      }
      confirm_user_asset: {
        Args: {
          p_id: string
          p_quota_bytes: number
          p_reservation_cutoff: string
          p_user_id: string
        }
        Returns: string
      }
      count_account_visit: {
        Args: { p_user_id: string }
        Returns: {
          days_since_last_visit: number
        }[]
      }
      count_reader_comments_to_review: {
        Args: never
        Returns: {
          reported: number
          waiting: number
        }[]
      }
      create_live_session: {
        Args: {
          p_created_ip?: unknown
          p_key_id: string
          p_latency_max_ms?: number
          p_latency_ms?: number
          p_lifetime_s?: number
          p_node_id?: string
          p_protocol_version: number
          p_recovering?: boolean
          p_secret_ciphertext: string
          p_secret_iv: string
          p_secret_tag: string
          p_stream_id?: string
          p_stream_key_hash: string
          p_user_id: string
          p_wire_id: string
        }
        Returns: {
          expires_at: string
          latency_max_ms: number
          latency_ms: number
          wire_id: string
        }[]
      }
      create_plugin_session: {
        Args: {
          p_client_build?: string
          p_created_ip?: unknown
          p_instance_id: string
          p_lifetime_s?: number
          p_node_id?: string
          p_protocol_version: number
          p_secret_ciphertext: string
          p_secret_iv: string
          p_secret_tag: string
          p_token_hash: string
          p_wire_id: string
        }
        Returns: {
          expires_at: string
          wire_id: string
        }[]
      }
      delete_discord_member_activity: {
        Args: { p_guild_id: string; p_opt_out?: boolean; p_user_id: string }
        Returns: undefined
      }
      delete_discord_server_data: {
        Args: { p_guild_id: string; p_only_if_gone?: boolean }
        Returns: boolean
      }
      delete_own_reader_comment: { Args: { p_id: string }; Returns: boolean }
      delete_user_asset_folder: {
        Args: { p_folder_id: string; p_user_id: string }
        Returns: boolean
      }
      delete_user_data: {
        Args: {
          p_actor_user_id?: string
          p_reason?: string
          p_twitch_user_id: string
        }
        Returns: string
      }
      delete_user_data_by_user_id: {
        Args: { p_actor_user_id?: string; p_reason?: string; p_user_id: string }
        Returns: string
      }
      discord_accounts_of_user: {
        Args: { p_user_id: string }
        Returns: string[]
      }
      discord_analytics_member_groups: {
        Args: { p_from: string; p_guild_id: string; p_to: string }
        Returns: {
          active_days: number
          members: number
        }[]
      }
      discord_analytics_member_rank: {
        Args: {
          p_from: string
          p_guild_id: string
          p_to: string
          p_user_id: string
        }
        Returns: {
          active_days: number
          messages: number
          messages_rank: number
          reactions: number
          voice_rank: number
          voice_seconds: number
        }[]
      }
      discord_analytics_top_channels: {
        Args: {
          p_before: string
          p_from: string
          p_guild_id: string
          p_to: string
        }
        Returns: {
          channel_id: string
          messages: number
          messages_before: number
          reactions: number
          voice_seconds: number
          voice_seconds_before: number
        }[]
      }
      discord_analytics_top_emoji: {
        Args: {
          p_from: string
          p_guild_id: string
          p_limit: number
          p_to: string
        }
        Returns: {
          emoji: string
          times: number
        }[]
      }
      discord_analytics_top_members: {
        Args: {
          p_from: string
          p_guild_id: string
          p_limit: number
          p_to: string
        }
        Returns: {
          active_days: number
          messages: number
          reactions: number
          user_id: string
          voice_seconds: number
        }[]
      }
      discord_analytics_week: {
        Args: {
          p_from: string
          p_guild_id: string
          p_time_zone: string
          p_to: string
        }
        Returns: {
          counted_seconds: number
          hour: number
          messages: number
          read_seconds: number
          voice_seconds: number
          weekday: number
        }[]
      }
      discord_invite_stats: {
        Args: { p_guild_id: string; p_since?: string }
        Returns: {
          code: string
          in_crowds: number
          joined: number
          source: string
          still_here: number
        }[]
      }
      discord_limits_for_user: {
        Args: { p_user_id: string }
        Returns: {
          id: string
          max_alert_targets: number
          max_clip_rules: number
          max_commands: number
          max_invite_extras: number
          max_message_schedules: number
          max_messages: number
          max_reward_roles: number
          max_servers: number
          max_stat_channels: number
          max_ticket_panels: number
          max_voice_hubs: number
          plan_id: string | null
          updated_at: string
        }
        SetofOptions: {
          from: "*"
          to: "discord_plan_limits"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      discord_recap_ended_at: {
        Args: { p_stream_ids: string[] }
        Returns: string
      }
      emit_platform_event: {
        Args: {
          p_actor_user_id?: string
          p_event_type: string
          p_payload?: Json
          p_subject_user_id?: string
        }
        Returns: number
      }
      emit_twitch_token_refresh_failed: {
        Args: { p_error: string; p_status?: number; p_twitch_user_id: string }
        Returns: number
      }
      end_discord_grants: { Args: { p_ids: string[] }; Returns: number }
      end_discord_role_grants: {
        Args: {
          p_discord_user_id?: string
          p_guild_id?: string
          p_role_id?: string
          p_rule_id?: string
          p_sources?: string[]
          p_twitch_user_id?: string
        }
        Returns: number
      }
      fail_orphaned_workflow_runs: {
        Args: { p_older_than?: string }
        Returns: number
      }
      find_in_viewer_queue: {
        Args: {
          p_discord_user_id: string
          p_twitch_user_id: string
          p_user_id: string
        }
        Returns: string
      }
      finish_discord_link: {
        Args: { p_discord_user_id: string; p_email?: string; p_user_id: string }
        Returns: undefined
      }
      forget_departed_discord_members: {
        Args: { p_guild_id: string; p_member_ids: string[] }
        Returns: undefined
      }
      get_all_clips_with_folders: {
        Args: never
        Returns: {
          broadcaster_id: string
          broadcaster_name: string
          created_at: string
          created_at_twitch: string
          creator_id: string
          creator_name: string
          duration: number
          embed_url: string
          folders: Json
          game_id: string
          game_name: string
          id: string
          is_featured: boolean
          language: string
          thumbnail_url: string
          title: string
          twitch_clip_id: string
          url: string
          user_id: string
          video_id: string
          view_count: number
          vod_offset: number
        }[]
      }
      get_clip_folder_clip_counts: {
        Args: never
        Returns: {
          clip_count: number
          folder_id: string
        }[]
      }
      get_clips_by_folder: {
        Args: { folder_href: string }
        Returns: {
          broadcaster_id: string
          broadcaster_name: string
          created_at: string
          created_at_twitch: string
          creator_id: string
          creator_name: string
          duration: number
          embed_url: string
          folders: Json
          game_id: string
          game_name: string
          id: string
          is_featured: boolean
          language: string
          thumbnail_url: string
          title: string
          twitch_clip_id: string
          url: string
          user_id: string
          video_id: string
          view_count: number
          vod_offset: number
        }[]
      }
      get_clips_with_folders: {
        Args: { p_broadcaster_id?: string; p_limit?: number }
        Returns: {
          broadcaster_id: string
          broadcaster_name: string
          created_at: string
          created_at_twitch: string
          creator_id: string
          creator_name: string
          duration: number
          embed_url: string
          folders: Json
          game_id: string
          game_name: string
          id: string
          is_featured: boolean
          language: string
          thumbnail_url: string
          title: string
          twitch_clip_id: string
          url: string
          user_id: string
          video_id: string
          view_count: number
          vod_offset: number
        }[]
      }
      get_hidden_showcase_channels: {
        Args: { p_names: string[] }
        Returns: string[]
      }
      get_label_period_leaders: {
        Args: { p_broadcaster_id: string }
        Returns: Json
      }
      get_product_access: {
        Args: { p_product_id: string }
        Returns: {
          can_access: boolean
          can_interact: boolean
          limits: Json
          plan_id: string
          plan_name: string
          status: string
        }[]
      }
      get_showcase_clips: {
        Args: { p_limit?: number; p_per_broadcaster?: number }
        Returns: {
          broadcaster_name: string
          created_at_twitch: string
          creator_name: string
          duration: number
          embed_url: string
          game_id: string
          thumbnail_url: string
          title: string
          twitch_clip_id: string
          url: string
          view_count: number
        }[]
      }
      get_stream_data: { Args: { p_video_id: string }; Returns: Json }
      get_user_twitch_ids: { Args: never; Returns: string[] }
      grant_user_role: {
        Args: { p_actor: string; p_role: string; p_user_id: string }
        Returns: string
      }
      inactive_account_is_due: {
        Args: { p_inactive_before: string; p_user_id: string }
        Returns: boolean
      }
      increment_daily_activity: {
        Args: {
          p_date: string
          p_guild_id: string
          p_messages: number
          p_reactions_added: number
          p_reactions_received: number
          p_user_id: string
          p_voice_seconds: number
        }
        Returns: undefined
      }
      increment_widget_installs: {
        Args: { entry_id: string }
        Returns: undefined
      }
      insert_integration: { Args: { p_user_id: string }; Returns: undefined }
      insert_twitch_integration: {
        Args: { p_user_id: string; provider_data: Json }
        Returns: boolean
      }
      is_dashboard_ticket_reply: { Args: { p_embeds: Json }; Returns: boolean }
      is_strong_admin: { Args: never; Returns: boolean }
      is_synced_clip: { Args: { p_twitch_clip_id: string }; Returns: boolean }
      is_ticket_form_post: {
        Args: { p_attachments: Json; p_embeds: Json }
        Returns: boolean
      }
      issue_cloud_plugin_token: {
        Args: {
          p_node_id: string
          p_obs_instance_id: string
          p_token_hash: string
        }
        Returns: boolean
      }
      join_viewer_queue: {
        Args: {
          p_discord_user_id?: string
          p_game_name: string
          p_guild_id?: string
          p_is_subscriber: boolean
          p_name: string
          p_twitch_user_id: string
          p_user_id: string
        }
        Returns: {
          outcome: string
          place: number
        }[]
      }
      jwt_broadcaster_id: { Args: never; Returns: string }
      leave_viewer_queue: {
        Args: {
          p_discord_user_id?: string
          p_entry_id?: string
          p_twitch_user_id?: string
          p_user_id: string
        }
        Returns: boolean
      }
      link_discord_integration:
        | { Args: { p_discord_user_id: string }; Returns: undefined }
        | {
            Args: {
              p_avatar: string
              p_discord_user_id: string
              p_discord_username: string
              p_email: string
            }
            Returns: undefined
          }
      link_discord_server: {
        Args: {
          p_added_by_discord_user_id: string
          p_files_deleted?: boolean
          p_guild_id: string
          p_icon_hash?: string
          p_name: string
          p_user_id: string
        }
        Returns: string
      }
      link_discord_viewer: {
        Args: {
          p_discord_user_id: string
          p_twitch_display_name: string
          p_twitch_login: string
          p_twitch_user_id: string
        }
        Returns: boolean
      }
      linked_discord_users: {
        Args: { p_discord_user_ids: string[] }
        Returns: string[]
      }
      list_banned_accounts_due: {
        Args: { p_limit: number }
        Returns: {
          user_id: string
        }[]
      }
      list_blocked_readers: {
        Args: { p_page?: number }
        Returns: {
          blocked_at: string
          comments: number
          name: string
          user_id: string
        }[]
      }
      list_inactive_accounts: {
        Args: { p_inactive_before: string; p_limit: number }
        Returns: {
          deletion_due_at: string
          email: string
          last_active_at: string
          user_id: string
          warned_at: string
        }[]
      }
      list_live_auth_sessions: {
        Args: { p_session_ids: string[] }
        Returns: string[]
      }
      list_overlay_live_states: {
        Args: { p_scene_id: string }
        Returns: Json[]
      }
      list_reader_comments_for_review: {
        Args: { p_page?: number; p_view: string }
        Returns: {
          body: string
          content_id: string
          content_type: string
          id: string
          live_slug: string
          name: string
          open_reports: number
          posted_at: string
          status: string
          title: string
          user_id: string
        }[]
      }
      moderate_reader_comment: {
        Args: {
          p_action: string
          p_actor: string
          p_expected: string
          p_id: string
          p_posted_at: string
        }
        Returns: string
      }
      next_ticket_number: { Args: { p_guild_id: string }; Returns: number }
      open_discord_history: { Args: { p_guild_id: string }; Returns: undefined }
      overlay_item_live_state_json: {
        Args: {
          p_scene_id: string
          p_state: Database["public"]["Tables"]["overlay_item_live_states"]["Row"]
        }
        Returns: Json
      }
      overlay_widget_library_review_hash: {
        Args: {
          p_description: string
          p_source: Json
          p_tags: string[]
          p_title: string
        }
        Returns: string
      }
      overlay_widget_source_snapshot: {
        Args: { p_widget_id: string }
        Returns: Json
      }
      pick_random_clip_in_folders: {
        Args: {
          p_creator_ids: string[]
          p_end: string
          p_exclude_twitch_ids: string[]
          p_folder_ids: string[]
          p_game_ids: string[]
          p_is_featured_only: boolean
          p_min_view_count: number
          p_start: string
          p_user_id: string
        }
        Returns: {
          broadcaster_id: string
          broadcaster_name: string
          created_at: string
          created_at_twitch: string
          creator_id: string
          creator_name: string
          duration: number | null
          embed_url: string | null
          game_id: string | null
          game_name: string | null
          gone_from_twitch: boolean
          id: string
          is_featured: boolean
          language: string | null
          thumbnail_url: string | null
          title: string
          twitch_checked_at: string
          twitch_clip_id: string
          url: string
          user_id: string | null
          video_id: string | null
          view_count: number | null
          vod_offset: number | null
        }[]
        SetofOptions: {
          from: "*"
          to: "clips"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      pick_random_overlay_clip: {
        Args: {
          p_broadcaster_id: string
          p_clip_twitch_ids: string[]
          p_creator_ids: string[]
          p_end: string
          p_exclude_twitch_ids: string[]
          p_game_ids: string[]
          p_is_featured_only: boolean
          p_min_view_count: number
          p_start: string
          p_user_id: string
        }
        Returns: {
          broadcaster_id: string
          broadcaster_name: string
          created_at: string
          created_at_twitch: string
          creator_id: string
          creator_name: string
          duration: number | null
          embed_url: string | null
          game_id: string | null
          game_name: string | null
          gone_from_twitch: boolean
          id: string
          is_featured: boolean
          language: string | null
          thumbnail_url: string | null
          title: string
          twitch_checked_at: string
          twitch_clip_id: string
          url: string
          user_id: string | null
          video_id: string | null
          view_count: number | null
          vod_offset: number | null
        }[]
        SetofOptions: {
          from: "*"
          to: "clips"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      plan_counts: {
        Args: { p_period_end: string; p_status: string }
        Returns: boolean
      }
      platform_event_identity: { Args: { p_user_id: string }; Returns: Json }
      post_reader_comment: {
        Args: { p_body: string; p_content_id: string; p_id: string }
        Returns: string
      }
      previous_web_app_finishes_links: { Args: never; Returns: boolean }
      prune_workflow_revisions: {
        Args: { p_workflow_id?: string }
        Returns: number
      }
      purge_cron_run_history: { Args: never; Returns: undefined }
      purge_data_past_retention: { Args: { p_batch?: number }; Returns: Json }
      purge_discord_analytics: {
        Args: { p_batch?: number }
        Returns: undefined
      }
      purge_expired_workflow_runs: {
        Args: { p_limit?: number }
        Returns: number
      }
      purge_live_retention: { Args: { p_batch?: number }; Returns: Json }
      purge_old_discord_ticket_transcripts: { Args: never; Returns: number }
      purge_old_plugin_sessions: { Args: never; Returns: number }
      purge_platform_event_message_text: { Args: never; Returns: number }
      purge_stale_viewer_states: {
        Args: { p_older_than?: string }
        Returns: number
      }
      purge_stream_event_text: { Args: never; Returns: number }
      purge_twitch_event_messages: { Args: never; Returns: undefined }
      purge_user_state_op_log: {
        Args: { p_older_than?: string }
        Returns: number
      }
      read_reader_comments: {
        Args: { p_content_id: string; p_page?: number }
        Returns: Json
      }
      reader_comment_caller: { Args: never; Returns: string }
      reader_comments_are_open: {
        Args: { p_content_id: string }
        Returns: boolean
      }
      record_guild_member_join: {
        Args: { p_guild_id: string; p_member_count: number; p_user_id: string }
        Returns: number
      }
      redeem_discord_reward_role: {
        Args: {
          p_redemption_id: string
          p_rule_id: string
          p_twitch_user_id: string
        }
        Returns: string
      }
      refresh_sign_in_providers: {
        Args: { p_user_ids: string[] }
        Returns: undefined
      }
      release_platform_event_locks: { Args: never; Returns: number }
      remove_unfinished_discord_links: { Args: never; Returns: number }
      renew_live_session: {
        Args: { p_lifetime_s: number; p_user_id: string; p_wire_id: string }
        Returns: {
          expires_at: string
          wire_id: string
        }[]
      }
      renew_plugin_session: {
        Args: { p_instance_id: string; p_lifetime_s: number; p_wire_id: string }
        Returns: {
          expires_at: string
          wire_id: string
        }[]
      }
      report_reader_comment: { Args: { p_id: string }; Returns: string }
      reserve_user_asset: {
        Args: {
          p_file_name: string
          p_id: string
          p_key: string
          p_kind: string
          p_mime_type: string
          p_quota_bytes: number
          p_reservation_cutoff: string
          p_size_bytes: number
          p_user_id: string
        }
        Returns: boolean
      }
      reset_stream_states: { Args: { p_user_id: string }; Returns: Json[] }
      restart_discord_posting: {
        Args: { p_guild_id: string }
        Returns: undefined
      }
      revoke_cloud_plugin_token: {
        Args: { p_node_id: string; p_obs_instance_id: string }
        Returns: boolean
      }
      revoke_obs_plugin_instance: {
        Args: { p_instance_id: string; p_user_id?: string }
        Returns: boolean
      }
      revoke_user_role: {
        Args: { p_actor: string; p_role_id: string }
        Returns: undefined
      }
      running_chat_timers: {
        Args: never
        Returns: {
          broadcaster_id: string
          enabled_at: string
          every_minutes: number
          id: string
          last_posted_at: string
          messages_missing: number
          min_chat_messages: number
          posts: number
          stream_started_at: string
          user_id: string
        }[]
      }
      save_discord_invite_crowd: {
        Args: { p_guild_id: string; p_joined_at: string[]; p_links: Json }
        Returns: boolean
      }
      save_discord_recap_part: {
        Args: { p_guild_id: string; p_stream_id: string }
        Returns: undefined
      }
      save_discord_ticket_category: {
        Args: {
          p_category_id?: string
          p_fields: Json
          p_guild_id: string
          p_values: Json
        }
        Returns: string
      }
      save_overlay_scene: {
        Args: {
          p_delete_group_ids: string[]
          p_delete_item_ids: string[]
          p_groups: Json
          p_height: number
          p_items: Json
          p_read: Json
          p_scene_id: string
          p_width: number
        }
        Returns: Json
      }
      save_workflow_version: {
        Args: {
          p_definition: Json
          p_enabled: boolean
          p_event_type: string
          p_expected_version?: number
          p_listens_to?: string[]
          p_name: string
          p_overlay_items?: string[]
          p_provider: string
          p_ready_made?: string
          p_schema_version: number
          p_trigger_config: Json
          p_trigger_type: string
          p_user_id?: string
          p_workflow_id: string
        }
        Returns: {
          became_own: boolean
          enabled: boolean
          version: number
          workflow_id: string
        }[]
      }
      set_discord_ticket_messages: {
        Args: { p_guild_id: string; p_messages: Json }
        Returns: undefined
      }
      set_reader_blocked: {
        Args: { p_actor: string; p_blocked: boolean; p_user_id: string }
        Returns: boolean
      }
      set_reader_comments_open: {
        Args: { p_actor: string; p_content_id: string; p_open: boolean }
        Returns: string
      }
      start_discord_link: { Args: { p_user_id: string }; Returns: undefined }
      strip_hidden_characters: { Args: { p_text: string }; Returns: string }
      strip_platform_event_text: {
        Args: { p_keys: string[]; p_payload: Json }
        Returns: Json
      }
      submit_shared_workflow: {
        Args: {
          p_content: Json
          p_description: string
          p_name: string
          p_show_maker: boolean
          p_user_id: string
          p_version: number
          p_workflow_id: string
        }
        Returns: boolean
      }
      switch_off_workflows_over_limit: { Args: never; Returns: number }
      sync_all_default_commands: {
        Args: never
        Returns: {
          total_channels: number
          total_commands_added: number
        }[]
      }
      sync_default_commands_for_channels: {
        Args: { target_channel_id?: string }
        Returns: {
          commands_added: number
          returned_channel_id: string
        }[]
      }
      take_next_in_queue: {
        Args: {
          p_after_round?: number
          p_count?: number
          p_key?: string
          p_user_id: string
        }
        Returns: {
          game_name: string
          name: string
          twitch_user_id: string
        }[]
      }
      take_plan_changes: {
        Args: { p_limit?: number }
        Returns: {
          email: string
          plan: string
          previous_plan: string
          reason: string
          user_id: string
        }[]
      }
      ticket_stats_by_category: {
        Args: { p_from: string; p_guild_id: string; p_to: string }
        Returns: {
          avg_rating: number
          category: string
          closed: number
          opened: number
          rating_count: number
        }[]
      }
      ticket_stats_by_day: {
        Args: { p_from: string; p_guild_id: string; p_to: string }
        Returns: {
          closed: number
          day: string
          opened: number
        }[]
      }
      ticket_stats_summary: {
        Args: { p_from: string; p_guild_id: string; p_to: string }
        Returns: {
          avg_first_response_seconds: number
          avg_rating: number
          avg_resolution_seconds: number
          closed: number
          opened: number
          rating_count: number
        }[]
      }
      top_viewer_states: {
        Args: { p_key: string; p_limit?: number; p_user_id: string }
        Returns: {
          value: number
          viewer_id: string
          viewer_name: string
        }[]
      }
      unlink_discord_viewer: {
        Args: { p_discord_user_id?: string; p_twitch_user_id?: string }
        Returns: boolean
      }
      upsert_user_row: { Args: { p_user_id: string }; Returns: undefined }
      user_asset_uses: {
        Args: { p_asset_ids: string[]; p_user_id: string }
        Returns: {
          asset_ids: string[]
          guild_id: string
          id: string
          kind: string
          name: string
          server_name: string
        }[]
      }
      user_owns_channel: { Args: { channel_id: string }; Returns: boolean }
      waiting_in_queue: {
        Args: { p_user_id: string }
        Returns: {
          discord_user_id: string
          game_name: string
          games_played: number
          id: string
          name: string
          place: number
          twitch_user_id: string
        }[]
      }
      workflow_limits_for_user: {
        Args: { p_user_id: string }
        Returns: {
          allowed_step_types: string[] | null
          history_retention_days: number
          id: string
          max_runs_per_minute: number
          max_steps_per_workflow: number
          max_workflows: number
          plan_id: string | null
          updated_at: string
        }
        SetofOptions: {
          from: "*"
          to: "workflow_plan_limits"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      workflow_step_types: { Args: { p_definition: Json }; Returns: string[] }
    }
    Enums: {
      clip_sync_status: "completed" | "failed" | "syncing"
      discord_ticket_status: "open" | "closed"
      feedback_category: "bug" | "feature" | "general"
      feedback_priority: "low" | "medium" | "high" | "critical"
      feedback_status: "open" | "in_progress" | "resolved" | "closed"
      provider_type: "twitch" | "discord"
      roles: "user" | "beta" | "admin"
      theme_type: "dark" | "light" | "system"
      userlevel:
        | "everyone"
        | "follower"
        | "vip"
        | "subscriber"
        | "moderator"
        | "super_moderator"
        | "broadcaster"
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  public: {
    Enums: {
      clip_sync_status: ["completed", "failed", "syncing"],
      discord_ticket_status: ["open", "closed"],
      feedback_category: ["bug", "feature", "general"],
      feedback_priority: ["low", "medium", "high", "critical"],
      feedback_status: ["open", "in_progress", "resolved", "closed"],
      provider_type: ["twitch", "discord"],
      roles: ["user", "beta", "admin"],
      theme_type: ["dark", "light", "system"],
      userlevel: [
        "everyone",
        "follower",
        "vip",
        "subscriber",
        "moderator",
        "super_moderator",
        "broadcaster",
      ],
    },
  },
} as const

