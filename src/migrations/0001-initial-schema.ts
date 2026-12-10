import type { MailMigration } from './migration.types.js';

export const migration0001: MailMigration = {
  version: 1,
  name: 'initial-schema',
  statements: [
    `
    CREATE TABLE mail.ProviderAccount (
      Id int IDENTITY(1,1) NOT NULL CONSTRAINT PK_ProviderAccount PRIMARY KEY,
      Code nvarchar(50) NOT NULL CONSTRAINT UQ_ProviderAccount_Code UNIQUE,
      Name nvarchar(100) NOT NULL,
      ProviderType varchar(20) NOT NULL
        CONSTRAINT CK_ProviderAccount_ProviderType CHECK (ProviderType IN ('SMTP', 'MS_GRAPH')),
      Settings nvarchar(max) NOT NULL CONSTRAINT DF_ProviderAccount_Settings DEFAULT ('{}')
        CONSTRAINT CK_ProviderAccount_Settings CHECK (ISJSON(Settings) = 1),
      SecretCipher varbinary(max) NULL,
      SecretKeyVersion tinyint NULL,
      SecretExpiresAt date NULL,
      FromAddress nvarchar(320) NOT NULL,
      FromName nvarchar(150) NULL,
      ReplyToAddress nvarchar(320) NULL,
      MaxMessagesPerMinute int NULL
        CONSTRAINT CK_ProviderAccount_MaxMessagesPerMinute CHECK (MaxMessagesPerMinute > 0),
      MaxRecipientsPerDay int NULL
        CONSTRAINT CK_ProviderAccount_MaxRecipientsPerDay CHECK (MaxRecipientsPerDay > 0),
      MaxMessageSizeKb int NULL
        CONSTRAINT CK_ProviderAccount_MaxMessageSizeKb CHECK (MaxMessageSizeKb > 0),
      IsEnabled bit NOT NULL CONSTRAINT DF_ProviderAccount_IsEnabled DEFAULT (1),
      HealthStatus varchar(20) NOT NULL CONSTRAINT DF_ProviderAccount_HealthStatus DEFAULT ('UNTESTED')
        CONSTRAINT CK_ProviderAccount_HealthStatus CHECK (HealthStatus IN ('UNTESTED', 'OK', 'ERROR')),
      LastTestAt datetime2(3) NULL,
      LastTestBy nvarchar(100) NULL,
      LastError nvarchar(2000) NULL,
      LastErrorAt datetime2(3) NULL,
      CreatedAt datetime2(3) NOT NULL CONSTRAINT DF_ProviderAccount_CreatedAt DEFAULT (SYSUTCDATETIME()),
      CreatedBy nvarchar(100) NOT NULL,
      UpdatedAt datetime2(3) NULL,
      UpdatedBy nvarchar(100) NULL,
      RowVersion rowversion NOT NULL,
      ValidFrom datetime2(3) GENERATED ALWAYS AS ROW START HIDDEN NOT NULL,
      ValidTo datetime2(3) GENERATED ALWAYS AS ROW END HIDDEN NOT NULL,
      PERIOD FOR SYSTEM_TIME (ValidFrom, ValidTo),
      CONSTRAINT CK_ProviderAccount_Secret CHECK (
        (SecretCipher IS NULL AND SecretKeyVersion IS NULL)
        OR (SecretCipher IS NOT NULL AND SecretKeyVersion IS NOT NULL))
    ) WITH (SYSTEM_VERSIONING = ON (HISTORY_TABLE = mail.ProviderAccountHistory));
    `,
    `
    CREATE TABLE mail.RoutingPolicy (
      Id int IDENTITY(1,1) NOT NULL CONSTRAINT PK_RoutingPolicy PRIMARY KEY,
      Code nvarchar(50) NOT NULL CONSTRAINT UQ_RoutingPolicy_Code UNIQUE,
      Name nvarchar(100) NOT NULL,
      Strategy varchar(30) NOT NULL CONSTRAINT DF_RoutingPolicy_Strategy DEFAULT ('ACTIVE_PROVIDER')
        CONSTRAINT CK_RoutingPolicy_Strategy CHECK (Strategy IN ('ACTIVE_PROVIDER', 'PRIORITY_FALLBACK', 'WEIGHTED')),
      Category varchar(30) NULL
        CONSTRAINT CK_RoutingPolicy_Category CHECK (Category IN ('TRANSACTIONAL', 'NOTIFICATION', 'BULK')),
      IsActive bit NOT NULL CONSTRAINT DF_RoutingPolicy_IsActive DEFAULT (1),
      MaxAttempts tinyint NOT NULL CONSTRAINT DF_RoutingPolicy_MaxAttempts DEFAULT (5)
        CONSTRAINT CK_RoutingPolicy_MaxAttempts CHECK (MaxAttempts BETWEEN 1 AND 20),
      RetryDelaysSeconds varchar(100) NOT NULL
        CONSTRAINT DF_RoutingPolicy_RetryDelaysSeconds DEFAULT ('60,300,900,3600'),
      RetryOnAmbiguous bit NOT NULL CONSTRAINT DF_RoutingPolicy_RetryOnAmbiguous DEFAULT (1),
      BulkRateSharePercent tinyint NOT NULL CONSTRAINT DF_RoutingPolicy_BulkRateSharePercent DEFAULT (80)
        CONSTRAINT CK_RoutingPolicy_BulkRateSharePercent CHECK (BulkRateSharePercent BETWEEN 1 AND 100),
      CreatedAt datetime2(3) NOT NULL CONSTRAINT DF_RoutingPolicy_CreatedAt DEFAULT (SYSUTCDATETIME()),
      CreatedBy nvarchar(100) NOT NULL,
      UpdatedAt datetime2(3) NULL,
      UpdatedBy nvarchar(100) NULL,
      RowVersion rowversion NOT NULL,
      ValidFrom datetime2(3) GENERATED ALWAYS AS ROW START HIDDEN NOT NULL,
      ValidTo datetime2(3) GENERATED ALWAYS AS ROW END HIDDEN NOT NULL,
      PERIOD FOR SYSTEM_TIME (ValidFrom, ValidTo)
    ) WITH (SYSTEM_VERSIONING = ON (HISTORY_TABLE = mail.RoutingPolicyHistory));
    `,
    `
    CREATE TABLE mail.RoutingPolicyMember (
      PolicyId int NOT NULL,
      ProviderAccountId int NOT NULL,
      Priority smallint NOT NULL CONSTRAINT DF_RoutingPolicyMember_Priority DEFAULT (1)
        CONSTRAINT CK_RoutingPolicyMember_Priority CHECK (Priority >= 1),
      Weight smallint NOT NULL CONSTRAINT DF_RoutingPolicyMember_Weight DEFAULT (100)
        CONSTRAINT CK_RoutingPolicyMember_Weight CHECK (Weight >= 0),
      IsEnabled bit NOT NULL CONSTRAINT DF_RoutingPolicyMember_IsEnabled DEFAULT (1),
      CreatedAt datetime2(3) NOT NULL CONSTRAINT DF_RoutingPolicyMember_CreatedAt DEFAULT (SYSUTCDATETIME()),
      CreatedBy nvarchar(100) NOT NULL,
      UpdatedAt datetime2(3) NULL,
      UpdatedBy nvarchar(100) NULL,
      RowVersion rowversion NOT NULL,
      ValidFrom datetime2(3) GENERATED ALWAYS AS ROW START HIDDEN NOT NULL,
      ValidTo datetime2(3) GENERATED ALWAYS AS ROW END HIDDEN NOT NULL,
      PERIOD FOR SYSTEM_TIME (ValidFrom, ValidTo),
      CONSTRAINT PK_RoutingPolicyMember PRIMARY KEY (PolicyId, ProviderAccountId),
      CONSTRAINT FK_RoutingPolicyMember_PolicyId FOREIGN KEY (PolicyId)
        REFERENCES mail.RoutingPolicy (Id),
      CONSTRAINT FK_RoutingPolicyMember_ProviderAccountId FOREIGN KEY (ProviderAccountId)
        REFERENCES mail.ProviderAccount (Id)
    ) WITH (SYSTEM_VERSIONING = ON (HISTORY_TABLE = mail.RoutingPolicyMemberHistory));
    `,
    `
    CREATE TABLE mail.MailBatch (
      Id bigint IDENTITY(1,1) NOT NULL CONSTRAINT PK_MailBatch PRIMARY KEY,
      PublicId uniqueidentifier NOT NULL CONSTRAINT DF_MailBatch_PublicId DEFAULT (NEWSEQUENTIALID())
        CONSTRAINT UQ_MailBatch_PublicId UNIQUE,
      Label nvarchar(200) NOT NULL,
      Category varchar(30) NOT NULL CONSTRAINT DF_MailBatch_Category DEFAULT ('BULK')
        CONSTRAINT CK_MailBatch_Category CHECK (Category IN ('TRANSACTIONAL', 'NOTIFICATION', 'BULK')),
      SourceModule varchar(50) NOT NULL,
      SourceReference nvarchar(100) NULL,
      TotalCount int NOT NULL CONSTRAINT CK_MailBatch_TotalCount CHECK (TotalCount >= 0),
      Status varchar(20) NOT NULL CONSTRAINT DF_MailBatch_Status DEFAULT ('IN_PROGRESS')
        CONSTRAINT CK_MailBatch_Status CHECK (Status IN ('IN_PROGRESS', 'COMPLETED', 'CANCELLED')),
      CreatedAt datetime2(3) NOT NULL CONSTRAINT DF_MailBatch_CreatedAt DEFAULT (SYSUTCDATETIME()),
      CreatedBy nvarchar(100) NOT NULL,
      CompletedAt datetime2(3) NULL,
      CancelledAt datetime2(3) NULL,
      CancelledBy nvarchar(100) NULL
    );
    `,
    `
    CREATE TABLE mail.Message (
      Id bigint IDENTITY(1,1) NOT NULL CONSTRAINT PK_Message PRIMARY KEY,
      PublicId uniqueidentifier NOT NULL CONSTRAINT DF_Message_PublicId DEFAULT (NEWSEQUENTIALID())
        CONSTRAINT UQ_Message_PublicId UNIQUE,
      BatchId bigint NULL CONSTRAINT FK_Message_BatchId REFERENCES mail.MailBatch (Id),
      IdempotencyKey nvarchar(100) NULL,
      Category varchar(30) NOT NULL
        CONSTRAINT CK_Message_Category CHECK (Category IN ('TRANSACTIONAL', 'NOTIFICATION', 'BULK')),
      SourceModule varchar(50) NOT NULL,
      SourceReference nvarchar(100) NULL,
      Priority tinyint NOT NULL CONSTRAINT DF_Message_Priority DEFAULT (5)
        CONSTRAINT CK_Message_Priority CHECK (Priority BETWEEN 1 AND 9),
      ReplyToAddress nvarchar(320) NULL,
      Subject nvarchar(500) NOT NULL,
      BodyHtml nvarchar(max) NULL,
      BodyText nvarchar(max) NULL,
      Status varchar(20) NOT NULL CONSTRAINT DF_Message_Status DEFAULT ('PENDING')
        CONSTRAINT CK_Message_Status CHECK (Status IN
          ('PENDING', 'PROCESSING', 'SENT', 'FAILED', 'SUPPRESSED', 'CANCELLED')),
      AttemptCount tinyint NOT NULL CONSTRAINT DF_Message_AttemptCount DEFAULT (0)
        CONSTRAINT CK_Message_AttemptCount CHECK (AttemptCount >= 0),
      NextAttemptAt datetime2(3) NOT NULL CONSTRAINT DF_Message_NextAttemptAt DEFAULT (SYSUTCDATETIME()),
      LockedBy nvarchar(100) NULL,
      LockedUntil datetime2(3) NULL,
      PolicyId int NULL CONSTRAINT FK_Message_PolicyId REFERENCES mail.RoutingPolicy (Id),
      SentViaAccountId int NULL CONSTRAINT FK_Message_SentViaAccountId REFERENCES mail.ProviderAccount (Id),
      ProviderMessageId nvarchar(200) NULL,
      SentAt datetime2(3) NULL,
      LastErrorClass varchar(30) NULL
        CONSTRAINT CK_Message_LastErrorClass CHECK (LastErrorClass IN
          ('TRANSIENT', 'THROTTLED', 'AUTH', 'RECIPIENT_REJECTED', 'CONTENT_REJECTED', 'AMBIGUOUS')),
      LastError nvarchar(2000) NULL,
      CancelledBy nvarchar(100) NULL,
      CreatedAt datetime2(3) NOT NULL CONSTRAINT DF_Message_CreatedAt DEFAULT (SYSUTCDATETIME()),
      CreatedBy nvarchar(100) NOT NULL,
      ContentPurgedAt datetime2(3) NULL,
      CONSTRAINT CK_Message_Body CHECK (
        ContentPurgedAt IS NOT NULL OR BodyHtml IS NOT NULL OR BodyText IS NOT NULL)
    );
    `,
    `
    CREATE TABLE mail.MessageRecipient (
      Id bigint IDENTITY(1,1) NOT NULL CONSTRAINT PK_MessageRecipient PRIMARY KEY,
      MessageId bigint NOT NULL
        CONSTRAINT FK_MessageRecipient_MessageId REFERENCES mail.Message (Id) ON DELETE CASCADE,
      Kind varchar(3) NOT NULL CONSTRAINT DF_MessageRecipient_Kind DEFAULT ('TO')
        CONSTRAINT CK_MessageRecipient_Kind CHECK (Kind IN ('TO', 'CC', 'BCC')),
      Email nvarchar(320) NOT NULL,
      DisplayName nvarchar(150) NULL
    );
    `,
    `
    CREATE TABLE mail.MessageAttachment (
      Id bigint IDENTITY(1,1) NOT NULL CONSTRAINT PK_MessageAttachment PRIMARY KEY,
      MessageId bigint NOT NULL
        CONSTRAINT FK_MessageAttachment_MessageId REFERENCES mail.Message (Id) ON DELETE CASCADE,
      FileName nvarchar(255) NOT NULL,
      ContentType varchar(100) NOT NULL,
      SizeBytes int NOT NULL CONSTRAINT CK_MessageAttachment_SizeBytes CHECK (SizeBytes >= 0),
      StorageKey nvarchar(400) NOT NULL,
      ContentId nvarchar(100) NULL
    );
    `,
    `
    CREATE TABLE mail.DeliveryAttempt (
      Id bigint IDENTITY(1,1) NOT NULL CONSTRAINT PK_DeliveryAttempt PRIMARY KEY,
      MessageId bigint NOT NULL
        CONSTRAINT FK_DeliveryAttempt_MessageId REFERENCES mail.Message (Id) ON DELETE CASCADE,
      AttemptNo tinyint NOT NULL CONSTRAINT CK_DeliveryAttempt_AttemptNo CHECK (AttemptNo >= 1),
      ProviderAccountId int NOT NULL
        CONSTRAINT FK_DeliveryAttempt_ProviderAccountId REFERENCES mail.ProviderAccount (Id),
      WorkerId nvarchar(100) NOT NULL,
      StartedAt datetime2(3) NOT NULL CONSTRAINT DF_DeliveryAttempt_StartedAt DEFAULT (SYSUTCDATETIME()),
      DurationMs int NULL CONSTRAINT CK_DeliveryAttempt_DurationMs CHECK (DurationMs >= 0),
      RecipientCount smallint NOT NULL
        CONSTRAINT CK_DeliveryAttempt_RecipientCount CHECK (RecipientCount >= 1),
      Outcome varchar(12) NOT NULL CONSTRAINT DF_DeliveryAttempt_Outcome DEFAULT ('IN_PROGRESS')
        CONSTRAINT CK_DeliveryAttempt_Outcome CHECK (Outcome IN
          ('IN_PROGRESS', 'ACCEPTED', 'FAILED', 'AMBIGUOUS')),
      ErrorClass varchar(30) NULL
        CONSTRAINT CK_DeliveryAttempt_ErrorClass CHECK (ErrorClass IN
          ('TRANSIENT', 'THROTTLED', 'AUTH', 'RECIPIENT_REJECTED', 'CONTENT_REJECTED', 'AMBIGUOUS')),
      ErrorCode nvarchar(50) NULL,
      ErrorMessage nvarchar(2000) NULL,
      RetryAfterSeconds int NULL CONSTRAINT CK_DeliveryAttempt_RetryAfterSeconds CHECK (RetryAfterSeconds >= 0),
      ProviderMessageId nvarchar(200) NULL,
      CONSTRAINT UQ_DeliveryAttempt_MessageAttempt UNIQUE (MessageId, AttemptNo)
    );
    `,
    `
    CREATE TABLE mail.Suppression (
      Id int IDENTITY(1,1) NOT NULL CONSTRAINT PK_Suppression PRIMARY KEY,
      Email nvarchar(320) NOT NULL CONSTRAINT UQ_Suppression_Email UNIQUE,
      Reason varchar(20) NOT NULL
        CONSTRAINT CK_Suppression_Reason CHECK (Reason IN
          ('HARD_BOUNCE', 'COMPLAINT', 'UNSUBSCRIBE', 'MANUAL')),
      Comment nvarchar(500) NULL,
      SourceMessageId bigint NULL,
      ExpiresAt datetime2(3) NULL,
      CreatedAt datetime2(3) NOT NULL CONSTRAINT DF_Suppression_CreatedAt DEFAULT (SYSUTCDATETIME()),
      CreatedBy nvarchar(100) NOT NULL,
      UpdatedAt datetime2(3) NULL,
      UpdatedBy nvarchar(100) NULL,
      RowVersion rowversion NOT NULL,
      ValidFrom datetime2(3) GENERATED ALWAYS AS ROW START HIDDEN NOT NULL,
      ValidTo datetime2(3) GENERATED ALWAYS AS ROW END HIDDEN NOT NULL,
      PERIOD FOR SYSTEM_TIME (ValidFrom, ValidTo)
    ) WITH (SYSTEM_VERSIONING = ON (HISTORY_TABLE = mail.SuppressionHistory));
    `,
    `CREATE INDEX IX_RoutingPolicyMember_Account ON mail.RoutingPolicyMember (ProviderAccountId);`,
    `CREATE UNIQUE INDEX UX_RoutingPolicy_ActiveCategory ON mail.RoutingPolicy (Category) WHERE IsActive = 1;`,
    `CREATE INDEX IX_MailBatch_CreatedAt ON mail.MailBatch (CreatedAt);`,
    `CREATE UNIQUE INDEX UX_Message_IdempotencyKey ON mail.Message (IdempotencyKey)
      WHERE IdempotencyKey IS NOT NULL;`,
    `CREATE INDEX IX_Message_Queue ON mail.Message (Priority, NextAttemptAt)
      INCLUDE (Category) WHERE Status = 'PENDING';`,
    `CREATE INDEX IX_Message_Processing ON mail.Message (LockedUntil) WHERE Status = 'PROCESSING';`,
    `CREATE INDEX IX_Message_Batch ON mail.Message (BatchId, Status) WHERE BatchId IS NOT NULL;`,
    `CREATE INDEX IX_Message_Source ON mail.Message (SourceModule, SourceReference)
      WHERE SourceReference IS NOT NULL;`,
    `CREATE INDEX IX_Message_CreatedAt ON mail.Message (CreatedAt) INCLUDE (Status);`,
    `CREATE INDEX IX_MessageRecipient_Message ON mail.MessageRecipient (MessageId);`,
    `CREATE INDEX IX_MessageRecipient_Email ON mail.MessageRecipient (Email) INCLUDE (MessageId);`,
    `CREATE INDEX IX_MessageAttachment_Message ON mail.MessageAttachment (MessageId);`,
    `CREATE INDEX IX_MessageAttachment_StorageKey ON mail.MessageAttachment (StorageKey);`,
    `CREATE INDEX IX_DeliveryAttempt_Rate ON mail.DeliveryAttempt (ProviderAccountId, StartedAt)
      INCLUDE (RecipientCount);`,
    `INSERT INTO mail.RoutingPolicy (Code, Name, Strategy, CreatedBy)
      VALUES (N'DEFAULT', N'Politique par defaut', 'ACTIVE_PROVIDER', N'system');`,
  ],
};
