import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

const instant = (name: string) => timestamp(name, { withTimezone: true });
const createdAt = () => instant("created_at").notNull().defaultNow();

export const circleRole = pgEnum("circle_role", ["owner", "member"]);
export const itemCategory = pgEnum("item_category", [
  "clothing",
  "shoes",
  "toys",
  "books",
  "childcare",
  "furniture",
  "other",
]);
export const itemCondition = pgEnum("item_condition", ["new", "very_good", "good", "worn"]);
/** Tranches d'âge fixes, pour pouvoir filtrer. Les libellés français sont dans public/labels.js. */
export const ageRange = pgEnum("age_range", [
  "0_3_months",
  "3_6_months",
  "6_12_months",
  "12_18_months",
  "18_24_months",
  "2_3_years",
  "4_5_years",
  "6_8_years",
  "9_12_years",
  "teen",
  "adult",
  "all_ages",
]);
export const itemSeason = pgEnum("item_season", ["all_year", "spring", "summer", "autumn", "winter"]);
export const exchangeType = pgEnum("exchange_type", ["loan", "gift"]);
export const exchangeStatus = pgEnum("exchange_status", ["pending", "active", "declined", "completed"]);
export const eventType = pgEnum("event_type", [
  "item_created",
  "item_updated",
  "item_shared",
  "item_unshared",
  "item_archived",
  "loan_proposed",
  "loan_accepted",
  "loan_declined",
  "loan_returned",
  "gift_proposed",
  "gift_accepted",
  "gift_declined",
]);

export const users = pgTable(
  "users",
  {
    id: uuid().primaryKey().defaultRandom(),
    username: text().notNull(),
    /** Facultatif uniquement pour permettre plus tard un compte Google sans mot de passe. */
    passwordHash: text("password_hash"),
    /** Identifiant opaque Google (« sub »). Jamais l'adresse e-mail. */
    googleSubject: text("google_subject").unique(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("users_username_lower_key").on(sql`lower(${t.username})`),
    check("users_username_length", sql`char_length(${t.username}) between 3 and 40`),
    // « @ » est interdit pour qu'une adresse e-mail ne serve pas de pseudonyme.
    check("users_username_format", sql`${t.username} = btrim(${t.username}) and ${t.username} !~ '[@[:cntrl:]]'`),
    check("users_password_is_hashed", sql`${t.passwordHash} ~ '^scrypt[$][0-9]+[$][0-9]+[$][0-9]+[$][^$]+[$][^$]+$'`),
    check("users_has_login_method", sql`${t.passwordHash} is not null or ${t.googleSubject} is not null`),
  ],
);

/** Seul le hash du jeton est conservé : une fuite de la base ne permet pas d'ouvrir une session. */
export const sessions = pgTable(
  "sessions",
  {
    tokenHash: text("token_hash").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
    expiresAt: instant("expires_at").notNull(),
  },
  (t) => [
    index("sessions_user_id_idx").on(t.userId),
    index("sessions_expires_at_idx").on(t.expiresAt),
    check("sessions_token_is_hashed", sql`${t.tokenHash} ~ '^[0-9a-f]{64}$'`),
  ],
);

export const circles = pgTable(
  "circles",
  {
    id: uuid().primaryKey().defaultRandom(),
    name: text().notNull(),
    description: text().notNull().default(""),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [
    index("circles_created_by_idx").on(t.createdBy),
    check("circles_name_length", sql`char_length(btrim(${t.name})) between 1 and 100`),
    check("circles_description_length", sql`char_length(${t.description}) <= 1000`),
  ],
);

export const circleMembers = pgTable(
  "circle_members",
  {
    circleId: uuid("circle_id")
      .notNull()
      .references(() => circles.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    role: circleRole().notNull().default("member"),
    joinedAt: instant("joined_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.circleId, t.userId] }), index("circle_members_user_id_idx").on(t.userId)],
);

/** Une invitation est à usage unique : elle est supprimée dès qu'elle est utilisée. */
export const circleInvitations = pgTable(
  "circle_invitations",
  {
    id: uuid().primaryKey().defaultRandom(),
    circleId: uuid("circle_id")
      .notNull()
      .references(() => circles.id, { onDelete: "cascade" }),
    codeHash: text("code_hash").notNull().unique(),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
    expiresAt: instant("expires_at").notNull(),
  },
  (t) => [
    index("circle_invitations_circle_id_idx").on(t.circleId),
    index("circle_invitations_created_by_idx").on(t.createdBy),
    check("circle_invitations_code_is_hashed", sql`${t.codeHash} ~ '^[0-9a-f]{64}$'`),
    check("circle_invitations_expiry", sql`${t.expiresAt} > ${t.createdAt}`),
  ],
);

export const items = pgTable(
  "items",
  {
    id: uuid().primaryKey().defaultRandom(),
    /** NULL uniquement pour un objet anonymisé après suppression du compte de son propriétaire. */
    ownerId: uuid("owner_id").references(() => users.id),
    circleId: uuid("circle_id"),
    name: text().notNull(),
    category: itemCategory().notNull(),
    description: text().notNull().default(""),
    condition: itemCondition().notNull(),
    size: text(),
    recommendedAge: ageRange("recommended_age"),
    season: itemSeason().notNull().default("all_year"),
    /** Choix manuel du propriétaire, indépendant des prêts (table exchanges). */
    isAvailable: boolean("is_available").notNull().default(true),
    createdAt: createdAt(),
    updatedAt: instant("updated_at").notNull().defaultNow(),
    archivedAt: instant("archived_at"),
  },
  (t) => [
    // Le propriétaire doit être membre du cercle dans lequel il partage l'objet.
    foreignKey({
      name: "items_shared_by_circle_member_fkey",
      columns: [t.circleId, t.ownerId],
      foreignColumns: [circleMembers.circleId, circleMembers.userId],
    }),
    index("items_owner_id_idx").on(t.ownerId),
    index("items_circle_id_owner_id_idx").on(t.circleId, t.ownerId),
    check("items_name_length", sql`char_length(btrim(${t.name})) between 2 and 100`),
    check("items_description_length", sql`char_length(${t.description}) <= 1000`),
    check("items_size_length", sql`char_length(${t.size}) between 1 and 50`),
    // La taille et l'âge ne manquent que sur un objet anonymisé (compte supprimé).
    check(
      "items_sheet_is_complete",
      sql`${t.ownerId} is null or (${t.size} is not null and ${t.recommendedAge} is not null)`,
    ),
    check(
      "items_without_owner_are_archived",
      sql`${t.ownerId} is not null or (${t.archivedAt} is not null and ${t.circleId} is null)`,
    ),
  ],
);

export const itemPhotos = pgTable(
  "item_photos",
  {
    id: uuid().primaryKey().defaultRandom(),
    itemId: uuid("item_id")
      .notNull()
      .references(() => items.id, { onDelete: "cascade" }),
    /** Clé du fichier dans le stockage d'objets, jamais son contenu. */
    storageKey: text("storage_key").notNull().unique(),
    altText: text("alt_text").notNull().default(""),
    position: integer().notNull(),
  },
  (t) => [
    unique("item_photos_item_id_position_key").on(t.itemId, t.position),
    check(
      "item_photos_storage_key_format",
      sql`char_length(${t.storageKey}) between 1 and 500 and ${t.storageKey} !~* '^data:'`,
    ),
    check("item_photos_alt_text_length", sql`char_length(${t.altText}) <= 300`),
    check("item_photos_position_positive", sql`${t.position} >= 0`),
  ],
);

export const comments = pgTable(
  "comments",
  {
    id: uuid().primaryKey().defaultRandom(),
    itemId: uuid("item_id")
      .notNull()
      .references(() => items.id, { onDelete: "cascade" }),
    /**
     * Cercle de l'objet au moment du commentaire. Si l'objet change de cercle,
     * les échanges de l'ancien cercle ne sont pas révélés au nouveau.
     */
    circleId: uuid("circle_id").references(() => circles.id, { onDelete: "cascade" }),
    authorId: uuid("author_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    content: text().notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    index("comments_item_id_created_at_idx").on(t.itemId, t.createdAt),
    index("comments_circle_id_idx").on(t.circleId),
    index("comments_author_id_idx").on(t.authorId),
    check("comments_content_length", sql`char_length(btrim(${t.content})) between 1 and 2000`),
  ],
);

export const exchanges = pgTable(
  "exchanges",
  {
    id: uuid().primaryKey().defaultRandom(),
    // Sans cascade : un objet ayant un historique d'échange ne peut pas être effacé par erreur.
    itemId: uuid("item_id")
      .notNull()
      .references(() => items.id),
    /** Nom au moment de la proposition : l'historique reste lisible après un don. */
    itemName: text("item_name").notNull(),
    type: exchangeType().notNull(),
    // Ces trois références passent à NULL quand le compte concerné est supprimé.
    initiatorId: uuid("initiator_id").references(() => users.id, { onDelete: "set null" }),
    ownerId: uuid("owner_id").references(() => users.id, { onDelete: "set null" }),
    recipientId: uuid("recipient_id").references(() => users.id, { onDelete: "set null" }),
    status: exchangeStatus().notNull().default("pending"),
    proposedAt: instant("proposed_at").notNull().defaultNow(),
    respondedAt: instant("responded_at"),
    startedAt: instant("started_at"),
    endedAt: instant("ended_at"),
    dueDate: date("due_date"),
    note: text(),
  },
  (t) => [
    // Ces deux index garantissent l'unicité même entre requêtes simultanées.
    uniqueIndex("exchanges_one_open_loan_per_item")
      .on(t.itemId)
      .where(sql`${t.type} = 'loan' and ${t.status} in ('pending', 'active')`),
    uniqueIndex("exchanges_one_pending_gift_per_item")
      .on(t.itemId)
      .where(sql`${t.type} = 'gift' and ${t.status} = 'pending'`),
    index("exchanges_item_id_idx").on(t.itemId),
    index("exchanges_initiator_id_idx").on(t.initiatorId),
    index("exchanges_owner_id_idx").on(t.ownerId),
    index("exchanges_recipient_id_idx").on(t.recipientId),
    check("exchanges_distinct_parties", sql`${t.ownerId} <> ${t.recipientId}`),
    check("exchanges_initiator_is_party", sql`${t.initiatorId} = ${t.ownerId} or ${t.initiatorId} = ${t.recipientId}`),
    check("exchanges_due_date_only_for_loans", sql`${t.dueDate} is null or ${t.type} = 'loan'`),
    check("exchanges_note_length", sql`char_length(${t.note}) <= 500`),
    check(
      "exchanges_status_dates",
      sql`case ${t.status}
        when 'pending' then ${t.respondedAt} is null and ${t.startedAt} is null and ${t.endedAt} is null
        when 'active' then ${t.type} = 'loan' and ${t.respondedAt} is not null and ${t.startedAt} is not null and ${t.endedAt} is null
        when 'declined' then ${t.respondedAt} is not null and ${t.startedAt} is null and ${t.endedAt} is null
        when 'completed' then ${t.respondedAt} is not null and ${t.startedAt} is not null and ${t.endedAt} is not null
      end`,
    ),
    check(
      "exchanges_dates_order",
      sql`${t.respondedAt} >= ${t.proposedAt} and ${t.startedAt} >= ${t.respondedAt} and ${t.endedAt} >= ${t.startedAt}`,
    ),
  ],
);

export const itemEvents = pgTable(
  "item_events",
  {
    id: uuid().primaryKey().defaultRandom(),
    itemId: uuid("item_id")
      .notNull()
      .references(() => items.id, { onDelete: "cascade" }),
    actorId: uuid("actor_id").references(() => users.id, { onDelete: "set null" }),
    type: eventType().notNull(),
    exchangeId: uuid("exchange_id").references(() => exchanges.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
  },
  (t) => [
    index("item_events_item_id_created_at_idx").on(t.itemId, t.createdAt),
    index("item_events_actor_id_idx").on(t.actorId),
    index("item_events_exchange_id_idx").on(t.exchangeId),
    check(
      "item_events_exchange_matches_type",
      sql`(${t.type}::text like 'item\\_%') = (${t.exchangeId} is null)`,
    ),
  ],
);
