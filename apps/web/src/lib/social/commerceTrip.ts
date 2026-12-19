import {
  GroupSplit, KooleeTrip, PriceLockState, PriceLockView,
  type PriceLockBuy, type PriceLockConfirm, type SettleRequest,
} from "@trip/protocol";
import { z } from "zod";
import { call } from "./commerce";

/**
 * Typed calls for the trip money features: Price Lock, Koolee's door-to-gate status and the group cost split
 * (docs/commerce-api.md). Like the other commerce calls, each one resolves with `{ ok, data }` or `{ ok: false, error, code }`.
 */

const enc = encodeURIComponent;

/* ------------------------------------------------------------------ Price Lock */

export const fetchPriceLock = (tripId: string) =>
  call(`/api/commerce/trips/${enc(tripId)}/price-lock`, {}, PriceLockState, "Price Lock did not load.");

export const buyPriceLock = (tripId: string, req: PriceLockBuy) =>
  call(`/api/commerce/trips/${enc(tripId)}/price-lock`, { method: "POST", json: req }, PriceLockView, "That did not go through. Nothing was charged. Try again.");

export const fetchPriceLockById = (lockId: string) =>
  call(`/api/commerce/price-locks/${enc(lockId)}`, {}, PriceLockView, "Price Lock did not load.");

export const confirmPriceLock = (lockId: string, req: PriceLockConfirm) =>
  call(`/api/commerce/price-locks/${enc(lockId)}/confirm`, { method: "POST", json: req }, PriceLockView, "The payment did not complete. Try again.");

/* ------------------------------------------------------------------ Koolee */

/** The offer plus what Koolee has reported for the trip (`status`, `timeline`). */
export const fetchKooleeTrip = (tripId: string) =>
  call(`/api/commerce/trips/${enc(tripId)}/koolee`, {}, KooleeTrip, "The bag pickup status did not load.");

/* ------------------------------------------------------------------ group cost split */

const Splits = z.object({ splits: z.array(GroupSplit) });

export const fetchTripSplits = (tripId: string) =>
  call(`/api/commerce/trips/${enc(tripId)}/split`, {}, Splits, "The cost split did not load.");

export const settleShare = (orderId: string, req: SettleRequest) =>
  call(`/api/commerce/orders/${enc(orderId)}/split`, { method: "POST", json: req }, GroupSplit, "That did not save. Try again.");
