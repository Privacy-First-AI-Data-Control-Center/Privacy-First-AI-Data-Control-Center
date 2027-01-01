import type {MigrationInterface,QueryRunner} from 'typeorm';
// Schema only, generated from the pre-pairing TypeORM entities on PostgreSQL 16.
export class Baseline1700000000000 implements MigrationInterface {
 async up(db:QueryRunner){
 if ((await db.query("SELECT to_regclass('public.workspaces') AS existing"))[0].existing) return;
 await db.query(`CREATE TYPE public.agent_installations_agentstatus_enum AS ENUM (
    'PENDING',
    'INSTALLING',
    'ACTIVE',
    'INACTIVE',
    'FAILED',
    'REVOKED'
);
CREATE TYPE public.alert_histories_eventkind_enum AS ENUM (
    'CREATED',
    'UPDATED',
    'ACKNOWLEDGED',
    'RESOLVED',
    'REOPENED',
    'ASSIGNED'
);
CREATE TYPE public.alerts_alerttype_enum AS ENUM (
    'RISK_THRESHOLD',
    'POLICY_VIOLATION',
    'CONNECTOR_FAILURE',
    'UNEXPECTED_ACCESS'
);
CREATE TYPE public.alerts_severity_enum AS ENUM (
    'INFO',
    'LOW',
    'MEDIUM',
    'HIGH',
    'CRITICAL'
);
CREATE TYPE public.alerts_status_enum AS ENUM (
    'OPEN',
    'ACKNOWLEDGED',
    'RESOLVED'
);
CREATE TYPE public."audit-logs_actortype_enum" AS ENUM (
    'USER',
    'SYSTEM',
    'AGENT'
);
CREATE TYPE public.deletion_requests_status_enum AS ENUM (
    'PENDING',
    'RUNNING',
    'COMPLETED',
    'FAILED',
    'CANCELLED'
);
CREATE TYPE public.devices_devicestatus_enum AS ENUM (
    'PENDING',
    'ACTIVE',
    'DISABLED',
    'REVOKED'
);
CREATE TYPE public.enforcement_action_actiontype_enum AS ENUM (
    'ALLOW',
    'WARN',
    'REDACT',
    'BLOCK'
);
CREATE TYPE public.enforcement_action_outcome_enum AS ENUM (
    'SUCCESS',
    'FAILED',
    'UNSUPPORTED',
    'NOT_ATTEMPTED'
);
CREATE TYPE public.export_jobs_format_enum AS ENUM (
    'JSON',
    'CSV'
);
CREATE TYPE public.export_jobs_status_enum AS ENUM (
    'PENDING',
    'RUNNING',
    'COMPLETED',
    'FAILED',
    'CANCELLED'
);
CREATE TYPE public.findings_status_enum AS ENUM (
    'OPEN',
    'CONFIRMED',
    'FALSE_POSITIVE',
    'RESOLVED'
);
CREATE TYPE public.integrations_status_enum AS ENUM (
    'ACTIVE',
    'DISCONNECTED',
    'ERROR',
    'PENDING'
);
CREATE TYPE public.policy_decision_decision_enum AS ENUM (
    'ALLOW',
    'WARN',
    'REQUIRE_APPROVAL',
    'REDACT',
    'BLOCK'
);
CREATE TYPE public.policy_decision_evaluationstatus_enum AS ENUM (
    'SUCCESS',
    'FAILED'
);
CREATE TYPE public.policy_rules_effect_enum AS ENUM (
    'ALLOW',
    'WARN',
    'REQUIRE_APPROVAL',
    'REDACT',
    'BLOCK'
);
CREATE TYPE public.policy_rules_ruletype_enum AS ENUM (
    'SENSITIVE_DATA',
    'EVENT_TYPE',
    'INTEGRATION'
);
CREATE TYPE public.policy_status_enum AS ENUM (
    'ACTIVE',
    'DISABLED',
    'ARCHIVED'
);
CREATE TYPE public.report_runs_status_enum AS ENUM (
    'PENDING',
    'RUNNING',
    'COMPLETED',
    'FAILED'
);
CREATE TYPE public.retention_settings_entitytype_enum AS ENUM (
    'EVENT',
    'ALERT',
    'FINDING',
    'RISK_FINDING',
    'POLICY_DECISION',
    'EXPORT_JOB',
    'REPORT_RUN'
);
CREATE TYPE public.risk_findings_severity_enum AS ENUM (
    'LOW',
    'MEDIUM',
    'HIGH',
    'CRITICAL'
);
CREATE TYPE public.risk_rules_severity_enum AS ENUM (
    'LOW',
    'MEDIUM',
    'HIGH',
    'CRITICAL'
);
CREATE TYPE public.users_accountstatus_enum AS ENUM (
    'PENDING_VERIFICATION',
    'ACTIVE',
    'SUSPENDED',
    'DEACTIVATED',
    'DELETED'
);
CREATE TYPE public.users_role_enum AS ENUM (
    'OWNER',
    'ADMIN',
    'MEMBER',
    'VIEWER'
);
CREATE TYPE public.workspace_members_role_enum AS ENUM (
    'OWNER',
    'ADMIN',
    'MEMBER',
    'VIEWER'
);
CREATE TYPE public.workspaces_workspacestatus_enum AS ENUM (
    'ACTIVE',
    'SUSPENDED',
    'ARCHIVED'
);
CREATE TYPE public.workspaces_workspacetype_enum AS ENUM (
    'TEAM',
    'PERSONAL'
);
CREATE TABLE public.agent_credentials (
    id integer NOT NULL,
    "tokenHash" character varying(128) NOT NULL,
    "tokenPrefix" character varying(24) NOT NULL,
    "expiresAt" timestamp without time zone NOT NULL,
    "revokedAt" timestamp without time zone,
    "lastUsedAt" timestamp without time zone,
    "createdAt" timestamp without time zone DEFAULT now() NOT NULL,
    "agentInstallationId" integer NOT NULL,
    "deviceId" integer NOT NULL,
    "workspaceId" integer NOT NULL
);
CREATE SEQUENCE public.agent_credentials_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;
ALTER SEQUENCE public.agent_credentials_id_seq OWNED BY public.agent_credentials.id;
CREATE TABLE public.agent_installations (
    id integer NOT NULL,
    "installationId" character varying NOT NULL,
    "agentVersion" character varying NOT NULL,
    "agentStatus" public.agent_installations_agentstatus_enum DEFAULT 'INSTALLING'::public.agent_installations_agentstatus_enum NOT NULL,
    "installedAt" timestamp without time zone DEFAULT now() NOT NULL,
    "lastHeartbeatAt" timestamp without time zone DEFAULT now() NOT NULL,
    "createdAt" timestamp without time zone DEFAULT now() NOT NULL,
    "updatedAt" timestamp without time zone DEFAULT now() NOT NULL,
    "deletedAt" timestamp without time zone,
    "deviceId" integer NOT NULL
);
CREATE SEQUENCE public.agent_installations_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;
ALTER SEQUENCE public.agent_installations_id_seq OWNED BY public.agent_installations.id;
CREATE TABLE public.alert_histories (
    id integer NOT NULL,
    "alertId" integer NOT NULL,
    "actorUserId" integer,
    "eventKind" public.alert_histories_eventkind_enum NOT NULL,
    note character varying,
    "createdAt" timestamp without time zone DEFAULT now() NOT NULL
);
CREATE SEQUENCE public.alert_histories_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;
ALTER SEQUENCE public.alert_histories_id_seq OWNED BY public.alert_histories.id;
CREATE TABLE public.alerts (
    id integer NOT NULL,
    "workspaceId" integer NOT NULL,
    "riskFindingId" integer,
    "assignedUserId" integer,
    "alertType" public.alerts_alerttype_enum NOT NULL,
    title character varying NOT NULL,
    severity public.alerts_severity_enum NOT NULL,
    status public.alerts_status_enum DEFAULT 'OPEN'::public.alerts_status_enum NOT NULL,
    "resolvedAt" timestamp without time zone,
    "createdAt" timestamp without time zone DEFAULT now() NOT NULL,
    "updatedAt" timestamp without time zone DEFAULT now() NOT NULL
);
CREATE SEQUENCE public.alerts_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;
ALTER SEQUENCE public.alerts_id_seq OWNED BY public.alerts.id;
CREATE TABLE public."audit-logs" (
    id integer NOT NULL,
    "workspaceId" integer NOT NULL,
    "actorUserId" integer,
    "actorType" public."audit-logs_actortype_enum" DEFAULT 'USER'::public."audit-logs_actortype_enum" NOT NULL,
    action character varying NOT NULL,
    "targetType" character varying NOT NULL,
    "targetId" character varying,
    metadata jsonb,
    "requestId" character varying,
    "sourceIpHash" character varying,
    "occurredAt" timestamp without time zone DEFAULT now() NOT NULL
);
CREATE SEQUENCE public."audit-logs_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;
ALTER SEQUENCE public."audit-logs_id_seq" OWNED BY public."audit-logs".id;
CREATE TABLE public.connector_types (
    id integer NOT NULL,
    slug character varying(64) NOT NULL,
    "displayName" character varying(128) NOT NULL,
    vendor character varying(64) NOT NULL,
    "documentationUrl" character varying(512),
    "createdAt" timestamp without time zone DEFAULT now() NOT NULL,
    "updatedAt" timestamp without time zone DEFAULT now() NOT NULL
);
CREATE SEQUENCE public.connector_types_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;
ALTER SEQUENCE public.connector_types_id_seq OWNED BY public.connector_types.id;
CREATE TABLE public.deletion_requests (
    id integer NOT NULL,
    "workspaceId" integer NOT NULL,
    "requestedBy" integer,
    scope jsonb NOT NULL,
    status public.deletion_requests_status_enum DEFAULT 'PENDING'::public.deletion_requests_status_enum NOT NULL,
    verification jsonb,
    "errorCode" character varying,
    "requestedAt" timestamp without time zone DEFAULT now() NOT NULL,
    "completedAt" timestamp without time zone
);
CREATE SEQUENCE public.deletion_requests_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;
ALTER SEQUENCE public.deletion_requests_id_seq OWNED BY public.deletion_requests.id;
CREATE TABLE public.devices (
    id integer NOT NULL,
    "deviceName" character varying NOT NULL,
    platform character varying NOT NULL,
    "osVersion" character varying NOT NULL,
    "hostName" character varying NOT NULL,
    "deviceStatus" public.devices_devicestatus_enum DEFAULT 'ACTIVE'::public.devices_devicestatus_enum NOT NULL,
    "lastSeenAt" timestamp without time zone DEFAULT now() NOT NULL,
    "revokedAt" timestamp without time zone DEFAULT now() NOT NULL,
    "createdAt" timestamp without time zone DEFAULT now() NOT NULL,
    "updatedAt" timestamp without time zone DEFAULT now() NOT NULL,
    "deletedAt" timestamp without time zone,
    "workspaceId" integer NOT NULL
);
CREATE SEQUENCE public.devices_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;
ALTER SEQUENCE public.devices_id_seq OWNED BY public.devices.id;
CREATE TABLE public.enforcement_action (
    id integer NOT NULL,
    "actionType" public.enforcement_action_actiontype_enum NOT NULL,
    outcome public.enforcement_action_outcome_enum NOT NULL,
    evidence jsonb DEFAULT '{}'::jsonb NOT NULL,
    "performedAt" timestamp with time zone DEFAULT now() NOT NULL,
    "createdAt" timestamp without time zone DEFAULT now() NOT NULL,
    "updatedAt" timestamp without time zone DEFAULT now() NOT NULL,
    "deletedAt" timestamp without time zone,
    "policyDecisionId" integer NOT NULL
);
CREATE SEQUENCE public.enforcement_action_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;
ALTER SEQUENCE public.enforcement_action_id_seq OWNED BY public.enforcement_action.id;
CREATE TABLE public.enrollment_codes (
    id integer NOT NULL,
    "codeHash" character varying(128) NOT NULL,
    "expiresAt" timestamp without time zone NOT NULL,
    "consumedAt" timestamp without time zone,
    "createdByUserId" integer,
    "createdAt" timestamp without time zone DEFAULT now() NOT NULL,
    "deviceId" integer NOT NULL,
    "workspaceId" integer NOT NULL
);
CREATE SEQUENCE public.enrollment_codes_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;
ALTER SEQUENCE public.enrollment_codes_id_seq OWNED BY public.enrollment_codes.id;
CREATE TABLE public.event_attributes (
    id integer NOT NULL,
    "attributeKey" character varying(128) NOT NULL,
    "valueType" character varying(32) NOT NULL,
    "stringValue" text,
    "numericValue" double precision,
    "booleanValue" boolean,
    "datetimeValue" timestamp with time zone,
    "isSensitive" boolean DEFAULT false NOT NULL,
    "isRedacted" boolean DEFAULT false NOT NULL,
    "eventId" integer NOT NULL
);
CREATE SEQUENCE public.event_attributes_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;
ALTER SEQUENCE public.event_attributes_id_seq OWNED BY public.event_attributes.id;
CREATE TABLE public.event_sources (
    id integer NOT NULL,
    "sourceKind" character varying(64) NOT NULL,
    "sourceVersion" character varying(32) DEFAULT '1.0.0'::character varying NOT NULL,
    "sourceInstance" character varying(128),
    "createdAt" timestamp without time zone DEFAULT now() NOT NULL,
    "integrationsId" integer
);
CREATE SEQUENCE public.event_sources_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;
ALTER SEQUENCE public.event_sources_id_seq OWNED BY public.event_sources.id;
CREATE TABLE public.event_types (
    id integer NOT NULL,
    code character varying(64) NOT NULL,
    name character varying(128) NOT NULL,
    category character varying(64) NOT NULL,
    description text,
    "createdAt" timestamp without time zone DEFAULT now() NOT NULL,
    "updatedAt" timestamp without time zone DEFAULT now() NOT NULL
);
CREATE SEQUENCE public.event_types_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;
ALTER SEQUENCE public.event_types_id_seq OWNED BY public.event_types.id;
CREATE TABLE public.events (
    id integer NOT NULL,
    "eventId" uuid NOT NULL,
    "deviceId" character varying(128) NOT NULL,
    "occurredAt" timestamp with time zone NOT NULL,
    "receivedAt" timestamp without time zone DEFAULT now() NOT NULL,
    severity character varying(32) DEFAULT 'INFO'::character varying NOT NULL,
    confidence character varying(32) DEFAULT 'HIGH'::character varying NOT NULL,
    summary character varying(1024) NOT NULL,
    "payloadReference" character varying(512),
    "correlationId" character varying(128),
    "schemaVersion" character varying(32) DEFAULT '1.0.0'::character varying NOT NULL,
    "dedupeKey" character varying(128) NOT NULL,
    "createdAt" timestamp without time zone DEFAULT now() NOT NULL,
    "workspaceId" integer NOT NULL,
    "integrationId" integer,
    "eventTypeId" integer NOT NULL,
    "eventSourceId" integer
);
CREATE SEQUENCE public.events_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;
ALTER SEQUENCE public.events_id_seq OWNED BY public.events.id;
CREATE TABLE public.export_jobs (
    id integer NOT NULL,
    "workspaceId" integer NOT NULL,
    "requestedBy" integer,
    format public.export_jobs_format_enum NOT NULL,
    filters jsonb NOT NULL,
    status public.export_jobs_status_enum DEFAULT 'PENDING'::public.export_jobs_status_enum NOT NULL,
    "fileReference" character varying,
    "errorCode" character varying,
    "requestedAt" timestamp without time zone DEFAULT now() NOT NULL,
    "completedAt" timestamp without time zone,
    "expiresAt" timestamp without time zone
);
CREATE SEQUENCE public.export_jobs_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;
ALTER SEQUENCE public.export_jobs_id_seq OWNED BY public.export_jobs.id;
CREATE TABLE public.findings (
    id integer NOT NULL,
    "locationReference" character varying NOT NULL,
    confidence numeric(4,0) NOT NULL,
    "matchCount" integer NOT NULL,
    "maskedEvidence" character varying,
    status public.findings_status_enum DEFAULT 'OPEN'::public.findings_status_enum NOT NULL,
    recemmendation text,
    "DetectedAt" timestamp without time zone NOT NULL,
    "createdAt" timestamp without time zone DEFAULT now() NOT NULL,
    "updatedAt" timestamp without time zone DEFAULT now() NOT NULL,
    "deletedAt" timestamp without time zone,
    "eventId" integer NOT NULL,
    "sensetiveDataTypeId" integer NOT NULL
);
CREATE SEQUENCE public.findings_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;
ALTER SEQUENCE public.findings_id_seq OWNED BY public.findings.id;
CREATE TABLE public.integration_capabilities (
    id integer NOT NULL,
    "capabilityCode" character varying(64) NOT NULL,
    availability character varying(32) DEFAULT 'observed'::character varying NOT NULL,
    "evidenceSource" character varying(64) DEFAULT 'hook'::character varying NOT NULL,
    "observedAt" timestamp without time zone DEFAULT now() NOT NULL,
    details jsonb,
    "integrationId" integer NOT NULL
);
CREATE SEQUENCE public.integration_capabilities_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;
ALTER SEQUENCE public.integration_capabilities_id_seq OWNED BY public.integration_capabilities.id;
CREATE TABLE public.integrations (
    id integer NOT NULL,
    "deviceId" character varying(128),
    "displayName" character varying(128) NOT NULL,
    version character varying(32) DEFAULT '1.0.0'::character varying NOT NULL,
    status public.integrations_status_enum DEFAULT 'ACTIVE'::public.integrations_status_enum NOT NULL,
    "secretReference" character varying(256),
    "connectedAt" timestamp with time zone,
    "disconnectedAt" timestamp with time zone,
    "createdAt" timestamp without time zone DEFAULT now() NOT NULL,
    "updatedAt" timestamp without time zone DEFAULT now() NOT NULL,
    "deletedAt" timestamp without time zone,
    "workspaceId" integer NOT NULL,
    "connectorTypeId" integer NOT NULL
);
CREATE SEQUENCE public.integrations_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;
ALTER SEQUENCE public.integrations_id_seq OWNED BY public.integrations.id;
CREATE TABLE public.policy (
    id integer NOT NULL,
    name character varying(120) NOT NULL,
    description text,
    status public.policy_status_enum DEFAULT 'DISABLED'::public.policy_status_enum NOT NULL,
    priority integer NOT NULL,
    "createdAt" timestamp without time zone DEFAULT now() NOT NULL,
    "updatedAt" timestamp without time zone DEFAULT now() NOT NULL,
    "deletedAt" timestamp without time zone,
    "workspaceId" integer NOT NULL,
    "createBy" integer NOT NULL
);
CREATE TABLE public.policy_decision (
    id integer NOT NULL,
    decision public.policy_decision_decision_enum NOT NULL,
    reason text NOT NULL,
    "evaluationStatus" public.policy_decision_evaluationstatus_enum NOT NULL,
    "evaluationLatencyMs" integer NOT NULL,
    "evaluatedAt" timestamp without time zone DEFAULT now() NOT NULL,
    "updatedAt" timestamp without time zone DEFAULT now() NOT NULL,
    "deletedAt" timestamp without time zone,
    "eventId" integer NOT NULL,
    "policyVersionId" integer NOT NULL
);
CREATE SEQUENCE public.policy_decision_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;
ALTER SEQUENCE public.policy_decision_id_seq OWNED BY public.policy_decision.id;
CREATE SEQUENCE public.policy_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;
ALTER SEQUENCE public.policy_id_seq OWNED BY public.policy.id;
CREATE TABLE public.policy_rules (
    id integer NOT NULL,
    "ruleType" public.policy_rules_ruletype_enum NOT NULL,
    condition jsonb NOT NULL,
    effect public.policy_rules_effect_enum NOT NULL,
    "actionConfig" jsonb,
    enabled boolean DEFAULT true NOT NULL,
    "position" integer DEFAULT 0 NOT NULL,
    "policyversionId" integer NOT NULL
);
CREATE SEQUENCE public.policy_rules_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;
ALTER SEQUENCE public.policy_rules_id_seq OWNED BY public.policy_rules.id;
CREATE TABLE public.policy_versions (
    id integer NOT NULL,
    "versionNumber" integer NOT NULL,
    "definitionSnapshot" jsonb NOT NULL,
    "createdAt" timestamp without time zone DEFAULT now() NOT NULL,
    "updatedAt" timestamp without time zone DEFAULT now() NOT NULL,
    "deletedAt" timestamp without time zone,
    policy_id integer NOT NULL,
    "createBy" integer NOT NULL
);
CREATE SEQUENCE public.policy_versions_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;
ALTER SEQUENCE public.policy_versions_id_seq OWNED BY public.policy_versions.id;
CREATE TABLE public.report_runs (
    id integer NOT NULL,
    "reportId" integer NOT NULL,
    "requestedBy" integer,
    status public.report_runs_status_enum DEFAULT 'PENDING'::public.report_runs_status_enum NOT NULL,
    "resultReference" character varying(512),
    "errorCode" character varying(256),
    "startedAt" timestamp with time zone,
    "completedAt" timestamp with time zone,
    "createdAt" timestamp without time zone DEFAULT now() NOT NULL
);
CREATE SEQUENCE public.report_runs_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;
ALTER SEQUENCE public.report_runs_id_seq OWNED BY public.report_runs.id;
CREATE TABLE public.reports (
    id integer NOT NULL,
    "workspaceId" integer NOT NULL,
    "createdBy" integer,
    title character varying(160) NOT NULL,
    definition jsonb NOT NULL,
    "createdAt" timestamp without time zone DEFAULT now() NOT NULL,
    "updatedAt" timestamp without time zone DEFAULT now() NOT NULL,
    "deletedAt" timestamp without time zone
);
CREATE SEQUENCE public.reports_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;
ALTER SEQUENCE public.reports_id_seq OWNED BY public.reports.id;
CREATE TABLE public.retention_settings (
    id integer NOT NULL,
    "workspaceId" integer NOT NULL,
    "updatedBy" integer,
    "entityType" public.retention_settings_entitytype_enum NOT NULL,
    "retentionDays" integer NOT NULL,
    enabled boolean DEFAULT true NOT NULL,
    "createdAt" timestamp without time zone DEFAULT now() NOT NULL,
    "updatedAt" timestamp without time zone DEFAULT now() NOT NULL
);
CREATE SEQUENCE public.retention_settings_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;
ALTER SEQUENCE public.retention_settings_id_seq OWNED BY public.retention_settings.id;
CREATE TABLE public.risk_findings (
    id integer NOT NULL,
    "riskScore" integer NOT NULL,
    severity public.risk_findings_severity_enum NOT NULL,
    explanation text NOT NULL,
    "createdAt" timestamp without time zone DEFAULT now() NOT NULL,
    "updatedAt" timestamp without time zone DEFAULT now() NOT NULL,
    "deletedAt" timestamp without time zone,
    "eventId" integer NOT NULL,
    "riskRuleId" integer NOT NULL
);
CREATE SEQUENCE public.risk_findings_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;
ALTER SEQUENCE public.risk_findings_id_seq OWNED BY public.risk_findings.id;
CREATE TABLE public.risk_rules (
    id integer NOT NULL,
    name character varying(150) NOT NULL,
    condition jsonb DEFAULT '{}'::jsonb NOT NULL,
    "scoreDelta" integer DEFAULT 0 NOT NULL,
    severity public.risk_rules_severity_enum NOT NULL,
    enabled boolean DEFAULT true NOT NULL,
    "createdAt" timestamp without time zone DEFAULT now() NOT NULL,
    "updatedAt" timestamp without time zone DEFAULT now() NOT NULL,
    "deletedAt" timestamp without time zone,
    "workspaceId" integer NOT NULL
);
CREATE SEQUENCE public.risk_rules_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;
ALTER SEQUENCE public.risk_rules_id_seq OWNED BY public.risk_rules.id;
CREATE TABLE public."sensitive-data-type" (
    id integer NOT NULL,
    code character varying NOT NULL,
    name character varying NOT NULL,
    "detectorKing" character varying NOT NULL,
    severity character varying NOT NULL,
    description character varying NOT NULL,
    "createdAt" timestamp without time zone DEFAULT now() NOT NULL,
    "updatedAt" timestamp without time zone DEFAULT now() NOT NULL,
    "deletedAt" timestamp without time zone
);
CREATE SEQUENCE public."sensitive-data-type_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;
ALTER SEQUENCE public."sensitive-data-type_id_seq" OWNED BY public."sensitive-data-type".id;
CREATE TABLE public.users (
    id integer NOT NULL,
    email character varying NOT NULL,
    username character varying NOT NULL,
    "passwordHash" character varying NOT NULL,
    "displayName" character varying NOT NULL,
    role public.users_role_enum NOT NULL,
    "accountStatus" public.users_accountstatus_enum DEFAULT 'PENDING_VERIFICATION'::public.users_accountstatus_enum NOT NULL,
    "emailVerifiedAt" timestamp without time zone,
    "lastLoginAt" timestamp without time zone,
    "createdAt" timestamp without time zone DEFAULT now() NOT NULL,
    "updatedAt" timestamp without time zone DEFAULT now() NOT NULL,
    "deletedAt" timestamp without time zone
);
CREATE SEQUENCE public.users_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;
ALTER SEQUENCE public.users_id_seq OWNED BY public.users.id;
CREATE TABLE public.workspace_members (
    id integer NOT NULL,
    role public.workspace_members_role_enum NOT NULL,
    "joinedAt" timestamp without time zone DEFAULT now() NOT NULL,
    "createdAt" timestamp without time zone DEFAULT now() NOT NULL,
    "updatedAt" timestamp without time zone DEFAULT now() NOT NULL,
    "deletedAt" timestamp without time zone,
    "workspaceId" integer NOT NULL,
    "userId" integer NOT NULL
);
CREATE SEQUENCE public.workspace_members_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;
ALTER SEQUENCE public.workspace_members_id_seq OWNED BY public.workspace_members.id;
CREATE TABLE public.workspaces (
    id integer NOT NULL,
    name character varying NOT NULL,
    "workspaceType" public.workspaces_workspacetype_enum DEFAULT 'PERSONAL'::public.workspaces_workspacetype_enum NOT NULL,
    "workspaceStatus" public.workspaces_workspacestatus_enum DEFAULT 'ACTIVE'::public.workspaces_workspacestatus_enum NOT NULL,
    "createdAt" timestamp without time zone DEFAULT now() NOT NULL,
    "updatedAt" timestamp without time zone DEFAULT now() NOT NULL,
    "deletedAt" timestamp without time zone,
    "ownerUserId" integer NOT NULL
);
CREATE SEQUENCE public.workspaces_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;
ALTER SEQUENCE public.workspaces_id_seq OWNED BY public.workspaces.id;
ALTER TABLE ONLY public.agent_credentials ALTER COLUMN id SET DEFAULT nextval('public.agent_credentials_id_seq'::regclass);
ALTER TABLE ONLY public.agent_installations ALTER COLUMN id SET DEFAULT nextval('public.agent_installations_id_seq'::regclass);
ALTER TABLE ONLY public.alert_histories ALTER COLUMN id SET DEFAULT nextval('public.alert_histories_id_seq'::regclass);
ALTER TABLE ONLY public.alerts ALTER COLUMN id SET DEFAULT nextval('public.alerts_id_seq'::regclass);
ALTER TABLE ONLY public."audit-logs" ALTER COLUMN id SET DEFAULT nextval('public."audit-logs_id_seq"'::regclass);
ALTER TABLE ONLY public.connector_types ALTER COLUMN id SET DEFAULT nextval('public.connector_types_id_seq'::regclass);
ALTER TABLE ONLY public.deletion_requests ALTER COLUMN id SET DEFAULT nextval('public.deletion_requests_id_seq'::regclass);
ALTER TABLE ONLY public.devices ALTER COLUMN id SET DEFAULT nextval('public.devices_id_seq'::regclass);
ALTER TABLE ONLY public.enforcement_action ALTER COLUMN id SET DEFAULT nextval('public.enforcement_action_id_seq'::regclass);
ALTER TABLE ONLY public.enrollment_codes ALTER COLUMN id SET DEFAULT nextval('public.enrollment_codes_id_seq'::regclass);
ALTER TABLE ONLY public.event_attributes ALTER COLUMN id SET DEFAULT nextval('public.event_attributes_id_seq'::regclass);
ALTER TABLE ONLY public.event_sources ALTER COLUMN id SET DEFAULT nextval('public.event_sources_id_seq'::regclass);
ALTER TABLE ONLY public.event_types ALTER COLUMN id SET DEFAULT nextval('public.event_types_id_seq'::regclass);
ALTER TABLE ONLY public.events ALTER COLUMN id SET DEFAULT nextval('public.events_id_seq'::regclass);
ALTER TABLE ONLY public.export_jobs ALTER COLUMN id SET DEFAULT nextval('public.export_jobs_id_seq'::regclass);
ALTER TABLE ONLY public.findings ALTER COLUMN id SET DEFAULT nextval('public.findings_id_seq'::regclass);
ALTER TABLE ONLY public.integration_capabilities ALTER COLUMN id SET DEFAULT nextval('public.integration_capabilities_id_seq'::regclass);
ALTER TABLE ONLY public.integrations ALTER COLUMN id SET DEFAULT nextval('public.integrations_id_seq'::regclass);
ALTER TABLE ONLY public.policy ALTER COLUMN id SET DEFAULT nextval('public.policy_id_seq'::regclass);
ALTER TABLE ONLY public.policy_decision ALTER COLUMN id SET DEFAULT nextval('public.policy_decision_id_seq'::regclass);
ALTER TABLE ONLY public.policy_rules ALTER COLUMN id SET DEFAULT nextval('public.policy_rules_id_seq'::regclass);
ALTER TABLE ONLY public.policy_versions ALTER COLUMN id SET DEFAULT nextval('public.policy_versions_id_seq'::regclass);
ALTER TABLE ONLY public.report_runs ALTER COLUMN id SET DEFAULT nextval('public.report_runs_id_seq'::regclass);
ALTER TABLE ONLY public.reports ALTER COLUMN id SET DEFAULT nextval('public.reports_id_seq'::regclass);
ALTER TABLE ONLY public.retention_settings ALTER COLUMN id SET DEFAULT nextval('public.retention_settings_id_seq'::regclass);
ALTER TABLE ONLY public.risk_findings ALTER COLUMN id SET DEFAULT nextval('public.risk_findings_id_seq'::regclass);
ALTER TABLE ONLY public.risk_rules ALTER COLUMN id SET DEFAULT nextval('public.risk_rules_id_seq'::regclass);
ALTER TABLE ONLY public."sensitive-data-type" ALTER COLUMN id SET DEFAULT nextval('public."sensitive-data-type_id_seq"'::regclass);
ALTER TABLE ONLY public.users ALTER COLUMN id SET DEFAULT nextval('public.users_id_seq'::regclass);
ALTER TABLE ONLY public.workspace_members ALTER COLUMN id SET DEFAULT nextval('public.workspace_members_id_seq'::regclass);
ALTER TABLE ONLY public.workspaces ALTER COLUMN id SET DEFAULT nextval('public.workspaces_id_seq'::regclass);
ALTER TABLE ONLY public."audit-logs"
    ADD CONSTRAINT "PK_04aec56387683ba0551d04686d8" PRIMARY KEY (id);
ALTER TABLE ONLY public.workspaces
    ADD CONSTRAINT "PK_098656ae401f3e1a4586f47fd8e" PRIMARY KEY (id);
ALTER TABLE ONLY public.policy_versions
    ADD CONSTRAINT "PK_125d2970fc66a316f84af16812e" PRIMARY KEY (id);
ALTER TABLE ONLY public.event_attributes
    ADD CONSTRAINT "PK_199f414588d4e040d4cacbf5f10" PRIMARY KEY (id);
ALTER TABLE ONLY public.enrollment_codes
    ADD CONSTRAINT "PK_1cb09f5a923989689352cd109a2" PRIMARY KEY (id);
ALTER TABLE ONLY public.policy_decision
    ADD CONSTRAINT "PK_1fc3b3001d289840eaf6924bae4" PRIMARY KEY (id);
ALTER TABLE ONLY public.agent_credentials
    ADD CONSTRAINT "PK_1fe0ccf5d2193e832d0a445fba4" PRIMARY KEY (id);
ALTER TABLE ONLY public.workspace_members
    ADD CONSTRAINT "PK_22ab43ac5865cd62769121d2bc4" PRIMARY KEY (id);
ALTER TABLE ONLY public.export_jobs
    ADD CONSTRAINT "PK_3044ce6f1c6af24058ee609e063" PRIMARY KEY (id);
ALTER TABLE ONLY public.integration_capabilities
    ADD CONSTRAINT "PK_379463e46df9d9fcb0aee605f94" PRIMARY KEY (id);
ALTER TABLE ONLY public.events
    ADD CONSTRAINT "PK_40731c7151fe4be3116e45ddf73" PRIMARY KEY (id);
ALTER TABLE ONLY public.agent_installations
    ADD CONSTRAINT "PK_487f2958699fdbb10218238ad62" PRIMARY KEY (id);
ALTER TABLE ONLY public."sensitive-data-type"
    ADD CONSTRAINT "PK_4d6be9dc6dc22c6ca1bdf0fd187" PRIMARY KEY (id);
ALTER TABLE ONLY public.alerts
    ADD CONSTRAINT "PK_60f895662df096bfcdfab7f4b96" PRIMARY KEY (id);
ALTER TABLE ONLY public.enforcement_action
    ADD CONSTRAINT "PK_628bb9b94668d4be2aca50758ad" PRIMARY KEY (id);
ALTER TABLE ONLY public.policy_rules
    ADD CONSTRAINT "PK_64c7f7b8bb8abd8351075e774b9" PRIMARY KEY (id);
ALTER TABLE ONLY public.alert_histories
    ADD CONSTRAINT "PK_7f91617502b75a9a1051f61d4d1" PRIMARY KEY (id);
ALTER TABLE ONLY public.policy
    ADD CONSTRAINT "PK_9917b0c5e4286703cc656b1d39f" PRIMARY KEY (id);
ALTER TABLE ONLY public.integrations
    ADD CONSTRAINT "PK_9adcdc6d6f3922535361ce641e8" PRIMARY KEY (id);
ALTER TABLE ONLY public.risk_rules
    ADD CONSTRAINT "PK_9cdeaf5264816f3133efc58fd0a" PRIMARY KEY (id);
ALTER TABLE ONLY public.users
    ADD CONSTRAINT "PK_a3ffb1c0c8416b9fc6f907b7433" PRIMARY KEY (id);
ALTER TABLE ONLY public.findings
    ADD CONSTRAINT "PK_ae9807d6293c23c13ff8804d09c" PRIMARY KEY (id);
ALTER TABLE ONLY public.event_sources
    ADD CONSTRAINT "PK_b0129e201a1275fbc2ef2ae3718" PRIMARY KEY (id);
ALTER TABLE ONLY public.devices
    ADD CONSTRAINT "PK_b1514758245c12daf43486dd1f0" PRIMARY KEY (id);
ALTER TABLE ONLY public.connector_types
    ADD CONSTRAINT "PK_b8e709a4f443de074195af6ff97" PRIMARY KEY (id);
ALTER TABLE ONLY public.retention_settings
    ADD CONSTRAINT "PK_ba0941ea3e43235c88387d87aa8" PRIMARY KEY (id);
ALTER TABLE ONLY public.reports
    ADD CONSTRAINT "PK_d9013193989303580053c0b5ef6" PRIMARY KEY (id);
ALTER TABLE ONLY public.risk_findings
    ADD CONSTRAINT "PK_ddf5d08ec0e33619f8677795ede" PRIMARY KEY (id);
ALTER TABLE ONLY public.report_runs
    ADD CONSTRAINT "PK_ec9cd6617ae677b28700451a9b3" PRIMARY KEY (id);
ALTER TABLE ONLY public.deletion_requests
    ADD CONSTRAINT "PK_f8ee986c713abeb93129e4bab0b" PRIMARY KEY (id);
ALTER TABLE ONLY public.event_types
    ADD CONSTRAINT "PK_ffe6b2d60596409fb08fb13830d" PRIMARY KEY (id);
ALTER TABLE ONLY public.events
    ADD CONSTRAINT "UQ_3ab343cc329e0422750311b3016" UNIQUE ("dedupeKey");`);
 }
 async down(){throw new Error('Restore the pre-migration backup; automatic schema destruction disabled')}
}
