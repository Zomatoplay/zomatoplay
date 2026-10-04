import { getAuthenticatedAccount } from "@/server/auth/account";
import { describeError, recordPipelineEvent } from "@/server/observability";
import { readAvatarObject } from "@/server/storage/avatar-store";

export const dynamic = "force-dynamic";

/**
 * The signed-in customer's own profile photo, read from private S3 here and
 * served from our origin (`avatarDisplayPath`). There is no id parameter: the
 * account comes from the session, so nobody can ask for another person's photo.
 *
 * `private` caching keyed on the URL's `v` (part of the key): a replaced photo
 * has a new URL, and a shared cache never stores one person's face.
 */
export async function GET(): Promise<Response> {
  const account = await getAuthenticatedAccount().catch(() => null);
  const key = account?.avatarStorageKey;
  if (!account || !key) return notFound();

  try {
    const { body, contentType } = await readAvatarObject(key);
    return new Response(Buffer.from(body), {
      headers: {
        "Content-Type": contentType,
        "Cache-Control": "private, max-age=86400",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    // Recorded so "my photo disappeared" is answerable from the system log.
    recordPipelineEvent({
      pipeline: "auth",
      operation: "profile.avatar.read_failed",
      status: "failed",
      message: "The profile photo could not be read from storage",
      userId: account.userId,
      errorMessage: describeError(error),
    });
    return notFound();
  }
}

function notFound(): Response {
  return new Response(null, { status: 404, headers: { "Cache-Control": "no-store" } });
}
