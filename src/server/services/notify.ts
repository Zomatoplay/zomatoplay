import "server-only";

import { randomUUID } from "node:crypto";

import { sql } from "drizzle-orm";

import * as t from "@/db/schema";
import type { Tx } from "@/db";
import type { NotificationCategory } from "@/types";

/**
 * Writes an in-app notification for a real account event, inside the
 * transaction that made the event happen — so a notification exists exactly
 * when its event committed, and never for a rolled-back one.
 *
 * In-app only (the `notifications` table the Settings → Notifications list
 * reads). One `INSERT … SELECT`, one round trip, and it skips the row when the
 * customer's switch for that category is off (their choice, else the
 * category default). `essential` notifications — security and identity
 * verification — ignore that switch, because they tell a person something
 * about their own account they need to know.
 *
 * Never a link click or a page view: only events a person would want to hear
 * about. Titles and bodies are fixed sentences plus amounts — never a
 * document number, a key, a hash prefix or anything else from §22.2.
 */
export async function notifyUser(
  tx: Tx,
  notification: {
    userId: string;
    category: NotificationCategory;
    title: string;
    body: string;
    now: Date;
    essential?: boolean;
  },
): Promise<void> {
  // The same rule the Settings → Notifications switch shows: the person's own
  // choice, else the category's default.
  const optOut = notification.essential
    ? sql`false`
    : sql`not coalesce(
        (select p.enabled from ${t.userNotificationPreferences} p
          where p.user_id = ${notification.userId}
            and p.category = ${notification.category}::notification_category),
        (select c.default_enabled from ${t.notificationCategories} c
          where c.id = ${notification.category}::notification_category),
        true
      )`;
  await tx.execute(sql`
    insert into ${t.notifications} (id, user_id, category, title, body, created_at, read)
    select ${`ntf_${randomUUID()}`}, ${notification.userId},
           ${notification.category}::notification_category,
           ${notification.title.slice(0, 120)}, ${notification.body.slice(0, 500)},
           ${notification.now.toISOString()}::timestamptz, false
    where not (${optOut})
  `);
}
