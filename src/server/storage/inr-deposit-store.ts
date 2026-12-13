import "server-only";

import { randomUUID } from "node:crypto";

import { GetObjectCommand, HeadObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

import { readS3KycConfig, s3For, type S3KycConfig } from "./s3-kyc-store";

/**
 * INR deposit images in the same PRIVATE S3 bucket as KYC documents and
 * profile photos (`KYC_STORAGE_DRIVER=s3`, `KYC_S3_BUCKET`, region), under
 * their own prefixes:
 *
 *   inr-qr/{uuid}                    an operator's payment QR code
 *   inr-deposits/{userId}/{uuid}     a customer's payment screenshot
 *
 * The rules are `avatar-store`'s: the browser PUTs to a 5-minute presigned URL
 * signing the exact type and size; the server chooses every key and refuses
 * one outside the caller's own prefix before asking S3; HeadObject confirms
 * what landed before a row refers to it; nothing is public. Customers see a
 * QR through `/api/inr-qr` (read server-side for a signed-in account), and an
 * operator opens a screenshot through a 120-second presigned GET minted after
 * `requirePermission("deposits", "view")`.
 */

export const INR_QR_PREFIX = "inr-qr";
export const INR_SCREENSHOT_PREFIX = "inr-deposits";
export const MAX_INR_IMAGE_BYTES = 5 * 1024 * 1024;
export const INR_IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp"] as const;

export class InrStorageError extends Error {
  constructor(message: string) {
    super(message);
    // An allowlisted name, so these fixed sentences may reach the person.
    this.name = "KycStorageError";
  }
}

export function isInrImageStorageAvailable(): boolean {
  return readS3KycConfig() !== null;
}

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Whether `key` is a payment-screenshot key issued to this account. Pure. */
export function isOwnInrScreenshotKey(key: unknown, userId: string): key is string {
  return (
    typeof key === "string" &&
    new RegExp(`^${INR_SCREENSHOT_PREFIX}/${escape(userId)}/${UUID}$`).test(key)
  );
}

/** Whether `key` is a payment-QR key this application issues. Pure. */
export function isInrQrKey(key: unknown): key is string {
  return typeof key === "string" && new RegExp(`^${INR_QR_PREFIX}/${UUID}$`).test(key);
}

function requireConfig(): S3KycConfig {
  const config = readS3KycConfig();
  if (!config) throw new InrStorageError("Image upload is not available right now.");
  return config;
}

function checkImage(contentType: string, byteSize: number) {
  if (!INR_IMAGE_TYPES.includes(contentType as (typeof INR_IMAGE_TYPES)[number])) {
    throw new InrStorageError("Use a JPEG, PNG or WebP image.");
  }
  if (!Number.isInteger(byteSize) || byteSize <= 0) {
    throw new InrStorageError("That image is empty.");
  }
  if (byteSize > MAX_INR_IMAGE_BYTES) throw new InrStorageError("That image is larger than 5 MB.");
}

async function uploadTarget(
  key: string,
  contentType: string,
  byteSize: number,
): Promise<{ key: string; url: string; headers: Record<string, string> }> {
  const config = requireConfig();
  checkImage(contentType, byteSize);
  const url = await getSignedUrl(
    s3For(config),
    new PutObjectCommand({
      Bucket: config.bucket,
      Key: key,
      ContentType: contentType,
      ContentLength: byteSize,
      ServerSideEncryption: config.serverSideEncryption,
      SSEKMSKeyId: config.kmsKeyId,
    }),
    { expiresIn: 300, signableHeaders: new Set(["content-type", "content-length"]) },
  );
  // The same header handling as `createAvatarUploadTarget`: send exactly the
  // headers the signature names, or S3 refuses the PUT.
  const headers: Record<string, string> = { "Content-Type": contentType };
  const signed = new URL(url).searchParams.get("X-Amz-SignedHeaders") ?? "";
  if (signed.includes("x-amz-server-side-encryption")) {
    headers["x-amz-server-side-encryption"] = config.serverSideEncryption;
    if (config.kmsKeyId && signed.includes("x-amz-server-side-encryption-aws-kms-key-id")) {
      headers["x-amz-server-side-encryption-aws-kms-key-id"] = config.kmsKeyId;
    }
  }
  return { key, url, headers };
}

export function createInrScreenshotUploadTarget(request: {
  userId: string;
  contentType: string;
  byteSize: number;
}) {
  return uploadTarget(
    `${INR_SCREENSHOT_PREFIX}/${request.userId}/${randomUUID()}`,
    request.contentType,
    request.byteSize,
  );
}

export function createInrQrUploadTarget(request: { contentType: string; byteSize: number }) {
  return uploadTarget(`${INR_QR_PREFIX}/${randomUUID()}`, request.contentType, request.byteSize);
}

/** What S3 holds at `key` — refused unless it is an image within the limits. */
export async function verifyInrImage(
  key: string,
): Promise<{ contentType: string; byteSize: number }> {
  const config = requireConfig();
  let head;
  try {
    head = await s3For(config).send(new HeadObjectCommand({ Bucket: config.bucket, Key: key }));
  } catch {
    throw new InrStorageError("The image could not be found. Try uploading it again.");
  }
  const byteSize = head.ContentLength ?? 0;
  const contentType = head.ContentType ?? "";
  checkImage(contentType, byteSize);
  return { contentType, byteSize };
}

/** The image's bytes, for `/api/inr-qr`. Throws when it cannot be read. */
export async function readInrImage(
  key: string,
): Promise<{ body: Uint8Array; contentType: string }> {
  const config = requireConfig();
  const object = await s3For(config).send(new GetObjectCommand({ Bucket: config.bucket, Key: key }));
  const contentType = object.ContentType ?? "";
  if (!object.Body || !INR_IMAGE_TYPES.includes(contentType as (typeof INR_IMAGE_TYPES)[number])) {
    throw new InrStorageError("That image cannot be shown.");
  }
  return { body: await object.Body.transformToByteArray(), contentType };
}

/** A 120-second link for a reviewer. Call only after the permission check. */
export async function signInrImageRead(key: string): Promise<string> {
  const config = requireConfig();
  return getSignedUrl(
    s3For(config),
    new GetObjectCommand({ Bucket: config.bucket, Key: key }),
    { expiresIn: 120 },
  );
}
