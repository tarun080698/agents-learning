"use client";

import {
  FeedItem, FeedPage, GroupState, GroupTally, NotificationItem, PostDraft, PostMedia, Profile, ProfileCard, Question, TripView,
  type FeedTab, type ForkChanges, type PostPatch,
} from "@trip/protocol";
import { z } from "zod";
import { readRefusal } from "@/lib/apiError";

/**
 * Typed calls to the social API (docs/social-api.md). Every call resolves, never throws: a refusal comes back as
 * `{ ok: false, error }` with the server's own sentence, so screens can show it as is.
 */
export type Result<T> = { ok: true; data: T } | { ok: false; status: number; error: string; code: string | null };

const FAILED = "That did not go through. Try again.";

/** Reads a body against its contract. A mismatch is logged for whoever is building the route, and the data still flows. */
function read<T>(schema: z.ZodType<T> | null, raw: unknown, url: string): T {
  if (!schema) return raw as T;
  const parsed = schema.safeParse(raw);
  if (parsed.success) return parsed.data;
  if (process.env.NODE_ENV !== "production") console.warn(`[social] ${url} does not match its contract`, parsed.error.issues.slice(0, 3));
  return raw as T;
}

async function call<T>(url: string, init: RequestInit & { json?: unknown } = {}, schema: z.ZodType<T> | null = null, fallback = FAILED): Promise<Result<T>> {
  const { json, ...rest } = init;
  try {
    const res = await fetch(url, {
      credentials: "same-origin",
      cache: "no-store",
      ...rest,
      headers: json !== undefined ? { "content-type": "application/json", ...(rest.headers ?? {}) } : rest.headers,
      body: json !== undefined ? JSON.stringify(json) : rest.body,
    });
    if (res.status === 204) return { ok: true, data: undefined as T };
    const body: unknown = await res.json().catch(() => null);
    if (!res.ok || (body && typeof body === "object" && (body as { ok?: unknown }).ok === false)) {
      const r = readRefusal(res.status, body, res.headers.get("retry-after"), res.status === 404 ? "That is not here any more." : fallback);
      return { ok: false, status: res.status, error: r.message, code: r.code };
    }
    return { ok: true, data: read(schema, body, url) };
  } catch {
    return { ok: false, status: 0, error: "You seem to be offline. Try again in a moment.", code: "offline" };
  }
}

const enc = encodeURIComponent;

/* ------------------------------------------------------------------ feed and posts */

export const fetchFeed = (tab: FeedTab, cursor: string | null, airport: string | null) => {
  const q = new URLSearchParams({ tab });
  if (cursor) q.set("cursor", cursor);
  if (airport) q.set("airport", airport);
  return call(`/api/feed?${q}`, {}, FeedPage, "The timeline did not load. Try again.");
};

export const fetchTripsTo = (destination: string, from: string | null, cursor: string | null) => {
  const q = new URLSearchParams({ destination });
  if (from) q.set("from", from);
  if (cursor) q.set("cursor", cursor);
  return call(`/api/discover/to?${q}`, {}, FeedPage, "More trips did not load. Try again.");
};

export const toggleSave = (postId: string) => call<{ saved: boolean }>(`/api/posts/${enc(postId)}/save`, { method: "POST" }, null, "That did not save. Try again.");

/** Counted once per page view; failures are silent. */
export const recordView = (postId: string) => { void call<void>(`/api/posts/${enc(postId)}/view`, { method: "POST", keepalive: true }); };

/** A "Copy this trip" tap, or a share, download or link copy from the share kit (the roadmap's cheap tests). Silent. */
export type SocialEvent = { kind: "copy_tap" } | { kind: "share" | "download" | "link_copy"; channel: "card" | "reel" };
export const recordEvent = (postId: string, event: SocialEvent) => { void call<void>(`/api/posts/${enc(postId)}/event`, { method: "POST", keepalive: true, json: event }); };

export type ReportReason = "spam" | "fake" | "unsafe" | "offensive" | "other";
export const reportPost = (postId: string, reason: ReportReason, detail?: string) =>
  call<{ ok: true }>(`/api/posts/${enc(postId)}/report`, { method: "POST", json: { reason, detail: detail?.trim() || undefined } }, null, "The report did not go through. Try again.");

const Items = z.object({ items: z.array(FeedItem) });

export const morePosts = (postId: string) => call(`/api/posts/${enc(postId)}/more`, {}, Items);
export const savedPosts = () => call(`/api/me/saved`, {}, Items, "Your saved trips did not load.");

/* ------------------------------------------------------------------ copying */

export const forkTrip = (shareToken: string, changes: ForkChanges | undefined, via?: "story" | "reel") =>
  call<{ tripId: string }>(`/api/trips/fork`, { method: "POST", json: { shareToken, changes, via } }, null, "The trip could not be copied. Try again.");

/* ------------------------------------------------------------------ profiles */

export const myProfile = () => call(`/api/me/profile`, {}, ProfileCard);
export interface ProfileEdit { handle?: string; name?: string; bio?: string; homeAirport?: string | null }
export const patchProfile = (patch: ProfileEdit) => call(`/api/me/profile`, { method: "PATCH", json: patch }, ProfileCard, "Your profile did not save. Try again.");

export async function uploadAvatar(file: Blob): Promise<Result<{ avatarUrl: string }>> {
  const form = new FormData();
  form.append("file", file, "avatar.jpg");
  return call(`/api/me/avatar`, { method: "POST", body: form }, null, "The photo did not upload. Try a smaller one.");
}
export const removeAvatar = () => call<{ avatarUrl: null }>(`/api/me/avatar`, { method: "DELETE" });

export const fetchPeople = (handle: string, which: "followers" | "following") =>
  call<{ people: ProfileCard[] }>(`/api/profiles/${enc(handle)}/people?which=${which}`, {}, null, "That list did not load.");

export const setMute = (handle: string, muted: boolean) =>
  call<{ muted: boolean }>(`/api/profiles/${enc(handle)}/mute`, { method: muted ? "POST" : "DELETE" });

export const fetchProfile = (handle: string, offset = 0) =>
  call(`/api/profiles/${enc(handle)}${offset ? `?offset=${offset}` : ""}`, {}, z.object({ profile: Profile, posts: z.array(FeedItem) }));

/* ------------------------------------------------------------------ the composer */

export const startPost = (tripId: string) => call(`/api/trips/${enc(tripId)}/post`, { method: "POST" }, PostDraft, "The post could not be started. Try again.");
export const patchPost = (postId: string, patch: PostPatch) => call(`/api/posts/${enc(postId)}`, { method: "PATCH", json: patch }, PostDraft, "Your changes did not save.");
export const publishPost = (postId: string) => call(`/api/posts/${enc(postId)}/publish`, { method: "POST" }, PostDraft, "It did not publish. Try again.");
export const unpublishPost = (postId: string) => call(`/api/posts/${enc(postId)}/unpublish`, { method: "POST" }, PostDraft, "It did not unpublish. Try again.");
export const deletePost = (postId: string) => call<{ ok: true }>(`/api/posts/${enc(postId)}`, { method: "DELETE" }, null, "It was not deleted. Try again.");
export const deleteMedia = (postId: string, mediaId: string) => call<{ ok: true }>(`/api/posts/${enc(postId)}/media/${enc(mediaId)}`, { method: "DELETE" });
export const addEmbed = (postId: string, url: string) => call(`/api/posts/${enc(postId)}/embed`, { method: "POST", json: { url } }, PostMedia, "That link could not be added. Instagram, TikTok and YouTube links work.");

/** Upload with progress (fetch cannot report it). Resolves with the stored media or the server's refusal. */
export function uploadMedia(postId: string, file: Blob, name: string, o: { alt?: string; onProgress?: (share: number) => void; signal?: AbortSignal } = {}): Promise<Result<PostMedia>> {
  return new Promise((resolve) => {
    const xhr = new XMLHttpRequest();
    const form = new FormData();
    form.append("file", file, name);
    if (o.alt) form.append("alt", o.alt);
    xhr.open("POST", `/api/posts/${enc(postId)}/media`);
    xhr.withCredentials = true;
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) o.onProgress?.(e.loaded / e.total); };
    xhr.onload = () => {
      let body: unknown = null;
      try { body = JSON.parse(xhr.responseText); } catch { body = null; }
      if (xhr.status >= 200 && xhr.status < 300) { resolve({ ok: true, data: read(PostMedia, body, "media upload") }); return; }
      const r = readRefusal(xhr.status, body, xhr.getResponseHeader("retry-after"), xhr.status === 413 ? "That file is too large." : "The file did not upload. Try again.");
      resolve({ ok: false, status: xhr.status, error: r.message, code: r.code });
    };
    xhr.onerror = () => resolve({ ok: false, status: 0, error: "The upload stopped. Check your connection and try again.", code: "offline" });
    xhr.onabort = () => resolve({ ok: false, status: 0, error: "Upload cancelled.", code: "aborted" });
    o.signal?.addEventListener("abort", () => xhr.abort());
    xhr.send(form);
  });
}

/* ------------------------------------------------------------------ questions */

export const fetchQuestions = (postId: string) => call<{ questions: Question[] }>(`/api/posts/${enc(postId)}/questions`, {}, null, "The questions did not load.");
export const askQuestion = (postId: string, body: string, place: string | null) =>
  call(`/api/posts/${enc(postId)}/questions`, { method: "POST", json: { body, place: place || undefined } }, Question, "Your question did not send. Try again.");
export const answerQuestion = (questionId: string, answer: string) => call(`/api/questions/${enc(questionId)}/answer`, { method: "POST", json: { answer } }, Question, "Your answer did not save. Try again.");
export const hideQuestion = (questionId: string) => call<{ ok: true }>(`/api/questions/${enc(questionId)}/hide`, { method: "POST" });

/* ------------------------------------------------------------------ notifications and wishlist */

export interface NotificationPage { items: NotificationItem[]; unread: number; next: string | null }
export const fetchNotifications = (cursor: string | null) => call<NotificationPage>(`/api/notifications${cursor ? `?cursor=${enc(cursor)}` : ""}`, {}, null, "Notifications did not load.");
export const fetchUnread = () => call<{ unread: number }>(`/api/notifications/count`);
export const markRead = (ids?: string[]) => call<{ unread: number }>(`/api/notifications/read`, { method: "POST", json: ids ? { ids } : {} });

export interface Wish { key: string; label: string }
export const fetchWishlist = () => call<{ items: Wish[] }>(`/api/me/wishlist`);
export const addWish = (destination: string) => call<{ items: Wish[] }>(`/api/me/wishlist`, { method: "POST", json: { destination } }, null, "That did not save. Try again.");
export const removeWish = (key: string) => call<{ items: Wish[] }>(`/api/me/wishlist?key=${enc(key)}`, { method: "DELETE" });

/* ------------------------------------------------------------------ moderation */

export interface ReportRow {
  id: string; postId: string; shareToken: string | null; title: string;
  author: string | { handle?: string; name?: string } | null;
  reason: string; detail: string | null; count: number; createdAt: string;
  /** Post status when reported ("published", "hidden" once the automatic hold took it down) and the count per reason. */
  status?: string; reasons?: Record<string, number>;
}
export const fetchReports = () => call<{ reports: ReportRow[] }>(`/api/admin/reports`, {}, null, "Reports did not load.");
export const actOnReport = (id: string, action: "dismiss" | "hide") => call<{ ok: true }>(`/api/admin/reports/${enc(id)}`, { method: "POST", json: { action } });

/* ------------------------------------------------------------------ group trips */

const Tallies = z.object({ tallies: z.array(GroupTally) });
export type Invite = NonNullable<GroupState["invite"]>;
export interface JoinPreview { tripId: string; title: string; organizer: ProfileCard | null; members: number; open: boolean }
export interface GroupTripRow { tripId: string; title: string; status: string; organizer: ProfileCard | null; members: number }

const g = (tripId: string) => `/api/trips/${enc(tripId)}/group`;
export const fetchGroup = (tripId: string) => call<GroupState>(g(tripId), {}, GroupState, "The group did not load.");
export const openInvite = (tripId: string) => call<Invite>(`${g(tripId)}/invite`, { method: "POST" });
export const closeInvites = (tripId: string) => call<{ ok: true }>(`${g(tripId)}/invite`, { method: "DELETE" });
export const fetchGroupView = (tripId: string) => call<TripView>(`${g(tripId)}/view`, {}, TripView, "The trip did not load.");
export const castVote = (tripId: string, target: string, choice: string) => call<{ tallies: GroupTally[] }>(`${g(tripId)}/vote`, { method: "POST", json: { target, choice } }, Tallies);
export const clearVote = (tripId: string, target: string) => call<{ tallies: GroupTally[] }>(`${g(tripId)}/vote?target=${enc(target)}`, { method: "DELETE" }, Tallies);
export const removeMember = (tripId: string, userId: string) => call<{ ok: true }>(`${g(tripId)}/members/${enc(userId)}`, { method: "DELETE" });
export const setShareWeight = (tripId: string, userId: string, shareWeight: number) => call<{ ok: true }>(`${g(tripId)}/members/${enc(userId)}`, { method: "PATCH", json: { shareWeight } });
export const fetchJoin = (token: string) => call<JoinPreview>(`/api/join/${enc(token)}`);
export const joinTrip = (token: string) => call<{ tripId: string }>(`/api/join/${enc(token)}`, { method: "POST" });
export const fetchMyGroups = () => call<{ trips: GroupTripRow[] }>(`/api/me/groups`);

/* ------------------------------------------------------------------ budget twin */

export const startTwin = (postId: string) => call<{ tripId: string; prompt: string }>(`/api/posts/${enc(postId)}/twin`, { method: "POST", json: {} }, null, "The twin did not start. Try again.");
